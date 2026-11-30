import { useState } from "react";
import type { AppArea, SessionUser } from "@rasta/shared";
import { api, ApiError, useApi } from "../api";
import { DemoBadge } from "../components/DemoBadge";

export function AreaHome({ area }: { area: Exclude<AppArea, "rider"> }) {
  return area === "driver" ? <DriverHome /> : <OpsHome />;
}

function Status({ loading, error }: { loading: boolean; error: ApiError | null }) {
  if (loading) return <p role="status" className="text-slate-600">Loading…</p>;
  if (error) return <p role="alert" className="text-red-700">✖ {error.message}</p>;
  return null;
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
            <GenerateTripsCard onDone={reload} />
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

interface GenerationReport {
  from: string;
  to: string;
  subscriptions: number;
  created: number;
  updated: number;
  cancelled: number;
  unchanged: number;
  exclusionsStored: number;
  conflicts: { tripId: string; serviceDate: string; direction: string; state: string; reason: string }[];
}

/** Runs the trip generator for a window of days. The nightly job does the same for the next 7 days. */
function GenerateTripsCard({ onDone }: { onDone: () => void }) {
  const [date, setDate] = useState("");
  const [days, setDays] = useState("7");
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<GenerationReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ days, ...(date ? { date } : {}) });
      setReport(await api<GenerationReport>(`/api/ops/generate-trips?${qs}`, { method: "POST" }));
      onDone();
    } catch (e) {
      setReport(null);
      setError(e instanceof ApiError ? e.message : "Trip generation failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="max-w-md rounded-lg border border-slate-300 bg-white p-4" aria-label="Trip generation">
      <h2 className="text-lg font-semibold">Generate trips</h2>
      <p className="mt-1 text-sm text-slate-600">Creates trips from every active subscription's schedule rules. Safe to run again. A nightly job does this for the next 7 days.</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="text-sm font-medium">
          Start date (blank = tomorrow)
          <input type="date" className="mt-1 block min-h-11 rounded border border-slate-400 px-2" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="text-sm font-medium">
          Days
          <input type="number" min={1} max={14} className="mt-1 block min-h-11 w-20 rounded border border-slate-400 px-2" value={days} onChange={(e) => setDays(e.target.value)} />
        </label>
        <button type="button" disabled={busy} onClick={run} className="min-h-11 rounded-lg bg-teal-800 px-4 text-white disabled:opacity-50">{busy ? "Generating…" : "Generate trips"}</button>
      </div>
      {error && <p role="alert" className="mt-3 text-red-700">✖ {error}</p>}
      {report && (
        <div role="status" className="mt-3 text-sm">
          <p>✔ {report.from} to {report.to} for {report.subscriptions} subscriptions: <strong>{report.created}</strong> created, {report.updated} updated, {report.cancelled} cancelled, {report.unchanged} unchanged, {report.exclusionsStored} excluded days with reasons.</p>
          {report.conflicts.length > 0 && (
            <div className="mt-2 rounded border border-amber-400 bg-amber-50 p-2">
              <p className="font-medium">! {report.conflicts.length} trip(s) need a person to decide (already assigned or under way):</p>
              <ul className="list-disc pl-5">{report.conflicts.map((c) => <li key={c.tripId}>{c.serviceDate} {c.direction} ({c.state}): {c.reason}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
