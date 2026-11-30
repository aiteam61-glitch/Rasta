import { and, desc, eq, inArray, ne } from "drizzle-orm";
import {
  DEFAULT_PLANNER_CONFIG, canTransition, type PlannerConfig, type PlannerResultView, type PlannerRunSummary, type PlannerRunView, type VehicleType,
} from "@rasta/shared";
import { now, todayIst } from "../../clock.js";
import type { Db, DbHandle } from "../../db/client.js";
import {
  auditLogs, children, drivers, notifications, plannerRuns, poolApprovals, places, riders, routePlans, routeStops, subscriptions, tripEvents, trips, vehicles,
} from "../../db/schema.js";
import { HttpError } from "../../http.js";
import { driverEligibility } from "../../services/eligibility.js";
import { recipientsFor } from "../../services/recipients.js";
import { notifyTripEvent, queueForPush } from "../notifications/pipeline.js";
import { densifyPath } from "../tracking/geo.js";
import { planRoutes, type BusyInterval, type PlannerDriver, type PlannerPlace, type PlannerTrip } from "./planner.js";

export interface RunOptions {
  /** The service date to plan (YYYY-MM-DD). Tonight's run plans tomorrow. */
  date: string;
  /** A preview computes the plan and changes nothing. */
  commit: boolean;
  actorUserId: string | null;
  config?: Partial<PlannerConfig>;
}

/** Everything the pure planner needs for one date, read from the database. */
export function loadPlannerInput(db: Db, date: string, onlyTripIds?: string[]): { trips: PlannerTrip[]; drivers: PlannerDriver[]; busy: BusyInterval[] } {
  const placeMap = new Map(db.select().from(places).all().map((p) => [p.id, p]));
  const toPlace = (id: string): PlannerPlace => {
    const p = placeMap.get(id)!;
    return { id: p.id, label: p.label, lat: p.lat, lng: p.lng };
  };

  // Normally only trips that are still waiting for a driver: assigned and locked trips are never replanned.
  // Dispatch recovery names the trips that lost their driver instead, whatever state they are in.
  const rows = onlyTripIds
    ? db.select().from(trips).where(and(eq(trips.serviceDate, date), inArray(trips.id, onlyTripIds.length > 0 ? onlyTripIds : ["-"]))).all()
    : db.select().from(trips).where(and(eq(trips.serviceDate, date), eq(trips.state, "scheduled"))).all();
  const subMap = new Map(db.select().from(subscriptions).all().map((s) => [s.id, s]));
  const riderMap = new Map(db.select().from(riders).all().map((r) => [r.id, r]));
  const family = new Map(db.select().from(children).all().map((c) => [c.riderId, c.familyKey]));
  const approvals = new Set(db.select().from(poolApprovals).all().map((a) => `${a.poolId}|${a.riderId}`));

  // Continuity: the driver who most recently completed a trip with each rider.
  const previous = new Map<string, string>();
  const history = db
    .select({ riderId: trips.riderId, driverId: routePlans.driverId, date: routePlans.serviceDate, planId: routePlans.id })
    .from(trips)
    .innerJoin(routePlans, eq(routePlans.id, trips.routePlanId))
    .where(and(eq(trips.state, "completed")))
    .all()
    .sort((a, b) => b.date.localeCompare(a.date) || b.planId.localeCompare(a.planId));
  for (const h of history) if (h.driverId && !previous.has(h.riderId)) previous.set(h.riderId, h.driverId);

  const plannerTrips: PlannerTrip[] = rows.map((t) => {
    const sub = subMap.get(t.subscriptionId)!;
    const rider = riderMap.get(t.riderId)!;
    const approvedPoolId = sub.mode === "pool" && sub.poolId && approvals.has(`${sub.poolId}|${t.riderId}`) ? sub.poolId : null;
    return {
      id: t.id, riderId: t.riderId, riderName: rider.name, direction: t.direction, serviceDate: t.serviceDate, windowStart: t.windowStart, windowEnd: t.windowEnd,
      dayOffset: t.dayOffset, vehicleClass: sub.vehicleClass as VehicleType, mode: sub.mode, approvedPoolId, householdKey: family.get(t.riderId) ?? t.riderId,
      home: toPlace(sub.originPlaceId), destination: toPlace(sub.destinationPlaceId), previousDriverId: previous.get(t.riderId) ?? null,
    };
  });

  const vehicleMap = new Map(db.select().from(vehicles).all().map((v) => [v.id, v]));
  const plannerDrivers: PlannerDriver[] = db.select().from(drivers).all().flatMap((d) => {
    const v = d.vehicleId ? vehicleMap.get(d.vehicleId) : undefined;
    const home = d.homePlaceId ? placeMap.get(d.homePlaceId) : undefined;
    if (!v || !home) return [];
    const e = driverEligibility(db, d.id, date);
    return [{ id: d.id, name: d.name, vehicleId: v.id, vehicleType: v.type, registration: v.registration, capacity: v.capacity, standby: d.isStandby, reliability: d.reliability, home: { lat: home.lat, lng: home.lng }, eligible: e.eligible, ineligibleReasons: e.reasons }];
  });

  // Routes already committed for this date keep their drivers busy, so a later run cannot double-book them.
  const busy: BusyInterval[] = db
    .select({ driverId: routePlans.driverId, startsAt: routePlans.startsAt, endsAt: routePlans.endsAt })
    .from(routePlans)
    .where(and(eq(routePlans.serviceDate, date), ne(routePlans.status, "cancelled")))
    .all()
    .flatMap((r) => (r.driverId && r.startsAt && r.endsAt ? [{ driverId: r.driverId, startMin: Date.parse(r.startsAt) / 60_000, endMin: Date.parse(r.endsAt) / 60_000 }] : []));

  return { trips: plannerTrips, drivers: plannerDrivers, busy };
}

