import { and, eq } from "drizzle-orm";
import { PRICING_CONFIG, type ApprovedSkip, type CalendarEntryLite, type DateRange, type RosterShift, type ScheduleInput } from "@rasta/shared";
import type { Db } from "../db/client.js";
import { calendarEntries, leaves, rosters, skips, subscriptionPauses, type riders, type subscriptions } from "../db/schema.js";

type Sub = typeof subscriptions.$inferSelect;
type Rider = typeof riders.$inferSelect;

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/**
 * Everything the schedule rules need for one subscription, read from the database.
 * Shared by trip generation and the rider calendar, so both apply the same rules to the same facts.
 */
export function loadScheduleInput(db: Db, sub: Sub, rider: Rider, today: string): ScheduleInput {
  const calendar: CalendarEntryLite[] = rider.organisationId
    ? db.select().from(calendarEntries).where(eq(calendarEntries.organisationId, rider.organisationId)).all().map((c) => ({ date: c.date, type: c.type, note: c.note, dismissalTime: c.dismissalTime }))
    : [];

  let roster: Record<string, RosterShift> | undefined;
  let rosterPending = false;
  if (sub.scheduleSource === "hr_roster") {
    const rows = db.select().from(rosters).where(eq(rosters.riderId, rider.id)).all();
    if (rows.length === 0) rosterPending = true;
    else roster = Object.fromEntries(rows.map((r) => [r.date, r.shift]));
  }

  const leave: DateRange[] = db.select().from(leaves).where(and(eq(leaves.riderId, rider.id), eq(leaves.status, "approved"))).all().map((l) => ({ start: l.startDate, end: l.endDate }));
  const pauses: DateRange[] = db.select().from(subscriptionPauses).where(eq(subscriptionPauses.subscriptionId, sub.id)).all().map((p) => ({ start: p.startDate, end: p.endDate }));
  const skipRows: ApprovedSkip[] = db.select().from(skips).where(eq(skips.subscriptionId, sub.id)).all().map((s) => ({ date: s.serviceDate, direction: s.direction }));

  return {
    variant: rider.kind === "child" ? "school" : "work",
    weekdays: JSON.parse(sub.serviceDays) as number[],
    outbound: sub.outboundStart,
    ret: sub.returnStart,
    startDate: sub.startDate,
    endDate: sub.endDate,
    windowMinutes: minutes(sub.outboundEnd) - minutes(sub.outboundStart) || PRICING_CONFIG.pickupWindowMinutes,
    returnNextDay: sub.shiftType === "night",
    calendar,
    leave,
    pauses,
    skips: skipRows,
    today,
    ...(roster ? { roster } : {}),
    ...(rosterPending ? { rosterPending } : {}),
  };
}
