import { describe, expect, it } from "vitest";
import { DEFAULT_PLANNER_CONFIG, type LatLng } from "@rasta/shared";
import { clock, groupTrips, planRoutes, type BusyInterval, type PlannerDriver, type PlannerPlace, type PlannerTrip } from "./planner.js";

const km = (n: number) => n / 111.195; // degrees of longitude (or latitude) for n kilometres near the equator
const school: PlannerPlace = { id: "school", label: "Test School", lat: 0, lng: 0 };

function trip(id: string, home: LatLng, over: Partial<PlannerTrip> = {}): PlannerTrip {
  return {
    id, riderId: `rider_${id}`, riderName: `Rider ${id}`, direction: "outbound", serviceDate: "2026-12-01", windowStart: "07:15", windowEnd: "07:45", dayOffset: 0,
    vehicleClass: "van", mode: "solo", approvedPoolId: null, householdKey: `hh_${id}`, home: { id: `home_${id}`, label: `Home ${id}`, ...home }, destination: school,
    previousDriverId: null, ...over,
  };
}
function driver(n: number, over: Partial<PlannerDriver> = {}): PlannerDriver {
  return {
    id: `drv_${n}`, name: `Driver ${n}`, vehicleId: `veh_${n}`, vehicleType: "van", registration: `REG-${n}`, capacity: 6, standby: false, reliability: 0.9,
    home: { lat: km(1), lng: km(1) }, eligible: true, ineligibleReasons: [], ...over,
  };
}
const near: LatLng = { lat: 0, lng: km(1) };
const plan = (trips: PlannerTrip[], drivers: PlannerDriver[], busy: BusyInterval[] = [], cfg = {}) => planRoutes({ serviceDate: "2026-12-01", trips, drivers, busy }, cfg);
const assigned = (r: ReturnType<typeof plan>) => Object.fromEntries(r.routes.flatMap((x) => x.tripIds.map((t) => [t, x.driverId])));

describe("grouping by destination, direction, 10-minute window and vehicle class", () => {
  const cfg = DEFAULT_PLANNER_CONFIG;
  it("puts trips starting within 10 minutes of the first into one group, and the next one into another", () => {
    const g = groupTrips([trip("a", near, { windowStart: "07:00" }), trip("b", near, { windowStart: "07:09" }), trip("c", near, { windowStart: "07:11" })], cfg);
    expect(g.map((x) => x.trips.map((t) => t.id))).toEqual([["a", "b"], ["c"]]);
  });
  it("keeps different directions, classes and destinations apart", () => {
    const other: PlannerPlace = { id: "office", label: "Office", lat: km(3), lng: 0 };
    const g = groupTrips(
      [trip("a", near), trip("b", near, { direction: "return" }), trip("c", near, { vehicleClass: "auto" }), trip("d", near, { destination: other })],
      cfg,
    );
    expect(g).toHaveLength(4);
  });
  it("orders groups by pickup time and gives each a stable key", () => {
    const g = groupTrips([trip("late", near, { windowStart: "08:30" }), trip("early", near, { windowStart: "06:30" })], cfg);
    expect(g.map((x) => x.key)).toEqual(["outbound-school-van-0630", "outbound-school-van-0830"]);
  });
});

describe("hard constraint: vehicle capacity", () => {
  const pool = (id: string, east: number) => trip(id, { lat: 0, lng: km(east) }, { mode: "pool", approvedPoolId: "pool_1" });
  const four = [pool("a", 1), pool("b", 1.2), pool("c", 1.4), pool("d", 1.6)];

  it("never puts more riders in a vehicle than it has seats: four pool riders and two 3-seaters make a 3 and a 1", () => {
    const r = plan(four, [driver(1, { capacity: 3 }), driver(2, { capacity: 3, home: { lat: km(1), lng: km(2) } })]);
    expect(r.unassigned).toHaveLength(0);
    expect(r.routes.map((x) => x.tripIds.length).sort()).toEqual([1, 3]);
    for (const route of r.routes) expect(route.tripIds.length).toBeLessThanOrEqual(route.capacity);
    expect(r.warnings.join(" ")).toContain("split");
  });

  it("leaves the extra rider unassigned, with the reason, when there is only one small vehicle", () => {
    const r = plan(four, [driver(1, { capacity: 3 })]);
    expect(r.routes).toHaveLength(1);
    expect(r.routes[0]!.tripIds).toHaveLength(3);
    expect(r.unassigned).toHaveLength(1);
    expect(r.unassigned[0]!.reason).toContain("already on a route");
  });

  it("will not split a household: four siblings in a 3-seater are unassigned, with advice to use a bigger vehicle", () => {
    const sibs = ["a", "b", "c", "d"].map((id) => trip(id, near, { householdKey: "family" }));
    const r = plan(sibs, [driver(1, { capacity: 3 })]);
    expect(r.routes).toHaveLength(0);
    expect(r.unassigned).toHaveLength(4);
    expect(r.unassigned[0]!.reason).toContain("vehicle seats 3, 4 riders");
    expect(r.unassigned[0]!.action).toContain("larger vehicle");
  });

  it("lets a bigger vehicle carry the whole pool", () => {
    const r = plan(four, [driver(1, { capacity: 3 }), driver(2, { capacity: 6, home: { lat: km(1), lng: km(2) } })]);
    expect(r.routes).toHaveLength(1);
    expect(r.routes[0]!.driverId).toBe("drv_2");
    expect(r.routes[0]!.tripIds).toHaveLength(4);
  });
});

