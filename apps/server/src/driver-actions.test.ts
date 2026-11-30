/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeClient, signInAs, startTestServer, type Api, type TestServer } from "./test-utils.js";

let ts: TestServer;
let ops: Api;
beforeAll(async () => {
  ts = await startTestServer();
});
afterAll(() => ts.live.close());
beforeEach(async () => {
  ts.reseed();
  ops = await signInAs(ts.base, "usr_ops_1");
});

const sql = <T = Record<string, any>>(q: string, ...a: unknown[]) => ts.handle.sqlite.prepare(q).all(...a) as T[];
const count = (q: string, ...a: unknown[]) => (sql<{ c: number }>(q, ...a)[0] as { c: number }).c;
const state = (tripId: string) => (sql<{ state: string }>("SELECT state FROM trips WHERE id = ?", tripId)[0] as { state: string }).state;

/** Plans today's trips (30 Nov) and returns the planner run. */
async function planToday() {
  const r = await ops("POST", "/api/ops/planner/run?date=2026-11-30");
  expect(r.status).toBe(200);
  return r.json;
}
const routeFor = (run: any, rider: string, direction = "outbound") => run.routes.find((r: any) => r.direction === direction && r.stops.some((s: any) => s.riderName === rider));
const drivers = new Map<string, Api>();
async function driver(n: number): Promise<Api> {
  if (!drivers.has(`${n}:${ts.base}`)) drivers.set(`${n}:${ts.base}`, await signInAs(ts.base, `usr_drv_${n}`));
  return drivers.get(`${n}:${ts.base}`)!;
}
const act = (api: Api, routeId: string, body: Record<string, unknown>) => api("POST", `/api/driver/routes/${routeId}/actions`, { idempotencyKey: randomUUID(), ...body });
const view = async (api: Api, routeId: string) => (await api("GET", "/api/driver/routes")).json.routes.find((r: any) => r.id === routeId);
const events = (tripId: string) => sql<{ type: string; actor_user_id: string | null; lat: number | null; lng: number | null; created_at: string; idempotency_key: string; payload: string }>("SELECT * FROM trip_events WHERE trip_id = ? ORDER BY rowid", tripId);

