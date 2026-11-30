import { z } from "zod";
import type { VehicleType } from "./pricing.js";

/**
 * Route economics (PRD 29). A transparent, illustrative model: fictional numbers, editable by operations, and never validated business performance.
 * Money is in paise. The same pure functions price a live route and the hypothetical route a waitlist area would need.
 */

export const ECONOMICS_LABEL = "Illustrative";

export interface EconomicsAssumptions {
  /** Driver pay for one run of a route (one direction), by vehicle. */
  driverPayoutPerRunPaise: Record<VehicleType, number>;
  /** Driver pay per loaded kilometre, on top. */
  driverPayoutPerKmPaise: number;
  /** Vehicle cost per run: wear, depreciation and insurance share. */
  vehicleCostPerRunPaise: Record<VehicleType, number>;
  fuelPerKmPaise: Record<VehicleType, number>;
  /** Empty kilometres (to the first pickup and back) as a share of loaded kilometres. */
  emptyKmShare: number;
  /** Dispatch and support cost per run. */
  supportPerRunPaise: number;
  /** The route's share of fixed overhead each month (compliance, tooling, management). */
  allocatedOverheadPerRouteMonthPaise: number;
  /** Costs that grow with revenue, as a percentage of revenue. */
  paymentFeePercent: number;
  expectedCreditsPercent: number;
  standbyOverheadPercent: number;
  /** The contribution margin a route must reach before it is opened. */
  requiredMarginPercent: number;
  /** The vehicle a waitlist area's new route is assumed to use. */
  waitlistVehicle: VehicleType;
}

export const DEFAULT_ECONOMICS: EconomicsAssumptions = {
  driverPayoutPerRunPaise: { auto: 5_500, van: 8_000, car: 6_500 },
  driverPayoutPerKmPaise: 450,
  vehicleCostPerRunPaise: { auto: 800, van: 1_800, car: 1_200 },
  fuelPerKmPaise: { auto: 300, van: 550, car: 400 },
  emptyKmShare: 0.3,
  supportPerRunPaise: 300,
  allocatedOverheadPerRouteMonthPaise: 30_000,
  paymentFeePercent: 2,
  expectedCreditsPercent: 3,
  standbyOverheadPercent: 4,
  requiredMarginPercent: 15,
  waitlistVehicle: "van",
};

const money = z.number().int("Whole paise only").min(0, "Can't be negative").max(100_000_000, "That is too large");
const byVehicle = z.object({ auto: money, van: money, car: money });
const percent = z.number().min(0, "Can't be negative").max(100, "A percentage can't be over 100");

export const economicsAssumptionsSchema = z
  .object({
    driverPayoutPerRunPaise: byVehicle,
    driverPayoutPerKmPaise: money,
    vehicleCostPerRunPaise: byVehicle,
    fuelPerKmPaise: byVehicle,
    emptyKmShare: z.number().min(0, "Can't be negative").max(2, "More than twice the loaded distance is not realistic"),
    supportPerRunPaise: money,
    allocatedOverheadPerRouteMonthPaise: money,
    paymentFeePercent: percent,
    expectedCreditsPercent: percent,
    standbyOverheadPercent: percent,
    requiredMarginPercent: percent,
    waitlistVehicle: z.enum(["auto", "van", "car"]),
  })
  .refine((a) => a.paymentFeePercent + a.expectedCreditsPercent + a.standbyOverheadPercent + a.requiredMarginPercent < 100, {
    message: "Revenue-linked costs plus the required margin must stay under 100%, or no route could ever qualify",
    path: ["requiredMarginPercent"],
  });

export interface RouteEconomicsInput {
  riders: number;
  seats: number;
  vehicle: VehicleType;
  /** This route's share of its riders' monthly subscriptions. */
  monthlyRevenuePaise: number;
  /** Kilometres driven with riders on board, per run. */
  loadedKm: number;
  runsPerMonth: number;
}

export type EconomicsStatus = "viable" | "below_margin" | "loss" | "no_revenue";

export interface RouteEconomics {
  riders: number;
  seats: number;
  occupancyPercent: number;
  runsPerMonth: number;
  loadedKm: number;
  revenuePaise: number;
  avgRevenuePerRiderPaise: number;
  driverPayoutPaise: number;
  /** Everything else: vehicle, fuel, support, allocated overhead, and costs that scale with revenue. */
  operationsCostPaise: number;
  costBreakdown: { vehiclePaise: number; fuelPaise: number; supportPaise: number; overheadPaise: number; revenueLinkedPaise: number };
  contributionPaise: number;
  /** Null when there is no revenue. */
  marginPercent: number | null;
  /** The fewest riders at this route's average revenue per rider for contribution to reach zero. Null if it never can. */
  breakEvenRiders: number | null;
  /** The fewest riders for contribution to reach the required margin: the route-opening threshold. */
  targetRiders: number | null;
  /** Even a full vehicle would not reach break-even. */
  fitsVehicle: boolean;
  emptyKmRatio: number;
  status: EconomicsStatus;
}

