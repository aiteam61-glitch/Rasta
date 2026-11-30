import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { SOCKET_EVENTS, STALE_AFTER_SECONDS, type SosResult, type TripLiveView, type TripLocationEvent, type TripStateEvent } from "@rasta/shared";
import { api, ApiError, useApi } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { HoldToConfirm } from "../../components/HoldToConfirm";
import { LiveMap } from "../../components/LiveMap";
import { Card, PageSkeleton, StatusChip, Timeline, type TimelineItem } from "../../components/ui";
import { TripChip } from "../rider/TripChip";
import { getSocket } from "../../socket";
import { lastUpdated } from "./format";

const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

const newKey = () => (typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `k${Date.now()}${Math.random().toString(16).slice(2)}`);

/**
 * /rider/trip/:id: a full-width map with the vehicle moving on it, and a bottom sheet with the ETA, the driver, the progress of
 * the ride and an SOS control. The first read is a plain request; after that the server pushes only this rider's own updates.
 */
export function TripPage() {
  const { id = "" } = useParams();
  const [version, setVersion] = useState(0);
  const { data: live, error } = useApi<TripLiveView>(`/api/rider/trips/${encodeURIComponent(id)}/live`, version);
  const [pushed, setPushed] = useState<TripLocationEvent | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Short screens start with the map showing; the sheet still carries the status and ETA, and one tap opens the rest.
  const [open, setOpen] = useState(() => window.innerHeight >= 760);

  useEffect(() => {
    const s = getSocket();
    const onLocation = (e: TripLocationEvent) => e.tripId === id && setPushed(e);
    const onState = (e: TripStateEvent) => e.tripId === id && setVersion((v) => v + 1);
    s.on(SOCKET_EVENTS.tripLocation, onLocation);
    s.on(SOCKET_EVENTS.tripState, onState);
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      s.off(SOCKET_EVENTS.tripLocation, onLocation);
      s.off(SOCKET_EVENTS.tripState, onState);
      clearInterval(timer);
    };
  }, [id]);

  // The newest of what the request returned and what the server has pushed since.
  const pos = useMemo(() => {
    const a = live?.position ? { lat: live.position.lat, lng: live.position.lng, receivedAt: live.position.receivedAt, source: live.position.source } : null;
    const b = pushed ? { lat: pushed.lat, lng: pushed.lng, receivedAt: pushed.receivedAt, source: pushed.source } : null;
    if (!live?.active) return null;
    return b && (!a || Date.parse(b.receivedAt) >= Date.parse(a.receivedAt)) ? b : a;
  }, [live, pushed]);
  const vehicle = useMemo(() => (pos ? { lat: pos.lat, lng: pos.lng } : null), [pos]);
  const ageSeconds = pos ? Math.max(0, Math.round((now - Date.parse(pos.receivedAt)) / 1000)) : 0;
  const stale = !!pos && ageSeconds > STALE_AFTER_SECONDS;
  const eta = pushed && pos && pos.receivedAt === pushed.receivedAt ? pushed.etaMinutes : (live?.etaMinutes ?? null);

  if (error?.status === 404) {
    return (
      <section className="rider-main" aria-labelledby="nf">
        <div className="card" role="alert">
          <h1 id="nf">We couldn't find that ride</h1>
          <p>It may not exist, or it may belong to a different family.</p>
          <Link className="btn" to="/rider/today">Back to Today</Link>
        </div>
      </section>
    );
  }
  if (!live) {
    return error ? <Card variant="notice" className="m-4" role="alert" title="We could not load your ride"><p>{error.message}</p></Card> : <PageSkeleton className="rider-main" label="Loading your ride" cards={2} />;
  }

  return (
    <div className="trip-page">
      <LiveMap pickup={live.pickup} destination={live.destination} vehicle={vehicle} stale={stale} />
      <div className="trip-top">
        <Link className="chip" to="/rider/today">← Today</Link>
        {pos?.source === "simulator" && <DemoBadge>Simulated location</DemoBadge>}
      </div>

      <section className={`sheet${open ? "" : " collapsed"}`} aria-label={`Ride for ${live.riderFirstName}`}>
        <button type="button" className="sheet-handle" aria-expanded={open} aria-controls="sheet-body" onClick={() => setOpen((o) => !o)}>
          <span aria-hidden="true" className="grab" />
          <small>{open ? "▼ Hide details" : "▲ Driver, progress and SOS"}</small>
        </button>

        <div className="row between">
          <div>
            <h1 className="sheet-title">{live.riderFirstName}'s ride</h1>
            <p className="mute">{live.direction === "outbound" ? "Outbound" : "Return"} · {live.stateLabel}</p>
          </div>
          {live.active && eta !== null ? <StatusChip tone="progress" icon="⏱" label={`${eta} min away`} /> : <TripChip state={live.state} label={live.stateLabel} />}
        </div>

        {live.active && (
          <p role={stale ? "alert" : "status"} className={stale ? "stale" : "fresh"} data-testid="location-status">
            {!pos ? "Waiting for the driver's location…" : stale ? `⚠ ${lastUpdated(ageSeconds)} (${clock(pos.receivedAt)}). The driver may be out of signal.` : `✔ ${lastUpdated(ageSeconds)}`}
            {live.active && eta !== null && !stale ? ` · about ${eta} min away (estimate)` : ""}
          </p>
        )}
        {live.banner && <p className="notice" role="alert">⚠ {live.banner}</p>}

        <div id="sheet-body" hidden={!open}>
          {live.driver ? (
            <div className="card driver-card" aria-label="Your driver">
              <div className="row between">
                <div className="row">
                  <div className="avatar" aria-hidden="true">{live.driver.initials}</div>
                  <div>
                    <h2>{live.driver.name}</h2>
                    <p className="mute">{live.driver.vehicleType} · <strong>{live.driver.registration}</strong></p>
                  </div>
                </div>
                <DemoBadge>Photo placeholder</DemoBadge>
              </div>
              <p className={`chip ${live.driver.verification.approved ? "ok" : "warn"}`}>
                {live.driver.verification.approved ? "✔" : "⚠"} {live.driver.verification.label} <DemoBadge>Demo</DemoBadge>
              </p>
              <small>{live.driver.verification.detail}</small>
              {live.driver.phone ? (
                <a className="btn alt" href={`tel:${live.driver.phone}`}>📞 Call driver <small>(Demo number)</small></a>
              ) : (
                <p className="mute">📞 You can call the driver while the ride is confirmed or under way.</p>
              )}
            </div>
          ) : (
            <p className="card">Your driver and vehicle appear here once the ride is confirmed. <small>Nothing is confirmed until then.</small></p>
          )}

          <Card>
            <Timeline
              label="Progress of the ride"
              items={live.timeline.map((s): TimelineItem => ({
                key: s.key,
                label: s.label,
                state: s.done ? "done" : s.current ? "now" : "next",
                detail: s.at ? `${clock(s.at)} · done` : s.current ? `${s.detail ?? "Happening now"} · now` : "Not yet",
              }))}
            />
          </Card>

          <SosControl live={live} />
        </div>
      </section>
    </div>
  );
}

