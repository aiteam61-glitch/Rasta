import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import {
  INCIDENT_KIND_LABELS, INCIDENT_STATUS_LABELS, SOCKET_EVENTS, TRIP_STATE_LABELS, canTransition,
  type AffectedRider, type CloseIncidentRequest, type IncidentView, type LiveRouteView, type OpenIncidentRequest, type OpsLiveResponse, type RecoveryLog,
  type SessionUser, type SimulateCancellationRequest, type TripState,
} from "@rasta/shared";
import { now, todayIst } from "../../clock.js";
import type { Db, DbHandle } from "../../db/client.js";
import { auditLogs, drivers, incidents, notifications, riders, routePlans, routeStops, subscriptions, tripEvents, trips, users, vehicles } from "../../db/schema.js";
import { HttpError } from "../../http.js";
import { recipientsFor } from "../../services/recipients.js";
import { applyDriverAction, currentPosition, loadRoute, type StateChange } from "../driver/service.js";
import { notifyTripEvent, opsUserIds, queueForPush } from "../notifications/pipeline.js";
import { loadPlannerInput, waypointsFor } from "../planner/service.js";
import { rooms, type LiveBus } from "../tracking/live-bus.js";
import { driverTransition, routeFinished, routeStarted, stopDone, FINAL_STATES } from "../trips/state-machine.js";
import { createIncident } from "./incidents.js";
import { planRecovery } from "./recovery.js";

type IncidentRow = typeof incidents.$inferSelect;
const NEEDS_DRIVER: TripState[] = ["reassigned", "exception"];
/** Operations sees these states as what they mean for dispatch. Riders see the softer wording in TRIP_STATE_LABELS. */
const OPS_STATE_LABELS: Partial<Record<TripState, string>> = { reassigned: "Waiting for a driver", exception: "Waiting for a driver (ride interrupted)" };

export interface RecoveryResult {
  incident: IncidentView;
  changes: StateChange[];
}

// ---- Views --------------------------------------------------------------------------------------------------------------------

function affectedFor(db: Db, tripIds: string[], manual: string[]): AffectedRider[] {
  if (tripIds.length === 0) return [];
  const rows = db
    .select({ id: trips.id, state: trips.state, direction: trips.direction, ws: trips.windowStart, we: trips.windowEnd, routeId: trips.routePlanId, name: riders.name })
    .from(trips)
    .innerJoin(riders, eq(riders.id, trips.riderId))
    .where(inArray(trips.id, tripIds))
    .orderBy(trips.id)
    .all();
  return rows.map((t) => {
    const driver = t.routeId ? db.select({ name: drivers.name }).from(routePlans).innerJoin(drivers, eq(drivers.id, routePlans.driverId)).where(eq(routePlans.id, t.routeId)).get() : undefined;
    return {
      tripId: t.id, riderName: t.name, direction: t.direction, windowStart: t.ws, windowEnd: t.we, state: t.state, stateLabel: OPS_STATE_LABELS[t.state] ?? TRIP_STATE_LABELS[t.state],
      driverName: driver?.name ?? null, needsAttention: NEEDS_DRIVER.includes(t.state) || manual.includes(t.id),
    };
  });
}

function nextActionFor(status: IncidentView["status"], recovery: RecoveryLog | null, anyNeeds: boolean, kind: IncidentView["kind"]): string {
  if (status === "closed") return "Closed: the outcome is recorded.";
  if (status === "recovered") return "A replacement driver is confirmed and the riders have been told. Close the incident once you are satisfied.";
  if (kind === "handover" && status === "open") return "The child has not been released. Contact the guardians. Once you have checked who is at the door, reissue the codes, or arrange a safe alternative. Then close the incident with the outcome.";
  if (status === "open") return anyNeeds ? "Nobody has been found yet. Use Find replacement." : kind === "driver_cancelled" ? "Recovery has not run. Use Find replacement." : "Track the situation and close the incident with the outcome.";
  if (recovery?.manualTripIds.length) return "A rider is already on board, so a new pickup cannot help. Arrange a safe transfer by phone, then record the outcome and close the incident.";
  if (recovery?.outcome === "partner_proposed") return "A simulated partner-fleet offer exists but nothing is booked. Confirm it with the partner, or choose another remedy, then close the incident.";
  return "No replacement was found. Contact the riders, choose a remedy (alternative time, credit or refund) and close the incident. You can also try Find replacement again if a driver becomes free.";
}

