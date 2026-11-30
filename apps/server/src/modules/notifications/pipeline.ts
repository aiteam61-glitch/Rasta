import { eq } from "drizzle-orm";
import { SOCKET_EVENTS, type Direction, type NotificationPriority, type NotificationView, type TripEventType } from "@rasta/shared";
import type { Db } from "../../db/client.js";
import { notifications, places, riders, subscriptions, trips, users } from "../../db/schema.js";
import { recipientsFor } from "../../services/recipients.js";
import { rooms, type LiveBus } from "../tracking/live-bus.js";

/**
 * The notification pipeline. Every trip event that a rider cares about becomes a plain-language notification for the rider's
 * account and each guardian who has one, and nobody else. The same event never notifies the same person twice.
 *
 * `scheduled` is deliberately not here: it is the generator creating next week's trips, and a notice for each would be noise.
 */

export interface NoticeContext {
  driverName?: string;
  vehicleType?: string;
  registration?: string;
  windowStart?: string;
  windowEnd?: string;
  date?: string;
  creditPaise?: number;
  reason?: string;
  /** Dispatch recovery: this driver replaces one who could not do the ride. */
  replacement?: boolean;
  previousDriverName?: string;
  /** Expected pickup, ISO UTC, from the rebuilt route. */
  pickupAt?: string;
  /** The guardian who received the child at home, after a verified handover. */
  receiverName?: string;
  /** The child went home under the self-drop rule the parent chose. */
  selfDrop?: boolean;
}

export interface TripNotice {
  /** The trip event this notice is about. Part of the idempotency key. */
  eventId: string;
  type: TripEventType;
  tripId: string;
  /** When it happened, ISO UTC. Times in the text are shown in India time. */
  at: string;
  context?: NoticeContext;
}

export interface CreatedNotification extends NotificationView {
  userId: string;
}

