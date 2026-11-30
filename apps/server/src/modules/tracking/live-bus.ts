import type { Server } from "socket.io";

/**
 * A small handle that lets REST handlers and services send realtime events without importing the socket server.
 * Until the socket server binds, sending is a no-op, so the HTTP app works (and is testable) on its own.
 */
export interface LiveBus {
  bind(io: Server): void;
  /** Sends to the given rooms only. Nothing is ever broadcast to everyone. */
  toRooms(rooms: string[], event: string, payload: unknown): void;
}

export function createLiveBus(): LiveBus {
  let io: Server | null = null;
  return {
    bind(server) {
      io = server;
    },
    toRooms(rooms, event, payload) {
      if (!io || rooms.length === 0) return;
      io.to(rooms).emit(event, payload);
    },
  };
}

/** Room names. A rider (or guardian) joins one room per rider they may see; operations joins `ops`. */
export const rooms = {
  rider: (riderId: string) => `rider:${riderId}`,
  driver: (driverId: string) => `driver:${driverId}`,
  user: (userId: string) => `user:${userId}`,
  ops: "ops",
} as const;
