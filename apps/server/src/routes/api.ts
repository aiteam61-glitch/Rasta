import { Router } from "express";
import { now } from "../clock.js";
import { config } from "../config.js";
import { requireRole } from "../auth/middleware.js";
import type { DbHandle } from "../db/client.js";
import { auditLogs } from "../db/schema.js";
import { resetAndSeed } from "../db/reset.js";
import { tableCounts } from "../db/summary.js";
import { sendError } from "../http.js";
import { getDriverForUser, listRidersForUser } from "../services/access.js";
import { todayForUser } from "../services/today.js";
import { onboardingRouter } from "./onboarding.js";

export function apiRouter(handle: DbHandle) {
  const { db, sqlite } = handle;
  const router = Router();

  // Rider area: parents and adults only, and only their own riders.
  router.get("/rider/me", requireRole("parent", "adult"), (req, res) => {
    const user = req.auth!.user;
    res.json({ user, riders: listRidersForUser(db, user) });
  });
  router.get("/rider/today", requireRole("parent", "adult"), (req, res) => {
    res.json(todayForUser(db, req.auth!.user));
  });
  router.use("/onboarding", onboardingRouter(db));

  // Driver area: drivers only, only their own record.
  router.get("/driver/me", requireRole("driver"), (req, res) => {
    const driver = getDriverForUser(db, req.auth!.user);
    if (!driver) return void sendError(res, 404, "not_found", "No driver profile for this account.");
    res.json({ user: req.auth!.user, driver });
  });

  // Ops area: operations admins only.
  router.get("/ops/summary", requireRole("ops_admin"), (req, res) => {
    res.json({ user: req.auth!.user, demoMode: config.demoMode, fixedClock: config.fixedClock, now: now().toISOString(), tables: tableCounts(sqlite) });
  });

  /** Wipes application data and reloads the deterministic seed. Demo mode only; sessions are kept. */
  router.post("/ops/demo/reset", requireRole("ops_admin"), (req, res) => {
    if (!config.demoMode) return void sendError(res, 403, "demo_mode_disabled", "Reset is only available in demo mode.");
    resetAndSeed(handle);
    db.insert(auditLogs).values({
      id: `aud_reset_${Date.now()}`, actorUserId: req.auth!.user.id, action: "demo.reset", entityType: "database", entityId: null,
      before: null, after: null, reason: "Demo data reset and reseeded", createdAt: new Date().toISOString(),
    }).run();
    res.json({ ok: true, tables: tableCounts(sqlite) });
  });

  return router;
}
