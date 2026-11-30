import { useCallback, useEffect, useState } from "react";
import { HANDOVER_CONFIG, type DriverRouteView, type DriverStopRider, type HandoverReceiver, type HandoverView, type VerifyHandoverResult } from "@rasta/shared";
import { api, ApiError } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";

const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });
const mmss = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const isPlaceholder = (photo: string | null) => !photo || photo.startsWith("data:image/svg");

export function Person({ name, relation, photo, size = 88 }: { name: string; relation: string; photo: string | null; size?: number }) {
  return (
    <div className="row" style={{ alignItems: "center" }}>
      {photo ? <img src={photo} alt={`Photo of ${name}`} width={size} height={size} style={{ borderRadius: 12, objectFit: "cover", border: "2px solid var(--line)" }} /> : <div className="avatar" style={{ width: size, height: size }}>{name[0]}</div>}
      <div>
        <p style={{ fontWeight: 700, fontSize: 20, lineHeight: 1.1 }}>{name}</p>
        <p className="mute">{relation}</p>
        {isPlaceholder(photo) && <small>Placeholder photo <DemoBadge>Demo</DemoBadge></small>}
      </div>
    </div>
  );
}

/**
 * The home hand-over for one child (PRD 6.1, SAF-02). The driver asks the person at the door for the 4-digit code (or the PIN on a receiver card),
 * sees who it belongs to, and only then can mark the child dropped. If nobody comes, the app waits, then tells the driver who to call, then alerts operations.
 * The child is never released without verification: the server refuses the drop otherwise.
 */
