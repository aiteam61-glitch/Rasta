import { useCallback, useEffect, useRef, useState } from "react";
import {
  CANT_DO_LABELS, DRIVER_CANT_DO_REASONS, SOCKET_EVENTS,
  type CantDoReason, type DriverRouteView, type DriverRoutesResponse, type DriverStopView, type NextStepView,
} from "@rasta/shared";
import { api, ApiError, useApi } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { getSocket } from "../../socket";
import { STATE_ICON, stateChipClass } from "../rider/labels";
import { HandoverPanel } from "./HandoverPanel";
import { ScanBox } from "./ScanBox";

type ActionBody =
  | { action: "start" }
  | { action: "arrive" | "board" | "no_show" | "drop"; tripIds: string[] }
  | { action: "cant_do"; reason: CantDoReason; note?: string };

interface DriverMe {
  driver: { name: string; isStandby: boolean; vehicle: { type: string; capacity: number; registration: string } | null; eligibility: { eligible: boolean; reasons: string[] } };
}

const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function DriverApp() {
  const [version, setVersion] = useState(0);
  const routes = useApi<DriverRoutesResponse>("/api/driver/routes", version);
  const me = useApi<DriverMe>("/api/driver/me");
  const [selected, setSelected] = useState<string | null>(null);
  const data = routes.data;
  const underWay = data?.routes.some((r) => r.started && !r.completed) ?? false;
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  // While a route is under way, re-read it every 3 seconds, and straight away when the server pushes a prompt or a state change.
  useEffect(() => {
    if (!underWay) return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [underWay, refresh]);
  useEffect(() => {
    const s = getSocket();
    s.on(SOCKET_EVENTS.arrivalPrompt, refresh);
    s.on(SOCKET_EVENTS.tripState, refresh);
    return () => {
      s.off(SOCKET_EVENTS.arrivalPrompt, refresh);
      s.off(SOCKET_EVENTS.tripState, refresh);
    };
  }, [refresh]);

  if (routes.loading && !data) return <p className="driver-main" role="status">Loading your routes…</p>;
  if (routes.error || !data) return <p className="driver-main" role="alert">✖ {routes.error?.message ?? "Could not load your routes."}</p>;

  const today = data.routes.filter((r) => r.pickupDate === data.today);
  const upcoming = data.routes.filter((r) => r.pickupDate > data.today);
  const current = today.find((r) => r.id === selected) ?? today.find((r) => r.started && !r.completed) ?? today.find((r) => !r.completed) ?? today.at(-1);
  const d = me.data?.driver;

  return (
    <main className="driver-main">
      <div>
        <p className="mute">{dayLabel(data.today)}</p>
        <h1>Today's route</h1>
        {d && <p className="mute">{d.name}{d.vehicle ? ` · ${d.vehicle.type} ${d.vehicle.registration}` : ""} <DemoBadge>Demo record</DemoBadge></p>}
      </div>

      {d && !d.eligibility.eligible && (
        <section className="card" role="alert" style={{ borderColor: "var(--red)" }}>
          <h2>✖ You can't be assigned routes right now</h2>
          {d.eligibility.reasons.map((r) => <p key={r}>{r}</p>)}
          <p className="mute">Talk to operations to fix this.</p>
        </section>
      )}

      {data.routes.length === 0 && (
        <section className="card">
          <h2>No route assigned yet</h2>
          <p>Routes appear here after operations runs the planner. Nothing is assigned to you for today.</p>
        </section>
      )}

      {today.length > 1 && (
        <div className="chips" role="tablist" aria-label="Today's routes">
          {today.map((r, i) => (
            <button key={r.id} type="button" role="tab" aria-selected={current?.id === r.id} className="day-chip" aria-pressed={current?.id === r.id} onClick={() => setSelected(r.id)}>
              Route {i + 1} · {clock(r.startsAt)} {r.completed ? "✔" : ""}
            </button>
          ))}
        </div>
      )}

      {current && <RouteSection key={current.id} route={current} onChanged={refresh} />}

      {upcoming.length > 0 && (
        <section className="card" aria-label="Coming up">
          <h2>Coming up</h2>
          {upcoming.map((r) => (
            <p key={r.id}>
              <strong>{dayLabel(r.pickupDate)}</strong>: {r.direction === "outbound" ? "Outbound" : "Return"}, {r.stops.filter((s) => s.kind === "home").length} stop{r.stops.length > 1 ? "s" : ""}, starts about {clock(r.startsAt)}
            </p>
          ))}
          <p className="mute">You can start a route on the day it runs.</p>
        </section>
      )}
    </main>
  );
}

function RouteSection({ route, onChanged }: { route: DriverRouteView; onChanged: () => void }) {
  const deviceLoc = useRef<{ lat: number; lng: number; accuracy?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cantDoOpen, setCantDoOpen] = useState(false);

  /** One tap, one idempotency key. A network failure is retried with the same key, so a flaky signal can never record an action twice. */
  const run = useCallback(
    async (body: ActionBody) => {
      setBusy(true);
      setError(null);
      const payload = { ...body, idempotencyKey: newKey(), ...(deviceLoc.current ? { location: deviceLoc.current } : {}) };
      try {
        for (let attempt = 0; ; attempt++) {
          try {
            await api(`/api/driver/routes/${route.id}/actions`, { method: "POST", body: payload });
            break;
          } catch (e) {
            if (e instanceof ApiError && e.status === 0 && attempt < 2) {
              await sleep(600);
              continue;
            }
            throw e;
          }
        }
        setCantDoOpen(false);
        onChanged();
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Something went wrong. Check your signal and try again.");
        onChanged();
      } finally {
        setBusy(false);
      }
    },
    [route.id, onChanged],
  );

  return (
    <>
      <div className="row between">
        <h2>{route.direction === "outbound" ? "Outbound" : "Return"} · {route.stops.filter((s) => s.kind === "home").length} stop{route.stops.filter((s) => s.kind === "home").length === 1 ? "" : "s"}</h2>
        <span className={route.completed ? "chip ok" : route.started ? "chip" : "chip grey"}>{route.completed ? "✔ Complete" : route.started ? "➜ Under way" : "◷ Not started"}</span>
      </div>

      {route.completed ? (
        <section className="card" role="status">
          <h2>✔ Route complete</h2>
          <p>Every rider on this route is done. Your location is no longer being shared.</p>
        </section>
      ) : (
        route.next && <NextStopCard route={route} next={route.next} busy={busy} error={error} run={run} onChanged={onChanged} />
      )}

      {route.started && !route.completed && <LocationPanel route={route} deviceLoc={deviceLoc} />}
      <StopList route={route} />

      {!route.completed && route.status !== "cancelled" && (
        <section className="card" aria-label="Can't do this trip">
          {!cantDoOpen ? (
            <button type="button" className="btn btn-danger" onClick={() => setCantDoOpen(true)}>Can't do this trip</button>
          ) : (
            <CantDoPanel busy={busy} onCancel={() => setCantDoOpen(false)} onConfirm={(reason, note) => run({ action: "cant_do", reason, ...(note ? { note } : {}) })} error={error} />
          )}
        </section>
      )}
    </>
  );
}

function NextStopCard({ route, next, busy, error, run, onChanged }: { route: DriverRouteView; next: NextStepView; busy: boolean; error: string | null; run: (b: ActionBody) => void; onChanged: () => void }) {
  const [confirmNoShow, setConfirmNoShow] = useState<string | null>(null);
  const primary = next.primary;
  // At a child's home, the drop-off is held back until a guardian has been verified (the server enforces this too).
  const stop = route.stops.find((s) => s.seq === next.stopSeq);
  const handovers = (stop?.riders ?? []).filter((r) => r.handover && r.handover.required && r.state === "at_destination");
  const unverified = primary?.action === "drop" ? handovers.filter((r) => !r.handover?.verified && primary.tripIds.includes(r.tripId)) : [];
  return (
    <section className="card next-card" aria-label="Next stop">
      <p className="mute" style={{ fontWeight: 700 }}>{route.started ? "Next stop" : "Ready to go"} · {next.progress}</p>
      <h2 style={{ fontSize: 26, lineHeight: 1.15 }}>{next.title}</h2>
      <p>{next.detail}</p>
      {next.distanceMeters !== null && (
        <p style={{ fontWeight: 700 }}>
          {next.distanceMeters} m away{next.etaMinutes !== null ? ` · about ${next.etaMinutes} min` : ""} <span className="mute" style={{ fontWeight: 400 }}>(estimate)</span>
          {route.position?.source === "simulator" && <> <DemoBadge>Simulated location</DemoBadge></>}
        </p>
      )}
      {next.arrivalPrompt && (
        <p className="prompt" role="status">❗ {next.arrivalPrompt.message}</p>
      )}
      {handovers.map((r) => <HandoverPanel key={r.tripId} route={route} rider={r} onChanged={onChanged} />)}
      {primary && unverified.length > 0 ? (
        <p role="status" className="prompt">🔒 Verify the handover for {unverified.map((r) => r.firstName).join(" and ")} to continue. {primary.label} is held until then.</p>
      ) : primary ? (
        <button
          type="button"
          className="btn btn-xl"
          disabled={busy}
          onClick={() => run(primary.action === "start" ? { action: "start" } : { action: primary.action, tripIds: primary.tripIds })}
        >
          {busy ? "Saving…" : primary.label}
        </button>
      ) : (
        !route.started && route.startBlockedReason && <p role="status" className="mute">{route.startBlockedReason}</p>
      )}
      {error && <p className="err" role="alert">✖ {error}</p>}
      {primary?.action === "board" && <ScanBox routeId={route.id} onBoarded={onChanged} />}

      {next.noShow.map((r) =>
        confirmNoShow === r.tripId ? (
          <div key={r.tripId} className="card" role="group" aria-label={`Confirm no-show for ${r.firstName}`}>
            <p>Mark <strong>{r.firstName}</strong> as a no-show? Their family is told.</p>
            <button type="button" className="btn btn-danger" disabled={busy} onClick={() => { setConfirmNoShow(null); run({ action: "no_show", tripIds: [r.tripId] }); }}>Yes, {r.firstName} is a no-show</button>
            <button type="button" className="btn alt" onClick={() => setConfirmNoShow(null)}>Keep waiting</button>
          </div>
        ) : (
          <button key={r.tripId} type="button" className="btn alt" disabled={busy} onClick={() => setConfirmNoShow(r.tripId)}>{r.firstName} didn't show up</button>
        ),
      )}
    </section>
  );
}

function LocationPanel({ route, deviceLoc }: { route: DriverRouteView; deviceLoc: React.MutableRefObject<{ lat: number; lng: number; accuracy?: number } | null> }) {
  const [sharing, setSharing] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const lastSent = useRef(0);
  const pos = route.position;

  useEffect(() => {
    if (!sharing) return;
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const now = Date.now();
        deviceLoc.current = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy };
        if (now - lastSent.current < 3000) return; // a location every 3 seconds, as the PRD asks
        lastSent.current = now;
        const heading = p.coords.heading;
        getSocket()
          .timeout(5000)
          .emit(
            SOCKET_EVENTS.driverLocation,
            {
              lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy,
              ...(p.coords.speed !== null ? { speedKmph: Math.max(0, p.coords.speed * 3.6) } : {}),
              ...(heading !== null && !Number.isNaN(heading) ? { heading } : {}),
              recordedAt: new Date(p.timestamp).toISOString(), source: "device",
            },
            (err: Error | null, ack: { ok?: boolean; message?: string } | undefined) => setStatus(err ? "The server did not answer." : ack?.ok ? null : (ack?.message ?? "Location was not accepted.")),
          );
      },
      (e) => {
        setStatus(e.code === e.PERMISSION_DENIED ? "Location permission was declined, so this device can't share its position." : "Could not read this device's location.");
        setSharing(false);
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [sharing, deviceLoc]);

  return (
    <section className="card" aria-label="Location">
      <h2>Location</h2>
      {pos ? (
        pos.stale ? (
          <p role="alert" style={{ fontWeight: 700 }}>⚠ Location not updating. Last sent at {clock(pos.receivedAt)}.</p>
        ) : (
          <p role="status">✔ Location sent {pos.secondsAgo} s ago {pos.source === "simulator" && <DemoBadge>Simulated</DemoBadge>}</p>
        )
      ) : (
        <p role="status">No location yet. Share this device's location below, or run the simulator <DemoBadge>Demo</DemoBadge></p>
      )}
      <button type="button" className="btn alt" aria-pressed={sharing} onClick={() => {
        setStatus(null);
        if (!sharing && !("geolocation" in navigator)) return setStatus("This browser can't share its location.");
        setSharing((s) => !s);
      }}>
        {sharing ? "Stop sharing this device's location" : "Share this device's location"}
      </button>
      {status && <p className="err" role="alert">✖ {status}</p>}
      <p className="mute">Your location is shared only while this route is under way, and only with the riders on it and operations.</p>
    </section>
  );
}

function StopList({ route }: { route: DriverRouteView }) {
  return (
    <section className="card" aria-label="All stops">
      <h2>All stops</h2>
      <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
        {route.stops.map((s: DriverStopView) => {
          const isNext = route.next?.stopSeq === s.seq && route.started && !route.completed;
          return (
            <li key={s.seq} style={{ borderTop: "1px solid var(--line)", paddingTop: 10, fontWeight: isNext ? 700 : 400 }}>
              <div className="row between">
                <span>{s.done ? "✔" : isNext ? "●" : "○"} {s.stopType === "pickup" ? "Pick up" : "Drop off"}: {s.kind === "destination" ? s.label : s.riders.map((r) => r.firstName).join(", ")}</span>
                <span className="mute">{clock(s.plannedTime)}</span>
              </div>
              <small>{s.address}{s.gateNote ? ` · ${s.gateNote}` : ""}</small>
              <div className="chips" style={{ marginTop: 4 }}>
                {s.riders.map((r) => <span key={r.tripId} className={stateChipClass(r.state)}>{STATE_ICON[r.state]} {r.firstName}: {r.stateLabel}</span>)}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function CantDoPanel({ busy, error, onCancel, onConfirm }: { busy: boolean; error: string | null; onCancel: () => void; onConfirm: (reason: CantDoReason, note: string) => void }) {
  const [reason, setReason] = useState<CantDoReason | "">("");
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div style={{ display: "grid", gap: 10 }} role="group" aria-label="Why can't you do this trip?">
      <h2>Why can't you do this trip?</h2>
      <p className="mute">Operations will look for a replacement. Riders are told we are arranging an update, nothing more, until one is confirmed.</p>
      {DRIVER_CANT_DO_REASONS.map((r) => (
        <label key={r} className={`card opt${reason === r ? " sel" : ""}`} style={{ minHeight: 56, position: "relative" }}>
          <input type="radio" name="cantdo" checked={reason === r} onChange={() => { setReason(r); setProblem(null); }} />
          <span style={{ fontWeight: 700 }}>{CANT_DO_LABELS[r]}</span>
        </label>
      ))}
      <label className="field">
        <span className="label">Anything operations should know (optional)</span>
        <input className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {(problem || error) && <p className="err" role="alert">✖ {problem ?? error}</p>}
      <button type="button" className="btn btn-danger" disabled={busy} onClick={() => (reason ? onConfirm(reason, note.trim()) : setProblem("Pick a reason first"))}>{busy ? "Saving…" : "Confirm: I can't do this trip"}</button>
      <button type="button" className="btn alt" onClick={onCancel}>Go back</button>
    </div>
  );
}
