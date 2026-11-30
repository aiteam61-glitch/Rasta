import { useEffect, useMemo, useState } from "react";
import {
  CANT_DO_LABELS, DRIVER_CANT_DO_REASONS, INCIDENT_KINDS, INCIDENT_KIND_LABELS, REMEDIES, REMEDY_LABELS, SOCKET_EVENTS, STALE_AFTER_SECONDS,
  type CantDoReason, type IncidentKind, type IncidentView, type LiveRouteView, type OpsLiveResponse, type OpsLocationEvent, type RecoveryCandidate, type Remedy,
} from "@rasta/shared";
import { api, ApiError, useApi } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { OpsLiveMap, type VehiclePosition } from "../../components/OpsLiveMap";
import { routeColour } from "../../components/RoutesMap";
import { PageSkeleton } from "../../components/ui";
import { getSocket } from "../../socket";

const ist = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
const to12 = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
const dir = (d: string) => (d === "outbound" ? "Outbound" : "Return");

const STATUS_STYLE = {
  unresolved: { icon: "⛔", box: "border-red-500 bg-red-50", chip: "bg-red-700 text-white" },
  open: { icon: "●", box: "border-amber-500 bg-amber-50", chip: "bg-amber-200 text-amber-950" },
  recovered: { icon: "✔", box: "border-green-600 bg-green-50", chip: "bg-green-700 text-white" },
  closed: { icon: "☑", box: "border-slate-300 bg-white", chip: "bg-slate-200 text-slate-800" },
} as const;

const VERDICT = {
  selected: { icon: "✔", text: "Chosen", cls: "text-green-800" },
  feasible: { icon: "○", text: "Could take it", cls: "text-slate-700" },
  rejected: { icon: "✖", text: "Ruled out", cls: "text-slate-700" },
} as const;

const btn = "min-h-11 rounded-lg px-4 font-semibold disabled:opacity-50";
const input = "mt-1 block min-h-11 w-full rounded border border-slate-400 bg-white px-2";

/**
 * /ops/live: every route for today on a map, the exception queue with the riders affected, the candidates dispatch considered and why,
 * and the controls to simulate a driver cancelling and to open an incident. Unresolved incidents are always listed, first, and in full.
 */
