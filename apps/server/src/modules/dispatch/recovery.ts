import {
  DEFAULT_PLANNER_CONFIG, DISPATCH_CONFIG, VEHICLE_RANK,
  type PlannedRouteView, type PlannerConfig, type RecoveryCandidate, type RecoveryLog, type RecoveryStepLog, type VehicleType,
} from "@rasta/shared";
import { planRoutes, type BusyInterval, type PlannerDriver, type PlannerTrip } from "../planner/planner.js";

/**
 * Dispatch recovery (PRD 8.4). Pure: it takes the trips that lost their driver, the drivers and what they are already committed to,
 * and returns the reasoning and, when a replacement is found, the rebuilt route. It never touches a database.
 *
 * Every candidate goes through the planner's own hard checks (eligibility and availability, seats, pickup windows, ride time, busy times)
 * for just these trips, so a replacement can never break a rule a first-time assignment could not. Only the affected route is rebuilt.
 */

export interface RecoveryInput {
  serviceDate: string;
  /** The trips that need a new driver. */
  trips: PlannerTrip[];
  drivers: PlannerDriver[];
  /** Everything committed already, with the cancelled route removed. */
  busy: BusyInterval[];
  /** Drivers who must not be chosen: the one who just gave the route up. */
  excludeDriverIds: string[];
  /** What the simulated partner fleet answers if it is asked. */
  partnerFleet: "available" | "unavailable";
  /** Epoch ms: a replacement who would reach the first pickup after its window closes is rejected. */
  nowMs: number;
  attempt: number;
  config?: Partial<PlannerConfig>;
}

export interface RecoveryPlan {
  log: RecoveryLog;
  /** The rebuilt route when a standby or nearest driver was confirmed; null otherwise. */
  route: PlannedRouteView | null;
}

const vehicleLabel = (d: PlannerDriver) => `${d.vehicleType} ${d.registration}`;
const an = (word: string) => `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Epoch ms of a trip's pickup window end in India time. */
function windowEndMs(t: PlannerTrip): number {
  const day = new Date(`${t.serviceDate}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + t.dayOffset);
  return Date.parse(`${day.toISOString().slice(0, 10)}T${t.windowEnd}:00+05:30`);
}

interface Evaluated {
  candidate: RecoveryCandidate;
  route: PlannedRouteView | null;
  reliability: number;
}

function evaluate(driver: PlannerDriver, input: RecoveryInput, cfg: PlannerConfig, step: "standby" | "nearest"): Evaluated {
  const base = { step, driverId: driver.id, name: driver.name, vehicle: vehicleLabel(driver), deadheadMinutes: null, score: null };
  const reject = (reason: string): Evaluated => ({ candidate: { ...base, verdict: "rejected", reason }, route: null, reliability: driver.reliability });

  if (input.excludeDriverIds.includes(driver.id)) return reject("gave this route up, so cannot be asked to take it back");
  const booked = Math.max(...input.trips.map((t) => VEHICLE_RANK[t.vehicleClass]));
  const bookedClass = input.trips.find((t) => VEHICLE_RANK[t.vehicleClass] === booked)!.vehicleClass;
  if (VEHICLE_RANK[driver.vehicleType] < booked) return reject(`drives ${an(driver.vehicleType)}, smaller than the ${bookedClass} that was booked`);

  // A larger vehicle may stand in; the riders keep their booking and price.
  const trips = input.trips.map((t) => ({ ...t, vehicleClass: driver.vehicleType as VehicleType }));
  const result = planRoutes({ serviceDate: input.serviceDate, trips, drivers: [driver], busy: input.busy }, { ...cfg, standbyAsLastResort: true });

  const only = result.routes.length === 1 && result.routes[0]!.tripIds.length === trips.length && result.unassigned.length === 0 ? result.routes[0]! : null;
  if (!only) {
    const note = result.unassigned[0]?.driverNotes.find((n) => n.driverId === driver.id)?.reason;
    const carried = result.routes.reduce((n, r) => n + r.tripIds.length, 0);
    return reject(note ?? (carried > 0 ? `could carry only ${carried} of ${trips.length} riders` : "cannot take this route"));
  }

  if (only.deadheadMinutes > DISPATCH_CONFIG.maxDeadheadMinutes) {
    return { ...reject(`${only.deadheadMinutes} min from the first pickup, more than the ${DISPATCH_CONFIG.maxDeadheadMinutes} min limit`), route: null };
  }
  // If the clock has already run past when this driver would need to leave, they start late: check the pickup windows still hold.
  const lateBy = Math.max(0, input.nowMs - Date.parse(only.startsAt));
  if (lateBy > 0) {
    const first = only.stops.find((s) => s.stopType === "pickup");
    const tripsOfStop = first?.tripId ? trips.filter((t) => t.id === first.tripId) : trips;
    const deadline = Math.min(...tripsOfStop.map(windowEndMs));
    if (first && Date.parse(first.plannedTime) + lateBy > deadline) {
      return reject("would reach the first pickup after its window closes");
    }
  }
  const seatNote = `seats ${trips.length} of ${driver.capacity}`;
  const sub = driver.vehicleType !== bookedClass ? ` A ${driver.vehicleType} stands in for the booked ${bookedClass}.` : "";
  return {
    candidate: { ...base, verdict: "feasible", reason: `passes every check: ${seatNote}, ${only.deadheadMinutes} min to the first pickup, score ${only.score.total.toFixed(2)}.${sub}`, deadheadMinutes: only.deadheadMinutes, score: only.score.total },
    route: only,
    reliability: driver.reliability,
  };
}