export function incidentView(db: Db, row: IncidentRow): IncidentView {
  const tripIds = JSON.parse(row.tripIds) as string[];
  const recovery = row.recovery ? (JSON.parse(row.recovery) as RecoveryLog) : null;
  const affected = affectedFor(db, tripIds, recovery?.manualTripIds ?? []);
  const driverName = row.driverId ? (db.select({ name: drivers.name }).from(drivers).where(eq(drivers.id, row.driverId)).get()?.name ?? null) : null;
  const openedBy = row.openedByUserId ? (db.select({ name: users.name }).from(users).where(eq(users.id, row.openedByUserId)).get()?.name ?? null) : null;
  return {
    id: row.id, kind: row.kind, kindLabel: INCIDENT_KIND_LABELS[row.kind], source: row.source, status: row.status, statusLabel: INCIDENT_STATUS_LABELS[row.status], severity: row.severity,
    title: row.title, detail: row.detail, serviceDate: row.serviceDate, routeId: row.routePlanId, driverName, openedBy, createdAt: row.createdAt, resolvedAt: row.resolvedAt,
    closedAt: row.closedAt, remedy: row.remedy, closeNote: row.closeNote, attempts: row.attempts, recovery, affected, partnerFleet: row.partnerFleet,
    nextAction: nextActionFor(row.status, recovery, affected.some((a) => a.needsAttention), row.kind),
  };
}

const getIncident = (db: Db, id: string): IncidentRow => {
  const row = db.select().from(incidents).where(eq(incidents.id, id)).get();
  if (!row) throw new HttpError(404, "not_found", "No such incident.");
  return row;
};

// ---- Recovery -------------------------------------------------------------------------------------------------------------------

/** Tell the riders and guardians of a trip that nothing is confirmed. Once per incident, however many retries follow. */
function notifyAtRisk(db: Db, tripId: string, incidentId: string, at: string, partnerOffer: boolean): void {
  const t = db
    .select({ riderId: trips.riderId, date: trips.serviceDate, name: riders.name, ownerId: subscriptions.ownerUserId })
    .from(trips)
    .innerJoin(riders, eq(riders.id, trips.riderId))
    .innerJoin(subscriptions, eq(subscriptions.id, trips.subscriptionId))
    .where(eq(trips.id, tripId))
    .get();
  if (!t) return;
  const first = t.name.split(" ")[0]!;
  for (const userId of recipientsFor(db, t.riderId, t.ownerId)) {
    const row = {
      id: `nt_${incidentId}_${tripId}_${userId}_risk`, userId, tripId, type: "trip_service_at_risk", title: "Your ride is at risk",
      body: `We have not been able to confirm a driver for ${first}'s ride on ${t.date}. ${partnerOffer ? "We're checking with a partner fleet, but nothing is confirmed. " : ""}Operations is working on it and will tell you what is confirmed, including options such as another time, a credit or a refund. Nothing is confirmed yet.`,
      dedupeKey: `inc:${incidentId}:${tripId}:${userId}:risk`, priority: "high" as const, readAt: null, createdAt: at,
    };
    if (db.insert(notifications).values(row).onConflictDoNothing().run().changes > 0) {
      queueForPush({ id: row.id, userId, type: row.type, title: row.title, body: row.body, tripId, priority: "high", createdAt: at, readAt: null });
    }
  }
}

function alertOps(db: Db, incident: IncidentRow, log: RecoveryLog, status: "recovered" | "unresolved", title: string, body: string, at: string): void {
  for (const opId of opsUserIds(db)) {
    const row = {
      id: `nt_${incident.id}_${log.attempt}_${opId}`, userId: opId, tripId: null, type: status === "recovered" ? "incident_recovered" : "incident_unresolved", title, body,
      dedupeKey: `inc:${incident.id}:${log.attempt}:${opId}`, priority: status === "recovered" ? ("normal" as const) : ("high" as const), readAt: null, createdAt: at,
    };
    if (db.insert(notifications).values(row).onConflictDoNothing().run().changes > 0) {
      queueForPush({ id: row.id, userId: opId, type: row.type, title, body, tripId: null, priority: row.priority, createdAt: at, readAt: null });
    }
  }
}

