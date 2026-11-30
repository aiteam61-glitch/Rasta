import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  CANT_DO_LABELS, GEOFENCE_METERS, TRIP_STATE_LABELS, addDays,
  type DriverActionName, type DriverActionRequest, type DriverActionResult, type DriverRouteView, type DriverRoutesResponse, type DriverStopView,
  type LivePosition, type NextStepView, type SessionUser, type TripEventType, type TripState,
} from "@rasta/shared";
import { liveNow, todayIst } from "../../clock.js";
import type { Db, DbHandle } from "../../db/client.js";
import {
  auditLogs, driverPositions, drivers, notifications, places, riders, routePlans, routeStops, tripEvents, trips, vehicles,
} from "../../db/schema.js";
import { HttpError } from "../../http.js";
import { createIncident } from "../dispatch/incidents.js";
import { handoverGate, handoverViewFor, onArrivedHome, type GateResult } from "../handover/service.js";
import { notifyTripEvent, opsUserIds, queueForPush } from "../notifications/pipeline.js";
import { densifyPath, distanceMeters, etaMinutes, isStale } from "../tracking/geo.js";
import {
  FINAL_STATES, autoInTransit, driverTransition, nextStop, primaryAction, refusalMessage, ridersToSetInTransit, routeFinished, routeStarted, stopDone,
  type StopRef, type TripRef,
} from "../trips/state-machine.js";

type RouteRow = typeof routePlans.$inferSelect;

const ACTIVE_STATES: TripState[] = ["en_route", "at_pickup", "boarded", "in_transit", "at_destination"];
const istDate = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 10);
const istTime = (d: Date) => d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

/** What happened, for realtime broadcast after the transaction commits. */
export interface StateChange {
  tripId: string;
  riderId: string;
  routeId: string;
  driverId: string;
  from: TripState;
  to: TripState;
  eventType: string;
  eventId: string;
  at: string;
}
export interface ActionOutcome {
  result: DriverActionResult;
  changes: StateChange[];
  /** Set when the route was given up: the incident dispatch recovery has to work on. */
  incidentId?: string;
}

export interface ActionOptions {
  /** Who is recorded as acting, when it is not the driver (operations simulating a cancellation). */
  actor?: SessionUser;
  source?: "driver" | "ops_simulated";
  /** Demo: what the simulated partner fleet will answer if dispatch has to ask it. */
  partnerFleet?: "available" | "unavailable";
}

export function driverForUser(db: Db, user: SessionUser) {
  const driver = db.select().from(drivers).where(eq(drivers.userId, user.id)).get();
  if (!driver) throw new HttpError(403, "forbidden", "No driver profile for this account.");
  return driver;
}

/** The route (if any) this driver is currently driving: published, with a rider under way. */
export function activeRouteId(db: Db, driverId: string): string | null {
  const plans = db.select().from(routePlans).where(and(eq(routePlans.driverId, driverId), inArray(routePlans.status, ["published", "locked"]))).all();
  for (const p of plans) {
    const t = db.select({ state: trips.state }).from(trips).where(eq(trips.routePlanId, p.id)).all();
    if (t.some((x) => ACTIVE_STATES.includes(x.state))) return p.id;
  }
  return null;
}

interface Snapshot {
  route: RouteRow;
  stops: (StopRef & { kind: "home" | "destination"; label: string; address: string; gateNote: string | null; lat: number; lng: number; plannedTime: string })[];
  trips: { id: string; riderId: string; firstName: string; state: TripState; direction: "outbound" | "return"; subscriptionId: string }[];
}

export function loadRoute(db: Db, routeId: string): Snapshot | null {
  const route = db.select().from(routePlans).where(eq(routePlans.id, routeId)).get();
  if (!route) return null;
  const stops = db
    .select({ seq: routeStops.seq, stopType: routeStops.stopType, tripId: routeStops.tripId, plannedTime: routeStops.plannedTime, label: places.label, address: places.address, gateNote: places.gateNote, lat: places.lat, lng: places.lng })
    .from(routeStops)
    .innerJoin(places, eq(places.id, routeStops.placeId))
    .where(eq(routeStops.routePlanId, routeId))
    .orderBy(asc(routeStops.seq))
    .all()
    .map((s) => ({ ...s, kind: (s.tripId ? "home" : "destination") as "home" | "destination" }));
  const tripRows = db
    .select({ id: trips.id, riderId: trips.riderId, state: trips.state, direction: trips.direction, subscriptionId: trips.subscriptionId, name: riders.name })
    .from(trips)
    .innerJoin(riders, eq(riders.id, trips.riderId))
    .where(eq(trips.routePlanId, routeId))
    .orderBy(asc(trips.id))
    .all();
  return { route, stops, trips: tripRows.map((t) => ({ id: t.id, riderId: t.riderId, firstName: t.name.split(" ")[0]!, state: t.state, direction: t.direction, subscriptionId: t.subscriptionId })) };
}

