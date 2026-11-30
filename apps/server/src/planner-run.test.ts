/* eslint-disable @typescript-eslint/no-explicit-any */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, runMigrations } from "./db/client.js";
import { resetAndSeed } from "./db/reset.js";
import { runPlanner } from "./modules/planner/service.js";
import { makeClient, signInAs, startTestServer, type Api, type TestServer } from "./test-utils.js";

let ts: TestServer;
let ops: Api;
beforeAll(async () => {
  ts = await startTestServer();
});
afterAll(() => ts.server.close());
beforeEach(async () => {
  ts.reseed();
  ops = await signInAs(ts.base, "usr_ops_1");
});

function sql<T = Record<string, unknown>>(query: string, ...args: unknown[]): T[] {
  return ts.handle.sqlite.prepare(query).all(...args) as T[];
}
const count = (query: string, ...args: unknown[]) => (sql<{ c: number }>(query, ...args)[0] as { c: number }).c;
const run = async (query = "date=2026-12-01") => {
  const r = await ops("POST", `/api/ops/planner/run?${query}`);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json;
};
const routeOf = (run: any, riderName: string, direction = "outbound") => run.routes.find((r: any) => r.direction === direction && r.stops.some((s: any) => s.riderName === riderName));

describe("committing the planner for the seeded scenario", () => {
  it("assigns every scheduled trip for the date", async () => {
    const r = await run();
    expect(r).toMatchObject({ status: "committed", serviceDate: "2026-12-01", inputTrips: 30, assignedTrips: 30 });
    expect(r.unassigned).toHaveLength(0);
    expect(r.groups.length).toBe(11);
    expect(count("SELECT COUNT(*) c FROM trips WHERE service_date = '2026-12-01' AND state = 'assigned'")).toBe(30);
    expect(count("SELECT COUNT(*) c FROM trips WHERE service_date = '2026-12-01' AND state = 'scheduled'")).toBe(0);
    expect(count("SELECT COUNT(*) c FROM trips WHERE service_date = '2026-12-01' AND state = 'assigned' AND route_plan_id IS NOT NULL")).toBe(30);
  });

  it("records an assigned event for each trip, with the planner run as its idempotency key", async () => {
    const r = await run();
    const ev = sql<{ type: string; idempotency_key: string; actor_user_id: string }>("SELECT * FROM trip_events WHERE type = 'assigned' AND idempotency_key LIKE ?", `plan:${r.id}:%`);
    expect(ev).toHaveLength(30);
    expect(ev.every((e) => e.actor_user_id === "usr_ops_1")).toBe(true);
  });

  it("saves route plans with ordered stops whose times move forward", async () => {
    const r = await run();
    expect(count("SELECT COUNT(*) c FROM route_plans WHERE planner_run_id = ? AND status = 'published'", r.id)).toBe(r.routes.length);
    for (const route of r.routes) {
      const stops = sql<{ seq: number; planned_time: string; trip_id: string | null; stop_type: string }>("SELECT * FROM route_stops WHERE route_plan_id = ? ORDER BY seq", route.id);
      expect(stops).toHaveLength(route.tripIds.length + 1);
      expect(stops.map((s) => s.seq)).toEqual(stops.map((_, i) => i));
      const times = stops.map((s) => Date.parse(s.planned_time));
      expect([...times].sort((a, b) => a - b)).toEqual(times);
      const plan = sql<{ driver_id: string; starts_at: string; ends_at: string; score: number }>("SELECT * FROM route_plans WHERE id = ?", route.id)[0]!;
      expect(plan.driver_id).toBe(route.driverId);
      expect(plan.score).toBe(route.score.total);
      expect(Date.parse(plan.starts_at)).toBeLessThanOrEqual(times[0]!);
      if (route.direction === "outbound") expect(stops.at(-1)).toMatchObject({ trip_id: null, stop_type: "dropoff" });
      else expect(stops[0]).toMatchObject({ trip_id: null, stop_type: "pickup" });
    }
  });

  it("prefers each rider's usual driver, and keeps an approved pool together", async () => {
    const r = await run();
    expect(routeOf(r, "Aarav Rao").driverId).toBe("drv_1");
    expect(routeOf(r, "Aarav Rao").tripIds).toHaveLength(2); // siblings share
    expect(routeOf(r, "Diya Shetty").driverId).toBe("drv_2");
    const maple = routeOf(r, "Kabir Menon");
    expect(maple.driverId).toBe("drv_3");
    expect(maple.stops.filter((s: any) => s.riderName).map((s: any) => s.riderName).sort()).toEqual(["Kabir Menon", "Myra Iyer", "Reyansh Pillai"]);
    expect(maple.explanation).toContain("Continuity 1.00: drove 3 of 3 riders before");
  });

  it("excludes the driver whose licence expired, and explains it", async () => {
    const r = await run();
    const day = routeOf(r, "Karthik Bhat");
    expect(day.driverId).not.toBe("drv_5");
    expect(day.explanation).toContain("Gopal Rao (drv_5): driver licence expired on 2026-11-29");
    expect(day.driverNotes.find((n: any) => n.driverId === "drv_5")).toMatchObject({ outcome: "excluded", reason: "driver licence expired on 2026-11-29" });
    expect(day.score.continuity).toBe(0); // the usual driver is excluded, so nobody has history with them
    expect(r.routes.some((x: any) => x.driverId === "drv_5")).toBe(false);
  });

  it("holds the standby driver back", async () => {
    const r = await run();
    expect(r.routes.some((x: any) => x.driverId === "drv_6")).toBe(false);
  });

  it("never double-books a driver", async () => {
    const r = await run();
    const byDriver = new Map<string, any[]>();
    for (const route of r.routes) (byDriver.get(route.driverId) ?? byDriver.set(route.driverId, []).get(route.driverId)!).push(route);
    for (const list of byDriver.values()) {
      const sorted = [...list].sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
      for (let i = 1; i < sorted.length; i++) expect(Date.parse(sorted[i].startsAt)).toBeGreaterThanOrEqual(Date.parse(sorted[i - 1].endsAt));
    }
  });

  it("keeps a night shift's morning return on the shift's service date", async () => {
    const r = await run();
    const ret = routeOf(r, "Pooja Reddy", "return");
    expect(ret.stops[0].plannedTime).toBe("2026-12-02T00:45:00.000Z");
    expect(sql<{ service_date: string }>("SELECT service_date FROM route_plans WHERE id = ?", ret.id)[0]!.service_date).toBe("2026-12-01");
  });

  it("stores a planner run log with a reason for every assignment", async () => {
    const r = await run();
    const row = sql<any>("SELECT * FROM planner_runs WHERE id = ?", r.id)[0];
    expect(row).toMatchObject({ service_date: "2026-12-01", input_trips: 30, group_count: 11, route_count: 16, assigned_trips: 30, unassigned_count: 0, travel_source: "straight_line_estimate" });
    expect(row.execution_ms).toBeGreaterThan(0);
    const logged = JSON.parse(row.result);
    expect(logged.routes).toHaveLength(16);
    expect(logged.routes.every((x: any) => typeof x.explanation === "string" && x.explanation.includes("selected"))).toBe(true);
    expect(new Set(logged.routes.flatMap((x: any) => x.tripIds)).size).toBe(30);
    expect(JSON.parse(row.config).weights).toEqual({ continuity: 0.4, proximity: 0.3, reliability: 0.2, capacityFit: 0.1 });
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'planner.run' AND entity_id = ?", r.id)).toBe(1);
  });

  it("lists and reopens past runs", async () => {
    const r = await run();
    const list = (await ops("GET", "/api/ops/planner/runs")).json.runs;
    expect(list[0]).toMatchObject({ id: r.id, serviceDate: "2026-12-01", routeCount: 16, assignedTrips: 30, unassignedCount: 0 });
    const again = (await ops("GET", `/api/ops/planner/runs/${r.id}`)).json;
    expect(again.routes.map((x: any) => x.id)).toEqual(r.routes.map((x: any) => x.id));
    expect(again.routes[0].explanation).toBe(r.routes[0].explanation);
    expect((await ops("GET", "/api/ops/planner/runs/nope")).status).toBe(404);
  });
});

