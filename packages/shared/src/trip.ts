/** Trip lifecycle states and allowed transitions, PRD section 9. */
export const TRIP_STATES = [
  "scheduled",
  "assigned",
  "reassigned",
  "en_route",
  "at_pickup",
  "boarded",
  "in_transit",
  "at_destination",
  "completed",
  "skipped",
  "cancelled",
  "no_show",
  "exception",
] as const;

export type TripState = (typeof TRIP_STATES)[number];

export const TRIP_TRANSITIONS: Record<TripState, readonly TripState[]> = {
  scheduled: ["assigned", "skipped", "cancelled"],
  assigned: ["en_route", "reassigned", "skipped", "cancelled"],
  reassigned: ["assigned", "cancelled", "exception"],
  en_route: ["at_pickup", "cancelled", "exception"],
  at_pickup: ["boarded", "no_show", "exception"],
  boarded: ["in_transit", "exception"],
  // deviation and SOS are events recorded while in_transit, not state changes
  in_transit: ["at_destination"],
  at_destination: ["completed", "exception"],
  completed: [],
  skipped: [],
  cancelled: [],
  no_show: [],
  exception: ["reassigned", "completed", "cancelled"],
};

export const FINAL_TRIP_STATES: readonly TripState[] = TRIP_STATES.filter(
  (s) => TRIP_TRANSITIONS[s].length === 0,
);

export function canTransition(from: TripState, to: TripState): boolean {
  return TRIP_TRANSITIONS[from].includes(to);
}

/** Plain-language labels, PRD section 19.7. */
export const TRIP_STATE_LABELS: Record<TripState, string> = {
  scheduled: "Trip scheduled",
  assigned: "Driver confirmed",
  reassigned: "Your driver has changed",
  en_route: "Driver is on the way",
  at_pickup: "Driver has arrived",
  boarded: "Passenger on board",
  in_transit: "On the way to destination",
  at_destination: "Arrived at destination",
  completed: "Trip completed",
  skipped: "Trip skipped",
  cancelled: "Trip cancelled",
  no_show: "Passenger no-show",
  exception: "We're arranging an update",
};
