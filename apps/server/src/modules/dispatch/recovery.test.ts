import { describe, expect, it } from "vitest";
import type { PlannerDriver, PlannerPlace, PlannerTrip } from "../planner/planner.js";
import { planRecovery, type RecoveryInput } from "./recovery.js";

const school: PlannerPlace = { id: "pl_school", label: "School", lat: 12.9455, lng: 77.615 };
const home = (id: string, lat: number, lng: number): PlannerPlace => ({ id, label: id, lat, lng });
const trip = (n: number, over: Partial<PlannerTrip> = {}): PlannerTrip => ({
  id: `t${n}`, riderId: `r${n}`, riderName: `Rider ${n}`, direction: "outbound", serviceDate: "2026-11-30", windowStart: "07:15", windowEnd: "07:45", dayOffset: 0,
  vehicleClass: "auto", mode: "solo", approvedPoolId: null, householdKey: "household", home: home(`h${n}`, 12.936 + n * 0.001, 77.606), destination: school, previousDriverId: null, ...over,
});
const driver = (id: string, over: Partial<PlannerDriver> = {}): PlannerDriver => ({
  id, name: id.toUpperCase(), vehicleId: `v_${id}`, vehicleType: "auto", registration: `REG-${id}`, capacity: 3, standby: false, reliability: 0.9, home: { lat: 12.94, lng: 77.607 },
  eligible: true, ineligibleReasons: [], ...over,
});
const base = (over: Partial<RecoveryInput> = {}): RecoveryInput => ({
  serviceDate: "2026-11-30", trips: [trip(1), trip(2)], drivers: [], busy: [], excludeDriverIds: ["gone"], partnerFleet: "available", nowMs: Date.parse("2026-11-30T00:30:00Z"), attempt: 1, ...over,
});