export function HandoverPanel({ route, rider, onChanged }: { route: DriverRouteView; rider: DriverStopRider; onChanged: () => void }) {
  const h = rider.handover as HandoverView;
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [received, setReceived] = useState<HandoverReceiver | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const base = `/api/driver/routes/${route.id}/handover`;
  const call = useCallback(
    async (path: string, body: object) => {
      setBusy(true);
      setError(null);
      try {
        const out = await api<VerifyHandoverResult | HandoverView>(`${base}/${path}`, { method: "POST", body });
        onChanged();
        return out;
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Something went wrong. Check your signal and try again.");
        onChanged();
        return null;
      } finally {
        setBusy(false);
      }
    },
    [base, onChanged],
  );

  const waitReadyAt = h.wait ? Date.parse(h.wait.readyAt) : null;
  const waiting = h.status === "waiting" && !!h.wait;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [waiting]);

  // When the 5 minutes are up the app creates the call tasks by itself.
  useEffect(() => {
    if (!waiting || waitReadyAt === null) return;
    const wait = Math.max(0, waitReadyAt - Date.now()) + 300;
    const t = setTimeout(() => {
      void api(`${base}/call-tasks`, { method: "POST", body: { tripId: rider.tripId } }).then(onChanged, onChanged);
    }, wait);
    return () => clearTimeout(t);
  }, [waiting, waitReadyAt, base, rider.tripId, onChanged]);

  const receiver = received ?? h.verified;
  const tone = h.locked || h.status === "escalated" ? "var(--red)" : receiver ? "var(--green)" : "var(--line)";

  if (h.selfDrop) {
    return (
      <section className="card" aria-label={`Handover for ${rider.firstName}`}>
        <h3 style={{ fontSize: 20 }}>{rider.firstName}: self-drop</h3>
        <p role="status">✔ {h.message}</p>
        <small>The parent chose this rule and opted in. <DemoBadge>Demo</DemoBadge></small>
      </section>
    );
  }

  return (
    <section className="card" aria-label={`Handover for ${rider.firstName}`} style={{ borderColor: tone, borderWidth: 3 }}>
      <div className="row between">
        <h3 style={{ fontSize: 20 }}>Handover: {rider.firstName}</h3>
        <span className="chip grey">{h.rule === "code_or_photo" ? "Code or photo check" : "Code required"}</span>
      </div>
      <p role={h.locked || h.status === "escalated" ? "alert" : "status"} style={{ fontWeight: 700 }}>
        {receiver ? "✔" : h.locked || h.expired || h.status === "escalated" ? "⛔" : "●"} {h.message}
      </p>
      {h.expiresAt && !receiver && !h.locked && <small>Codes work until {clock(h.expiresAt)} ({HANDOVER_CONFIG.codeTtlMinutes} min after arrival).</small>}

      {receiver && (
        <div role="group" aria-label="Receiver" style={{ display: "grid", gap: 6 }}>
          <Person name={receiver.name} relation={receiver.relation} photo={receiver.photo} />
          <small>Checked by {receiver.method === "code" ? "one-time code" : receiver.method === "pin" ? "receiver card PIN" : "photo check"} at {clock(receiver.at)}. <DemoBadge>Demo verification</DemoBadge> It is not a real identity check.</small>
        </div>
      )}

      {h.canVerify && (
        <form
          style={{ display: "grid", gap: 8 }}
          onSubmit={async (e) => {
            e.preventDefault();
            const out = await call("verify", { method: "code", tripId: rider.tripId, code });
            if (out && "receiver" in out) setReceived(out.receiver);
            setCode("");
          }}
        >
          <label className="field">
            <span className="label">Code or PIN from the person at the door</span>
            <input
              className="input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{4}" maxLength={4} value={code} aria-label="4-digit code"
              style={{ fontSize: 32, letterSpacing: 8, textAlign: "center", minHeight: 64 }} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))}
            />
          </label>
          <button type="submit" className="btn btn-xl" disabled={busy || code.length !== 4}>{busy ? "Checking…" : "Check code"}</button>
        </form>
      )}

      {h.canVerify && h.photoCandidates.length > 0 && (
        <div style={{ display: "grid", gap: 8 }} role="group" aria-label="Photo check">
          <p style={{ fontWeight: 700 }}>Or check the person's face against these guardians</p>
          {h.photoCandidates.map((g) => (
            <div key={g.guardianId} className="card" style={{ gap: 8 }}>
              <Person name={g.name} relation={g.relation} photo={g.photo} />
              <button type="button" className="btn alt" disabled={busy} onClick={async () => {
                const out = await call("verify", { method: "photo", tripId: rider.tripId, guardianId: g.guardianId });
                if (out && "receiver" in out) setReceived(out.receiver);
              }}>This is the person at the door</button>
            </div>
          ))}
        </div>
      )}

      {error && <p className="err" role="alert">✖ {error}</p>}

      {/* Nobody home */}
      {!receiver && !h.locked && h.status !== "escalated" && (
        <div style={{ display: "grid", gap: 8 }}>
          {!h.wait && <button type="button" className="btn alt" disabled={busy} onClick={() => void call("waiting", { tripId: rider.tripId })}>Nobody came to the door</button>}
          {waiting && h.wait && (
            <p role="timer" style={{ fontWeight: 700 }}>
              ◷ Waiting: {waitReadyAt !== null && now < waitReadyAt ? `${mmss(waitReadyAt - now)} until the app shows who to call` : "creating the call list…"}
            </p>
          )}
          {h.tasks.length > 0 && (
            <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }} aria-label="Call these guardians in order">
              {h.tasks.map((t) => (
                <li key={t.id} className="card" style={{ gap: 6 }}>
                  <p style={{ fontWeight: 700 }}>{t.seq}. {t.name} <span className="mute">({t.relation})</span></p>
                  {t.status === "pending" ? (
                    <>
                      <a className="btn" href={`tel:${t.phone}`}>📞 Call {t.phone}</a>
                      <div className="row" style={{ gap: 8 }}>
                        <button type="button" className="btn alt" disabled={busy} onClick={() => void call(`tasks/${t.id}`, { tripId: rider.tripId, result: "no_answer" })}>No answer</button>
                        <button type="button" className="btn alt" disabled={busy} onClick={() => void call(`tasks/${t.id}`, { tripId: rider.tripId, result: "reached" })}>Reached: coming</button>
                      </div>
                    </>
                  ) : (
                    <p role="status">{t.status === "reached" ? "✔ Reached: they are coming" : "✖ No answer"}</p>
                  )}
                </li>
              ))}
            </ol>
          )}
          {h.wait && <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void call("alert-ops", { tripId: rider.tripId })}>Alert operations now</button>}
        </div>
      )}
      <small>Never hand {rider.firstName} over without a valid code, PIN or photo check. <DemoBadge>Demo</DemoBadge></small>
    </section>
  );
}