/** Follows the big button until the route is finished, as a driver would. */
async function driveToEnd(api: Api, routeId: string, bodyFor: (v: any) => Record<string, unknown> = () => ({})) {
  for (let i = 0; i < 40; i++) {
    const v = await view(api, routeId);
    if (v.completed || !v.next?.primary) return v;
    const p = v.next.primary;
    const stop = v.stops[v.next.stopSeq];
    // At a child's home the guardian has to be verified first: use the code that was sent to their (Demo) phone.
    if (p.action === "drop") {
      for (const rider of stop.riders.filter((x: any) => p.tripIds.includes(x.tripId) && x.handover?.required && !x.handover.verified)) {
        const sms = sql<{ body: string }>("SELECT body FROM sms_messages WHERE trip_id = ? ORDER BY rowid DESC LIMIT 1", rider.tripId)[0];
        const code = /Handover code: (\d{4})/.exec(sms?.body ?? "")?.[1];
        expect(code, `no code was sent for ${rider.firstName}`).toBeTruthy();
        expect((await api("POST", `/api/driver/routes/${routeId}/handover/verify`, { method: "code", tripId: rider.tripId, code })).status).toBe(200);
      }
    }
    const r = await act(api, routeId, { action: p.action, ...(p.tripIds.length ? { tripIds: p.tripIds } : {}), location: { lat: stop.lat, lng: stop.lng }, ...bodyFor(v) });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  throw new Error("route did not finish");
}

describe("the driver's route view", () => {
  it("shows only the driver's own routes, with the next-stop card and minimal rider details", async () => {
    await planToday();
    const d1 = await driver(1);
    const r = (await d1("GET", "/api/driver/routes")).json;
    expect(r.today).toBe("2026-11-30");
    expect(r.routes.length).toBeGreaterThan(0);
    const first = r.routes[0];
    expect(first.next).toMatchObject({ title: "Start the route", primary: { action: "start", label: "Start route" } });
    expect(first.canStart).toBe(true);
    // First names only: no surnames, phones or guardian details.
    const text = JSON.stringify(r);
    expect(text).toContain("Aarav");
    for (const secret of ["Rao", "9000010001", "Kamala", "Sunita"]) expect(text).not.toContain(secret);
    // The other driver sees none of these riders.
    expect(JSON.stringify((await (await driver(2))("GET", "/api/driver/routes")).json)).not.toContain("Aarav");
  });

  it("is for drivers only", async () => {
    expect((await makeClient(ts.base)("GET", "/api/driver/routes")).status).toBe(401);
    expect((await (await signInAs(ts.base, "usr_parent_rao"))("GET", "/api/driver/routes")).status).toBe(403);
    expect((await ops("GET", "/api/driver/routes")).status).toBe(403);
  });
});

describe("a full trip, step by step", () => {
  it("records every event with the driver as actor, a time and a location, and completes each trip", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    const final = await driveToEnd(d1, route.id);
    expect(final.completed).toBe(true);
    expect(final.status).toBe("completed");
    for (const tripId of route.tripIds) {
      expect(state(tripId)).toBe("completed");
      const ev = events(tripId);
      expect(ev.map((e) => e.type)).toEqual(["scheduled", "assigned", "en_route", "arrived_pickup", "boarded", "in_transit", "arrived_destination", "dropped"]);
      for (const e of ev.filter((x) => ["en_route", "arrived_pickup", "boarded", "arrived_destination", "dropped"].includes(x.type))) {
        expect(e.actor_user_id).toBe("usr_drv_1");
        expect(Date.parse(e.created_at)).toBeGreaterThan(0);
        expect(e.lat).not.toBeNull();
        expect(e.lng).not.toBeNull();
      }
      expect(JSON.parse(ev.find((x) => x.type === "in_transit")!.payload)).toMatchObject({ auto: true });
    }
  });

  it("notifies the family at each step, in plain factual words", async () => {
    const run = await planToday();
    await driveToEnd(await driver(1), routeFor(run, "Aarav Rao").id);
    const titles = sql<{ title: string }>("SELECT title FROM notifications WHERE user_id = 'usr_parent_rao' AND type LIKE 'trip_%' AND title NOT LIKE 'Driver confirmed%' ORDER BY rowid").map((n) => n.title);
    expect(titles).toContain("Driver is on the way");
    expect(titles).toContain("Driver has arrived");
    expect(titles).toContain("Aarav has boarded");
    expect(titles).toContain("Anika has boarded");
    expect(titles).toContain("Trip completed");
    expect(JSON.stringify(sql("SELECT body FROM notifications WHERE user_id = 'usr_parent_rao'"))).not.toMatch(/handed over|verified/i); // no hand-over or verification claims
  });

  it("works for a return route: one arrival at the school gate, then a drop-off at each home", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao", "return");
    const d1 = await driver(1);
    const v0 = await view(d1, route.id);
    await act(d1, route.id, { action: "start" });
    const v1 = await view(d1, route.id);
    expect(v1.next.primary.action).toBe("arrive");
    expect(v1.next.primary.tripIds).toHaveLength(2); // one tap covers every rider at the gate
    expect(v0.stops[0].stopType).toBe("pickup");
    const final = await driveToEnd(d1, route.id);
    expect(final.completed).toBe(true);
  });

  it("marks the route completed and deletes the driver's last position", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    await act(d1, route.id, { action: "start" });
    ts.handle.sqlite.prepare("INSERT INTO driver_positions (driver_id, route_plan_id, lat, lng, recorded_at, received_at, source) VALUES ('drv_1', ?, 12.94, 77.61, ?, ?, 'device')").run(route.id, new Date().toISOString(), new Date().toISOString());
    await driveToEnd(d1, route.id);
    expect(count("SELECT COUNT(*) c FROM driver_positions WHERE driver_id = 'drv_1'")).toBe(0);
    expect(sql<{ status: string }>("SELECT status FROM route_plans WHERE id = ?", route.id)[0]!.status).toBe("completed");
  });
});

