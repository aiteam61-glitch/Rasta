import type { Server as HttpServer } from "node:http";
import type { Request } from "express";
import { Server } from "socket.io";
import { SOCKET_EVENTS, type SessionUser } from "@rasta/shared";
import { resolveSession } from "../../auth/session.js";
import { config } from "../../config.js";
import type { DbHandle } from "../../db/client.js";
import { drivers } from "../../db/schema.js";
import { eq } from "drizzle-orm";
import { riderIdsForUser } from "../../services/access.js";
import { rooms, type LiveBus } from "./live-bus.js";
import { issueCodesWhenClose } from "../handover/eta.js";
import { sweepHandovers } from "../handover/service.js";
import { withPush } from "../notifications/pipeline.js";
import { broadcastLocation, ingestLocation, sweepStale } from "./service.js";

export interface LiveGateway {
  io: Server;
  /** Runs the stale check now, with the given time. The gateway also runs it every few seconds. */
  sweep: (nowMs?: number) => number;
  close: () => void;
}

/**
 * Socket.IO with real sign-in and private rooms. A socket is only accepted with a valid session cookie. Each user joins rooms
 * for exactly what they may see: their riders (a parent or a guardian), their own driver room, or the operations room.
 * The driver client (a phone, or the simulator) sends `driver:location`; the server never accepts anything else from a client.
 */
export function attachLive(httpServer: HttpServer, handle: DbHandle, bus: LiveBus, opts: { sweepEveryMs?: number } = {}): LiveGateway {
  const io = new Server(httpServer, { cors: { origin: config.webOrigin, credentials: true } });
  bus.bind(io);

  io.use((socket, next) => {
    const ctx = resolveSession(handle.db, { headers: socket.handshake.headers } as unknown as Request);
    if (!ctx) return next(new Error("unauthenticated"));
    socket.data.user = ctx.user;
    next();
  });

  io.on("connection", (socket) => {
    const user = socket.data.user as SessionUser;
    void socket.join(rooms.user(user.id));
    if (user.role === "ops_admin") void socket.join(rooms.ops);
    if (user.role === "driver") {
      const d = handle.db.select({ id: drivers.id }).from(drivers).where(eq(drivers.userId, user.id)).get();
      if (d) void socket.join(rooms.driver(d.id));
    }
    // Parents and guardians join one room per child they are linked to; an adult joins their own. Nothing else.
    for (const riderId of riderIdsForUser(handle.db, user)) void socket.join(rooms.rider(riderId));

    socket.on(SOCKET_EVENTS.driverLocation, (raw: unknown, ack?: (r: unknown) => void) => {
      const reply = typeof ack === "function" ? ack : () => undefined;
      try {
        const r = ingestLocation(handle, user, raw, Date.now());
        if (!r.ok) return void reply(r);
        broadcastLocation(handle.db, bus, r);
        // About 5 minutes from a child's home: send the guardians their one-time handover codes.
        issueCodesWhenClose(handle, bus, r);
        if (r.geofence) bus.toRooms([rooms.driver(r.driverId)], SOCKET_EVENTS.arrivalPrompt, { routePlanId: r.routeId, ...r.geofence });
        reply({ ok: true, receivedAt: r.receivedAt, geofence: r.geofence });
      } catch (e) {
        console.error("[live] location handling failed", e);
        reply({ ok: false, code: "internal_error", message: "Could not process that location." });
      }
    });
  });

  const sweep = (nowMs = Date.now()) => {
    const stale = sweepStale(handle, bus, nowMs);
    // Waiting rules at a home with nobody in: call tasks after 5 minutes, then operations.
    withPush(bus, () => sweepHandovers(handle, bus, nowMs));
    return stale;
  };
  const timer = setInterval(() => {
    try {
      sweep();
    } catch (e) {
      console.error("[live] stale sweep failed", e);
    }
  }, opts.sweepEveryMs ?? 5000);
  timer.unref();

  return {
    io,
    sweep,
    close: () => {
      clearInterval(timer);
      void io.close();
    },
  };
}
