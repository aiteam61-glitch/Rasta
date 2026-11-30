import { Router } from "express";
import { now } from "../clock.js";
import { config } from "../config.js";
import { requireRole } from "../auth/middleware.js";
import type { DbHandle } from "../db/client.js";
import { auditLogs } from "../db/schema.js";
import { resetAndSeed } from "../db/reset.js";
import { tableCounts } from "../db/summary.js";
import { parseBody, respond, sendError } from "../http.js";
import { getDriverForUser, listRidersForUser } from "../services/access.js";
import { scheduleForUser, skipTrip, todayForUser } from "../services/rider-trips.js";
import { generateTrips, GENERATION_WINDOW_DAYS } from "../services/trip-generator.js";
import { addDays } from "@rasta/shared";
import { todayIst } from "../clock.js";
import { z } from "zod";
import { getPlannerRun, listPlannerRuns, runPlanner } from "../modules/planner/service.js";
import { applyDriverAction, listDriverRoutes, routeWaypoints } from "../modules/driver/service.js";
import { broadcastStateChanges, tripLive } from "../modules/tracking/service.js";
import type { LiveBus } from "../modules/tracking/live-bus.js";
import { driverActionSchema } from "@rasta/shared";
import { onboardingRouter } from "./onboarding.js";
import { handoverRouter } from "./handover.js";
import { billingRouter } from "./billing.js";
import { announceIncident, closeIncident, openIncident, opsLive, recoverAfterCancellation, runRecovery, simulateCancellation } from "../modules/dispatch/service.js";
import { closeIncidentSchema, openIncidentSchema, recoverIncidentSchema, simulateCancellationSchema } from "@rasta/shared";
import { requireAuth } from "../auth/middleware.js";
import { listNotifications, markNotificationsRead } from "../modules/notifications/feed.js";
import { withPush } from "../modules/notifications/pipeline.js";
import { announceSos, raiseSos } from "../modules/notifications/sos.js";
import { sosSchema } from "@rasta/shared";

const generateQuery = z.object({
  date: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/, "Use a date like 2026-12-01").optional(),
  days: z.coerce.number().int().min(1, "days must be at least 1").max(14, "days can be at most 14").default(GENERATION_WINDOW_DAYS),
});

const plannerQuery = z.object({
  date: z.string().regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/, "Use a date like 2026-12-01").optional(),
  commit: z.enum(["true", "false"]).default("true"),
});

const notificationsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  priority: z.enum(["high"]).optional(),
});
const markReadSchema = z.object({ ids: z.array(z.string().min(1).max(160)).max(200).optional() });

