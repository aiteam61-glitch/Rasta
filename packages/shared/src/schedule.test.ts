import { describe, expect, it } from "vitest";
import { addDays, addMinutes, isoWeekday, previewSchedule, type ScheduleInput } from "./schedule.js";

// Demo "today" is Monday 30 Nov 2026, so the preview runs Tue 1 Dec to Mon 7 Dec.
const school: ScheduleInput = {
  variant: "school",
  weekdays: [1, 2, 3, 4, 5],
  outbound: "07:15",
  ret: "15:15",
  startDate: "2026-11-01",
  endDate: null,
  windowMinutes: 15,
  today: "2026-11-30",
  calendar: [
    { date: "2026-12-03", type: "holiday", note: "School Foundation Day" },
    { date: "2026-12-07", type: "exam", note: "Term exam day", dismissalTime: "12:00" },
  ],
};
const byDate = (days: ReturnType<typeof previewSchedule>) => Object.fromEntries(days.map((d) => [d.date, d]));

describe("date helpers", () => {
  it("adds days, weekdays and minutes correctly", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(isoWeekday("2026-11-30")).toBe(1); // Monday
    expect(isoWeekday("2026-12-06")).toBe(7); // Sunday
    expect(addMinutes("23:50", 20)).toBe("00:10");
  });
});

describe("previewSchedule", () => {
  it("covers the 7 days after today", () => {
    const days = previewSchedule(school);
    expect(days).toHaveLength(7);
    expect(days[0]!.date).toBe("2026-12-01");
    expect(days[6]!.date).toBe("2026-12-07");
  });

  it("shows both trips with the pickup window on a normal day", () => {
    const d = byDate(previewSchedule(school))["2026-12-01"]!;
    expect(d.reason).toBeNull();
    expect(d.trips).toEqual([
      { direction: "outbound", windowStart: "07:15", windowEnd: "07:30" },
      { direction: "return", windowStart: "15:15", windowEnd: "15:30" },
    ]);
  });

  it("gives the holiday as the reason for no trip", () => {
    const d = byDate(previewSchedule(school))["2026-12-03"]!;
    expect(d.trips).toHaveLength(0);
    expect(d.reason?.code).toBe("holiday");
    expect(d.reason?.text).toContain("School Foundation Day");
  });

  it("explains weekends as not travel days for school and weekly off for work", () => {
    expect(byDate(previewSchedule(school))["2026-12-05"]!.reason?.code).toBe("not_travel_day");
    expect(byDate(previewSchedule({ ...school, variant: "work", calendar: [] }))["2026-12-05"]!.reason?.code).toBe("weekly_off");
  });

  it("moves the return pickup on an exam day and says why", () => {
    const d = byDate(previewSchedule(school))["2026-12-07"]!;
    expect(d.trips[0]!.windowStart).toBe("07:15");
    expect(d.trips[1]).toMatchObject({ direction: "return", windowStart: "12:00", windowEnd: "12:15" });
    expect(d.trips[1]!.note).toContain("Exam day");
  });

  it("gives a reason before the start date and after the end date", () => {
    const early = byDate(previewSchedule({ ...school, startDate: "2026-12-04" }));
    expect(early["2026-12-02"]!.reason?.code).toBe("before_start");
    expect(early["2026-12-04"]!.trips).toHaveLength(2);
    const late = byDate(previewSchedule({ ...school, endDate: "2026-12-02" }));
    expect(late["2026-12-02"]!.trips).toHaveLength(2);
    expect(late["2026-12-04"]!.reason?.code).toBe("after_end");
  });

  it("omits the return trip when it is switched off", () => {
    const d = byDate(previewSchedule({ ...school, ret: null }))["2026-12-01"]!;
    expect(d.trips.map((t) => t.direction)).toEqual(["outbound"]);
  });

  it("puts a night-shift return on the morning after the shift", () => {
    const night: ScheduleInput = { ...school, variant: "work", calendar: [], outbound: "21:00", ret: "06:15", returnNextDay: true };
    const d = byDate(previewSchedule(night));
    // Tuesday: last night's (Monday) return in the morning, then tonight's outbound.
    expect(d["2026-12-01"]!.trips.map((t) => `${t.direction}@${t.windowStart}`)).toEqual(["return@06:15", "outbound@21:00"]);
    // Saturday: only Friday night's return; no outbound.
    expect(d["2026-12-05"]!.trips.map((t) => `${t.direction}@${t.windowStart}`)).toEqual(["return@06:15"]);
    expect(d["2026-12-05"]!.reason).toBeNull();
    // Sunday: nothing.
    expect(d["2026-12-06"]!.trips).toHaveLength(0);
  });

  it("follows a roster for weekly off, leave and missing days", () => {
    const rostered: ScheduleInput = {
      ...school,
      variant: "work",
      calendar: [],
      roster: { "2026-12-01": "day", "2026-12-02": "leave", "2026-12-03": "weekly_off" },
    };
    const d = byDate(previewSchedule(rostered));
    expect(d["2026-12-01"]!.trips).toHaveLength(2);
    expect(d["2026-12-02"]!.reason?.code).toBe("leave");
    expect(d["2026-12-03"]!.reason?.code).toBe("weekly_off");
    expect(d["2026-12-04"]!.reason?.code).toBe("awaiting_roster");
  });

  it("creates no trips while an HR roster is pending", () => {
    const days = previewSchedule({ ...school, variant: "work", rosterPending: true });
    expect(days.every((d) => d.trips.length === 0 && d.reason?.code === "awaiting_roster")).toBe(true);
  });
});
