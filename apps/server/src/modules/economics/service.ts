import { and, asc, eq, inArray, ne } from "drizzle-orm";
import {
  DEFAULT_ECONOMICS, DistanceOutOfRangeError, ECONOMICS_LABEL, PRICING_CONFIG, STATUS_LABELS, haversineKm, quoteMonthly, routeEconomics,
  type EconomicsView, type RouteEconomicsRow, type VehicleType, type WaitlistAreaStatus, type WaitlistAreaView,
} from "@rasta/shared";
import { todayIst } from "../../clock.js";
import type { Db } from "../../db/client.js";
import { drivers, places, routePlans, routeStops, subscriptions, trips, vehicles, waitlistEntries, riders } from "../../db/schema.js";
import { economicsAssumptions } from "../settings/service.js";

/** Seats per vehicle type when the fleet has none to copy from. */
const DEFAULT_SEATS: Record<VehicleType, number> = { auto: 3, van: 6, car: 3 };

const runsPerMonth = (daysPerWeek: number) => Math.max(1, Math.round(daysPerWeek * PRICING_CONFIG.weeksPerMonth));

function seatsFor(db: Db, type: VehicleType): number {
  const seats = db.select({ c: vehicles.capacity }).from(vehicles).where(eq(vehicles.type, type)).all().map((v) => v.c);
  return seats.length > 0 ? Math.max(...seats) : DEFAULT_SEATS[type];
}

/** Loaded kilometres for one run: through the stops in order, straight lines scaled to road distance (Demo: no routing service). */
function loadedKm(points: { lat: number; lng: number }[]): number {
  let km = 0;
  for (let i = 1; i < points.length; i++) km += haversineKm(points[i - 1]!, points[i]!);
  return km * PRICING_CONFIG.roadFactor;
}

function routeRows(db: Db, date: string, a: ReturnType<typeof economicsAssumptions>["assumptions"]): RouteEconomicsRow[] {
  const plans = db.select().from(routePlans).where(and(eq(routePlans.serviceDate, date), ne(routePlans.status, "cancelled"))).orderBy(asc(routePlans.startsAt), asc(routePlans.id)).all();
  const rows: RouteEconomicsRow[] = [];
  for (const plan of plans) {
    const tripRows = db.select({ id: trips.id, subId: trips.subscriptionId, riderName: riders.name }).from(trips).innerJoin(riders, eq(riders.id, trips.riderId)).where(eq(trips.routePlanId, plan.id)).all();
    if (tripRows.length === 0) continue;
    const subs = db.select().from(subscriptions).where(inArray(subscriptions.id, tripRows.map((t) => t.subId))).all();
    const subOf = new Map(subs.map((s) => [s.id, s]));
    // A rider's monthly price covers both directions, so each route earns its share.
    const revenue = tripRows.reduce((n, t) => {
      const s = subOf.get(t.subId)!;
      return n + s.monthlyPricePaise / (s.returnStart ? 2 : 1);
    }, 0);
    const days = Math.max(...subs.map((s) => (JSON.parse(s.serviceDays) as number[]).length || 5));
    const stops = db.select({ lat: places.lat, lng: places.lng }).from(routeStops).innerJoin(places, eq(places.id, routeStops.placeId)).where(eq(routeStops.routePlanId, plan.id)).orderBy(asc(routeStops.seq)).all();
    const vehicle = plan.vehicleId ? db.select().from(vehicles).where(eq(vehicles.id, plan.vehicleId)).get() : undefined;
    const driver = plan.driverId ? db.select({ name: drivers.name }).from(drivers).where(eq(drivers.id, plan.driverId)).get() : undefined;
    const type = (vehicle?.type ?? "auto") as VehicleType;
    const e = routeEconomics({ riders: tripRows.length, seats: vehicle?.capacity ?? DEFAULT_SEATS[type], vehicle: type, monthlyRevenuePaise: Math.round(revenue), loadedKm: loadedKm(stops), runsPerMonth: runsPerMonth(days) }, a);
    rows.push({
      ...e, routeId: plan.id, direction: plan.direction, startsAt: plan.startsAt ?? "", driverName: driver?.name ?? null, vehicle: vehicle ? `${vehicle.type} ${vehicle.registration}` : "No vehicle",
      vehicleType: type, riderNames: tripRows.map((t) => t.riderName).sort(),
    });
  }
  return rows;
}

// ---- Waitlist areas ------------------------------------------------------------------------------------------------------------------------

const CAVEAT = "Waiting is not a seat and not a start date. A route only opens when operations approves it, and nobody on the list is promised a date.";

const statusText = (s: WaitlistAreaStatus, shortfall: number | null): string =>
  s === "meets_threshold" ? "Meets the opening threshold: operations can review opening a route"
  : s === "just_below" ? `Just below the threshold: ${shortfall === 1 ? "1 more rider" : `${shortfall} more riders`} would reach it`
  : s === "building" ? `Building demand: ${shortfall} more riders needed`
  : "Cannot open as modelled: a full vehicle would not reach the required margin";