describe("hard constraint: driver availability and document validity", () => {
  const licence = "driver licence expired on 2026-11-29";
  const expired = driver(5, { name: "Gopal Rao", eligible: false, ineligibleReasons: [licence] });

  it("excludes a driver with an expired document even when they are the rider's usual driver", () => {
    const r = plan([trip("a", near, { previousDriverId: "drv_5" })], [expired, driver(3)]);
    expect(assigned(r)).toEqual({ a: "drv_3" });
    const note = r.routes[0]!.driverNotes.find((n) => n.driverId === "drv_5")!;
    expect(note).toMatchObject({ outcome: "excluded" });
    expect(note.reason).toContain(licence);
    expect(r.routes[0]!.explanation).toContain(`Gopal Rao (drv_5): ${licence}`);
  });

  it("never assigns an ineligible driver, however well they would score", () => {
    const r = plan([trip("a", near, { previousDriverId: "drv_5" })], [{ ...expired, reliability: 1, home: near }]);
    expect(r.routes).toHaveLength(0);
    expect(r.unassigned[0]!.reason).toContain(`Gopal Rao (drv_5) excluded: ${licence}`);
    expect(r.unassigned[0]!.action).toContain("Renew");
  });

  it("excludes a driver who is already on an overlapping route, and allows one whose route ends with time to spare", () => {
    const t = trip("a", near);
    const startOfDay = new Date("2026-12-01T00:00:00+05:30").getTime() / 60_000;
    const clash: BusyInterval = { driverId: "drv_1", startMin: startOfDay + 7 * 60, endMin: startOfDay + 7 * 60 + 40 }; // 07:00 to 07:40
    const r1 = plan([t], [driver(1), driver(2, { reliability: 0.1 })], [clash]);
    expect(assigned(r1)).toEqual({ a: "drv_2" });
    expect(r1.routes[0]!.driverNotes.find((n) => n.driverId === "drv_1")!.reason).toContain("already on a route from 07:00 to 07:40");
    const early: BusyInterval = { driverId: "drv_1", startMin: startOfDay + 6 * 60, endMin: startOfDay + 6 * 60 + 30 }; // ends well before
    expect(assigned(plan([t], [driver(1)], [early]))).toEqual({ a: "drv_1" });
  });

  it("holds standby drivers back unless nobody else qualifies, and says so", () => {
    const standby = driver(6, { standby: true, reliability: 1, home: near });
    expect(assigned(plan([trip("a", near)], [driver(1), standby]))).toEqual({ a: "drv_1" }); // standby is nearer and more reliable, but held back
    const r = plan([trip("a", near)], [driver(1, { eligible: false, ineligibleReasons: ["suspended"] }), standby]);
    expect(assigned(r)).toEqual({ a: "drv_6" });
    expect(r.warnings.join(" ")).toContain("standby driver was used");
    expect(plan([trip("a", near)], [driver(1, { eligible: false, ineligibleReasons: ["suspended"] }), standby], [], { standbyAsLastResort: false }).unassigned).toHaveLength(1);
  });

  it("only uses drivers whose vehicle matches the requested class", () => {
    const r = plan([trip("a", near, { vehicleClass: "auto" })], [driver(1, { vehicleType: "van" }), driver(2, { vehicleType: "auto", capacity: 3 })]);
    expect(assigned(r)).toEqual({ a: "drv_2" });
  });
});

