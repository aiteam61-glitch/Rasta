import { describe, expect, it } from "vitest";
import { creditPerTripPaise, evaluateServiceDate, pickupAt, skipCutoffAt, type ScheduleInput } from "./schedule.js";

// Dec 2026: Tue 1, Wed 2, Thu 3, Fri 4, Sat 5, Sun 6, Mon 7.
const base: ScheduleInput = {
  variant: "school",
  weekdays: [1, 2, 3, 4, 5],
  outbound: "07:15",
  ret: "15:15",
  startDate: "2026-11-01",
  endDate: null,
  windowMinutes: 15,
  today: "2026-11-30",
  calendar: [],
};
const dirs = (i: ScheduleInput, date: string) => evaluateServiceDate(i, date).trips.map((t) => t.direction);
const code = (i: ScheduleInput, date: string) => evaluateServiceDate(i, date).exclusions[0]?.code;

describe("rule: weekly pattern", () => {
  it("creates both trips on selected weekdays with the pickup window", () => {
    expect(evaluateServiceDate(base, "2026-12-01").trips).toEqual([
      { direction: "outbound", windowStart: "07:15", windowEnd: "07:30", dayOffset: 0 },
      { direction: "return", windowStart: "15:15", windowEnd: "15:30", dayOffset: 0 },
    ]);
  });
  it("excludes other weekdays and says why, for school and for work", () => {
    expect(code(base, "2026-12-05")).toBe("not_travel_day");
    expect(code({ ...base, variant: "work" }, "2026-12-05")).toBe("weekly_off");
    expect(evaluateServiceDate(base, "2026-12-05").exclusions[0]).toMatchObject({ direction: "both", text: "Not one of your travel days" });
  });
  it("supports custom days such as Mon, Wed and Sat", () => {
    const i = { ...base, weekdays: [1, 3, 6] };
    expect(dirs(i, "2026-12-02")).toHaveLength(2); // Wed
    expect(dirs(i, "2026-12-05")).toHaveLength(2); // Sat
    expect(code(i, "2026-12-01")).toBe("not_travel_day"); // Tue
  });
  it("leaves out a trip direction that is switched off", () => {
    expect(dirs({ ...base, ret: null }, "2026-12-01")).toEqual(["outbound"]);
    expect(dirs({ ...base, outbound: null }, "2026-12-01")).toEqual(["return"]);
  });
});

describe("rule: start and end dates", () => {
  it("creates nothing before the start date, and includes the start date itself", () => {
    const i = { ...base, startDate: "2026-12-02" };
    expect(code(i, "2026-12-01")).toBe("before_start");
    expect(dirs(i, "2026-12-02")).toHaveLength(2);
  });
  it("includes the end date and creates nothing after it", () => {
    const i = { ...base, endDate: "2026-12-02" };
    expect(dirs(i, "2026-12-02")).toHaveLength(2);
    expect(code(i, "2026-12-03")).toBe("after_end");
  });
});

describe("rule: school and company calendar", () => {
  it("creates no trips on a holiday and stores the holiday name as the reason", () => {
    const i = { ...base, calendar: [{ date: "2026-12-03", type: "holiday" as const, note: "Foundation Day" }] };
    const day = evaluateServiceDate(i, "2026-12-03");
    expect(day.trips).toHaveLength(0);
    expect(day.exclusions[0]).toMatchObject({ code: "holiday", direction: "both" });
    expect(day.exclusions[0]!.text).toContain("Foundation Day");
  });
  it("creates no trips on a closure, with its own reason code", () => {
    const i = { ...base, calendar: [{ date: "2026-12-02", type: "closure" as const, note: "Water supply failure" }] };
    expect(code(i, "2026-12-02")).toBe("closure");
    expect(dirs(i, "2026-12-02")).toHaveLength(0);
  });
  it("keeps the trips on an exam day but moves the return pickup to the dismissal time", () => {
    const i = { ...base, calendar: [{ date: "2026-12-07", type: "exam" as const, note: "Term exam", dismissalTime: "12:00" }] };
    const trips = evaluateServiceDate(i, "2026-12-07").trips;
    expect(trips[0]).toMatchObject({ direction: "outbound", windowStart: "07:15" });
    expect(trips[1]).toMatchObject({ direction: "return", windowStart: "12:00", windowEnd: "12:15" });
    expect(trips[1]!.note).toContain("Exam day");
  });
  it("keeps the trips on a half day and moves the return pickup", () => {
    const i = { ...base, calendar: [{ date: "2026-12-10", type: "half_day" as const, note: "Staff training", dismissalTime: "12:30" }] };
    expect(evaluateServiceDate(i, "2026-12-10").trips[1]).toMatchObject({ windowStart: "12:30", note: "Half day: pickup from 12:30" });
  });
  it("does not move a return pickup when the entry has no dismissal time", () => {
    const i = { ...base, calendar: [{ date: "2026-12-07", type: "exam" as const, note: "Exam", dismissalTime: null }] };
    expect(evaluateServiceDate(i, "2026-12-07").trips[1]!.windowStart).toBe("15:15");
  });
});

