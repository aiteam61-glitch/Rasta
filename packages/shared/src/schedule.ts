export type RosterShift = "day" | "evening" | "night" | "weekly_off" | "leave";
export type Direction = "outbound" | "return";

export interface CalendarEntryLite {
  date: string;
  type: "holiday" | "exam" | "half_day" | "closure";
  note: string;
  /** Adjusted dismissal ("HH:MM") for exam and half days. */
  dismissalTime?: string | null;
}

/** An inclusive range of dates. A null end means "until further notice". */
export interface DateRange {
  start: string;
  end: string | null;
}

export interface ApprovedSkip {
  date: string;
  /** The service-date trip direction that was skipped, or both. */
  direction: Direction | "both";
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
  /** Night shifts: the return pickup happens on the morning after the shift date (the trip still belongs to the shift date). */
  returnNextDay?: boolean;
  /** Roster-driven plans: per-date shift. A date missing from the map has no roster yet. */
  roster?: Record<string, RosterShift>;
  /** Corporate plans that wait for an HR roster that has not arrived. */
  rosterPending?: boolean;
  calendar: CalendarEntryLite[];
  /** Approved leave for the rider. Applies to every plan type. */
  leave?: DateRange[];
  /** Subscription pauses. Trip generation stops for these dates. */
  pauses?: DateRange[];
  /** Skips the rider made before the cut-off. */
  skips?: ApprovedSkip[];
  /** The preview starts the day after this date ("today" in demo time). */
  today: string;
  days?: number;
}

export type NoTripCode =
  | "before_start" | "after_end" | "paused" | "holiday" | "closure" | "leave"
  | "not_travel_day" | "weekly_off" | "awaiting_roster" | "skipped";

export interface PlannedTrip {
  direction: Direction;
  windowStart: string;
  windowEnd: string;
  /** Days after the service date on which the pickup window actually happens (1 for a night shift's morning return). */
  dayOffset: 0 | 1;
  note?: string;
}

export interface Exclusion {
  /** "both" when the whole service date is excluded. */
  direction: Direction | "both";
  code: NoTripCode;
  text: string;
}

