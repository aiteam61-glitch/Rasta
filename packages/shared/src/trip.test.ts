import { describe, expect, it } from "vitest";
import { FINAL_TRIP_STATES, TRIP_STATES, TRIP_TRANSITIONS, canTransition } from "./trip.js";

describe("trip state machine", () => {
  it("only references known states", () => {
    for (const next of Object.values(TRIP_TRANSITIONS).flat()) {
      expect(TRIP_STATES).toContain(next);
    }
  });

  it("allows the happy path", () => {
    const path = ["scheduled", "assigned", "en_route", "at_pickup", "boarded", "in_transit", "at_destination", "completed"] as const;
    for (let i = 0; i < path.length - 1; i++) {
      expect(canTransition(path[i]!, path[i + 1]!)).toBe(true);
    }
  });

  it("rejects skipping states and leaving final states", () => {
    expect(canTransition("scheduled", "boarded")).toBe(false);
    expect(FINAL_TRIP_STATES).toEqual(["completed", "skipped", "cancelled", "no_show"]);
    expect(canTransition("completed", "assigned")).toBe(false);
  });
});
