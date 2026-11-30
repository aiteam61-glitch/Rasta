import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { SOCKET_EVENTS, type OpsSosEvent, type SessionUser, type SosResult, type TripState } from "@rasta/shared";
import { liveNow } from "../../clock.js";
import type { DbHandle } from "../../db/client.js";
import { auditLogs, drivers, notifications, riders, routePlans, tripEvents, trips } from "../../db/schema.js";
import { HttpError } from "../../http.js";
import { canViewRider } from "../../services/access.js";
import { currentPosition } from "../driver/service.js";
import { rooms, type LiveBus } from "../tracking/live-bus.js";
import { notifyTripEvent, opsUserIds, queueForPush } from "./pipeline.js";

const ACTIVE: TripState[] = ["en_route", "at_pickup", "boarded", "in_transit", "at_destination"];
/** A second SOS for the same ride inside this window is treated as the same alert, so a nervous double-press does not flood operations. */
export const SOS_DUPLICATE_WINDOW_MS = 120_000;

export interface SosOutcome {
  result: SosResult;
  /** Present only when something new was created: what to send to operations once the request has succeeded. */
  ops: OpsSosEvent | null;
}

/**
 * A rider or guardian raises an SOS for a ride that is under way. It is saved as a trip event (with who raised it and where the
 * vehicle was), written to the audit log, and becomes a high-priority notification for every operations admin. The riders linked to
 * the trip get a confirmation. Demo: nobody outside the app is contacted, and the wording says so.
 */
export function raiseSos({ db, sqlite }: DbHandle, user: SessionUser, tripId: string, input: { idempotencyKey: string; location?: { lat: number; lng: number } | undefined }): SosOutcome {
  const trip = db.select().from(trips).where(eq(trips.id, tripId)).get();
  // A trip the account cannot see looks exactly like a trip that does not exist.
  if (!trip || !canViewRider(db, user, trip.riderId)) throw new HttpError(404, "not_found", "We couldn't find that ride.");

  const key = `sos:${user.id}:${input.idempotencyKey}:${trip.id}`;
  const same = db.select().from(tripEvents).where(eq(tripEvents.idempotencyKey, key)).get();
  if (same) return { result: { eventId: same.id, at: same.createdAt, alreadyRaised: true }, ops: null };

  if (!ACTIVE.includes(trip.state)) throw new HttpError(409, "sos_not_active", "SOS is only available while a ride is under way.");

  const nowDate = liveNow();
  const recent = db.select().from(tripEvents).where(and(eq(tripEvents.tripId, trip.id), eq(tripEvents.type, "sos"))).orderBy(desc(tripEvents.createdAt)).limit(1).get();
  if (recent && nowDate.getTime() - Date.parse(recent.createdAt) < SOS_DUPLICATE_WINDOW_MS) {
    return { result: { eventId: recent.id, at: recent.createdAt, alreadyRaised: true }, ops: null };
  }

  const at = nowDate.toISOString();
  const eventId = `ev_${randomUUID()}`;
  const route = trip.routePlanId ? db.select().from(routePlans).where(eq(routePlans.id, trip.routePlanId)).get() : undefined;
  const driver = route?.driverId ? db.select({ name: drivers.name }).from(drivers).where(eq(drivers.id, route.driverId)).get() : undefined;
  const vehicle = route?.driverId && route ? currentPosition(db, route.driverId, route.id) : null;
  const rider = db.select({ name: riders.name }).from(riders).where(eq(riders.id, trip.riderId)).get();
  const riderName = rider?.name ?? "A rider";

  sqlite.transaction(() => {
    db.insert(tripEvents).values({
      id: eventId, tripId: trip.id, type: "sos", actorUserId: user.id, idempotencyKey: key, lat: input.location?.lat ?? null, lng: input.location?.lng ?? null,
      payload: JSON.stringify({ routeId: route?.id ?? null, state: trip.state, vehicle: vehicle ? { lat: vehicle.lat, lng: vehicle.lng, receivedAt: vehicle.receivedAt } : null, demo: true }), createdAt: at,
    }).run();
    db.insert(auditLogs).values({
      id: `aud_${eventId}`, actorUserId: user.id, action: "trip.sos", entityType: "trip", entityId: trip.id, before: null,
      after: JSON.stringify({ eventId, state: trip.state, routeId: route?.id ?? null }), reason: "SOS raised by rider or guardian (Demo)", createdAt: at,
    }).run();

    // Confirmation to the rider's own account and guardians.
    notifyTripEvent(db, { eventId, type: "sos", tripId: trip.id, at });

    // The alert operations acts on.
    for (const opId of opsUserIds(db)) {
      const row = {
        id: `nt_${eventId}_${opId}`, userId: opId, tripId: trip.id, type: "trip_sos_ops", title: `SOS (Demo): ${riderName}`,
        body: `${user.name} raised an SOS for ${riderName}'s ride${driver ? ` with ${driver.name}` : ""}. Demo: simulated alert, no emergency service has been contacted.`,
        dedupeKey: `sos:${eventId}:${opId}`, priority: "high" as const, readAt: null, createdAt: at,
      };
      if (db.insert(notifications).values(row).onConflictDoNothing().run().changes > 0) {
        queueForPush({ id: row.id, userId: opId, type: row.type, title: row.title, body: row.body, tripId: trip.id, priority: "high", createdAt: at, readAt: null });
      }
    }
  })();

  const ops: OpsSosEvent = {
    eventId, tripId: trip.id, at, riderName, raisedBy: user.name, driverName: driver?.name ?? null, routePlanId: route?.id ?? null,
    vehiclePosition: vehicle ? { lat: vehicle.lat, lng: vehicle.lng, receivedAt: vehicle.receivedAt } : null,
  };
  return { result: { eventId, at, alreadyRaised: false }, ops };
}

export const announceSos = (bus: LiveBus, ops: OpsSosEvent | null): void => {
  if (ops) bus.toRooms([rooms.ops], SOCKET_EVENTS.opsSos, ops);
};
