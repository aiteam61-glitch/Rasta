/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
const metres = (lat: number, m: number) => lat + m / 111_195;

async function connectAs(userId: string): Promise<{ api: Api; sock: TestSocket }> {
  const api = await signInAs(ts.base, userId);
  const sock = await connectSocket(ts.base, api.cookie());
  open.push(sock);
  return { api, sock };
}

/** Plans today, and optionally starts, the named rider's outbound route. */
async function setup(rider: string, driverNo: number, started = true) {
  const run = (await ops("POST", "/api/ops/planner/run?date=2026-11-30")).json;
  const route = run.routes.find((r: any) => r.direction === "outbound" && r.driverId === `drv_${driverNo}` && r.stops.some((s: any) => s.riderName === rider));
  const driver = await connectAs(`usr_drv_${driverNo}`);
  if (started) {
    const r = await driver.api("POST", `/api/driver/routes/${route.id}/actions`, { action: "start", idempotencyKey: randomUUID() });
    expect(r.status).toBe(200);
  }
  const view = async () => (await driver.api("GET", "/api/driver/routes")).json.routes.find((x: any) => x.id === route.id);
  return { run, route, driver, view };
}
const firstStop = async (view: () => Promise<any>) => {
  const v = await view();
  return v.stops[v.next.stopSeq] as { lat: number; lng: number; label: string };
};

describe("sockets need a signed-in user", () => {
  it("rejects a connection with no session or a made-up one", async () => {
    await expect(connectSocket(ts.base, "")).rejects.toThrow("unauthenticated");
    await expect(connectSocket(ts.base, "rasta_session=not-a-real-token")).rejects.toThrow("unauthenticated");
  });
  it("accepts a signed-in user", async () => {
    const { sock } = await connectAs("usr_parent_rao");
    expect(sock.socket.connected).toBe(true);
  });
});