describe("hard constraint: approved pools only", () => {
  const apart = (id: string, e: number) => ({ lat: 0, lng: km(e) });

  it("does not let riders from different households share a vehicle unless they are in the same approved pool", () => {
    const r = plan([trip("a", apart("a", 1)), trip("b", apart("b", 1.1))], [driver(1), driver(2, { home: apart("x", 2) })]);
    expect(r.routes).toHaveLength(2);
    expect(r.routes.every((x) => x.tripIds.length === 1)).toBe(true);
  });

  it("shares one vehicle across an approved pool", () => {
    const r = plan(
      [trip("a", apart("a", 1), { mode: "pool", approvedPoolId: "p" }), trip("b", apart("b", 1.1), { mode: "pool", approvedPoolId: "p" })],
      [driver(1), driver(2, { home: apart("x", 2) })],
    );
    expect(r.routes).toHaveLength(1);
    expect(r.routes[0]!.tripIds.sort()).toEqual(["a", "b"]);
  });

  it("plans a rider who asked for a pool but has no approval on their own", () => {
    const r = plan(
      [trip("a", apart("a", 1), { mode: "pool", approvedPoolId: null }), trip("b", apart("b", 1.1), { mode: "pool", approvedPoolId: null })],
      [driver(1), driver(2, { home: apart("x", 2) })],
    );
    expect(r.routes).toHaveLength(2);
  });

  it("does not mix two different pools", () => {
    const r = plan(
      [trip("a", apart("a", 1), { mode: "pool", approvedPoolId: "p1" }), trip("b", apart("b", 1.1), { mode: "pool", approvedPoolId: "p2" })],
      [driver(1), driver(2, { home: apart("x", 2) })],
    );
    expect(r.routes).toHaveLength(2);
  });

  it("lets siblings of one household share even when solo", () => {
    const r = plan([trip("a", near, { householdKey: "fam" }), trip("b", near, { householdKey: "fam" })], [driver(1)]);
    expect(r.routes).toHaveLength(1);
    expect(r.routes[0]!.tripIds).toHaveLength(2);
  });
});

describe("hard constraint: maximum ride time and pickup windows", () => {
  const poolTrip = (id: string, e: number, over: Partial<PlannerTrip> = {}) => trip(id, { lat: 0, lng: km(e) }, { mode: "pool", approvedPoolId: "p", ...over });
  const drivers = [driver(1, { home: { lat: 0, lng: km(2) } }), driver(2, { home: { lat: 0, lng: km(2) } })];

  it("keeps a pool together when every rider's ride is short enough", () => {
    expect(plan([poolTrip("far", 2), poolTrip("close", 0.4)], drivers).routes).toHaveLength(1);
  });

  it("splits a pool when sharing would push the farthest rider over the ride-time limit, and reports it", () => {
    const r = plan([poolTrip("far", 2), poolTrip("close", 0.4)], drivers, [], { maxRideMinutes: 10 });
    expect(r.routes).toHaveLength(2);
    expect(r.unassigned).toHaveLength(0);
    expect(r.warnings.join(" ")).toContain("minutes, over the 10 minute limit");
    for (const route of r.routes) for (const m of Object.values(route.rideMinutes)) expect(m).toBeLessThanOrEqual(10);
  });

  it("leaves a rider unassigned when even a private ride is too long", () => {
    const r = plan([poolTrip("far", 8)], drivers, [], { maxRideMinutes: 10 });
    expect(r.routes).toHaveLength(0);
    expect(r.unassigned[0]!.reason).toContain("over the 10 minute limit");
  });

  it("splits a pool whose later pickups cannot be reached before their window closes", () => {
    const tight = { windowStart: "07:00", windowEnd: "07:05" };
    const r = plan([poolTrip("a", 0.5, tight), poolTrip("b", 6, tight)], drivers);
    expect(r.routes).toHaveLength(2);
    expect(r.warnings.join(" ")).toContain("after their window closes");
  });

  it("measures a return trip's ride from boarding at the destination to each drop-off", () => {
    const r = plan([poolTrip("a", 1, { direction: "return" }), poolTrip("b", 2, { direction: "return" })], drivers);
    const route = r.routes[0]!;
    expect(route.stops[0]).toMatchObject({ stopType: "pickup", kind: "destination", tripId: null });
    expect(route.stops.slice(1).every((s) => s.stopType === "dropoff")).toBe(true);
    expect(route.rideMinutes.b).toBeGreaterThan(route.rideMinutes.a!);
  });
});

