import { z } from "zod";
import type { Direction } from "./schedule.js";
import type { TripState } from "./trip.js";
import type { LivePosition } from "./tracking.js";
import { DRIVER_CANT_DO_REASONS } from "./tracking.js";

/**
 * Dispatch recovery (PRD 8.4, DSP-06/07, section 24). When a driver cannot do a route, look for a replacement in a fixed order:
 * 1. the standby driver, 2. the nearest eligible driver with enough seats, 3. a simulated partner-fleet candidate, else an explicit
 * unresolved exception. A replacement is never claimed unless it is confirmed and saved.
 */
export const DISPATCH_CONFIG = {
  /** A replacement more than this far from the first pickup (in minutes of driving) is too far to be useful. */
  maxDeadheadMinutes: 30,
  /** Demo only: no partner fleet is booked for real. */
  partnerFleet: { name: "Metro Partner Fleet (simulated)", vehicleClasses: ["car", "van"] as const, seats: 6, etaMinutes: 25 },
} as const;

/** A larger vehicle may stand in for a smaller one that was booked (an auto rider can ride in a car or van), never the other way round. */
export const VEHICLE_RANK = { auto: 1, car: 2, van: 3 } as const;

export const INCIDENT_KINDS = ["driver_cancelled", "vehicle_issue", "delay", "safety", "handover", "other"] as const;
export type IncidentKind = (typeof INCIDENT_KINDS)[number];
export const INCIDENT_KIND_LABELS: Record<IncidentKind, string> = {
  driver_cancelled: "Driver cancelled",
  vehicle_issue: "Vehicle issue",
  delay: "Route delay",
  safety: "Safety concern",
  handover: "Handover not completed",
  other: "Other",
};