describe("validating location messages", () => {
  it("accepts a driver's position only while a route is under way (location is only collected during active trips)", async () => {
    const { route, driver } = await setup("Aarav Rao", 1, false);
    const early = await driver.sock.sendLocation({ lat: 12.94, lng: 77.61 });
    expect(early).toMatchObject({ ok: false, code: "no_active_route" });
    expect(count("SELECT COUNT(*) c FROM driver_positions")).toBe(0);
    expect(count("SELECT COUNT(*) c FROM location_pings WHERE id LIKE 'lp_%'")).toBe(0);
    await driver.api("POST", `/api/driver/routes/${route.id}/actions`, { action: "start", idempotencyKey: randomUUID() });
    expect((await driver.sock.sendLocation({ lat: 12.94, lng: 77.61 })).ok).toBe(true);
  });

  it("stores the latest position and a ping, and labels simulated positions", async () => {
    const { route, driver } = await setup("Aarav Rao", 1);
    const ack = await driver.sock.sendLocation({ lat: 12.94, lng: 77.61, accuracy: 8, speedKmph: 31, heading: 90, source: "simulator" });
    expect(ack.ok).toBe(true);
    expect(sql("SELECT driver_id, route_plan_id, lat, lng, accuracy, speed_kmph, heading, source, stale_notified FROM driver_positions")).toEqual([
      { driver_id: "drv_1", route_plan_id: route.id, lat: 12.94, lng: 77.61, accuracy: 8, speed_kmph: 31, heading: 90, source: "simulator", stale_notified: 0 },
    ]);
    expect(sql("SELECT simulated FROM location_pings WHERE id LIKE 'lp_%'")).toEqual([{ simulated: 1 }]);
    expect(Date.parse(sql<{ received_at: string }>("SELECT received_at FROM driver_positions")[0]!.received_at)).toBeGreaterThan(Date.now() - 5000);
  });

  it("keeps only the latest position but all pings", async () => {
    const { driver } = await setup("Aarav Rao", 1);
    await driver.sock.sendLocation({ lat: 12.94, lng: 77.61, source: "device" });
    await new Promise((r) => setTimeout(r, 600));
    await driver.sock.sendLocation({ lat: metres(12.94, 5), lng: 77.61, source: "device" });
    expect(count("SELECT COUNT(*) c FROM driver_positions")).toBe(1);
    expect(count("SELECT COUNT(*) c FROM location_pings WHERE id LIKE 'lp_%'")).toBe(2);
    expect(sql("SELECT simulated FROM location_pings WHERE id LIKE 'lp_%'")).toEqual([{ simulated: 0 }, { simulated: 0 }]);
  });

  it("rejects malformed messages with a reason", async () => {
    const { driver } = await setup("Aarav Rao", 1);
    for (const bad of [{ lat: 91, lng: 77 }, { lat: 12, lng: 181 }, { lat: "north", lng: 77 }, { lat: 12 }, { lat: 12, lng: 77, speedKmph: -5 }, { lat: 12, lng: 77, accuracy: 99999 }, { lat: 12, lng: 77, source: "teleporter" }, null, "hello"]) {
      const ack = await new Promise<any>((res) => driver.sock.socket.timeout(3000).emit("driver:location", bad, (e: Error | null, a: unknown) => res(e ? { code: "timeout" } : a)));
      expect(ack, JSON.stringify(bad)).toMatchObject({ ok: false, code: "invalid_message" });
    }
    expect(count("SELECT COUNT(*) c FROM driver_positions")).toBe(0);
  });

  it("rejects an impossible jump from the last position", async () => {
    const { driver } = await setup("Aarav Rao", 1);
    expect((await driver.sock.sendLocation({ lat: 12.94, lng: 77.61 })).ok).toBe(true);
    const jump = await driver.sock.sendLocation({ lat: 13.2, lng: 77.9 }); // dozens of km in an instant
    expect(jump).toMatchObject({ ok: false, code: "impossible_jump" });
    const p = sql<{ lat: number }>("SELECT lat FROM driver_positions")[0]!;
    expect(p.lat).toBe(12.94); // the stored position did not move
    expect(count("SELECT COUNT(*) c FROM location_pings WHERE id LIKE 'lp_%'")).toBe(1);
  });

  it("rejects readings that are far too old or from the future", async () => {
    const { driver } = await setup("Aarav Rao", 1);
    expect(await driver.sock.sendLocation({ lat: 12.94, lng: 77.61, recordedAt: new Date(Date.now() - 600_000).toISOString() })).toMatchObject({ code: "old_reading" });
    expect(await driver.sock.sendLocation({ lat: 12.94, lng: 77.61, recordedAt: new Date(Date.now() + 600_000).toISOString() })).toMatchObject({ code: "future_reading" });
  });

  it("rejects a location from anyone who is not a driver, or a driver with no route", async () => {
    await setup("Aarav Rao", 1);
    const parent = await connectAs("usr_parent_rao");
    expect(await parent.sock.sendLocation({ lat: 12.94, lng: 77.61 })).toMatchObject({ ok: false, code: "forbidden" });
    const ops2 = await connectAs("usr_ops_1");
    expect(await ops2.sock.sendLocation({ lat: 12.94, lng: 77.61 })).toMatchObject({ ok: false, code: "forbidden" });
    // Driver 2 has not started anything, so they cannot post a position onto driver 1's route.
    const other = await connectAs("usr_drv_2");
    expect(await other.sock.sendLocation({ lat: 12.94, lng: 77.61 })).toMatchObject({ ok: false, code: "no_active_route" });
    expect(count("SELECT COUNT(*) c FROM driver_positions")).toBe(0);
  });
});

