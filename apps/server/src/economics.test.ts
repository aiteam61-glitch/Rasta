/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_ECONOMICS } from "@rasta/shared";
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
async function planned() {
  expect((await ops("POST", "/api/ops/planner/run?date=2026-11-30")).status).toBe(200);
  return (await ops("GET", "/api/ops/economics")).json;
}
const put = (a: unknown) => ops("PUT", "/api/ops/economics/assumptions", a);

describe("route economics", () => {
  it("shows, for each route, riders, seats, revenue, payout, operations cost, contribution, margin and break-even riders, labelled Illustrative", async () => {
    const e = await planned();
    expect(e.label).toBe("Illustrative");
    expect(e.date).toBe("2026-11-30");
    expect(e.routes.length).toBeGreaterThan(10);
    for (const r of e.routes) {
      expect(r).toEqual(expect.objectContaining({
        routeId: expect.any(String), riders: expect.any(Number), seats: expect.any(Number), revenuePaise: expect.any(Number), driverPayoutPaise: expect.any(Number),
        operationsCostPaise: expect.any(Number), contributionPaise: expect.any(Number), breakEvenRiders: expect.any(Number), targetRiders: expect.any(Number), status: expect.any(String),
      }));
      expect(r.contributionPaise).toBe(r.revenuePaise - r.driverPayoutPaise - r.operationsCostPaise);
      expect(r.riders).toBe(r.riderNames.length);
      expect(r.riders).toBeLessThanOrEqual(r.seats);
      expect(r.marginPercent).toBe(Math.round((r.contributionPaise / r.revenuePaise) * 1000) / 10);
    }
    // Totals add up.
    const sum = (k: string) => e.routes.reduce((n: number, r: any) => n + r[k], 0);
    expect(e.totals).toMatchObject({ routes: e.routes.length, revenuePaise: sum("revenuePaise"), driverPayoutPaise: sum("driverPayoutPaise"), operationsCostPaise: sum("operationsCostPaise"), contributionPaise: sum("contributionPaise") });
    expect(e.totals.viable + e.totals.belowMargin + e.totals.loss).toBe(e.routes.length);
    // The seeded schedule gives routes in each state, so the screen has something to explain.
    expect(new Set(e.routes.map((r: any) => r.status))).toEqual(new Set(["viable", "below_margin", "loss"]));
    expect(e.notes.join(" ")).toMatch(/Illustrative/);
    expect(e.notes.join(" ")).toMatch(/not validated business performance/);
  });

  it("a route's revenue is its riders' monthly prices, split across the two directions", async () => {
    const e = await planned();
    const rao = e.routes.find((r: any) => r.riderNames.includes("Aarav Rao") && r.direction === "outbound");
    expect(rao.riderNames).toEqual(["Aarav Rao", "Anika Rao"]);
    expect(rao.revenuePaise).toBe(300_000); // two riders at ₹3,000 a month, half to each direction
    const van = e.routes.find((r: any) => r.riderNames.includes("Kabir Menon") && r.direction === "outbound");
    expect(van).toMatchObject({ riders: 3, seats: 6, revenuePaise: 360_000, vehicleType: "van" });
    expect(van.occupancyPercent).toBe(50);
  });

  it("break-even riders is the fewest at this route's average revenue per rider whose contribution reaches zero", async () => {
    const e = await planned();
    for (const r of e.routes) {
      const a = DEFAULT_ECONOMICS;
      const linked = (a.paymentFeePercent + a.expectedCreditsPercent + a.standbyOverheadPercent) / 100;
      const fixed = r.driverPayoutPaise + r.operationsCostPaise - r.costBreakdown.revenueLinkedPaise;
      const perRider = r.avgRevenuePerRiderPaise * (1 - linked);
      expect(r.breakEvenRiders * perRider).toBeGreaterThanOrEqual(fixed - r.breakEvenRiders); // enough
      if (r.breakEvenRiders > 1) expect((r.breakEvenRiders - 1) * perRider).toBeLessThan(fixed + r.breakEvenRiders); // and not one fewer
    }
  });

  it("only shows routes that exist: another date is empty, and a bad date is refused", async () => {
    await planned();
    expect((await ops("GET", "/api/ops/economics?date=2026-12-05")).json.routes).toEqual([]);
    expect((await ops("GET", "/api/ops/economics?date=tomorrow")).status).toBe(400);
  });

  it("leaves out cancelled routes", async () => {
    await planned();
    ts.handle.sqlite.prepare("UPDATE route_plans SET status = 'cancelled' WHERE id = (SELECT id FROM route_plans LIMIT 1)").run();
    const before = (await planned()).routes.length;
    expect(before).toBe(count("SELECT COUNT(*) c FROM route_plans WHERE status <> 'cancelled' AND service_date = '2026-11-30'"));
  });

  it("is for operations only", async () => {
    for (const who of ["usr_parent_rao", "usr_drv_1"]) {
      const api = await signInAs(ts.base, who);
      expect((await api("GET", "/api/ops/economics")).status, who).toBe(403);
      expect((await api("PUT", "/api/ops/economics/assumptions", DEFAULT_ECONOMICS)).status, who).toBe(403);
      expect((await api("POST", "/api/ops/economics/assumptions/reset")).status, who).toBe(403);
    }
    expect((await makeClient(ts.base)("GET", "/api/ops/economics")).status).toBe(401);
  });
});