export function currentPosition(db: Db, driverId: string, routeId: string, nowMs = liveNow().getTime()): LivePosition | null {
  const p = db.select().from(driverPositions).where(and(eq(driverPositions.driverId, driverId), eq(driverPositions.routePlanId, routeId))).get();
  if (!p) return null;
  const received = Date.parse(p.receivedAt);
  return { lat: p.lat, lng: p.lng, recordedAt: p.recordedAt, receivedAt: p.receivedAt, secondsAgo: Math.max(0, Math.round((nowMs - received) / 1000)), stale: isStale(received, nowMs), source: p.source };
}

// ---- Route view ---------------------------------------------------------------------------------------------------------

export function buildRouteView(db: Db, routeId: string): DriverRouteView {
  const snap = loadRoute(db, routeId);
  if (!snap) throw new HttpError(404, "not_found", "No such route.");
  const { route, stops, trips: tripRows } = snap;
  const refs: TripRef[] = tripRows.map((t) => ({ id: t.id, state: t.state }));
  const started = routeStarted(refs);
  const completed = route.status === "completed" || routeFinished(refs);
  const pickupDate = stops[0] ? istDate(stops[0].plannedTime) : route.serviceDate;
  const vehicle = route.vehicleId ? db.select().from(vehicles).where(eq(vehicles.id, route.vehicleId)).get() : undefined;
  const position = route.driverId && started && !completed ? currentPosition(db, route.driverId, route.id) : null;

  let startBlockedReason: string | null = null;
  if (started) startBlockedReason = "This route has already started.";
  else if (route.status === "cancelled") startBlockedReason = "This route was cancelled.";
  else if (route.status !== "published" && route.status !== "locked") startBlockedReason = "This route is not open.";
  else if (pickupDate !== todayIst()) startBlockedReason = `This route runs on ${pickupDate}, so it cannot be started today.`;
  else {
    const other = route.driverId ? activeRouteId(db, route.driverId) : null;
    if (other && other !== route.id) startBlockedReason = "Finish your other route before starting this one.";
  }
  const canStart = !started && startBlockedReason === null;

  const nameOf = new Map(tripRows.map((t) => [t.id, t.firstName]));
  const stopViews: DriverStopView[] = stops.map((s) => {
    const here = s.tripId ? tripRows.filter((t) => t.id === s.tripId) : tripRows;
    return {
      seq: s.seq, kind: s.kind, stopType: s.stopType, label: s.label, address: s.address, gateNote: s.gateNote, lat: s.lat, lng: s.lng, plannedTime: s.plannedTime,
      done: started && stopDone(s, refs),
      riders: here.map((t) => ({
        tripId: t.id, firstName: t.firstName, state: t.state, stateLabel: TRIP_STATE_LABELS[t.state],
        ...(s.stopType === "dropoff" && t.direction === "return" ? { handover: handoverViewFor(db, t.id) } : {}),
      })),
    };
  });

  let next: NextStepView | null = null;
  if (!started && !completed && stops[0]) {
    next = {
      stopSeq: 0, progress: `Stop 1 of ${stops.length}`, title: canStart ? "Start the route" : "Route not started",
      detail: `First pickup: ${stops[0].label}${stops[0].address ? `, ${stops[0].address}` : ""}`,
      primary: canStart ? { action: "start", label: "Start route", tripIds: [] } : null, noShow: [], distanceMeters: null, etaMinutes: null, arrivalPrompt: null,
    };
  } else if (started && !completed) {
    const nx = nextStop(stops, refs);
    if (nx) {
      const { stop, needs } = nx;
      const primary = primaryAction(needs)!;
      const names = primary.tripIds.map((id) => nameOf.get(id)!);
      const shared = stop.tripId === null;
      const who = names.join(" and ");
      const title =
        primary.action === "board" ? `${who} is here`
          : stop.stopType === "pickup" ? (shared ? `Pick up at ${stop.label}${names.length > 1 ? ` (${names.length} riders)` : ""}` : `Pick up ${who}`)
            : shared ? `Drop off at ${stop.label}` : `Drop off ${who}`;
      const distance = position ? Math.round(distanceMeters(position, stop)) : null;
      const prompt = primary.action === "arrive" && position && !position.stale && distance !== null && distance <= GEOFENCE_METERS
        ? { distanceMeters: distance, message: `You're about ${distance} m from ${stop.label}. Confirm arrival?` }
        : null;
      next = {
        stopSeq: stop.seq, progress: `Stop ${stop.seq + 1} of ${stops.length}`, title,
        detail: `${stop.address}${stop.gateNote ? ` · ${stop.gateNote}` : ""} · planned ${istTime(new Date(stop.plannedTime))}`,
        primary: { action: primary.action, label: primary.action === "arrive" ? "Arrived" : primary.action === "board" ? `Mark ${who} boarded` : "Dropped", tripIds: primary.tripIds },
        noShow: needs.board.map((id) => ({ tripId: id, firstName: nameOf.get(id)! })),
        distanceMeters: distance, etaMinutes: distance === null ? null : etaMinutes(distance), arrivalPrompt: prompt,
      };
    }
  }

  return {
    id: route.id, serviceDate: route.serviceDate, pickupDate, direction: route.direction, status: route.status, startsAt: route.startsAt ?? route.createdAt, endsAt: route.endsAt ?? route.createdAt,
    vehicle: vehicle ? { type: vehicle.type, registration: vehicle.registration, capacity: vehicle.capacity } : { type: "unknown", registration: "", capacity: 0 },
    started, completed, canStart, startBlockedReason, stops: stopViews, next, position,
  };
}