describe("arrival geofence (100 m): it asks, the driver confirms", () => {
  it("prompts the driver 60 m from the next stop, without changing any trip", async () => {
    const { route, driver, view } = await setup("Aarav Rao", 1);
    const stop = await firstStop(view);
    const ack = await driver.sock.sendLocation({ lat: metres(stop.lat, 60), lng: stop.lng });
    expect(ack.ok).toBe(true);
    expect(ack.geofence).toMatchObject({ stopSeq: 0 });
    expect(ack.geofence.distanceMeters).toBeGreaterThan(50);
    expect(ack.geofence.distanceMeters).toBeLessThanOrEqual(100);
    expect(ack.geofence.message).toContain("Confirm arrival");
    await driver.sock.settle();
    const prompts = driver.sock.events("driver:arrival_prompt");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ routePlanId: route.id, stopSeq: 0 });
    // GPS alone changes nothing: the trip is still en route until the driver confirms.
    expect(sql("SELECT state FROM trips WHERE route_plan_id = ?", route.id).every((t: any) => t.state === "en_route")).toBe(true);
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE type = 'arrived_pickup' AND idempotency_key LIKE 'act:%'")).toBe(0);
    // The driver app sees the same prompt when it reads the route.
    expect((await view()).next.arrivalPrompt).toMatchObject({ distanceMeters: ack.geofence.distanceMeters });
  });

  it("does not prompt 300 m away", async () => {
    const { driver, view } = await setup("Aarav Rao", 1);
    const stop = await firstStop(view);
    const ack = await driver.sock.sendLocation({ lat: metres(stop.lat, 300), lng: stop.lng });
    expect(ack.ok).toBe(true);
    expect(ack.geofence).toBeNull();
    await driver.sock.settle();
    expect(driver.sock.events("driver:arrival_prompt")).toHaveLength(0);
    expect((await view()).next.arrivalPrompt).toBeNull();
    expect((await view()).next.distanceMeters).toBeGreaterThan(250);
  });

  it("stops prompting for a stop once the driver has confirmed arrival there", async () => {
    const { route, driver, view } = await setup("Aarav Rao", 1);
    const stop = await firstStop(view);
    await driver.sock.sendLocation({ lat: stop.lat, lng: stop.lng });
    const v = await view();
    expect(v.next.arrivalPrompt).not.toBeNull();
    await driver.api("POST", `/api/driver/routes/${route.id}/actions`, { action: "arrive", tripIds: v.next.primary.tripIds, idempotencyKey: randomUUID() });
    const after = await view();
    expect(after.next.primary.action).toBe("board");
    expect(after.next.arrivalPrompt).toBeNull();
  });
});

