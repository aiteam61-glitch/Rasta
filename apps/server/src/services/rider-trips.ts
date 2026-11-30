import { and, between, eq, inArray } from "drizzle-orm";
import {
  PRICING_CONFIG, TRIP_STATE_LABELS, addDays, canTransition, creditPerTripPaise, evaluateServiceDate, isoWeekday, pickupAt, skipCutoffAt,
  type CalendarEntryLite, type DayKind, type DayTrip, type DayView, type Direction, type ScheduleResponse, type SessionUser, type SkipEligibility,
  type SkipResult, type TodayResponse, type TodayRiderView, type TripState, type TripView,
} from "@rasta/shared";
import { now, todayIst } from "../clock.js";
import type { Db } from "../db/client.js";
import { auditLogs, credits, drivers, notifications, places, riders, routePlans, skips, subscriptions, tripEvents, trips, vehicles } from "../db/schema.js";
import { HttpError } from "../http.js";
import { canViewRider, riderIdsForUser } from "./access.js";
import { loadScheduleInput } from "./schedule-input.js";

type Sub = typeof subscriptions.$inferSelect;
type TripRow = typeof trips.$inferSelect;

const FINAL: TripState[] = ["completed", "skipped", "cancelled", "no_show"];
const ACTIVE_AFTER_WINDOW: TripState[] = ["en_route", "at_pickup", "boarded", "in_transit", "at_destination", "exception"];

/** Credit for skipping one trip of this subscription. */
export function skipCreditPaise(sub: Sub): number {
  const days = (JSON.parse(sub.serviceDays) as number[]).length || 5; // roster plans: assume a typical 5-day week
  return creditPerTripPaise(sub.monthlyPricePaise, days, sub.returnStart ? 2 : 1, PRICING_CONFIG.weeksPerMonth);
}

function skipEligibility(trip: TripRow, at: Date): SkipEligibility {
  const cutoff = skipCutoffAt(trip.serviceDate, trip.dayOffset, trip.windowStart, PRICING_CONFIG.skipCutoffHours);
  const cutoffAt = cutoff.toISOString();
  if (!canTransition(trip.state, "skipped")) {
    return { allowed: false, cutoffAt, reason: "not_skippable", message: trip.state === "skipped" ? "You skipped this ride." : "This ride can no longer be skipped." };
  }
  if (at >= cutoff) {
    return { allowed: false, cutoffAt, reason: "cutoff_passed", message: `Skipping closed ${PRICING_CONFIG.skipCutoffHours} hours before pickup.` };
  }
  return { allowed: true, cutoffAt };
}

type Assignments = Map<string, NonNullable<TripView["assignment"]>>;

/** The driver and vehicle behind each route plan, for trips the planner has assigned. */
export function assignmentsFor(db: Db, planIds: (string | null)[]): Assignments {
  const ids = [...new Set(planIds.filter((p): p is string => !!p))];
  if (ids.length === 0) return new Map();
  const rows = db
    .select({ planId: routePlans.id, driverName: drivers.name, vehicleType: vehicles.type, registration: vehicles.registration })
    .from(routePlans)
    .leftJoin(drivers, eq(drivers.id, routePlans.driverId))
    .leftJoin(vehicles, eq(vehicles.id, routePlans.vehicleId))
    .where(inArray(routePlans.id, ids))
    .all();
  return new Map(rows.flatMap((r) => (r.driverName && r.vehicleType && r.registration ? [[r.planId, { driverName: r.driverName, vehicleType: r.vehicleType, registration: r.registration }] as const] : [])));
}

function toTripView(trip: TripRow, sub: Sub, at: Date, assignments: Assignments): TripView {
  return {
    id: trip.id, serviceDate: trip.serviceDate, pickupDate: addDays(trip.serviceDate, trip.dayOffset), direction: trip.direction,
    windowStart: trip.windowStart, windowEnd: trip.windowEnd, dayOffset: trip.dayOffset, state: trip.state,
    // A trip whose driver withdrew has no replacement yet: say so, rather than "your driver has changed".
    stateLabel: trip.state === "reassigned" && !trip.routePlanId ? "We're arranging an update" : TRIP_STATE_LABELS[trip.state],
    note: null, skip: skipEligibility(trip, at), creditPaise: skipCreditPaise(sub),
    assignment: trip.routePlanId ? (assignments.get(trip.routePlanId) ?? null) : null,
  };
}

function activeSubscriptions(db: Db, user: SessionUser) {
  const ids = riderIdsForUser(db, user);
  if (ids.length === 0) return [];
  const riderRows = db.select().from(riders).where(inArray(riders.id, ids)).orderBy(riders.name).all();
  const subs = db.select().from(subscriptions).where(and(inArray(subscriptions.riderId, ids), eq(subscriptions.state, "active"))).all();
  return riderRows.flatMap((rider) => subs.filter((s) => s.riderId === rider.id).map((sub) => ({ rider, sub })));
}

