import { useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { PRICING_CONFIG, addDays, type TodayRiderView, type TodayResponse } from "@rasta/shared";
import { useApi } from "../../api";
import { useAuth } from "../../auth";
import { DemoBadge } from "../../components/DemoBadge";
import { ButtonLink, Button, Card, EmptyState, PageSkeleton, StatusChip } from "../../components/ui";
import type { OnboardingInfo } from "../onboarding/types";
import { longDate, rupees, shortDate, to12, weekdayShort } from "../onboarding/ui";
import { ScheduleCalendar } from "./Calendar";
import { LiveLine } from "./LiveLine";
import { directionLabel } from "./labels";
import { TripChip } from "./TripChip";
import { TripRow } from "./TripRow";

/** /rider sends new riders to onboarding and returning riders to Today. */
export function RiderIndex() {
  const info = useApi<OnboardingInfo>("/api/onboarding/state");
  if (info.loading && !info.data) return <PageSkeleton className="rider-main" label="Loading your plan" cards={2} />;
  if (info.error) return <Card variant="notice" className="m-4" role="alert" title="We could not load your plan"><p>{info.error.message}</p><Button variant="alt" onClick={info.reload}>Try again</Button></Card>;
  return <Navigate to={info.data?.hasSubscription ? "/rider/today" : "/rider/onboarding"} replace />;
}

export function RiderToday() {
  const { user } = useAuth();
  const location = useLocation();
  const welcome = (location.state as { welcome?: boolean } | null)?.welcome === true;
  // Bumped after a skip so the trip lists and the calendar both re-read the server.
  const [version, setVersion] = useState(0);
  const { data, error, loading, reload } = useApi<TodayResponse>("/api/rider/today", version);
  const first = user?.name.split(" ")[0] ?? "";
  const changed = () => setVersion((v) => v + 1);

  if (loading && !data) return <PageSkeleton className="rider-main" label="Loading your commute" cards={3} />;
  if (error) return <Card variant="notice" className="m-4" role="alert" title="We could not load your commute"><p>{error.message}</p><Button variant="alt" onClick={reload}>Try again</Button></Card>;
  if (!data || data.riders.length === 0) return <Navigate to="/rider/onboarding" replace />;

  return (
    <>
      <div className="bar">
        <p className="mute">{longDate(data.today)}</p>
        <h1>Hello, {first}</h1>
      </div>
      <main className="rider-main">
        {welcome && (
          <Card variant="tint" role="status" title="Your commute plan is active" aside={<StatusChip tone="ok" label="Active" />}>
            <p>We'll prepare your next trip and show the assigned driver when it's confirmed. <DemoBadge>Demo payment recorded</DemoBadge></p>
          </Card>
        )}
        {data.riders.map((r) => <RiderSection key={r.subscription.id} r={r} today={data.today} onChanged={changed} />)}
        <ScheduleCalendar today={data.today} refreshKey={version} onChanged={changed} />
        <ButtonLink to="/rider/onboarding" variant="alt" icon="＋">Add another commute</ButtonLink>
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
      <Card variant="hero" aria-label={`Next trip for ${r.name}`}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div aria-hidden="true" className="grid size-11 flex-none place-items-center rounded-full bg-white font-bold text-ct-teal-dark">{r.name[0]}</div>
            <div>
              <h2 className="m-0 text-[17px] font-bold">{r.name}</h2>
              <p>{directionLabel("outbound", r.kind)}: {sub.to}</p>
            </div>
          </div>
          {next && <TripChip state={next.state} label={next.stateLabel} />}
        </div>
        {next ? (
          <>
            <p className="text-[30px] font-bold leading-[1.1]">{when(next.pickupDate, today)}, {to12(next.windowStart)}</p>
            <p>{directionLabel(next.direction, r.kind)}. Pickup between {to12(next.windowStart)} and {to12(next.windowEnd)}.</p>
            <LiveLine tripId={next.id} onStateChange={onChanged} />
            {next.assignment ? (
              <>
                <p>Driver {next.assignment.driverName}, {next.assignment.vehicleType} {next.assignment.registration}. <DemoBadge>Demo record</DemoBadge></p>
                <ButtonLink to={`/rider/trip/${next.id}`} variant="outline" icon="🗺">Open live map</ButtonLink>
              </>
            ) : (
              <p>{next.state === "scheduled" ? "Your driver and vehicle appear here once the trip is confirmed." : next.stateLabel}</p>
            )}
          </>
        ) : (
          <>
            <p className="text-[30px] font-bold leading-[1.1]">No upcoming rides</p>
            <p>{r.noTripsToday ?? "Trips for the coming days are created each night."}</p>
          </>
        )}
      </Card>

      <Card aria-label={`Today's trips for ${r.name}`} title="Today">
        {r.today.length === 0 ? (
          <EmptyState icon="☀️" title="No rides today">{r.noTripsToday ?? "Enjoy the day. Your next ride is under Coming up."}</EmptyState>
        ) : (
          <div>
            {r.today.map((t) => (
              <TripRow key={t.id} direction={t.direction} riderKind={r.kind} windowStart={t.windowStart} windowEnd={t.windowEnd} note={t.dayOffset === 1 ? "Pickup is the next morning, after the shift" : null} trip={t} onSkipped={onChanged} />
            ))}
          </div>
        )}
      </Card>

      {r.upcoming.length > 0 && (
        <Card aria-label={`Coming up for ${r.name}`} title="Coming up">
          <div>
            {r.upcoming.map((t) => (
              <TripRow key={t.id} direction={t.direction} riderKind={r.kind} date={t.pickupDate} windowStart={t.windowStart} windowEnd={t.windowEnd} note={t.dayOffset === 1 ? "Pickup is the next morning, after the shift" : null} trip={t} onSkipped={onChanged} />
            ))}
          </div>
        </Card>
      )}

      <Card title={`Plan for ${r.name}`}>
        <div className="row between"><small>Route</small><span style={{ textAlign: "right" }}>{sub.from} to {sub.to}</span></div>
        <div className="row between"><small>Ride</small><span>{sub.vehicleClass}, {sub.mode === "solo" ? "solo" : "shared"}</span></div>
        <div className="row between"><small>Monthly price (before tax)</small><span>{rupees(sub.monthlyPricePaise)} <DemoBadge>Demo</DemoBadge></span></div>
        <small>Skip at least {PRICING_CONFIG.skipCutoffHours} hours before pickup to earn a credit.</small>
      </Card>
    </>
  );
}