/**
 * The route's cached geometry: from the driver's home through every stop, a point about every 60 m. Straight segments (Demo: no routing
 * service). The simulator drives along it. Routes planned before geometry was cached get it computed here.
 */
export function routeWaypoints(db: Db, user: SessionUser, routeId: string): { lat: number; lng: number }[] {
  const driver = driverForUser(db, user);
  const snap = loadRoute(db, routeId);
  if (!snap || snap.route.driverId !== driver.id) throw new HttpError(404, "not_found", "We couldn't find that route.");
  if (snap.route.waypoints) return JSON.parse(snap.route.waypoints) as { lat: number; lng: number }[];
  const home = driver.homePlaceId ? db.select().from(places).where(eq(places.id, driver.homePlaceId)).get() : undefined;
  return densifyPath([...(home ? [{ lat: home.lat, lng: home.lng }] : []), ...snap.stops.map((s) => ({ lat: s.lat, lng: s.lng }))], 60);
}

/** Today's route and the ones coming up, for the signed-in driver only. */
export function listDriverRoutes(db: Db, user: SessionUser): DriverRoutesResponse {
  const driver = driverForUser(db, user);
  const today = todayIst();
  const plans = db.select().from(routePlans).where(and(eq(routePlans.driverId, driver.id), inArray(routePlans.status, ["published", "locked", "completed"]))).all();
  const views = plans
    .filter((p) => p.serviceDate >= addDays(today, -1))
    .map((p) => buildRouteView(db, p.id))
    .filter((v) => v.pickupDate >= today)
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || a.id.localeCompare(b.id));
  return { today, now: liveNow().toISOString(), routes: views };
}

// ---- Actions ------------------------------------------------------------------------------------------------------------

const EVENTS_FOR: Record<DriverActionName, string[]> = {
  start: ["en_route"], arrive: ["arrived_pickup", "arrived_destination"], board: ["boarded"], no_show: ["no_show"], drop: ["dropped"], cant_do: ["reassigned", "exception"],
};

/**
 * One driver action on a route: validated against the state machine, saved as events with actor, time and location, and safe to retry.
 * All the trips named change together or not at all. The same idempotency key never records an action twice.
 */