/**
 * Finds and confirms a replacement for the trips an incident left without a driver: standby, then nearest eligible, then partner-fleet or
 * an explicit unresolved exception. Only the affected route is rebuilt. All the changes (new route, trip states, events, incident log) are
 * saved together or not at all. Safe to run again on an unresolved incident.
 */
export function runRecovery(handle: DbHandle, incidentId: string, actor: SessionUser | null, opts: { partnerFleet?: "available" | "unavailable" } = {}): RecoveryResult {
  const { db, sqlite } = handle;
  const inc = getIncident(db, incidentId);
  if (inc.status === "closed") throw new HttpError(409, "incident_closed", "This incident is closed.");
  if (inc.status === "recovered") throw new HttpError(409, "already_recovered", "A replacement driver is already confirmed for this incident.");

  const tripIds = JSON.parse(inc.tripIds) as string[];
  const rows = tripIds.length > 0 ? db.select().from(trips).where(inArray(trips.id, tripIds)).all() : [];
  const needing = rows.filter((t) => NEEDS_DRIVER.includes(t.state) && t.routePlanId === null);
  if (needing.length === 0) throw new HttpError(409, "no_riders_need_replacement", "No rider on this incident is waiting for a driver.");

  // A rider who has already boarded cannot be helped by a new pickup: someone has to arrange a safe transfer.
  const boardedIds = new Set(db.select({ id: tripEvents.tripId }).from(tripEvents).where(and(inArray(tripEvents.tripId, needing.map((t) => t.id)), eq(tripEvents.type, "boarded"))).all().map((e) => e.id));
  const recoverable = needing.filter((t) => !boardedIds.has(t.id));
  const manualTripIds = needing.filter((t) => boardedIds.has(t.id)).map((t) => t.id);
  const partnerFleet = opts.partnerFleet ?? inc.partnerFleet;
  const attempt = inc.attempts + 1;
  const cancelledDriver = inc.driverId ? db.select({ name: drivers.name }).from(drivers).where(eq(drivers.id, inc.driverId)).get()?.name : undefined;

  const stamp = now().toISOString();
  const nowMs = now().getTime();
  const changes: StateChange[] = [];

  sqlite.transaction(() => {
    let log: RecoveryLog;
    let routeId: string | null = null;

    if (recoverable.length === 0) {
      log = {
        at: stamp, attempt, outcome: "unresolved", summary: `${manualTripIds.length === 1 ? "The rider is" : "Every rider is"} already on board, so no replacement pickup can help.`,
        steps: [], newRouteId: null, newDriverId: null, manualTripIds, checks: [],
      };
    } else {
      // Revalidate against the database as it is now, inside the transaction, so nothing can have changed between the check and the save.
      const input = loadPlannerInput(db, inc.serviceDate, recoverable.map((t) => t.id));
      const plan = planRecovery({ serviceDate: inc.serviceDate, trips: input.trips, drivers: input.drivers, busy: input.busy, excludeDriverIds: inc.driverId ? [inc.driverId] : [], partnerFleet, nowMs, attempt });
      log = { ...plan.log, manualTripIds };

      if (plan.route) {
        const r = plan.route;
        routeId = `rp_rec_${inc.id.replace(/^inc_/, "")}_${attempt}`;
        db.insert(routePlans).values({
          id: routeId, serviceDate: inc.serviceDate, direction: r.direction, driverId: r.driverId, vehicleId: r.vehicleId, status: "published",
          explanation: `Replacement for ${cancelledDriver ?? "the original driver"}, who could not do this route. ${plan.log.summary} ${r.explanation}`,
          plannerRunId: null, score: r.score.total, startsAt: r.startsAt, endsAt: r.endsAt, waypoints: waypointsFor(r, input.drivers), createdAt: stamp,
        }).run();
        for (const s of r.stops) db.insert(routeStops).values({ id: `${routeId}_s${s.seq}`, routePlanId: routeId, tripId: s.tripId, seq: s.seq, placeId: s.placeId, stopType: s.stopType, plannedTime: s.plannedTime }).run();

        for (const t of recoverable) {
          let from: TripState = t.state;
          const key = `recovery:${inc.id}:${attempt}:${t.id}`;
          if (from === "exception") {
            if (!canTransition("exception", "reassigned")) throw new Error("exception cannot move to reassigned");
            db.update(trips).set({ state: "reassigned" }).where(eq(trips.id, t.id)).run();
            db.insert(tripEvents).values({ id: `ev_${key}_r`, tripId: t.id, type: "reassigned", actorUserId: actor?.id ?? null, idempotencyKey: `${key}:reassigned`, payload: JSON.stringify({ incidentId: inc.id, from: "exception" }), createdAt: stamp }).run();
            from = "reassigned";
          }
          if (!canTransition(from, "assigned")) throw new HttpError(409, "invalid_transition", `Trip ${t.id} cannot be assigned from ${from}.`);
          db.update(trips).set({ state: "assigned", routePlanId: routeId }).where(eq(trips.id, t.id)).run();
          const evId = `ev_${key}`;
          db.insert(tripEvents).values({
            id: evId, tripId: t.id, type: "assigned", actorUserId: actor?.id ?? null, idempotencyKey: key,
            payload: JSON.stringify({ incidentId: inc.id, replacement: true, routeId, driverId: r.driverId, previousDriverId: inc.driverId, outcome: plan.log.outcome }), createdAt: stamp,
          }).run();
          const pickup = r.stops.find((s) => s.tripId === t.id) ?? r.stops.find((s) => s.stopType === "pickup");
          const tripInput = input.trips.find((x) => x.id === t.id)!;
          notifyTripEvent(db, {
            eventId: evId, type: "assigned", tripId: t.id, at: stamp,
            context: {
              driverName: r.driverName, vehicleType: r.vehicleType, registration: r.registration, windowStart: tripInput.windowStart, windowEnd: tripInput.windowEnd,
              date: inc.serviceDate, replacement: true, ...(cancelledDriver ? { previousDriverName: cancelledDriver } : {}), ...(pickup ? { pickupAt: pickup.plannedTime } : {}),
            },
          });
          changes.push({ tripId: t.id, riderId: t.riderId, routeId, driverId: r.driverId, from: t.state, to: "assigned", eventType: "assigned", eventId: evId, at: stamp });
        }
        log = { ...log, newRouteId: routeId, newDriverId: r.driverId };
      }
    }

    const recovered = routeId !== null && manualTripIds.length === 0;
    const status = recovered ? "recovered" : "unresolved";
    db.update(incidents).set({ status, recovery: JSON.stringify(log), attempts: attempt, partnerFleet, resolvedAt: recovered ? stamp : inc.resolvedAt }).where(eq(incidents.id, inc.id)).run();
    db.insert(auditLogs).values({
      id: `aud_dispatch_${inc.id}_${attempt}`, actorUserId: actor?.id ?? null, action: "dispatch.recovery", entityType: "incident", entityId: inc.id,
      before: JSON.stringify({ status: inc.status, attempts: inc.attempts }),
      after: JSON.stringify({ status, outcome: log.outcome, newRouteId: log.newRouteId, newDriverId: log.newDriverId, manualTripIds, steps: log.steps.map((s) => `${s.step}:${s.outcome}`) }),
      reason: log.summary, createdAt: stamp,
    }).run();

    if (!recovered) {
      for (const t of needing) notifyAtRisk(db, t.id, inc.id, stamp, log.outcome === "partner_proposed");
      alertOps(db, inc, log, "unresolved", "Service at risk: no confirmed replacement", `${inc.title}. ${log.summary}${manualTripIds.length ? " Riders already on board need a safe transfer." : ""}`, stamp);
    } else {
      alertOps(db, inc, log, "recovered", "Replacement confirmed", `${inc.title}. ${log.summary}`, stamp);
    }
  })();

  return { incident: incidentView(db, getIncident(db, inc.id)), changes };
}

