import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { openDatabase, runMigrations, type DbHandle } from "./db/client.js";
import { resetAndSeed } from "./db/reset.js";

const migrations = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../drizzle");

export interface TestServer {
  handle: DbHandle;
  server: Server;
  base: string;
  reseed: () => void;
}

/** An in-memory database, migrated and seeded, behind the real Express app on a random port. */
export async function startTestServer(): Promise<TestServer> {
  const handle = openDatabase(":memory:");
  runMigrations(handle, migrations);
  resetAndSeed(handle);
  const server = createServer(createApp(handle));
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  return { handle, server, base, reseed: () => resetAndSeed(handle) };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Api = (method: string, url: string, body?: unknown) => Promise<{ status: number; json: any }>;

/** A tiny client that keeps the session cookie between calls. */
export function makeClient(base: string): Api {
  let cookie = "";
  return async (method, url, body) => {
    const res = await fetch(base + url, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return { status: res.status, json: await res.json().catch(() => null) };
  };
}

export async function signInAs(base: string, userId: string): Promise<Api> {
  const c = makeClient(base);
  const r = await c("POST", "/auth/demo-login", { userId });
  if (r.status !== 200) throw new Error(`demo login failed for ${userId}: ${r.status}`);
  return c;
}
