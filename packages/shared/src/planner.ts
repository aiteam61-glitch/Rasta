import type { Direction } from "./schedule.js";
import type { RideMode, VehicleType } from "./pricing.js";

/**
 * Planner configuration (PRD section 8). Every number here can be changed without touching the algorithm.
 * Travel times use straight-line distance and a speed assumption (Demo: no routing service is called).
 */
export interface PlannerWeights {
  continuity: number;
  proximity: number;
  reliability: number;
  capacityFit: number;
}

export interface PlannerConfig {
  /** Scoring weights. They are normalised, so they do not have to add up to 1. */
  weights: PlannerWeights;
  /** Trips whose pickup windows start within this many minutes of the first in a cluster are grouped together. */
  groupWindowMinutes: number;
  /** Hard limit on how long one rider may be in the vehicle. */
  maxRideMinutes: number;
  speedKmph: number;
  /** Multiplies straight-line distance to approximate road distance. */
  roadFactor: number;
  /** Boarding or alighting time at each stop. */
  dwellMinutes: number;
  /** Gap a driver needs between the end of one route and the start of the next. */
  turnaroundMinutes: number;
  /** Deadhead of this many minutes or more scores zero for proximity. */
  proximityMaxMinutes: number;
  /** Standby drivers are held back for disruptions; with this on they are used only when nobody else qualifies. */
  standbyAsLastResort: boolean;
}

export const DEFAULT_PLANNER_CONFIG: PlannerConfig = {
  weights: { continuity: 0.4, proximity: 0.3, reliability: 0.2, capacityFit: 0.1 },
  groupWindowMinutes: 10,
  maxRideMinutes: 45,
  speedKmph: 22,
  roadFactor: 1.3,
  dwellMinutes: 2,
  turnaroundMinutes: 10,
  proximityMaxMinutes: 20,
  standbyAsLastResort: true,
};

// ---- Planner results, shared by the API and the ops screen ---------------------------------------------------------

export interface ScoreBreakdown {
  continuity: number;
  proximity: number;
  reliability: number;
  capacityFit: number;
  total: number;
  weights: PlannerWeights;
}

export interface DriverNote {
  driverId: string;
  driverName: string;
  outcome: "selected" | "excluded" | "not_selected";
  /** Why: the hard constraint that excluded the driver, or the score of a driver who was not chosen. */
  reason: string;
  score?: number;
}

export interface PlanStop {
  seq: number;
  tripId: string | null;
  riderName: string | null;
  placeId: string;
  kind: "home" | "destination";
  label: string;
  lat: number;
  lng: number;
  stopType: "pickup" | "dropoff";
  /** Planned arrival, ISO UTC. */
  plannedTime: string;
}

export interface PlannedRouteView {
  id: string;
  groupKey: string;
  direction: Direction;
  vehicleClass: VehicleType;
  driverId: string;
  driverName: string;
  vehicleId: string;
  vehicleType: VehicleType;
  registration: string;
  capacity: number;
  tripIds: string[];
  stops: PlanStop[];
  startsAt: string;
  endsAt: string;
  deadheadMinutes: number;
  /** Minutes each rider spends in the vehicle. */
  rideMinutes: Record<string, number>;
  score: ScoreBreakdown;
  /** The "why this driver" explanation, in plain language. */
  explanation: string;
  driverNotes: DriverNote[];
}

export interface PlannedGroupView {
  key: string;
  destinationLabel: string;
  direction: Direction;
  vehicleClass: VehicleType;
  windowStart: string;
  windowEnd: string;
  trips: { tripId: string; riderName: string; windowStart: string; windowEnd: string; mode: RideMode; approvedPoolId: string | null }[];
}

export interface UnassignedView {
  tripId: string;
  riderName: string;
  direction: Direction;
  windowStart: string;
  vehicleClass: VehicleType;
  reason: string;
  /** What operations can do about it. */
  action: string;
  driverNotes: DriverNote[];
}

export interface PlannerResultView {
  groups: PlannedGroupView[];
  routes: PlannedRouteView[];
  unassigned: UnassignedView[];
  warnings: string[];
  travelSource: "straight_line_estimate" | "cached_matrix";
}

export interface PlannerRunView extends PlannerResultView {
  id: string;
  serviceDate: string;
  /** A preview changes nothing and is not saved. */
  status: "committed" | "preview";
  createdAt: string;
  actorUserId: string | null;
  inputTrips: number;
  assignedTrips: number;
  executionMs: number;
  config: PlannerConfig;
}

export interface PlannerRunSummary {
  id: string;
  serviceDate: string;
  status: "committed";
  createdAt: string;
  inputTrips: number;
  routeCount: number;
  assignedTrips: number;
  unassignedCount: number;
}
