import { Router, type Response } from "express";
import {
  guardianInputSchema, guardianPatchSchema, handoverTripSchema, reissueHandoverSchema, reorderGuardiansSchema, scanSchema, taskResultSchema, updateHandoverRuleSchema, verifyHandoverSchema,
} from "@rasta/shared";
import { z } from "zod";
import { requireRole } from "../auth/middleware.js";
import { config } from "../config.js";
import type { DbHandle } from "../db/client.js";
import { HttpError, parseBody, respond, sendError } from "../http.js";
import { addGuardian, idCard, listChildren, listSms, receiverCard, removeGuardian, reorderGuardians, setGuardianPin, setHandoverRule, updateGuardian } from "../modules/handover/children.js";
import { boardByQr } from "../modules/handover/scan.js";
import { alertOps, completeTask, createCallTasks, reissueHandover, startWaiting, verifyHandover } from "../modules/handover/service.js";
import { pushNotifications, drainOutbox, clearOutbox, withPush } from "../modules/notifications/pipeline.js";
import { rooms, type LiveBus } from "../modules/tracking/live-bus.js";
import { broadcastStateChanges } from "../modules/tracking/service.js";
import { SOCKET_EVENTS } from "@rasta/shared";

/**
 * Runs a handover call and pushes whatever notifications it saved, even when it ends in a refusal: a locked handover is an error to the driver
 * but its alerts to the parent and operations were committed and must go out.
 */
function committed<T>(bus: LiveBus, fn: () => T): T {
  clearOutbox();
  try {
    return fn();
  } finally {
    pushNotifications(bus, drainOutbox());
  }
}

const phoneQuery = z.object({ phone: z.string().trim().max(20).optional() });