describe("rule: employee roster (shifts and offs)", () => {
  const roster = { "2026-12-01": "day", "2026-12-02": "weekly_off", "2026-12-03": "leave" } as const;
  const i: ScheduleInput = { ...base, variant: "work", roster: { ...roster } };
  it("creates trips on a rostered shift and ignores the weekly pattern", () => {
    expect(dirs({ ...i, weekdays: [] }, "2026-12-01")).toHaveLength(2);
  });
  it("creates no trips on a rostered weekly off or leave day", () => {
    expect(code(i, "2026-12-02")).toBe("weekly_off");
    expect(code(i, "2026-12-03")).toBe("leave");
  });
  it("creates no trips for a day the roster does not cover", () => {
    expect(code(i, "2026-12-04")).toBe("awaiting_roster");
  });
  it("creates no trips while the HR roster has not arrived", () => {
    expect(code({ ...base, variant: "work", rosterPending: true }, "2026-12-01")).toBe("awaiting_roster");
  });
});

describe("rule: leave", () => {
  const i: ScheduleInput = { ...base, leave: [{ start: "2026-12-02", end: "2026-12-03" }] };
  it("excludes every day in the leave range, including both ends", () => {
    expect(code(i, "2026-12-02")).toBe("leave");
    expect(code(i, "2026-12-03")).toBe("leave");
  });
  it("creates trips the day before and after the leave", () => {
    expect(dirs(i, "2026-12-01")).toHaveLength(2);
    expect(dirs(i, "2026-12-04")).toHaveLength(2);
  });
  it("applies to roster plans too, even on a rostered shift", () => {
    const rostered = { ...base, variant: "work" as const, roster: { "2026-12-02": "day" as const }, leave: [{ start: "2026-12-02", end: "2026-12-02" }] };
    expect(code(rostered, "2026-12-02")).toBe("leave");
  });
});

describe("rule: pauses", () => {
  it("creates no trips between the pause dates and resumes the day after", () => {
    const i: ScheduleInput = { ...base, pauses: [{ start: "2026-12-02", end: "2026-12-03" }] };
    expect(code(i, "2026-12-02")).toBe("paused");
    expect(code(i, "2026-12-03")).toBe("paused");
    expect(dirs(i, "2026-12-04")).toHaveLength(2);
  });
  it("treats a pause with no end date as open until resumed", () => {
    const i: ScheduleInput = { ...base, pauses: [{ start: "2026-12-02", end: null }] };
    expect(code(i, "2026-12-30")).toBe("paused");
    expect(dirs(i, "2026-12-01")).toHaveLength(2);
  });
  it("wins over a holiday so the reason a rider sees is their own pause", () => {
    const i: ScheduleInput = { ...base, pauses: [{ start: "2026-12-03", end: "2026-12-03" }], calendar: [{ date: "2026-12-03", type: "holiday", note: "Day off" }] };
    expect(code(i, "2026-12-03")).toBe("paused");
  });
});

