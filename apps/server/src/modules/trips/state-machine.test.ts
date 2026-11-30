import { describe, expect, it } from "vitest";
import { TRIP_STATES, TRIP_TRANSITIONS, canTransition, type DriverActionName, type TripState } from "@rasta/shared";
import {
  autoInTransit, driverTransition, nextStop, primaryAction, refusalMessage, ridersToSetInTransit, routeFinished, routeStarted, stopNeeds,
  type StopRef, type TripRef,
} from "./state-machine.js";

const ACTIONS: DriverActionName[] = ["start", "arrive", "board", "no_show", "drop", "cant_do"];

describe("driver actions as state transitions", () => {
  it("never allows a move the PRD state machine does not", () => {
    for (const action of ACTIONS) {
      for (const from of TRIP_STATES) {
        const t = driverTransition(action, from);
        if (t) expect(canTransition(from, t.to), `${action} from ${from} to ${t.to}`).toBe(true);
      }
    }
  });

  it("never moves a trip out of a final state", () => {
    for (const from of ["completed", "skipped", "cancelled", "no_show"] as TripState[]) {
      expect(TRIP_TRANSITIONS[from]).toEqual([]);
      for (const action of ACTIONS) expect(driverTransition(action, from), `${action} from ${from}`).toBeNull();
    }
  });

  it("walks the happy path one step at a time, recording the matching event", () => {
    const path: [DriverActionName, TripState, TripState, string][] = [
      ["start", "assigned", "en_route", "en_route"],
      ["arrive", "en_route", "at_pickup", "arrived_pickup"],
      ["board", "at_pickup", "boarded", "boarded"],
      ["arrive", "in_transit", "at_destination", "arrived_destination"],
      ["drop", "at_destination", "completed", "dropped"],
    ];
    for (const [action, from, to, event] of path) expect(driverTransition(action, from)).toEqual({ to, event });
    expect(autoInTransit("boarded")).toEqual({ to: "in_transit", event: "in_transit" });
  });

  it("refuses every skipped step", () => {
    expect(driverTransition("board", "en_route")).toBeNull(); // must arrive first
    expect(driverTransition("board", "assigned")).toBeNull();
    expect(driverTransition("drop", "boarded")).toBeNull(); // must be in transit and arrive first
    expect(driverTransition("drop", "in_transit")).toBeNull();
    expect(driverTransition("start", "en_route")).toBeNull(); // already started
    expect(driverTransition("arrive", "assigned")).toBeNull();
    expect(driverTransition("arrive", "boarded")).toBeNull();
    expect(driverTransition("no_show", "boarded")).toBeNull(); // cannot no-show a rider who is on board
    expect(driverTransition("no_show", "en_route")).toBeNull();
  });

  it("only offers no-show to a rider who has been waited for", () => {
    expect(driverTransition("no_show", "at_pickup")).toEqual({ to: "no_show", event: "no_show" });
    expect(TRIP_STATES.filter((s) => driverTransition("no_show", s))).toEqual(["at_pickup"]);
  });

  it("the same Arrived button means pickup or drop-off arrival, by where the rider is", () => {
    expect(driverTransition("arrive", "en_route")?.to).toBe("at_pickup");
    expect(driverTransition("arrive", "in_transit")?.to).toBe("at_destination");
  });

  it("'cannot do this trip': withdraws an assignment, escalates a started trip, never abandons riders in transit", () => {
    expect(driverTransition("cant_do", "assigned")).toEqual({ to: "reassigned", event: "reassigned" });
    for (const from of ["en_route", "at_pickup", "boarded", "at_destination"] as TripState[]) expect(driverTransition("cant_do", from)).toEqual({ to: "exception", event: "exception" });
    expect(driverTransition("cant_do", "in_transit")).toBeNull();
    expect(refusalMessage("cant_do", "in_transit")).toContain("Riders are on board");
  });

  it("auto in-transit applies to boarded riders only", () => {
    for (const s of TRIP_STATES) expect(autoInTransit(s) !== null).toBe(s === "boarded");
  });

  it("explains a refusal in plain language, naming the state", () => {
    expect(refusalMessage("board", "en_route")).toBe(`You can't mark this rider boarded now: this trip is "driver is on the way".`);
    expect(refusalMessage("drop", "boarded")).toContain("passenger on board");
  });
});

