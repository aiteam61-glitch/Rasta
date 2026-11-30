import { and, eq, gt, inArray } from "drizzle-orm";
import { PRICING_CONFIG, previewSchedule, type PreviewDay, type RosterShift, type ScheduleInput, type SessionUser } from "@rasta/shared";
import { todayIst } from "../clock.js";
import type { Db } from "../db/client.js";
import { calendarEntries, places, riders, rosters, subscriptions } from "../db/schema.js";
import { riderIdsForUser } from "./access.js";

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export interface TodayRider {
  riderId: string;
  name: string;
  kind: "child" | "adult";
  subscription: {
    id: string; plan: string; state: string; mode: string; vehicleClass: string;
    outbound: string; return: string | null; startDate: string; endDate: string | null; monthlyPricePaise: number;
    scheduleSource: "fixed" | "hr_roster";
    from: string; to: string;
  };
  preview: PreviewDay[];
}

/** For each rider the account may see: the plan summary and the next 7 days, each with its trips or the reason there are none. */
export function todayForUser(db: Db, user: SessionUser): { today: string; riders: TodayRider[] } {
  const today = todayIst();
  const ids = riderIdsForUser(db, user);
  if (ids.length === 0) return { today, riders: [] };

  const out: TodayRider[] = [];
  const riderRows = db.select().from(riders).where(inArray(riders.id, ids)).orderBy(riders.name).all();
  const subs = db.select().from(subscriptions).where(and(inArray(subscriptions.riderId, ids), eq(subscriptions.state, "active"))).all();
  const placeMap = new Map(db.select().from(places).all().map((p) => [p.id, p]));

  for (const rider of riderRows) {
    for (const sub of subs.filter((s) => s.riderId === rider.id)) {
      const calendar = rider.organisationId
        ? db.select().from(calendarEntries).where(eq(calendarEntries.organisationId, rider.organisationId)).all().map((c) => ({ date: c.date, type: c.type, note: c.note, dismissalTime: c.dismissalTime }))
        : [];
      let roster: Record<string, RosterShift> | undefined;
      let rosterPending = false;
      if (sub.scheduleSource === "hr_roster") {
        const rows = db.select().from(rosters).where(and(eq(rosters.riderId, rider.id), gt(rosters.date, today))).all();
        if (rows.length === 0) rosterPending = true;
        else roster = Object.fromEntries(rows.map((r) => [r.date, r.shift]));
      }
      const input: ScheduleInput = {
        variant: rider.kind === "child" ? "school" : "work",
        weekdays: JSON.parse(sub.serviceDays) as number[],
        outbound: sub.outboundStart,
        ret: sub.returnStart,
        startDate: sub.startDate,
        endDate: sub.endDate,
        windowMinutes: minutes(sub.outboundEnd) - minutes(sub.outboundStart) || PRICING_CONFIG.pickupWindowMinutes,
        returnNextDay: sub.shiftType === "night",
        calendar,
        today,
        ...(roster ? { roster } : {}),
        ...(rosterPending ? { rosterPending } : {}),
      };
      out.push({
        riderId: rider.id, name: rider.name, kind: rider.kind,
        subscription: {
          id: sub.id, plan: sub.plan, state: sub.state, mode: sub.mode, vehicleClass: sub.vehicleClass,
          outbound: `${sub.outboundStart}-${sub.outboundEnd}`, return: sub.returnStart && sub.returnEnd ? `${sub.returnStart}-${sub.returnEnd}` : null,
          startDate: sub.startDate, endDate: sub.endDate, monthlyPricePaise: sub.monthlyPricePaise, scheduleSource: sub.scheduleSource,
          from: placeMap.get(sub.originPlaceId)?.label ?? "Home", to: placeMap.get(sub.destinationPlaceId)?.label ?? "Destination",
        },
        preview: previewSchedule(input),
      });
    }
  }
  return { today, riders: out };
}