const ceil = (x: number) => Math.ceil(x - 1e-9);
const round1 = (x: number) => Math.round(x * 10) / 10;

export const STATUS_LABELS: Record<EconomicsStatus, string> = {
  viable: "Meets the required margin",
  below_margin: "Below the required margin",
  loss: "Loses money",
  no_revenue: "No revenue",
};

/** Pure, deterministic. The same route and assumptions always give the same answer. */
export function routeEconomics(input: RouteEconomicsInput, a: EconomicsAssumptions): RouteEconomics {
  const runs = input.runsPerMonth;
  const driverPayoutPaise = Math.round(runs * (a.driverPayoutPerRunPaise[input.vehicle] + input.loadedKm * a.driverPayoutPerKmPaise));
  const vehiclePaise = Math.round(runs * a.vehicleCostPerRunPaise[input.vehicle]);
  const fuelPaise = Math.round(runs * input.loadedKm * (1 + a.emptyKmShare) * a.fuelPerKmPaise[input.vehicle]);
  const supportPaise = Math.round(runs * a.supportPerRunPaise);
  const overheadPaise = a.allocatedOverheadPerRouteMonthPaise;
  const linkedRate = (a.paymentFeePercent + a.expectedCreditsPercent + a.standbyOverheadPercent) / 100;
  const revenue = input.monthlyRevenuePaise;
  const revenueLinkedPaise = Math.round(revenue * linkedRate);

  const fixed = driverPayoutPaise + vehiclePaise + fuelPaise + supportPaise + overheadPaise;
  const operationsCostPaise = vehiclePaise + fuelPaise + supportPaise + overheadPaise + revenueLinkedPaise;
  const contributionPaise = revenue - driverPayoutPaise - operationsCostPaise;
  const marginPercent = revenue > 0 ? round1((contributionPaise / revenue) * 100) : null;
  const avg = input.riders > 0 ? revenue / input.riders : 0;

  const margin = a.requiredMarginPercent / 100;
  const perRider = (rate: number) => (avg > 0 && 1 - rate > 0 ? avg * (1 - rate) : 0);
  const breakEvenRiders = perRider(linkedRate) > 0 ? Math.max(1, ceil(fixed / perRider(linkedRate))) : null;
  const targetRiders = perRider(linkedRate + margin) > 0 ? Math.max(1, ceil(fixed / perRider(linkedRate + margin))) : null;

  const status: EconomicsStatus = revenue <= 0 ? "no_revenue" : marginPercent! >= a.requiredMarginPercent ? "viable" : contributionPaise >= 0 ? "below_margin" : "loss";
  return {
    riders: input.riders, seats: input.seats, occupancyPercent: input.seats > 0 ? Math.round((input.riders / input.seats) * 100) : 0, runsPerMonth: runs, loadedKm: round1(input.loadedKm),
    revenuePaise: revenue, avgRevenuePerRiderPaise: Math.round(avg), driverPayoutPaise, operationsCostPaise, costBreakdown: { vehiclePaise, fuelPaise, supportPaise, overheadPaise, revenueLinkedPaise },
    contributionPaise, marginPercent, breakEvenRiders, targetRiders, fitsVehicle: breakEvenRiders !== null && breakEvenRiders <= input.seats,
    emptyKmRatio: Math.round((a.emptyKmShare / (1 + a.emptyKmShare)) * 100) / 100, status,
  };
}

// ---- Views --------------------------------------------------------------------------------------------------------------------------

export interface RouteEconomicsRow extends RouteEconomics {
  routeId: string;
  direction: "outbound" | "return";
  startsAt: string;
  driverName: string | null;
  vehicle: string;
  vehicleType: VehicleType;
  riderNames: string[];
}

export type WaitlistAreaStatus = "meets_threshold" | "just_below" | "building" | "cannot_fit";

export interface WaitlistAreaView {
  key: string;
  label: string;
  path: "school" | "work";
  destinationLabel: string;
  waiting: number;
  /** The riders a new route from here needs to reach the required margin. */
  threshold: number | null;
  /** How many more are needed to reach the threshold. */
  shortfall: number | null;
  vehicle: VehicleType;
  seats: number;
  roadKm: number;
  avgRevenuePerRiderPaise: number;
  /** What the route would earn and cost at the threshold, and with the people waiting now. */
  atThreshold: RouteEconomics | null;
  now: RouteEconomics;
  status: WaitlistAreaStatus;
  statusLabel: string;
  /** Oldest request first: the visible promotion order. */
  entries: { id: string; createdAt: string; status: string; reason: string; note: string | null }[];
  caveat: string;
}

export interface EconomicsView {
  label: typeof ECONOMICS_LABEL;
  date: string;
  assumptions: EconomicsAssumptions;
  defaults: EconomicsAssumptions;
  assumptionsUpdatedAt: string | null;
  routes: RouteEconomicsRow[];
  totals: { routes: number; revenuePaise: number; driverPayoutPaise: number; operationsCostPaise: number; contributionPaise: number; marginPercent: number | null; viable: number; belowMargin: number; loss: number };
  waitlist: WaitlistAreaView[];
  notes: string[];
}
