import { and, eq } from "drizzle-orm";
import type { DriverActionResult, SessionUser } from "@rasta/shared";
import type { DbHandle } from "../../db/client.js";
import { riders, trips } from "../../db/schema.js";
import { HttpError } from "../../http.js";
import { applyDriverAction, driverForUser, loadRoute, type ActionOutcome } from "../driver/service.js";
import { riderIdFromQr } from "./secrets.js";

export interface ScanOutcome {
  riderName: string;
  outcome: ActionOutcome;
  result: DriverActionResult & { riderName: string };
}

/**
 * Boarding by scanning (or pasting) the QR code on a child's ID card. The code names the child and is signed, so a made-up or altered code is refused.
 * It does exactly what tapping the child's name does (the same state change, event and notification), and records that it was done by ID card.
 */
export function boardByQr(handle: DbHandle, user: SessionUser, routeId: string, payload: string, idempotencyKey: string): ScanOutcome {
  const { db } = handle;
  const driver = driverForUser(db, user);
  const snap = loadRoute(db, routeId);
  // A route that is not yours looks exactly like a route that does not exist.
  if (!snap || snap.route.driverId !== driver.id) throw new HttpError(404, "not_found", "We couldn't find that route.");

  const riderId = riderIdFromQr(payload);
  if (!riderId) throw new HttpError(422, "invalid_qr", "That is not a Rasta ID card code. Scan it again, or tap the child's name instead.");
  const trip = db.select({ id: trips.id }).from(trips).where(and(eq(trips.routePlanId, routeId), eq(trips.riderId, riderId))).get();
  if (!trip) throw new HttpError(404, "child_not_on_route", "That child is not on this route.");
  const rider = db.select({ name: riders.name }).from(riders).where(eq(riders.id, riderId)).get();

  const outcome = applyDriverAction(handle, user, routeId, { action: "board", tripIds: [trip.id], idempotencyKey, boardedBy: "qr" });
  const riderName = rider?.name ?? "The child";
  return { riderName, outcome, result: { ...outcome.result, riderName } };
}