export function applyDriverAction({ db, sqlite }: DbHandle, user: SessionUser, routeId: string, body: DriverActionRequest, opts: ActionOptions = {}): ActionOutcome {
  const actor = opts.actor ?? user;
  let incidentId: string | undefined;
  const gates = new Map<string, GateResult>();
  const driver = driverForUser(db, user);
  const snap = loadRoute(db, routeId);
  // A route that is not yours looks exactly like a route that does not exist.
  if (!snap || snap.route.driverId !== driver.id) throw new HttpError(404, "not_found", "We couldn't find that route.");
  const { route } = snap;
  const keyFor = (tripId: string, suffix = "") => `act:${user.id}:${body.idempotencyKey}:${tripId}${suffix}`;

  // Retry of an action that already happened: return what it did, change nothing.
  const prior = snap.trips.length > 0 ? db.select().from(tripEvents).where(inArray(tripEvents.idempotencyKey, snap.trips.map((t) => keyFor(t.id)))).get() : undefined;
  if (prior) {
    if (!EVENTS_FOR[body.action].includes(prior.type)) throw new HttpError(409, "key_reuse", "That idempotency key was already used for a different action.");
    return { result: { routeId, replayed: true, changes: [], route: buildRouteView(db, routeId) }, changes: [] };
  }

  if (route.status !== "published" && route.status !== "locked") throw new HttpError(409, "route_not_active", "This route has ended or was cancelled.");

  // Which trips does this action touch, and may each move?
  let targets: Snapshot["trips"];
  if (body.action === "start") {
    targets = snap.trips.filter((t) => t.state === "assigned");
    if (targets.length === 0) throw new HttpError(409, "invalid_transition", "This route has already started.");
    const pickupDate = snap.stops[0] ? istDate(snap.stops[0].plannedTime) : route.serviceDate;
    if (pickupDate !== todayIst()) throw new HttpError(409, "route_not_today", `This route runs on ${pickupDate}, so it cannot be started today.`);
    const other = activeRouteId(db, driver.id);
    if (other && other !== routeId) throw new HttpError(409, "another_route_active", "Finish your other route before starting this one.");
  } else if (body.action === "cant_do") {
    const open = snap.trips.filter((t) => !FINAL_STATES.includes(t.state));
    const inTransit = open.find((t) => t.state === "in_transit");
    if (inTransit) throw new HttpError(409, "invalid_transition", refusalMessage("cant_do", "in_transit"));
    targets = open.filter((t) => driverTransition("cant_do", t.state));
    if (targets.length === 0) throw new HttpError(409, "invalid_transition", "There is nothing left on this route to give up.");
  } else {
    targets = body.tripIds.map((id) => {
      const t = snap.trips.find((x) => x.id === id);
      if (!t) throw new HttpError(404, "trip_not_on_route", "That rider is not on this route.");
      return t;
    });
    for (const t of targets) {
      if (!driverTransition(body.action, t.state)) throw new HttpError(409, "invalid_transition", `${t.firstName}: ${refusalMessage(body.action, t.state)}`);
    }
    // A child is only dropped at home after a valid guardian handover (or under the self-drop rule). The server refuses otherwise, whatever the app sends.
    if (body.action === "drop") for (const t of targets) gates.set(t.id, handoverGate(db, t.id));
  }

  const at = liveNow().toISOString();
  // Where the driver was: what the app sent, else the last position we heard if it is recent, else unknown.
  const last = currentPosition(db, driver.id, routeId);
  const where = body.location
    ? { lat: body.location.lat, lng: body.location.lng, accuracy: body.location.accuracy ?? null, source: "client" as const }
    : last && last.secondsAgo <= 60 ? { lat: last.lat, lng: last.lng, accuracy: null, source: "last_known" as const } : null;

  const changes: StateChange[] = [];
  const record = (trip: Snapshot["trips"][number], to: TripState, eventType: string, key: string, extra: Record<string, unknown> = {}) => {
    const eventId = `ev_${randomUUID()}`;
    db.update(trips).set({ state: to }).where(eq(trips.id, trip.id)).run();
    db.insert(tripEvents).values({
      id: eventId, tripId: trip.id, type: eventType as never, actorUserId: actor.id, idempotencyKey: key, lat: where?.lat ?? null, lng: where?.lng ?? null,
      payload: JSON.stringify({ action: body.action, routeId, locationSource: where?.source ?? "none", accuracy: where?.accuracy ?? null, ...extra }), createdAt: at,
    }).run();
    changes.push({ tripId: trip.id, riderId: trip.riderId, routeId, driverId: driver.id, from: trip.state, to, eventType, eventId, at });
    trip.state = to;
  };

  sqlite.transaction(() => {
    for (const t of targets) {
      const tr = driverTransition(body.action, t.state)!;
      const gate = gates.get(t.id);
      const extra: Record<string, unknown> =
        body.action === "cant_do" ? { reason: body.reason, note: body.note ?? null, previousRouteId: routeId }
        : body.action === "board" ? { boardedBy: body.boardedBy ?? "tap" }
        : gate?.method ? { handover: { method: gate.method, guardianId: gate.receiver?.guardianId ?? null } }
        : {};
      record(t, tr.to, tr.event, keyFor(t.id), extra);
    }

    // Arriving at a child's home starts the clock on the handover codes (and sends them if they have not gone out yet).
    if (body.action === "arrive") for (const c of changes) if (c.eventType === "arrived_destination") onArrivedHome(db, c.tripId, at);

    // Once the last pickup is resolved, riders who boarded are on their way.
    if (body.action === "board" || body.action === "no_show") {
      const fresh = loadRoute(db, routeId)!.trips;
      for (const id of ridersToSetInTransit(fresh)) {
        const trip = fresh.find((x) => x.id === id)!;
        const tr = autoInTransit(trip.state)!;
        record(trip, tr.to, tr.event, keyFor(id, ":in_transit"), { auto: true });
      }
    }

    if (body.action === "cant_do") {
      db.update(routePlans).set({ status: "cancelled" }).where(eq(routePlans.id, routeId)).run();
      // The assignment is withdrawn: the trips no longer point at this driver's route. Finding a replacement is dispatch's job.
      db.update(trips).set({ routePlanId: null }).where(inArray(trips.id, targets.map((t) => t.id))).run();
      db.insert(auditLogs).values({
        id: `aud_${randomUUID()}`, actorUserId: actor.id, action: "driver.cant_do", entityType: "route_plan", entityId: routeId, before: JSON.stringify({ status: route.status }),
        after: JSON.stringify({ status: "cancelled", reason: body.reason, trips: targets.map((t) => t.id) }), reason: `${CANT_DO_LABELS[body.reason]}${body.note ? `: ${body.note}` : ""}`, createdAt: at,
      }).run();
      // The disruption is recorded as an incident straight away, so it is in the exception queue even if recovery cannot run.
      incidentId = createIncident(db, {
        id: `inc_cancel_${routeId}`, kind: "driver_cancelled", source: opts.source ?? "driver", severity: "high",
        title: `${driver.name} can't do the ${istTime(new Date(route.startsAt ?? snap.stops[0]?.plannedTime ?? at))} ${route.direction} route`,
        detail: `${CANT_DO_LABELS[body.reason]}${body.note ? `: ${body.note}` : ""}`, serviceDate: route.serviceDate, routeId, driverId: driver.id,
        tripIds: targets.map((t) => t.id), partnerFleet: opts.partnerFleet ?? "available", openedByUserId: actor.id, at,
      });
      for (const opId of opsUserIds(db)) {
        const row = {
          id: `nt_${randomUUID()}`, userId: opId, tripId: null, type: "driver_cant_do", title: `${driver.name} can't do a route`,
          body: `Route ${routeId} on ${route.serviceDate} (${targets.length} rider${targets.length > 1 ? "s" : ""}): ${CANT_DO_LABELS[body.reason]}. Dispatch is looking for a replacement: nothing is confirmed yet.`,
          dedupeKey: `cantdo:${routeId}:${opId}`, priority: "normal" as const, readAt: null, createdAt: at,
        };
        if (db.insert(notifications).values(row).onConflictDoNothing().run().changes > 0) queueForPush({ id: row.id, userId: opId, type: row.type, title: row.title, body: row.body, tripId: null, priority: "normal", createdAt: at, readAt: null });
      }
    }

    // Tell the riders and guardians. The text states only what has happened.
    for (const c of changes) {
      const gate = gates.get(c.tripId);
      notifyTripEvent(db, {
        eventId: c.eventId, type: c.eventType as TripEventType, tripId: c.tripId, at,
        context: { driverName: driver.name, ...(gate?.receiver ? { receiverName: gate.receiver.name } : {}), ...(gate?.method === "self_drop" ? { selfDrop: true } : {}) },
      });
    }

    // A finished route stops being tracked, and its last position is deleted: location is only kept while a trip is active.
    const after = loadRoute(db, routeId)!;
    if (body.action !== "cant_do" && routeFinished(after.trips.map((t) => ({ id: t.id, state: t.state })))) {
      db.update(routePlans).set({ status: "completed" }).where(eq(routePlans.id, routeId)).run();
    }
    const finalRoute = db.select().from(routePlans).where(eq(routePlans.id, routeId)).get()!;
    if (finalRoute.status === "completed" || finalRoute.status === "cancelled") db.delete(driverPositions).where(eq(driverPositions.driverId, driver.id)).run();
  })();

  return { result: { routeId, replayed: false, changes: changes.map((c) => ({ tripId: c.tripId, from: c.from, to: c.to, eventType: c.eventType })), route: buildRouteView(db, routeId) }, changes, ...(incidentId ? { incidentId } : {}) };
}