describe("who receives what", () => {
  it("sends a position to the rider and to operations, and to nobody else", async () => {
    const { driver } = await setup("Aarav Rao", 1);
    const rao = await connectAs("usr_parent_rao");
    const iyer = await connectAs("usr_parent_iyer");
    const adult = await connectAs("usr_emp_1");
    const opsSock = await connectAs("usr_ops_1");
    const otherDriver = await connectAs("usr_drv_2");
    await driver.sock.sendLocation({ lat: 12.941, lng: 77.612, source: "simulator" });
    await rao.sock.settle(400);

    const mine = rao.sock.events("trip:location");
    expect(mine).toHaveLength(2); // Aarav's trip and Anika's trip: both children are Rao's
    expect(mine.map((m) => m.tripId).sort()).toEqual(["trip_sub_aarav_2026-11-30_o", "trip_sub_anika_2026-11-30_o"]);
    expect(mine[0]).toMatchObject({ lat: 12.941, lng: 77.612, source: "simulator" });
    expect(typeof mine[0].etaMinutes).toBe("number");
    expect(opsSock.sock.events("ops:location")).toHaveLength(1);
    expect(opsSock.sock.events("ops:location")[0]).toMatchObject({ driverId: "drv_1", lat: 12.941 });
    for (const stranger of [iyer, adult, otherDriver]) expect(stranger.sock.log.filter((l) => l.event.startsWith("trip:") || l.event.startsWith("ops:") || l.event.startsWith("driver:")), "a stranger received a live event").toEqual([]);
  });

  it("on a shared vehicle each family sees only its own trip, never another rider's", async () => {
    const { driver } = await setup("Kabir Menon", 3);
    const menon = await connectAs("usr_parent_menon");
    const iyer = await connectAs("usr_parent_iyer");
    const pillai = await connectAs("usr_parent_pillai");
    await driver.sock.sendLocation({ lat: 12.9425, lng: 77.6175 });
    await menon.sock.settle(400);
    const ids = (s: { sock: TestSocket }) => s.sock.events("trip:location").map((e) => e.tripId);
    expect(ids(menon)).toEqual(["trip_sub_kabir_2026-11-30_o"]);
    expect(ids(iyer)).toEqual(["trip_sub_myra_2026-11-30_o"]);
    expect(ids(pillai)).toEqual(["trip_sub_reyansh_2026-11-30_o"]);
    // Nothing in what the Menons received names another child, family or trip.
    const received = JSON.stringify(menon.sock.log);
    for (const other of ["myra", "reyansh", "Iyer", "Pillai", "Myra", "Reyansh"]) expect(received).not.toContain(other);
  });

  it("also reaches a guardian with an account, and nobody who is not linked to the child", async () => {
    const { driver } = await setup("Aarav Rao", 1);
    ts.handle.sqlite.prepare("INSERT INTO users (id, phone, name, role, active, created_at) VALUES ('usr_granny', '+919000077777', 'Kamala Test', 'parent', 1, '2026-11-01T00:00:00.000Z')").run();
    ts.handle.sqlite.prepare("INSERT INTO guardians (id, child_rider_id, user_id, name, phone, relation, is_primary, priority, authorised_handover) VALUES ('gd_test', 'rdr_aarav', 'usr_granny', 'Kamala Test', '+919000077777', 'Grandmother', 0, 2, 1)").run();
    const granny = await connectAs("usr_granny");
    const stranger = await connectAs("usr_parent_shetty");
    await driver.sock.sendLocation({ lat: 12.941, lng: 77.612 });
    await granny.sock.settle(400);
    expect(granny.sock.events("trip:location").map((e) => e.tripId)).toEqual(["trip_sub_aarav_2026-11-30_o"]); // only Aarav: she is not Anika's guardian
    expect(stranger.sock.events("trip:location")).toHaveLength(0);
  });

  it("broadcasts a state change to that rider's family and operations only", async () => {
    const { route, driver, view } = await setup("Aarav Rao", 1);
    const rao = await connectAs("usr_parent_rao");
    const iyer = await connectAs("usr_parent_iyer");
    const opsSock = await connectAs("usr_ops_1");
    const v = await view();
    await driver.api("POST", `/api/driver/routes/${route.id}/actions`, { action: "arrive", tripIds: v.next.primary.tripIds, idempotencyKey: randomUUID() });
    await rao.sock.settle(400);
    expect(rao.sock.events("trip:state")).toEqual([expect.objectContaining({ tripId: v.next.primary.tripIds[0], state: "at_pickup", stateLabel: "Driver has arrived", eventType: "arrived_pickup" })]);
    expect(opsSock.sock.events("ops:state")).toHaveLength(1);
    expect(iyer.sock.log).toEqual([]);
  });

  it("does not broadcast a replayed action a second time", async () => {
    const { route, driver } = await setup("Aarav Rao", 1, false);
    const rao = await connectAs("usr_parent_rao");
    const body = { action: "start", idempotencyKey: randomUUID() };
    await driver.api("POST", `/api/driver/routes/${route.id}/actions`, body);
    await driver.api("POST", `/api/driver/routes/${route.id}/actions`, body);
    await rao.sock.settle(400);
    expect(rao.sock.events("trip:state")).toHaveLength(2); // one per child, once
  });
});

describe("stale locations (20 seconds)", () => {
  it("tells riders and operations once when the driver goes quiet, and again only after a fresh update", async () => {
    const { driver } = await setup("Aarav Rao", 1);
    const rao = await connectAs("usr_parent_rao");
    const opsSock = await connectAs("usr_ops_1");
    await driver.sock.sendLocation({ lat: 12.941, lng: 77.612 });
    expect(ts.live.sweep(Date.now() + 15_000)).toBe(0); // 15 s: still fresh
    expect(ts.live.sweep(Date.now() + 25_000)).toBe(1); // 25 s: stale
    expect(ts.live.sweep(Date.now() + 40_000)).toBe(0); // told once per outage
    await rao.sock.settle(400);
    const stale = rao.sock.events("trip:stale");
    expect(stale.map((s) => s.tripId).sort()).toEqual(["trip_sub_aarav_2026-11-30_o", "trip_sub_anika_2026-11-30_o"]);
    expect(Date.parse(stale[0].lastUpdatedAt)).toBeGreaterThan(Date.now() - 10_000);
    expect(opsSock.sock.events("trip:stale")).toHaveLength(2);

    // A fresh position ends the outage; a later silence is announced again.
    await driver.sock.settle(600);
    await driver.sock.sendLocation({ lat: metres(12.941, 8), lng: 77.612 });
    expect(sql("SELECT stale_notified FROM driver_positions")).toEqual([{ stale_notified: 0 }]);
    expect(ts.live.sweep(Date.now() + 25_000)).toBe(1);
  });

  it("does not announce staleness for a route that is no longer being tracked", async () => {
    const { route, driver } = await setup("Aarav Rao", 1);
    await driver.sock.sendLocation({ lat: 12.941, lng: 77.612 });
    await driver.api("POST", `/api/driver/routes/${route.id}/actions`, { action: "cant_do", reason: "other", idempotencyKey: randomUUID() });
    expect(count("SELECT COUNT(*) c FROM driver_positions")).toBe(0);
    expect(ts.live.sweep(Date.now() + 60_000)).toBe(0);
  });
});

