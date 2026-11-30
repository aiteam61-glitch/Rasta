import { Link, Navigate, useLocation } from "react-router-dom";
import { PRICING_CONFIG, type PreviewDay } from "@rasta/shared";
import { useApi } from "../../api";
import { useAuth } from "../../auth";
import { DemoBadge } from "../../components/DemoBadge";
import { Preview } from "../onboarding/steps/ScheduleFields";
import type { OnboardingInfo } from "../onboarding/types";
import { longDate, rupees, to12 } from "../onboarding/ui";

interface TodayRider {
  riderId: string;
  name: string;
  kind: "child" | "adult";
  subscription: {
    id: string; plan: string; state: string; mode: string; vehicleClass: string; outbound: string; return: string | null;
    startDate: string; endDate: string | null; monthlyPricePaise: number; scheduleSource: "fixed" | "hr_roster"; from: string; to: string;
  };
  preview: PreviewDay[];
}
interface TodayResponse {
  today: string;
  riders: TodayRider[];
}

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
  const { data, error, loading } = useApi<TodayResponse>("/api/rider/today");
  const first = user?.name.split(" ")[0] ?? "";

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
        {data.riders.map((r) => (
          <RiderCard key={r.subscription.id} r={r} />
        ))}
        <Link to="/rider/onboarding" className="btn alt">Add another commute</Link>
      </main>
    </>
  );
}

function RiderCard({ r }: { r: TodayRider }) {
  const next = r.preview.find((d) => d.trips.length > 0);
  const sub = r.subscription;
  const school = r.kind === "child";
  const outLabel = school ? "To school" : "To work";
  const retLabel = school ? "Home from school" : "Home from work";
  const waitingForRoster = r.preview.every((d) => d.reason?.code === "awaiting_roster");
  return (
    <>
      <section className="card hero">
        <div className="row between">
          <div className="row">
            <div className="avatar" style={{ width: 44, height: 44, borderRadius: "50%", background: "#fff", color: "var(--teal-d)", display: "grid", placeItems: "center", fontWeight: 700 }}>{r.name[0]}</div>
            <div>
              <h2>{r.name}</h2>
              <p>{outLabel}: {sub.to}</p>
            </div>
          </div>
          <span className="chip ok">✔ Plan active</span>
        </div>
        {next ? (
          <>
            <p className="big">Next ride: {longDate(next.date).split(",")[0]} {longDate(next.date).split(",")[1]?.trim()}</p>
            <p>{to12(next.trips[0]!.windowStart)} to {to12(next.trips[0]!.windowEnd)} pickup. Driver and vehicle appear here once your trip is confirmed.</p>
          </>
        ) : (
          <>
            <p className="big">{waitingForRoster ? "Waiting for your HR roster" : "No rides in the next 7 days"}</p>
            <p>{r.preview[0]?.reason?.text}</p>
          </>
        )}
      </section>

      <Preview days={r.preview} outboundLabel={outLabel} returnLabel={retLabel} />

      <section className="card">
        <h2>Your plan</h2>
        <div className="row between"><small>Route</small><span style={{ textAlign: "right" }}>{sub.from} to {sub.to}</span></div>
        <div className="row between"><small>Ride</small><span>{sub.vehicleClass}, {sub.mode === "solo" ? "solo" : "shared"}</span></div>
        <div className="row between"><small>Pickup windows</small><span>{sub.outbound.replace("-", " to ")}{sub.return ? `, ${sub.return.replace("-", " to ")}` : ""}</span></div>
        <div className="row between"><small>Monthly price (before tax)</small><span>{rupees(sub.monthlyPricePaise)} <DemoBadge>Demo</DemoBadge></span></div>
        <small>Skip at least {PRICING_CONFIG.skipCutoffHours} hours before pickup to earn a credit.</small>
      </section>
    </>
  );
}
