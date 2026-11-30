import { useState } from "react";
import { addDays, type PlannedRouteView, type PlannerRunSummary, type PlannerRunView, type UnassignedView } from "@rasta/shared";
import { api, ApiError, useApi } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { RoutesMap, routeColour } from "../../components/RoutesMap";
import { longDate } from "../onboarding/ui";

const ist = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(11, 16);
const dirLabel = (d: string) => (d === "outbound" ? "Outbound" : "Return");

export function PlannerPage() {
  const summary = useApi<{ now: string }>("/api/ops/summary");
  const [date, setDate] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const runs = useApi<{ runs: PlannerRunSummary[] }>("/api/ops/planner/runs", version);
  const [run, setRun] = useState<PlannerRunView | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<"commit" | "preview" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // "Tonight's planner" plans tomorrow.
  const tomorrow = summary.data ? addDays(new Date(Date.parse(summary.data.now) + 330 * 60_000).toISOString().slice(0, 10), 1) : "";
  const chosen = date ?? tomorrow;

  async function start(commit: boolean) {
    setBusy(commit ? "commit" : "preview");
    setError(null);
    try {
      const qs = new URLSearchParams({ date: chosen, commit: String(commit) });
      setRun(await api<PlannerRunView>(`/api/ops/planner/run?${qs}`, { method: "POST" }));
      setSelected(null);
      if (commit) setVersion((v) => v + 1);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The planner failed to run.");
    } finally {
      setBusy(null);
    }
  }

  async function open(id: string) {
    if (!id) return;
    setError(null);
    try {
      setRun(await api<PlannerRunView>(`/api/ops/planner/runs/${id}`));
      setSelected(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not open that run.");
    }
  }

  return (
    <section style={{ display: "grid", gap: 16 }}>
      <div>
        <h1 className="text-2xl font-semibold">Planner</h1>
        <p className="mt-1 text-sm text-slate-600">
          We group compatible trips by direction and time, then assign an eligible driver and vehicle. Tonight's run plans tomorrow.{" "}
          <DemoBadge>Straight-line travel times</DemoBadge>
          No routing service is called, so times are estimates.
        </p>
      </div>

      <div className="rounded-lg border border-slate-300 bg-white p-4" style={{ display: "grid", gap: 12 }}>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm font-medium">
            Service date
            <input type="date" className="mt-1 block min-h-11 rounded border border-slate-400 px-2" value={chosen} onChange={(e) => setDate(e.target.value)} />
          </label>
          <button type="button" disabled={busy !== null || !chosen} onClick={() => start(true)} className="min-h-11 rounded-lg bg-teal-800 px-4 font-semibold text-white disabled:opacity-50">
            {busy === "commit" ? "Planning…" : "Run tonight's planner"}
          </button>
          <button type="button" disabled={busy !== null || !chosen} onClick={() => start(false)} className="min-h-11 rounded-lg border border-teal-800 px-4 font-semibold text-teal-900 disabled:opacity-50">
            {busy === "preview" ? "Previewing…" : "Preview only (changes nothing)"}
          </button>
          {runs.data && runs.data.runs.length > 0 && (
            <label className="text-sm font-medium">
              Earlier runs
              <select className="mt-1 block min-h-11 rounded border border-slate-400 px-2" value="" onChange={(e) => void open(e.target.value)}>
                <option value="">Open a run…</option>
                {runs.data.runs.map((r) => (
                  <option key={r.id} value={r.id}>{r.id}: {r.routeCount} routes, {r.unassignedCount} unassigned</option>
                ))}
              </select>
            </label>
          )}
        </div>
        <p className="text-sm text-slate-600">Running assigns drivers, saves the routes, notifies riders and writes the run log. Trips that already have a driver are never replanned.</p>
        {error && <p role="alert" className="text-red-700">✖ {error}</p>}
      </div>

      {!run && <p className="text-slate-600">Run the planner, or preview it, to see the groups, routes and reasons.</p>}
      {run && <RunView run={run} selected={selected} onSelect={setSelected} />}
    </section>
  );
}

function RunView({ run, selected, onSelect }: { run: PlannerRunView; selected: string | null; onSelect: (id: string | null) => void }) {
  const w = run.config.weights;
  return (
    <>
      <div className="rounded-lg border border-slate-300 bg-white p-4" role="status" aria-label="Run summary">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-semibold">{run.status === "committed" ? `✔ Run ${run.id}` : "◐ Preview (not saved)"}</h2>
          <span className="text-sm text-slate-600">for {longDate(run.serviceDate)}</span>
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-6">
          {[["Trips in", run.inputTrips], ["Groups", run.groups.length], ["Routes", run.routes.length], ["Assigned", run.assignedTrips], ["Unassigned", run.unassigned.length], ["Took", `${run.executionMs} ms`]].map(([k, v]) => (
            <div key={String(k)}><dt className="text-slate-500">{k}</dt><dd className="font-semibold">{v}</dd></div>
          ))}
        </dl>
        <p className="mt-2 text-sm text-slate-600">
          Score = {w.continuity} continuity + {w.proximity} proximity + {w.reliability} reliability + {w.capacityFit} capacity fit. Groups use a {run.config.groupWindowMinutes}-minute window; rides are limited to {run.config.maxRideMinutes} minutes.
        </p>
        {run.warnings.map((m) => <p key={m} className="mt-1 text-sm text-amber-800">! {m}</p>)}
      </div>

      {run.unassigned.length > 0 && <Unassigned items={run.unassigned} />}

      <section aria-label="Grouped trips" className="rounded-lg border border-slate-300 bg-white p-4">
        <h2 className="text-lg font-semibold">Grouped trips</h2>
        {run.groups.length === 0 && <p className="mt-1 text-slate-600">There were no scheduled trips to plan for this date.</p>}
        <div className="mt-2 grid gap-3 md:grid-cols-2">
          {run.groups.map((g) => (
            <article key={g.key} className="rounded border border-slate-200 p-3">
              <h3 className="font-semibold">{dirLabel(g.direction)} to {g.destinationLabel}</h3>
              <p className="text-sm text-slate-600">{g.windowStart} to {g.windowEnd} · {g.vehicleClass} · {g.trips.length} rider{g.trips.length > 1 ? "s" : ""}</p>
              <ul className="mt-1 text-sm">
                {g.trips.map((t) => (
                  <li key={t.tripId}>
                    {t.riderName} <span className="text-slate-500">{t.windowStart}</span>{" "}
                    <span className="rounded bg-slate-100 px-1.5 text-xs">{t.approvedPoolId ? "approved pool" : t.mode === "pool" ? "pool requested, not approved" : "solo"}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </section>

      {run.routes.length > 0 && (
        <section aria-label="Routes" className="grid gap-4 lg:grid-cols-2">
          <div style={{ display: "grid", gap: 8, alignContent: "start" }}>
            <RoutesMap routes={run.routes} selectedId={selected} onSelect={onSelect} />
            <p className="text-xs text-slate-600">Solid lines are outbound, dashed lines are returns. Straight segments between stops, not road routes. Map by OpenStreetMap contributors.</p>
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Map legend">
              {run.routes.map((r, i) => (
                <li key={r.id}><span style={{ display: "inline-block", width: 14, height: 14, borderRadius: 3, background: routeColour(i), verticalAlign: "middle", marginRight: 6 }} />Route {i + 1}: {r.driverName}</li>
              ))}
            </ul>
          </div>
          <div style={{ display: "grid", gap: 12, alignContent: "start", maxHeight: 640, overflowY: "auto" }}>
            {run.routes.map((r, i) => <RouteCard key={r.id} route={r} index={i} selected={selected === r.id} onSelect={() => onSelect(selected === r.id ? null : r.id)} />)}
          </div>
        </section>
      )}
    </>
  );
}

function Unassigned({ items }: { items: UnassignedView[] }) {
  return (
    <section aria-label="Unassigned trips" className="rounded-lg border-2 border-red-300 bg-red-50 p-4">
      <h2 className="text-lg font-semibold text-red-900">! {items.length} trip{items.length > 1 ? "s" : ""} with no driver</h2>
      <p className="text-sm text-red-900">These stay scheduled. Their riders were told we are arranging an update, not that a driver is confirmed.</p>
      <div className="mt-2 grid gap-3">
        {items.map((u) => (
          <article key={u.tripId} className="rounded border border-red-200 bg-white p-3">
            <h3 className="font-semibold">{u.riderName} · {dirLabel(u.direction)} {u.windowStart} · {u.vehicleClass}</h3>
            <p className="mt-1 text-sm">{u.reason}</p>
            <p className="mt-1 text-sm font-medium">Next step: {u.action}</p>
          </article>
        ))}
      </div>
    </section>
  );
}

function RouteCard({ route, index, selected, onSelect }: { route: PlannedRouteView; index: number; selected: boolean; onSelect: () => void }) {
  const s = route.score;
  const parts: [string, number, number][] = [
    ["Continuity", s.continuity, s.weights.continuity],
    ["Proximity", s.proximity, s.weights.proximity],
    ["Reliability", s.reliability, s.weights.reliability],
    ["Capacity fit", s.capacityFit, s.weights.capacityFit],
  ];
  return (
    <article className="rounded-lg bg-white p-3" style={{ border: selected ? "3px solid #f59e0b" : "1px solid #cbd5e1" }}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">
            <span style={{ display: "inline-block", minWidth: 24, textAlign: "center", borderRadius: 6, background: routeColour(index), color: "#fff", marginRight: 6, padding: "0 6px" }}>{index + 1}</span>
            {route.driverName} · {route.vehicleType} {route.registration}
          </h3>
          <p className="text-sm text-slate-600">{dirLabel(route.direction)} · {ist(route.startsAt)} to {ist(route.endsAt)} IST · {route.tripIds.length} of {route.capacity} seats</p>
        </div>
        <button type="button" className="min-h-11 rounded border border-slate-400 px-3 text-sm" aria-pressed={selected} onClick={onSelect}>{selected ? "Hide on map" : "Show on map"}</button>
      </div>

      <ol className="mt-2 text-sm">
        {route.stops.map((st) => (
          <li key={st.seq}>
            <span className="font-mono">{ist(st.plannedTime)}</span> {st.stopType === "pickup" ? "Pick up" : "Drop off"}: {st.riderName ?? st.label}
            {st.riderName && route.rideMinutes[st.tripId!] !== undefined && <span className="text-slate-500"> · rides {route.rideMinutes[st.tripId!]} min</span>}
          </li>
        ))}
      </ol>

      <div className="mt-2 rounded bg-teal-50 p-2 text-sm">
        <p className="font-semibold text-teal-900">Why this driver <span className="ml-1 text-base font-bold">{s.total.toFixed(2)}</span></p>
        <table className="mt-1 w-full text-left text-xs">
          <thead><tr className="text-slate-500"><th className="font-normal">Factor</th><th className="font-normal">Score</th><th className="font-normal">Weight</th></tr></thead>
          <tbody>{parts.map(([name, v, wt]) => <tr key={name}><td>{name}</td><td>{v.toFixed(2)}</td><td>× {wt}</td></tr>)}</tbody>
        </table>
        <p className="mt-1">{route.explanation}</p>
      </div>

      <details className="mt-2 text-sm">
        <summary className="min-h-11 cursor-pointer py-2">Every driver considered ({route.driverNotes.length})</summary>
        <ul>
          {route.driverNotes.map((n) => (
            <li key={n.driverId}>
              {n.outcome === "selected" ? "✔" : n.outcome === "excluded" ? "✖" : "○"} <strong>{n.driverName}</strong> ({n.outcome.replace("_", " ")}): {n.reason}
            </li>
          ))}
        </ul>
      </details>
    </article>
  );
}
