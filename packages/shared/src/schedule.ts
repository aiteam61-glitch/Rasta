export type RosterShift = "day" | "evening" | "night" | "weekly_off" | "leave";

export interface CalendarEntryLite {
  date: string;
  type: "holiday" | "exam" | "half_day" | "closure";
  note: string;
  /** Adjusted dismissal ("HH:MM") for exam and half days. */
  dismissalTime?: string | null;
}

export interface ScheduleInput {
  /** school: calendar-driven; work: weekly offs and rosters. Only changes wording of "not a travel day". */
  variant: "school" | "work";
  /** ISO weekdays travelled (1 = Monday). Ignored when a roster is supplied. */
  weekdays: number[];
  /** Start of the outbound pickup window, "HH:MM", or null when there is no outbound trip. */
  outbound: string | null;
  /** Start of the return pickup window, or null when the return trip is switched off. */
  ret: string | null;
  startDate: string;
  endDate: string | null;
  windowMinutes: number;
  /** Night shifts: the return trip happens on the morning after the shift date. */
  returnNextDay?: boolean;
  /** Roster-driven plans: per-date shift. A date missing from the map has no roster yet. */
  roster?: Record<string, RosterShift>;
  /** Corporate plans that wait for an HR roster that has not arrived. */
  rosterPending?: boolean;
  calendar: CalendarEntryLite[];
  /** The preview starts the day after this date ("today" in demo time). */
  today: string;
  days?: number;
}

export type NoTripCode = "before_start" | "after_end" | "holiday" | "not_travel_day" | "weekly_off" | "leave" | "awaiting_roster";

export interface PreviewTrip {
  direction: "outbound" | "return";
  windowStart: string;
  windowEnd: string;
  note?: string;
}

export interface PreviewDay {
  date: string;
  /** ISO weekday, 1 = Monday. */
  weekday: number;
  trips: PreviewTrip[];
  /** Set only when the day has no trip. */
  reason: { code: NoTripCode; text: string } | null;
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

export function isoWeekday(date: string): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

export function addMinutes(hhmm: string, minutes: number): string {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  const total = (((h * 60 + m + minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

const fmtDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** What happens for the trips that belong to one "shift date" (the date the outbound trip runs). */
function shiftDate(input: ScheduleInput, date: string): { outbound?: PreviewTrip; ret?: PreviewTrip; none?: PreviewDay["reason"] } {
  if (date < input.startDate) return { none: { code: "before_start", text: `Your plan starts on ${fmtDate(input.startDate)}` } };
  if (input.endDate && date > input.endDate) return { none: { code: "after_end", text: `Your plan ended on ${fmtDate(input.endDate)}` } };
  if (input.rosterPending) return { none: { code: "awaiting_roster", text: "Waiting for your HR roster: no trips until it arrives" } };

  const entry = input.calendar.find((c) => c.date === date);
  if (entry && (entry.type === "holiday" || entry.type === "closure")) {
    return { none: { code: "holiday", text: `${entry.type === "holiday" ? "Holiday" : "Closed"}: no ride (${entry.note})` } };
  }

  if (input.roster) {
    const shift = input.roster[date];
    if (!shift) return { none: { code: "awaiting_roster", text: "No roster published for this day yet" } };
    if (shift === "weekly_off") return { none: { code: "weekly_off", text: "Weekly off: no ride" } };
    if (shift === "leave") return { none: { code: "leave", text: "Approved leave: no ride" } };
  } else if (!input.weekdays.includes(isoWeekday(date))) {
    return { none: input.variant === "work" ? { code: "weekly_off", text: "Weekly off: no ride" } : { code: "not_travel_day", text: "Not one of your travel days" } };
  }

  const window = (start: string) => ({ windowStart: start, windowEnd: addMinutes(start, input.windowMinutes) });
  const outbound: PreviewTrip | undefined = input.outbound ? { direction: "outbound", ...window(input.outbound) } : undefined;
  let ret: PreviewTrip | undefined = input.ret ? { direction: "return", ...window(input.ret) } : undefined;
  if (ret && entry?.dismissalTime && (entry.type === "exam" || entry.type === "half_day")) {
    ret = { ...ret, ...window(entry.dismissalTime), note: `${entry.type === "exam" ? "Exam day" : "Half day"}: pickup from ${entry.dismissalTime}` };
  }
  return { outbound, ret };
}

/** The next `days` days (default 7) after `today`, each with its trips or the reason there are none. */
export function previewSchedule(input: ScheduleInput): PreviewDay[] {
  const days: PreviewDay[] = [];
  for (let i = 1; i <= (input.days ?? 7); i++) {
    const date = addDays(input.today, i);
    const own = shiftDate(input, date);
    const trips: PreviewTrip[] = [];
    if (own.outbound) trips.push(own.outbound);
    if (input.returnNextDay) {
      // The return trip shown on this date belongs to the previous shift date.
      const prev = shiftDate(input, addDays(date, -1));
      if (prev.ret) trips.unshift({ ...prev.ret, note: prev.ret.note ?? "After last night's shift" });
    } else if (own.ret) {
      trips.push(own.ret);
    }
    days.push({ date, weekday: isoWeekday(date), trips, reason: trips.length > 0 ? null : (own.none ?? { code: "not_travel_day", text: "No trips" }) });
  }
  return days;
}
