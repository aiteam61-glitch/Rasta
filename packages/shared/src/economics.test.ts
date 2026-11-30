import { describe, expect, it } from "vitest";
import { invoiceTotals } from "./billing.js";
import { DEFAULT_ECONOMICS, economicsAssumptionsSchema, routeEconomics, type EconomicsAssumptions, type RouteEconomicsInput } from "./economics.js";

describe("invoice totals", () => {
  it("takes credits off the price first and works the tax out on what is left", () => {
    const t = invoiceTotals(300_000, 10_000, 5);
    expect(t).toEqual({ basePaise: 300_000, creditsPaise: 10_000, creditsCarriedPaise: 0, taxablePaise: 290_000, taxPaise: 14_500, totalPaise: 304_500 });
  });
  it("with no credits, charges tax on the whole price", () => {
    expect(invoiceTotals(300_000, 0, 5)).toMatchObject({ creditsPaise: 0, taxPaise: 15_000, totalPaise: 315_000 });
  });
  it("never applies more credit than the price, and carries the rest to the next invoice", () => {
    const t = invoiceTotals(50_000, 80_000, 5);
    expect(t).toMatchObject({ creditsPaise: 50_000, creditsCarriedPaise: 30_000, taxablePaise: 0, taxPaise: 0, totalPaise: 0 });
  });
  it("ignores a negative credit balance and rounds tax to whole paise", () => {
    expect(invoiceTotals(100_001, -5, 5)).toMatchObject({ creditsPaise: 0, taxPaise: 5_000, totalPaise: 105_001 });
  });
});

const A = DEFAULT_ECONOMICS;
const route = (over: Partial<RouteEconomicsInput> = {}): RouteEconomicsInput => ({ riders: 2, seats: 3, vehicle: "auto", monthlyRevenuePaise: 300_000, loadedKm: 2, runsPerMonth: 22, ...over });

describe("route economics", () => {
  it("adds up: contribution is revenue minus the driver's payout minus operations cost", () => {
    const e = routeEconomics(route(), A);
    expect(e.contributionPaise).toBe(e.revenuePaise - e.driverPayoutPaise - e.operationsCostPaise);
    const b = e.costBreakdown;
    expect(e.operationsCostPaise).toBe(b.vehiclePaise + b.fuelPaise + b.supportPaise + b.overheadPaise + b.revenueLinkedPaise);
    // 22 runs of (₹55 + 2 km at ₹4.50)
    expect(e.driverPayoutPaise).toBe(Math.round(22 * (5_500 + 2 * 450)));
    expect(e.costBreakdown.revenueLinkedPaise).toBe(Math.round(300_000 * 0.09));
    expect(e.marginPercent).toBe(Math.round((e.contributionPaise / 300_000) * 1000) / 10);
    expect(e.occupancyPercent).toBe(67);
  });

  it("finds the fewest riders that break even, and the fewest that reach the required margin", () => {
    for (const vehicle of ["auto", "van", "car"] as const) {
      for (const km of [1, 3, 6]) {
        const base = route({ vehicle, loadedKm: km, seats: 6 });
        const e = routeEconomics(base, A);
        const perRider = e.avgRevenuePerRiderPaise;
        const at = (n: number) => routeEconomics({ ...base, riders: n, monthlyRevenuePaise: n * perRider }, A);
        expect(e.breakEvenRiders).not.toBeNull();
        expect(at(e.breakEvenRiders!).contributionPaise).toBeGreaterThanOrEqual(0);
        if (e.breakEvenRiders! > 1) expect(at(e.breakEvenRiders! - 1).contributionPaise).toBeLessThan(0);
        expect(at(e.targetRiders!).marginPercent!).toBeGreaterThanOrEqual(A.requiredMarginPercent - 0.1);
        if (e.targetRiders! > 1) expect(at(e.targetRiders! - 1).marginPercent!).toBeLessThan(A.requiredMarginPercent);
        expect(e.targetRiders!).toBeGreaterThanOrEqual(e.breakEvenRiders!);
      }
    }
  });

  it("classifies routes by what they earn against the required margin", () => {
    expect(routeEconomics(route({ monthlyRevenuePaise: 300_000 }), A).status).toBe("viable");
    expect(routeEconomics(route({ monthlyRevenuePaise: 250_000 }), A).status).toBe("below_margin");
    expect(routeEconomics(route({ monthlyRevenuePaise: 220_000 }), A).status).toBe("loss");
    const none = routeEconomics(route({ riders: 0, monthlyRevenuePaise: 0 }), A);
    expect(none).toMatchObject({ status: "no_revenue", marginPercent: null, breakEvenRiders: null, targetRiders: null });
  });

  it("says when even a full vehicle would not break even", () => {
    const cheap = routeEconomics(route({ riders: 3, seats: 3, monthlyRevenuePaise: 3 * 20_000, loadedKm: 8 }), A);
    expect(cheap.breakEvenRiders!).toBeGreaterThan(3);
    expect(cheap.fitsVehicle).toBe(false);
    expect(routeEconomics(route(), A).fitsVehicle).toBe(true);
  });

  it("responds to the assumptions: costlier drivers push break-even up", () => {
    const base = routeEconomics(route(), A);
    const dearer: EconomicsAssumptions = { ...A, driverPayoutPerRunPaise: { ...A.driverPayoutPerRunPaise, auto: 12_000 } };
    const e = routeEconomics(route(), dearer);
    expect(e.contributionPaise).toBeLessThan(base.contributionPaise);
    expect(e.breakEvenRiders!).toBeGreaterThanOrEqual(base.breakEvenRiders!);
    expect(e.driverPayoutPaise).toBeGreaterThan(base.driverPayoutPaise);
  });

  it("is deterministic and reports the empty-kilometre share", () => {
    expect(routeEconomics(route(), A)).toEqual(routeEconomics(route(), A));
    expect(routeEconomics(route(), A).emptyKmRatio).toBe(0.23); // 0.3 / 1.3
  });

  it("never reaches break-even when revenue-linked costs eat all of it", () => {
    const e = routeEconomics(route(), { ...A, paymentFeePercent: 100 });
    expect(e.breakEvenRiders).toBeNull();
  });
});

describe("assumptions schema", () => {
  it("accepts the defaults and rejects nonsense", () => {
    expect(economicsAssumptionsSchema.safeParse(A).success).toBe(true);
    expect(economicsAssumptionsSchema.safeParse({ ...A, driverPayoutPerKmPaise: -1 }).success).toBe(false);
    expect(economicsAssumptionsSchema.safeParse({ ...A, paymentFeePercent: 120 }).success).toBe(false);
    expect(economicsAssumptionsSchema.safeParse({ ...A, driverPayoutPerKmPaise: 1.5 }).success).toBe(false);
    expect(economicsAssumptionsSchema.safeParse({ ...A, waitlistVehicle: "bus" }).success).toBe(false);
    const r = economicsAssumptionsSchema.safeParse({ ...A, requiredMarginPercent: 95 });
    expect(r.success).toBe(false);
  });
});