/** Next trip, today's trips and what is coming up, for each rider the account may see. */
export function todayForUser(db: Db, user: SessionUser): TodayResponse {
  const today = todayIst();
  const at = now();
  const placeMap = new Map(db.select().from(places).all().map((p) => [p.id, p]));
  const out: TodayRiderView[] = [];

  for (const { rider, sub } of activeSubscriptions(db, user)) {
    // A night shift's morning return belongs to yesterday's service date, so look back one day.
    const rows = db.select().from(trips).where(and(eq(trips.subscriptionId, sub.id), between(trips.serviceDate, addDays(today, -1), addDays(today, 14)))).all();
    const assignments = assignmentsFor(db, rows.map((t) => t.routePlanId));
    const views = rows
      .map((t) => toTripView(t, sub, at, assignments))
      .sort((a, b) => pickupAt(a.serviceDate, a.dayOffset, a.windowStart).getTime() - pickupAt(b.serviceDate, b.dayOffset, b.windowStart).getTime());
    const todays = views.filter((v) => v.pickupDate === today);
    const open = views.filter((v) => !FINAL.includes(v.state) && v.pickupDate >= today);
    const next = open.find((v) => ACTIVE_AFTER_WINDOW.includes(v.state) || pickupAt(v.serviceDate, v.dayOffset, v.windowEnd).getTime() >= at.getTime()) ?? null;
    const upcoming = views.filter((v) => v.pickupDate > today && !FINAL.includes(v.state)).slice(0, 8);

    let noTripsToday: string | null = null;
    if (todays.length === 0) {
      const input = loadScheduleInput(db, sub, rider, today);
      const day = evaluateServiceDate(input, today);
      noTripsToday = day.exclusions[0]?.text ?? "Nothing is scheduled for today.";
    }
    out.push({
      riderId: rider.id, name: rider.name, kind: rider.kind,
      subscription: {
        id: sub.id, plan: sub.plan, mode: sub.mode, vehicleClass: sub.vehicleClass,
        outbound: `${sub.outboundStart}-${sub.outboundEnd}`, return: sub.returnStart && sub.returnEnd ? `${sub.returnStart}-${sub.returnEnd}` : null,
        monthlyPricePaise: sub.monthlyPricePaise, scheduleSource: sub.scheduleSource,
        from: placeMap.get(sub.originPlaceId)?.label ?? "Home", to: placeMap.get(sub.destinationPlaceId)?.label ?? "Destination",
      },
      next, today: todays, upcoming, noTripsToday,
    });
  }
  return { now: at.toISOString(), today, riders: out };
}

// ---- Calendar ---------------------------------------------------------------------------------------------------------

const EXCLUSION_KIND: Record<string, DayKind> = {
  holiday: "holiday", closure: "closure", skipped: "skipped", paused: "paused", leave: "leave", weekly_off: "off", not_travel_day: "off",
  awaiting_roster: "awaiting_roster", before_start: "none", after_end: "none",
};
const KIND_LABEL: Record<DayKind, string> = {
  ride: "Ride", exam: "Exam day", half_day: "Half day", holiday: "Holiday", closure: "Closed", skipped: "Skipped", paused: "Paused",
  leave: "Leave", off: "Off", awaiting_roster: "Awaiting roster", none: "No plan", done: "Done",
};

/** One month, each day marked with what happens (or why nothing does), for every rider the account may see. */
export function scheduleForUser(db: Db, user: SessionUser, month: string): ScheduleResponse {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, "validation_failed", "Use a month like 2026-12.");
  const today = todayIst();
  const at = now();
  const first = `${month}-01`;
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const last = `${month}-${String(lastDay).padStart(2, "0")}`;
  const result: ScheduleResponse = { month, today, riders: [] };

  for (const { rider, sub } of activeSubscriptions(db, user)) {
    const input = loadScheduleInput(db, sub, rider, today);
    const rows = db.select().from(trips).where(and(eq(trips.subscriptionId, sub.id), between(trips.serviceDate, first, last))).all();
    const byKey = new Map(rows.map((t) => [`${t.serviceDate}|${t.direction}`, t]));
    const calendarByDate = new Map<string, CalendarEntryLite>(input.calendar.map((c) => [c.date, c]));
    const days: DayView[] = [];

    for (let i = 0; i < lastDay; i++) {
      const date = addDays(first, i);
      const base = { date, weekday: isoWeekday(date), isToday: date === today };

      if (date < today) {
        // History comes from what actually happened.
        const dayRows = rows.filter((t) => t.serviceDate === date);
        const done = dayRows.filter((t) => t.state === "completed").length;
        const skippedRows = dayRows.filter((t) => t.state === "skipped");
        const kind: DayKind = done > 0 ? "done" : skippedRows.length > 0 ? "skipped" : "none";
        days.push({ ...base, kind, label: kind === "done" ? `Done (${done} ride${done > 1 ? "s" : ""})` : kind === "skipped" ? "Skipped" : "No ride", trips: [], skippedDirections: skippedRows.map((t) => t.direction) });
        continue;
      }

      const day = evaluateServiceDate(input, date);
      const skippedDirections: Direction[] = day.exclusions.filter((e) => e.code === "skipped").flatMap((e) => (e.direction === "both" ? (["outbound", "return"] as const) : [e.direction]));
      const dayTrips: DayTrip[] = day.trips.map((t) => {
        const row = byKey.get(`${date}|${t.direction}`);
        return {
          direction: t.direction, windowStart: t.windowStart, windowEnd: t.windowEnd, dayOffset: t.dayOffset, ...(t.note ? { note: t.note } : {}),
          ...(row ? { trip: { id: row.id, state: row.state, stateLabel: TRIP_STATE_LABELS[row.state], skip: skipEligibility(row, at), creditPaise: skipCreditPaise(sub) } } : {}),
        };
      });

      if (day.trips.length > 0) {
        const entry = calendarByDate.get(date);
        const kind: DayKind = entry?.type === "exam" ? "exam" : entry?.type === "half_day" ? "half_day" : "ride";
        const partial = skippedDirections.length > 0 ? ` · ${skippedDirections.join(" and ")} skipped` : "";
        days.push({ ...base, kind, label: `${KIND_LABEL[kind]}${partial}`, trips: dayTrips, skippedDirections });
      } else {
        const ex = day.exclusions[0];
        const kind = ex ? (EXCLUSION_KIND[ex.code] ?? "none") : "none";
        days.push({ ...base, kind, label: ex ? ex.text : "No ride", trips: [], skippedDirections });
      }
    }
    result.riders.push({ riderId: rider.id, name: rider.name, kind: rider.kind, subscriptionId: sub.id, days });
  }
  return result;
}

