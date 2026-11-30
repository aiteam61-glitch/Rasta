import {
  DEFAULT_PLANNER_CONFIG, haversineKm, pickupAt,
  type Direction, type DriverNote, type LatLng, type PlanStop, type PlannedGroupView, type PlannedRouteView, type PlannerConfig,
  type PlannerResultView, type RideMode, type ScoreBreakdown, type UnassignedView, type VehicleType,
} from "@rasta/shared";
import { orderStops, straightLineTravel, type TravelFn } from "./routing.js";

/**
 * The planner (PRD section 8). Pure: it reads only its input and returns a plan, so the same input always gives
 * the same output and it can be tested without a database.
 *
 * Order of work: group trips, split each group into bundles that are allowed to share a vehicle, then for each bundle
 * reject every driver who fails a hard constraint, order the stops, and score the drivers who are left.
 * A high score never overrides a hard constraint.
 */

export interface PlannerPlace extends LatLng {
  id: string;
  label: string;
}

export interface PlannerTrip {
  id: string;
  riderId: string;
  riderName: string;
  direction: Direction;
  serviceDate: string;
  windowStart: string;
  windowEnd: string;
  /** Days after the service date on which the pickup happens (night-shift returns). */
  dayOffset: number;
  vehicleClass: VehicleType;
  mode: RideMode;
  /** The pool this rider is APPROVED for. Null for solo riders and for riders who asked for a pool that has no approval. */
  approvedPoolId: string | null;
  /** Riders of one household (siblings) may share a vehicle even when solo; everyone else may not. */
  householdKey: string;
  home: PlannerPlace;
  destination: PlannerPlace;
  /** The driver who last completed a trip with this rider, for the continuity score. */
  previousDriverId: string | null;
}

export interface PlannerDriver {
  id: string;
  name: string;
  vehicleId: string;
  vehicleType: VehicleType;
  registration: string;
  /** Usable passenger seats. */
  capacity: number;
  standby: boolean;
  /** 0 to 1. */
  reliability: number;
  home: LatLng;
  /** Availability, document validity and vehicle state, already checked for the service date. */
  eligible: boolean;
  ineligibleReasons: string[];
}

/** A time a driver is already committed, in epoch minutes. */
export interface BusyInterval {
  driverId: string;
  startMin: number;
  endMin: number;
}

export interface PlannerInput {
  serviceDate: string;
  trips: PlannerTrip[];
  drivers: PlannerDriver[];
  busy: BusyInterval[];
}

interface Group {
  key: string;
  destination: PlannerPlace;
  direction: Direction;
  vehicleClass: VehicleType;
  trips: PlannerTrip[];
}

type Kind = "ok" | "ineligible" | "class" | "standby" | "capacity" | "window" | "ride_time" | "busy";
interface Evaluation {
  driver: PlannerDriver;
  kind: Kind;
  reason: string;
  built?: BuiltRoute;
  score?: ScoreBreakdown;
}

interface BuiltStop {
  trip: PlannerTrip | null;
  place: PlannerPlace;
  stopType: "pickup" | "dropoff";
  atMin: number;
}
interface BuiltRoute {
  stops: BuiltStop[];
  startMin: number;
  endMin: number;
  deadhead: number;
  rides: Record<string, number>;
  violation?: { kind: "window" | "ride_time"; text: string };
}

const startMin = (t: PlannerTrip) => pickupAt(t.serviceDate, t.dayOffset, t.windowStart).getTime() / 60_000;
const endMin = (t: PlannerTrip) => pickupAt(t.serviceDate, t.dayOffset, t.windowEnd).getTime() / 60_000;
/** Clock time in Asia/Kolkata for an epoch-minute value. */
export const clock = (min: number) => new Date(Math.round(min) * 60_000 + 330 * 60_000).toISOString().slice(11, 16);
const iso = (min: number) => new Date(Math.round(min) * 60_000).toISOString();
const round2 = (n: number) => Math.round(n * 100) / 100;
const label = (d: PlannerDriver) => `${d.name} (${d.id})`;

// ---- 1. Grouping --------------------------------------------------------------------------------------------------------

