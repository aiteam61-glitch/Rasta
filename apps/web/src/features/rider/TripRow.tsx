import { useState } from "react";
import type { Direction, SkipResult, TripView } from "@rasta/shared";
import { api, ApiError } from "../../api";
import { rupees, shortDate, to12, weekdayShort } from "../onboarding/ui";
import { STATE_ICON, directionLabel, stateChipClass } from "./labels";

export type SkippableTrip = Pick<TripView, "id" | "state" | "stateLabel" | "skip" | "creditPaise"> & { assignment?: TripView["assignment"] };

interface Props {
  direction: Direction;
  riderKind: "child" | "adult";
  windowStart: string;
  windowEnd: string;
  /** Shown before the time for trips that are not today. */
  date?: string;
  note?: string | null | undefined;
  /** Absent until the trip has been generated. */
  trip?: SkippableTrip | undefined;
  onSkipped: () => void;
}

/** One trip: its window, a status with icon and text, and a Skip action that respects the cut-off. */
export function TripRow({ direction, riderKind, windowStart, windowEnd, date, note, trip, onSkipped }: Props) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function skip() {
    if (!trip) return;
    setBusy(true);
    setError(null);
    try {
      await api<SkipResult>(`/api/rider/trips/${trip.id}/skip`, { method: "POST" });
      setConfirming(false);
      onSkipped();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not skip this ride. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const cutoff = trip ? new Date(trip.skip.cutoffAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", hour: "numeric", minute: "2-digit" }) : "";
  return (
    <div style={{ display: "grid", gap: 6, padding: "10px 0", borderTop: "1px solid var(--line)" }}>
      <div className="row between" style={{ alignItems: "flex-start" }}>
        <div>
          <p>
            <strong>{directionLabel(direction, riderKind)}</strong>
            {date && <span className="mute"> · {weekdayShort(date)} {shortDate(date)}</span>}
          </p>
          <small>{to12(windowStart)} to {to12(windowEnd)} pickup{note ? ` · ${note}` : ""}</small>
        </div>
        {trip ? <span className={stateChipClass(trip.state)}>{STATE_ICON[trip.state]} {trip.stateLabel}</span> : <span className="chip grey">◷ Not created yet</span>}
      </div>

      {trip?.assignment && (
        <small>Driver {trip.assignment.driverName}, {trip.assignment.vehicleType} {trip.assignment.registration} <span className="chip grey" style={{ padding: "1px 8px" }}>Demo record</span></small>
      )}
      {trip?.skip.allowed && !confirming && (
        <button type="button" className="btn alt" style={{ minHeight: 44, padding: 10 }} onClick={() => setConfirming(true)}>Skip this ride</button>
      )}
      {trip?.skip.allowed && confirming && (
        <div className="card" style={{ background: "var(--tint)" }} role="group" aria-label="Confirm skip">
          <p>Skip this ride? You'll get a credit of <strong>{rupees(trip.creditPaise)}</strong> on your next invoice.</p>
          <small>Skipping closes at {cutoff} IST.</small>
          <div className="row">
            <button type="button" className="btn" style={{ minHeight: 44, padding: 10 }} disabled={busy} onClick={skip}>{busy ? "Skipping…" : "Yes, skip"}</button>
            <button type="button" className="link-btn" disabled={busy} onClick={() => setConfirming(false)}>Keep my ride</button>
          </div>
        </div>
      )}
      {trip && !trip.skip.allowed && trip.state !== "skipped" && trip.skip.reason === "cutoff_passed" && <small>ⓘ Skip closed: the cut-off passed at {cutoff} IST.</small>}
      {trip?.state === "skipped" && <small>↷ You skipped this ride. Your credit shows on your next invoice.</small>}
      {error && <span className="err" role="alert">✖ {error}</span>}
    </div>
  );
}
