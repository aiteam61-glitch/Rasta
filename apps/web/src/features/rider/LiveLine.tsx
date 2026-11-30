import { useEffect, useState } from "react";
import { SOCKET_EVENTS, STALE_AFTER_SECONDS, type TripLiveView, type TripLocationEvent, type TripStateEvent } from "@rasta/shared";
import { useApi } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { getSocket } from "../../socket";
import { lastUpdated } from "../trip/format";

const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", second: "2-digit" });

/**
 * Where the ride is right now. The first read is a plain request; after that the server pushes this rider's own updates over
 * the live channel. A position older than 20 seconds is shown as the time it was last received, never as live (PRD 28).
 */
export function LiveLine({ tripId, onStateChange }: { tripId: string; onStateChange: () => void }) {
  const [tick, setTick] = useState(0);
  const initial = useApi<TripLiveView>(`/api/rider/trips/${tripId}/live`, tick);
  const [pushed, setPushed] = useState<TripLocationEvent | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const s = getSocket();
    const onLocation = (e: TripLocationEvent) => e.tripId === tripId && setPushed(e);
    const onState = (e: TripStateEvent) => {
      if (e.tripId !== tripId) return;
      setTick((t) => t + 1);
      onStateChange();
    };
    s.on(SOCKET_EVENTS.tripLocation, onLocation);
    s.on(SOCKET_EVENTS.tripState, onState);
    const clockTimer = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      s.off(SOCKET_EVENTS.tripLocation, onLocation);
      s.off(SOCKET_EVENTS.tripState, onState);
      clearInterval(clockTimer);
    };
  }, [tripId, onStateChange]);

  const live = initial.data;
  if (!live?.active) return null;
  const pos = pushed ?? (live.position ? { receivedAt: live.position.receivedAt, source: live.position.source, etaMinutes: live.etaMinutes } : null);
  if (!pos) return <p role="status">Waiting for the driver's location… <DemoBadge>Demo</DemoBadge></p>;

  const ageSeconds = Math.max(0, Math.round((now - Date.parse(pos.receivedAt)) / 1000));
  if (ageSeconds > STALE_AFTER_SECONDS) {
    return <p role="alert">⚠ {lastUpdated(ageSeconds)} ({clock(pos.receivedAt)}). The driver may be out of signal, so this may not be where they are now.</p>;
  }
  return (
    <p role="status">
      ✔ Driver location updated {ageSeconds} s ago{pos.etaMinutes !== null ? ` · about ${pos.etaMinutes} min away (estimate)` : ""}{" "}
      {pos.source === "simulator" && <DemoBadge>Simulated</DemoBadge>}
    </p>
  );
}