export function runPlanner(handle: DbHandle, opts: RunOptions): PlannerRunView {
  const { db, sqlite } = handle;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.date) || Number.isNaN(Date.parse(`${opts.date}T00:00:00Z`))) throw new HttpError(400, "validation_failed", "Use a date like 2026-12-01.");
  if (opts.date < todayIst()) throw new HttpError(400, "date_in_past", "The planner can only plan today or a later date.");

  const cfg: PlannerConfig = { ...DEFAULT_PLANNER_CONFIG, ...opts.config, weights: { ...DEFAULT_PLANNER_CONFIG.weights, ...opts.config?.weights } };
  const input = loadPlannerInput(db, opts.date);
  const t0 = performance.now();
  const result: PlannerResultView = planRoutes({ serviceDate: opts.date, ...input }, cfg);
  const executionMs = Math.max(1, Math.round(performance.now() - t0));
  const stamp = now().toISOString();
  const assignedTrips = result.routes.reduce((n, r) => n + r.tripIds.length, 0);

  if (!opts.commit) {
    return { ...result, id: "preview", serviceDate: opts.date, status: "preview", createdAt: stamp, actorUserId: opts.actorUserId, inputTrips: input.trips.length, assignedTrips, executionMs, config: cfg };
  }

  return sqlite.transaction((): PlannerRunView => {
    const n = db.select({ id: plannerRuns.id }).from(plannerRuns).where(eq(plannerRuns.serviceDate, opts.date)).all().length + 1;
    const runId = `run_${opts.date}_${String(n).padStart(2, "0")}`;
    const idFor = (provisional: string) => `rp_${runId}_${provisional.slice(1)}`;
    const subs = new Map(db.select().from(subscriptions).all().map((s) => [s.id, s]));
    const tripRows = new Map(db.select().from(trips).where(inArray(trips.id, input.trips.map((t) => t.id).concat("none"))).all().map((t) => [t.id, t]));
    const riderOf = new Map(input.trips.map((t) => [t.id, t]));

    // Rename provisional route ids so the stored plans, stops and the run log all agree.
    const routes = result.routes.map((r) => ({ ...r, id: idFor(r.id) }));

    for (const r of routes) {
      db.insert(routePlans).values({
        id: r.id, serviceDate: opts.date, direction: r.direction, driverId: r.driverId, vehicleId: r.vehicleId, status: "published", explanation: r.explanation,
        plannerRunId: runId, score: r.score.total, startsAt: r.startsAt, endsAt: r.endsAt, waypoints: waypointsFor(r, input.drivers), createdAt: stamp,
      }).run();
      for (const s of r.stops) {
        db.insert(routeStops).values({ id: `${r.id}_s${s.seq}`, routePlanId: r.id, tripId: s.tripId, seq: s.seq, placeId: s.placeId, stopType: s.stopType, plannedTime: s.plannedTime }).run();
      }
      for (const tripId of r.tripIds) {
        const trip = tripRows.get(tripId)!;
        if (!canTransition(trip.state, "assigned")) throw new Error(`Trip ${tripId} cannot move from ${trip.state} to assigned`);
        db.update(trips).set({ state: "assigned", routePlanId: r.id }).where(eq(trips.id, tripId)).run();
        const evId = `ev_${runId}_${tripId}`;
        db.insert(tripEvents).values({
          id: evId, tripId, type: "assigned", actorUserId: opts.actorUserId, idempotencyKey: `plan:${runId}:${tripId}`,
          payload: JSON.stringify({ routeId: r.id, driverId: r.driverId, vehicleId: r.vehicleId, score: r.score.total }), createdAt: stamp,
        }).run();

        // Tell the people who care. Driver details are seeded demo records, not a real verification.
        const t = riderOf.get(tripId)!;
        notifyTripEvent(db, {
          eventId: evId, type: "assigned", tripId, at: stamp,
          context: { driverName: r.driverName, vehicleType: r.vehicleType, registration: r.registration, windowStart: t.windowStart, windowEnd: t.windowEnd, date: opts.date },
        });
      }
    }

    // Trips with no driver stay 'scheduled'. Their riders are told honestly that nothing is confirmed.
    for (const u of result.unassigned) {
      const trip = tripRows.get(u.tripId)!;
      const sub = subs.get(trip.subscriptionId)!;
      for (const userId of recipientsFor(db, trip.riderId, sub.ownerUserId)) {
        const row = {
          id: `nt_unassigned_${u.tripId}_${userId}`, userId, tripId: u.tripId, type: "trip_unassigned", title: "We're arranging an update",
          body: `We haven't confirmed a driver for ${u.riderName}'s ${u.direction === "outbound" ? "outbound" : "return"} ride on ${opts.date} yet. Operations is looking into it and we'll tell you what is confirmed.`,
          dedupeKey: `unassigned:${u.tripId}:${userId}`, priority: "normal" as const, readAt: null, createdAt: stamp,
        };
        if (db.insert(notifications).values(row).onConflictDoNothing().run().changes > 0) {
          queueForPush({ id: row.id, userId, type: row.type, title: row.title, body: row.body, tripId: u.tripId, priority: "normal", createdAt: stamp, readAt: null });
        }
      }
    }

    const view: PlannerRunView = {
      ...result, routes, id: runId, serviceDate: opts.date, status: "committed", createdAt: stamp, actorUserId: opts.actorUserId, inputTrips: input.trips.length, assignedTrips, executionMs, config: cfg,
    };
    db.insert(plannerRuns).values({
      id: runId, serviceDate: opts.date, actorUserId: opts.actorUserId, inputTrips: input.trips.length, groupCount: result.groups.length, routeCount: routes.length,
      assignedTrips, unassignedCount: result.unassigned.length, warnings: JSON.stringify(result.warnings), executionMs, travelSource: result.travelSource,
      config: JSON.stringify(cfg), result: JSON.stringify({ groups: view.groups, routes: view.routes, unassigned: view.unassigned, warnings: view.warnings, travelSource: view.travelSource }), createdAt: stamp,
    }).run();
    db.insert(auditLogs).values({
      id: `aud_${runId}`, actorUserId: opts.actorUserId, action: "planner.run", entityType: "planner_run", entityId: runId, before: null,
      after: JSON.stringify({ routes: routes.length, assignedTrips, unassigned: result.unassigned.length }), reason: opts.actorUserId ? "Manual planner run" : "Scheduled planner run", createdAt: stamp,
    }).run();
    return view;
  })();
}

