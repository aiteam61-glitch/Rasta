import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import {
  SOCKET_EVENTS, TRIP_STATE_LABELS, locationMessageSchema,
  type DriverCard, type OpsLocationEvent, type SessionUser, type TimelineStep, type TripLiveView, type TripLocationEvent, type TripPlace, type TripStaleEvent, type TripState, type TripStateEvent,
} from "@rasta/shared";
import type { Db, DbHandle } from "../../db/client.js";
import { driverPositions, drivers, locationPings, riders, routePlans, tripEvents, trips, users, vehicles } from "../../db/schema.js";
import { HttpError } from "../../http.js";
import { canViewRider } from "../../services/access.js";
import { driverEligibility } from "../../services/eligibility.js";
import { stopDone } from "../trips/state-machine.js";
import { assignmentsFor } from "../../services/rider-trips.js";
import { activeRouteId, buildRouteView, currentPosition, loadRoute, type StateChange } from "../driver/service.js";
import { distanceMeters, etaMinutes, isImpossibleJump, isStale } from "./geo.js";
import { rooms, type LiveBus } from "./live-bus.js";

const ACTIVE: TripState[] = ["en_route", "at_pickup", "boarded", "in_transit", "at_destination"];
/** A reading older than this, or this far in the future, is not believed. */
const MAX_READING_AGE_MS = 120_000;
const MAX_READING_FUTURE_MS = 60_000;

export type IngestResult =
  | {
      ok: true;
      routeId: string;
      driverId: string;
      receivedAt: string;
      recordedAt: string;
      lat: number;
      lng: number;
      source: "device" | "simulator";
      geofence: { stopSeq: number; distanceMeters: number; message: string } | null;
    }
  | { ok: false; code: string; message: string };

const fail = (code: string, message: string): IngestResult => ({ ok: false, code, message });

/**
 * Validates one location message from a driver client and stores it. The checks, in order: the shape, that the sender is a driver,
 * that they have a route under way (location is only collected during active trips), that the reading is recent, and that it is
 * not an impossible jump from the last one. On success the latest position is saved and the arrival geofence is checked.
 */
export function ingestLocation({ db, sqlite }: DbHandle, user: SessionUser, raw: unknown, nowMs: number): IngestResult {
  const parsed = locationMessageSchema.safeParse(raw);
  if (!parsed.success) return fail("invalid_message", parsed.error.issues.map((i) => `${i.path.join(".") || "message"}: ${i.message}`).join("; "));
  const msg = parsed.data;
  if (user.role !== "driver") return fail("forbidden", "Only drivers can send a location.");
  const driver = db.select().from(drivers).where(eq(drivers.userId, user.id)).get();
  if (!driver) return fail("forbidden", "No driver profile for this account.");

  const routeId = activeRouteId(db, driver.id);
  if (!routeId) return fail("no_active_route", "Location is only accepted while a route is under way. Start your route first.");

  const recordedMs = msg.recordedAt ? Date.parse(msg.recordedAt) : nowMs;
  if (nowMs - recordedMs > MAX_READING_AGE_MS) return fail("old_reading", "That reading is too old to use.");
  if (recordedMs - nowMs > MAX_READING_FUTURE_MS) return fail("future_reading", "That reading is timestamped in the future. Check the device clock.");

  const prev = db.select().from(driverPositions).where(and(eq(driverPositions.driverId, driver.id), eq(driverPositions.routePlanId, routeId))).get();
  if (prev && isImpossibleJump({ lat: prev.lat, lng: prev.lng, atMs: Date.parse(prev.receivedAt) }, { lat: msg.lat, lng: msg.lng, atMs: nowMs })) {
    return fail("impossible_jump", "That position is too far from the last one to be real, so it was ignored.");
  }

  const receivedAt = new Date(nowMs).toISOString();
  const recordedAt = new Date(recordedMs).toISOString();
  sqlite.transaction(() => {
    const row = { routePlanId: routeId, lat: msg.lat, lng: msg.lng, accuracy: msg.accuracy ?? null, speedKmph: msg.speedKmph ?? null, heading: msg.heading ?? null, recordedAt, receivedAt, source: msg.source, staleNotified: false };
    db.insert(driverPositions).values({ driverId: driver.id, ...row }).onConflictDoUpdate({ target: driverPositions.driverId, set: row }).run();
    db.insert(locationPings).values({ id: `lp_${randomUUID()}`, routePlanId: routeId, driverId: driver.id, lat: msg.lat, lng: msg.lng, simulated: msg.source === "simulator", recordedAt }).run();
  })();

  // The geofence only asks. The driver's own confirmation is what changes a trip's state.
  const prompt = buildRouteView(db, routeId).next;
  const geofence = prompt?.arrivalPrompt ? { stopSeq: prompt.stopSeq, distanceMeters: prompt.arrivalPrompt.distanceMeters, message: prompt.arrivalPrompt.message } : null;
  return { ok: true, routeId, driverId: driver.id, receivedAt, recordedAt, lat: msg.lat, lng: msg.lng, source: msg.source, geofence };
}

// ---- Broadcast (authorised rooms only) ---------------------------------------------------------------------------------------

