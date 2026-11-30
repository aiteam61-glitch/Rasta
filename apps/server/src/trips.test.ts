/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { creditPerTripPaise, PRICING_CONFIG } from "@rasta/shared";
import { runNightlyGeneration, startNightlyJob } from "./jobs/nightly.js";
import { HttpError } from "./http.js";
import { generateTrips } from "./services/trip-generator.js";
import { makeClient, signInAs, startTestServer, type TestServer } from "./test-utils.js";

let ts: TestServer;
beforeAll(async () => {
  ts = await startTestServer();
});
afterAll(() => ts.server.close());
beforeEach(() => ts.reseed());

function sql<T = Record<string, unknown>>(query: string, ...args: unknown[]): T[] {
  return ts.handle.sqlite.prepare(query).all(...args) as T[];
}
const one = <T = Record<string, unknown>>(query: string, ...args: unknown[]) => sql<T>(query, ...args)[0];
const count = (query: string, ...args: unknown[]) => (one<{ c: number }>(query, ...args) as { c: number }).c;
const run = (from: string, days: number) => generateTrips(ts.handle, { from, days });
const tripState = (id: string) => (one<{ state: string }>("SELECT state FROM trips WHERE id = ?", id) as { state: string } | undefined)?.state;

describe("generated trips from the seeded scenario (the nightly run before demo time)", () => {
  it("creates scheduled trips with a service date, direction, pickup window and a creation event", () => {
    const rows = sql<{ state: string; service_date: string; direction: string; window_start: string; window_end: string }>("SELECT * FROM trips WHERE state = 'scheduled'");
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.every((t) => t.service_date >= "2026-11-30" && t.service_date <= "2026-12-06")).toBe(true);
    expect(rows.every((t) => ["outbound", "return"].includes(t.direction) && t.window_start !== t.window_end)).toBe(true);
    expect(one("SELECT * FROM trips WHERE id = 'trip_sub_aarav_2026-12-01_o'")).toMatchObject({ window_start: "07:15", window_end: "07:45", state: "scheduled", day_offset: 0 });
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE type = 'scheduled'")).toBe(rows.length);
  });

  it("follows the weekly pattern: school children ride Monday to Friday only", () => {
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = 'sub_aarav' AND state = 'scheduled' AND service_date IN ('2026-12-05','2026-12-06')")).toBe(0);
    expect(one("SELECT code, reason FROM schedule_exclusions WHERE subscription_id = 'sub_aarav' AND service_date = '2026-12-05'")).toEqual({ code: "not_travel_day", reason: "Not one of your travel days" });
  });

  it("creates no school trips on the holiday and stores its name as the reason", () => {
    expect(count("SELECT COUNT(*) c FROM trips WHERE service_date = '2026-12-03' AND subscription_id IN (SELECT id FROM subscriptions WHERE plan = 'school_return')")).toBe(0);
    const ex = one<{ code: string; reason: string }>("SELECT code, reason FROM schedule_exclusions WHERE subscription_id = 'sub_aarav' AND service_date = '2026-12-03'")!;
    expect(ex.code).toBe("holiday");
    expect(ex.reason).toContain("School Foundation Day");
  });

  it("follows the employee roster: weekly off, roster leave, and a Saturday shift", () => {
    expect(one("SELECT code FROM schedule_exclusions WHERE subscription_id = 'sub_emp_5' AND service_date = '2026-12-02'")).toEqual({ code: "weekly_off" }); // Sanjay is off Wednesdays
    expect(one("SELECT code FROM schedule_exclusions WHERE subscription_id = 'sub_emp_6' AND service_date = '2026-12-02'")).toEqual({ code: "leave" }); // roster leave
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = 'sub_emp_5' AND service_date = '2026-12-05'")).toBe(2); // but he works Saturdays
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = 'sub_emp_1' AND service_date = '2026-12-05'")).toBe(0);
  });

  it("applies approved leave on top of a rostered shift", () => {
    expect(one("SELECT code, reason FROM schedule_exclusions WHERE subscription_id = 'sub_emp_1' AND service_date = '2026-12-04'")).toEqual({ code: "leave", reason: "Approved leave: no ride" });
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = 'sub_emp_1' AND service_date = '2026-12-04'")).toBe(0);
  });

  it("applies subscription pauses", () => {
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = 'sub_diya' AND service_date = '2026-12-04'")).toBe(0);
    expect(one("SELECT code FROM schedule_exclusions WHERE subscription_id = 'sub_diya' AND service_date = '2026-12-04'")).toEqual({ code: "paused" });
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = 'sub_vihaan' AND service_date = '2026-12-04'")).toBe(2); // her brother is not paused
  });

  it("applies approved skips per direction", () => {
    expect(sql("SELECT direction FROM trips WHERE subscription_id = 'sub_kabir' AND service_date = '2026-12-02'")).toEqual([{ direction: "outbound" }]);
    expect(one("SELECT direction, code, reason FROM schedule_exclusions WHERE subscription_id = 'sub_kabir' AND service_date = '2026-12-02'")).toEqual({ direction: "return", code: "skipped", reason: "Skipped by you (return trip)" });
  });

  it("gives a night-shift trip the date the shift starts, with the pickup on the next morning", () => {
    expect(one("SELECT service_date, window_start, day_offset FROM trips WHERE id = 'trip_sub_emp_4_2026-12-01_r'")).toEqual({ service_date: "2026-12-01", window_start: "06:15", day_offset: 1 });
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = 'sub_emp_4' AND service_date = '2026-12-05'")).toBe(0); // Saturday is a weekly off, so no return is filed under Saturday
  });
});

