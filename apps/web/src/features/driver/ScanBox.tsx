import { useRef, useState } from "react";
import { api, ApiError } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * Board a child by scanning the QR code on their ID card. A hardware or phone scanner "types" the code into this box; it can also be pasted.
 * It does what tapping the child's name does, and is recorded as boarded by ID card.
 */
export function ScanBox({ routeId, onBoarded }: { routeId: string; onBoarded: () => void }) {
  const [payload, setPayload] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  async function submit() {
    if (payload.trim().length < 5) return;
    setBusy(true);
    setMessage(null);
    try {
      const r = await api<{ riderName: string }>(`/api/driver/routes/${routeId}/scan`, { method: "POST", body: { payload: payload.trim(), idempotencyKey: newKey() } });
      setMessage({ ok: true, text: `${r.riderName} is on board (ID card scanned).` });
      setPayload("");
      onBoarded();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof ApiError ? e.message : "Could not read that code. Try again, or tap the child's name." });
      input.current?.select();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); void submit(); }} aria-label="Scan the child's ID card">
      <p style={{ fontWeight: 700 }}>Or scan the child's ID card <DemoBadge>Demo</DemoBadge></p>
      <label className="field">
        <span className="label">Scan the QR code, or paste what it says</span>
        <input ref={input} className="input" value={payload} autoComplete="off" spellCheck={false} placeholder="rasta:child:…" onChange={(e) => setPayload(e.target.value)} />
      </label>
      <button type="submit" className="btn alt" disabled={busy || payload.trim().length < 5}>{busy ? "Checking…" : "Board this child"}</button>
      {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? undefined : "err"}>{message.ok ? "✔" : "✖"} {message.text}</p>}
    </form>
  );
}
