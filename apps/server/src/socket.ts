import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { config } from "./config.js";

/** Socket.IO is attached now; authenticated rooms and trip broadcasts come with the realtime milestone. */
export function attachSocket(httpServer: HttpServer) {
  const io = new Server(httpServer, { cors: { origin: config.webOrigin } });
  io.on("connection", (socket) => {
    console.log(`[socket] connected ${socket.id}`);
    socket.on("disconnect", () => console.log(`[socket] disconnected ${socket.id}`));
  });
  return io;
}