describe("exam and half days", () => {
  it("moves the return pickup on an exam day and on a half day", () => {
    run("2026-12-07", 1);
    expect(one("SELECT window_start, window_end FROM trips WHERE id = 'trip_sub_aarav_2026-12-07_r'")).toEqual({ window_start: "12:00", window_end: "12:30" });
    expect(one("SELECT window_start FROM trips WHERE id = 'trip_sub_aarav_2026-12-07_o'")).toEqual({ window_start: "07:15" });
    run("2026-12-10", 1);
    expect(one("SELECT window_start FROM trips WHERE id = 'trip_sub_aarav_2026-12-10_r'")).toEqual({ window_start: "12:30" });
  });

  it("updates a still-scheduled trip when the calendar changes, but leaves an assigned one and reports it", () => {
    run("2026-12-07", 1);
    ts.handle.sqlite.prepare("UPDATE trips SET state = 'assigned' WHERE id = 'trip_sub_anika_2026-12-07_r'").run();
    ts.handle.sqlite.prepare("UPDATE calendar_entries SET dismissal_time = '11:30' WHERE id = 'cal_school_exam'").run();
    const report = run("2026-12-07", 1);
    expect(one("SELECT window_start FROM trips WHERE id = 'trip_sub_aarav_2026-12-07_r'")).toEqual({ window_start: "11:30" });
    expect(report.updated).toBeGreaterThan(0);
    expect(one("SELECT window_start FROM trips WHERE id = 'trip_sub_anika_2026-12-07_r'")).toEqual({ window_start: "12:00" }); // untouched
    expect(report.conflicts.map((c) => c.tripId)).toContain("trip_sub_anika_2026-12-07_r");
  });
});