function SosControl({ live }: { live: TripLiveView }) {
  const [state, setState] = useState<{ kind: "idle" } | { kind: "sending" } | { kind: "sent"; at: string; again: boolean } | { kind: "error"; message: string }>({ kind: "idle" });
  const send = useCallback(async () => {
    setState({ kind: "sending" });
    try {
      const r = await api<SosResult>(`/api/rider/trips/${encodeURIComponent(live.tripId)}/sos`, { method: "POST", body: { idempotencyKey: newKey() } });
      setState({ kind: "sent", at: r.at, again: r.alreadyRaised });
    } catch (e) {
      setState({ kind: "error", message: e instanceof ApiError ? e.message : "Couldn't send the SOS. Check your connection and try again." });
    }
  }, [live.tripId]);

  return (
    <div className="sos-box">
      {state.kind === "sent" ? (
        <p className="notice ok" role="status">
          ✔ {state.again ? "An SOS was already sent a moment ago." : "SOS sent to operations."} <DemoBadge>Demo</DemoBadge> Sent at {clock(state.at)}.
          <br />
          <small>No emergency service is contacted from this prototype. If anyone is in danger, call your local emergency number now.</small>
        </p>
      ) : (
        <>
          <HoldToConfirm label="Hold to send SOS" holdingLabel="Keep holding…" disabled={!live.canSos || state.kind === "sending"} onConfirm={send} />
          <small>
            {live.canSos
              ? "Press and hold for 2 seconds. This alerts the operations team."
              : "SOS is available while the ride is under way."}{" "}
            <DemoBadge>Demo</DemoBadge> Simulated: it does not contact the police or any emergency service.
          </small>
        </>
      )}
      {state.kind === "error" && <p role="alert" className="notice">⚠ {state.message}</p>}
    </div>
  );
}