/** Trips go together when they share a destination, direction and vehicle class and their windows start within `groupWindowMinutes`. */
export function groupTrips(trips: PlannerTrip[], cfg: PlannerConfig): Group[] {
  const buckets = new Map<string, PlannerTrip[]>();
  for (const t of trips) {
    const k = `${t.destination.id}|${t.direction}|${t.vehicleClass}`;
    (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(t);
  }
  const groups: Group[] = [];
  for (const k of [...buckets.keys()].sort()) {
    const sorted = [...buckets.get(k)!].sort((a, b) => startMin(a) - startMin(b) || a.id.localeCompare(b.id));
    let cluster: PlannerTrip[] = [];
    let first = 0;
    const flush = () => {
      if (cluster.length === 0) return;
      const t0 = cluster[0]!;
      groups.push({ key: "", destination: t0.destination, direction: t0.direction, vehicleClass: t0.vehicleClass, trips: cluster });
      cluster = [];
    };
    for (const t of sorted) {
      if (cluster.length > 0 && startMin(t) - first > cfg.groupWindowMinutes) flush();
      if (cluster.length === 0) first = startMin(t);
      cluster.push(t);
    }
    flush();
  }
  groups.sort((a, b) => startMin(a.trips[0]!) - startMin(b.trips[0]!) || a.destination.id.localeCompare(b.destination.id) || a.direction.localeCompare(b.direction) || a.vehicleClass.localeCompare(b.vehicleClass));
  const seen = new Map<string, number>();
  for (const g of groups) {
    const base = `${g.direction}-${g.destination.id}-${g.vehicleClass}-${g.trips[0]!.windowStart.replace(":", "")}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    g.key = n === 1 ? base : `${base}-${n}`;
  }
  return groups;
}

/** Riders may share a vehicle only inside an approved pool, or as one household. Everyone else rides alone. */
function makeBundles(trips: PlannerTrip[]): PlannerTrip[][] {
  const m = new Map<string, PlannerTrip[]>();
  for (const t of trips) {
    const k = t.approvedPoolId ? `pool:${t.approvedPoolId}` : `household:${t.householdKey}`;
    (m.get(k) ?? m.set(k, []).get(k)!).push(t);
  }
  return [...m.keys()].sort().map((k) => [...m.get(k)!].sort((a, b) => a.id.localeCompare(b.id)));
}

// ---- 2. Route building (stop order, times, ride-time and window checks) ----------------------------------------------------

function buildRoute(driver: PlannerDriver, trips: PlannerTrip[], dest: PlannerPlace, direction: Direction, cfg: PlannerConfig, travel: TravelFn): BuiltRoute {
  const rides: Record<string, number> = {};
  const stops: BuiltStop[] = [];
  let violation: BuiltRoute["violation"];
  let result: BuiltRoute;

  if (direction === "outbound") {
    const ord = orderStops(driver.home, trips.map((t) => t.home), dest, travel).order.map((i) => trips[i]!);
    const first = ord[0]!;
    const deadhead = travel(driver.home, first.home);
    let at: PlannerPlace | LatLng = driver.home;
    let departed = startMin(first);
    const pickups = new Map<string, number>();
    ord.forEach((t, k) => {
      const arrive = k === 0 ? startMin(first) : departed + travel(at, t.home);
      if (arrive > endMin(t) + 1e-9 && !violation) violation = { kind: "window", text: `${t.riderName} would be picked up at ${clock(arrive)}, after their window closes at ${clock(endMin(t))}` };
      const when = Math.max(arrive, startMin(t));
      stops.push({ trip: t, place: t.home, stopType: "pickup", atMin: when });
      pickups.set(t.id, when);
      departed = when + cfg.dwellMinutes;
      at = t.home;
    });
    const arriveDest = departed + travel(at, dest);
    stops.push({ trip: null, place: dest, stopType: "dropoff", atMin: arriveDest });
    for (const t of ord) rides[t.id] = arriveDest - pickups.get(t.id)!;
    result = { stops, startMin: startMin(first) - deadhead, endMin: arriveDest + cfg.dwellMinutes, deadhead, rides };
  } else {
    const ord = orderStops(dest, trips.map((t) => t.home), null, travel).order.map((i) => trips[i]!);
    const board = Math.max(...trips.map(startMin));
    if (board > Math.min(...trips.map(endMin)) + 1e-9) violation = { kind: "window", text: `pickup windows at ${dest.label} do not overlap` };
    stops.push({ trip: null, place: dest, stopType: "pickup", atMin: board });
    let time = board + cfg.dwellMinutes * trips.length;
    let at: LatLng = dest;
    for (const t of ord) {
      const arrive = time + travel(at, t.home);
      stops.push({ trip: t, place: t.home, stopType: "dropoff", atMin: arrive });
      rides[t.id] = arrive - board;
      time = arrive + cfg.dwellMinutes;
      at = t.home;
    }
    const deadhead = travel(driver.home, dest);
    result = { stops, startMin: board - deadhead, endMin: time, deadhead, rides };
  }

  if (!violation) {
    for (const t of trips) {
      if (result.rides[t.id]! > cfg.maxRideMinutes + 1e-9) {
        violation = { kind: "ride_time", text: `${t.riderName} would ride ${Math.round(result.rides[t.id]!)} minutes, over the ${cfg.maxRideMinutes} minute limit` };
        break;
      }
    }
  }
  return violation ? { ...result, violation } : result;
}

// ---- 3. Scoring ---------------------------------------------------------------------------------------------------------------

function score(driver: PlannerDriver, trips: PlannerTrip[], built: BuiltRoute, cfg: PlannerConfig): ScoreBreakdown {
  const continuity = trips.filter((t) => t.previousDriverId === driver.id).length / trips.length;
  const proximity = 1 - Math.min(built.deadhead / cfg.proximityMaxMinutes, 1);
  const reliability = Math.min(Math.max(driver.reliability, 0), 1);
  const capacityFit = Math.min(trips.length / driver.capacity, 1);
  const w = cfg.weights;
  const sum = w.continuity + w.proximity + w.reliability + w.capacityFit || 1;
  const total = (w.continuity * continuity + w.proximity * proximity + w.reliability * reliability + w.capacityFit * capacityFit) / sum;
  return { continuity: round2(continuity), proximity: round2(proximity), reliability: round2(reliability), capacityFit: round2(capacityFit), total: round2(total), weights: w };
}

// ---- 4. The planner -----------------------------------------------------------------------------------------------------------

export function planRoutes(input: PlannerInput, config: Partial<PlannerConfig> = {}, travel?: TravelFn, travelSource: PlannerResultView["travelSource"] = "straight_line_estimate"): PlannerResultView {
  const cfg: PlannerConfig = { ...DEFAULT_PLANNER_CONFIG, ...config, weights: { ...DEFAULT_PLANNER_CONFIG.weights, ...config.weights } };
  const tt = travel ?? straightLineTravel(cfg);
  // Sorted so the plan, and the order of every explanation, does not depend on the order the caller listed drivers in.
  const drivers = [...input.drivers].sort((a, b) => a.id.localeCompare(b.id));
  const groups = groupTrips(input.trips, cfg);
  const busy: BusyInterval[] = input.busy.map((b) => ({ ...b }));
  const routes: PlannedRouteView[] = [];
  const unassigned: UnassignedView[] = [];
  const warnings: string[] = [];

  const evaluate = (driver: PlannerDriver, trips: PlannerTrip[], g: Group, allowStandby: boolean): Evaluation => {
    if (!driver.eligible) return { driver, kind: "ineligible", reason: driver.ineligibleReasons.join("; ") || "not eligible" };
    if (driver.vehicleType !== g.vehicleClass) return { driver, kind: "class", reason: `drives a ${driver.vehicleType}, ${g.vehicleClass} requested` };
    if (driver.standby && !allowStandby) return { driver, kind: "standby", reason: "held as standby for disruptions" };
    if (trips.length > driver.capacity) return { driver, kind: "capacity", reason: `vehicle seats ${driver.capacity}, ${trips.length} rider${trips.length > 1 ? "s" : ""} to carry` };
    const built = buildRoute(driver, trips, g.destination, g.direction, cfg, tt);
    if (built.violation) return { driver, kind: built.violation.kind, reason: built.violation.text };
    const clash = busy.find((b) => b.driverId === driver.id && built.startMin < b.endMin + cfg.turnaroundMinutes && built.endMin + cfg.turnaroundMinutes > b.startMin);
    if (clash) return { driver, kind: "busy", reason: `already on a route from ${clock(clash.startMin)} to ${clock(clash.endMin)}` };
    return { driver, kind: "ok", reason: "eligible", built, score: score(driver, trips, built, cfg) };
  };

  const notesFor = (evals: Evaluation[], chosen: Evaluation | null): DriverNote[] =>
    evals.map((e): DriverNote => {
      if (chosen && e.driver.id === chosen.driver.id) return { driverId: e.driver.id, driverName: e.driver.name, outcome: "selected", reason: "highest score among eligible drivers", score: e.score!.total };
      if (e.kind === "ok") return { driverId: e.driver.id, driverName: e.driver.name, outcome: "not_selected", reason: `eligible but scored lower (${e.score!.total.toFixed(2)})`, score: e.score!.total };
      return { driverId: e.driver.id, driverName: e.driver.name, outcome: "excluded", reason: e.reason };
    });

  const assignBundle = (trips: PlannerTrip[], g: Group): void => {
    let evals = drivers.map((d) => evaluate(d, trips, g, false));
    // Standby drivers are a last resort: used only when no regular driver qualifies.
    if (!evals.some((e) => e.kind === "ok") && cfg.standbyAsLastResort) {
      evals = evals.map((e) => (e.kind === "standby" ? evaluate(e.driver, trips, g, true) : e));
      if (evals.some((e) => e.kind === "ok" && e.driver.standby)) warnings.push(`A standby driver was used for ${trips.map((t) => t.riderName).join(", ")} because no regular driver qualified.`);
    }
    const ok = evals.filter((e) => e.kind === "ok").sort((a, b) => b.score!.total - a.score!.total || a.driver.id.localeCompare(b.driver.id));
    const chosen = ok[0];

    if (chosen) {
      const { driver, built, score: sc } = chosen as Required<Pick<Evaluation, "driver" | "built" | "score">>;
      busy.push({ driverId: driver.id, startMin: built.startMin, endMin: built.endMin });
      const notes = notesFor(evals, chosen);
      const stops: PlanStop[] = built.stops.map((s, i) => ({
        seq: i, tripId: s.trip?.id ?? null, riderName: s.trip?.riderName ?? null, placeId: s.place.id, kind: s.trip ? "home" : "destination",
        label: s.place.label, lat: s.place.lat, lng: s.place.lng, stopType: s.stopType, plannedTime: iso(s.atMin),
      }));
      routes.push({
        id: `r${routes.length + 1}`, groupKey: g.key, direction: g.direction, vehicleClass: g.vehicleClass, driverId: driver.id, driverName: driver.name,
        vehicleId: driver.vehicleId, vehicleType: driver.vehicleType, registration: driver.registration, capacity: driver.capacity,
        tripIds: trips.map((t) => t.id), stops, startsAt: iso(built.startMin), endsAt: iso(built.endMin), deadheadMinutes: Math.round(built.deadhead),
        rideMinutes: Object.fromEntries(Object.entries(built.rides).map(([k, v]) => [k, Math.round(v)])), score: sc,
        explanation: explain(driver, trips, sc, built, evals, ok.slice(1)), driverNotes: notes,
      });
      return;
    }

    // Nobody qualifies. A pooled bundle may qualify once it is split; a household or solo rider cannot be split.
    const kinds = new Set(evals.map((e) => e.kind));
    if (trips.length > 1 && trips[0]!.approvedPoolId) {
      const byDistance = [...trips].sort((a, b) => haversineKm(b.home, g.destination) - haversineKm(a.home, g.destination) || a.id.localeCompare(b.id));
      let cut = 0;
      if (kinds.has("capacity")) {
        const seats = Math.max(0, ...drivers.filter((d) => d.eligible && d.vehicleType === g.vehicleClass && (!d.standby || cfg.standbyAsLastResort)).map((d) => d.capacity));
        cut = Math.min(seats, trips.length - 1);
        if (cut >= 1) warnings.push(`Pool of ${trips.length} riders split: the largest ${g.vehicleClass} seats ${seats}.`);
      } else if (kinds.has("ride_time") || kinds.has("window")) {
        cut = trips.length - 1;
        warnings.push(`Pool of ${trips.length} riders split: ${evals.find((e) => e.kind === "ride_time" || e.kind === "window")!.reason}.`);
      }
      if (cut >= 1) {
        // Keep the riders who are closest together; the farthest rider(s) go separately.
        const rest = byDistance.slice(0, trips.length - cut);
        const keep = byDistance.slice(trips.length - cut);
        assignBundle(keep.sort((a, b) => a.id.localeCompare(b.id)), g);
        assignBundle(rest.sort((a, b) => a.id.localeCompare(b.id)), g);
        return;
      }
    }

    const notes = notesFor(evals, null);
    const why = evals.filter((e) => e.kind !== "class").map((e) => `${label(e.driver)} excluded: ${e.reason}`);
    const reason = `No driver can take ${trips.length > 1 ? `these ${trips.length} riders` : trips[0]!.riderName} (${g.vehicleClass}, ${g.direction}, ${trips[0]!.windowStart}). ${why.length > 0 ? why.join("; ") : `No ${g.vehicleClass} driver exists.`}`;
    const action = kinds.has("busy")
      ? "Free a driver for this time or add standby supply, then run the planner again."
      : kinds.has("capacity")
        ? "Use a larger vehicle or split the riders across two vehicles."
        : kinds.has("ineligible")
          ? "Renew the expired documents or approve another driver, then run the planner again."
          : `Add a ${g.vehicleClass} driver, or ask the rider to change their vehicle class.`;
    for (const t of trips) unassigned.push({ tripId: t.id, riderName: t.riderName, direction: t.direction, windowStart: t.windowStart, vehicleClass: t.vehicleClass, reason, action, driverNotes: notes });
  };

  for (const g of groups) {
    const bundles = makeBundles(g.trips).sort((a, b) => b.length - a.length || a[0]!.id.localeCompare(b[0]!.id));
    for (const bundle of bundles) assignBundle(bundle, g);
  }

  const groupViews: PlannedGroupView[] = groups.map((g) => ({
    key: g.key, destinationLabel: g.destination.label, direction: g.direction, vehicleClass: g.vehicleClass,
    windowStart: g.trips.map((t) => t.windowStart).sort()[0]!, windowEnd: g.trips.map((t) => t.windowEnd).sort().at(-1)!,
    trips: g.trips.map((t) => ({ tripId: t.id, riderName: t.riderName, windowStart: t.windowStart, windowEnd: t.windowEnd, mode: t.mode, approvedPoolId: t.approvedPoolId })),
  }));
  return { groups: groupViews, routes, unassigned, warnings, travelSource };
}

function explain(driver: PlannerDriver, trips: PlannerTrip[], sc: ScoreBreakdown, built: BuiltRoute, evals: Evaluation[], runnersUp: Evaluation[]): string {
  const known = trips.filter((t) => t.previousDriverId === driver.id).length;
  const parts = [
    `${driver.name} (${driver.id}) selected, score ${sc.total.toFixed(2)}.`,
    `Continuity ${sc.continuity.toFixed(2)}: ${known > 0 ? `drove ${known} of ${trips.length} rider${trips.length > 1 ? "s" : ""} before` : "no earlier trips with these riders"}.`,
    `Proximity ${sc.proximity.toFixed(2)}: ${Math.round(built.deadhead)} min to the first stop.`,
    `Reliability ${sc.reliability.toFixed(2)}.`,
    `Seats ${trips.length} of ${driver.capacity} (fit ${sc.capacityFit.toFixed(2)}).`,
  ];
  const excluded = evals.filter((e) => e.kind !== "ok" && e.kind !== "class");
  if (excluded.length > 0) parts.push(`Excluded: ${excluded.map((e) => `${label(e.driver)}: ${e.reason}`).join("; ")}.`);
  if (runnersUp.length > 0) parts.push(`Also eligible: ${runnersUp.map((e) => `${e.driver.name} ${e.score!.total.toFixed(2)}`).join(", ")}.`);
  return parts.join(" ");
}