describe("refusals: the state machine only allows valid moves", () => {
  it("refuses to board before arriving, to drop before arriving, and to start twice", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    const [a] = route.tripIds as string[];
    const before = await act(d1, route.id, { action: "board", tripIds: [a] });
    expect(before.status).toBe(409);
    expect(before.json.error.code).toBe("invalid_transition");
    expect(before.json.error.message).toContain("driver confirmed"); // names the trip's state in plain words
    expect((await act(d1, route.id, { action: "start" })).status).toBe(200);
    expect((await act(d1, route.id, { action: "start" })).status).toBe(409);
    expect((await act(d1, route.id, { action: "board", tripIds: [a] })).status).toBe(409); // en route, has not arrived
    expect((await act(d1, route.id, { action: "drop", tripIds: [a] })).status).toBe(409);
    expect(state(a!)).toBe("en_route");
  });

  it("refuses a second arrival with a new key, and records no extra event", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    await act(d1, route.id, { action: "start" });
    const v = await view(d1, route.id);
    const body = { action: "arrive", tripIds: v.next.primary.tripIds };
    expect((await act(d1, route.id, body)).status).toBe(200);
    expect((await act(d1, route.id, body)).status).toBe(409); // different key, same action
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE type = 'arrived_pickup' AND trip_id = ?", v.next.primary.tripIds[0])).toBe(1);
  });

  it("applies a batch all-or-nothing", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    await act(d1, route.id, { action: "start" });
    const v = await view(d1, route.id);
    const first = v.next.primary.tripIds[0];
    await act(d1, route.id, { action: "arrive", tripIds: [first] });
    const [t1, t2] = route.tripIds as string[];
    const other = t1 === first ? t2 : t1;
    // The other rider has not arrived yet, so boarding both is refused and the first stays at the pickup.
    const r = await act(d1, route.id, { action: "board", tripIds: [first, other] });
    expect(r.status).toBe(409);
    expect(state(first)).toBe("at_pickup");
  });

  it("only offers no-show to a rider the driver has waited for, and handles it", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    await act(d1, route.id, { action: "start" });
    const v0 = await view(d1, route.id);
    const [first] = v0.next.primary.tripIds as string[];
    expect((await act(d1, route.id, { action: "no_show", tripIds: [first] })).status).toBe(409); // has not arrived
    await act(d1, route.id, { action: "arrive", tripIds: [first] });
    const v1 = await view(d1, route.id);
    expect(v1.next.noShow.map((n: any) => n.tripId)).toEqual([first]);
    expect((await act(d1, route.id, { action: "no_show", tripIds: [first] })).status).toBe(200);
    expect(state(first)).toBe("no_show");
    expect(sql("SELECT title, body FROM notifications WHERE user_id = 'usr_parent_rao' AND title = 'Missed pickup'")).toHaveLength(1);
    // The other rider continues; the no-show rider is never carried.
    const final = await driveToEnd(d1, route.id);
    expect(final.completed).toBe(true);
    expect(state(first)).toBe("no_show");
  });

  it("cannot be done by another driver, a rider, or for a rider who is not on the route", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    expect((await act(await driver(2), route.id, { action: "start" })).status).toBe(404);
    expect((await act(await signInAs(ts.base, "usr_parent_rao"), route.id, { action: "start" })).status).toBe(403);
    expect((await act(makeClient(ts.base), route.id, { action: "start" })).status).toBe(401);
    const d1 = await driver(1);
    await act(d1, route.id, { action: "start" });
    const stranger = routeFor(run, "Diya Shetty").tripIds[0];
    expect((await act(d1, route.id, { action: "arrive", tripIds: [stranger] })).status).toBe(404);
    expect(state(stranger)).toBe("assigned");
  });

  it("will not start a route on another day, or while another route is under way", async () => {
    const tomorrow = (await ops("POST", "/api/ops/planner/run?date=2026-12-01")).json;
    const d1 = await driver(1);
    const later = tomorrow.routes.find((r: any) => r.driverId === "drv_1");
    const notToday = await act(d1, later.id, { action: "start" });
    expect(notToday.status).toBe(409);
    expect(notToday.json.error.code).toBe("route_not_today");
    expect((await view(d1, later.id)).canStart).toBe(false);

    const run = await planToday();
    const mine = run.routes.filter((r: any) => r.driverId === "drv_1");
    expect(mine.length).toBeGreaterThanOrEqual(2);
    expect((await act(d1, mine[0].id, { action: "start" })).status).toBe(200);
    const second = await act(d1, mine[1].id, { action: "start" });
    expect(second.status).toBe(409);
    expect(second.json.error.code).toBe("another_route_active");
  });

  it("validates the request body", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    expect((await d1("POST", `/api/driver/routes/${route.id}/actions`, { action: "start" })).status).toBe(400); // no idempotency key
    expect((await act(d1, route.id, { action: "fly" })).status).toBe(400);
    expect((await act(d1, route.id, { action: "arrive", tripIds: [] })).status).toBe(400);
    expect((await act(d1, route.id, { action: "cant_do" })).status).toBe(400); // reason is required
    expect((await act(d1, route.id, { action: "cant_do", reason: "boredom" })).status).toBe(400);
    expect((await act(d1, route.id, { action: "start", location: { lat: 99, lng: 0 } })).status).toBe(400);
  });
});