describe("notifying riders", () => {
  it("tells each family which driver and vehicle were assigned, labelled as demo data", async () => {
    await run();
    const n = sql<{ title: string; body: string }>("SELECT title, body FROM notifications WHERE type = 'trip_assigned' AND user_id = 'usr_parent_rao'");
    expect(n).toHaveLength(4); // two children, two rides each
    expect(n[0]!.title).toBe("Driver confirmed for 2026-12-01");
    expect(n.some((x) => x.body.includes("Ramesh Kumar") && x.body.includes("DEMO-AUTO-01") && x.body.includes("Demo data"))).toBe(true);
  });

  it("shows the driver on the rider's Today screen", async () => {
    await run();
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const upcoming = (await rao("GET", "/api/rider/today")).json.riders[0].upcoming[0];
    expect(upcoming).toMatchObject({ serviceDate: "2026-12-01", state: "assigned", stateLabel: "Driver confirmed" });
    expect(upcoming.assignment).toEqual({ driverName: "Ramesh Kumar", vehicleType: "auto", registration: "DEMO-AUTO-01" });
  });

  it("does not notify anyone twice for the same assignment", async () => {
    await run();
    await run();
    expect(count("SELECT COUNT(*) c FROM notifications WHERE type = 'trip_assigned' AND user_id = 'usr_parent_rao'")).toBe(4);
  });
});