/** open: recorded, nothing run. recovered: a replacement driver is confirmed. unresolved: no confirmed replacement (service at risk). closed: outcome and remedy recorded. */
export const INCIDENT_STATUSES = ["open", "recovered", "unresolved", "closed"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
export const INCIDENT_STATUS_LABELS: Record<IncidentStatus, string> = {
  open: "Open",
  recovered: "Replacement confirmed",
  unresolved: "Unresolved: service at risk",
  closed: "Closed",
};

export const REMEDIES = ["replacement_confirmed", "partner_fleet", "alternative_time", "credit", "refund", "other"] as const;
export type Remedy = (typeof REMEDIES)[number];
export const REMEDY_LABELS: Record<Remedy, string> = {
  replacement_confirmed: "Replacement confirmed",
  partner_fleet: "Partner fleet arranged",
  alternative_time: "Alternative time offered",
  credit: "Credit offered",
  refund: "Refund offered",
  other: "Other remedy",
};

export const simulateCancellationSchema = z.object({
  routeId: z.string().trim().min(1, "Pick a route").max(120),
  reason: z.enum(DRIVER_CANT_DO_REASONS, { error: "Pick a reason" }),
  /** What the simulated partner fleet answers if it is asked. */
  partnerFleet: z.enum(["available", "unavailable"]).default("available"),
});
export type SimulateCancellationRequest = z.infer<typeof simulateCancellationSchema>;

export const openIncidentSchema = z.object({
  kind: z.enum(INCIDENT_KINDS, { error: "Pick a kind" }),
  severity: z.enum(["normal", "high"]).default("normal"),
  title: z.string().trim().min(3, "Give the incident a short title").max(120),
  detail: z.string().trim().max(500).optional(),
  /** The route it affects, when there is one. */
  routeId: z.string().trim().min(1).max(120).optional(),
});
export type OpenIncidentRequest = z.infer<typeof openIncidentSchema>;

export const closeIncidentSchema = z.object({
  remedy: z.enum(REMEDIES, { error: "Record the outcome" }),
  note: z.string().trim().min(3, "Add a note about what was decided").max(500),
});
export type CloseIncidentRequest = z.infer<typeof closeIncidentSchema>;

export const recoverIncidentSchema = z.object({
  partnerFleet: z.enum(["available", "unavailable"]).optional(),
});

// ---- The reasoning log ----------------------------------------------------------------------------------------------------------

export type RecoveryStepKey = "standby" | "nearest" | "partner";

export interface RecoveryCandidate {
  step: RecoveryStepKey;
  /** Null for the simulated partner fleet. */
  driverId: string | null;
  name: string;
  vehicle: string;
  verdict: "selected" | "feasible" | "rejected";
  /** Plain language: the hard constraint that failed, or why this one was chosen. */
  reason: string;
  deadheadMinutes: number | null;
  score: number | null;
}

export interface RecoveryStepLog {
  step: RecoveryStepKey;
  title: string;
  /** assigned: a replacement was confirmed here. proposed: a simulated offer exists but nothing is confirmed. none: nobody qualified. skipped: an earlier step already succeeded. */
  outcome: "assigned" | "proposed" | "none" | "skipped";
  summary: string;
  candidates: RecoveryCandidate[];
}

export type RecoveryOutcome = "standby" | "nearest" | "partner_proposed" | "unresolved";

export interface RecoveryLog {
  at: string;
  attempt: number;
  outcome: RecoveryOutcome;
  /** One sentence for the exception queue. */
  summary: string;
  steps: RecoveryStepLog[];
  newRouteId: string | null;
  newDriverId: string | null;
  /** Riders who cannot be replaced by a new pickup (already on board). Operations has to arrange a safe transfer. */
  manualTripIds: string[];
  /** Constraints re-checked on the rebuilt route. */
  checks: string[];
}

// ---- Views --------------------------------------------------------------------------------------------------------------------

export interface AffectedRider {
  tripId: string;
  riderName: string;
  direction: Direction;
  windowStart: string;
  windowEnd: string;
  state: TripState;
  stateLabel: string;
  /** The driver now assigned, if any. */
  driverName: string | null;
  /** True when a person has to step in: the rider is already on board, or nobody has been found. */
  needsAttention: boolean;
}

export interface IncidentView {
  id: string;
  kind: IncidentKind;
  kindLabel: string;
  source: "driver" | "ops_simulated" | "ops_manual";
  status: IncidentStatus;
  statusLabel: string;
  severity: "normal" | "high";
  title: string;
  detail: string | null;
  serviceDate: string;
  routeId: string | null;
  driverName: string | null;
  openedBy: string | null;
  createdAt: string;
  resolvedAt: string | null;
  closedAt: string | null;
  remedy: Remedy | null;
  closeNote: string | null;
  attempts: number;
  recovery: RecoveryLog | null;
  affected: AffectedRider[];
  /** What the simulated partner fleet will answer on the next attempt. */
  partnerFleet: "available" | "unavailable";
  /** Plain-language next step for operations. */
  nextAction: string;
}

export interface LiveStop {
  seq: number;
  label: string;
  lat: number;
  lng: number;
  stopType: "pickup" | "dropoff";
  done: boolean;
}

export interface LiveRouteView {
  routeId: string;
  driverId: string | null;
  driverName: string | null;
  vehicle: string;
  direction: Direction;
  started: boolean;
  startsAt: string;
  endsAt: string;
  position: LivePosition | null;
  riders: { tripId: string; riderName: string; state: TripState; stateLabel: string }[];
  stops: LiveStop[];
  /** Replaced the route of a driver who cancelled. */
  replacement: boolean;
  /** Can be used for "Simulate driver cancellation": it has riders who have not yet been picked up. */
  cancellable: boolean;
}

export interface OpsLiveResponse {
  now: string;
  today: string;
  routes: LiveRouteView[];
  /** Open and unresolved first, then recently recovered, then closed. */
  incidents: IncidentView[];
  counts: { activeRoutes: number; unresolved: number; open: number; recovered: number };
  partnerFleet: { name: string };
}