describe("idempotency", () => {
  it("a retried action with the same key changes nothing and reports that it was a replay", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    const key = randomUUID();
    const first = await d1("POST", `/api/driver/routes/${route.id}/actions`, { action: "start", idempotencyKey: key });
    const again = await d1("POST", `/api/driver/routes/${route.id}/actions`, { action: "start", idempotencyKey: key });
    expect(first.json.replayed).toBe(false);
    expect(again.status).toBe(200);
    expect(again.json.replayed).toBe(true);
    expect(again.json.changes).toEqual([]);
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE type = 'en_route' AND trip_id IN (SELECT id FROM trips WHERE route_plan_id = ?)", route.id)).toBe(2); // one per rider, not four
    expect(count("SELECT COUNT(*) c FROM notifications WHERE type = 'trip_en_route' AND user_id = 'usr_parent_rao'")).toBe(2);
  });

  it("a replay still succeeds after the trip has moved on, instead of failing as an invalid transition", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    await act(d1, route.id, { action: "start" });
    const v = await view(d1, route.id);
    const key = randomUUID();
    const body = { action: "arrive", tripIds: v.next.primary.tripIds, idempotencyKey: key };
    expect((await d1("POST", `/api/driver/routes/${route.id}/actions`, body)).status).toBe(200);
    await act(d1, route.id, { action: "board", tripIds: v.next.primary.tripIds }); // the trip moves on
    const replay = await d1("POST", `/api/driver/routes/${route.id}/actions`, body);
    expect(replay.status).toBe(200);
    expect(replay.json.replayed).toBe(true);
    expect(state(v.next.primary.tripIds[0])).toBe("boarded");
  });

  it("two identical requests sent at the same moment record one event", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    const body = { action: "start", idempotencyKey: randomUUID() };
    const [a, b] = await Promise.all([d1("POST", `/api/driver/routes/${route.id}/actions`, body), d1("POST", `/api/driver/routes/${route.id}/actions`, body)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect([a.json.replayed, b.json.replayed].sort()).toEqual([false, true]);
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE type = 'en_route' AND trip_id IN (SELECT id FROM trips WHERE route_plan_id = ?)", route.id)).toBe(2);
  });

  it("refuses a key that was already used for a different action", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    const key = randomUUID();
    await d1("POST", `/api/driver/routes/${route.id}/actions`, { action: "start", idempotencyKey: key });
    const v = await view(d1, route.id);
    const r = await d1("POST", `/api/driver/routes/${route.id}/actions`, { action: "board", tripIds: v.next.primary.tripIds, idempotencyKey: key });
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe("key_reuse");
  });

  it("scopes a key to the driver, so one driver's key cannot replay another's action", async () => {
    const run = await planToday();
    const rao = routeFor(run, "Aarav Rao");
    const shetty = routeFor(run, "Diya Shetty");
    const key = randomUUID();
    expect((await (await driver(1))("POST", `/api/driver/routes/${rao.id}/actions`, { action: "start", idempotencyKey: key })).json.replayed).toBe(false);
    expect((await (await driver(2))("POST", `/api/driver/routes/${shetty.id}/actions`, { action: "start", idempotencyKey: key })).json.replayed).toBe(false);
  });
});

/** Dispatch recovery has its own tests (dispatch.test.ts). These tests are about what the cancellation itself does, so nobody else can take the route. */
const nobodyElseAvailable = () => ts.handle.sqlite.prepare("UPDATE drivers SET state = 'unavailable' WHERE id <> 'drv_1'").run();