describe("running the generator again", () => {
  it("creates nothing new and changes nothing", () => {
    const before = count("SELECT COUNT(*) c FROM trips");
    const report = run("2026-11-30", 7);
    expect(report.created).toBe(0);
    expect(report.cancelled).toBe(0);
    expect(report.updated).toBe(0);
    expect(report.unchanged).toBeGreaterThan(100);
    expect(count("SELECT COUNT(*) c FROM trips")).toBe(before);
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE type = 'scheduled'")).toBe(count("SELECT COUNT(*) c FROM trips WHERE state = 'scheduled'"));
  });

  it("creates only the new days when the window grows", () => {
    const report = run("2026-12-07", 1);
    expect(report.created).toBeGreaterThan(10);
    expect(run("2026-12-07", 1).created).toBe(0);
  });

  it("cancels a scheduled trip when a closure appears, tells the family, and reinstates it when the closure is removed", () => {
    ts.handle.sqlite.prepare("INSERT INTO calendar_entries (id, organisation_id, date, type, note) VALUES ('cal_t', 'org_school', '2026-12-02', 'closure', 'Water supply failure')").run();
    const report = run("2026-12-01", 3);
    expect(report.cancelled).toBeGreaterThanOrEqual(14);
    expect(tripState("trip_sub_aarav_2026-12-02_o")).toBe("cancelled");
    expect(one("SELECT code, reason FROM schedule_exclusions WHERE subscription_id = 'sub_aarav' AND service_date = '2026-12-02'")).toMatchObject({ code: "closure" });
    expect(count("SELECT COUNT(*) c FROM notifications WHERE type = 'trip_cancelled' AND user_id = 'usr_parent_rao'")).toBe(4); // two children, two rides each
    expect(JSON.parse((one<{ payload: string }>("SELECT payload FROM trip_events WHERE trip_id = 'trip_sub_aarav_2026-12-02_o' AND type = 'cancelled'") as { payload: string }).payload)).toMatchObject({ source: "trip_generator" });

    ts.handle.sqlite.prepare("DELETE FROM calendar_entries WHERE id = 'cal_t'").run();
    run("2026-12-01", 3);
    expect(tripState("trip_sub_aarav_2026-12-02_o")).toBe("scheduled");
    expect(count("SELECT COUNT(*) c FROM schedule_exclusions WHERE subscription_id = 'sub_aarav' AND service_date = '2026-12-02'")).toBe(0); // stale reasons are cleared
  });

  it("cancels trips covered by a pause added later", () => {
    ts.handle.sqlite.prepare("INSERT INTO subscription_pauses (id, subscription_id, start_date, end_date, created_at) VALUES ('p1', 'sub_aarav', '2026-12-02', '2026-12-02', '2026-11-30T00:00:00.000Z')").run();
    run("2026-12-01", 3);
    expect(tripState("trip_sub_aarav_2026-12-02_r")).toBe("cancelled");
    expect(tripState("trip_sub_anika_2026-12-02_r")).toBe("scheduled"); // a sibling's own plan is unaffected
  });

  it("never touches an assigned trip: it is reported as a conflict instead", () => {
    ts.handle.sqlite.prepare("UPDATE trips SET state = 'assigned' WHERE id = 'trip_sub_aarav_2026-12-02_o'").run();
    ts.handle.sqlite.prepare("INSERT INTO calendar_entries (id, organisation_id, date, type, note) VALUES ('cal_t2', 'org_school', '2026-12-02', 'closure', 'Closed')").run();
    const report = run("2026-12-01", 3);
    expect(tripState("trip_sub_aarav_2026-12-02_o")).toBe("assigned");
    expect(report.conflicts).toContainEqual(expect.objectContaining({ tripId: "trip_sub_aarav_2026-12-02_o", state: "assigned" }));
  });

  it("does not undo a rider's skip, and a skip is respected by a re-run", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    expect((await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-12-01_o/skip")).status).toBe(200);
    run("2026-12-01", 3);
    expect(tripState("trip_sub_aarav_2026-12-01_o")).toBe("skipped");
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = 'sub_aarav' AND service_date = '2026-12-01'")).toBe(2);
    expect(one("SELECT code FROM schedule_exclusions WHERE subscription_id = 'sub_aarav' AND service_date = '2026-12-01' AND direction = 'outbound'")).toEqual({ code: "skipped" });
  });

  it("only handles active subscriptions", () => {
    ts.handle.sqlite.prepare("UPDATE subscriptions SET state = 'paused' WHERE id = 'sub_aarav'").run();
    ts.handle.sqlite.prepare("DELETE FROM trip_events WHERE trip_id IN (SELECT id FROM trips WHERE subscription_id = 'sub_aarav' AND state = 'scheduled')").run();
    ts.handle.sqlite.prepare("DELETE FROM trips WHERE subscription_id = 'sub_aarav' AND state = 'scheduled'").run();
    run("2026-11-30", 7);
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = 'sub_aarav' AND state = 'scheduled'")).toBe(0);
  });

  it("limits a run to the subscriptions asked for", () => {
    ts.handle.sqlite.prepare("DELETE FROM trip_events WHERE type = 'scheduled'").run();
    ts.handle.sqlite.prepare("DELETE FROM trips WHERE state = 'scheduled'").run();
    const report = generateTrips(ts.handle, { from: "2026-12-01", days: 2, subscriptionIds: ["sub_aarav"] });
    expect(report.subscriptions).toBe(1);
    expect(count("SELECT COUNT(*) c FROM trips WHERE state = 'scheduled'")).toBe(4);
  });

  it("records an audit entry for each run", () => {
    const before = count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'trips.generated'");
    run("2026-12-07", 1);
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'trips.generated'")).toBe(before + 1);
  });

  it("refuses past dates and absurd windows", () => {
    expect(() => run("2026-11-29", 1)).toThrow(HttpError);
    expect(() => run("2026-12-01", 0)).toThrow(HttpError);
    expect(() => run("2026-12-01", 15)).toThrow(HttpError);
    expect(() => run("tomorrow", 1)).toThrow(HttpError);
  });
});

describe("POST /api/ops/generate-trips and the nightly job", () => {
  it("is for operations admins only", async () => {
    expect((await makeClient(ts.base)("POST", "/api/ops/generate-trips")).status).toBe(401);
    expect((await (await signInAs(ts.base, "usr_parent_rao"))("POST", "/api/ops/generate-trips")).status).toBe(403);
    expect((await (await signInAs(ts.base, "usr_drv_1"))("POST", "/api/ops/generate-trips")).status).toBe(403);
    expect((await (await signInAs(ts.base, "usr_school_admin"))("POST", "/api/ops/generate-trips")).status).toBe(403);
  });

  it("generates from the given date and reports what it did, repeatedly without duplicates", async () => {
    const ops = await signInAs(ts.base, "usr_ops_1");
    const first = await ops("POST", "/api/ops/generate-trips?date=2026-12-07&days=1");
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ from: "2026-12-07", to: "2026-12-07", days: 1 });
    expect(first.json.created).toBeGreaterThan(10);
    expect((await ops("POST", "/api/ops/generate-trips?date=2026-12-07&days=1")).json.created).toBe(0);
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'trips.generated' AND actor_user_id = 'usr_ops_1'")).toBe(2);
  });

  it("defaults to a 7-day window starting tomorrow", async () => {
    const r = (await (await signInAs(ts.base, "usr_ops_1"))("POST", "/api/ops/generate-trips")).json;
    expect(r).toMatchObject({ from: "2026-12-01", to: "2026-12-07", days: 7 });
  });

  it("validates its input", async () => {
    const ops = await signInAs(ts.base, "usr_ops_1");
    const past = await ops("POST", "/api/ops/generate-trips?date=2026-11-29");
    expect(past.status).toBe(400);
    expect(past.json.error.code).toBe("date_in_past");
    expect((await ops("POST", "/api/ops/generate-trips?days=15")).status).toBe(400);
    expect((await ops("POST", "/api/ops/generate-trips?date=banana")).status).toBe(400);
  });

  it("runs the same generation from the nightly job, for tomorrow through the next 7 days", () => {
    const r = runNightlyGeneration(ts.handle);
    expect(r).toMatchObject({ from: "2026-12-01", to: "2026-12-07", days: 7 });
    expect(one("SELECT actor_user_id FROM audit_logs WHERE action = 'trips.generated' ORDER BY id DESC LIMIT 1")).toEqual({ actor_user_id: null });
  });

  it("schedules the nightly job at the configured time and can be stopped", () => {
    const task = startNightlyJob(ts.handle);
    expect(task).not.toBeNull();
    task!.stop();
  });
});