/** The driver gave up a route (or operations simulated that): record the incident, then run recovery straight away. A failure to recover never hides the incident. */
export function recoverAfterCancellation(handle: DbHandle, incidentId: string, actor: SessionUser | null): RecoveryResult | null {
  try {
    return runRecovery(handle, incidentId, actor);
  } catch (e) {
    console.error("[dispatch] recovery did not run", e);
    return null;
  }
}

// ---- Operations actions ------------------------------------------------------------------------------------------------------

/** Operations simulates a driver cancelling. It goes through exactly the same path as a real "can't do this trip", with operations recorded as the actor. */
export function simulateCancellation(handle: DbHandle, ops: SessionUser, body: SimulateCancellationRequest): RecoveryResult & { cancelChanges: StateChange[] } {
  const { db } = handle;
  const route = db.select().from(routePlans).where(eq(routePlans.id, body.routeId)).get();
  if (!route || !route.driverId) throw new HttpError(404, "not_found", "No such route.");
  const driver = db.select({ userId: drivers.userId }).from(drivers).where(eq(drivers.id, route.driverId)).get();
  const driverUser = driver ? db.select().from(users).where(eq(users.id, driver.userId)).get() : undefined;
  if (!driverUser) throw new HttpError(404, "not_found", "That route's driver has no account.");
  const out = applyDriverAction(
    handle, { id: driverUser.id, name: driverUser.name, role: "driver", organisationId: null }, route.id,
    { action: "cant_do", reason: body.reason, note: "Simulated by operations", idempotencyKey: `ops-sim-${randomUUID()}` },
    { actor: ops, source: "ops_simulated", partnerFleet: body.partnerFleet },
  );
  const rec = out.incidentId ? recoverAfterCancellation(handle, out.incidentId, ops) : null;
  const incidentRow = getIncident(db, out.incidentId!);
  return { incident: rec?.incident ?? incidentView(db, incidentRow), changes: [...out.changes, ...(rec?.changes ?? [])], cancelChanges: out.changes };
}

