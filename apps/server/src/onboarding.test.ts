import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_OTP_CODE } from "@rasta/shared";
import { createApp } from "./app.js";
import { openDatabase, runMigrations, type DbHandle } from "./db/client.js";
import { resetAndSeed } from "./db/reset.js";

const migrations = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../drizzle");
let handle: DbHandle;
let server: Server;
let base: string;

beforeAll(async () => {
  handle = openDatabase(":memory:");
  runMigrations(handle, migrations);
  resetAndSeed(handle);
  server = createServer(createApp(handle));
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

/* eslint-disable @typescript-eslint/no-explicit-any */
function client() {
  let cookie = "";
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return { status: res.status, json: (await res.json().catch(() => null)) as any };
  };
  return call;
}
/** Sign up as a brand-new rider through the phone and fixed demo code. */
async function newRider(phone: string) {
  const c = client();
  const r = await c("POST", "/auth/verify", { phone, code: DEMO_OTP_CODE });
  expect(r.status).toBe(200);
  return { c, user: r.json.user, isNew: r.json.isNew };
}
const count = (sql: string, ...args: unknown[]) => (handle.sqlite.prepare(sql).get(...args) as { c: number }).c;

const place = (over: Record<string, unknown> = {}) => ({
  label: "Maple Heights community hall", address: "Phase 1, Maple Heights", locality: "Maple Heights", lat: 12.9422, lng: 77.6182, gateNote: "Blue gate", source: "search", seededPlaceId: "sp_maple_hall", ...over,
});
const school1 = { parentName: "Test Parent", relation: "Mother", locality: "Maple Heights", child: { name: "Test Child", age: 9, grade: 4, section: "B", schoolId: "org_school" } };
const school3 = { guardians: [{ name: "Grandma Test", relation: "Grandmother", phone: "90000 55555", authorisedHandover: true }], handoverRule: "code_required" };
const school4 = { weekdays: [1, 2, 3, 4, 5], outboundTime: "07:30", returnEnabled: true, returnTime: "15:30", startDate: "2026-12-01", endDate: null };
const school5 = { vehicle: "van", mode: "pool", poolConsent: true };
const confirmBody = { trackingConsent: true, dataConsent: true, payment: { method: "demo" } };

async function saveAll(c: ReturnType<typeof client>, steps: [number, unknown][], path: "school" | "work") {
  for (const [step, data] of steps) {
    const r = await c("PUT", "/api/onboarding/draft", { path, step, data });
    expect(r.status, `step ${step}: ${JSON.stringify(r.json)}`).toBe(200);
  }
}

describe("sign-up and access", () => {
  it("creates a new account for an unknown phone with the demo code, but not with a wrong code", async () => {
    const before = count("SELECT COUNT(*) c FROM users");
    expect((await client()("POST", "/auth/verify", { phone: "9000070001", code: "000000" })).status).toBe(401);
    expect(count("SELECT COUNT(*) c FROM users")).toBe(before);
    const { isNew, user } = await newRider("9000070002");
    expect(isNew).toBe(true);
    expect(user.role).toBe("adult");
    expect(count("SELECT COUNT(*) c FROM users")).toBe(before + 1);
  });

  it("limits onboarding APIs to rider roles, signed in", async () => {
    expect((await client()("GET", "/api/onboarding/state")).status).toBe(401);
    const ops = client();
    await ops("POST", "/auth/demo-login", { userId: "usr_ops_1" });
    expect((await ops("GET", "/api/onboarding/state")).status).toBe(403);
    const driver = client();
    await driver("POST", "/auth/demo-login", { userId: "usr_drv_1" });
    expect((await driver("PUT", "/api/onboarding/draft", { path: "school", step: 1, data: {} })).status).toBe(403);
  });

  it("keeps each rider's draft private", async () => {
    const a = await newRider("9000070003");
    await a.c("POST", "/api/onboarding/start", { path: "school" });
    const b = await newRider("9000070004");
    expect((await b.c("GET", "/api/onboarding/state")).json.draft).toBeNull();
  });
});

describe("reset with sign-up data", () => {
  it("wipes accounts created through sign-up, ends their sessions, and keeps the operator signed in", async () => {
    const { c, user } = await newRider("9000073001");
    await c("POST", "/api/onboarding/start", { path: "school" });
    const ops = client();
    await ops("POST", "/auth/demo-login", { userId: "usr_ops_1" });
    const reset = await ops("POST", "/api/ops/demo/reset");
    expect(reset.status).toBe(200);
    expect(count("SELECT COUNT(*) c FROM users WHERE id = ?", user.id)).toBe(0);
    expect(count("SELECT COUNT(*) c FROM onboarding_drafts")).toBe(0);
    expect((await c("GET", "/auth/me")).status).toBe(401); // the new rider's session is gone with the account
    expect((await ops("GET", "/api/ops/summary")).status).toBe(200);
  });
});

describe("search and location", () => {
  it("searches only public seeded places, never private homes", async () => {
    const { c } = await newRider("9000070005");
    const r = await c("GET", "/api/onboarding/places?q=maple");
    expect(r.json.places.length).toBeGreaterThan(0);
    for (const p of r.json.places) expect(p.locality).toBe("Maple Heights");
    const all = (await c("GET", "/api/onboarding/places?q=")).json.places;
    expect(all.some((p: any) => p.label === "Home")).toBe(false);
    const out = (await c("GET", "/api/onboarding/places?q=hillcrest")).json.places[0];
    expect(out.inServiceArea).toBe(false);
  });

  it("matches wildcard characters literally", async () => {
    const { c } = await newRider("9000070006");
    expect((await c("GET", "/api/onboarding/places?q=%25")).json.places).toHaveLength(0);
  });

  it("runs the service-area check on a pin", async () => {
    const { c } = await newRider("9000070007");
    const inside = (await c("POST", "/api/onboarding/locate", { lat: 12.9425, lng: 77.6185 })).json;
    expect(inside.inServiceArea).toBe(true);
    expect(inside.locality).toBe("Maple Heights");
    const outside = (await c("POST", "/api/onboarding/locate", { lat: 13.05, lng: 77.7 })).json;
    expect(outside.inServiceArea).toBe(false);
  });

  it("finds a company by name or HR code", async () => {
    const { c } = await newRider("9000070008");
    const byCode = (await c("GET", "/api/onboarding/organisations?type=company&q=bright26")).json.organisations;
    expect(byCode.map((o: any) => o.id)).toEqual(["org_company"]);
    const schools = (await c("GET", "/api/onboarding/organisations?type=school&q=public")).json.organisations;
    expect(schools.length).toBeGreaterThanOrEqual(2);
  });
});

describe("school path", () => {
  it("saves progress, quotes, and confirms into real records", async () => {
    const { c, user } = await newRider("9000071001");
    await c("POST", "/api/onboarding/start", { path: "school" });
    await saveAll(c, [[1, school1], [2, { place: place() }], [3, school3], [4, school4]], "school");

    // Resume: a fresh request sees the saved steps and the next step.
    const state = (await c("GET", "/api/onboarding/state")).json;
    expect(state.draft.step).toBe(5);
    expect(state.draft.data["1"].parentName).toBe("Test Parent");

    const quote = (await c("GET", "/api/onboarding/quote")).json;
    expect(quote.options).toHaveLength(4);
    const van = quote.options.find((o: any) => o.vehicle === "van" && o.mode === "pool").quote;
    const autoSolo = quote.options.find((o: any) => o.vehicle === "auto" && o.mode === "solo").quote;
    expect(van.basePaise).toBeLessThan(autoSolo.basePaise);
    expect(van.totalPaise).toBe(van.basePaise + van.taxPaise);

    await saveAll(c, [[5, school5]], "school");
    const done = await c("POST", "/api/onboarding/confirm", confirmBody);
    expect(done.status).toBe(200);

    // Everything exists, scoped to this family.
    const sub = handle.sqlite.prepare("SELECT * FROM subscriptions WHERE id = ?").get(done.json.subscriptionId) as any;
    expect(sub).toMatchObject({ plan: "school_return", state: "active", mode: "pool", vehicle_class: "van", outbound_start: "07:30", outbound_end: "07:45", return_start: "15:30", return_end: "15:45", monthly_price_paise: van.basePaise });
    expect(count("SELECT COUNT(*) c FROM guardians WHERE child_rider_id = ?", done.json.riderId)).toBe(2);
    expect(handle.sqlite.prepare("SELECT name, is_primary, priority FROM guardians WHERE child_rider_id = ? ORDER BY priority").all(done.json.riderId)).toEqual([
      { name: "Test Parent", is_primary: 1, priority: 1 },
      { name: "Grandma Test", is_primary: 0, priority: 2 },
    ]);
    expect((handle.sqlite.prepare("SELECT scope FROM consents WHERE subject_rider_id = ? ORDER BY scope").all(done.json.riderId) as any[]).map((r) => r.scope)).toEqual(["data_processing", "location_tracking", "pooling"]);
    const place1 = handle.sqlite.prepare("SELECT * FROM places WHERE owner_user_id = ?").get(user.id) as any;
    expect(place1).toMatchObject({ kind: "home", gate_note: "Blue gate", searchable: 0 });
    const invoice = handle.sqlite.prepare("SELECT * FROM invoices WHERE subscription_id = ?").get(done.json.subscriptionId) as any;
    expect(invoice).toMatchObject({ status: "paid", simulated: 1, amount_paise: van.basePaise, tax_paise: van.taxPaise });
    expect(handle.sqlite.prepare("SELECT status, simulated, amount_paise FROM payments").all().some((p: any) => p.status === "successful" && p.simulated === 1 && p.amount_paise === van.totalPaise)).toBe(true);
    expect(handle.sqlite.prepare("SELECT name, role FROM users WHERE id = ?").get(user.id)).toEqual({ name: "Test Parent", role: "parent" });

    // A retried confirm returns the same result and creates nothing twice.
    const again = await c("POST", "/api/onboarding/confirm", confirmBody);
    expect(again.json.subscriptionId).toBe(done.json.subscriptionId);
    expect(count("SELECT COUNT(*) c FROM subscriptions WHERE owner_user_id = ?", user.id)).toBe(1);

    // Confirming created the first trips straight away, so Today has a next ride. Holidays and weekends have none, with reasons.
    const today = (await c("GET", "/api/rider/today")).json;
    expect(today.riders).toHaveLength(1);
    expect(today.riders[0].next).toMatchObject({ serviceDate: "2026-12-01", direction: "outbound", state: "scheduled", windowStart: "07:30" });
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = ? AND state = 'scheduled'", done.json.subscriptionId)).toBeGreaterThan(5);
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = ? AND service_date = '2026-12-03'", done.json.subscriptionId)).toBe(0);
    const month = (await c("GET", "/api/rider/schedule?month=2026-12")).json;
    const days = Object.fromEntries(month.riders[0].days.map((d: any) => [d.date, d]));
    expect(days["2026-12-01"].kind).toBe("ride");
    expect(days["2026-12-03"].kind).toBe("holiday");
    expect(days["2026-12-05"].kind).toBe("off");
    expect((await c("GET", "/api/onboarding/state")).json.hasSubscription).toBe(true);
  });

  it("validates each step on the server and says what is wrong", async () => {
    const { c } = await newRider("9000071002");
    await c("POST", "/api/onboarding/start", { path: "school" });
    const tooYoung = await c("PUT", "/api/onboarding/draft", { path: "school", step: 1, data: { ...school1, child: { ...school1.child, age: 2 } } });
    expect(tooYoung.status).toBe(400);
    expect(tooYoung.json.error.details[0].path).toBe("child.age");
    const unknownSchool = await c("PUT", "/api/onboarding/draft", { path: "school", step: 1, data: { ...school1, child: { ...school1.child, schoolId: "org_company" } } });
    expect(unknownSchool.status).toBe(400);
    expect((await c("PUT", "/api/onboarding/draft", { path: "school", step: 3, data: school3 })).status).toBe(409); // out of order
    await saveAll(c, [[1, school1], [2, { place: place() }]], "school");
    const selfDrop = await c("PUT", "/api/onboarding/draft", { path: "school", step: 3, data: { guardians: [], handoverRule: "self_drop", selfDropConsent: true } });
    expect(selfDrop.status).toBe(400); // child is 9
    await saveAll(c, [[3, school3]], "school");
    expect((await c("PUT", "/api/onboarding/draft", { path: "school", step: 4, data: { ...school4, startDate: "2026-11-30" } })).status).toBe(400); // not tomorrow or later
    expect((await c("PUT", "/api/onboarding/draft", { path: "school", step: 4, data: { ...school4, returnTime: "07:00" } })).status).toBe(400);
    expect((await c("PUT", "/api/onboarding/draft", { path: "school", step: 4, data: { ...school4, weekdays: [] } })).status).toBe(400);
    await saveAll(c, [[4, school4]], "school");
    expect((await c("PUT", "/api/onboarding/draft", { path: "school", step: 5, data: { vehicle: "van", mode: "pool" } })).status).toBe(400); // pool without consent
  });

  it("will not confirm without tracking consent, or before every step is saved", async () => {
    const { c } = await newRider("9000071003");
    await c("POST", "/api/onboarding/start", { path: "school" });
    await saveAll(c, [[1, school1], [2, { place: place() }]], "school");
    expect((await c("POST", "/api/onboarding/confirm", { ...confirmBody, trackingConsent: false })).status).toBe(400);
    expect((await c("POST", "/api/onboarding/confirm", confirmBody)).status).toBe(409);
    expect(count("SELECT COUNT(*) c FROM subscriptions WHERE owner_user_id IN (SELECT id FROM users WHERE phone = '+919000071003')")).toBe(0);
  });

  it("sends an out-of-area address to the waitlist instead of a plan", async () => {
    const { c, user } = await newRider("9000071004");
    await c("POST", "/api/onboarding/start", { path: "school" });
    await saveAll(c, [[1, school1]], "school");
    const out = await c("PUT", "/api/onboarding/draft", { path: "school", step: 2, data: { place: place({ label: "Hillcrest Layout main road", address: "Hillcrest Layout", locality: "Hillcrest Layout", lat: 12.978, lng: 77.63 }) } });
    expect(out.status).toBe(422);
    expect(out.json.error.code).toBe("out_of_area");
    const wl = await c("POST", "/api/onboarding/waitlist", { reason: "out_of_area", place: { address: "Hillcrest Layout", lat: 12.978, lng: 77.63 } });
    expect(wl.status).toBe(200);
    expect(handle.sqlite.prepare("SELECT reason, status, address FROM waitlist_entries WHERE user_id = ?").get(user.id)).toEqual({ reason: "out_of_area", status: "waiting", address: "Hillcrest Layout" });
    // The draft stays open so the user can try another address without losing step 1.
    const state = (await c("GET", "/api/onboarding/state")).json;
    expect(state.draft.status).toBe("in_progress");
    expect(state.draft.data["1"].parentName).toBe("Test Parent");
  });

  it("records a request for a school that is not listed without closing the draft", async () => {
    const { c, user } = await newRider("9000071005");
    await c("POST", "/api/onboarding/start", { path: "school" });
    expect((await c("POST", "/api/onboarding/waitlist", { reason: "school_not_listed", note: "Hilltop School" })).status).toBe(200);
    expect(handle.sqlite.prepare("SELECT note FROM waitlist_entries WHERE user_id = ?").get(user.id)).toEqual({ note: "Hilltop School" });
    expect((await c("GET", "/api/onboarding/state")).json.draft.status).toBe("in_progress");
  });
});

describe("work path", () => {
  const work1 = { name: "Work Person", age: 30, locality: "Orchard Enclave" };
  const orchard = place({ label: "Orchard Enclave main gate", address: "Main Road, Orchard Enclave", locality: "Orchard Enclave", lat: 12.9472, lng: 77.6253, seededPlaceId: "sp_orchard_gate" });
  const work3 = { organisationId: "org_company", via: "code" };
  const work4 = { scheduleSource: "hr_roster", shiftType: "night", weekdays: [] };
  const work5 = { outboundTime: "21:00", returnEnabled: true, returnTime: "06:15", startDate: "2026-12-01", endDate: null, vehicle: "car", mode: "solo", safetyContact: { name: "Friend Test", phone: "90000 66666" } };

  it("creates an adult rider with a safety contact and a roster-driven plan", async () => {
    const { c, user } = await newRider("9000072001");
    await c("POST", "/api/onboarding/start", { path: "work" });
    await saveAll(c, [[1, work1], [2, { place: orchard }], [3, work3], [4, work4], [5, work5]], "work");
    const quote = (await c("GET", "/api/onboarding/quote")).json;
    expect(quote.options).toHaveLength(6); // auto, van, car x solo, pool
    expect(quote.selected).toEqual({ vehicle: "car", mode: "solo" });
    const done = await c("POST", "/api/onboarding/confirm", confirmBody);
    expect(done.status).toBe(200);

    const sub = handle.sqlite.prepare("SELECT * FROM subscriptions WHERE id = ?").get(done.json.subscriptionId) as any;
    expect(sub).toMatchObject({ plan: "corporate_roster", schedule_source: "hr_roster", shift_type: "night", vehicle_class: "car", mode: "solo" });
    expect(handle.sqlite.prepare("SELECT user_id, kind, age, organisation_id FROM riders WHERE id = ?").get(done.json.riderId)).toEqual({ user_id: user.id, kind: "adult", age: 30, organisation_id: "org_company" });
    expect(handle.sqlite.prepare("SELECT name, phone FROM safety_contacts WHERE rider_id = ?").get(done.json.riderId)).toEqual({ name: "Friend Test", phone: "+919000066666" });
    expect(handle.sqlite.prepare("SELECT role FROM users WHERE id = ?").get(user.id)).toEqual({ role: "adult" });

    // The HR roster has not arrived, so no trips exist and every upcoming day explains why.
    expect(count("SELECT COUNT(*) c FROM trips WHERE subscription_id = ?", done.json.subscriptionId)).toBe(0);
    const month = (await c("GET", "/api/rider/schedule?month=2026-12")).json;
    const upcoming = month.riders[0].days.filter((d: any) => d.date >= "2026-12-01");
    expect(upcoming.every((d: any) => d.kind === "awaiting_roster")).toBe(true);
    expect(handle.sqlite.prepare("SELECT DISTINCT code FROM schedule_exclusions WHERE subscription_id = ?").all(done.json.subscriptionId)).toEqual([{ code: "awaiting_roster" }]);
  });

  it("enforces adult age and company-only employers", async () => {
    const { c } = await newRider("9000072002");
    await c("POST", "/api/onboarding/start", { path: "work" });
    expect((await c("PUT", "/api/onboarding/draft", { path: "work", step: 1, data: { ...work1, age: 17 } })).status).toBe(400);
    await saveAll(c, [[1, work1], [2, { place: orchard }]], "work");
    expect((await c("PUT", "/api/onboarding/draft", { path: "work", step: 3, data: { organisationId: "org_school", via: "list" } })).status).toBe(400);
    await saveAll(c, [[3, work3]], "work");
    expect((await c("PUT", "/api/onboarding/draft", { path: "work", step: 4, data: { scheduleSource: "fixed", shiftType: "day", weekdays: [] } })).status).toBe(400);
  });

  it("prices a fixed weekly pattern from the days chosen", async () => {
    const { c } = await newRider("9000072003");
    await c("POST", "/api/onboarding/start", { path: "work" });
    const fixed = (days: number[]) => ({ scheduleSource: "fixed", shiftType: "day", weekdays: days });
    const sched = { ...work5, vehicle: "auto", mode: "solo", safetyContact: undefined, outboundTime: "08:15", returnTime: "18:15" };
    await saveAll(c, [[1, work1], [2, { place: orchard }], [3, work3], [4, fixed([1, 2, 3, 4, 5])], [5, sched]], "work");
    const five = (await c("GET", "/api/onboarding/quote")).json.options.find((o: any) => o.vehicle === "auto" && o.mode === "solo").quote;
    await saveAll(c, [[4, fixed([1, 2, 3])]], "work");
    const three = (await c("GET", "/api/onboarding/quote")).json.options.find((o: any) => o.vehicle === "auto" && o.mode === "solo").quote;
    expect(three.tripsPerMonth).toBeLessThan(five.tripsPerMonth);
    expect(three.basePaise).toBeLessThan(five.basePaise);
  });
});