describe("editable assumptions", () => {
  it("changing an assumption changes every route's numbers, and is saved and audited", async () => {
    const before = await planned();
    expect(before.assumptionsUpdatedAt).toBeNull();
    const dearer = { ...DEFAULT_ECONOMICS, driverPayoutPerRunPaise: { ...DEFAULT_ECONOMICS.driverPayoutPerRunPaise, auto: 12_000 } };
    const saved = await put(dearer);
    expect(saved.status).toBe(200);
    expect(saved.json.assumptions.driverPayoutPerRunPaise.auto).toBe(12_000);

    const after = (await ops("GET", "/api/ops/economics")).json;
    expect(after.assumptions.driverPayoutPerRunPaise.auto).toBe(12_000);
    expect(after.assumptionsUpdatedAt).toBeTruthy();
    const pick = (e: any, type: string) => e.routes.filter((r: any) => r.vehicleType === type);
    for (const [b, a] of pick(before, "auto").map((r: any, i: number) => [r, pick(after, "auto")[i]])) {
      expect(a.driverPayoutPaise).toBeGreaterThan(b.driverPayoutPaise);
      expect(a.contributionPaise).toBeLessThan(b.contributionPaise);
    }
    // Vans were not touched.
    expect(pick(after, "van").map((r: any) => r.driverPayoutPaise)).toEqual(pick(before, "van").map((r: any) => r.driverPayoutPaise));
    expect(after.defaults).toEqual(DEFAULT_ECONOMICS); // the defaults stay available to compare
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'settings.economics'")).toBe(1);
  });

  it("raising the required margin lowers what counts as viable and raises the riders a route needs", async () => {
    const before = await planned();
    await put({ ...DEFAULT_ECONOMICS, requiredMarginPercent: 40 });
    const after = (await ops("GET", "/api/ops/economics")).json;
    expect(after.totals.viable).toBeLessThan(before.totals.viable);
    const same = (r: any) => before.routes.find((b: any) => b.routeId === r.routeId);
    expect(after.routes.every((r: any) => r.targetRiders >= same(r).targetRiders)).toBe(true);
    expect(after.routes.some((r: any) => r.targetRiders > same(r).targetRiders)).toBe(true);
  });

  it("reset restores the illustrative defaults", async () => {
    await put({ ...DEFAULT_ECONOMICS, supportPerRunPaise: 5_000 });
    expect((await ops("GET", "/api/ops/economics")).json.assumptions.supportPerRunPaise).toBe(5_000);
    const r = await ops("POST", "/api/ops/economics/assumptions/reset");
    expect(r.json.assumptions).toEqual(DEFAULT_ECONOMICS);
    expect((await ops("GET", "/api/ops/economics")).json.assumptions).toEqual(DEFAULT_ECONOMICS);
  });

  it("refuses assumptions that make no sense, naming the field", async () => {
    const bad = await put({ ...DEFAULT_ECONOMICS, driverPayoutPerKmPaise: -5 });
    expect(bad.status).toBe(400);
    expect(bad.json.error.details.some((d: any) => d.path === "driverPayoutPerKmPaise")).toBe(true);
    expect((await put({ ...DEFAULT_ECONOMICS, paymentFeePercent: 130 })).status).toBe(400);
    expect((await put({ ...DEFAULT_ECONOMICS, requiredMarginPercent: 95 })).status).toBe(400); // no route could ever qualify
    expect((await put({ ...DEFAULT_ECONOMICS, waitlistVehicle: "bus" })).status).toBe(400);
    expect((await put({ driverPayoutPerKmPaise: 100 })).status).toBe(400); // partial documents are not accepted
    expect((await put("hello")).status).toBe(400);
    expect((await ops("GET", "/api/ops/economics")).json.assumptions).toEqual(DEFAULT_ECONOMICS); // nothing was saved
    expect(count("SELECT COUNT(*) c FROM app_settings")).toBe(0);
  });
});