describe("previewing and re-running", () => {
  it("a preview computes the plan but changes nothing and is not saved", async () => {
    const r = await run("date=2026-12-01&commit=false");
    expect(r).toMatchObject({ id: "preview", status: "preview", assignedTrips: 30 });
    expect(r.routes.length).toBe(16);
    expect(count("SELECT COUNT(*) c FROM trips WHERE service_date = '2026-12-01' AND state = 'scheduled'")).toBe(30);
    expect(count("SELECT COUNT(*) c FROM route_plans WHERE service_date = '2026-12-01'")).toBe(0);
    expect(count("SELECT COUNT(*) c FROM planner_runs")).toBe(0);
    expect(count("SELECT COUNT(*) c FROM notifications WHERE type = 'trip_assigned'")).toBe(0);
  });

  it("a preview and the committed run agree", async () => {
    const preview = await run("date=2026-12-01&commit=false");
    const real = await run();
    expect(real.routes.map((x: any) => [x.driverId, x.tripIds])).toEqual(preview.routes.map((x: any) => [x.driverId, x.tripIds]));
  });

  it("running again never overwrites committed assignments", async () => {
    await run();
    const before = sql("SELECT id, route_plan_id, state FROM trips WHERE service_date = '2026-12-01' ORDER BY id");
    const plansBefore = sql("SELECT id, driver_id FROM route_plans WHERE service_date = '2026-12-01' ORDER BY id");
    const second = await run();
    expect(second).toMatchObject({ inputTrips: 0, assignedTrips: 0 });
    expect(second.routes).toHaveLength(0);
    expect(sql("SELECT id, route_plan_id, state FROM trips WHERE service_date = '2026-12-01' ORDER BY id")).toEqual(before);
    expect(sql("SELECT id, driver_id FROM route_plans WHERE service_date = '2026-12-01' ORDER BY id")).toEqual(plansBefore);
    expect(count("SELECT COUNT(*) c FROM planner_runs WHERE service_date = '2026-12-01'")).toBe(2); // both runs are logged
  });

  it("keeps a driver on an earlier run's route busy when a later run plans a new trip", async () => {
    // Plan everything except one family's trips by marking them skipped first, then bring one back and re-run.
    ts.handle.sqlite.prepare("UPDATE trips SET state = 'cancelled' WHERE id IN ('trip_sub_aarav_2026-12-01_o', 'trip_sub_anika_2026-12-01_o')").run();
    await run();
    expect(count("SELECT COUNT(*) c FROM route_plans WHERE service_date = '2026-12-01' AND driver_id = 'drv_1'")).toBeGreaterThan(0);
    // Late addition: a trip for Aarav appears at the same time drv_1 is already committed elsewhere.
    ts.handle.sqlite.prepare("UPDATE trips SET state = 'scheduled', route_plan_id = NULL WHERE id = 'trip_sub_aarav_2026-12-01_o'").run();
    const late = await run();
    const route = late.routes.find((x: any) => x.tripIds.includes("trip_sub_aarav_2026-12-01_o"));
    expect(route).toBeDefined();
    // The usual driver is on the 07:15 Shetty route? Either way they are never double-booked.
    const mine = sql<{ starts_at: string; ends_at: string }>("SELECT starts_at, ends_at FROM route_plans WHERE driver_id = ? AND service_date = '2026-12-01' AND id != ?", route.driverId, route.id);
    for (const other of mine) expect(Date.parse(other.ends_at) <= Date.parse(route.startsAt) || Date.parse(other.starts_at) >= Date.parse(route.endsAt)).toBe(true);
  });
});