describe("stop order and times", () => {
  it("outbound: picks up nearest-first from the driver, then ends at the destination", () => {
    const r = plan(
      [trip("far", { lat: 0, lng: km(3) }, { householdKey: "f", mode: "pool", approvedPoolId: "p" }), trip("mid", { lat: 0, lng: km(2) }, { householdKey: "f", mode: "pool", approvedPoolId: "p" }), trip("near", { lat: 0, lng: km(1) }, { householdKey: "f", mode: "pool", approvedPoolId: "p" })],
      [driver(1, { home: { lat: 0, lng: km(4) } })],
    );
    const stops = r.routes[0]!.stops;
    expect(stops.map((s) => s.tripId)).toEqual(["far", "mid", "near", null]);
    expect(stops.at(-1)).toMatchObject({ stopType: "dropoff", kind: "destination" });
    const times = stops.map((s) => Date.parse(s.plannedTime));
    expect([...times].sort((a, b) => a - b)).toEqual(times); // time moves forward
  });

  it("arrives at the first pickup at the start of its window and starts the route early enough", () => {
    const r = plan([trip("a", near)], [driver(1, { home: { lat: km(3), lng: km(1) } })]);
    const route = r.routes[0]!;
    expect(clock(Date.parse(route.stops[0]!.plannedTime) / 60_000)).toBe("07:15");
    expect(Date.parse(route.startsAt)).toBeLessThan(Date.parse(route.stops[0]!.plannedTime));
    expect(route.deadheadMinutes).toBeGreaterThan(0);
  });

  it("puts a night-shift return on the next morning but the service date's trip", () => {
    const night = trip("n", near, { direction: "return", windowStart: "06:15", windowEnd: "06:45", dayOffset: 1 });
    const r = plan([night], [driver(1)]);
    expect(r.routes[0]!.stops[0]!.plannedTime).toBe("2026-12-02T00:45:00.000Z"); // 06:15 IST on the morning of 2 Dec
  });
});

describe("scoring: 0.4 continuity + 0.3 proximity + 0.2 reliability + 0.1 capacity fit", () => {
  it("reports each component and the weighted total", () => {
    const r = plan([trip("a", near, { previousDriverId: "drv_1" })], [driver(1, { capacity: 4, reliability: 0.8, home: near })]);
    const s = r.routes[0]!.score;
    expect(s.continuity).toBe(1);
    expect(s.proximity).toBe(1); // starts at the first stop
    expect(s.reliability).toBe(0.8);
    expect(s.capacityFit).toBe(0.25); // 1 rider in 4 seats
    expect(s.total).toBeCloseTo(0.4 * 1 + 0.3 * 1 + 0.2 * 0.8 + 0.1 * 0.25, 1); // 0.885, shown to two places
    expect(s.weights).toEqual({ continuity: 0.4, proximity: 0.3, reliability: 0.2, capacityFit: 0.1 });
  });

  it("prefers the rider's usual driver over a closer one", () => {
    const usual = driver(1, { home: { lat: 0, lng: km(8) } }); // far away: proximity 0
    const closer = driver(2, { home: near }); // proximity 1
    const r = plan([trip("a", near, { previousDriverId: "drv_1" })], [usual, closer]);
    expect(assigned(r)).toEqual({ a: "drv_1" });
    expect(r.routes[0]!.explanation).toContain("drove 1 of 1 rider before");
    expect(r.routes[0]!.explanation).toContain("Also eligible: Driver 2");
  });

  it("lets the weights change the outcome: with continuity switched off the closer driver wins", () => {
    const usual = driver(1, { home: { lat: 0, lng: km(8) } });
    const closer = driver(2, { home: near });
    const r = plan([trip("a", near, { previousDriverId: "drv_1" })], [usual, closer], [], { weights: { continuity: 0, proximity: 0.3, reliability: 0.2, capacityFit: 0.1 } });
    expect(assigned(r)).toEqual({ a: "drv_2" });
  });

  it("normalises weights, so they do not need to add up to 1", () => {
    const equalWeights = { continuity: 5, proximity: 5, reliability: 5, capacityFit: 5 };
    const s = plan([trip("a", near)], [driver(1, { home: near, reliability: 1, capacity: 1 })], [], { weights: equalWeights }).routes[0]!.score;
    expect(s.total).toBeCloseTo((0 + 1 + 1 + 1) / 4, 2);
  });

  it("gives a rider with no history to any driver zero continuity", () => {
    expect(plan([trip("a", near)], [driver(1)]).routes[0]!.score.continuity).toBe(0);
  });

  it("breaks exact ties by driver id so the plan is repeatable", () => {
    const r = plan([trip("a", near)], [driver(2), driver(1)]);
    expect(assigned(r)).toEqual({ a: "drv_1" });
  });
});

