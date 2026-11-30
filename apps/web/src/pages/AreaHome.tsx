import { useState } from "react";
import type { OpsLiveResponse, SessionUser } from "@rasta/shared";
import { Link } from "react-router-dom";
import { api, ApiError, useApi } from "../api";
import { DemoBadge } from "../components/DemoBadge";
import { Button, PageSkeleton } from "../components/ui";
import { useNotifications } from "../features/notifications/notifications";

function Status({ loading, error }: { loading: boolean; error: ApiError | null }) {
  if (loading) return <PageSkeleton label="Loading" cards={1} />;
  if (error) return <p role="alert" className="err">⚠ {error.message}</p>;
  return null;
}

interface OpsSummary {
  demoMode: boolean;
  fixedClock: boolean;
  now: string;
  tables: { table: string; rows: number }[];
  user: SessionUser;
}

function Kpi({ label, value, to, urgent }: { label: string; value: string | null; to: string; urgent?: boolean }) {
  return (
    <li>
      <Link to={to} className={`grid min-h-[88px] content-between rounded-ct border p-3 no-underline ${urgent ? "border-red-600 bg-red-50 text-red-900" : "border-ct-line bg-ct-card text-ct-ink"}`}>
        <small className={urgent ? "text-red-900" : ""}>{urgent && <span aria-hidden="true">⛔ </span>}{label}</small>
        {value === null ? <span aria-hidden="true" className="skeleton block h-7 w-12" /> : <b className="text-[28px] leading-none">{value}</b>}
      </Link>
    </li>
  );
}

export function OpsHome() {
  const { data, error, loading, reload } = useApi<OpsSummary>("/api/ops/summary");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const { notifications, markRead } = useNotifications();
  const alerts = notifications.filter((n) => n.priority === "high" && !n.readAt);
  const live = useApi<OpsLiveResponse>("/api/ops/live");

  async function reset() {
    if (!window.confirm("Reset all demo data back to the seeded scenario? Trips, events and changes made since seeding will be lost.")) return;
    setBusy(true);
    setMessage(null);
    try {
      await api("/api/ops/demo/reset", { method: "POST" });
      setMessage("✔ Demo data was reset and reseeded.");
      reload();
    } catch (e) {
      setMessage(`⚠ ${e instanceof ApiError ? e.message : "Reset failed"}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <h1 className="text-2xl font-bold">Operations overview</h1>
      <p className="mt-1 text-sm text-ct-mute">Where today stands, and what needs a person. Below that, the real database state.</p>
      <ul className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="At a glance">
        <Kpi label="Routes today" value={live.data ? String(live.data.routes.length) : null} to="/ops/live" />
        <Kpi label="Under way now" value={live.data ? String(live.data.counts.activeRoutes) : null} to="/ops/live" />
        <Kpi label="Unresolved incidents" value={live.data ? String(live.data.counts.unresolved) : null} to="/ops/live" urgent={(live.data?.counts.unresolved ?? 0) > 0} />
        <Kpi label="Open incidents" value={live.data ? String(live.data.counts.open) : null} to="/ops/live" />
      </ul>
      <div className="mt-4 space-y-3">
        <section aria-label="Alerts needing attention" className={`rounded-ct border-2 p-3 ${alerts.length > 0 ? "border-red-400 bg-red-50" : "border-ct-line bg-ct-card"}`}>
          <h2 className="text-lg font-semibold">Alerts needing attention {alerts.length > 0 && <span className="badge">{alerts.length}</span>}</h2>
          {alerts.length === 0 ? (
            <p className="text-sm text-slate-700">✔ No open high-priority alerts.</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {alerts.map((n) => (
                <li key={n.id} role="alert" className="rounded-lg border border-red-300 bg-white p-3">
                  <p className="font-semibold">⚠ {n.title} <DemoBadge>Demo</DemoBadge></p>
                  <p className="text-sm">{n.body}</p>
                  <p className="text-xs text-slate-600">{new Date(n.createdAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })} IST</p>
                  <Button inline className="mt-2" onClick={() => void markRead([n.id])}>Acknowledge</Button>
                </li>
              ))}
            </ul>
          )}
        </section>
        <Status loading={loading} error={error} />
        {data && (
          <>
            <p className="text-sm">
              <DemoBadge>{data.fixedClock ? "Pinned clock" : "Real clock"}</DemoBadge> Demo time: {new Date(data.now).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <Button inline loading={busy} loadingLabel="Resetting…" disabled={!data.demoMode} whyDisabled="Reset only works in demo mode." onClick={reset}>Reset demo data</Button>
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
      {error && <p role="alert" className="mt-3 err">⚠ {error}</p>}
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