// ---- Route progress ------------------------------------------------------------------------------------------------------

const outbound: StopRef[] = [
  { seq: 0, stopType: "pickup", tripId: "a" },
  { seq: 1, stopType: "pickup", tripId: "b" },
  { seq: 2, stopType: "dropoff", tripId: null },
];
const returnRoute: StopRef[] = [
  { seq: 0, stopType: "pickup", tripId: null },
  { seq: 1, stopType: "dropoff", tripId: "a" },
  { seq: 2, stopType: "dropoff", tripId: "b" },
];
const trips = (a: TripState, b: TripState): TripRef[] => [{ id: "a", state: a }, { id: "b", state: b }];

describe("what is next on a route", () => {
  it("outbound: arrive, board, then the next rider, then the shared destination", () => {
    expect(nextStop(outbound, trips("en_route", "en_route"))!.stop.seq).toBe(0);
    expect(primaryAction(nextStop(outbound, trips("en_route", "en_route"))!.needs)).toEqual({ action: "arrive", tripIds: ["a"] });
    expect(primaryAction(nextStop(outbound, trips("at_pickup", "en_route"))!.needs)).toEqual({ action: "board", tripIds: ["a"] });
    expect(nextStop(outbound, trips("boarded", "en_route"))!.stop.seq).toBe(1);
    expect(nextStop(outbound, trips("boarded", "no_show"))).toBeNull(); // nothing yet: the system must move boarded riders to in transit
    expect(primaryAction(nextStop(outbound, trips("in_transit", "in_transit"))!.needs)).toEqual({ action: "arrive", tripIds: ["a", "b"] });
    expect(primaryAction(nextStop(outbound, trips("at_destination", "at_destination"))!.needs)).toEqual({ action: "drop", tripIds: ["a", "b"] });
  });

  it("return: one arrival at the school gate covers every rider, then home drop-offs one at a time", () => {
    expect(primaryAction(nextStop(returnRoute, trips("en_route", "en_route"))!.needs)).toEqual({ action: "arrive", tripIds: ["a", "b"] });
    expect(primaryAction(nextStop(returnRoute, trips("at_pickup", "at_pickup"))!.needs)).toEqual({ action: "board", tripIds: ["a"] });
    expect(nextStop(returnRoute, trips("in_transit", "in_transit"))!.stop.seq).toBe(1);
    expect(primaryAction(nextStop(returnRoute, trips("at_destination", "in_transit"))!.needs)).toEqual({ action: "drop", tripIds: ["a"] });
    expect(nextStop(returnRoute, trips("completed", "in_transit"))!.stop.seq).toBe(2);
    expect(nextStop(returnRoute, trips("completed", "completed"))).toBeNull();
  });

  it("a stop with a rider's own trip ignores the other riders", () => {
    expect(stopNeeds(outbound[0]!, trips("at_pickup", "en_route"))).toEqual({ arrive: [], board: ["a"], drop: [] });
    expect(stopNeeds(outbound[1]!, trips("at_pickup", "en_route"))).toEqual({ arrive: ["b"], board: [], drop: [] });
  });

  it("moves boarded riders to in transit only once nobody is left to pick up", () => {
    expect(ridersToSetInTransit(trips("boarded", "en_route"))).toEqual([]);
    expect(ridersToSetInTransit(trips("boarded", "at_pickup"))).toEqual([]);
    expect(ridersToSetInTransit(trips("boarded", "boarded"))).toEqual(["a", "b"]);
    expect(ridersToSetInTransit(trips("boarded", "no_show"))).toEqual(["a"]);
    expect(ridersToSetInTransit(trips("no_show", "no_show"))).toEqual([]); // nobody to carry
  });

  it("knows when a route has started and when it is finished", () => {
    expect(routeStarted(trips("assigned", "assigned"))).toBe(false);
    expect(routeStarted(trips("en_route", "assigned"))).toBe(true);
    expect(routeFinished(trips("completed", "no_show"))).toBe(true);
    expect(routeFinished(trips("completed", "in_transit"))).toBe(false);
    expect(routeFinished([])).toBe(false);
  });
});
