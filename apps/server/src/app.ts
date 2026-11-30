import cors from "cors";
import express from "express";
import { config } from "./config.js";

export function createApp() {
  const app = express();
  app.use(cors({ origin: config.webOrigin }));
  app.use(express.json());

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "rasta-server", time: new Date().toISOString() });
  });

  return app;
}