// ---- Skip ------------------------------------------------------------------------------------------------------------------

/**
 * A rider skips one trip before the cut-off and gets a credit. The state change is validated against the trip state
 * machine, saved as an event, and the skip is recorded on its own so trips generated later respect it.
 * Safe to retry: a second request returns the first result and creates no second credit.
 */
export function skipTrip(db: Db, user: SessionUser, tripIdValue: string): SkipResult {
  const trip = db.select().from(trips).where(eq(trips.id, tripIdValue)).get();
  // A trip the account cannot see looks exactly like a trip that does not exist.
  if (!trip || !canViewRider(db, user, trip.riderId)) throw new HttpError(404, "not_found", "We couldn't find that ride.");
  const sub = db.select().from(subscriptions).where(eq(subscriptions.id, trip.subscriptionId)).get()!;

  if (trip.state === "skipped") {
    const credit = db.select().from(credits).where(eq(credits.id, `cr_skip_${trip.id}`)).get();
    return { tripId: trip.id, state: "skipped", creditPaise: credit?.amountPaise ?? 0, alreadySkipped: true };
  }
  const eligibility = skipEligibility(trip, now());
  if (!eligibility.allowed) {
    const cutoff = new Date(eligibility.cutoffAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    throw new HttpError(
      409,
      eligibility.reason === "cutoff_passed" ? "skip_cutoff_passed" : "not_skippable",
      eligibility.reason === "cutoff_passed" ? `The cut-off for this ride passed at ${cutoff} IST, so it can no longer be skipped with a credit.` : (eligibility.message ?? "This ride can no longer be skipped."),
    );
  }

  const stamp = now().toISOString();
  const amount = skipCreditPaise(sub);
  return db.transaction((tx) => {
    tx.update(trips).set({ state: "skipped" }).where(eq(trips.id, trip.id)).run();
    const evId = `ev_${trip.id}_skipped`;
    tx.insert(tripEvents).values({ id: evId, tripId: trip.id, type: "skipped", actorUserId: user.id, idempotencyKey: `skip:${trip.id}`, payload: JSON.stringify({ creditPaise: amount }), createdAt: stamp }).run();
    tx.insert(credits).values({ id: `cr_skip_${trip.id}`, subscriptionId: sub.id, tripId: trip.id, reason: `Skipped before cut-off (${trip.serviceDate} ${trip.direction} trip)`, amountPaise: amount, actorUserId: user.id, reversalOf: null, createdAt: stamp }).run();
    tx.insert(skips).values({ id: `skip_${trip.id}`, subscriptionId: sub.id, serviceDate: trip.serviceDate, direction: trip.direction, tripId: trip.id, creditId: `cr_skip_${trip.id}`, status: "approved", actorUserId: user.id, createdAt: stamp }).run();
    tx.insert(auditLogs).values({
      id: `aud_skip_${trip.id}`, actorUserId: user.id, action: "trip.skipped", entityType: "trip", entityId: trip.id,
      before: JSON.stringify({ state: trip.state }), after: JSON.stringify({ state: "skipped", creditPaise: amount }), reason: "Rider skip before cut-off", createdAt: stamp,
    }).run();
    tx.insert(notifications).values({
      id: `nt_skip_${trip.id}`, userId: user.id, tripId: trip.id, type: "trip_skipped", title: "Ride skipped",
      body: `You skipped the ${trip.direction === "outbound" ? "outbound" : "return"} ride on ${trip.serviceDate}. A credit of ₹${(amount / 100).toLocaleString("en-IN")} will show on your next invoice.`,
      dedupeKey: `skip:${trip.id}:${user.id}`, readAt: null, createdAt: stamp,
    }).run();
    return { tripId: trip.id, state: "skipped" as const, creditPaise: amount, alreadySkipped: false };
  });
}
