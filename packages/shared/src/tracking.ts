import { z } from "zod";
import type { Direction } from "./schedule.js";
import type { TripState } from "./trip.js";
import type { HandoverView } from "./handover.js";

/** Live tracking rules (PRD 7.5 and Simple PRD section 6). */
export const STALE_AFTER_SECONDS = 20;
/** Within this distance of the next stop the driver is asked to confirm arrival. The driver's confirmation, not GPS, changes the trip state. */
export const GEOFENCE_METERS = 100;
export const LOCATION_INTERVAL_MS = 3000;
/** A position that implies faster travel than this since the last one is rejected as impossible. */
export const MAX_PLAUSIBLE_SPEED_KMPH = 120;

/** Socket.IO event names. The driver client sends `driverLocation`; the server sends everything else. */
export const SOCKET_EVENTS = {
  driverLocation: "driver:location",
  arrivalPrompt: "driver:arrival_prompt",
  tripLocation: "trip:location",
  tripState: "trip:state",
  tripStale: "trip:stale",
  opsLocation: "ops:location",
  opsState: "ops:state",
  /** A new in-app notification for the signed-in user (sent to that user's own room only). */
  notificationNew: "notification:new",
  /** A rider raised an SOS: sent to operations. */
  opsSos: "ops:sos",
  /** An incident was opened, recovered, left unresolved or closed: sent to operations. */
  opsIncident: "ops:incident",
} as const;

const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);

/** What a driver client (a phone, or the simulator) sends over the socket. Validated again on the server. */
export const locationMessageSchema = z.object({
  lat,
  lng,
  accuracy: z.number().min(0).max(5000).optional(),
  speedKmph: z.number().min(0).max(300).optional(),
  heading: z.number().min(0).max(360).optional(),
  /** When the device took the reading. The server also records when it received it. */
  recordedAt: z.string().datetime().optional(),
  /** Labels the data: simulated positions are shown with a Demo label and are never real safety monitoring. */
  source: z.enum(["device", "simulator"]).default("device"),
});
export type LocationMessage = z.infer<typeof locationMessageSchema>;

export const DRIVER_CANT_DO_REASONS = ["vehicle_breakdown", "driver_unwell", "family_emergency", "accident", "other"] as const;
export type CantDoReason = (typeof DRIVER_CANT_DO_REASONS)[number];
export const CANT_DO_LABELS: Record<CantDoReason, string> = {
  vehicle_breakdown: "Vehicle breakdown",
  driver_unwell: "I am unwell",
  family_emergency: "Family emergency",
  accident: "Accident or road blockage",
  other: "Another reason",
};

const key = z.string().min(8, "Missing idempotency key").max(80);
const tripIds = z.array(z.string().min(1).max(120)).min(1).max(12);
const locationHint = z.object({ lat, lng, accuracy: z.number().min(0).max(5000).optional() }).optional();

/** Every driver write. `idempotencyKey` makes a retried tap safe: the same key never records an action twice. */
export const driverActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), idempotencyKey: key, location: locationHint }),
  z.object({ action: z.literal("arrive"), idempotencyKey: key, tripIds, location: locationHint }),
  z.object({ action: z.literal("board"), idempotencyKey: key, tripIds, location: locationHint, boardedBy: z.enum(["tap", "qr"]).optional() }),
  z.object({ action: z.literal("no_show"), idempotencyKey: key, tripIds, location: locationHint }),
  z.object({ action: z.literal("drop"), idempotencyKey: key, tripIds, location: locationHint }),
  z.object({ action: z.literal("cant_do"), idempotencyKey: key, reason: z.enum(DRIVER_CANT_DO_REASONS, { error: "Pick a reason" }), note: z.string().trim().max(200).optional(), location: locationHint }),
]);
export type DriverActionRequest = z.infer<typeof driverActionSchema>;
export type DriverActionName = DriverActionRequest["action"];

// ---- Views shared by the API and the apps -------------------------------------------------------------------------------

export interface LivePosition {
  lat: number;
  lng: number;
  recordedAt: string;
  receivedAt: string;
  secondsAgo: number;
  stale: boolean;
  source: "device" | "simulator";
}

export interface DriverStopRider {
  tripId: string;
  /** First name only: a driver sees the minimum needed to find and recognise the rider. */
  firstName: string;
  state: TripState;
  stateLabel: string;
  /** At a home drop-off for a child: where the guardian handover stands. Absent for everyone else. */
  handover?: HandoverView | null;
}

export interface DriverStopView {
  seq: number;
  kind: "home" | "destination";
  stopType: "pickup" | "dropoff";
  label: string;
  address: string;
  gateNote: string | null;
  lat: number;
  lng: number;
  plannedTime: string;
  /** Nothing is left to do at this stop. */
  done: boolean;
  riders: DriverStopRider[];
}

