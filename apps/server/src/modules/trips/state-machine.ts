import { TRIP_STATE_LABELS, canTransition, type DriverActionName, type TripEventType, type TripState } from "@rasta/shared";

/**
 * The trip state machine (PRD section 9) as the driver uses it.
 * Pure: it only maps (action, current state) to the next state and the event to record. Every result is also checked
 * against TRIP_TRANSITIONS, so this table can never allow a move the PRD does not.
 */
export interface Transition {
  to: TripState;
  event: TripEventType;
}

function candidate(action: DriverActionName, from: TripState): Transition | null {
  switch (action) {
    case "start":
      return from === "assigned" ? { to: "en_route", event: "en_route" } : null;
    case "arrive":
      // The same button means "arrived at pickup" or "arrived at the drop-off", depending on where the rider is.
      if (from === "en_route") return { to: "at_pickup", event: "arrived_pickup" };
      if (from === "in_transit") return { to: "at_destination", event: "arrived_destination" };
      return null;
    case "board":
      return from === "at_pickup" ? { to: "boarded", event: "boarded" } : null;
    case "no_show":
      return from === "at_pickup" ? { to: "no_show", event: "no_show" } : null;
    case "drop":
      return from === "at_destination" ? { to: "completed", event: "dropped" } : null;
    case "cant_do":
      // Not yet picked up: the assignment is withdrawn. Already under way: operations has to step in.
      // Riders in transit cannot be abandoned, and section 9 has no such transition.
      if (from === "assigned") return { to: "reassigned", event: "reassigned" };
      if (from === "en_route" || from === "at_pickup" || from === "boarded" || from === "at_destination") return { to: "exception", event: "exception" };
      return null;
  }
}

/** The transition for this action from this state, or null when the state machine does not allow it. */
export function driverTransition(action: DriverActionName, from: TripState): Transition | null {
  const t = candidate(action, from);
  if (!t) return null;
  if (!canTransition(from, t.to)) throw new Error(`State table bug: ${action} from ${from} to ${t.to} is not allowed by the PRD state machine`);
  return t;
}

/** After the last pickup is resolved, riders who boarded are on their way. */
export function autoInTransit(from: TripState): Transition | null {
  return from === "boarded" && canTransition("boarded", "in_transit") ? { to: "in_transit", event: "in_transit" } : null;
}

const ACTION_VERB: Record<DriverActionName, string> = {
  start: "start this route",
  arrive: "confirm arrival",
  board: "mark this rider boarded",
  no_show: "mark this rider as a no-show",
  drop: "mark this rider dropped off",
  cant_do: "give up this route",
};

/** A plain-language reason an action was refused, naming the state the rider is in. */
export function refusalMessage(action: DriverActionName, from: TripState): string {
  const now = TRIP_STATE_LABELS[from].toLowerCase();
  if (action === "cant_do" && from === "in_transit") return "Riders are on board. Finish the trip or call operations: this route cannot be given up while it is under way.";
  return `You can't ${ACTION_VERB[action]} now: this trip is "${now}".`;
}

// ---- Route progress -----------------------------------------------------------------------------------------------------

export interface StopRef {
  seq: number;
  stopType: "pickup" | "dropoff";
  /** The rider's trip, or null for a stop shared by every rider (the school gate, or the destination). */
  tripId: string | null;
}
export interface TripRef {
  id: string;
  state: TripState;
}
export interface StopNeeds {
  arrive: string[];
  board: string[];
  drop: string[];
}

export const FINAL_STATES: TripState[] = ["completed", "no_show", "skipped", "cancelled"];

/** What is still to be done at a stop. A stop with nothing left is resolved. */
export function stopNeeds(stop: StopRef, trips: TripRef[]): StopNeeds {
  const here = stop.tripId ? trips.filter((t) => t.id === stop.tripId) : trips;
  const pickup = stop.stopType === "pickup";
  return {
    arrive: here.filter((t) => (pickup ? t.state === "en_route" : t.state === "in_transit")).map((t) => t.id),
    board: pickup ? here.filter((t) => t.state === "at_pickup").map((t) => t.id) : [],
    drop: pickup ? [] : here.filter((t) => t.state === "at_destination").map((t) => t.id),
  };
}
export const hasNeeds = (n: StopNeeds) => n.arrive.length + n.board.length + n.drop.length > 0;

/** The first stop, in route order, that still has something to do. */
export function nextStop<S extends StopRef>(stops: S[], trips: TripRef[]): { stop: S; needs: StopNeeds } | null {
  for (const stop of [...stops].sort((a, b) => a.seq - b.seq)) {
    const needs = stopNeeds(stop, trips);
    if (hasNeeds(needs)) return { stop, needs };
  }
  return null;
}

/** The one big action to offer: arrive first, then board (one rider at a time), then drop. */
export function primaryAction(needs: StopNeeds): { action: "arrive" | "board" | "drop"; tripIds: string[] } | null {
  if (needs.arrive.length > 0) return { action: "arrive", tripIds: needs.arrive };
  if (needs.board.length > 0) return { action: "board", tripIds: [needs.board[0]!] };
  if (needs.drop.length > 0) return { action: "drop", tripIds: needs.drop };
  return null;
}

export const routeStarted = (trips: TripRef[]) => trips.some((t) => t.state !== "assigned" && t.state !== "scheduled");
export const routeFinished = (trips: TripRef[]) => trips.length > 0 && trips.every((t) => FINAL_STATES.includes(t.state));

/** Riders to move to in_transit: everyone has been picked up or marked no-show, and some riders are on board. */
export function ridersToSetInTransit(trips: TripRef[]): string[] {
  const waiting = trips.some((t) => t.state === "assigned" || t.state === "en_route" || t.state === "at_pickup");
  return waiting ? [] : trips.filter((t) => t.state === "boarded").map((t) => t.id);
}

const BEYOND_PICKUP: TripState[] = ["boarded", "in_transit", "at_destination", "completed", "no_show", "skipped", "cancelled"];

/** Nothing is left to do at this stop. A shared stop (school gate, destination) is done when it is done for every rider. */
export function stopDone(stop: StopRef, trips: TripRef[]): boolean {
  const here = stop.tripId ? trips.filter((t) => t.id === stop.tripId) : trips;
  if (here.length === 0) return true;
  return stop.stopType === "pickup" ? here.every((t) => BEYOND_PICKUP.includes(t.state)) : here.every((t) => FINAL_STATES.includes(t.state));
}