export function listPlannerRuns(db: Db): PlannerRunSummary[] {
  return db.select().from(plannerRuns).orderBy(desc(plannerRuns.createdAt), desc(plannerRuns.id)).limit(30).all().map((r) => ({
    id: r.id, serviceDate: r.serviceDate, status: "committed" as const, createdAt: r.createdAt, inputTrips: r.inputTrips, routeCount: r.routeCount, assignedTrips: r.assignedTrips, unassignedCount: r.unassignedCount,
  }));
}

export function getPlannerRun(db: Db, id: string): PlannerRunView {
  const r = db.select().from(plannerRuns).where(eq(plannerRuns.id, id)).get();
  if (!r) throw new HttpError(404, "not_found", "No such planner run.");
  const body = JSON.parse(r.result) as PlannerResultView;
  return { ...body, id: r.id, serviceDate: r.serviceDate, status: "committed", createdAt: r.createdAt, actorUserId: r.actorUserId, inputTrips: r.inputTrips, assignedTrips: r.assignedTrips, executionMs: r.executionMs, config: JSON.parse(r.config) as PlannerConfig };
}

/** Cached geometry for a route: from the driver's home through every stop, a point about every 60 m. Straight segments (Demo: no routing service). */
export function waypointsFor(route: PlannerResultView["routes"][number], drivers: PlannerDriver[]): string {
  const home = drivers.find((d) => d.id === route.driverId)?.home;
  const corners = [...(home ? [home] : []), ...route.stops.map((s) => ({ lat: s.lat, lng: s.lng }))];
  const dense = densifyPath(corners, 60).map((p) => ({ lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6 }));
  return JSON.stringify(dense);
}
