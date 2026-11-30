import { existsSync } from "node:fs";
import path from "node:path";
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

  // The web app, when it has been built: static files, and index.html for any other page so client-side routes (/rider/today) work on reload.
  // API, auth, health and socket paths are never answered with a page, so a wrong API URL still gets a JSON 404.
  const indexHtml = path.join(config.webDist, "index.html");
  if (existsSync(indexHtml)) {
    app.use(express.static(config.webDist, { index: false, maxAge: "1h", setHeaders: (res, file) => { if (/[\\/]assets[\\/]/.test(file)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable"); } }));
    app.get(/^(?!\/(api|auth|socket\.io|health)(\/|$)).*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(indexHtml);
    });
  }

  app.use((_req, res) => sendError(res, 404, "not_found", "Not found."));
  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    // A request the client got wrong (malformed JSON, a body that is too large) is the client's error, not ours.
    const status = (err as { status?: number; expose?: boolean } | null)?.status;
    if (typeof status === "number" && status >= 400 && status < 500 && (err as { expose?: boolean }).expose) {
      return void sendError(res, status, status === 413 ? "payload_too_large" : "bad_request", status === 413 ? "That request is too large." : "That request could not be read. Check it is valid JSON.");
    }
    console.error("[server] unhandled error", err);
    sendError(res, 500, "internal_error", "Something went wrong on our side. Please try again.");
  };
  app.use(onError);
  return app;
}