describe("unassignable trips", () => {
  it("reports no drivers at all", () => {
    const r = plan([trip("a", near)], []);
    expect(r.unassigned).toHaveLength(1);
    expect(r.routes).toHaveLength(0);
    expect(r.unassigned[0]!.reason).toContain("No van driver exists");
  });

  it("reports every driver's exclusion and what operations can do", () => {
    const busyAll: BusyInterval[] = [{ driverId: "drv_1", startMin: new Date("2026-12-01T06:00:00+05:30").getTime() / 60_000, endMin: new Date("2026-12-01T09:00:00+05:30").getTime() / 60_000 }];
    const r = plan([trip("a", near)], [driver(1), driver(5, { name: "Gopal Rao", eligible: false, ineligibleReasons: ["driver licence expired on 2026-11-29"] })], busyAll);
    const u = r.unassigned[0]!;
    expect(u.tripId).toBe("a");
    expect(u.reason).toContain("Driver 1 (drv_1) excluded: already on a route");
    expect(u.reason).toContain("Gopal Rao (drv_5) excluded: driver licence expired on 2026-11-29");
    expect(u.action).toContain("Free a driver");
    expect(u.driverNotes.every((n) => n.outcome === "excluded")).toBe(true);
  });

  it("assigns the trips it can and leaves only the one it cannot", () => {
    const r = plan([trip("ok", near), trip("auto-only", near, { vehicleClass: "auto" })], [driver(1)]);
    expect(assigned(r)).toEqual({ ok: "drv_1" });
    expect(r.unassigned.map((u) => u.tripId)).toEqual(["auto-only"]);
    expect(r.unassigned[0]!.action).toContain("Add a auto driver");
  });

  it("gives every input trip either a route or an explanation, never neither", () => {
    const trips = [trip("a", near), trip("b", { lat: 0, lng: km(2) }), trip("c", { lat: 0, lng: km(3) }, { vehicleClass: "car" })];
    const r = plan(trips, [driver(1)]);
    const covered = new Set([...r.routes.flatMap((x) => x.tripIds), ...r.unassigned.map((u) => u.tripId)]);
    expect([...covered].sort()).toEqual(["a", "b", "c"]);
    expect(r.unassigned.every((u) => u.reason.length > 0)).toBe(true);
  });
});

describe("repeatability", () => {
  it("gives identical output for identical input", () => {
    const trips = [trip("a", near), trip("b", { lat: 0, lng: km(2) }, { mode: "pool", approvedPoolId: "p" }), trip("c", { lat: 0, lng: km(2.2) }, { mode: "pool", approvedPoolId: "p" })];
    const drivers = [driver(1), driver(2, { home: { lat: 0, lng: km(3) } })];
    expect(JSON.stringify(plan(trips, drivers))).toBe(JSON.stringify(plan([...trips].reverse(), [...drivers].reverse())));
  });

  it("plans nothing for no trips", () => {
    expect(plan([], [driver(1)])).toMatchObject({ groups: [], routes: [], unassigned: [] });
  });
});

describe("scale", () => {
  it("plans 200 trips against 40 drivers far inside the 30 second target, accounting for every trip", () => {
    const trips = Array.from({ length: 200 }, (_, i) =>
      trip(`t${i}`, { lat: ((i * 7) % 30) * km(0.1), lng: ((i * 13) % 30) * km(0.1) }, { windowStart: `0${6 + Math.floor((i % 6) / 3)}:${["00", "20", "40"][i % 3]}`, windowEnd: `0${7 + Math.floor((i % 6) / 3)}:${["00", "20", "40"][i % 3]}` }),
    );
    const drivers = Array.from({ length: 40 }, (_, i) => driver(i + 1, { home: { lat: (i % 8) * km(0.4), lng: (i % 5) * km(0.5) } }));
    const t0 = Date.now();
    const r = plan(trips, drivers);
    expect(Date.now() - t0).toBeLessThan(5000);
    const covered = new Set([...r.routes.flatMap((x) => x.tripIds), ...r.unassigned.map((u) => u.tripId)]);
    expect(covered.size).toBe(200);
    for (const route of r.routes) expect(route.tripIds.length).toBeLessThanOrEqual(route.capacity);
  });
});