describe("hard constraints on real data", () => {
  it("leaves trips unassigned, still scheduled, with a reason and a rider notification, when no vehicle is available", async () => {
    ts.handle.sqlite.prepare("UPDATE vehicles SET state = 'unavailable' WHERE type = 'van'").run();
    const r = await run();
    expect(r.unassigned.length).toBeGreaterThan(0);
    const kabir = r.unassigned.find((u: any) => u.riderName === "Kabir Menon" && u.direction === "outbound");
    expect(kabir.reason).toContain("Vehicle is unavailable");
    expect(kabir.reason).toContain("Imran Pasha (drv_3) excluded");
    expect(kabir.action.length).toBeGreaterThan(0);
    expect(sql<{ state: string }>("SELECT state FROM trips WHERE id = 'trip_sub_kabir_2026-12-01_o'")[0]!.state).toBe("scheduled");
    expect(r.assignedTrips + r.unassigned.length).toBe(30); // every trip is accounted for
    expect(routeOf(r, "Aarav Rao")).toBeDefined(); // autos are unaffected
    const menon = sql<{ title: string; body: string }>("SELECT title, body FROM notifications WHERE type = 'trip_unassigned' AND user_id = 'usr_parent_menon'");
    expect(menon[0]).toMatchObject({ title: "We're arranging an update" });
    expect(menon[0]!.body).not.toMatch(/confirmed a driver for Kabir Menon's outbound ride on 2026-12-01\.$/); // never claims a driver exists
    expect(JSON.parse(sql<{ result: string }>("SELECT result FROM planner_runs WHERE id = ?", r.id)[0]!.result).unassigned).toHaveLength(r.unassigned.length);
  });

  it("excludes a driver whose licence has expired, even the usual one, and plans around them", async () => {
    ts.handle.sqlite.prepare("UPDATE documents SET valid_until = '2026-11-20', status = 'expired' WHERE id = 'doc_drv_1_licence'").run();
    const r = await run();
    expect(r.routes.some((x: any) => x.driverId === "drv_1")).toBe(false);
    const rao = routeOf(r, "Aarav Rao");
    const note = rao ? rao.driverNotes.find((n: any) => n.driverId === "drv_1") : r.unassigned.find((u: any) => u.riderName === "Aarav Rao").driverNotes.find((n: any) => n.driverId === "drv_1");
    expect(note).toMatchObject({ outcome: "excluded", reason: "driver licence expired on 2026-11-20" });
  });

  it("checks documents against the service date, not today", async () => {
    // The licence is valid today (30 Nov) but expires before the service date.
    ts.handle.sqlite.prepare("UPDATE documents SET valid_until = '2026-11-30' WHERE id = 'doc_drv_1_licence'").run();
    const r = await run();
    expect(r.routes.some((x: any) => x.driverId === "drv_1")).toBe(false);
    const planToday = await run("date=2026-11-30&commit=false");
    expect(planToday.routes.some((x: any) => x.driverId === "drv_1")).toBe(true);
  });

  it("never puts more riders in a vehicle than it has seats", async () => {
    ts.handle.sqlite.prepare("UPDATE vehicles SET capacity = 2 WHERE type = 'van'").run();
    const r = await run();
    for (const route of r.routes) expect(route.tripIds.length).toBeLessThanOrEqual(route.capacity);
    const stopsPerPlan = sql<{ id: string; riders: number; capacity: number }>(
      "SELECT rp.id, (SELECT COUNT(*) FROM route_stops s WHERE s.route_plan_id = rp.id AND s.trip_id IS NOT NULL) AS riders, v.capacity FROM route_plans rp JOIN vehicles v ON v.id = rp.vehicle_id WHERE rp.service_date = '2026-12-01'",
    );
    expect(stopsPerPlan.every((p) => p.riders <= p.capacity)).toBe(true);
    expect(r.warnings.join(" ")).toContain("split");
    expect(r.assignedTrips + r.unassigned.length).toBe(30);
  });

  it("holds the standby driver back, and uses them only as a last resort", async () => {
    ts.handle.sqlite.prepare("UPDATE vehicles SET type = 'van', capacity = 6 WHERE id = 'veh_6'").run(); // the standby now drives a van
    ts.handle.sqlite.prepare("UPDATE drivers SET state = 'suspended' WHERE id IN ('drv_3', 'drv_4')").run();
    const r = await run();
    expect(r.routes.some((x: any) => x.driverId === "drv_6")).toBe(true);
    expect(r.warnings.join(" ")).toContain("standby driver was used");
  });
});

describe("the planner endpoints", () => {
  it("is for operations admins only", async () => {
    expect((await makeClient(ts.base)("POST", "/api/ops/planner/run")).status).toBe(401);
    expect((await (await signInAs(ts.base, "usr_parent_rao"))("POST", "/api/ops/planner/run")).status).toBe(403);
    expect((await (await signInAs(ts.base, "usr_drv_1"))("POST", "/api/ops/planner/run")).status).toBe(403);
    expect((await (await signInAs(ts.base, "usr_school_admin"))("GET", "/api/ops/planner/runs")).status).toBe(403);
  });

  it("plans tomorrow by default, as tonight's run", async () => {
    const r = (await ops("POST", "/api/ops/planner/run")).json;
    expect(r.serviceDate).toBe("2026-12-01");
  });

  it("validates the date", async () => {
    const past = await ops("POST", "/api/ops/planner/run?date=2026-11-29");
    expect(past.status).toBe(400);
    expect(past.json.error.code).toBe("date_in_past");
    expect((await ops("POST", "/api/ops/planner/run?date=banana")).status).toBe(400);
    expect((await ops("POST", "/api/ops/planner/run?commit=maybe")).status).toBe(400);
  });

  it("plans nothing, honestly, for a date with no scheduled trips", async () => {
    const r = (await ops("POST", "/api/ops/planner/run?date=2026-12-20")).json;
    expect(r).toMatchObject({ inputTrips: 0, assignedTrips: 0 });
    expect(r.routes).toEqual([]);
  });
});

describe("repeatability", () => {
  it("gives the same plan from the same seed on a fresh database", async () => {
    const migrations = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../drizzle");
    const other = openDatabase(":memory:");
    runMigrations(other, migrations);
    resetAndSeed(other);
    const strip = (v: any) => JSON.stringify({ ...v, executionMs: 0 });
    const a = runPlanner(ts.handle, { date: "2026-12-01", commit: false, actorUserId: null });
    const b = runPlanner(other, { date: "2026-12-01", commit: false, actorUserId: null });
    expect(strip(a)).toBe(strip(b));
  });
});
