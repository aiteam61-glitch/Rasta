import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEMO_OTP_CODE } from "@rasta/shared";
import { createApp } from "./app.js";
import { openDatabase, runMigrations, type DbHandle } from "./db/client.js";
import { resetAndSeed } from "./db/reset.js";
import { tableCounts } from "./db/summary.js";
import { tripEvents } from "./db/schema.js";
import { driverEligibility } from "./services/eligibility.js";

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

/** Tiny client that keeps the session cookie between calls. */
function client() {
  let cookie = "";
  return async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, {
      method,
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return { status: res.status, json: (await res.json().catch(() => null)) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
}
async function signInAs(userId: string) {
  const c = client();
  const r = await c("POST", "/auth/demo-login", { userId });
  expect(r.status).toBe(200);
  return c;
}
const counts = () => Object.fromEntries(tableCounts(handle.sqlite).map((t) => [t.table, t.rows]));
const count = (sql: string) => (handle.sqlite.prepare(sql).get() as { c: number }).c;

describe("seed data", () => {
  it("matches the requested scenario", () => {
    expect(count("SELECT COUNT(*) c FROM drivers")).toBe(6);
    expect(count("SELECT COUNT(*) c FROM vehicles WHERE type='auto'")).toBe(2);
    expect(count("SELECT COUNT(*) c FROM vehicles WHERE type='van'")).toBe(3);
    expect(count("SELECT COUNT(*) c FROM drivers WHERE is_standby=1")).toBe(1);
    expect(count("SELECT COUNT(*) c FROM children")).toBe(8);
    expect(count("SELECT COUNT(DISTINCT family_key) c FROM children")).toBe(6); // two sibling pairs
    expect(count("SELECT COUNT(*) c FROM subscriptions s JOIN children c ON c.rider_id=s.rider_id WHERE s.mode='pool'")).toBe(3);
    expect(count("SELECT COUNT(*) c FROM riders WHERE kind='adult'")).toBe(7);
    expect(count("SELECT COUNT(DISTINCT locality) c FROM places WHERE kind='home'")).toBe(4);
    const types = handle.sqlite.prepare("SELECT type FROM calendar_entries WHERE organisation_id='org_school' ORDER BY type").all() as { type: string }[];
    expect(types.map((t) => t.type)).toEqual(["exam", "half_day", "holiday"]);
    const shifts = handle.sqlite.prepare("SELECT DISTINCT shift FROM rosters ORDER BY shift").all() as { shift: string }[];
    expect(shifts.map((s) => s.shift)).toEqual(["day", "evening", "leave", "night", "weekly_off"]);
    expect(count("SELECT COUNT(*) c FROM trips WHERE state='completed'")).toBeGreaterThan(100);
  });

  it("marks exactly one driver ineligible, because the licence expired", () => {
    const results = [1, 2, 3, 4, 5, 6].map((n) => driverEligibility(handle.db, `drv_${n}`));
    expect(results.filter((r) => !r.eligible)).toHaveLength(1);
    expect(results[4]!.reasons.join(" ")).toMatch(/licence expired on 2026-11-29/);
  });

  it("is deterministic: reseeding yields identical rows", () => {
    const dump = () =>
      JSON.stringify(
        tableCounts(handle.sqlite)
          .filter((t) => t.table !== "sessions")
          .map((t) => handle.sqlite.prepare(`SELECT * FROM "${t.table}" ORDER BY 1`).all()),
      );
    const before = dump();
    resetAndSeed(handle);
    expect(dump()).toBe(before);
  });

  it("rejects a duplicate idempotency key on trip events", () => {
    const row = handle.sqlite.prepare("SELECT trip_id, idempotency_key FROM trip_events LIMIT 1").get() as { trip_id: string; idempotency_key: string };
    expect(() =>
      handle.db.insert(tripEvents).values({ id: "ev_dupe", tripId: row.trip_id, type: "boarded", idempotencyKey: row.idempotency_key, createdAt: "2026-11-30T00:00:00.000Z" }).run(),
    ).toThrow(/UNIQUE/);
  });
});

describe("demo sign-in", () => {
  it("accepts the fixed demo code and issues an httpOnly session cookie", async () => {
    const c = client();
    const bad = await c("POST", "/auth/verify", { phone: "9000010001", code: "000000" });
    expect(bad.status).toBe(401);
    const res = await fetch(`${base}/auth/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: "+91 90000 10001", code: DEMO_OTP_CODE }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(res.headers.get("set-cookie")).not.toContain(DEMO_OTP_CODE);
  });

  it("returns the signed-in user, and logout ends the session", async () => {
    const c = await signInAs("usr_parent_rao");
    expect((await c("GET", "/auth/me")).json.user.name).toBe("Sunita Rao");
    await c("POST", "/auth/logout");
    expect((await c("GET", "/auth/me")).status).toBe(401);
  });

  it("rate limits the code endpoint", async () => {
    const c = client();
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await c("POST", "/auth/request-code", { phone: "9000099999" })).status);
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
    expect(statuses.slice(5)).toEqual([429, 429]);
  });

  it("lists seeded users for the role switcher", async () => {
    const r = await client()("GET", "/auth/demo-users");
    expect(r.json.users).toHaveLength(25); // includes three waitlisted parents (the demand edge case)
    expect(r.json.users.find((u: { name: string }) => u.name === "Meera Joshi").note).toMatch(/waitlist/);
    const night = r.json.users.find((u: { name: string }) => u.name === "Pooja Reddy");
    expect(night.note).toMatch(/Night shift/);
  });
});

describe("backend role and relationship enforcement", () => {
  it("returns 401 when signed out", async () => {
    for (const url of ["/api/rider/me", "/api/driver/me", "/api/ops/summary"]) expect((await client()("GET", url)).status).toBe(401);
  });

  it("returns 403 when the role is wrong", async () => {
    const parent = await signInAs("usr_parent_rao");
    expect((await parent("GET", "/api/ops/summary")).status).toBe(403);
    expect((await parent("GET", "/api/driver/me")).status).toBe(403);
    const driver = await signInAs("usr_drv_1");
    expect((await driver("GET", "/api/rider/me")).status).toBe(403);
    const school = await signInAs("usr_school_admin");
    expect((await school("GET", "/api/ops/summary")).status).toBe(403);
  });

  it("scopes a parent to their own children only", async () => {
    const rao = (await (await signInAs("usr_parent_rao"))("GET", "/api/rider/me")).json;
    expect(rao.riders.map((r: { name: string }) => r.name).sort()).toEqual(["Aarav Rao", "Anika Rao"]);
    const iyer = (await (await signInAs("usr_parent_iyer"))("GET", "/api/rider/me")).json;
    expect(iyer.riders.map((r: { name: string }) => r.name)).toEqual(["Myra Iyer"]);
    const adult = (await (await signInAs("usr_emp_4"))("GET", "/api/rider/me")).json;
    expect(adult.riders.map((r: { name: string }) => r.name)).toEqual(["Pooja Reddy"]);
  });

  it("shows a driver only their own record, with eligibility", async () => {
    const ok = (await (await signInAs("usr_drv_1"))("GET", "/api/driver/me")).json;
    expect(ok.driver.eligibility.eligible).toBe(true);
    const lapsed = (await (await signInAs("usr_drv_5"))("GET", "/api/driver/me")).json;
    expect(lapsed.driver.eligibility.eligible).toBe(false);
  });
});

describe("reset endpoint", () => {
  it("is ops-only and restores seeded data while keeping the session", async () => {
    const parent = await signInAs("usr_parent_rao");
    expect((await parent("POST", "/api/ops/demo/reset")).status).toBe(403);

    // Simulate a messed-up database, then prove the endpoint restores it.
    handle.sqlite.pragma("foreign_keys = OFF");
    handle.sqlite.prepare("DELETE FROM guardians").run();
    handle.sqlite.pragma("foreign_keys = ON");
    expect(counts().guardians).toBe(0);

    const ops = await signInAs("usr_ops_1");
    const reset = await ops("POST", "/api/ops/demo/reset");
    expect(reset.status).toBe(200);
    expect(counts().guardians).toBe(14);
    expect((await ops("GET", "/api/ops/summary")).status).toBe(200); // same session still valid
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action='demo.reset'")).toBe(1);
  });
});
