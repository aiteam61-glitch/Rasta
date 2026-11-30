/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runSimulation, type SimOptions } from "./simulator/run.js";
import { connectSocket, signInAs, startTestServer, type Api, type TestServer, type TestSocket } from "./test-utils.js";

let ts: TestServer;
let ops: Api;
const open: TestSocket[] = [];
beforeAll(async () => {
  ts = await startTestServer();
});
afterAll(() => ts.live.close());
beforeEach(async () => {
  ts.reseed();
  ops = await signInAs(ts.base, "usr_ops_1");
});
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

const sql = <T = Record<string, any>>(q: string, ...a: unknown[]) => ts.handle.sqlite.prepare(q).all(...a) as T[];
const count = (q: string, ...a: unknown[]) => (sql<{ c: number }>(q, ...a)[0] as { c: number }).c;

/** Wraps fetch so the test can see every URL the simulator calls. */
function recordingFetch() {
  const calls: { method: string; url: string }[] = [];
  const fn: typeof fetch = (input, init) => {
    calls.push({ method: init?.method ?? "GET", url: String(input) });
    return fetch(input, init);
  };
  return { fn, calls };
}
const fast = (over: Partial<SimOptions>, fetchFn: typeof fetch): SimOptions => ({
  apiUrl: ts.base, userId: "usr_drv_1", intervalMs: 15, speedKmph: 40, stepMeters: 15, auto: false, waitForStartSeconds: 5, maxSeconds: 90, fetchFn, log: () => undefined, ...over,
});
async function planToday() {
  const run = (await ops("POST", "/api/ops/planner/run?date=2026-11-30")).json;
  return run.routes.find((r: any) => r.direction === "outbound" && r.driverId === "drv_1" && r.stops.some((s: any) => s.riderName === "Aarav Rao"));
}

