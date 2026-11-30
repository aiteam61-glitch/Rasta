/** Persisted trip event types, PRD requirement TRK-03. */
export const TRIP_EVENT_TYPES = [
  "scheduled",
  "skipped",
  "assigned",
  "en_route",
  "arrived_pickup",
  "boarded",
  "no_show",
  "in_transit",
  "arrived_destination",
  "dropped",
  "cancelled",
  "reassigned",
  "exception",
  "deviation",
  "sos",
] as const;

export type TripEventType = (typeof TRIP_EVENT_TYPES)[number];