/** "Open incident": record a disruption that is not a driver cancellation, optionally against a route. It stays in the queue until closed with an outcome. */
export function openIncident(handle: DbHandle, ops: SessionUser, body: OpenIncidentRequest): IncidentView {
  const { db, sqlite } = handle;
  const stamp = now().toISOString();
  return sqlite.transaction(() => {
    let serviceDate = todayIst();
    let tripIds: string[] = [];
    let driverId: string | null = null;
    if (body.routeId) {
      const route = db.select().from(routePlans).where(eq(routePlans.id, body.routeId)).get();
      if (!route) throw new HttpError(404, "not_found", "No such route.");
      serviceDate = route.serviceDate;
      driverId = route.driverId;
      tripIds = db.select({ id: trips.id }).from(trips).where(eq(trips.routePlanId, route.id)).all().map((t) => t.id);
    }
    const id = createIncident(db, {
      kind: body.kind, source: "ops_manual", severity: body.severity, title: body.title, detail: body.detail ?? null, serviceDate, routeId: body.routeId ?? null, driverId, tripIds,
      openedByUserId: ops.id, at: stamp,
    });
    db.insert(auditLogs).values({
      id: `aud_${id}`, actorUserId: ops.id, action: "incident.opened", entityType: "incident", entityId: id, before: null,
      after: JSON.stringify({ kind: body.kind, severity: body.severity, routeId: body.routeId ?? null, trips: tripIds.length }), reason: body.title, createdAt: stamp,
    }).run();
    return incidentView(db, getIncident(db, id));
  })();
}