describe("the waitlist area just below its opening threshold", () => {
  const area = async () => (await ops("GET", "/api/ops/economics")).json.waitlist.find((w: any) => w.label === "Greenfield Layout");

  it("shows the seeded area one rider short of what a route needs, with the reasoning", async () => {
    const w = await area();
    expect(w).toMatchObject({ waiting: 3, threshold: 4, shortfall: 1, status: "just_below", path: "school", vehicle: "van", seats: 6 });
    expect(w.statusLabel).toBe("Just below the threshold: 1 more rider would reach it");
    expect(w.destinationLabel).toContain("Sunrise Public School");
    expect(w.atThreshold.riders).toBe(4);
    expect(w.atThreshold.marginPercent).toBeGreaterThanOrEqual(DEFAULT_ECONOMICS.requiredMarginPercent - 0.1);
    expect(w.now.marginPercent).toBeLessThan(DEFAULT_ECONOMICS.requiredMarginPercent); // with today's three, it is under
    expect(w.now.status).not.toBe("viable");
    expect(w.avgRevenuePerRiderPaise).toBeGreaterThan(0);
    expect(w.roadKm).toBeGreaterThan(3); // outside the pilot area
  });

  it("lists the people in the order they will be considered, and never promises a seat or a date", async () => {
    const w = await area();
    expect(w.entries.map((e: any) => e.id)).toEqual(["wl_seed_1", "wl_seed_2", "wl_seed_3"]);
    expect(w.entries.map((e: any) => e.createdAt)).toEqual([...w.entries.map((e: any) => e.createdAt)].sort());
    expect(w.entries.every((e: any) => e.status === "waiting")).toBe(true);
    expect(w.caveat).toMatch(/not a seat and not a start date/);
    expect(JSON.stringify(w)).not.toMatch(/guarantee|confirmed seat/i);
  });

  it("flips to 'meets threshold' when one more person joins, and shows it first", async () => {
    ts.handle.sqlite.prepare("INSERT INTO users (id, phone, name, role, organisation_id, active, created_at) VALUES ('usr_wait_4', '+919000040004', 'Late Joiner', 'parent', NULL, 1, '2026-11-20T00:00:00.000Z')").run();
    ts.handle.sqlite.prepare("INSERT INTO waitlist_entries (id, user_id, reason, path, note, address, lat, lng, requested, status, created_at) VALUES ('wl_4', 'usr_wait_4', 'out_of_area', 'school', NULL, '3, Greenfield Cross, Greenfield Layout', 12.9769, 77.6199, '{}', 'waiting', '2026-11-20T06:00:00.000Z')").run();
    const w = await area();
    expect(w).toMatchObject({ waiting: 4, threshold: 4, shortfall: 0, status: "meets_threshold" });
    expect(w.statusLabel).toContain("Meets the opening threshold");
    expect((await ops("GET", "/api/ops/economics")).json.waitlist[0].label).toBe("Greenfield Layout");
    expect(w.entries.map((e: any) => e.id)).toEqual(["wl_seed_1", "wl_seed_2", "wl_seed_3", "wl_4"]);
  });

  it("people who have been offered or have expired no longer count", async () => {
    ts.handle.sqlite.prepare("UPDATE waitlist_entries SET status = 'expired' WHERE id = 'wl_seed_1'").run();
    expect(await area()).toMatchObject({ waiting: 2, shortfall: 2, status: "building" });
  });

  it("moves with the assumptions: a higher margin needs more riders, and an impossible one cannot fit the vehicle", async () => {
    await put({ ...DEFAULT_ECONOMICS, requiredMarginPercent: 30 });
    const higher = await area();
    expect(higher.threshold).toBeGreaterThan(4);
    expect(higher.status).not.toBe("meets_threshold");
    await put({ ...DEFAULT_ECONOMICS, requiredMarginPercent: 85 });
    const impossible = await area();
    expect(impossible.status).toBe("cannot_fit");
    expect(impossible.statusLabel).toContain("Cannot open as modelled");
    // A bigger vehicle is not the answer here either, but a cheaper one changes the threshold.
    await put({ ...DEFAULT_ECONOMICS, waitlistVehicle: "auto" });
    const auto = await area();
    expect(auto).toMatchObject({ vehicle: "auto", seats: 3 });
  });

  it("separates school and work demand, and ignores requests with no location", async () => {
    ts.handle.sqlite.prepare("INSERT INTO users (id, phone, name, role, organisation_id, active, created_at) VALUES ('usr_w5', '+919000040005', 'Work Seeker', 'adult', NULL, 1, '2026-11-20T00:00:00.000Z')").run();
    ts.handle.sqlite.prepare("INSERT INTO waitlist_entries (id, user_id, reason, path, note, address, lat, lng, requested, status, created_at) VALUES ('wl_w', 'usr_w5', 'employer_not_listed', 'work', NULL, 'Somewhere, Greenfield Layout', 12.9769, 77.6199, '{}', 'waiting', '2026-11-21T06:00:00.000Z')").run();
    ts.handle.sqlite.prepare("INSERT INTO waitlist_entries (id, user_id, reason, path, note, address, lat, lng, requested, status, created_at) VALUES ('wl_nowhere', 'usr_w5', 'out_of_area', 'school', NULL, NULL, NULL, NULL, '{}', 'waiting', '2026-11-21T07:00:00.000Z')").run();
    const all = (await ops("GET", "/api/ops/economics")).json.waitlist;
    expect(all.filter((w: any) => w.label === "Greenfield Layout").map((w: any) => [w.path, w.waiting]).sort()).toEqual([["school", 3], ["work", 1]]);
    expect(JSON.stringify(all)).not.toContain("wl_nowhere");
  });
});
