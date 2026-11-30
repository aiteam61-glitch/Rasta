import { describe, expect, it } from "vitest";
import { DistanceOutOfRangeError, quoteMonthly, type PricingConfig } from "./pricing.js";
import { PRICING_CONFIG } from "./pricing-config.js";

/** A simple config with round numbers so every expected value can be checked by hand. */
const TEST: PricingConfig = {
  taxPercent: 10,
  taxLabel: "Test tax",
  weeksPerMonth: 4,
  roadFactor: 1,
  avgSpeedKmph: 30,
  poolExtraMinutes: 10,
  minimumMonthlyPaise: 10_000,
  pickupWindowMinutes: 15,
  skipCutoffHours: 12,
  distanceBands: [
    { id: "b1", label: "Up to 2 km", maxRoadKm: 2, perTripPaise: 5_000 },
    { id: "b2", label: "2 to 5 km", maxRoadKm: 5, perTripPaise: 8_000 },
  ],
  vehicleMultiplier: { auto: 1, van: 1.5, car: 2 },
  modeMultiplier: { solo: 1, pool: 0.5 },
};

/** A point exactly `km` east of the origin along the equator. */
const east = (km: number) => ({ lat: 0, lng: km / ((6371 * Math.PI) / 180) });
const origin = { lat: 0, lng: 0 };

describe("quoteMonthly", () => {
  it("prices a solo auto from the band, trips and tax", () => {
    const q = quoteMonthly({ from: origin, to: east(1), vehicle: "auto", mode: "solo", daysPerWeek: 5, legs: 2 }, TEST);
    expect(q.band.id).toBe("b1");
    expect(q.tripsPerMonth).toBe(40); // 5 days x 4 weeks x 2 legs
    expect(q.perTripPaise).toBe(5_000);
    expect(q.basePaise).toBe(200_000);
    expect(q.taxPaise).toBe(20_000);
    expect(q.totalPaise).toBe(220_000);
    expect(q.perDayPaise).toBe(10_000); // base over 20 travel days
    expect(q.rideMinutes).toBe(5); // never below 5 minutes
  });

  it("applies vehicle and pool multipliers on top of the band", () => {
    const q = quoteMonthly({ from: origin, to: east(3), vehicle: "van", mode: "pool", daysPerWeek: 5, legs: 2 }, TEST);
    expect(q.band.id).toBe("b2");
    expect(q.perTripPaise).toBe(6_000); // 8000 x 1.5 x 0.5
    expect(q.basePaise).toBe(240_000);
    expect(q.taxPaise).toBe(24_000);
    expect(q.rideMinutes).toBe(16); // 3 km at 30 km/h = 6 min, plus 10 for pooling
  });

  it("charges less for pool than solo and more for bigger vehicles", () => {
    const base = { from: origin, to: east(3), daysPerWeek: 5, legs: 2 as const };
    const solo = quoteMonthly({ ...base, vehicle: "auto", mode: "solo" }, TEST).basePaise;
    const pool = quoteMonthly({ ...base, vehicle: "auto", mode: "pool" }, TEST).basePaise;
    const car = quoteMonthly({ ...base, vehicle: "car", mode: "solo" }, TEST).basePaise;
    expect(pool).toBeLessThan(solo);
    expect(car).toBeGreaterThan(solo);
  });

  it("scales with the number of scheduled trips", () => {
    const base = { from: origin, to: east(1), vehicle: "auto" as const, mode: "solo" as const };
    const oneWay = quoteMonthly({ ...base, daysPerWeek: 5, legs: 1 }, TEST);
    const twoWay = quoteMonthly({ ...base, daysPerWeek: 5, legs: 2 }, TEST);
    const threeDays = quoteMonthly({ ...base, daysPerWeek: 3, legs: 2 }, TEST);
    expect(oneWay.tripsPerMonth).toBe(20);
    expect(twoWay.basePaise).toBe(oneWay.basePaise * 2);
    expect(threeDays.tripsPerMonth).toBe(24);
  });

  it("rounds the base to whole rupees and computes tax from the rounded base", () => {
    const cfg = { ...TEST, vehicleMultiplier: { ...TEST.vehicleMultiplier, auto: 1.333 } };
    const q = quoteMonthly({ from: origin, to: east(1), vehicle: "auto", mode: "solo", daysPerWeek: 1, legs: 1 }, cfg);
    expect(q.perTripPaise).toBe(6_665);
    expect(q.basePaise).toBe(26_700); // 4 trips x 6665 = 26660, rounded to the rupee
    expect(q.taxPaise).toBe(2_670);
    expect(q.totalPaise).toBe(29_370);
  });

  it("applies the minimum monthly price", () => {
    const q = quoteMonthly({ from: origin, to: east(1), vehicle: "auto", mode: "solo", daysPerWeek: 1, legs: 1 }, { ...TEST, minimumMonthlyPaise: 30_000 });
    expect(q.basePaise).toBe(30_000);
  });

  it("takes the tax percentage from config, including zero", () => {
    const input = { from: origin, to: east(1), vehicle: "auto" as const, mode: "solo" as const, daysPerWeek: 5, legs: 2 as const };
    expect(quoteMonthly(input, { ...TEST, taxPercent: 0 }).taxPaise).toBe(0);
    expect(quoteMonthly(input, { ...TEST, taxPercent: 18 }).taxPaise).toBe(36_000);
  });

  it("rejects distances beyond the last band and invalid days", () => {
    expect(() => quoteMonthly({ from: origin, to: east(9), vehicle: "auto", mode: "solo", daysPerWeek: 5, legs: 2 }, TEST)).toThrow(DistanceOutOfRangeError);
    expect(() => quoteMonthly({ from: origin, to: east(1), vehicle: "auto", mode: "solo", daysPerWeek: 0, legs: 2 }, TEST)).toThrow(RangeError);
  });

  it("is deterministic with the real pricing config", () => {
    const input = { from: { lat: 12.9361, lng: 77.6062 }, to: { lat: 12.9455, lng: 77.615 }, vehicle: "auto" as const, mode: "solo" as const, daysPerWeek: 5, legs: 2 as const };
    const a = quoteMonthly(input);
    expect(quoteMonthly(input)).toEqual(a);
    expect(a.basePaise % 100).toBe(0);
    expect(a.taxPaise).toBe(Math.round((a.basePaise * PRICING_CONFIG.taxPercent) / 100));
    expect(a.totalPaise).toBe(a.basePaise + a.taxPaise);
    expect(quoteMonthly({ ...input, mode: "pool" }).basePaise).toBeLessThan(a.basePaise);
  });
});