describe("rule: approved skips", () => {
  it("removes only the skipped direction and stores a reason for it", () => {
    const i: ScheduleInput = { ...base, skips: [{ date: "2026-12-02", direction: "return" }] };
    const day = evaluateServiceDate(i, "2026-12-02");
    expect(day.trips.map((t) => t.direction)).toEqual(["outbound"]);
    expect(day.exclusions).toEqual([{ direction: "return", code: "skipped", text: "Skipped by you (return trip)" }]);
  });
  it("removes the whole day when both directions are skipped", () => {
    const i: ScheduleInput = { ...base, skips: [{ date: "2026-12-02", direction: "both" }] };
    const day = evaluateServiceDate(i, "2026-12-02");
    expect(day.trips).toHaveLength(0);
    expect(day.exclusions).toEqual([{ direction: "both", code: "skipped", text: "Skipped by you" }]);
  });
  it("collapses to a whole-day skip when each direction was skipped separately", () => {
    const i: ScheduleInput = { ...base, skips: [{ date: "2026-12-02", direction: "outbound" }, { date: "2026-12-02", direction: "return" }] };
    expect(code(i, "2026-12-02")).toBe("skipped");
    expect(dirs(i, "2026-12-02")).toHaveLength(0);
  });
  it("does not affect other dates", () => {
    const i: ScheduleInput = { ...base, skips: [{ date: "2026-12-02", direction: "both" }] };
    expect(dirs(i, "2026-12-01")).toHaveLength(2);
  });
});

describe("rule: a night-shift trip belongs to the date the shift starts", () => {
  const night: ScheduleInput = { ...base, variant: "work", outbound: "21:00", ret: "06:15", returnNextDay: true };

  it("keeps the morning return on the shift date, with the pickup on the next day", () => {
    const day = evaluateServiceDate(night, "2026-12-01");
    expect(day.trips.map((t) => `${t.direction}:${t.dayOffset}`)).toEqual(["outbound:0", "return:1"]);
    expect(pickupAt("2026-12-01", 1, "06:15").toISOString()).toBe("2026-12-02T00:45:00.000Z"); // 06:15 IST on 2 Dec
  });
  it("creates the return from a Friday night shift on Friday's service date, not Saturday's", () => {
    expect(evaluateServiceDate(night, "2026-12-04").trips.some((t) => t.direction === "return")).toBe(true);
    const sat = evaluateServiceDate(night, "2026-12-05");
    expect(sat.trips).toHaveLength(0);
    expect(sat.exclusions[0]!.code).toBe("weekly_off");
  });
  it("loses the return together with the shift when the shift date is excluded", () => {
    const i = { ...night, leave: [{ start: "2026-12-02", end: "2026-12-02" }] };
    expect(dirs(i, "2026-12-02")).toHaveLength(0); // the leave day has no outbound and no return
    expect(dirs(i, "2026-12-03")).toHaveLength(2);
  });
  it("uses the roster date as the shift date", () => {
    const i: ScheduleInput = { ...night, roster: { "2026-12-01": "night", "2026-12-02": "weekly_off" } };
    expect(evaluateServiceDate(i, "2026-12-01").trips).toHaveLength(2);
    expect(evaluateServiceDate(i, "2026-12-02").trips).toHaveLength(0);
  });
});

describe("rule precedence", () => {
  it("applies the earliest matching exclusion", () => {
    const all: ScheduleInput = {
      ...base, startDate: "2026-12-02", pauses: [{ start: "2026-12-01", end: "2026-12-31" }],
      calendar: [{ date: "2026-12-05", type: "holiday", note: "x" }], leave: [{ start: "2026-12-05", end: "2026-12-05" }],
    };
    expect(code(all, "2026-12-01")).toBe("before_start");
    expect(code(all, "2026-12-03")).toBe("paused");
    expect(code({ ...all, pauses: [] }, "2026-12-05")).toBe("holiday"); // holiday before leave
    expect(code({ ...all, pauses: [], calendar: [] }, "2026-12-05")).toBe("leave"); // leave before the weekly pattern
  });
});

describe("skip cut-off and credit", () => {
  it("opens the cut-off the given number of hours before the pickup window", () => {
    expect(skipCutoffAt("2026-12-01", 0, "07:15", 12).toISOString()).toBe("2026-11-30T13:45:00.000Z"); // 19:15 IST on 30 Nov
  });
  it("counts a night-shift return's cut-off from the next morning's pickup", () => {
    expect(skipCutoffAt("2026-12-01", 1, "06:15", 12).toISOString()).toBe("2026-12-01T12:45:00.000Z"); // 18:15 IST on 1 Dec, 12 hours before 06:15 on 2 Dec
  });
  it("shares the monthly base price across a typical month of trips", () => {
    expect(creditPerTripPaise(240_000, 5, 2, 4.33)).toBe(Math.round(240_000 / 43));
    expect(creditPerTripPaise(100_000, 5, 1, 4)).toBe(5_000); // 20 trips
  });
  it("never divides by zero", () => {
    expect(creditPerTripPaise(100_000, 0, 1, 4)).toBe(100_000);
  });
});
