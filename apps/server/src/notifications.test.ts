/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from "node:crypto";
import { haversineKm } from "@rasta/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { describeTripEvent } from "./modules/notifications/pipeline.js";
import { connectSocket, makeClient, signInAs, startTestServer, type Api, type TestServer, type TestSocket } from "./test-utils.js";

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

async function planToday() {
  const r = await ops("POST", "/api/ops/planner/run?date=2026-11-30");
  expect(r.status).toBe(200);
  return r.json;
}
const routeFor = (run: any, rider: string) => run.routes.find((r: any) => r.direction === "outbound" && r.stops.some((s: any) => s.riderName === rider));
const tripOf = (route: any, rider: string) => route.stops.find((s: any) => s.riderName === rider).tripId as string;
const act = (api: Api, routeId: string, body: Record<string, unknown>) => api("POST", `/api/driver/routes/${routeId}/actions`, { idempotencyKey: randomUUID(), ...body });
const view = async (api: Api, routeId: string) => (await api("GET", "/api/driver/routes")).json.routes.find((r: any) => r.id === routeId);
async function socketFor(userId: string) {
  const s = await connectSocket(ts.base, (await signInAs(ts.base, userId)).cookie());
  open.push(s);
  return s;
}

/** Follows the big button until the route is finished, as a driver would. */
async function driveToEnd(api: Api, routeId: string) {
  for (let i = 0; i < 40; i++) {
    const v = await view(api, routeId);
    if (v.completed || !v.next?.primary) return v;
    const p = v.next.primary;
    const stop = v.stops[v.next.stopSeq];
    const r = await act(api, routeId, { action: p.action, ...(p.tripIds.length ? { tripIds: p.tripIds } : {}), location: { lat: stop.lat, lng: stop.lng } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
  }
  throw new Error("route did not finish");
}

describe("notification wording", () => {
  const who = { firstName: "Aarav", direction: "outbound" as const, destination: "Greenwood Public School" };
  it("says what happened in plain language, in India time", () => {
    // 02:12 UTC is 7:42 am in India.
    const boarded = describeTripEvent("boarded", who, "2026-11-30T02:12:00.000Z")!;
    expect(boarded.title).toBe("Aarav has boarded");
    expect(boarded.body).toMatch(/^Aarav boarded at 7:42 am\.$/i);
    expect(describeTripEvent("arrived_destination", who, "2026-11-30T02:40:00.000Z")!.body).toBe("Aarav arrived at Greenwood Public School at 8:10 am.");
    expect(describeTripEvent("arrived_destination", { ...who, direction: "return" }, "2026-11-30T10:00:00.000Z")!.body).toContain("arrived home");
  });
  it("makes no notice for the generator's scheduled events, and flags SOS and route changes as high priority", () => {
    expect(describeTripEvent("scheduled", who, "2026-11-30T02:12:00.000Z")).toBeNull();
    expect(describeTripEvent("sos", who, "2026-11-30T02:12:00.000Z")!.priority).toBe("high");
    expect(describeTripEvent("deviation", who, "2026-11-30T02:12:00.000Z")!.priority).toBe("high");
    expect(describeTripEvent("boarded", who, "2026-11-30T02:12:00.000Z")!.priority).toBe("normal");
  });
  it("never promises a replacement driver, a hand-over check or a verification it did not do", () => {
    const text = JSON.stringify(["exception", "reassigned", "boarded", "dropped", "no_show"].map((t) => describeTripEvent(t as any, who, "2026-11-30T02:12:00.000Z")));
    expect(text).toContain("Nothing is confirmed yet");
    expect(text).not.toMatch(/handed over|verified|new driver|replacement driver is/i);
  });
});

describe("the notification pipeline", () => {
  it("notifies the rider's account and each guardian with an account, and nobody else", async () => {
    // Give the second Rao guardian an account, so a guardian can be told too.
    ts.handle.sqlite.prepare("INSERT INTO users (id, phone, name, role, organisation_id, active, created_at) VALUES ('usr_gd_rao2', '+919000019001', 'Kamala Rao', 'parent', NULL, 1, '2026-11-01T00:00:00.000Z')").run();
    expect(ts.handle.sqlite.prepare("UPDATE guardians SET user_id = 'usr_gd_rao2' WHERE child_rider_id = 'rdr_aarav' AND is_primary = 0").run().changes).toBe(1);

    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const driver = await signInAs(ts.base, "usr_drv_1");
    await driveToEnd(driver, route.id);

    const aarav = (userId: string) => sql<{ title: string; body: string }>("SELECT title, body FROM notifications WHERE user_id = ? AND trip_id = ? AND type LIKE 'trip_%' ORDER BY rowid", userId, tripOf(route, "Aarav Rao"));
    const parent = aarav("usr_parent_rao");
    const guardian = aarav("usr_gd_rao2");
    expect(parent.map((n) => n.title)).toEqual(expect.arrayContaining(["Driver is on the way", "Driver has arrived", "Aarav has boarded", "Trip completed"]));
    expect(parent.find((n) => n.title === "Aarav has boarded")!.body).toMatch(/^Aarav boarded at \d{1,2}:\d{2} (am|pm)\.$/i);
    expect(guardian.map((n) => n.title)).toEqual(parent.map((n) => n.title));
    // A different family is told nothing about this ride.
    expect(count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_parent_iyer' AND trip_id = ?", tripOf(route, "Aarav Rao"))).toBe(0);
    expect(count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_ops_1' AND trip_id = ?", tripOf(route, "Aarav Rao"))).toBe(0);
  }, 30_000);

  it("creates each notification once, however many times an action is retried", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const driver = await signInAs(ts.base, "usr_drv_1");
    const key = randomUUID();
    const first = await act(driver, route.id, { action: "start", idempotencyKey: key });
    const before = count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_parent_rao' AND type = 'trip_en_route'");
    expect(before).toBeGreaterThan(0);
    const again = await act(driver, route.id, { action: "start", idempotencyKey: key });
    expect([first.status, again.status]).toEqual([200, 200]);
    expect(again.json.replayed).toBe(true);
    expect(count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_parent_rao' AND type = 'trip_en_route'")).toBe(before);
  });

  it("pushes each new notification live to its owner's room only", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const rao = await socketFor("usr_parent_rao");
    const iyer = await socketFor("usr_parent_iyer");
    const opsSocket = await socketFor("usr_ops_1");
    const driver = await signInAs(ts.base, "usr_drv_1");
    await act(driver, route.id, { action: "start" });
    await rao.settle(300);

    const pushed = rao.events("notification:new");
    expect(pushed.length).toBeGreaterThan(0);
    expect(pushed[0]).toMatchObject({ type: "trip_en_route", title: "Driver is on the way", priority: "normal", readAt: null });
    expect(pushed[0].userId).toBeUndefined(); // the payload does not leak the recipient list
    expect(iyer.events("notification:new").every((n) => !n.tripId || n.tripId !== tripOf(route, "Aarav Rao"))).toBe(true);
    expect(opsSocket.events("notification:new")).toEqual([]);
  });

  it("does not push a notification whose request failed and rolled back", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const rao = await socketFor("usr_parent_rao");
    const driver = await signInAs(ts.base, "usr_drv_1");
    const bad = await act(driver, route.id, { action: "board", tripIds: [tripOf(route, "Aarav Rao")] }); // not started: refused
    expect(bad.status).toBe(409);
    await rao.settle(250);
    expect(rao.events("notification:new").filter((n) => n.type === "trip_boarded")).toEqual([]);
  });
});

describe("the in-app feed", () => {
  it("lists a user's own notifications, newest first, with an unread count, and lets them mark them read", async () => {
    await planToday();
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const feed = (await rao("GET", "/api/notifications")).json;
    expect(feed.notifications.length).toBeGreaterThan(0);
    expect(feed.unread).toBeGreaterThan(0);
    const stamps = feed.notifications.map((n: any) => n.createdAt);
    expect([...stamps].sort().reverse()).toEqual(stamps);

    const one = feed.notifications[0].id;
    expect((await rao("POST", "/api/notifications/read", { ids: [one] })).json).toEqual({ updated: 1 });
    expect((await rao("GET", "/api/notifications")).json.unread).toBe(feed.unread - 1);
    expect((await rao("POST", "/api/notifications/read", {})).status).toBe(200);
    expect((await rao("GET", "/api/notifications")).json.unread).toBe(0);
  });

  it("never shows or changes another user's notifications", async () => {
    await planToday();
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const iyer = await signInAs(ts.base, "usr_parent_iyer");
    const raoIds: string[] = (await rao("GET", "/api/notifications")).json.notifications.map((n: any) => n.id);
    const iyerIds: string[] = (await iyer("GET", "/api/notifications")).json.notifications.map((n: any) => n.id);
    expect(raoIds.some((id) => iyerIds.includes(id))).toBe(false);
    // Naming someone else's notification marks nothing.
    expect((await iyer("POST", "/api/notifications/read", { ids: raoIds })).json).toEqual({ updated: iyerIds.length > 0 ? 0 : 0 });
    expect((await rao("GET", "/api/notifications")).json.unread).toBeGreaterThan(0);
  });

  it("filters to high-priority alerts, rejects bad input and needs a sign-in", async () => {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const driver = await signInAs(ts.base, "usr_drv_1");
    await act(driver, route.id, { action: "start" });
    const rao = await signInAs(ts.base, "usr_parent_rao");
    expect((await rao("POST", `/api/rider/trips/${tripOf(route, "Aarav Rao")}/sos`, { idempotencyKey: randomUUID() })).status).toBe(200);
    const high = (await rao("GET", "/api/notifications?priority=high")).json;
    expect(high.notifications.length).toBe(1);
    expect(high.notifications.every((n: any) => n.priority === "high")).toBe(true);
    expect((await rao("GET", "/api/notifications?limit=1")).json.notifications).toHaveLength(1);
    expect((await rao("GET", "/api/notifications?limit=0")).status).toBe(400);
    expect((await rao("GET", "/api/notifications?priority=urgent")).status).toBe(400);
    expect((await makeClient(ts.base)("GET", "/api/notifications")).status).toBe(401);
    expect((await makeClient(ts.base)("POST", "/api/notifications/read", {})).status).toBe(401);
  });
});

describe("SOS", () => {
  async function started() {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const driver = await signInAs(ts.base, "usr_drv_1");
    return { route, driver, tripId: tripOf(route, "Aarav Rao") };
  }
  const sos = (api: Api, tripId: string, body: Record<string, unknown> = {}) => api("POST", `/api/rider/trips/${tripId}/sos`, { idempotencyKey: randomUUID(), ...body });

  it("is refused until the ride is under way", async () => {
    const { tripId } = await started();
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const r = await sos(rao, tripId);
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe("sos_not_active");
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE type = 'sos'")).toBe(0);
  });

  it("saves an event, a high-priority alert for every ops admin, a confirmation for the family and an audit entry", async () => {
    const { route, driver, tripId } = await started();
    await act(driver, route.id, { action: "start" });
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const opsSocket = await socketFor("usr_ops_1");
    const raoSocket = await socketFor("usr_parent_rao");

    const r = await sos(rao, tripId, { location: { lat: 12.93, lng: 77.6 } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ alreadyRaised: false });

    const ev = sql<any>("SELECT * FROM trip_events WHERE type = 'sos'");
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ trip_id: tripId, actor_user_id: "usr_parent_rao", lat: 12.93, lng: 77.6 });
    expect(sql<any>("SELECT state FROM trips WHERE id = ?", tripId)[0].state).toBe("en_route"); // SOS is not a state change
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'trip.sos' AND entity_id = ?", tripId)).toBe(1);

    const alert = sql<any>("SELECT * FROM notifications WHERE user_id = 'usr_ops_1' AND type = 'trip_sos_ops'");
    expect(alert).toHaveLength(1);
    expect(alert[0]).toMatchObject({ priority: "high", trip_id: tripId });
    expect(alert[0].body).toMatch(/Demo/);
    const confirmation = sql<any>("SELECT * FROM notifications WHERE user_id = 'usr_parent_rao' AND type = 'trip_sos'");
    expect(confirmation).toHaveLength(1);
    expect(confirmation[0].priority).toBe("high");
    expect(confirmation[0].body).toContain("no emergency service is contacted");

    await opsSocket.settle(300);
    expect(opsSocket.events("ops:sos")).toHaveLength(1);
    expect(opsSocket.events("ops:sos")[0]).toMatchObject({ tripId, riderName: "Aarav Rao", raisedBy: "Sunita Rao" });
    expect(opsSocket.events("notification:new").some((n) => n.type === "trip_sos_ops" && n.priority === "high")).toBe(true);
    expect(raoSocket.events("ops:sos")).toEqual([]); // families are never sent the ops channel
  });

  it("treats a retry or a nervous double press as the same alert", async () => {
    const { route, driver, tripId } = await started();
    await act(driver, route.id, { action: "start" });
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const key = randomUUID();
    const a = await sos(rao, tripId, { idempotencyKey: key });
    const b = await sos(rao, tripId, { idempotencyKey: key });
    const c = await sos(rao, tripId); // a new key, but moments later
    expect(a.json.alreadyRaised).toBe(false);
    expect(b.json).toMatchObject({ alreadyRaised: true, eventId: a.json.eventId });
    expect(c.json).toMatchObject({ alreadyRaised: true, eventId: a.json.eventId });
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE type = 'sos'")).toBe(1);
    expect(count("SELECT COUNT(*) c FROM notifications WHERE type = 'trip_sos_ops'")).toBe(1);
  });

  it("is available to the family only: another family sees a 404, drivers and ops a 403, signed-out users a 401", async () => {
    const { route, driver, tripId } = await started();
    await act(driver, route.id, { action: "start" });
    const iyer = await signInAs(ts.base, "usr_parent_iyer");
    expect((await sos(iyer, tripId)).status).toBe(404);
    expect((await sos(driver, tripId)).status).toBe(403);
    expect((await sos(ops, tripId)).status).toBe(403);
    expect((await sos(makeClient(ts.base), tripId)).status).toBe(401);
    expect((await sos(await signInAs(ts.base, "usr_parent_rao"), "trip_missing")).status).toBe(404);
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE type = 'sos'")).toBe(0);
  });

  it("validates its input", async () => {
    const { route, driver, tripId } = await started();
    await act(driver, route.id, { action: "start" });
    const rao = await signInAs(ts.base, "usr_parent_rao");
    expect((await rao("POST", `/api/rider/trips/${tripId}/sos`, {})).status).toBe(400);
    expect((await sos(rao, tripId, { location: { lat: 400, lng: 0 } })).status).toBe(400);
  });
});