/** The stop a rider's trip is heading for next: their pickup, or their drop-off. */
function targetStop(snap: NonNullable<ReturnType<typeof loadRoute>>, trip: { id: string; state: TripState }) {
  const pickup = trip.state === "assigned" || trip.state === "en_route" || trip.state === "at_pickup";
  return snap.stops.find((s) => s.stopType === (pickup ? "pickup" : "dropoff") && (s.tripId === trip.id || s.tripId === null));
}

/** Time spent at each stop on the way, in minutes: the driver waits for riders to board or get off. */
const DWELL_MINUTES = 2;

/**
 * How far and how long the vehicle still has to go before it reaches this rider's next stop. It follows the route through every
 * stop that is not finished yet (other children's pickups come first), adding a short wait at each. Straight lines at an assumed
 * speed (Demo): there is no routing service.
 */
export function remainingToRider(snap: NonNullable<ReturnType<typeof loadRoute>>, trip: { id: string; state: TripState }, from: { lat: number; lng: number }) {
  const target = targetStop(snap, trip);
  if (!target) return null;
  const refs = snap.trips.map((t) => ({ id: t.id, state: t.state }));
  const path = snap.stops.filter((s) => s.seq <= target.seq && (s.seq === target.seq || !stopDone(s, refs)));
  let meters = 0;
  let prev: { lat: number; lng: number } = from;
  for (const s of path) {
    meters += distanceMeters(prev, s);
    prev = s;
  }
  const intermediate = Math.max(0, path.length - 1);
  return { meters: Math.round(meters), minutes: etaMinutes(meters) + intermediate * DWELL_MINUTES };
}

/**
 * Sends a position to the rider and guardians of each active trip on the route (one message per rider, naming only their own trip),
 * and to operations. Nobody else is in those rooms, so nobody else receives it.
 */
export function broadcastLocation(db: Db, bus: LiveBus, r: Extract<IngestResult, { ok: true }>): void {
  const snap = loadRoute(db, r.routeId);
  if (!snap) return;
  const active = snap.trips.filter((t) => ACTIVE.includes(t.state));
  for (const t of active) {
    const left = remainingToRider(snap, t, r);
    const payload: TripLocationEvent = {
      tripId: t.id, lat: r.lat, lng: r.lng, recordedAt: r.recordedAt, receivedAt: r.receivedAt, source: r.source,
      etaMinutes: left?.minutes ?? null, distanceMeters: left?.meters ?? null,
    };
    bus.toRooms([rooms.rider(t.riderId)], SOCKET_EVENTS.tripLocation, payload);
  }
  const ops: OpsLocationEvent = { routePlanId: r.routeId, driverId: r.driverId, tripIds: active.map((t) => t.id), lat: r.lat, lng: r.lng, recordedAt: r.recordedAt, receivedAt: r.receivedAt, source: r.source };
  bus.toRooms([rooms.ops], SOCKET_EVENTS.opsLocation, ops);
}

/** After a driver action: tell each affected rider (their own trip only), the driver's other screens and operations. */
export function broadcastStateChanges(bus: LiveBus, changes: StateChange[]): void {
  for (const c of changes) {
    const payload: TripStateEvent = { tripId: c.tripId, state: c.to, stateLabel: TRIP_STATE_LABELS[c.to], eventType: c.eventType, at: c.at };
    bus.toRooms([rooms.rider(c.riderId), rooms.driver(c.driverId)], SOCKET_EVENTS.tripState, payload);
    bus.toRooms([rooms.ops], SOCKET_EVENTS.opsState, { ...payload, routeId: c.routeId, driverId: c.driverId, riderId: c.riderId });
  }
}

/**
 * Marks a position stale once the server has heard nothing for 20 seconds, and tells riders and operations once per outage.
 * Takes the time as an argument so it can be tested without waiting. Returns how many routes were newly flagged.
 */
export function sweepStale({ db }: DbHandle, bus: LiveBus, nowMs: number): number {
  let flagged = 0;
  for (const p of db.select().from(driverPositions).where(eq(driverPositions.staleNotified, false)).all()) {
    if (!isStale(Date.parse(p.receivedAt), nowMs)) continue;
    db.update(driverPositions).set({ staleNotified: true }).where(eq(driverPositions.driverId, p.driverId)).run();
    const snap = loadRoute(db, p.routePlanId);
    if (!snap) continue;
    flagged++;
    for (const t of snap.trips.filter((x) => ACTIVE.includes(x.state))) {
      const payload: TripStaleEvent = { tripId: t.id, lastUpdatedAt: p.receivedAt };
      bus.toRooms([rooms.rider(t.riderId), rooms.ops], SOCKET_EVENTS.tripStale, payload);
    }
  }
  return flagged;
}

// ---- Rider-facing read --------------------------------------------------------------------------------------------------------

const placeOf = (s: { label: string; lat: number; lng: number } | undefined): TripPlace | null => (s ? { label: s.label, lat: s.lat, lng: s.lng } : null);
const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");