const istTime = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
/** "07:15" becomes "7:15 am". */
const to12 = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
const rupees =(paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export interface Who {
  firstName: string;
  direction: Direction;
  /** Where an outbound ride ends, such as the school. */
  destination: string;
}

/** The wording for each event. Short, factual, and never claims a hand-over check, a verification, or a replacement that is not confirmed. */
export function describeTripEvent(type: TripEventType, who: Who, at: string, c: NoticeContext = {}): { title: string; body: string; priority: NotificationPriority } | null {
  const n = who.firstName;
  const time = istTime(at);
  const driver = c.driverName ?? "The driver";
  const outbound = who.direction === "outbound";
  const normal = (title: string, body: string) => ({ title, body, priority: "normal" as const });
  switch (type) {
    case "scheduled":
      return null;
    case "assigned":
      if (c.replacement) {
        const vehicle = c.vehicleType ? ` in ${/^[aeiou]/i.test(c.vehicleType) ? "an" : "a"} ${c.vehicleType}${c.registration ? ` (${c.registration})` : ""}` : "";
        return normal(
          "New driver confirmed",
          `${c.previousDriverName ?? "Your earlier driver"} can't do ${n}'s ride, so ${driver}${vehicle} will pick ${n} up instead.${c.pickupAt ? ` Expected pickup about ${istTime(c.pickupAt)}` : ""}${c.windowStart ? ` (window ${to12(c.windowStart)} to ${to12(c.windowEnd ?? c.windowStart)})` : ""}. Demo data: driver details are seeded, not a real verification.`,
        );
      }
      return normal(
        `Driver confirmed for ${c.date ?? "your ride"}`,
        `${n}: ${driver}${c.vehicleType ? ` in ${/^[aeiou]/i.test(c.vehicleType) ? "an" : "a"} ${c.vehicleType}${c.registration ? ` (${c.registration})` : ""}` : ""}.${c.windowStart ? ` Pickup between ${to12(c.windowStart)} and ${to12(c.windowEnd ?? c.windowStart)}.` : ""} Demo data: driver details are seeded, not a real verification.`,
      );
    case "en_route":
      return normal("Driver is on the way", `${driver} is on the way to pick up ${n}.`);
    case "arrived_pickup":
      return normal("Driver has arrived", `${driver} has arrived to pick up ${n} (${time}).`);
    case "boarded":
      return normal(`${n} has boarded`, `${n} boarded at ${time}.`);
    case "in_transit":
      return normal(outbound ? `On the way to ${who.destination}` : "On the way home", outbound ? `${n} is on the way to ${who.destination}.` : `${n} is on the way home.`);
    case "arrived_destination":
      return normal(outbound ? `Arrived at ${who.destination}` : "Arrived home", outbound ? `${n} arrived at ${who.destination} at ${time}.` : `${n} arrived home at ${time}.`);
    case "dropped":
      return normal(
        "Trip completed",
        `${n}'s trip was completed at ${time}.${c.receiverName ? ` ${n} was received by ${c.receiverName}.` : c.selfDrop ? ` ${n} went home on their own under the self-drop rule you chose.` : ""}`,
      );
    case "no_show":
      return normal("Missed pickup", `${driver} waited at the pickup point but ${n} was marked as a no-show at ${time}. Contact support if this is a mistake.`);
    case "skipped":
      return normal("Ride skipped", `You skipped ${n}'s ${who.direction} ride${c.date ? ` on ${c.date}` : ""}.${c.creditPaise ? ` A credit of ${rupees(c.creditPaise)} will show on your next invoice.` : ""}`);
    case "cancelled":
      return normal("Ride cancelled", `${n}'s ride${c.date ? ` on ${c.date}` : ""} will not run.${c.reason ? ` ${c.reason}.` : ""}`);
    case "reassigned":
    case "exception":
      return normal("We're arranging an update", `There is a problem with ${n}'s ride. Operations is looking for a replacement and we'll tell you what is confirmed. Nothing is confirmed yet.`);
    case "deviation":
      return { title: "Route change", body: `${n}'s vehicle has left the planned route. Operations has been told.`, priority: "high" };
    case "sos":
      return {
        title: "SOS sent to operations (Demo)",
        body: `An SOS was raised for ${n}'s ride at ${time}. Operations has been alerted. Demo: no emergency service is contacted. If anyone is in danger, call your local emergency number.`,
        priority: "high",
      };
  }
}

// ---- Outbox: notifications created during a request, pushed live only after it succeeds ---------------------------------------

const outbox: CreatedNotification[] = [];
const MAX_OUTBOX = 5000;

export const drainOutbox = (): CreatedNotification[] => outbox.splice(0);
export const clearOutbox = (): void => void (outbox.length = 0);

/** Sends each new notification to its owner's own room, and to no one else. */
export function pushNotifications(bus: LiveBus, items: CreatedNotification[]): void {
  for (const { userId, ...view } of items) bus.toRooms([rooms.user(userId)], SOCKET_EVENTS.notificationNew, view);
}

/**
 * Runs a service call, and pushes the notifications it created once it has succeeded. If it throws, whatever it queued is discarded,
 * so nobody is pushed a notification that was rolled back with its transaction.
 */
export function withPush<T>(bus: LiveBus, fn: () => T): T {
  clearOutbox();
  try {
    const result = fn();
    pushNotifications(bus, drainOutbox());
    return result;
  } catch (e) {
    clearOutbox();
    throw e;
  }
}

/** Queue a notification row that was created outside `notifyTripEvent` (for example an alert to operations) for live push. */
export function queueForPush(item: CreatedNotification): void {
  outbox.push(item);
  if (outbox.length > MAX_OUTBOX) outbox.splice(0, outbox.length - MAX_OUTBOX);
}

// ---- Creating notifications -----------------------------------------------------------------------------------------------------

/**
 * Creates the notifications for one trip event: one per account linked to the rider (whoever pays, plus guardians with accounts).
 * Safe to call twice for the same event: the second call creates nothing.
 */
export function notifyTripEvent(db: Db, n: TripNotice): CreatedNotification[] {
  const trip = db.select({ riderId: trips.riderId, direction: trips.direction, subscriptionId: trips.subscriptionId }).from(trips).where(eq(trips.id, n.tripId)).get();
  if (!trip) return [];
  const rider = db.select({ name: riders.name }).from(riders).where(eq(riders.id, trip.riderId)).get();
  const sub = db.select({ ownerUserId: subscriptions.ownerUserId, destinationPlaceId: subscriptions.destinationPlaceId }).from(subscriptions).where(eq(subscriptions.id, trip.subscriptionId)).get();
  if (!rider || !sub) return [];
  const destination = db.select({ label: places.label }).from(places).where(eq(places.id, sub.destinationPlaceId)).get()?.label ?? "the destination";

  const text = describeTripEvent(n.type, { firstName: rider.name.split(" ")[0]!, direction: trip.direction, destination }, n.at, n.context);
  if (!text) return [];

  const created: CreatedNotification[] = [];
  for (const userId of recipientsFor(db, trip.riderId, sub.ownerUserId)) {
    const row = {
      id: `nt_${n.eventId}_${userId}`, userId, tripId: n.tripId, type: `trip_${n.type}`, title: text.title, body: text.body,
      dedupeKey: `evt:${n.eventId}:${userId}`, priority: text.priority, readAt: null, createdAt: n.at,
    };
    if (db.insert(notifications).values(row).onConflictDoNothing().run().changes > 0) {
      const item: CreatedNotification = { id: row.id, userId, type: row.type, title: row.title, body: row.body, tripId: n.tripId, priority: text.priority, createdAt: n.at, readAt: null };
      created.push(item);
      queueForPush(item);
    }
  }
  return created;
}

/** The accounts that operations staff sign in with, for alerts. */
export function opsUserIds(db: Db): string[] {
  return db.select({ id: users.id }).from(users).where(eq(users.role, "ops_admin")).all().map((u) => u.id).sort();
}
