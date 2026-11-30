import { io, type Socket } from "socket.io-client";
import { API_URL } from "./api";

let socket: Socket | null = null;

/**
 * One shared live connection per browser tab, signed in by the session cookie. The server decides which rooms it joins:
 * a parent hears about their own children's trips, a driver about their own route, operations about everything.
 */
export function getSocket(): Socket {
  if (!socket) socket = io(API_URL || window.location.origin, { withCredentials: true, transports: ["websocket", "polling"] });
  return socket;
}

/** Drop the connection on sign-out, so the next user starts with their own rooms. */
export function closeSocket(): void {
  socket?.close();
  socket = null;
}
