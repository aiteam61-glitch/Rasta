/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
const state = (tripId: string) => (sql<{ state: string }>("SELECT state FROM trips WHERE id = ?", tripId)[0] as { state: string }).state;

async function planToday() {
  const r = await ops("POST", "/api/ops/planner/run?date=2026-11-30");
  expect(r.status).toBe(200);
  return r.json;
}
const aaravRoute = (run: any) => run.routes.find((r: any) => r.direction === "outbound" && r.stops.some((s: any) => s.riderName === "Aarav Rao"));
const act = (api: Api, routeId: string, body: Record<string, unknown>) => api("POST", `/api/driver/routes/${routeId}/actions`, { idempotencyKey: randomUUID(), ...body });
const view = async (api: Api, routeId: string) => (await api("GET", "/api/driver/routes")).json.routes.find((r: any) => r.id === routeId);
const unavailable = (...ids: string[]) => ts.handle.sqlite.prepare(`UPDATE drivers SET state = 'unavailable' WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids);
/** In the seeded schedule every regular driver is busy at 07:15. Move these drivers' routes to later in the morning so they are free for a replacement. */
const freeUp = (...ids: string[]) => ts.handle.sqlite.prepare(`UPDATE route_plans SET starts_at = '2026-11-30T09:00:00.000Z', ends_at = '2026-11-30T09:20:00.000Z' WHERE driver_id IN (${ids.map(() => "?").join(",")})`).run(...ids);
const socketFor = async (userId: string) => {
  const s = await connectSocket(ts.base, (await signInAs(ts.base, userId)).cookie());
  open.push(s);
  return s;
};
const live = async () => (await ops("GET", "/api/ops/live")).json;
const incidentFor = async (routeId: string) => (await live()).incidents.find((i: any) => i.routeId === routeId);

describe("driver cancels: the fallback order", () => {
  it("1. confirms the standby driver, rebuilds only the affected route, and tells the riders who their new driver is", async () => {
    const run = await planToday();
    const route = aaravRoute(run);
    const others = sql("SELECT id, driver_id, status, starts_at, waypoints FROM route_plans WHERE id <> ? ORDER BY id", route.id);
    const otherTrips = sql("SELECT id, state, route_plan_id FROM trips WHERE route_plan_id IS NOT NULL AND route_plan_id <> ? ORDER BY id", route.id);
    const rao = await socketFor("usr_parent_rao");
    const opsSocket = await socketFor("usr_ops_1");
    const iyer = await socketFor("usr_parent_iyer");

    const r = await act(await signInAs(ts.base, "usr_drv_1"), route.id, { action: "cant_do", reason: "vehicle_breakdown" });
    expect(r.status).toBe(200);

    const inc = await incidentFor(route.id);
    expect(inc).toMatchObject({ status: "recovered", kind: "driver_cancelled", source: "driver", attempts: 1 });
    expect(inc.recovery.outcome).toBe("standby");
    expect(inc.recovery.steps.map((s: any) => [s.step, s.outcome])).toEqual([["standby", "assigned"], ["nearest", "skipped"], ["partner", "skipped"]]);
    expect(inc.recovery.steps[0].candidates[0]).toMatchObject({ driverId: "drv_6", verdict: "selected" });
    expect(inc.recovery.checks.length).toBeGreaterThan(4);

    // The trips moved reassigned -> assigned onto a new route driven by the standby; the old route stays cancelled.
    const newRouteId = inc.recovery.newRouteId as string;
    expect(sql("SELECT driver_id, status, explanation FROM route_plans WHERE id = ?", newRouteId)[0]).toMatchObject({ driver_id: "drv_6", status: "published" });
    expect(sql<any>("SELECT explanation FROM route_plans WHERE id = ?", newRouteId)[0].explanation).toContain("Replacement for Ramesh Kumar");
    expect(sql("SELECT status FROM route_plans WHERE id = ?", route.id)[0]).toMatchObject({ status: "cancelled" });
    for (const t of route.tripIds) {
      expect(state(t)).toBe("assigned");
      expect(sql<any>("SELECT route_plan_id FROM trips WHERE id = ?", t)[0].route_plan_id).toBe(newRouteId);
      expect(sql<any>("SELECT type FROM trip_events WHERE trip_id = ? ORDER BY rowid", t).map((e: any) => e.type).slice(-2)).toEqual(["reassigned", "assigned"]);
    }
    expect(sql<any>("SELECT COUNT(*) c FROM route_stops WHERE route_plan_id = ?", newRouteId)[0].c).toBe(route.stops.length);

    // Only the affected route changed.
    expect(sql("SELECT id, driver_id, status, starts_at, waypoints FROM route_plans WHERE id <> ? AND id <> ? ORDER BY id", route.id, newRouteId)).toEqual(others);
    expect(sql("SELECT id, state, route_plan_id FROM trips WHERE route_plan_id IS NOT NULL AND route_plan_id <> ? AND route_plan_id <> ? ORDER BY id", route.id, newRouteId)).toEqual(otherTrips);

    // The family is told who the new driver is, with the vehicle and an expected pickup time.
    const note = sql<any>("SELECT title, body, priority FROM notifications WHERE user_id = 'usr_parent_rao' AND title = 'New driver confirmed' ORDER BY rowid");
    expect(note).toHaveLength(2);
    expect(note[0].body).toContain("Priya Nair");
    expect(note[0].body).toContain("DEMO-CAR-06");
    expect(note[0].body).toContain("Ramesh Kumar can't do");
    expect(note[0].body).toMatch(/Expected pickup about \d{1,2}:\d{2} (am|pm)/);
    expect(count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_parent_iyer' AND type = 'trip_assigned' AND title = 'New driver confirmed'")).toBe(0);

    // The rider's own trip view shows the new driver.
    const view1 = (await (await signInAs(ts.base, "usr_parent_rao"))("GET", `/api/rider/trips/${route.tripIds[0]}/live`)).json;
    expect(view1.driver).toMatchObject({ name: "Priya Nair", registration: "DEMO-CAR-06" });

    // Live updates reached the right people only.
    await rao.settle(300);
    expect(rao.events("trip:state").map((e) => e.state)).toContain("assigned");
    expect(opsSocket.events("ops:incident").at(-1)).toMatchObject({ incidentId: inc.id, status: "recovered", outcome: "standby" });
    expect(iyer.events("ops:incident")).toEqual([]);
    expect(iyer.events("trip:state").filter((e) => route.tripIds.includes(e.tripId))).toEqual([]);

    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'dispatch.recovery' AND entity_id = ?", inc.id)).toBe(1);
    // The new driver can run the route.
    const d6 = await signInAs(ts.base, "usr_drv_6");
    expect((await act(d6, newRouteId, { action: "start" })).status).toBe(200);
  });

  it("2. goes to the nearest eligible driver with seats when the standby is unavailable, and records why the others were passed over", async () => {
    const run = await planToday();
    const route = aaravRoute(run);
    unavailable("drv_6");
    freeUp("drv_2", "drv_4");
    expect((await act(await signInAs(ts.base, "usr_drv_1"), route.id, { action: "cant_do", reason: "driver_unwell" })).status).toBe(200);

    const inc = await incidentFor(route.id);
    expect(inc.status).toBe("recovered");
    expect(inc.recovery.outcome).toBe("nearest");
    expect(inc.recovery.steps.map((s: any) => [s.step, s.outcome])).toEqual([["standby", "none"], ["nearest", "assigned"], ["partner", "skipped"]]);
    expect(inc.recovery.steps[0].candidates[0]).toMatchObject({ driverId: "drv_6", verdict: "rejected" });
    expect(inc.recovery.steps[0].candidates[0].reason).toMatch(/unavailable/i);

    const cands = inc.recovery.steps[1].candidates as any[];
    const chosen = cands.find((c) => c.verdict === "selected");
    expect(chosen).toBeTruthy();
    expect(chosen.driverId).toBe(inc.recovery.newDriverId);
    // Nearest: no feasible candidate is closer.
    for (const c of cands.filter((x) => x.verdict === "feasible")) expect(c.deadheadMinutes).toBeGreaterThanOrEqual(chosen.deadheadMinutes);
    // The cancelling driver and the driver with the expired licence are excluded with a reason.
    expect(cands.find((c) => c.driverId === "drv_1")).toMatchObject({ verdict: "rejected", reason: expect.stringContaining("gave this route up") });
    expect(cands.find((c) => c.driverId === "drv_5")).toMatchObject({ verdict: "rejected", reason: expect.stringMatching(/licence/i) });
    expect(chosen.driverId).not.toBe("drv_5");
    expect(cands.filter((c) => c.verdict === "feasible" || c.verdict === "selected").length).toBeGreaterThanOrEqual(2); // there was a real choice
    expect(cands.find((c) => c.driverId === "drv_3")).toMatchObject({ verdict: "rejected", reason: expect.stringContaining("already on a route") });
    for (const t of route.tripIds) expect(state(t)).toBe("assigned");
    expect(sql<any>("SELECT driver_id FROM route_plans WHERE id = ?", inc.recovery.newRouteId)[0].driver_id).toBe(chosen.driverId);
  });

  it("3. shows a simulated partner-fleet offer when no driver is left, but confirms nothing and tells everyone so", async () => {
    const run = await planToday();
    const route = aaravRoute(run);
    unavailable("drv_2", "drv_3", "drv_4", "drv_6");
    expect((await act(await signInAs(ts.base, "usr_drv_1"), route.id, { action: "cant_do", reason: "accident" })).status).toBe(200);

    const inc = await incidentFor(route.id);
    expect(inc).toMatchObject({ status: "unresolved" });
    expect(inc.recovery.outcome).toBe("partner_proposed");
    expect(inc.recovery.steps.map((s: any) => [s.step, s.outcome])).toEqual([["standby", "none"], ["nearest", "none"], ["partner", "proposed"]]);
    expect(inc.recovery.steps[2].candidates[0].reason).toContain("Not booked");
    expect(inc.recovery.newRouteId).toBeNull();
    expect(inc.nextAction).toContain("nothing is booked");

    // Nobody is assigned: the trips still wait for a driver, and no replacement route exists.
    for (const t of route.tripIds) {
      expect(state(t)).toBe("reassigned");
      expect(sql<any>("SELECT route_plan_id FROM trips WHERE id = ?", t)[0].route_plan_id).toBeNull();
    }
    expect(count("SELECT COUNT(*) c FROM route_plans WHERE id LIKE 'rp_rec_%'")).toBe(0);

    // The riders are told it is at risk and that nothing is confirmed. Nobody is told a driver was found.
    const risk = sql<any>("SELECT title, body, priority FROM notifications WHERE user_id = 'usr_parent_rao' AND type = 'trip_service_at_risk'");
    expect(risk).toHaveLength(2);
    expect(risk[0]).toMatchObject({ title: "Your ride is at risk", priority: "high" });
    expect(risk[0].body).toContain("Nothing is confirmed yet");
    expect(risk[0].body).toContain("partner fleet");
    expect(count("SELECT COUNT(*) c FROM notifications WHERE user_id = 'usr_parent_rao' AND title = 'New driver confirmed'")).toBe(0);
    // Operations gets a high-priority alert.
    const alert = sql<any>("SELECT title, priority FROM notifications WHERE user_id = 'usr_ops_1' AND type = 'incident_unresolved'");
    expect(alert).toHaveLength(1);
    expect(alert[0]).toMatchObject({ title: "Service at risk: no confirmed replacement", priority: "high" });
  });

  it("4. is an explicit unresolved exception when the partner fleet cannot help either, and the console never hides it", async () => {
    const run = await planToday();
    const route = aaravRoute(run);
    unavailable("drv_2", "drv_3", "drv_4", "drv_6");
    const r = await ops("POST", "/api/ops/dispatch/simulate-cancellation", { routeId: route.id, reason: "vehicle_breakdown", partnerFleet: "unavailable" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: "unresolved", source: "ops_simulated" });
    expect(r.json.recovery.outcome).toBe("unresolved");
    expect(r.json.recovery.steps[2]).toMatchObject({ outcome: "none" });
    expect(r.json.recovery.summary).toContain("Service is at risk");

    const l = await live();
    expect(l.incidents[0].id).toBe(r.json.id); // unresolved sorts first
    expect(l.counts.unresolved).toBe(1);
    expect(l.incidents[0].affected.map((a: any) => a.riderName).sort()).toEqual(["Aarav Rao", "Anika Rao"]);
    expect(l.incidents[0].affected.every((a: any) => a.needsAttention && a.state === "reassigned" && a.driverName === null)).toBe(true);
    expect(l.routes.some((x: any) => x.routeId === route.id)).toBe(false); // the cancelled route is not shown as running
    // Closing it is not the only way out of the list: it stays until someone records the outcome.
    expect((await live()).incidents.some((i: any) => i.id === r.json.id && i.status === "unresolved")).toBe(true);
  });

  it("5. can be retried: a driver who becomes free is confirmed, riders are not told twice it was at risk", async () => {
    const run = await planToday();
    const route = aaravRoute(run);
    unavailable("drv_2", "drv_3", "drv_4", "drv_6");
    await act(await signInAs(ts.base, "usr_drv_1"), route.id, { action: "cant_do", reason: "other" });
    const inc = await incidentFor(route.id);
    expect(inc.status).toBe("unresolved");
    const risks = count("SELECT COUNT(*) c FROM notifications WHERE type = 'trip_service_at_risk'");

    // Still nobody: the same answer, no new alert to the riders.
    expect((await ops("POST", `/api/ops/incidents/${inc.id}/recover`, {})).json).toMatchObject({ status: "unresolved", attempts: 2 });
    expect(count("SELECT COUNT(*) c FROM notifications WHERE type = 'trip_service_at_risk'")).toBe(risks);

    // The standby comes back.
    ts.handle.sqlite.prepare("UPDATE drivers SET state = 'approved' WHERE id = 'drv_6'").run();
    const again = await ops("POST", `/api/ops/incidents/${inc.id}/recover`, {});
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ status: "recovered", attempts: 3 });
    expect(again.json.recovery.outcome).toBe("standby");
    for (const t of route.tripIds) expect(state(t)).toBe("assigned");
    expect((await ops("POST", `/api/ops/incidents/${inc.id}/recover`, {})).json.error.code).toBe("already_recovered");
  });

  it("only replaces riders who can be picked up: a rider already on board needs a person, and is shown that way", async () => {
    const run = await planToday();
    const route = aaravRoute(run);
    const d1 = await signInAs(ts.base, "usr_drv_1");
    await act(d1, route.id, { action: "start" });
    const v = await view(d1, route.id);
    const [first] = v.next.primary.tripIds as string[];
    await act(d1, route.id, { action: "arrive", tripIds: [first] });
    await act(d1, route.id, { action: "board", tripIds: [first] });
    const other = (route.tripIds as string[]).find((t) => t !== first)!;
    expect((await act(d1, route.id, { action: "cant_do", reason: "accident" })).status).toBe(200);

    expect(state(first)).toBe("exception"); // on board: never silently reassigned
    expect(state(other)).toBe("assigned"); // not yet picked up: exception -> reassigned -> assigned
    expect(sql<any>("SELECT type FROM trip_events WHERE trip_id = ? ORDER BY rowid", other).map((e: any) => e.type).slice(-3)).toEqual(["exception", "reassigned", "assigned"]);
    const inc = await incidentFor(route.id);
    expect(inc.status).toBe("unresolved");
    expect(inc.recovery.manualTripIds).toEqual([first]);
    expect(inc.affected.find((a: any) => a.tripId === first)).toMatchObject({ needsAttention: true, state: "exception" });
    expect(inc.affected.find((a: any) => a.tripId === other)).toMatchObject({ needsAttention: false, driverName: "Priya Nair" });
    expect(inc.nextAction).toContain("already on board");
  });
});

describe("operations: simulate cancellation, open incident, close incident", () => {
  it("simulating a cancellation uses the same path as the driver's, with operations as the recorded actor", async () => {
    const run = await planToday();
    const route = aaravRoute(run);
    const r = await ops("POST", "/api/ops/dispatch/simulate-cancellation", { routeId: route.id, reason: "family_emergency" });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ source: "ops_simulated", status: "recovered", openedBy: "Meera Kapoor" });
    const ev = sql<any>("SELECT actor_user_id, payload FROM trip_events WHERE trip_id = ? AND type = 'reassigned' ORDER BY rowid LIMIT 1", route.tripIds[0])[0];
    expect(ev.actor_user_id).toBe("usr_ops_1");
    expect(JSON.parse(ev.payload)).toMatchObject({ reason: "family_emergency", note: "Simulated by operations" });
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'driver.cant_do' AND actor_user_id = 'usr_ops_1'")).toBe(1);
    // A second attempt on the same route is refused: it has already been given up.
    expect((await ops("POST", "/api/ops/dispatch/simulate-cancellation", { routeId: route.id, reason: "other" })).json.error.code).toBe("route_not_active");
  });

  it("is for operations only, and validates its input", async () => {
    const run = await planToday();
    const route = aaravRoute(run);
    const body = { routeId: route.id, reason: "other" };
    for (const [who, status] of [["usr_drv_1", 403], ["usr_parent_rao", 403]] as const) {
      expect((await (await signInAs(ts.base, who))("POST", "/api/ops/dispatch/simulate-cancellation", body)).status, who).toBe(status);
    }
    expect((await makeClient(ts.base)("POST", "/api/ops/dispatch/simulate-cancellation", body)).status).toBe(401);
    expect((await ops("POST", "/api/ops/dispatch/simulate-cancellation", { routeId: route.id, reason: "boredom" })).status).toBe(400);
    expect((await ops("POST", "/api/ops/dispatch/simulate-cancellation", { reason: "other" })).status).toBe(400);
    expect((await ops("POST", "/api/ops/dispatch/simulate-cancellation", { routeId: "rp_nope", reason: "other" })).status).toBe(404);
    expect(count("SELECT COUNT(*) c FROM incidents")).toBe(0);
    for (const url of ["/api/ops/live"]) {
      expect((await (await signInAs(ts.base, "usr_parent_rao"))("GET", url)).status).toBe(403);
      expect((await makeClient(ts.base)("GET", url)).status).toBe(401);
    }
    for (const call of [["POST", "/api/ops/incidents", { kind: "other", title: "x y z" }], ["POST", "/api/ops/incidents/inc_x/recover", {}], ["POST", "/api/ops/incidents/inc_x/close", { remedy: "other", note: "n n n" }]] as const) {
      expect((await (await signInAs(ts.base, "usr_drv_1"))(call[0], call[1], call[2])).status, call[1]).toBe(403);
    }
  });

  it("opens an incident against a route, lists its affected riders, and closes only with an outcome and note", async () => {
    const run = await planToday();
    const route = aaravRoute(run);
    expect((await ops("POST", "/api/ops/incidents", { kind: "vehicle_issue", title: "x" })).status).toBe(400);
    const opened = await ops("POST", "/api/ops/incidents", { kind: "vehicle_issue", severity: "high", title: "Auto making a noise", detail: "Reported by the driver", routeId: route.id });
    expect(opened.status).toBe(200);
    expect(opened.json).toMatchObject({ status: "open", source: "ops_manual", severity: "high", routeId: route.id });
    expect(opened.json.affected.map((a: any) => a.riderName).sort()).toEqual(["Aarav Rao", "Anika Rao"]);
    expect(opened.json.affected.every((a: any) => !a.needsAttention)).toBe(true); // they still have a driver
    expect((await live()).counts.open).toBe(1);
    expect((await ops("POST", `/api/ops/incidents/${opened.json.id}/recover`, {})).json.error.code).toBe("no_riders_need_replacement");

    const id = opened.json.id as string;
    expect((await ops("POST", `/api/ops/incidents/${id}/close`, { remedy: "other" })).status).toBe(400); // a note is required
    expect((await ops("POST", `/api/ops/incidents/${id}/close`, { remedy: "magic", note: "done done" })).status).toBe(400);
    const closed = await ops("POST", `/api/ops/incidents/${id}/close`, { remedy: "replacement_confirmed", note: "Driver checked the auto; it is fine." });
    expect(closed.json).toMatchObject({ status: "closed", remedy: "replacement_confirmed", closeNote: "Driver checked the auto; it is fine." });
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'incident.closed' AND entity_id = ?", id)).toBe(1);
    expect((await ops("POST", `/api/ops/incidents/${id}/close`, { remedy: "other", note: "again" })).json.error.code).toBe("incident_closed");
    expect((await ops("POST", "/api/ops/incidents/inc_missing/close", { remedy: "other", note: "n n n" })).status).toBe(404);
  });

  it("records the remedy chosen for an unresolved incident before closing it", async () => {
    const run = await planToday();
    const route = aaravRoute(run);
    unavailable("drv_2", "drv_3", "drv_4", "drv_6");
    const r = await ops("POST", "/api/ops/dispatch/simulate-cancellation", { routeId: route.id, reason: "other", partnerFleet: "unavailable" });
    const closed = await ops("POST", `/api/ops/incidents/${r.json.id}/close`, { remedy: "alternative_time", note: "Parents will bring the children to school; credit to follow." });
    expect(closed.json).toMatchObject({ status: "closed", remedy: "alternative_time" });
    expect(closed.json.recovery.outcome).toBe("unresolved"); // the history of what happened is kept
    expect((await live()).counts.unresolved).toBe(0);
  });

  it("live overview lists today's routes with their riders, stops and whether they can be cancelled", async () => {
    await planToday();
    const l = await live();
    expect(l.today).toBe("2026-11-30");
    expect(l.routes.length).toBeGreaterThan(2);
    const r = l.routes.find((x: any) => x.riders.some((y: any) => y.riderName === "Aarav"));
    expect(r).toMatchObject({ started: false, cancellable: true, driverName: "Ramesh Kumar", replacement: false });
    expect(r.stops.length).toBeGreaterThan(2);
    // Once started, the route reports as active.
    await act(await signInAs(ts.base, "usr_drv_1"), r.routeId, { action: "start" });
    expect((await live()).counts.activeRoutes).toBeGreaterThan(0);
  });
});