export interface NextStepView {
  stopSeq: number;
  /** "Stop 2 of 4". */
  progress: string;
  title: string;
  detail: string;
  primary: { action: "start" | "arrive" | "board" | "drop"; label: string; tripIds: string[] } | null;
  /** Riders at this stop who have arrived and may be marked no-show. */
  noShow: { tripId: string; firstName: string }[];
  distanceMeters: number | null;
  etaMinutes: number | null;
  /** Set when the vehicle is inside the geofence of a stop it has not yet confirmed arrival at. */
  arrivalPrompt: { distanceMeters: number; message: string } | null;
}

export interface DriverRouteView {
  id: string;
  serviceDate: string;
  /** The date the first pickup actually happens (the next morning for a night shift's return). */
  pickupDate: string;
  direction: Direction;
  status: "draft" | "published" | "locked" | "completed" | "cancelled";
  startsAt: string;
  endsAt: string;
  vehicle: { type: string; registration: string; capacity: number };
  started: boolean;
  completed: boolean;
  canStart: boolean;
  startBlockedReason: string | null;
  stops: DriverStopView[];
  next: NextStepView | null;
  position: LivePosition | null;
}

export interface DriverRoutesResponse {
  today: string;
  now: string;
  routes: DriverRouteView[];
}

export interface DriverActionResult {
  routeId: string;
  /** True when this key had already been used: nothing new was recorded. */
  replayed: boolean;
  changes: { tripId: string; from: TripState; to: TripState; eventType: string }[];
  route: DriverRouteView;
}

/** The driver as a rider sees them. Shown only once a driver is confirmed for the trip. */
export interface DriverCard {
  name: string;
  /** There are no real photos in the prototype: the app draws initials and labels them as a demo placeholder. */
  initials: string;
  vehicleType: string;
  registration: string;
  /** Only while the trip is confirmed or under way; null before and after. Demo numbers are fictitious. */
  phone: string | null;
  verification: {
    /** True when the driver is approved and every required document is on file and in date. Seeded demo records, not a real background check. */
    approved: boolean;
    label: string;
    detail: string;
  };
}

export interface TimelineStep {
  key: "left_home" | "boarded" | "on_the_way" | "arrived";
  label: string;
  done: boolean;
  /** The step happening now. */
  current: boolean;
  /** When it happened, from the trip's saved events. */
  at: string | null;
  detail: string | null;
}

export interface TripPlace {
  label: string;
  lat: number;
  lng: number;
}

export interface TripLiveView {
  tripId: string;
  state: TripState;
  stateLabel: string;
  direction: Direction;
  riderFirstName: string;
  /** The trip is under way, so a position may be shared with you. */
  active: boolean;
  position: LivePosition | null;
  /** Minutes along the remaining route to this rider's next stop (their pickup, or their drop-off). A straight-line estimate. */
  etaMinutes: number | null;
  distanceMeters: number | null;
  assignment: { driverName: string; vehicleType: string; registration: string } | null;
  driver: DriverCard | null;
  timeline: TimelineStep[];
  /** Only this rider's own pickup and destination: never other riders' homes. */
  pickup: TripPlace | null;
  destination: TripPlace | null;
  /** Plain-language note when the trip has a problem (no-show, exception, cancelled). */
  banner: string | null;
  /** SOS can be raised only while the ride is under way. */
  canSos: boolean;
}

/** What operations receives when a rider raises an SOS. Operations is privileged, so it names the rider. */
export interface OpsSosEvent {
  eventId: string;
  tripId: string;
  at: string;
  riderName: string;
  raisedBy: string;
  driverName: string | null;
  routePlanId: string | null;
  vehiclePosition: { lat: number; lng: number; receivedAt: string } | null;
}

export const sosSchema = z.object({ idempotencyKey: key, location: locationHint });
export interface SosResult {
  eventId: string;
  at: string;
  /** True when an SOS for this ride was raised moments ago, so nothing new was created. */
  alreadyRaised: boolean;
}

export type NotificationPriority = "normal" | "high";
export interface NotificationView {
  id: string;
  type: string;
  title: string;
  body: string;
  tripId: string | null;
  priority: NotificationPriority;
  createdAt: string;
  readAt: string | null;
}
export interface NotificationFeed {
  notifications: NotificationView[];
  unread: number;
}

/** Payloads the server sends to riders, guardians and ops. A rider's payload names only that rider's own trip. */
export interface TripLocationEvent {
  tripId: string;
  lat: number;
  lng: number;
  distanceMeters: number | null;
  recordedAt: string;
  receivedAt: string;
  source: "device" | "simulator";
  etaMinutes: number | null;
}
export interface TripStateEvent {
  tripId: string;
  state: TripState;
  stateLabel: string;
  eventType: string;
  at: string;
}
export interface TripStaleEvent {
  tripId: string;
  lastUpdatedAt: string;
}
export interface OpsLocationEvent {
  routePlanId: string;
  driverId: string;
  tripIds: string[];
  lat: number;
  lng: number;
  recordedAt: string;
  receivedAt: string;
  source: "device" | "simulator";
}
