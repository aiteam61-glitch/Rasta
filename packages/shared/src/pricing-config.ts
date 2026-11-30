import type { PricingConfig } from "./pricing.js";

/**
 * Pricing configuration. All price inputs live here, not in screens or the calculator (PRD 3.3: configurable by operations).
 * Every number is an illustrative placeholder for the demo, not a real quote.
 * The tax percentage is a placeholder: the real GST treatment must be confirmed with a tax advisor (Simple PRD section 8).
 */
export const PRICING_CONFIG: PricingConfig = {
  taxPercent: 5,
  taxLabel: "GST (placeholder rate)",
  weeksPerMonth: 4.33,
  roadFactor: 1.3, // straight-line distance to approximate road distance
  avgSpeedKmph: 22,
  poolExtraMinutes: 9, // extra ride time when sharing a vehicle
  minimumMonthlyPaise: 50_000,
  pickupWindowMinutes: 15,
  skipCutoffHours: 12,
  distanceBands: [
    { id: "b1", label: "Up to 1.5 km", maxRoadKm: 1.5, perTripPaise: 5_500 },
    { id: "b2", label: "1.5 to 3 km", maxRoadKm: 3, perTripPaise: 7_000 },
    { id: "b3", label: "3 to 5 km", maxRoadKm: 5, perTripPaise: 9_000 },
    { id: "b4", label: "5 to 8 km", maxRoadKm: 8, perTripPaise: 11_500 },
  ],
  vehicleMultiplier: { auto: 1, van: 1.15, car: 1.4 },
  modeMultiplier: { solo: 1, pool: 0.65 },
};
