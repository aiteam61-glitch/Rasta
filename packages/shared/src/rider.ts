import type { Direction } from "./schedule.js";
import type { TripState } from "./trip.js";

/** Response shapes for the rider's Today and schedule screens, shared by the API and the web app. */

export interface SkipEligibility {
  allowed: boolean;
  /** ISO time after which skipping with a credit is no longer possible. */
  cutoffAt: string;
  reason?: "cutoff_passed" | "not_skippable";
  message?: string;
}

export interface TripView {
  id: string;
  serviceDate: string;
  /** The calendar date the pickup happens (differs from serviceDate for a night shift's morning return). */
  pickupDate: string;
  direction: Direction;
  windowStart: string;
  windowEnd: string;
  dayOffset: number;
  state: TripState;
  stateLabel: string;
  note: string | null;
  skip: SkipEligibility;
  creditPaise: number;
  /** The driver and vehicle once the planner has assigned the trip. Seeded demo records, not a real verification. */
  assignment: { driverName: string; vehicleType: string; registration: string } | null;
}

export type DayKind =
  | "ride" | "exam" | "half_day" | "holiday" | "closure" | "skipped" | "paused" | "leave" | "off" | "awaiting_roster" | "none" | "done";

export interface DayTrip {
  direction: Direction;
  windowStart: string;
  windowEnd: string;
  dayOffset: number;
  note?: string;
  /** Present once the trip has been generated. */
  trip?: Pick<TripView, "id" | "state" | "stateLabel" | "skip" | "creditPaise">;
}

export interface DayView {
  date: string;
  weekday: number;
  kind: DayKind;
  /** Plain-language text for the mark, shown with an icon. */
  label: string;
  isToday: boolean;
  trips: DayTrip[];
  skippedDirections: Direction[];
}

export interface RiderPlanSummary {
  id: string;
  plan: string;
  mode: string;
  vehicleClass: string;
  outbound: string;
  return: string | null;
  monthlyPricePaise: number;
  scheduleSource: "fixed" | "hr_roster";
  from: string;
  to: string;
}

export interface TodayRiderView {
  riderId: string;
  name: string;
  kind: "child" | "adult";
  subscription: RiderPlanSummary;
  next: TripView | null;
  today: TripView[];
  upcoming: TripView[];
  /** Why there is no trip today, when there is none. */
  noTripsToday: string | null;
}

export interface TodayResponse {
  now: string;
  today: string;
  riders: TodayRiderView[];
}

export interface ScheduleRiderView {
  riderId: string;
  name: string;
  kind: "child" | "adult";
  subscriptionId: string;
  days: DayView[];
}

export interface ScheduleResponse {
  month: string;
  today: string;
  riders: ScheduleRiderView[];
}

export interface SkipResult {
  tripId: string;
  state: "skipped";
  creditPaise: number;
  alreadySkipped: boolean;
}
