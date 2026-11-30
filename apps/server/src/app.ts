import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { authRouter } from "./auth/routes.js";
import { checkOrigin, loadSession } from "./auth/middleware.js";
import { config } from "./config.js";
import type { DbHandle } from "./db/client.js";
import { sendError } from "./http.js";
import { createLiveBus, type LiveBus } from "./modules/tracking/live-bus.js";
import { apiRouter } from "./routes/api.js";

/** `bus` carries realtime events to the socket server once it is attached. Without one, the app still works. */
export function createApp(handle: DbHandle, bus: LiveBus = createLiveBus()) {
  const app = express();
  app.set("trust proxy", false);
  app.use(cors({ origin: config.webOrigin, credentials: true }));
  app.use(express.json({ limit: "100kb" }));
  app.use(checkOrigin);
  app.use(loadSession(handle.db));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "rasta-server", demoMode: config.demoMode, time: new Date().toISOString() });
  });

  app.use("/auth", authRouter(handle.db));
  app.use("/api", apiRouter(handle, bus));

  app.use((_req, res) => sendError(res, 404, "not_found", "Not found."));
  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error("[server] unhandled error", err);
    sendError(res, 500, "internal_error", "Something went wrong on our side. Please try again.");
  };
  app.use(onError);
  return app;
}