function waitlistAreas(db: Db, a: ReturnType<typeof economicsAssumptions>["assumptions"]): WaitlistAreaView[] {
  const entries = db.select().from(waitlistEntries).where(eq(waitlistEntries.status, "waiting")).orderBy(asc(waitlistEntries.createdAt), asc(waitlistEntries.id)).all();
  const located = entries.filter((e) => e.lat !== null && e.lng !== null);
  const groups = new Map<string, typeof located>();
  for (const e of located) {
    // About one kilometre square: people this close would share a route.
    const key = `${e.path}:${e.lat!.toFixed(2)},${e.lng!.toFixed(2)}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const school = db.select().from(places).where(eq(places.kind, "school")).orderBy(asc(places.id)).get();
  const work = db.select().from(places).where(eq(places.kind, "workplace")).orderBy(asc(places.id)).get();
  const vehicle = a.waitlistVehicle;
  const seats = seatsFor(db, vehicle);
  const areas: WaitlistAreaView[] = [];

  for (const [key, list] of groups) {
    const path = list[0]!.path;
    const dest = path === "school" ? school : work;
    if (!dest) continue;
    const centre = { lat: list.reduce((n, e) => n + e.lat!, 0) / list.length, lng: list.reduce((n, e) => n + e.lng!, 0) / list.length };
    const labels = new Map<string, number>();
    for (const e of list) {
      const part = e.address?.split(",").at(-1)?.trim();
      if (part) labels.set(part, (labels.get(part) ?? 0) + 1);
    }
    const label = [...labels.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0] ?? `Near ${centre.lat.toFixed(3)}, ${centre.lng.toFixed(3)}`;
    const entryViews = list.map((e) => ({ id: e.id, createdAt: e.createdAt, status: e.status, reason: e.reason, note: e.note }));
    const base = { key, label, path, destinationLabel: dest.label, waiting: list.length, vehicle, seats, entries: entryViews, caveat: CAVEAT };

    let avg = 0;
    let km = 0;
    try {
      const q = quoteMonthly({ from: centre, to: dest, vehicle, mode: "pool", daysPerWeek: 5, legs: 2 });
      avg = q.basePaise / 2; // each of the two routes a day earns half the monthly price
      km = loadedKm([centre, dest]);
    } catch (e) {
      if (!(e instanceof DistanceOutOfRangeError)) throw e;
    }
    const input = (riders: number) => ({ riders, seats, vehicle, monthlyRevenuePaise: Math.round(riders * avg), loadedKm: km, runsPerMonth: runsPerMonth(5) });
    const now = routeEconomics(input(list.length), a);
    const threshold = avg > 0 ? routeEconomics(input(list.length), a).targetRiders : null;
    const atThreshold = threshold ? routeEconomics(input(threshold), a) : null;
    const shortfall = threshold === null ? null : Math.max(0, threshold - list.length);
    const status: WaitlistAreaStatus = threshold === null || threshold > seats ? "cannot_fit" : list.length >= threshold ? "meets_threshold" : shortfall === 1 ? "just_below" : "building";
    areas.push({ ...base, threshold, shortfall, roadKm: Math.round(km * 10) / 10, avgRevenuePerRiderPaise: Math.round(avg), atThreshold, now, status, statusLabel: statusText(status, shortfall) });
  }
  // The areas closest to opening come first.
  const rank: Record<WaitlistAreaStatus, number> = { meets_threshold: 0, just_below: 1, building: 2, cannot_fit: 3 };
  return areas.sort((x, y) => rank[x.status] - rank[y.status] || (x.shortfall ?? 99) - (y.shortfall ?? 99) || x.key.localeCompare(y.key));
}

export function economicsView(db: Db, date: string = todayIst()): EconomicsView {
  const { assumptions, updatedAt } = economicsAssumptions(db);
  const routes = routeRows(db, date, assumptions);
  const sum = (f: (r: RouteEconomicsRow) => number) => routes.reduce((n, r) => n + f(r), 0);
  const revenue = sum((r) => r.revenuePaise);
  const contribution = sum((r) => r.contributionPaise);
  return {
    label: ECONOMICS_LABEL, date, assumptions, defaults: DEFAULT_ECONOMICS, assumptionsUpdatedAt: updatedAt, routes,
    totals: {
      routes: routes.length, revenuePaise: revenue, driverPayoutPaise: sum((r) => r.driverPayoutPaise), operationsCostPaise: sum((r) => r.operationsCostPaise), contributionPaise: contribution,
      marginPercent: revenue > 0 ? Math.round((contribution / revenue) * 1000) / 10 : null,
      viable: routes.filter((r) => r.status === "viable").length, belowMargin: routes.filter((r) => r.status === "below_margin").length, loss: routes.filter((r) => r.status === "loss").length,
    },
    waitlist: waitlistAreas(db, assumptions),
    notes: [
      "Illustrative: every cost and the required margin are fictional assumptions you can edit. This is not validated business performance.",
      "Each route is shown for the date selected, and assumes that day's riders ride every service day of a typical month.",
      "A rider's monthly price covers both directions, so each route earns half of it (all of it for one-way plans).",
      "Break-even riders is at this route's average revenue per rider. Opening threshold is the riders needed to reach the required margin.",
      `Status words: ${Object.values(STATUS_LABELS).join("; ")}.`,
    ],
  };
}