describe("the rider's live trip view", () => {
  async function started() {
    const run = await planToday();
    const route = routeFor(run, "Aarav Rao");
    const driver = await signInAs(ts.base, "usr_drv_1");
    return { run, route, driver, tripId: tripOf(route, "Aarav Rao") };
  }

  it("lets a parent open only their own child's trip", async () => {
    const { tripId } = await started();
    expect((await (await signInAs(ts.base, "usr_parent_rao"))("GET", `/api/rider/trips/${tripId}/live`)).status).toBe(200);
    for (const other of ["usr_parent_iyer", "usr_parent_menon", "usr_emp_1"]) {
      const r = await (await signInAs(ts.base, other))("GET", `/api/rider/trips/${tripId}/live`);
      expect(r.status, other).toBe(404);
      expect(JSON.stringify(r.json)).not.toMatch(/Aarav|Rao|drv_/);
    }
    expect((await makeClient(ts.base)("GET", `/api/rider/trips/${tripId}/live`)).status).toBe(401);
    expect((await (await signInAs(ts.base, "usr_drv_1"))("GET", `/api/rider/trips/${tripId}/live`)).status).toBe(403);
  });

  it("shows the driver card with a documents badge, the vehicle number and the call number only while the ride is confirmed or under way", async () => {
    const { route, driver, tripId } = await started();
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const before = (await rao("GET", `/api/rider/trips/${tripId}/live`)).json;
    expect(before.driver).toMatchObject({ initials: expect.stringMatching(/^[A-Z]{1,2}$/), verification: { approved: true, label: "Documents approved" } });
    expect(before.driver.registration).toMatch(/\S/);
    expect(before.driver.verification.detail).toContain("Demo");
    expect(before.driver.phone).toMatch(/^\+?\d{10,}/); // confirmed: callable
    expect(before.canSos).toBe(false);

    await driveToEnd(driver, route.id);
    const after = (await rao("GET", `/api/rider/trips/${tripId}/live`)).json;
    expect(after.state).toBe("completed");
    expect(after.driver.phone).toBeNull(); // not shared once the ride is over
    expect(after.timeline.every((s: any) => s.done)).toBe(true);
    expect(after.canSos).toBe(false);
  }, 30_000);

  it("does not show an approved badge when the driver's documents are not in date", async () => {
    const { tripId } = await started();
    ts.handle.sqlite.prepare("UPDATE documents SET status = 'expired', valid_until = '2020-01-01' WHERE owner_type = 'driver' AND owner_id = 'drv_1' AND doc_type = 'licence'").run();
    const v = (await (await signInAs(ts.base, "usr_parent_rao"))("GET", `/api/rider/trips/${tripId}/live`)).json;
    expect(v.driver.verification.approved).toBe(false);
    expect(v.driver.verification.label).toBe("Documents need attention");
  });

  it("builds the timeline from saved events and shows only the rider's own pickup and destination", async () => {
    const { route, driver, tripId } = await started();
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const steps = async () => (await rao("GET", `/api/rider/trips/${tripId}/live`)).json.timeline.map((s: any) => `${s.key}:${s.done ? "done" : s.current ? "now" : "next"}`);
    expect(await steps()).toEqual(["left_home:next", "boarded:next", "on_the_way:next", "arrived:next"]); // assigned: nothing under way yet
    await act(driver, route.id, { action: "start" });
    expect(await steps()).toEqual(["left_home:done", "boarded:now", "on_the_way:next", "arrived:next"]);

    const live = (await rao("GET", `/api/rider/trips/${tripId}/live`)).json;
    expect(live.timeline[0].at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(live.pickup).toMatchObject({ label: expect.any(String) });
    expect(live.destination).toMatchObject({ label: expect.any(String) });
    // Nobody else's home coordinates appear in what this family receives.
    const dv = await view(driver, route.id);
    const others = dv.stops.filter((s: any) => s.kind === "home" && s.lat !== live.pickup.lat);
    for (const o of others) {
      expect(JSON.stringify(live)).not.toContain(String(o.lat));
      expect(JSON.stringify(live)).not.toContain(o.address);
    }
  });

  it("estimates the ETA along the rest of the route, so a later pickup takes longer than a straight line", async () => {
    const run = await planToday();
    const route = run.routes.find((r: any) => r.direction === "outbound" && r.stops.filter((s: any) => s.tripId).length >= 2);
    expect(route, "needs a shared route").toBeTruthy();
    const homes = route.stops.filter((s: any) => s.tripId);
    const second = homes[1];
    const secondFamily = sql<any>("SELECT s.owner_user_id u FROM trips t JOIN subscriptions s ON s.id = t.subscription_id WHERE t.id = ?", second.tripId)[0].u as string;
    const driverUser = sql<any>("SELECT u.id FROM route_plans rp JOIN drivers d ON d.id = rp.driver_id JOIN users u ON u.id = d.user_id WHERE rp.id = ?", route.id)[0].id;
    const driver = await signInAs(ts.base, driverUser);
    await act(driver, route.id, { action: "start" });
    const dv = await view(driver, route.id);
    const first = dv.stops[0];
    const dsock = await connectSocket(ts.base, driver.cookie());
    open.push(dsock);
    expect((await dsock.sendLocation({ lat: first.lat, lng: first.lng, source: "simulator" })).ok).toBe(true);

    const live = (await (await signInAs(ts.base, secondFamily))("GET", `/api/rider/trips/${second.tripId}/live`)).json;
    expect(live.position).not.toBeNull();
    const direct = haversineKm({ lat: first.lat, lng: first.lng }, { lat: dv.stops[1].lat, lng: dv.stops[1].lng }) * 1000;
    // The first child still has to be picked up and boarded before the vehicle gets here.
    expect(live.distanceMeters).toBeGreaterThanOrEqual(Math.round(direct));
    expect(live.etaMinutes).toBeGreaterThanOrEqual(1 + 2);
  }, 30_000);

  it("says a position is stale once nothing has been heard for 20 seconds", async () => {
    const { route, driver, tripId } = await started();
    await act(driver, route.id, { action: "start" });
    const dv = await view(driver, route.id);
    const dsock = await connectSocket(ts.base, driver.cookie());
    open.push(dsock);
    await dsock.sendLocation({ lat: dv.stops[0].lat, lng: dv.stops[0].lng, source: "simulator" });
    const rao = await signInAs(ts.base, "usr_parent_rao");
    expect((await rao("GET", `/api/rider/trips/${tripId}/live`)).json.position).toMatchObject({ stale: false });
    ts.handle.sqlite.prepare("UPDATE driver_positions SET received_at = ?").run(new Date(Date.now() - 25_000).toISOString());
    const stale = (await rao("GET", `/api/rider/trips/${tripId}/live`)).json.position;
    expect(stale).toMatchObject({ stale: true });
    expect(stale.secondsAgo).toBeGreaterThanOrEqual(24);
  });
});