describe("the rider's live read", () => {
  it("shows nothing before the trip is under way", async () => {
    await setup("Aarav Rao", 1, false);
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const live = (await rao("GET", "/api/rider/trips/trip_sub_aarav_2026-11-30_o/live")).json;
    expect(live).toMatchObject({ active: false, position: null, state: "assigned" });
    expect(live.assignment).toMatchObject({ driverName: "Ramesh Kumar" });
  });

  it("shows the position, how old it is, whether it is stale, and an ETA once under way", async () => {
    const { driver } = await setup("Aarav Rao", 1);
    await driver.sock.sendLocation({ lat: 12.94, lng: 77.61, source: "simulator" });
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const live = (await rao("GET", "/api/rider/trips/trip_sub_aarav_2026-11-30_o/live")).json;
    expect(live).toMatchObject({ active: true, state: "en_route", stateLabel: "Driver is on the way" });
    expect(live.position).toMatchObject({ lat: 12.94, lng: 77.61, stale: false, source: "simulator" });
    expect(live.position.secondsAgo).toBeLessThan(5);
    expect(typeof live.etaMinutes).toBe("number");

    // Older than 20 seconds: marked stale, not shown as live.
    ts.handle.sqlite.prepare("UPDATE driver_positions SET received_at = ?").run(new Date(Date.now() - 30_000).toISOString());
    const old = (await rao("GET", "/api/rider/trips/trip_sub_aarav_2026-11-30_o/live")).json.position;
    expect(old.stale).toBe(true);
    expect(old.secondsAgo).toBeGreaterThanOrEqual(30);
  });

  it("is not available to another family or to anyone signed out, and looks like 'not found'", async () => {
    await setup("Aarav Rao", 1);
    const iyer = await signInAs(ts.base, "usr_parent_iyer");
    expect((await iyer("GET", "/api/rider/trips/trip_sub_aarav_2026-11-30_o/live")).status).toBe(404);
    expect((await iyer("GET", "/api/rider/trips/no_such_trip/live")).status).toBe(404);
    const anon = await signInAs(ts.base, "usr_parent_rao");
    await anon("POST", "/auth/logout");
    expect((await anon("GET", "/api/rider/trips/trip_sub_aarav_2026-11-30_o/live")).status).toBe(401);
    expect((await (await signInAs(ts.base, "usr_drv_1"))("GET", "/api/rider/trips/trip_sub_aarav_2026-11-30_o/live")).status).toBe(403);
  });

  it("stops sharing a position after the route finishes, and the server then refuses further locations", async () => {
    const { route, driver, view } = await setup("Aarav Rao", 1);
    await driver.sock.sendLocation({ lat: 12.94, lng: 77.61 });
    for (let i = 0; i < 30; i++) {
      const v = await view();
      if (v.completed || !v.next?.primary) break;
      await driver.api("POST", `/api/driver/routes/${route.id}/actions`, { action: v.next.primary.action, ...(v.next.primary.tripIds.length ? { tripIds: v.next.primary.tripIds } : {}), idempotencyKey: randomUUID() });
    }
    expect(count("SELECT COUNT(*) c FROM driver_positions")).toBe(0);
    const rao = await signInAs(ts.base, "usr_parent_rao");
    expect((await rao("GET", "/api/rider/trips/trip_sub_aarav_2026-11-30_o/live")).json).toMatchObject({ active: false, position: null, state: "completed" });
    expect(await driver.sock.sendLocation({ lat: 12.94, lng: 77.61 })).toMatchObject({ ok: false, code: "no_active_route" });
  });
});