/** Picks the winner among feasible candidates and marks it selected. */
function choose(evals: Evaluated[], better: (a: Evaluated, b: Evaluated) => number, why: (e: Evaluated, n: number) => string): Evaluated | null {
  const feasible = evals.filter((e) => e.route).sort(better);
  const winner = feasible[0];
  if (!winner) return null;
  winner.candidate = { ...winner.candidate, verdict: "selected", reason: `${why(winner, feasible.length)} ${winner.candidate.reason}` };
  return winner;
}

export function planRecovery(input: RecoveryInput): RecoveryPlan {
  const cfg: PlannerConfig = { ...DEFAULT_PLANNER_CONFIG, ...input.config, weights: { ...DEFAULT_PLANNER_CONFIG.weights, ...input.config?.weights } };
  const drivers = [...input.drivers].sort((a, b) => a.id.localeCompare(b.id));
  const riders = plural(input.trips.length, "rider");
  const steps: RecoveryStepLog[] = [];
  const at = new Date(input.nowMs).toISOString();
  const finish = (outcome: RecoveryLog["outcome"], summary: string, route: PlannedRouteView | null): RecoveryPlan => ({
    route,
    log: {
      at, attempt: input.attempt, outcome, summary, steps, newRouteId: null, newDriverId: route?.driverId ?? null, manualTripIds: [],
      checks: route
        ? ["driver approved and documents valid on the service date", "vehicle active with valid documents", `${riders} within ${route.capacity} seats`, "every pickup inside its window", "ride time within the limit", "no clash with the driver's other routes", "pool approvals kept"]
        : [],
    },
  });
  const skipped = (step: RecoveryStepLog["step"], title: string): RecoveryStepLog => ({ step, title, outcome: "skipped", summary: "Not needed: an earlier step already found a replacement.", candidates: [] });
  const titles = { standby: "1. Standby driver", nearest: "2. Nearest eligible driver with seats", partner: "3. Partner fleet or operations" } as const;

  // Step 1: standby drivers.
  const standby = drivers.filter((d) => d.standby).map((d) => evaluate(d, input, cfg, "standby"));
  const s1 = choose(standby, (a, b) => (b.candidate.score ?? 0) - (a.candidate.score ?? 0) || a.candidate.driverId!.localeCompare(b.candidate.driverId!), (e) => `${e.candidate.name} is the standby driver.`);
  steps.push({
    step: "standby", title: titles.standby, outcome: s1 ? "assigned" : "none",
    summary: s1 ? `${s1.candidate.name} (standby) can take all ${riders}.` : standby.length === 0 ? "No standby driver is on the roster." : `No standby driver can take all ${riders}.`,
    candidates: standby.map((e) => e.candidate),
  });
  if (s1) {
    steps.push(skipped("nearest", titles.nearest), skipped("partner", titles.partner));
    return finish("standby", `Standby driver ${s1.candidate.name} confirmed for ${riders}.`, s1.route);
  }

  // Step 2: the nearest eligible regular driver. Nearest means the least driving to the first pickup.
  const regular = drivers.filter((d) => !d.standby).map((d) => evaluate(d, input, cfg, "nearest"));
  const s2 = choose(
    regular,
    (a, b) => (a.candidate.deadheadMinutes ?? 0) - (b.candidate.deadheadMinutes ?? 0) || b.reliability - a.reliability || a.candidate.driverId!.localeCompare(b.candidate.driverId!),
    (e, n) => `${e.candidate.name} is the nearest of ${plural(n, "eligible driver")}.`,
  );
  steps.push({
    step: "nearest", title: titles.nearest, outcome: s2 ? "assigned" : "none",
    summary: s2 ? `${s2.candidate.name} is the nearest eligible driver with seats for ${riders}.` : `No other driver is eligible, free and close enough for ${riders}.`,
    candidates: regular.map((e) => e.candidate),
  });
  if (s2) {
    steps.push(skipped("partner", titles.partner));
    return finish("nearest", `${s2.candidate.name} was the nearest eligible driver and is confirmed for ${riders}.`, s2.route);
  }

  // Step 3: a simulated partner-fleet candidate, or an explicit unresolved exception. Nothing here is confirmed.
  const pf = DISPATCH_CONFIG.partnerFleet;
  const top = Math.max(...input.trips.map((t) => VEHICLE_RANK[t.vehicleClass]));
  const classOk = (pf.vehicleClasses as readonly string[]).some((c) => VEHICLE_RANK[c as keyof typeof VEHICLE_RANK] >= top);
  const reason =
    input.partnerFleet === "unavailable" ? "the simulated partner fleet has no vehicle free right now"
    : !classOk ? "the partner fleet does not offer a vehicle of the booked class"
    : input.trips.length > pf.seats ? `the partner fleet's largest vehicle seats ${pf.seats}, ${riders} to carry`
    : null;
  const partner: RecoveryCandidate = {
    step: "partner", driverId: null, name: pf.name, vehicle: `up to ${pf.seats} seats`, deadheadMinutes: pf.etaMinutes, score: null,
    verdict: reason ? "rejected" : "feasible",
    reason: reason ?? `could send a vehicle in about ${pf.etaMinutes} min (simulated offer). Not booked: operations has to confirm it.`,
  };
  if (!reason) {
    steps.push({ step: "partner", title: titles.partner, outcome: "proposed", summary: `A simulated partner-fleet vehicle is offered, but nothing is confirmed. Operations has to book it or choose another remedy.`, candidates: [partner] });
    return finish("partner_proposed", `No driver is available. A simulated partner-fleet offer exists for ${riders} but is NOT confirmed.`, null);
  }
  steps.push({ step: "partner", title: titles.partner, outcome: "none", summary: `No partner vehicle is available either (${reason}). Escalated to operations.`, candidates: [partner] });
  return finish("unresolved", `No replacement was found for ${riders}. Service is at risk and operations has to decide a remedy.`, null);
}