function timelineFor(state: TripState, direction: "outbound" | "return", events: { type: string; createdAt: string }[]): TimelineStep[] {
  const at = (...types: string[]) => events.filter((e) => types.includes(e.type)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]?.createdAt ?? null;
  const steps: Omit<TimelineStep, "current">[] = [
    { key: "left_home", label: "Driver left home", done: !!at("en_route"), at: at("en_route"), detail: "On the way to pick up" },
    { key: "boarded", label: "Boarded", done: !!at("boarded"), at: at("boarded"), detail: null },
    { key: "on_the_way", label: "On the way", done: !!at("in_transit"), at: at("in_transit"), detail: direction === "outbound" ? "Heading to the destination" : "Heading home" },
    { key: "arrived", label: "Arrived", done: !!at("arrived_destination", "dropped"), at: at("arrived_destination", "dropped"), detail: null },
  ];
  const underWay = ACTIVE.includes(state);
  const firstOpen = steps.findIndex((x) => !x.done);
  return steps.map((x, i) => ({ ...x, current: underWay && i === firstOpen }));
}

const BANNERS: Partial<Record<TripState, (name: string) => string>> = {
  no_show: (n) => `${n} was marked as a no-show at pickup. Contact support if this is a mistake.`,
  exception: () => "There is a problem with this ride. Operations is arranging an update. Nothing is confirmed yet.",
  reassigned: () => "This ride is being reassigned. Operations is arranging an update. Nothing is confirmed yet.",
  cancelled: () => "This ride will not run.",
  skipped: () => "This ride was skipped.",
};

/** The latest position, driver, timeline and ETA for one trip, if the signed-in account may see this rider. */
export function tripLive(db: Db, user: SessionUser, tripId: string): TripLiveView {
  const trip = db.select().from(trips).where(eq(trips.id, tripId)).get();
  // A trip the account cannot see looks exactly like a trip that does not exist.
  if (!trip || !canViewRider(db, user, trip.riderId)) throw new HttpError(404, "not_found", "We couldn't find that ride.");
  const rider = db.select({ name: riders.name }).from(riders).where(eq(riders.id, trip.riderId)).get();
  const firstName = (rider?.name ?? "Your rider").split(" ")[0]!;
  const active = ACTIVE.includes(trip.state);
  const route = trip.routePlanId ? db.select().from(routePlans).where(eq(routePlans.id, trip.routePlanId)).get() : undefined;
  const position = active && route?.driverId ? currentPosition(db, route.driverId, route.id) : null;
  const snap = route ? loadRoute(db, route.id) : null;

  let eta: number | null = null;
  let distance: number | null = null;
  if (position && snap) {
    const left = remainingToRider(snap, { id: trip.id, state: trip.state }, position);
    eta = left?.minutes ?? null;
    distance = left?.meters ?? null;
  }
  const assignment = trip.routePlanId ? (assignmentsFor(db, [trip.routePlanId]).get(trip.routePlanId) ?? null) : null;

  // Only this rider's own two ends of the journey are shown: never another child's home.
  const own = snap?.stops.filter((s) => s.tripId === trip.id || s.tripId === null) ?? [];
  const pickup = placeOf(own.find((s) => s.stopType === "pickup"));
  const destination = placeOf(own.find((s) => s.stopType === "dropoff"));

  let driver: DriverCard | null = null;
  const driverRow = route?.driverId ? db.select().from(drivers).where(eq(drivers.id, route.driverId)).get() : undefined;
  if (driverRow) {
    const vehicleId = route?.vehicleId ?? driverRow.vehicleId;
    const vehicle = vehicleId ? db.select().from(vehicles).where(eq(vehicles.id, vehicleId)).get() : undefined;
    const eligibility = driverEligibility(db, driverRow.id, trip.serviceDate);
    // The driver's number is shared only while the ride is confirmed or under way.
    const callable = active || trip.state === "assigned";
    driver = {
      name: driverRow.name,
      initials: initialsOf(driverRow.name),
      vehicleType: vehicle?.type ?? "vehicle",
      registration: vehicle?.registration ?? "",
      phone: callable ? (db.select({ phone: users.phone }).from(users).where(eq(users.id, driverRow.userId)).get()?.phone ?? null) : null,
      verification: eligibility.eligible
        ? { approved: true, label: "Documents approved", detail: "Licence, badge, insurance, permit and fitness records are on file and in date. Demo: seeded records, not a real background check." }
        : { approved: false, label: "Documents need attention", detail: "Operations is checking this driver's documents. Demo: seeded records, not a real background check." },
    };
  }

  const events = db.select({ type: tripEvents.type, createdAt: tripEvents.createdAt }).from(tripEvents).where(eq(tripEvents.tripId, trip.id)).orderBy(asc(tripEvents.createdAt)).all();
  return {
    tripId: trip.id, state: trip.state, stateLabel: TRIP_STATE_LABELS[trip.state], direction: trip.direction, riderFirstName: firstName, active, position,
    etaMinutes: eta, distanceMeters: distance, assignment, driver, timeline: timelineFor(trip.state, trip.direction, events), pickup, destination,
    banner: BANNERS[trip.state]?.(firstName) ?? null, canSos: active,
  };
}

