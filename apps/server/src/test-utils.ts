import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { io, type Socket } from "socket.io-client";
import { SOCKET_EVENTS, type LocationMessage } from "@rasta/shared";
import { createApp } from "./app.js";
import { openDatabase, runMigrations, type DbHandle } from "./db/client.js";
import { resetAndSeed } from "./db/reset.js";
import { attachLive, type LiveGateway } from "./modules/tracking/gateway.js";
import { createLiveBus, type LiveBus } from "./modules/tracking/live-bus.js";

const migrations = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../drizzle");

export interface TestServer {
  handle: DbHandle;
  server: Server;
  base: string;
  bus: LiveBus;
  live: LiveGateway;
  reseed: () => void;
}

/** An in-memory database, migrated and seeded, behind the real Express app and Socket.IO gateway on a random port. */
export async function startTestServer(): Promise<TestServer> {
  const handle = openDatabase(":memory:");
  runMigrations(handle, migrations);
  resetAndSeed(handle);
  const bus = createLiveBus();
  const server = createServer(createApp(handle, bus));
  // The stale sweep is driven by hand in tests (live.sweep(time)), so the timer is set far apart.
  const live = attachLive(server, handle, bus, { sweepEveryMs: 3_600_000 });
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://localhost:${(server.address() as AddressInfo).port}`;
  return { handle, server, base, bus, live, reseed: () => resetAndSeed(handle) };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Api = ((method: string, url: string, body?: unknown) => Promise<{ status: number; json: any }>) & { cookie: () => string };

/** A tiny client that keeps the session cookie between calls. */
export function makeClient(base: string): Api {
  let cookie = "";
  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return Object.assign(call, { cookie: () => cookie });
}

export async function signInAs(base: string, userId: string): Promise<Api> {
  const c = makeClient(base);
  const r = await c("POST", "/auth/demo-login", { userId });
  if (r.status !== 200) throw new Error(`demo login failed for ${userId}: ${r.status}`);
  return c;
}

export interface TestSocket {
  socket: Socket;
  /** Every event this socket has received, in order. */
  log: { event: string; payload: any }[];
  events: (name: string) => any[];
  sendLocation: (msg: Partial<LocationMessage> & { lat: number; lng: number }) => Promise<any>;
  /** Waits briefly, then reports whether anything else arrived: used to prove a socket was NOT sent something. */
  settle: (ms?: number) => Promise<void>;
  close: () => void;
}

/** Connects a socket the way the apps do: with the session cookie. Rejects when the server refuses the connection. */
export function connectSocket(base: string, cookie: string): Promise<TestSocket> {
  return new Promise((resolve, reject) => {
    const socket = io(base, { extraHeaders: cookie ? { cookie } : {}, transports: ["websocket"], reconnection: false, forceNew: true });
    const log: TestSocket["log"] = [];
    socket.onAny((event, payload) => log.push({ event, payload }));
    socket.once("connect_error", (e) => {
      socket.close();
      reject(e);
    });
    socket.once("connect", () =>
      resolve({
        socket,
        log,
        events: (name) => log.filter((l) => l.event === name).map((l) => l.payload),
        sendLocation: (msg) => new Promise((res) => socket.timeout(5000).emit(SOCKET_EVENTS.driverLocation, { source: "device", ...msg }, (err: Error | null, ack: unknown) => res(err ? { ok: false, code: "timeout" } : ack))),
        settle: (ms = 250) => new Promise((r) => setTimeout(r, ms)),
        close: () => socket.close(),
      }),
    );
  });
}