export function handoverRouter(handle: DbHandle, bus: LiveBus) {
  const { db } = handle;
  const router = Router();
  const rider = requireRole("parent", "adult");
  const driver = requireRole("driver");
  const id = (v: unknown) => String(v);
  const opsRefresh = () => bus.toRooms([rooms.ops], SOCKET_EVENTS.opsIncident, { incidentId: null, status: "open", outcome: "handover" });

  // ---- Parent: children, guardians, rule, PIN and ID card ----
  router.get("/rider/children", rider, (req, res) => respond(res, () => ({ children: listChildren(db, req.auth!.user) })));
  router.put("/rider/children/:riderId/handover-rule", rider, (req, res) => {
    const body = parseBody(updateHandoverRuleSchema, req.body, res);
    if (!body) return;
    respond(res, () => setHandoverRule(db, req.auth!.user, id(req.params.riderId), body));
  });
  router.post("/rider/children/:riderId/guardians", rider, (req, res) => {
    const body = parseBody(guardianInputSchema, req.body, res);
    if (!body) return;
    respond(res, () => ({ guardians: addGuardian(db, req.auth!.user, id(req.params.riderId), body) }));
  });
  router.post("/rider/children/:riderId/guardians/reorder", rider, (req, res) => {
    const body = parseBody(reorderGuardiansSchema, req.body, res);
    if (!body) return;
    respond(res, () => ({ guardians: reorderGuardians(db, req.auth!.user, id(req.params.riderId), body.order) }));
  });
  router.patch("/rider/children/:riderId/guardians/:guardianId", rider, (req, res) => {
    const body = parseBody(guardianPatchSchema, req.body, res);
    if (!body) return;
    respond(res, () => ({ guardians: updateGuardian(db, req.auth!.user, id(req.params.riderId), id(req.params.guardianId), body) }));
  });
  router.delete("/rider/children/:riderId/guardians/:guardianId", rider, (req, res) => respond(res, () => ({ guardians: removeGuardian(db, req.auth!.user, id(req.params.riderId), id(req.params.guardianId)) })));
  router.post("/rider/children/:riderId/guardians/:guardianId/pin", rider, (req, res) => respond(res, () => setGuardianPin(db, req.auth!.user, id(req.params.riderId), id(req.params.guardianId))));
  router.get("/rider/children/:riderId/guardians/:guardianId/card", rider, (req, res) => respond(res, () => receiverCard(db, req.auth!.user, id(req.params.riderId), id(req.params.guardianId))));
  router.get("/rider/children/:riderId/id-card", rider, (req, res, next) => {
    idCard(db, req.auth!.user, id(req.params.riderId)).then((card) => res.json(card)).catch((e: unknown) => {
      if (e instanceof HttpError) return void sendError(res, e.status, e.code, e.message, e.details);
      next(e);
    });
  });

  // ---- Driver: boarding by ID card, and the home handover ----
  router.post("/driver/routes/:routeId/scan", driver, (req, res) => {
    const body = parseBody(scanSchema, req.body, res);
    if (!body) return;
    respond(res, () => {
      const out = withPush(bus, () => boardByQr(handle, req.auth!.user, id(req.params.routeId), body.payload, body.idempotencyKey));
      broadcastStateChanges(bus, out.outcome.changes);
      return out.result;
    });
  });
  router.post("/driver/routes/:routeId/handover/verify", driver, (req, res) => {
    const body = parseBody(verifyHandoverSchema, req.body, res);
    if (!body) return;
    respond(res, () => {
      try {
        return committed(bus, () => verifyHandover(handle, req.auth!.user, id(req.params.routeId), body));
      } catch (e) {
        if (e instanceof HttpError && e.code === "handover_locked") opsRefresh();
        throw e;
      }
    });
  });
  router.post("/driver/routes/:routeId/handover/waiting", driver, (req, res) => {
    const body = parseBody(handoverTripSchema, req.body, res);
    if (!body) return;
    respond(res, () => withPush(bus, () => startWaiting(handle, req.auth!.user, id(req.params.routeId), body.tripId)));
  });
  router.post("/driver/routes/:routeId/handover/call-tasks", driver, (req, res) => {
    const body = parseBody(handoverTripSchema, req.body, res);
    if (!body) return;
    respond(res, () => {
      const v = withPush(bus, () => createCallTasks(handle, req.auth!.user, id(req.params.routeId), body.tripId));
      opsRefresh();
      return v;
    });
  });
  router.post("/driver/routes/:routeId/handover/tasks/:taskId", driver, (req, res) => {
    const body = parseBody(handoverTripSchema.extend(taskResultSchema.shape), req.body, res);
    if (!body) return;
    respond(res, () => {
      const v = withPush(bus, () => completeTask(handle, req.auth!.user, id(req.params.routeId), body.tripId, id(req.params.taskId), body.result));
      opsRefresh();
      return v;
    });
  });
  router.post("/driver/routes/:routeId/handover/alert-ops", driver, (req, res) => {
    const body = parseBody(handoverTripSchema, req.body, res);
    if (!body) return;
    respond(res, () => {
      const v = withPush(bus, () => alertOps(handle, req.auth!.user, id(req.params.routeId), body.tripId));
      opsRefresh();
      return v;
    });
  });

  // ---- Operations: new codes after a lock or expiry ----
  router.post("/ops/handovers/:tripId/reissue", requireRole("ops_admin"), (req, res) => {
    const body = parseBody(reissueHandoverSchema, req.body, res);
    if (!body) return;
    respond(res, () => {
      const out = withPush(bus, () => reissueHandover(handle, req.auth!.user, id(req.params.tripId), body.reason));
      opsRefresh();
      return out;
    });
  });

  // ---- Demo SMS panel: only in demo mode, and only ever a simulation ----
  router.get("/demo/sms", (req, res) => {
    if (!config.demoMode) return void sendError(res, 404, "not_found", "Not found.");
    const q = phoneQuery.safeParse(req.query);
    if (!q.success) return void sendError(res, 400, "validation_failed", "Bad phone filter.");
    respondJson(res, { demo: true, messages: listSms(handle, q.data.phone || undefined) });
  });

  return router;
}

const respondJson = (res: Response, body: unknown) => void res.json(body);