/** What the schedule rules produce for one service date. Trips and exclusions are never both "both". */
export interface ServiceDay {
  serviceDate: string;
  trips: PlannedTrip[];
  exclusions: Exclusion[];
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

const inRange = (date: string, r: DateRange) => date >= r.start && (r.end === null || date <= r.end);

/** The moment a pickup window opens, in Asia/Kolkata (+05:30). */
export function pickupAt(serviceDate: string, dayOffset: number, windowStart: string): Date {
  return new Date(Date.parse(`${addDays(serviceDate, dayOffset)}T${windowStart}:00+05:30`));
}

/** The last moment a rider can skip a trip with a credit: `cutoffHours` before the pickup window opens. */
export function skipCutoffAt(serviceDate: string, dayOffset: number, windowStart: string, cutoffHours: number): Date {
  return new Date(pickupAt(serviceDate, dayOffset, windowStart).getTime() - cutoffHours * 3_600_000);
}

/** Credit for one skipped trip: the base monthly price shared across the trips in a typical month. */
export function creditPerTripPaise(basePaise: number, daysPerWeek: number, legs: 1 | 2, weeksPerMonth: number): number {
  const trips = Math.max(1, Math.round(daysPerWeek * weeksPerMonth * legs));
  return Math.round(basePaise / trips);
}

/**
 * The single source of truth for "what happens on this service date".
 * Used by trip generation, the 7-day preview and the rider calendar so they can never disagree.
 *
 * Rules, in order (the first one that excludes the whole date wins):
 * start and end dates, pauses, roster not received, school/company holidays and closures, rider leave,
 * roster shifts and offs or the weekly pattern. Exam and half days keep the trips but move the return pickup.
 * Skips then remove individual directions. A night shift's trips belong to the date the shift starts.
 */
export function evaluateServiceDate(input: ScheduleInput, date: string): ServiceDay {
  const day = (exclusion: Omit<Exclusion, "direction">): ServiceDay => ({ serviceDate: date, trips: [], exclusions: [{ direction: "both", ...exclusion }] });

  if (date < input.startDate) return day({ code: "before_start", text: `Your plan starts on ${fmtDate(input.startDate)}` });
  if (input.endDate && date > input.endDate) return day({ code: "after_end", text: `Your plan ended on ${fmtDate(input.endDate)}` });
  if (input.pauses?.some((p) => inRange(date, p))) return day({ code: "paused", text: "Plan paused: no ride" });
  if (input.rosterPending) return day({ code: "awaiting_roster", text: "Waiting for your HR roster: no trips until it arrives" });

  const entry = input.calendar.find((c) => c.date === date);
  if (entry?.type === "holiday") return day({ code: "holiday", text: `Holiday: no ride (${entry.note})` });
  if (entry?.type === "closure") return day({ code: "closure", text: `Closed: no ride (${entry.note})` });

  if (input.leave?.some((l) => inRange(date, l))) return day({ code: "leave", text: "Approved leave: no ride" });

  if (input.roster) {
    const shift = input.roster[date];
    if (!shift) return day({ code: "awaiting_roster", text: "No roster published for this day yet" });
    if (shift === "weekly_off") return day({ code: "weekly_off", text: "Weekly off: no ride" });
    if (shift === "leave") return day({ code: "leave", text: "Approved leave: no ride" });
  } else if (!input.weekdays.includes(isoWeekday(date))) {
    return day(input.variant === "work" ? { code: "weekly_off", text: "Weekly off: no ride" } : { code: "not_travel_day", text: "Not one of your travel days" });
  }

  const window = (start: string) => ({ windowStart: start, windowEnd: addMinutes(start, input.windowMinutes) });
  const trips: PlannedTrip[] = [];
  if (input.outbound) trips.push({ direction: "outbound", ...window(input.outbound), dayOffset: 0 });
  if (input.ret) {
    let ret: PlannedTrip = { direction: "return", ...window(input.ret), dayOffset: input.returnNextDay ? 1 : 0 };
    if (entry?.dismissalTime && (entry.type === "exam" || entry.type === "half_day")) {
      ret = { ...ret, ...window(entry.dismissalTime), note: `${entry.type === "exam" ? "Exam day" : "Half day"}: pickup from ${entry.dismissalTime}` };
    }
    trips.push(ret);
  }

  // Approved skips remove single directions and keep a reason for each.
  const exclusions: Exclusion[] = [];
  const kept = trips.filter((t) => {
    const skipped = input.skips?.some((s) => s.date === date && (s.direction === "both" || s.direction === t.direction));
    if (skipped) exclusions.push({ direction: t.direction, code: "skipped", text: `Skipped by you (${t.direction === "outbound" ? "outbound" : "return"} trip)` });
    return !skipped;
  });
  if (kept.length === 0 && exclusions.length > 0) return { serviceDate: date, trips: [], exclusions: [{ direction: "both", code: "skipped", text: "Skipped by you" }] };
  return { serviceDate: date, trips: kept, exclusions };
}

// ---- Calendar-day preview ---------------------------------------------------------------------------------------------

export interface PreviewTrip {
  direction: Direction;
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

/**
 * The next `days` days (default 7) after `today`, shown by the day each pickup actually happens.
 * A night shift's morning return appears on the next calendar day even though the trip belongs to the shift date.
 */
export function previewSchedule(input: ScheduleInput): PreviewDay[] {
  const out: PreviewDay[] = [];
  for (let i = 1; i <= (input.days ?? 7); i++) {
    const date = addDays(input.today, i);
    const own = evaluateServiceDate(input, date);
    const trips: PreviewTrip[] = own.trips.filter((t) => t.dayOffset === 0).map(({ direction, windowStart, windowEnd, note }) => ({ direction, windowStart, windowEnd, ...(note ? { note } : {}) }));
    const carried = evaluateServiceDate(input, addDays(date, -1)).trips.filter((t) => t.dayOffset === 1);
    for (const t of carried) trips.unshift({ direction: t.direction, windowStart: t.windowStart, windowEnd: t.windowEnd, note: t.note ?? "After last night's shift" });
    const reason = own.exclusions[0] ?? { code: "not_travel_day" as const, text: "No trips" };
    out.push({ date, weekday: isoWeekday(date), trips, reason: trips.length > 0 ? null : { code: reason.code, text: reason.text } });
  }
  return out;
}
