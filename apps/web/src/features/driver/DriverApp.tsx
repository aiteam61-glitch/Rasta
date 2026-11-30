import { useCallback, useEffect, useRef, useState } from "react";
import {
  CANT_DO_LABELS, DRIVER_CANT_DO_REASONS, SOCKET_EVENTS,
  type CantDoReason, type DriverRouteView, type DriverRoutesResponse, type DriverStopView, type NextStepView,
} from "@rasta/shared";
import { api, ApiError, useApi } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { getSocket } from "../../socket";
import { Button, Card, EmptyState, PageSkeleton, StatusChip, Timeline, type TimelineItem } from "../../components/ui";
import { TripChip } from "../rider/TripChip";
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

  if (routes.loading && !data) return <PageSkeleton className="driver-main" label="Loading your routes" cards={2} />;
  if (routes.error || !data) return <Card variant="notice" className="m-4" role="alert" title="We could not load your routes"><p>{routes.error?.message ?? "Check your signal and try again."}</p><Button variant="alt" onClick={routes.reload}>Try again</Button></Card>;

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
        <Card variant="notice" role="alert" title="You can't be assigned routes right now" aside={<StatusChip tone="warn" label="Needs attention" />}>
          {d.eligibility.reasons.map((r) => <p key={r}>{r}</p>)}
          <p>Talk to operations to fix this.</p>
        </Card>
      )}

      {data.routes.length === 0 && (
        <EmptyState icon="🛣️" title="No route assigned yet">Routes appear here after operations runs the planner. Nothing is assigned to you for today, so there is nothing to do right now.</EmptyState>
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
        <StatusChip tone={route.completed ? "ok" : route.started ? "progress" : "neutral"} label={route.completed ? "Complete" : route.started ? "Under way" : "Not started"} />
      </div>

      {route.completed ? (
        <Card variant="tint" role="status" title="Route complete" aside={<StatusChip tone="ok" label="Done" />}>
          <p>Every rider on this route is done. Your location is no longer being shared.</p>
        </Card>
      ) : (
        route.next && <NextStopCard route={route} next={route.next} busy={busy} error={error} run={run} onChanged={onChanged} />
      )}

      {route.started && !route.completed && <LocationPanel route={route} deviceLoc={deviceLoc} />}
      <StopList route={route} />

      {!route.completed && route.status !== "cancelled" && (
        <section className="card" aria-label="Can't do this trip">
          {!cantDoOpen ? (
            <Button variant="outline" onClick={() => setCantDoOpen(true)}>Can't do this trip</Button>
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
        <Button className="btn-xl" loading={busy} onClick={() => run(primary.action === "start" ? { action: "start" } : { action: primary.action, tripIds: primary.tripIds })}>
          {primary.label}
        </Button>
      ) : (
        !route.started && route.startBlockedReason && <p role="status" className="mute">{route.startBlockedReason}</p>
      )}
      {error && <p className="err" role="alert">⚠ {error}</p>}
      {primary?.action === "board" && <ScanBox routeId={route.id} onBoarded={onChanged} />}

      {next.noShow.map((r) =>
        confirmNoShow === r.tripId ? (
          <div key={r.tripId} className="card" role="group" aria-label={`Confirm no-show for ${r.firstName}`}>
            <p>Mark <strong>{r.firstName}</strong> as a no-show? Their family is told.</p>
            <Button variant="outline" disabled={busy} onClick={() => { setConfirmNoShow(null); run({ action: "no_show", tripIds: [r.tripId] }); }}>Yes, {r.firstName} is a no-show</Button>
            <Button variant="alt" onClick={() => setConfirmNoShow(null)}>Keep waiting</Button>
          </div>
        ) : (
          <Button key={r.tripId} variant="alt" disabled={busy} onClick={() => setConfirmNoShow(r.tripId)}>{r.firstName} didn't show up</Button>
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
      <Button variant="alt" aria-pressed={sharing} onClick={() => {
        setStatus(null);
        if (!sharing && !("geolocation" in navigator)) return setStatus("This browser can't share its location.");
        setSharing((s) => !s);
      }}>
        {sharing ? "Stop sharing this device's location" : "Share this device's location"}
      </Button>
      {status && <p className="err" role="alert">⚠ {status}</p>}
      <p className="mute">Your location is shared only while this route is under way, and only with the riders on it and operations.</p>
    </section>
  );
}

function StopList({ route }: { route: DriverRouteView }) {
  const items: TimelineItem[] = route.stops.map((s: DriverStopView) => {
    const isNext = route.next?.stopSeq === s.seq && route.started && !route.completed;
    return {
      key: String(s.seq),
      state: s.done ? "done" : isNext ? "now" : "next",
      label: (
        <>
          {s.stopType === "pickup" ? "Pick up" : "Drop off"}: {s.kind === "destination" ? s.label : s.riders.map((r) => r.firstName).join(", ")}
          <span className="mt-1 flex flex-wrap gap-1.5">{s.riders.map((r) => <TripChip key={r.tripId} state={r.state} label={`${r.firstName}: ${r.stateLabel}`} />)}</span>
        </>
      ),
      detail: `${s.address}${s.gateNote ? ` · ${s.gateNote}` : ""}`,
      aside: <StatusChip tone={s.done ? "ok" : "neutral"} icon={s.done ? "✔" : "◷"} label={s.done ? "Done" : clock(s.plannedTime)} />,
    };
  });
  return (
    <Card aria-label="All stops" title="All stops">
      <Timeline items={items} label="Stops on this route" />
    </Card>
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
      {(problem || error) && <p className="err" role="alert">⚠ {problem ?? error}</p>}
      <Button variant="outline" loading={busy} onClick={() => (reason ? onConfirm(reason, note.trim()) : setProblem("Pick a reason first"))}>Confirm: I can't do this trip</Button>
      <Button variant="alt" onClick={onCancel}>Go back</Button>
    </div>
  );
}
