import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "./config.js";
import { startTestServer, type TestServer } from "./test-utils.js";

/** One address hosts everything: the server serves the built web app, falls back to it for client-side pages, and still answers the API. */
let ts: TestServer;
let dir: string;
const before = config.webDist;
beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "rasta-web-"));
  mkdirSync(path.join(dir, "assets"));
  writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>Rasta test app</title><div id=root></div>");
  writeFileSync(path.join(dir, "assets", "app-abc123.js"), "console.log('hi')");
  config.webDist = dir; // read when the app is created
  ts = await startTestServer();
});
afterAll(() => {
  ts.live.close();
  config.webDist = before;
  rmSync(dir, { recursive: true, force: true });
});

describe("serving the built web app", () => {
  it("serves the app at the root and for client-side routes, so a reload on /rider/today works", async () => {
    for (const p of ["/", "/rider/today", "/ops/economics", "/demo/sms", "/rider/trip/trip_x_2026-11-30_o"]) {
      const r = await fetch(ts.base + p);
      expect(r.status, p).toBe(200);
      expect(r.headers.get("content-type")).toContain("text/html");
      expect(await r.text()).toContain("Rasta test app");
    }
  });

  it("caches fingerprinted assets for a year, and never caches the page itself", async () => {
    const asset = await fetch(`${ts.base}/assets/app-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect((await fetch(`${ts.base}/rider/today`)).headers.get("cache-control")).toBe("no-cache");
  });

  it("never answers the API, auth, health or socket paths with a page", async () => {
    const health = await fetch(`${ts.base}/health`);
    expect(health.headers.get("content-type")).toContain("application/json");
    for (const p of ["/api/does-not-exist", "/auth/does-not-exist"]) {
      const r = await fetch(ts.base + p);
      expect(r.headers.get("content-type"), p).toContain("application/json");
      expect(r.status === 401 || r.status === 404, p).toBe(true);
    }
    // A missing asset is a plain 404 from the fallback rule's point of view only for non-file paths, but API paths must stay JSON.
    expect((await fetch(`${ts.base}/api`)).headers.get("content-type")).toContain("application/json");
  });

  it("accepts sign-in from its own address, and still refuses a foreign origin", async () => {
    const body = JSON.stringify({ userId: "usr_parent_rao" });
    const headers = { "content-type": "application/json" };
    const own = await fetch(`${ts.base}/auth/demo-login`, { method: "POST", headers: { ...headers, origin: ts.base }, body });
    expect(own.status).toBe(200);
    const foreign = await fetch(`${ts.base}/auth/demo-login`, { method: "POST", headers: { ...headers, origin: "https://evil.example" }, body });
    expect(foreign.status).toBe(403);
  });
});
