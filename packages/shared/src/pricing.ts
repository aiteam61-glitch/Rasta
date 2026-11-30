import { haversineKm, type LatLng } from "./geo.js";
import { PRICING_CONFIG } from "./pricing-config.js";

export type VehicleType = "auto" | "van" | "car";
export type RideMode = "solo" | "pool";

export interface DistanceBand {
  id: string;
  label: string;
  maxRoadKm: number;
  perTripPaise: number;
}

export interface PricingConfig {
  taxPercent: number;
  taxLabel: string;
  weeksPerMonth: number;
  roadFactor: number;
  avgSpeedKmph: number;
  poolExtraMinutes: number;
  minimumMonthlyPaise: number;
  pickupWindowMinutes: number;
  skipCutoffHours: number;
  distanceBands: DistanceBand[];
  vehicleMultiplier: Record<VehicleType, number>;
  modeMultiplier: Record<RideMode, number>;
}

export interface QuoteInput {
  from: LatLng;
  to: LatLng;
  vehicle: VehicleType;
  mode: RideMode;
  /** Days travelled per week (1 to 7). */
  daysPerWeek: number;
  /** 1 = one-way only, 2 = outbound and return. */
  legs: 1 | 2;
}

export interface Quote {
  roadKm: number;
  band: { id: string; label: string };
  tripsPerMonth: number;
  perTripPaise: number;
  /** Price before tax, rounded to whole rupees. */
  basePaise: number;
  taxPercent: number;
  taxLabel: string;
  taxPaise: number;
  totalPaise: number;
  /** Base price spread over travel days in a month. */
  perDayPaise: number;
  rideMinutes: number;
  assumptions: string[];
}

export class DistanceOutOfRangeError extends Error {
  constructor(public roadKm: number) {
    super(`Distance of ${roadKm.toFixed(1)} km is beyond the configured price bands`);
  }
}

const toRupee = (paise: number) => Math.round(paise / 100) * 100;

/** Pure, deterministic monthly price. Same input and config always give the same quote. */
export function quoteMonthly(input: QuoteInput, config: PricingConfig = PRICING_CONFIG): Quote {
  if (!(input.daysPerWeek >= 1 && input.daysPerWeek <= 7)) throw new RangeError("daysPerWeek must be 1 to 7");
  const roadKm = haversineKm(input.from, input.to) * config.roadFactor;
  const band = config.distanceBands.find((b) => roadKm <= b.maxRoadKm);
  if (!band) throw new DistanceOutOfRangeError(roadKm);

  const tripsPerMonth = Math.round(input.daysPerWeek * config.weeksPerMonth * input.legs);
  const perTripPaise = Math.round(band.perTripPaise * config.vehicleMultiplier[input.vehicle] * config.modeMultiplier[input.mode]);
  const basePaise = Math.max(config.minimumMonthlyPaise, toRupee(perTripPaise * tripsPerMonth));
  const taxPaise = Math.round((basePaise * config.taxPercent) / 100);
  const travelDaysPerMonth = input.daysPerWeek * config.weeksPerMonth;
  const rideMinutes = Math.max(5, Math.round((roadKm / config.avgSpeedKmph) * 60)) + (input.mode === "pool" ? config.poolExtraMinutes : 0);

  return {
    roadKm: Math.round(roadKm * 10) / 10,
    band: { id: band.id, label: band.label },
    tripsPerMonth,
    perTripPaise,
    basePaise,
    taxPercent: config.taxPercent,
    taxLabel: config.taxLabel,
    taxPaise,
    totalPaise: basePaise + taxPaise,
    perDayPaise: Math.round(basePaise / travelDaysPerMonth),
    rideMinutes,
    assumptions: [
      `${tripsPerMonth} trips a month (${input.daysPerWeek} days a week, ${input.legs === 2 ? "both ways" : "one way"}, ${config.weeksPerMonth} weeks a month)`,
      `Distance band ${band.label}, about ${Math.round(roadKm * 10) / 10} km by road (estimate)`,
      `Sample prices for the demo, not a real quote. Tax shown at a placeholder ${config.taxPercent}%.`,
    ],
  };
}

export const formatRupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