describe("rider Today, calendar and skip", () => {
  const credit = (price: number) => creditPerTripPaise(price, 5, 2, PRICING_CONFIG.weeksPerMonth);

  it("shows the next trip, today's trips and what is coming up, scoped to the family", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const t = (await rao("GET", "/api/rider/today")).json;
    expect(t.today).toBe("2026-11-30");
    expect(t.riders.map((r: any) => r.name)).toEqual(["Aarav Rao", "Anika Rao"]);
    const aarav = t.riders[0];
    expect(aarav.today.map((x: any) => x.direction)).toEqual(["outbound", "return"]);
    expect(aarav.next).toMatchObject({ direction: "outbound", state: "scheduled", stateLabel: "Trip scheduled", windowStart: "07:15", pickupDate: "2026-11-30" });
    expect(aarav.upcoming[0]).toMatchObject({ serviceDate: "2026-12-01" });
    expect(aarav.noTripsToday).toBeNull();
  });

  it("explains why there is no trip today", async () => {
    // Vikram's trips for today are removed and an approved leave covers today, as if he had applied after the nightly run.
    ts.handle.sqlite.prepare("INSERT INTO leaves (id, rider_id, start_date, end_date, status, created_at) VALUES ('l_today', 'rdr_emp_3', '2026-11-30', '2026-11-30', 'approved', '2026-11-29T00:00:00.000Z')").run();
    ts.handle.sqlite.prepare("DELETE FROM trip_events WHERE trip_id IN (SELECT id FROM trips WHERE subscription_id = 'sub_emp_3' AND service_date = '2026-11-30')").run();
    ts.handle.sqlite.prepare("DELETE FROM trips WHERE subscription_id = 'sub_emp_3' AND service_date = '2026-11-30'").run();
    const vikram = await signInAs(ts.base, "usr_emp_3");
    const r = (await vikram("GET", "/api/rider/today")).json.riders[0];
    expect(r.today).toHaveLength(0);
    expect(r.noTripsToday).toBe("Approved leave: no ride");
  });

  it("opens the skip window only before the cut-off", async () => {
    const aarav = (await (await signInAs(ts.base, "usr_parent_rao"))("GET", "/api/rider/today")).json.riders[0];
    expect(aarav.today[0].skip).toMatchObject({ allowed: false, reason: "cutoff_passed" }); // 07:15 today, cut-off was 19:15 yesterday
    expect(aarav.upcoming[0].skip.allowed).toBe(true); // tomorrow 07:15, cut-off is 19:15 tonight
    expect(aarav.upcoming[0].skip.cutoffAt).toBe("2026-11-30T13:45:00.000Z");
  });

  it("skips a ride before the cut-off: state, event, credit, skip record, audit and notification", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const r = await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-12-01_o/skip");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ tripId: "trip_sub_aarav_2026-12-01_o", state: "skipped", creditPaise: credit(300_000), alreadySkipped: false });
    expect(tripState("trip_sub_aarav_2026-12-01_o")).toBe("skipped");
    expect(one("SELECT type, actor_user_id, idempotency_key FROM trip_events WHERE trip_id = 'trip_sub_aarav_2026-12-01_o' AND type = 'skipped'")).toEqual({ type: "skipped", actor_user_id: "usr_parent_rao", idempotency_key: "skip:trip_sub_aarav_2026-12-01_o" });
    expect(one("SELECT amount_paise, subscription_id, trip_id FROM credits WHERE id = 'cr_skip_trip_sub_aarav_2026-12-01_o'")).toEqual({ amount_paise: credit(300_000), subscription_id: "sub_aarav", trip_id: "trip_sub_aarav_2026-12-01_o" });
    expect(one("SELECT direction, service_date, status FROM skips WHERE trip_id = 'trip_sub_aarav_2026-12-01_o'")).toEqual({ direction: "outbound", service_date: "2026-12-01", status: "approved" });
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'trip.skipped' AND entity_id = 'trip_sub_aarav_2026-12-01_o'")).toBe(1);
    expect(count("SELECT COUNT(*) c FROM notifications WHERE type = 'trip_skipped' AND user_id = 'usr_parent_rao'")).toBe(1);
    // The sibling's trip at the same time is untouched.
    expect(tripState("trip_sub_anika_2026-12-01_o")).toBe("scheduled");
  });

  it("is safe to retry: the second skip creates no second credit", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-12-01_o/skip");
    const again = await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-12-01_o/skip");
    expect(again.status).toBe(200);
    expect(again.json).toMatchObject({ alreadySkipped: true, creditPaise: credit(300_000) });
    expect(count("SELECT COUNT(*) c FROM credits WHERE trip_id = 'trip_sub_aarav_2026-12-01_o'")).toBe(1);
    expect(count("SELECT COUNT(*) c FROM trip_events WHERE trip_id = 'trip_sub_aarav_2026-12-01_o' AND type = 'skipped'")).toBe(1);
  });

  it("refuses a skip after the cut-off and creates no credit", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const r = await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-11-30_o/skip");
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe("skip_cutoff_passed");
    expect(r.json.error.message).toContain("cut-off");
    expect(tripState("trip_sub_aarav_2026-11-30_o")).toBe("scheduled");
    expect(count("SELECT COUNT(*) c FROM credits WHERE trip_id = 'trip_sub_aarav_2026-11-30_o'")).toBe(0);
  });

  it("refuses to skip a ride that is finished or under way", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const done = (one<{ id: string }>("SELECT id FROM trips WHERE subscription_id = 'sub_aarav' AND state = 'completed' LIMIT 1") as { id: string }).id;
    expect((await rao("POST", `/api/rider/trips/${done}/skip`)).json.error.code).toBe("not_skippable"); // a completed ride
    ts.handle.sqlite.prepare("UPDATE trips SET state = 'boarded' WHERE id = 'trip_sub_aarav_2026-12-01_o'").run();
    const r = await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-12-01_o/skip");
    expect(r.status).toBe(409);
    expect(r.json.error.code).toBe("not_skippable");
  });

  it("will not let another family skip your ride, and does not reveal that it exists", async () => {
    const iyer = await signInAs(ts.base, "usr_parent_iyer");
    const r = await iyer("POST", "/api/rider/trips/trip_sub_aarav_2026-12-01_o/skip");
    expect(r.status).toBe(404);
    expect(tripState("trip_sub_aarav_2026-12-01_o")).toBe("scheduled");
    expect((await iyer("POST", "/api/rider/trips/no_such_trip/skip")).status).toBe(404);
    expect(count("SELECT COUNT(*) c FROM credits WHERE trip_id = 'trip_sub_aarav_2026-12-01_o'")).toBe(0);
  });

  it("is for rider roles only, and signed in", async () => {
    expect((await makeClient(ts.base)("POST", "/api/rider/trips/trip_sub_aarav_2026-12-01_o/skip")).status).toBe(401);
    expect((await (await signInAs(ts.base, "usr_drv_1"))("POST", "/api/rider/trips/trip_sub_aarav_2026-12-01_o/skip")).status).toBe(403);
    expect((await (await signInAs(ts.base, "usr_ops_1"))("GET", "/api/rider/schedule")).status).toBe(403);
  });

  it("marks holidays, exams, half days, weekends, skips, pauses and leave on the calendar with text", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const aarav = (await rao("GET", "/api/rider/schedule?month=2026-12")).json.riders[0];
    const day = (d: string) => aarav.days.find((x: any) => x.date === d);
    expect(day("2026-12-03")).toMatchObject({ kind: "holiday" });
    expect(day("2026-12-03").label).toContain("School Foundation Day");
    expect(day("2026-12-07")).toMatchObject({ kind: "exam" });
    expect(day("2026-12-07").trips[1]).toMatchObject({ windowStart: "12:00" });
    expect(day("2026-12-10")).toMatchObject({ kind: "half_day" });
    expect(day("2026-12-05")).toMatchObject({ kind: "off", label: "Not one of your travel days" });
    expect(day("2026-12-01")).toMatchObject({ kind: "ride", isToday: false });
    expect(day("2026-12-01").trips[0].trip).toMatchObject({ state: "scheduled" });

    const kabir = (await (await signInAs(ts.base, "usr_parent_menon"))("GET", "/api/rider/schedule?month=2026-12")).json.riders[0];
    const kd = kabir.days.find((x: any) => x.date === "2026-12-02");
    expect(kd).toMatchObject({ kind: "ride", skippedDirections: ["return"] });
    expect(kd.label).toContain("return skipped");

    const diya = (await (await signInAs(ts.base, "usr_parent_shetty"))("GET", "/api/rider/schedule?month=2026-12")).json.riders.find((r: any) => r.name === "Diya Shetty");
    expect(diya.days.find((x: any) => x.date === "2026-12-04")).toMatchObject({ kind: "paused" });

    const karthik = (await (await signInAs(ts.base, "usr_emp_1"))("GET", "/api/rider/schedule?month=2026-12")).json.riders[0];
    expect(karthik.days.find((x: any) => x.date === "2026-12-04")).toMatchObject({ kind: "leave" });
  });

  it("marks today, completed history and a skip made earlier", async () => {
    const nov = (await (await signInAs(ts.base, "usr_parent_iyer"))("GET", "/api/rider/schedule?month=2026-11")).json.riders[0];
    const d = (x: string) => nov.days.find((y: any) => y.date === x);
    expect(d("2026-11-30").isToday).toBe(true);
    expect(d("2026-11-25")).toMatchObject({ kind: "done" });
    expect(d("2026-11-26")).toMatchObject({ kind: "done" }); // outbound completed, return skipped
  });

  it("reflects a skip on the calendar straight away", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-12-02_r/skip");
    const day = (await rao("GET", "/api/rider/schedule?month=2026-12")).json.riders[0].days.find((x: any) => x.date === "2026-12-02");
    expect(day).toMatchObject({ kind: "ride", skippedDirections: ["return"] });
    expect(day.trips).toHaveLength(1);
  });

  it("files a night shift's morning return under the shift date and shows it as the next morning", async () => {
    const pooja = await signInAs(ts.base, "usr_emp_4");
    const r = (await pooja("GET", "/api/rider/today")).json.riders[0];
    expect(r.today.map((t: any) => `${t.direction}@${t.windowStart}`)).toEqual(["outbound@21:00"]);
    const ret = r.upcoming.find((t: any) => t.direction === "return");
    expect(ret).toMatchObject({ serviceDate: "2026-11-30", pickupDate: "2026-12-01", dayOffset: 1, windowStart: "06:15" });
    expect(ret.skip.cutoffAt).toBe("2026-11-30T12:45:00.000Z"); // 12 hours before the 06:15 IST pickup on 1 Dec, which is 18:15 IST on 30 Nov
  });

  it("validates the month", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    expect((await rao("GET", "/api/rider/schedule?month=banana")).status).toBe(400);
    expect((await rao("GET", "/api/rider/schedule?month=2026-13")).status).toBe(400);
  });
});