describe("dispatch recovery order (PRD 8.4)", () => {
  it("tries the standby driver first, even when a regular driver is closer", () => {
    const plan = planRecovery(base({
      drivers: [driver("gone"), driver("near", { home: { lat: 12.9365, lng: 77.606 } }), driver("sby", { standby: true, vehicleType: "car", home: { lat: 12.96, lng: 77.62 } })],
    }));
    expect(plan.log.outcome).toBe("standby");
    expect(plan.route?.driverId).toBe("sby");
    expect(plan.log.steps.map((s) => [s.step, s.outcome])).toEqual([["standby", "assigned"], ["nearest", "skipped"], ["partner", "skipped"]]);
    // A car stands in for the booked auto, and the log says so.
    expect(plan.log.steps[0]!.candidates[0]!.reason).toMatch(/car stands in for the booked auto/);
  });

  it("falls back to the nearest eligible driver when the standby cannot take the route, and records why each one was passed over", () => {
    const plan = planRecovery(base({
      drivers: [
        driver("gone"),
        driver("sby", { standby: true, eligible: false, ineligibleReasons: ["Driver status is unavailable"] }),
        driver("far", { home: { lat: 12.97, lng: 77.64 } }),
        driver("near", { home: { lat: 12.9365, lng: 77.606 } }),
        driver("expired", { eligible: false, ineligibleReasons: ["driver licence expired on 2026-11-29"], home: { lat: 12.9361, lng: 77.606 } }),
        driver("tiny", { capacity: 1, home: { lat: 12.9362, lng: 77.606 } }),
      ],
    }));
    expect(plan.log.outcome).toBe("nearest");
    expect(plan.route?.driverId).toBe("near");
    expect(plan.log.steps[0]).toMatchObject({ step: "standby", outcome: "none" });
    expect(plan.log.steps[0]!.candidates[0]).toMatchObject({ verdict: "rejected", reason: "Driver status is unavailable" });
    const by = Object.fromEntries(plan.log.steps[1]!.candidates.map((c) => [c.driverId, c]));
    expect(by["near"]).toMatchObject({ verdict: "selected" });
    expect(by["far"]!.verdict).toBe("feasible"); // eligible, but not the nearest
    expect(by["far"]!.deadheadMinutes!).toBeGreaterThan(by["near"]!.deadheadMinutes!);
    expect(by["expired"]).toMatchObject({ verdict: "rejected" });
    expect(by["expired"]!.reason).toContain("licence expired");
    expect(by["tiny"]!.reason).toContain("seats 1");
    expect(by["gone"]).toMatchObject({ verdict: "rejected", reason: expect.stringContaining("gave this route up") });
  });

  it("never picks a driver who fails a hard constraint, however close they are", () => {
    const busyUntil = { driverId: "busy", startMin: Date.parse("2026-11-30T01:30:00Z") / 60_000, endMin: Date.parse("2026-11-30T02:30:00Z") / 60_000 };
    const plan = planRecovery(base({
      drivers: [driver("gone"), driver("busy", { home: { lat: 12.9361, lng: 77.606 } }), driver("smaller-van-less"), driver("ok", { home: { lat: 12.96, lng: 77.63 } })],
      busy: [busyUntil],
    }));
    const by = Object.fromEntries(plan.log.steps[1]!.candidates.map((c) => [c.driverId, c]));
    expect(by["busy"]!.verdict).toBe("rejected");
    expect(by["busy"]!.reason).toContain("already on a route");
    expect(plan.route?.driverId).not.toBe("busy");
    expect(plan.route?.driverId).not.toBe("gone");
  });

  it("does not put riders in a smaller vehicle than they booked, but allows a larger one", () => {
    const vans = [trip(1, { vehicleClass: "van" }), trip(2, { vehicleClass: "van" })];
    const plan = planRecovery(base({ trips: vans, drivers: [driver("gone", { vehicleType: "van" }), driver("auto1"), driver("car1", { vehicleType: "car" }), driver("van2", { vehicleType: "van", home: { lat: 12.97, lng: 77.62 } })] }));
    const by = Object.fromEntries(plan.log.steps[1]!.candidates.map((c) => [c.driverId, c]));
    expect(by["auto1"]!.reason).toContain("smaller than the van that was booked");
    expect(by["car1"]!.reason).toContain("smaller than the van that was booked");
    expect(plan.route?.driverId).toBe("van2");
  });

  it("offers a simulated partner-fleet vehicle when no driver qualifies, but never confirms it", () => {
    const plan = planRecovery(base({ drivers: [driver("gone"), driver("x", { eligible: false, ineligibleReasons: ["Vehicle is unavailable"] })], partnerFleet: "available" }));
    expect(plan.log.outcome).toBe("partner_proposed");
    expect(plan.route).toBeNull(); // nothing is assigned
    expect(plan.log.newDriverId).toBeNull();
    expect(plan.log.steps.map((s) => [s.step, s.outcome])).toEqual([["standby", "none"], ["nearest", "none"], ["partner", "proposed"]]);
    expect(plan.log.steps[2]!.candidates[0]!.reason).toContain("Not booked");
    expect(plan.log.summary).toContain("NOT confirmed");
  });

  it("ends as an explicit unresolved exception when the partner fleet cannot help either", () => {
    const plan = planRecovery(base({ drivers: [driver("gone")], partnerFleet: "unavailable" }));
    expect(plan.log.outcome).toBe("unresolved");
    expect(plan.route).toBeNull();
    expect(plan.log.steps[2]).toMatchObject({ step: "partner", outcome: "none" });
    expect(plan.log.steps[2]!.summary).toContain("Escalated to operations");
    expect(plan.log.summary).toContain("Service is at risk");
  });

  it("is also unresolved when there are more riders than any vehicle seats", () => {
    const many = [1, 2, 3, 4, 5, 6, 7].map((n) => trip(n));
    const plan = planRecovery(base({ trips: many, drivers: [driver("gone"), driver("big", { vehicleType: "van", capacity: 6 })] }));
    expect(plan.log.steps[1]!.candidates.find((c) => c.driverId === "big")!.reason).toMatch(/seats 6, 7 riders/);
    expect(plan.log.outcome).toBe("unresolved");
  });

  it("rejects a replacement who would reach the first pickup after its window has closed", () => {
    // It is already 07:50 in India and the pickup window ended at 07:45.
    const plan = planRecovery(base({ drivers: [driver("gone"), driver("late")], nowMs: Date.parse("2026-11-30T02:20:00Z"), partnerFleet: "unavailable" }));
    expect(plan.log.steps[1]!.candidates.find((c) => c.driverId === "late")!.reason).toContain("after its window closes");
    expect(plan.log.outcome).toBe("unresolved");
  });

  it("rejects a candidate too far from the first pickup", () => {
    const plan = planRecovery(base({ drivers: [driver("gone"), driver("remote", { home: { lat: 13.3, lng: 77.9 } })], partnerFleet: "unavailable" }));
    const c = plan.log.steps[1]!.candidates.find((x) => x.driverId === "remote")!;
    expect(c.verdict).toBe("rejected");
  });

  it("gives the same answer for the same input, whatever order the drivers are listed in", () => {
    const ds = [driver("gone"), driver("a", { home: { lat: 12.95, lng: 77.61 } }), driver("b", { home: { lat: 12.938, lng: 77.606 } }), driver("c", { home: { lat: 12.945, lng: 77.62 } })];
    const one = planRecovery(base({ drivers: ds }));
    const two = planRecovery(base({ drivers: [...ds].reverse() }));
    expect(two.log).toEqual(one.log);
    expect(two.route).toEqual(one.route);
  });
});