describe("the driver simulator", () => {
  it("drives a whole route as a driver would, and the rider's family sees it through the server", async () => {
    const route = await planToday();
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const family = await connectSocket(ts.base, rao.cookie());
    open.push(family);
    const iyer = await connectSocket(ts.base, (await signInAs(ts.base, "usr_parent_iyer")).cookie());
    open.push(iyer);

    const rec = recordingFetch();
    const summary = await runSimulation(fast({ auto: true }, rec.fn));

    expect(summary).toMatchObject({ routeId: route.id, completed: true, rejected: 0 });
    expect(summary.accepted).toBeGreaterThan(20);
    expect(summary.actions[0]).toBe("start");
    expect(summary.actions).toEqual(expect.arrayContaining(["arrive", "board", "drop"]));

    // Every trip completed through the real state machine, with the simulated driver as the actor.
    for (const tripId of route.tripIds) {
      expect(sql<{ state: string }>("SELECT state FROM trips WHERE id = ?", tripId)[0]!.state).toBe("completed");
      expect(sql<{ actor_user_id: string }>("SELECT actor_user_id FROM trip_events WHERE trip_id = ? AND type = 'dropped'", tripId)[0]!.actor_user_id).toBe("usr_drv_1");
    }
    expect(sql<{ status: string }>("SELECT status FROM route_plans WHERE id = ?", route.id)[0]!.status).toBe("completed");
    expect(count("SELECT COUNT(*) c FROM driver_positions")).toBe(0); // location is not kept after the route

    // Positions were stored as simulated (Demo) pings along the cached waypoints.
    expect(count("SELECT COUNT(*) c FROM location_pings WHERE id LIKE 'lp_%' AND simulated = 1")).toBe(summary.accepted);
    expect(count("SELECT COUNT(*) c FROM location_pings WHERE id LIKE 'lp_%' AND simulated = 0")).toBe(0);

    // The family got the live stream and the state changes from the server; the other family got nothing.
    await family.settle(300);
    expect(family.events("trip:location").length).toBeGreaterThan(20);
    expect(family.events("trip:location").every((e) => e.source === "simulator")).toBe(true);
    expect(family.events("trip:state").map((e) => e.state)).toEqual(expect.arrayContaining(["at_pickup", "boarded", "in_transit", "at_destination", "completed"]));
    expect(iyer.log).toEqual([]);

    // The simulator is a driver client: it signed in and used the driver's own API, and never any rider or ops endpoint.
    expect(rec.calls.length).toBeGreaterThan(5);
    for (const c of rec.calls) expect(c.url, `${c.method} ${c.url}`).toMatch(/\/auth\/demo-login$|\/api\/driver\//);
    expect(rec.calls.some((c) => /\/api\/rider|\/api\/ops|\/api\/onboarding/.test(c.url))).toBe(false);
  }, 90_000);

  it("streams the location of a route a person has started, and leaves the buttons to them", async () => {
    const route = await planToday();
    const driver = await signInAs(ts.base, "usr_drv_1");
    const rec = recordingFetch();
    const running = runSimulation(fast({ maxSeconds: 3 }, rec.fn));
    await new Promise((r) => setTimeout(r, 400)); // the simulator is waiting for the driver to start
    expect(count("SELECT COUNT(*) c FROM driver_positions")).toBe(0);
    expect((await driver("POST", `/api/driver/routes/${route.id}/actions`, { action: "start", idempotencyKey: randomUUID() })).status).toBe(200);
    const summary = await running;

    expect(summary.accepted).toBeGreaterThan(10);
    expect(summary.completed).toBe(false);
    expect(summary.actions).toEqual([]); // it pressed nothing
    expect(sql<{ source: string }>("SELECT source FROM driver_positions")[0]!.source).toBe("simulator");
    expect(sql("SELECT state FROM trips WHERE route_plan_id = ?", route.id).every((t: any) => t.state === "en_route")).toBe(true); // nobody arrived without the driver
    expect(rec.calls.filter((c) => c.method === "POST" && c.url.includes("/actions"))).toEqual([]);
  }, 30_000);

  it("waits at a stop until the driver has finished there, then drives on", async () => {
    const route = await planToday();
    const driver = await signInAs(ts.base, "usr_drv_1");
    const pos = () => sql<{ lat: number; lng: number }>("SELECT lat, lng FROM driver_positions")[0];
    const view = async () => (await driver("GET", "/api/driver/routes")).json.routes.find((r: any) => r.id === route.id);
    const ac = new AbortController();
    const running = runSimulation(fast({ maxSeconds: 60, signal: ac.signal }, fetch));
    await driver("POST", `/api/driver/routes/${route.id}/actions`, { action: "start", idempotencyKey: randomUUID() });

    // Wait for the vehicle to reach the first stop.
    let v = await view();
    for (let i = 0; i < 400 && !(v.next?.distanceMeters !== null && v.next?.distanceMeters <= 40); i++) {
      await new Promise((r) => setTimeout(r, 50));
      v = await view();
    }
    expect(v.next.distanceMeters).toBeLessThanOrEqual(40);

    // It stays put while the driver has not pressed anything.
    const a = pos();
    await new Promise((r) => setTimeout(r, 400));
    expect(pos()).toEqual(a);

    // The driver finishes at this stop: arrive, then board each rider. Only then does the vehicle move on.
    for (let i = 0; i < 10; i++) {
      v = await view();
      if (v.next.distanceMeters > 100) break;
      const p = v.next.primary;
      await driver("POST", `/api/driver/routes/${route.id}/actions`, { action: p.action, tripIds: p.tripIds, idempotencyKey: randomUUID() });
    }
    const b = pos();
    await new Promise((r) => setTimeout(r, 600));
    expect(pos()).not.toEqual(b);

    ac.abort();
    const summary = await running;
    expect(summary.reason).toBe("Stopped.");
    expect(summary.actions).toEqual([]); // it never pressed a button
  }, 60_000);

  it("says so when there is no route to drive", async () => {
    const summary = await runSimulation(fast({ userId: "usr_drv_2" }, fetch));
    expect(summary).toMatchObject({ routeId: null, ticks: 0 });
    expect(summary.reason).toContain("No route to drive");
  });

  it("cannot sign in as anyone but a seeded demo user", async () => {
    await expect(runSimulation(fast({ userId: "usr_nobody" }, fetch))).rejects.toThrow(/Sign-in/);
  });
});
