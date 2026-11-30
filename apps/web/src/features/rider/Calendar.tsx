import { useState } from "react";
import type { DayView, ScheduleResponse } from "@rasta/shared";
import { useApi } from "../../api";
import { PageSkeleton } from "../../components/ui";
import { longDate } from "../onboarding/ui";
import { KIND_ICON, KIND_LEGEND, KIND_LEGEND_TEXT, KIND_SHORT } from "./labels";
import { TripRow } from "./TripRow";

/** A day that still has a ride but where the rider skipped the other one. */
const partlySkipped = (d: DayView) => d.skippedDirections.length > 0 && d.trips.length > 0;

const WEEKDAY_HEAD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const shiftMonth = (month: string, delta: number) => {
  const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
};
const monthTitle = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });

/** A month grid per rider. Holidays, exams, half days, skips, pauses and leave are marked by icon and text, never colour alone. */
export function ScheduleCalendar({ today, refreshKey, onChanged }: { today: string; refreshKey: number; onChanged: () => void }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [selected, setSelected] = useState<{ riderId: string; date: string } | null>(null);
  const { data, error, loading } = useApi<ScheduleResponse>(`/api/rider/schedule?month=${month}`, refreshKey);
  const multiple = (data?.riders.length ?? 0) > 1;

  return (
    <section className="card" aria-label="Schedule calendar">
      <div className="row between">
        <h2>Schedule</h2>
        <div className="row" style={{ gap: 4 }}>
          <button type="button" className="link-btn" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}>‹</button>
          <strong aria-live="polite" style={{ minWidth: 118, textAlign: "center" }}>{monthTitle(month)}</strong>
          <button type="button" className="link-btn" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}>›</button>
        </div>
      </div>
      {error && <p role="alert" className="err">⚠ {error.message}</p>}
      {loading && !data && <PageSkeleton label="Loading the calendar" cards={1} />}

      {data?.riders.map((r) => {
        const lead = (new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7; // Monday first
        const detail: DayView | undefined = selected?.riderId === r.riderId ? r.days.find((d) => d.date === selected.date) : undefined;
        return (
          <div key={r.subscriptionId} style={{ display: "grid", gap: 8 }}>
            {multiple && <h3 style={{ fontWeight: 700 }}>{r.name}</h3>}
            <div role="grid" aria-label={`${r.name}, ${monthTitle(month)}`} style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4, textAlign: "center" }}>
              {WEEKDAY_HEAD.map((w) => <b key={w} style={{ fontSize: 12, color: "var(--mute)" }} role="columnheader">{w}</b>)}
              {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} />)}
              {r.days.map((d) => {
                const active = selected?.riderId === r.riderId && selected.date === d.date;
                return (
                  <button
                    key={d.date}
                    type="button"
                    role="gridcell"
                    aria-label={`${longDate(d.date)}: ${d.label}${d.isToday ? " (today)" : ""}`}
                    aria-pressed={active}
                    onClick={() => setSelected({ riderId: r.riderId, date: d.date })}
                    style={{
                      minHeight: 52, padding: "4px 0", borderRadius: 10, font: "inherit", cursor: "pointer", color: "var(--ink)",
                      background: d.kind === "holiday" || d.kind === "closure" ? "var(--amber-t)" : d.kind === "ride" || d.kind === "done" ? "var(--card)" : "var(--line)",
                      border: d.isToday ? "2px solid var(--teal)" : active ? "2px solid var(--amber)" : "1px solid var(--line)",
                      opacity: d.kind === "off" || d.kind === "none" ? 0.7 : 1,
                    }}
                  >
                    <span style={{ fontSize: 14, fontWeight: 700 }}>{Number(d.date.slice(8))}</span>
                    <small style={{ display: "block", fontSize: 11, lineHeight: 1.1 }}>
                      {partlySkipped(d) ? "↷ Part" : `${KIND_ICON[d.kind]} ${d.isToday ? "Today" : KIND_SHORT[d.kind]}`}
                    </small>
                  </button>
                );
              })}
            </div>

            {detail && (
              <div className="card" style={{ background: "var(--bg)" }} aria-live="polite">
                <h2>{longDate(detail.date)}</h2>
                {detail.trips.length === 0 ? (
                  <p>{KIND_ICON[detail.kind]} {detail.label}</p>
                ) : (
                  <>
                    <p className="mute">{KIND_ICON[detail.kind]} {detail.label}</p>
                    {detail.trips.map((t) => (
                      <TripRow key={t.direction} direction={t.direction} riderKind={r.kind} windowStart={t.windowStart} windowEnd={t.windowEnd} note={t.note ?? (t.dayOffset === 1 ? "Pickup is the next morning, after the shift" : null)} trip={t.trip} onSkipped={onChanged} />
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}

      <ul aria-label="Legend" style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexWrap: "wrap", gap: "4px 14px" }}>
        {KIND_LEGEND.map((k) => <li key={k}><small>{KIND_ICON[k]} {KIND_LEGEND_TEXT[k]}</small></li>)}
      </ul>
    </section>
  );
}
