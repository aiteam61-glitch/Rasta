import { useState } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { PRICING_CONFIG, addDays, type TodayRiderView, type TodayResponse } from "@rasta/shared";
import { useApi } from "../../api";
import { useAuth } from "../../auth";
import { DemoBadge } from "../../components/DemoBadge";
import type { OnboardingInfo } from "../onboarding/types";
import { longDate, rupees, shortDate, to12, weekdayShort } from "../onboarding/ui";
import { ScheduleCalendar } from "./Calendar";
import { LiveLine } from "./LiveLine";
import { STATE_ICON, directionLabel, stateChipClass } from "./labels";
import { TripRow } from "./TripRow";

/** /rider sends new riders to onboarding and returning riders to Today. */
export function RiderIndex() {
  const info = useApi<OnboardingInfo>("/api/onboarding/state");
  if (info.loading && !info.data) return <p className="rider-main" role="status">Loading…</p>;
  if (info.error) return <p className="rider-main" role="alert">✖ {info.error.message}</p>;
  return <Navigate to={info.data?.hasSubscription ? "/rider/today" : "/rider/onboarding"} replace />;
}

export function RiderToday() {
  const { user } = useAuth();
  const location = useLocation();
  const welcome = (location.state as { welcome?: boolean } | null)?.welcome === true;
  // Bumped after a skip so the trip lists and the calendar both re-read the server.
  const [version, setVersion] = useState(0);
  const { data, error, loading } = useApi<TodayResponse>("/api/rider/today", version);
  const first = user?.name.split(" ")[0] ?? "";
  const changed = () => setVersion((v) => v + 1);

  if (loading && !data) return <p className="rider-main" role="status">Loading your commute…</p>;
  if (error) return <p className="rider-main" role="alert">✖ {error.message}</p>;
  if (!data || data.riders.length === 0) return <Navigate to="/rider/onboarding" replace />;

  return (
    <>
      <div className="bar">
        <p className="mute">{longDate(data.today)}</p>
        <h1>Hello, {first}</h1>
      </div>
      <main className="rider-main">
        {welcome && (
          <section className="card" role="status" style={{ background: "var(--green-t)", borderColor: "var(--green)" }}>
            <h2>✔ Your commute plan is active</h2>
            <p>We'll prepare your next trip and show the assigned driver when it's confirmed. <DemoBadge>Demo payment recorded</DemoBadge></p>
          </section>
        )}
        {data.riders.map((r) => <RiderSection key={r.subscription.id} r={r} today={data.today} onChanged={changed} />)}
        <ScheduleCalendar today={data.today} refreshKey={version} onChanged={changed} />
        <Link to="/rider/onboarding" className="btn alt">Add another commute</Link>
      </main>
    </>
  );
}

function when(date: string, today: string): string {
  if (date === today) return "Today";
  if (date === addDays(today, 1)) return "Tomorrow";
  return `${weekdayShort(date)} ${shortDate(date)}`;
}

function RiderSection({ r, today, onChanged }: { r: TodayRiderView; today: string; onChanged: () => void }) {
  const sub = r.subscription;
  const next = r.next;
  return (
    <>
      <section className="card hero" aria-label={`Next trip for ${r.name}`}>
        <div className="row between">
          <div className="row">
            <div style={{ width: 44, height: 44, borderRadius: "50%", background: "#fff", color: "var(--teal-d)", display: "grid", placeItems: "center", fontWeight: 700, flex: "none" }}>{r.name[0]}</div>
            <div>
              <h2>{r.name}</h2>
              <p>{directionLabel("outbound", r.kind)}: {sub.to}</p>
            </div>
          </div>
          {next && <span className={stateChipClass(next.state)}>{STATE_ICON[next.state]} {next.stateLabel}</span>}
        </div>
        {next ? (
          <>
            <p className="big">{when(next.pickupDate, today)}, {to12(next.windowStart)}</p>
            <p>{directionLabel(next.direction, r.kind)}. Pickup between {to12(next.windowStart)} and {to12(next.windowEnd)}.</p>
            <LiveLine tripId={next.id} onStateChange={onChanged} />
            {next.assignment && <Link className="btn alt" to={`/rider/trip/${next.id}`}>🗺 Open live map</Link>}
            {next.assignment ? (
              <p>Driver {next.assignment.driverName}, {next.assignment.vehicleType} {next.assignment.registration}. <DemoBadge>Demo record</DemoBadge></p>
            ) : (
              <p>{next.state === "scheduled" ? "Your driver and vehicle appear here once the trip is confirmed." : next.stateLabel}</p>
            )}
          </>
        ) : (
          <>
            <p className="big">No upcoming rides</p>
            <p>{r.noTripsToday ?? "Trips for the coming days are created each night."}</p>
          </>
        )}
      </section>

      <Link className="btn alt" to="/rider/billing">🧾 Invoice and credits</Link>
      {r.kind === "child" && <Link className="btn alt" to="/rider/children">👪 Guardians, ID card and handover</Link>}

      <section className="card" aria-label={`Today's trips for ${r.name}`}>
        <h2>Today</h2>
        {r.today.length === 0 ? (
          <p>○ No trips today. {r.noTripsToday}</p>
        ) : (
          <div>
            {r.today.map((t) => (
              <TripRow key={t.id} direction={t.direction} riderKind={r.kind} windowStart={t.windowStart} windowEnd={t.windowEnd} note={t.dayOffset === 1 ? "Pickup is the next morning, after the shift" : null} trip={t} onSkipped={onChanged} />
            ))}
          </div>
        )}
      </section>

      {r.upcoming.length > 0 && (
        <section className="card" aria-label={`Coming up for ${r.name}`}>
          <h2>Coming up</h2>
          <div>
            {r.upcoming.map((t) => (
              <TripRow key={t.id} direction={t.direction} riderKind={r.kind} date={t.pickupDate} windowStart={t.windowStart} windowEnd={t.windowEnd} note={t.dayOffset === 1 ? "Pickup is the next morning, after the shift" : null} trip={t} onSkipped={onChanged} />
            ))}
          </div>
        </section>
      )}

      <section className="card">
        <h2>Plan for {r.name}</h2>
        <div className="row between"><small>Route</small><span style={{ textAlign: "right" }}>{sub.from} to {sub.to}</span></div>
        <div className="row between"><small>Ride</small><span>{sub.vehicleClass}, {sub.mode === "solo" ? "solo" : "shared"}</span></div>
        <div className="row between"><small>Monthly price (before tax)</small><span>{rupees(sub.monthlyPricePaise)} <DemoBadge>Demo</DemoBadge></span></div>
        <small>Skip at least {PRICING_CONFIG.skipCutoffHours} hours before pickup to earn a credit.</small>
      </section>
    </>
  );
}