/** Close only with the outcome and the remedy recorded (PRD 24.1). The remedy is a decision on record: credits and refunds are applied by billing, not here. */
export function closeIncident(handle: DbHandle, ops: SessionUser, id: string, body: CloseIncidentRequest): IncidentView {
  const { db, sqlite } = handle;
  const inc = getIncident(db, id);
  if (inc.status === "closed") throw new HttpError(409, "incident_closed", "This incident is already closed.");
  if (inc.status === "open" && inc.kind === "driver_cancelled" && inc.attempts === 0) throw new HttpError(409, "recovery_not_run", "Run Find replacement before closing a driver cancellation.");
  const stamp = now().toISOString();
  return sqlite.transaction(() => {
    db.update(incidents).set({ status: "closed", closedAt: stamp, closedByUserId: ops.id, remedy: body.remedy, closeNote: body.note }).where(eq(incidents.id, id)).run();
    db.insert(auditLogs).values({
      id: `aud_close_${id}`, actorUserId: ops.id, action: "incident.closed", entityType: "incident", entityId: id, before: JSON.stringify({ status: inc.status }),
      after: JSON.stringify({ status: "closed", remedy: body.remedy }), reason: body.note, createdAt: stamp,
    }).run();
    return incidentView(db, getIncident(db, id));
  })();
}

export const announceIncident = (bus: LiveBus, v: IncidentView): void => bus.toRooms([rooms.ops], SOCKET_EVENTS.opsIncident, { incidentId: v.id, status: v.status, outcome: v.recovery?.outcome ?? null });

// ---- Live overview ----------------------------------------------------------------------------------------------------------

const STATUS_ORDER: Record<IncidentRow["status"], number> = { unresolved: 0, open: 1, recovered: 2, closed: 3 };

/** Everything the live console shows: today's routes with positions, and every incident, with unresolved ones first and never filtered out. */
export function opsLive(db: Db): OpsLiveResponse {
  const today = todayIst();
  const routeRows = db.select().from(routePlans).where(and(eq(routePlans.serviceDate, today), ne(routePlans.status, "cancelled"), ne(routePlans.status, "completed"))).orderBy(routePlans.startsAt, routePlans.id).all();
  const routes: LiveRouteView[] = [];
  for (const r of routeRows) {
    const snap = loadRoute(db, r.id);
    if (!snap) continue;
    const refs = snap.trips.map((t) => ({ id: t.id, state: t.state }));
    if (routeFinished(refs)) continue;
    const started = routeStarted(refs);
    const driver = r.driverId ? db.select({ name: drivers.name }).from(drivers).where(eq(drivers.id, r.driverId)).get() : undefined;
    const vehicle = r.vehicleId ? db.select().from(vehicles).where(eq(vehicles.id, r.vehicleId)).get() : undefined;
    const open = snap.trips.filter((t) => !FINAL_STATES.includes(t.state));
    const cancellable = open.length > 0 && !open.some((t) => t.state === "in_transit") && open.some((t) => driverTransition("cant_do", t.state));
    routes.push({
      routeId: r.id, driverId: r.driverId, driverName: driver?.name ?? null, vehicle: vehicle ? `${vehicle.type} ${vehicle.registration}` : "No vehicle",
      direction: r.direction, started, startsAt: r.startsAt ?? "", endsAt: r.endsAt ?? "", position: started && r.driverId ? currentPosition(db, r.driverId, r.id) : null,
      riders: snap.trips.map((t) => ({ tripId: t.id, riderName: t.firstName, state: t.state, stateLabel: TRIP_STATE_LABELS[t.state] })),
      stops: snap.stops.map((s) => ({ seq: s.seq, label: s.label, lat: s.lat, lng: s.lng, stopType: s.stopType, done: started && stopDone(s, refs) })),
      replacement: r.id.startsWith("rp_rec_"), cancellable,
    });
  }
  const all = db.select().from(incidents).orderBy(desc(incidents.createdAt), desc(incidents.id)).all()
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.createdAt.localeCompare(a.createdAt));
  const views = all.map((i) => incidentView(db, i));
  const count = (s: IncidentRow["status"]) => all.filter((i) => i.status === s).length;
  return {
    now: now().toISOString(), today, routes, incidents: views,
    counts: { activeRoutes: routes.filter((r) => r.started).length, unresolved: count("unresolved"), open: count("open"), recovered: count("recovered") },
    partnerFleet: { name: "Metro Partner Fleet (simulated)" },
  };
}