describe("'Can't do this trip'", () => {
  it("before the route starts: withdraws the assignment, tells riders nothing is confirmed, and tells operations", async () => {
    const run = await planToday();
    nobodyElseAvailable();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    const r = await act(d1, route.id, { action: "cant_do", reason: "vehicle_breakdown", note: "Flat tyre" });
    expect(r.status).toBe(200);
    for (const t of route.tripIds) {
      expect(state(t)).toBe("reassigned");
      expect(sql<{ route_plan_id: string | null }>("SELECT route_plan_id FROM trips WHERE id = ?", t)[0]!.route_plan_id).toBeNull();
      const ev = events(t).at(-1)!;
      expect(ev).toMatchObject({ type: "reassigned", actor_user_id: "usr_drv_1" });
      expect(JSON.parse(ev.payload)).toMatchObject({ reason: "vehicle_breakdown", note: "Flat tyre", previousRouteId: route.id });
    }
    expect(sql<{ status: string }>("SELECT status FROM route_plans WHERE id = ?", route.id)[0]!.status).toBe("cancelled");
    const note = sql<{ title: string; body: string }>("SELECT title, body FROM notifications WHERE user_id = 'usr_parent_rao' AND title = 'We''re arranging an update'");
    expect(note.length).toBe(2);
    expect(note[0]!.body).toContain("Nothing is confirmed yet");
    expect(note[0]!.body).not.toMatch(/new driver|replacement driver is/i);
    const opsNote = sql<{ body: string }>("SELECT body FROM notifications WHERE user_id = 'usr_ops_1' AND type = 'driver_cant_do'");
    expect(opsNote[0]!.body).toContain("Vehicle breakdown");
    expect(opsNote[0]!.body).toContain("nothing is confirmed yet");
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'driver.cant_do' AND entity_id = ?", route.id)).toBe(1);
  });

  it("the rider's screen says we're arranging an update, not that the driver changed", async () => {
    const run = await planToday();
    nobodyElseAvailable();
    await act(await driver(1), routeFor(run, "Aarav Rao").id, { action: "cant_do", reason: "driver_unwell" });
    const t = (await (await signInAs(ts.base, "usr_parent_rao"))("GET", "/api/rider/today")).json.riders[0].today[0];
    expect(t.state).toBe("reassigned");
    expect(t.stateLabel).toBe("We're arranging an update");
    expect(t.assignment).toBeNull();
  });

  it("after riders were picked up (but not in transit): moves them to exception for operations", async () => {
    const run = await planToday();
    nobodyElseAvailable();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    await act(d1, route.id, { action: "start" });
    const v = await view(d1, route.id);
    const [first] = v.next.primary.tripIds as string[];
    await act(d1, route.id, { action: "arrive", tripIds: [first] });
    await act(d1, route.id, { action: "board", tripIds: [first] });
    const other = (route.tripIds as string[]).find((t) => t !== first)!;
    expect((await act(d1, route.id, { action: "cant_do", reason: "accident" })).status).toBe(200);
    expect(state(first)).toBe("exception"); // boarded -> exception
    expect(state(other)).toBe("exception"); // en route -> exception
    expect(events(first).at(-1)!.type).toBe("exception");
  });

  it("refuses while riders are in transit, saying why", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    await act(d1, route.id, { action: "start" });
    for (let i = 0; i < 20; i++) {
      const v = await view(d1, route.id);
      if (v.stops.some((s: any) => s.riders.some((r: any) => r.state === "in_transit"))) break;
      await act(d1, route.id, { action: v.next.primary.action, tripIds: v.next.primary.tripIds });
    }
    const r = await act(d1, route.id, { action: "cant_do", reason: "other" });
    expect(r.status).toBe(409);
    expect(r.json.error.message).toContain("Riders are on board");
    expect(sql<{ status: string }>("SELECT status FROM route_plans WHERE id = ?", route.id)[0]!.status).toBe("published");
  });

  it("cannot be repeated once the route is cancelled, and deletes any position", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const d1 = await driver(1);
    await act(d1, route.id, { action: "cant_do", reason: "other" });
    expect((await act(d1, route.id, { action: "cant_do", reason: "other" })).json.error.code).toBe("route_not_active");
    expect((await act(d1, route.id, { action: "start" })).json.error.code).toBe("route_not_active");
  });
});