export function LivePage() {
  const [version, setVersion] = useState(0);
  const { data, error, loading } = useApi<OpsLiveResponse>("/api/ops/live", version);
  const [live, setLive] = useState<Record<string, VehiclePosition>>({});
  const [now, setNow] = useState(() => Date.now());
  const [selected, setSelected] = useState<string | null>(null);
  const [panel, setPanel] = useState<"cancel" | "incident" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Push updates: positions move markers, anything else just means "read the console again".
  useEffect(() => {
    const s = getSocket();
    const refresh = () => setVersion((v) => v + 1);
    const onLocation = (e: OpsLocationEvent) => setLive((p) => ({ ...p, [e.routePlanId]: { lat: e.lat, lng: e.lng, receivedAt: e.receivedAt, stale: false } }));
    s.on(SOCKET_EVENTS.opsLocation, onLocation);
    s.on(SOCKET_EVENTS.opsState, refresh);
    s.on(SOCKET_EVENTS.opsIncident, refresh);
    s.on(SOCKET_EVENTS.opsSos, refresh);
    s.on(SOCKET_EVENTS.tripStale, refresh);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      s.off(SOCKET_EVENTS.opsLocation, onLocation);
      s.off(SOCKET_EVENTS.opsState, refresh);
      s.off(SOCKET_EVENTS.opsIncident, refresh);
      s.off(SOCKET_EVENTS.opsSos, refresh);
      s.off(SOCKET_EVENTS.tripStale, refresh);
      clearInterval(t);
    };
  }, []);

  // The newest of what the console read and what has been pushed since. A position older than 20 s is shown as last known.
  const positions = useMemo(() => {
    const out: Record<string, VehiclePosition> = {};
    for (const r of data?.routes ?? []) {
      const fetched = r.position ? { lat: r.position.lat, lng: r.position.lng, receivedAt: r.position.receivedAt, stale: false } : null;
      const pushed = live[r.routeId];
      const p = pushed && (!fetched || Date.parse(pushed.receivedAt) >= Date.parse(fetched.receivedAt)) ? pushed : fetched;
      if (p) out[r.routeId] = { ...p, stale: now - Date.parse(p.receivedAt) > STALE_AFTER_SECONDS * 1000 };
    }
    return out;
  }, [data, live, now]);

  const reload = () => setVersion((v) => v + 1);
  const unresolved = data?.counts.unresolved ?? 0;

  return (
    <section style={{ display: "grid", gap: 16 }}>
      <div>
        <h1 className="text-2xl font-semibold">Live operations</h1>
        <p className="mt-1 text-sm text-slate-600">
          Today's routes, the exception queue and dispatch recovery. <DemoBadge>Simulated GPS</DemoBadge>
          <DemoBadge>Simulated partner fleet</DemoBadge>Nothing here dispatches a real vehicle.
        </p>
      </div>

      {error && <p role="alert" className="err">⚠ {error.message}</p>}
      {loading && !data && <PageSkeleton label="Loading live operations" cards={3} />}

      {data && (
        <>
          <ul className="flex flex-wrap gap-2" aria-label="Summary">
            <Count label="Routes under way" value={data.counts.activeRoutes} icon="🚐" />
            <Count label="Unresolved: service at risk" value={data.counts.unresolved} icon="⛔" alarm={unresolved > 0} />
            <Count label="Open" value={data.counts.open} icon="●" />
            <Count label="Replacement confirmed" value={data.counts.recovered} icon="✔" />
          </ul>

          {unresolved > 0 && (
            <p role="alert" className="rounded-lg border-2 border-red-600 bg-red-50 p-3 font-semibold text-red-900">
              ⛔ {unresolved} incident{unresolved === 1 ? " has" : "s have"} no confirmed replacement. Riders on them have been told nothing is confirmed.
            </p>
          )}
          {notice && <p role="status" className="rounded-lg border border-slate-300 bg-white p-3">{notice}</p>}

          <div className="flex flex-wrap gap-3">
            <button type="button" className={`${btn} bg-teal-800 text-white`} aria-expanded={panel === "cancel"} onClick={() => setPanel(panel === "cancel" ? null : "cancel")}>
              Simulate driver cancellation
            </button>
            <button type="button" className={`${btn} border border-teal-800 text-teal-900`} aria-expanded={panel === "incident"} onClick={() => setPanel(panel === "incident" ? null : "incident")}>
              Open incident
            </button>
          </div>

          {panel === "cancel" && (
            <CancelForm
              routes={data.routes}
              initial={selected}
              onDone={(msg) => {
                setPanel(null);
                setNotice(msg);
                reload();
              }}
            />
          )}
          {panel === "incident" && (
            <IncidentForm
              routes={data.routes}
              onDone={(msg) => {
                setPanel(null);
                setNotice(msg);
                reload();
              }}
            />
          )}

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
            <div style={{ display: "grid", gap: 12, alignContent: "start" }}>
              <OpsLiveMap routes={data.routes} positions={positions} selectedId={selected} onSelect={setSelected} />
              <RoutesTable routes={data.routes} positions={positions} selected={selected} onSelect={setSelected} onCancel={(id) => { setSelected(id); setPanel("cancel"); }} />
            </div>

            <div style={{ display: "grid", gap: 12, alignContent: "start" }} aria-label="Exception queue">
              <h2 className="text-lg font-semibold">Exception queue</h2>
              {data.incidents.length === 0 && <p className="rounded-lg border border-slate-300 bg-white p-3">✔ No incidents. Use "Simulate driver cancellation" to see dispatch recovery.</p>}
              {data.incidents.map((i) => (
                <IncidentCard key={i.id} incident={i} onChanged={(msg) => { if (msg) setNotice(msg); reload(); }} />
              ))}
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function Count({ label, value, icon, alarm }: { label: string; value: number; icon: string; alarm?: boolean }) {
  return (
    <li className={`rounded-lg border px-3 py-2 ${alarm ? "border-red-600 bg-red-50 text-red-900" : "border-ct-line bg-ct-card"}`}>
      <span aria-hidden="true">{icon} </span>
      <b className="text-lg">{value}</b> <span className="text-sm">{label}</span>
    </li>
  );
}

function RoutesTable({ routes, positions, selected, onSelect, onCancel }: { routes: LiveRouteView[]; positions: Record<string, VehiclePosition>; selected: string | null; onSelect: (id: string) => void; onCancel: (id: string) => void }) {
  if (routes.length === 0) return <p className="rounded-lg border border-slate-300 bg-white p-3">No routes today. Run the planner first.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
      <table className="w-full text-left text-sm">
        <caption className="p-2 text-left font-semibold">Today's routes</caption>
        <thead>
          <tr className="border-y border-slate-200 bg-slate-50">
            <th className="p-2">Route</th><th className="p-2">Driver</th><th className="p-2">Riders</th><th className="p-2">Status</th><th className="p-2"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {routes.map((r, i) => {
            const p = positions[r.routeId];
            return (
              <tr key={r.routeId} className={`border-b border-slate-100 align-top ${selected === r.routeId ? "bg-teal-50" : ""}`}>
                <td className="p-2">
                  <button type="button" className="min-h-11 text-left underline" aria-pressed={selected === r.routeId} onClick={() => onSelect(r.routeId)}>
                    <span style={{ color: routeColour(i) }} aria-hidden="true">■ </span>{ist(r.startsAt)} {dir(r.direction)}
                  </button>
                  {r.replacement && <div><span className="rounded bg-green-100 px-1 text-xs text-green-900">✔ Replacement route</span></div>}
                </td>
                <td className="p-2">{r.driverName ?? "None"}<br /><span className="text-slate-600">{r.vehicle}</span></td>
                <td className="p-2">{r.riders.map((x) => <div key={x.tripId}>{x.riderName}: <span className="text-slate-700">{x.stateLabel}</span></div>)}</td>
                <td className="p-2">
                  {!r.started ? "Not started" : p ? (p.stale ? `⚠ Last known at ${ist(p.receivedAt)}` : "▶ Under way") : "▶ Started, waiting for location"}
                  {p && r.started && <> <DemoBadge>Simulated</DemoBadge></>}
                </td>
                <td className="p-2">
                  {r.cancellable && <button type="button" className="min-h-11 rounded border border-ct-line px-2 text-ct-ink" onClick={() => onCancel(r.routeId)}>Simulate cancellation</button>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CancelForm({ routes, initial, onDone }: { routes: LiveRouteView[]; initial: string | null; onDone: (message: string) => void }) {
  const cancellable = routes.filter((r) => r.cancellable);
  const [routeId, setRouteId] = useState(initial && cancellable.some((r) => r.routeId === initial) ? initial : (cancellable[0]?.routeId ?? ""));
  const [reason, setReason] = useState<CantDoReason>("vehicle_breakdown");
  const [partner, setPartner] = useState<"available" | "unavailable">("available");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const inc = await api<IncidentView>("/api/ops/dispatch/simulate-cancellation", { method: "POST", body: { routeId, reason, partnerFleet: partner } });
      onDone(`${inc.title}: ${inc.recovery?.summary ?? inc.statusLabel}`);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Could not simulate the cancellation.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="rounded-lg border border-slate-300 bg-white p-4" style={{ display: "grid", gap: 12 }} onSubmit={(e) => { e.preventDefault(); void submit(); }} aria-label="Simulate driver cancellation">
      <p className="text-sm">The driver gives the route up exactly as they would in their own app. Dispatch then looks for a replacement: standby first, then the nearest eligible driver, then a simulated partner fleet. <DemoBadge>Demo</DemoBadge></p>
      {cancellable.length === 0 ? (
        <p role="status">No route can be cancelled right now: every route is finished, in transit, or has no riders waiting.</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-3">
          <label className="text-sm font-medium">Route
            <select className={input} value={routeId} onChange={(e) => setRouteId(e.target.value)}>
              {cancellable.map((r) => <option key={r.routeId} value={r.routeId}>{ist(r.startsAt)} {dir(r.direction)}: {r.driverName} ({r.riders.map((x) => x.riderName).join(", ")})</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">Reason
            <select className={input} value={reason} onChange={(e) => setReason(e.target.value as CantDoReason)}>
              {DRIVER_CANT_DO_REASONS.map((r) => <option key={r} value={r}>{CANT_DO_LABELS[r]}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">If asked, the simulated partner fleet is
            <select className={input} value={partner} onChange={(e) => setPartner(e.target.value as "available" | "unavailable")}>
              <option value="available">Able to send a vehicle</option>
              <option value="unavailable">Unable to help</option>
            </select>
          </label>
        </div>
      )}
      {err && <p role="alert" className="err">⚠ {err}</p>}
      <div><button type="submit" disabled={busy || !routeId} className={`${btn} bg-slate-800 text-white`}>{busy ? "Simulating…" : "Cancel this route and find a replacement"}</button></div>
    </form>
  );
}

function IncidentForm({ routes, onDone }: { routes: LiveRouteView[]; onDone: (message: string) => void }) {
  const [kind, setKind] = useState<IncidentKind>("vehicle_issue");
  const [severity, setSeverity] = useState<"normal" | "high">("normal");
  const [title, setTitle] = useState("");
  const [detail, setDetail] = useState("");
  const [routeId, setRouteId] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      const inc = await api<IncidentView>("/api/ops/incidents", { method: "POST", body: { kind, severity, title, ...(detail ? { detail } : {}), ...(routeId ? { routeId } : {}) } });
      onDone(`Incident opened: ${inc.title}. It stays in the queue until it is closed with an outcome.`);
    } catch (e) {
      setErr(e instanceof ApiError ? e.details.map((d) => d.message).join("; ") || e.message : "Could not open the incident.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="rounded-lg border border-slate-300 bg-white p-4" style={{ display: "grid", gap: 12 }} onSubmit={(e) => { e.preventDefault(); void submit(); }} aria-label="Open incident">
      <div className="grid gap-3 md:grid-cols-3">
        <label className="text-sm font-medium">Kind
          <select className={input} value={kind} onChange={(e) => setKind(e.target.value as IncidentKind)}>{INCIDENT_KINDS.map((k) => <option key={k} value={k}>{INCIDENT_KIND_LABELS[k]}</option>)}</select>
        </label>
        <label className="text-sm font-medium">Severity
          <select className={input} value={severity} onChange={(e) => setSeverity(e.target.value as "normal" | "high")}><option value="normal">Normal</option><option value="high">High</option></select>
        </label>
        <label className="text-sm font-medium">Route it affects (optional)
          <select className={input} value={routeId} onChange={(e) => setRouteId(e.target.value)}>
            <option value="">No route</option>
            {routes.map((r) => <option key={r.routeId} value={r.routeId}>{ist(r.startsAt)} {dir(r.direction)}: {r.driverName}</option>)}
          </select>
        </label>
      </div>
      <label className="text-sm font-medium">Title
        <input className={input} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="Short description, e.g. Auto making a noise" />
      </label>
      <label className="text-sm font-medium">Details (optional)
        <textarea className={`${input} min-h-20`} value={detail} maxLength={500} onChange={(e) => setDetail(e.target.value)} />
      </label>
      {err && <p role="alert" className="err">⚠ {err}</p>}
      <div><button type="submit" disabled={busy || title.trim().length < 3} className={`${btn} bg-teal-800 text-white`}>{busy ? "Opening…" : "Open incident"}</button></div>
    </form>
  );
}

function IncidentCard({ incident: i, onChanged }: { incident: IncidentView; onChanged: (message?: string) => void }) {
  const st = STATUS_STYLE[i.status];
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const waiting = i.affected.some((a) => a.state === "reassigned" || a.state === "exception");
  const canRecover = (i.status === "open" || i.status === "unresolved") && waiting;

  async function recover() {
    setBusy(true);
    setErr(null);
    try {
      const out = await api<IncidentView>(`/api/ops/incidents/${i.id}/recover`, { method: "POST", body: {} });
      onChanged(`${out.title}: ${out.recovery?.summary ?? out.statusLabel}`);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Recovery failed.");
    } finally {
      setBusy(false);
    }
  }

  const body = (
    <div style={{ display: "grid", gap: 10 }}>
      {i.detail && <p className="text-sm">{i.detail}</p>}
      {i.recovery && <p className="text-sm font-semibold">{i.recovery.summary}</p>}

      <div>
        <h3 className="text-sm font-semibold">Affected riders</h3>
        <ul className="mt-1 text-sm">
          {i.affected.map((a) => (
            <li key={a.tripId} className="flex flex-wrap items-baseline gap-x-2 border-t border-slate-100 py-1">
              <b>{a.riderName}</b>
              <span>{dir(a.direction)}, {to12(a.windowStart)} to {to12(a.windowEnd)}</span>
              <span>· {a.stateLabel}</span>
              <span>· Driver: {a.driverName ?? "none confirmed"}</span>
              {a.needsAttention && <span className="font-semibold text-ct-warn-ink">⚠ Needs attention</span>}
            </li>
          ))}
        </ul>
      </div>

      {i.recovery && i.recovery.steps.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">Dispatch reasoning (attempt {i.recovery.attempt} of {i.attempts})</h3>
          {i.recovery.steps.map((s) => (
            <details key={s.step} open={s.outcome === "assigned" || s.outcome === "proposed" || (i.status === "unresolved" && s.outcome === "none")} className="mt-1 rounded border border-slate-200 bg-white p-2">
              <summary className="cursor-pointer text-sm font-medium">
                {s.outcome === "assigned" ? "✔" : s.outcome === "proposed" ? "◐" : s.outcome === "skipped" ? "–" : "✖"} {s.title}: {s.summary}
              </summary>
              {s.candidates.length > 0 && <CandidateTable candidates={s.candidates} />}
            </details>
          ))}
          {i.recovery.checks.length > 0 && <p className="mt-1 text-xs text-slate-700">Re-checked on the rebuilt route: {i.recovery.checks.join("; ")}.</p>}
        </div>
      )}

      <p className="rounded bg-white/70 p-2 text-sm"><b>Next:</b> {i.nextAction}</p>
      {i.status === "closed" && <p className="text-sm">Outcome: <b>{i.remedy ? REMEDY_LABELS[i.remedy] : ""}</b>. {i.closeNote}</p>}
      {err && <p role="alert" className="err">⚠ {err}</p>}

      {i.status !== "closed" && (
        <div className="flex flex-wrap gap-2">
          {canRecover && <button type="button" disabled={busy} onClick={() => void recover()} className={`${btn} bg-teal-800 text-white`}>{busy ? "Searching…" : i.attempts === 0 ? "Find replacement" : "Find replacement again"}</button>}
          <button type="button" className={`${btn} border border-slate-700`} aria-expanded={closing} onClick={() => setClosing(!closing)}>Close incident</button>
        </div>
      )}
      {i.kind === "handover" && i.status !== "closed" && i.affected[0] && <ReissueForm tripId={i.affected[0].tripId} onDone={() => onChanged("New handover codes were sent.")} />}
      {closing && <CloseForm id={i.id} unresolved={i.status === "unresolved"} onDone={() => { setClosing(false); onChanged(`Incident closed: ${i.title}`); }} />}
    </div>
  );

  return (
    <article className={`rounded-lg border-2 p-3 ${st.box}`} aria-label={`${i.statusLabel}: ${i.title}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded px-2 py-0.5 text-xs font-bold uppercase ${st.chip}`}><span aria-hidden="true">{st.icon} </span>{i.statusLabel}</span>
        {i.severity === "high" && <span className="rounded bg-ct-amber-tint px-2 py-0.5 text-xs font-bold text-ct-warn-ink">⚠ High</span>}
        <span className="text-xs text-slate-700">{i.kindLabel} · {i.source === "ops_simulated" ? "Simulated by ops" : i.source === "ops_manual" ? "Opened by ops" : "Reported by driver"} · {ist(i.createdAt)} IST</span>
        {i.source === "ops_simulated" && <DemoBadge>Simulated</DemoBadge>}
      </div>
      <h3 className="mt-1 font-semibold">{i.title}</h3>
      {i.status === "closed" ? (
        <details className="mt-1"><summary className="cursor-pointer text-sm">Show details</summary><div className="mt-2">{body}</div></details>
      ) : (
        <div className="mt-2">{body}</div>
      )}
    </article>
  );
}

function CandidateTable({ candidates }: { candidates: RecoveryCandidate[] }) {
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full text-left text-xs">
        <thead><tr className="bg-slate-50"><th className="p-1">Candidate</th><th className="p-1">Result</th><th className="p-1">Drive to pickup</th><th className="p-1">Why</th></tr></thead>
        <tbody>
          {candidates.map((c) => {
            const v = VERDICT[c.verdict];
            return (
              <tr key={`${c.step}-${c.driverId ?? c.name}`} className="border-t border-slate-100 align-top">
                <td className="p-1"><b>{c.name}</b><br />{c.vehicle}{c.driverId === null && <> <DemoBadge>Simulated</DemoBadge></>}</td>
                <td className={`p-1 font-semibold ${v.cls}`}><span aria-hidden="true">{v.icon} </span>{v.text}</td>
                <td className="p-1">{c.deadheadMinutes !== null ? `${c.deadheadMinutes} min` : "n/a"}</td>
                <td className="p-1">{c.reason}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ReissueForm({ tripId, onDone }: { tripId: string; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/ops/handovers/${tripId}/reissue`, { method: "POST", body: { reason } });
      setReason("");
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.details.map((d) => d.message).join("; ") || e.message : "Could not reissue the codes.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="rounded border border-slate-300 bg-white p-3" style={{ display: "grid", gap: 8 }} onSubmit={(e) => { e.preventDefault(); void submit(); }} aria-label="Reissue handover codes">
      <p className="text-xs text-slate-700">New one-time codes go to the authorised guardians (Demo SMS). Old codes stop working. Only do this after checking who is at the door: operations never verifies anyone for the driver.</p>
      <label className="text-sm font-medium">Why are you reissuing the codes?
        <input className={input} value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
      </label>
      {err && <p role="alert" className="err">⚠ {err}</p>}
      <div><button type="submit" disabled={busy || reason.trim().length < 3} className={`${btn} border border-teal-800 text-teal-900`}>{busy ? "Sending…" : "Reissue codes"}</button></div>
    </form>
  );
}

function CloseForm({ id, unresolved, onDone }: { id: string; unresolved: boolean; onDone: () => void }) {
  const [remedy, setRemedy] = useState<Remedy>(unresolved ? "alternative_time" : "replacement_confirmed");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/ops/incidents/${id}/close`, { method: "POST", body: { remedy, note } });
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.details.map((d) => d.message).join("; ") || e.message : "Could not close the incident.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="rounded border border-slate-300 bg-white p-3" style={{ display: "grid", gap: 8 }} onSubmit={(e) => { e.preventDefault(); void submit(); }} aria-label="Close incident">
      <p className="text-xs text-slate-700">Record what was decided and what the riders were told. A credit or refund is recorded here as a decision; billing applies it later.</p>
      <label className="text-sm font-medium">Outcome
        <select className={input} value={remedy} onChange={(e) => setRemedy(e.target.value as Remedy)}>{REMEDIES.map((r) => <option key={r} value={r}>{REMEDY_LABELS[r]}</option>)}</select>
      </label>
      <label className="text-sm font-medium">Note
        <textarea className={`${input} min-h-20`} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
      </label>
      {err && <p role="alert" className="err">⚠ {err}</p>}
      <div><button type="submit" disabled={busy || note.trim().length < 3} className={`${btn} bg-slate-800 text-white`}>{busy ? "Closing…" : "Close with this outcome"}</button></div>
    </form>
  );
}
