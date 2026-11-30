import type { DayKind, Direction, TripState } from "@rasta/shared";

/** Every status shows an icon and words, never colour alone (PRD 10.1). */
export const STATE_ICON: Record<TripState, string> = {
  scheduled: "◷", assigned: "✔", reassigned: "⇄", en_route: "➜", at_pickup: "◉", boarded: "●", in_transit: "➜",
  at_destination: "◉", completed: "✔", skipped: "↷", cancelled: "✕", no_show: "✕", exception: "!",
};

export function stateChipClass(state: TripState): string {
  if (state === "completed") return "chip ok";
  if (state === "exception") return "chip urgent";
  if (["scheduled", "assigned", "reassigned", "skipped", "cancelled", "no_show"].includes(state)) return "chip grey";
  return "chip"; // under way: amber
}

export const KIND_ICON: Record<DayKind, string> = {
  ride: "●", exam: "✎", half_day: "◐", holiday: "✕", closure: "✕", skipped: "↷", paused: "❚❚", leave: "✈", off: "–", awaiting_roster: "…", none: "", done: "✔",
};
export const KIND_SHORT: Record<DayKind, string> = {
  ride: "Ride", exam: "Exam", half_day: "Half", holiday: "Holiday", closure: "Closed", skipped: "Skip", paused: "Pause", leave: "Leave", off: "Off", awaiting_roster: "Roster", none: "", done: "Done",
};
export const KIND_LEGEND: DayKind[] = ["ride", "exam", "half_day", "holiday", "skipped", "paused", "leave", "off"];
export const KIND_LEGEND_TEXT: Partial<Record<DayKind, string>> = {
  ride: "Ride", exam: "Exam day (new pickup time)", half_day: "Half day (early pickup)", holiday: "Holiday or closure", skipped: "Skipped by you (a ride or the whole day)", paused: "Plan paused", leave: "Leave", off: "Weekly off",
};

export function directionLabel(direction: Direction, kind: "child" | "adult"): string {
  if (kind === "child") return direction === "outbound" ? "To school" : "Home from school";
  return direction === "outbound" ? "To work" : "Home from work";
}