export function apiRouter(handle: DbHandle, bus: LiveBus) {
  const { db, sqlite } = handle;
  const router = Router();

  // Rider area: parents and adults only, and only their own riders.
  router.get("/rider/me", requireRole("parent", "adult"), (req, res) => {
    const user = req.auth!.user;
    res.json({ user, riders: listRidersForUser(db, user) });
  });
  router.get("/rider/today", requireRole("parent", "adult"), (req, res) => respond(res, () => todayForUser(db, req.auth!.user)));
  router.get("/rider/schedule", requireRole("parent", "adult"), (req, res) => {
    const month = typeof req.query.month === "string" ? req.query.month : todayIst().slice(0, 7);
    respond(res, () => scheduleForUser(db, req.auth!.user, month));
  });
  router.post("/rider/trips/:id/skip", requireRole("parent", "adult"), (req, res) => respond(res, () => withPush(bus, () => skipTrip(db, req.auth!.user, String(req.params.id)))));
  /** Where a ride is right now, for the rider or guardian who may see it. 404 for anyone else. */
  router.get("/rider/trips/:id/live", requireRole("parent", "adult"), (req, res) => respond(res, () => tripLive(db, req.auth!.user, String(req.params.id))));
  /** Raise an SOS for a ride under way: a high-priority event for operations. Only the rider's own family; 404 for anyone else. */
  router.post("/rider/trips/:id/sos", requireRole("parent", "adult"), (req, res) => {
    const body = parseBody(sosSchema, req.body, res);
    if (!body) return;
    respond(res, () => {
      const out = withPush(bus, () => raiseSos(handle, req.auth!.user, String(req.params.id), body));
      announceSos(bus, out.ops);
      return out.result;
    });
  });
  router.use("/onboarding", onboardingRouter(handle));
  router.use(handoverRouter(handle, bus));
  router.use(billingRouter(handle));

  // Notifications: every signed-in user reads and clears only their own.
  router.get("/notifications", requireAuth, (req, res) => {
    const q = notificationsQuery.safeParse(req.query);
    if (!q.success) return void sendError(res, 400, "validation_failed", q.error.issues.map((i) => i.message).join("; "));
    respond(res, () => listNotifications(db, req.auth!.user, q.data));
  });
  router.post("/notifications/read", requireAuth, (req, res) => {
    const body = parseBody(markReadSchema, req.body ?? {}, res);
    if (!body) return;
    respond(res, () => markNotificationsRead(db, req.auth!.user, body.ids));
  });

  // Driver area: drivers only, only their own routes.
  router.get("/driver/routes", requireRole("driver"), (req, res) => respond(res, () => listDriverRoutes(db, req.auth!.user)));
  router.get("/driver/routes/:id/waypoints", requireRole("driver"), (req, res) => respond(res, () => ({ waypoints: routeWaypoints(db, req.auth!.user, String(req.params.id)) })));
  /** Every driver write: start, arrive, board, no-show, drop, or "can't do this trip". Validated, idempotent, and broadcast to authorised rooms only. */
  router.post("/driver/routes/:id/actions", requireRole("driver"), (req, res) => {
    const body = parseBody(driverActionSchema, req.body, res);
    if (!body) return;
    respond(res, () => {
      // If the driver gave the route up, dispatch recovery runs straight away: standby, then nearest eligible, then partner fleet or an unresolved exception.
      const { out, recovery } = withPush(bus, () => {
        const done = applyDriverAction(handle, req.auth!.user, String(req.params.id), body);
        return { out: done, recovery: done.incidentId ? recoverAfterCancellation(handle, done.incidentId, req.auth!.user) : null };
      });
      broadcastStateChanges(bus, [...out.changes, ...(recovery?.changes ?? [])]);
      if (recovery) announceIncident(bus, recovery.incident);
      return out.result;
    });
  });
  router.get("/driver/me", requireRole("driver"), (req, res) => {
    const driver = getDriverForUser(db, req.auth!.user);
    if (!driver) return void sendError(res, 404, "not_found", "No driver profile for this account.");
    res.json({ user: req.auth!.user, driver });
  });

  // Ops area: operations admins only.
  router.get("/ops/summary", requireRole("ops_admin"), (req, res) => {
    res.json({ user: req.auth!.user, demoMode: config.demoMode, fixedClock: config.fixedClock, now: now().toISOString(), tables: tableCounts(sqlite) });
  });

  /**
   * Generates trip instances from the schedule rules for a window of days starting at `date` (default: tomorrow).
   * Safe to run repeatedly. The nightly job does the same for the next 7 days.
   */
  router.post("/ops/generate-trips", requireRole("ops_admin"), (req, res) => {
    const q = generateQuery.safeParse(req.query);
    if (!q.success) return void sendError(res, 400, "validation_failed", q.error.issues.map((i) => i.message).join("; "));
    respond(res, () => withPush(bus, () => generateTrips(handle, { from: q.data.date ?? addDays(todayIst(), 1), days: q.data.days, actorUserId: req.auth!.user.id })));
  });

  /**
   * Runs the planner for a service date (default: tomorrow, i.e. tonight's run). With commit=false it only previews.
   * Committing assigns drivers, saves route plans and stops, notifies riders and writes the planner run log.
   * Trips that are already assigned are never replanned.
   */
  router.post("/ops/planner/run", requireRole("ops_admin"), (req, res) => {
    const q = plannerQuery.safeParse(req.query);
    if (!q.success) return void sendError(res, 400, "validation_failed", q.error.issues.map((i) => i.message).join("; "));
    respond(res, () => withPush(bus, () => runPlanner(handle, { date: q.data.date ?? addDays(todayIst(), 1), commit: q.data.commit === "true", actorUserId: req.auth!.user.id })));
  });
  router.get("/ops/planner/runs", requireRole("ops_admin"), (_req, res) => respond(res, () => ({ runs: listPlannerRuns(db) })));
  router.get("/ops/planner/runs/:id", requireRole("ops_admin"), (req, res) => respond(res, () => getPlannerRun(db, String(req.params.id))));

  // Live console and dispatch recovery (operations only).
  router.get("/ops/live", requireRole("ops_admin"), (_req, res) => respond(res, () => opsLive(db)));
  /** Simulate a driver cancelling a route. Same path as the driver's own "can't do this trip", with operations as the actor. */
  router.post("/ops/dispatch/simulate-cancellation", requireRole("ops_admin"), (req, res) => {
    const body = parseBody(simulateCancellationSchema, req.body, res);
    if (!body) return;
    respond(res, () => {
      const out = withPush(bus, () => simulateCancellation(handle, req.auth!.user, body));
      broadcastStateChanges(bus, out.changes);
      announceIncident(bus, out.incident);
      return out.incident;
    });
  });
  /** Open an incident (a disruption that stays in the exception queue until it is closed with a recorded outcome). */
  router.post("/ops/incidents", requireRole("ops_admin"), (req, res) => {
    const body = parseBody(openIncidentSchema, req.body, res);
    if (!body) return;
    respond(res, () => {
      const incident = withPush(bus, () => openIncident(handle, req.auth!.user, body));
      announceIncident(bus, incident);
      return incident;
    });
  });
  /** Run dispatch recovery again for an incident that has riders without a driver. */
  router.post("/ops/incidents/:id/recover", requireRole("ops_admin"), (req, res) => {
    const body = parseBody(recoverIncidentSchema, req.body ?? {}, res);
    if (!body) return;
    respond(res, () => {
      const out = withPush(bus, () => runRecovery(handle, String(req.params.id), req.auth!.user, body.partnerFleet ? { partnerFleet: body.partnerFleet } : {}));
      broadcastStateChanges(bus, out.changes);
      announceIncident(bus, out.incident);
      return out.incident;
    });
  });
  router.post("/ops/incidents/:id/close", requireRole("ops_admin"), (req, res) => {
    const body = parseBody(closeIncidentSchema, req.body, res);
    if (!body) return;
    respond(res, () => {
      const incident = withPush(bus, () => closeIncident(handle, req.auth!.user, String(req.params.id), body));
      announceIncident(bus, incident);
      return incident;
    });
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
