import { useState } from "react";
import type { AppArea, SessionUser } from "@rasta/shared";
import { api, ApiError, useApi } from "../api";
import { DemoBadge } from "../components/DemoBadge";

export function AreaHome({ area }: { area: AppArea }) {
  if (area === "rider") return <RiderHome />;
  if (area === "driver") return <DriverHome />;
  return <OpsHome />;
}

function Status({ loading, error }: { loading: boolean; error: ApiError | null }) {
  if (loading) return <p role="status" className="text-slate-600">Loading…</p>;
  if (error) return <p role="alert" className="text-red-700">✖ {error.message}</p>;
  return null;
}

const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN")}`;

interface RiderMe {
  riders: {
    id: string;
    name: string;
    kind: "child" | "adult";
    grade: number | null;
    homeLocality: string | null;
    subscriptions: { id: string; plan: string; state: string; mode: string; outbound: string; return: string; monthlyPricePaise: number }[];
  }[];
}

function RiderHome() {
  const { data, error, loading } = useApi<RiderMe>("/api/rider/me");
  return (
    <section>
      <h1 className="text-2xl font-semibold">Your commutes</h1>
      <p className="mt-1 text-sm text-slate-600">Live trip status, the assigned driver and alerts arrive in a later milestone. This is the persisted data your account can see.</p>
      <div className="mt-4 space-y-3">
        <Status loading={loading} error={error} />
        {data?.riders.map((r) => (
          <article key={r.id} className="rounded-lg border border-slate-200 bg-white p-4">
            <h2 className="font-semibold">
              {r.name} <span className="font-normal text-slate-500">{r.kind === "child" ? `· grade ${r.grade}` : "· you"} · {r.homeLocality}</span>
            </h2>
            {r.subscriptions.map((s) => (
              <p key={s.id} className="mt-1 text-sm text-slate-700">
                {s.plan.replace("_", " ")} · {s.mode} · pickup {s.outbound} and {s.return} · {s.state} · {rupees(s.monthlyPricePaise)}/month <DemoBadge>Demo price</DemoBadge>
              </p>
            ))}
          </article>
        ))}
        {data && data.riders.length === 0 && <p>No riders linked to this account yet.</p>}
      </div>
    </section>
  );
}

interface DriverMe {
  driver: {
    name: string;
    state: string;
    isStandby: boolean;
    vehicle: { type: string; capacity: number; registration: string; state: string } | null;
    eligibility: { eligible: boolean; reasons: string[] };
  };
}

function DriverHome() {
  const { data, error, loading } = useApi<DriverMe>("/api/driver/me");
  const d = data?.driver;
  return (
    <section>
      <h1 className="text-2xl font-semibold">Driver today</h1>
      <p className="mt-1 text-sm text-slate-600">Assigned routes and the next-stop action arrive with the planner milestone.</p>
      <div className="mt-4">
        <Status loading={loading} error={error} />
        {d && (
          <article className="rounded-lg border border-slate-200 bg-white p-4">
            <h2 className="font-semibold">
              {d.name} {d.isStandby && <span className="text-slate-500">· standby</span>}
            </h2>
            <p className="mt-1 text-sm">
              Vehicle: {d.vehicle ? `${d.vehicle.type}, ${d.vehicle.capacity} seats, ${d.vehicle.registration}` : "none"} <DemoBadge>Demo record</DemoBadge>
            </p>
            <p className={`mt-2 font-medium ${d.eligibility.eligible ? "text-green-800" : "text-red-700"}`}>
              {d.eligibility.eligible ? "✔ Eligible for assignment" : "✖ Not assignable"}
            </p>
            {d.eligibility.reasons.map((r) => (
              <p key={r} className="text-sm text-red-700">{r}</p>
            ))}
          </article>
        )}
      </div>
    </section>
  );
}

interface OpsSummary {
  demoMode: boolean;
  fixedClock: boolean;
  now: string;
  tables: { table: string; rows: number }[];
  user: SessionUser;
}

function OpsHome() {
  const { data, error, loading, reload } = useApi<OpsSummary>("/api/ops/summary");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function reset() {
    if (!window.confirm("Reset all demo data back to the seeded scenario? Trips, events and changes made since seeding will be lost.")) return;
    setBusy(true);
    setMessage(null);
    try {
      await api("/api/ops/demo/reset", { method: "POST" });
      setMessage("✔ Demo data was reset and reseeded.");
      reload();
    } catch (e) {
      setMessage(`✖ ${e instanceof ApiError ? e.message : "Reset failed"}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h1 className="text-2xl font-semibold">Operations overview</h1>
      <p className="mt-1 text-sm text-slate-600">Live trips, planner and exceptions arrive in later milestones. Below is the real database state.</p>
      <div className="mt-4 space-y-3">
        <Status loading={loading} error={error} />
        {data && (
          <>
            <p className="text-sm">
              <DemoBadge>{data.fixedClock ? "Pinned clock" : "Real clock"}</DemoBadge> Demo time: {new Date(data.now).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" disabled={busy || !data.demoMode} onClick={reset} className="min-h-11 rounded-lg bg-teal-800 px-4 text-white disabled:opacity-50">
                {busy ? "Resetting…" : "Reset demo data"}
              </button>
              <DemoBadge>Demo tool</DemoBadge>
              {message && <span role="status">{message}</span>}
            </div>
            <table className="w-full max-w-md text-left text-sm">
              <caption className="sr-only">Rows per table</caption>
              <thead>
                <tr className="border-b border-slate-300"><th className="py-1">Table</th><th className="py-1">Rows</th></tr>
              </thead>
              <tbody>
                {data.tables.map((t) => (
                  <tr key={t.table} className="border-b border-slate-100"><td className="py-1">{t.table}</td><td className="py-1">{t.rows}</td></tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  );
}
