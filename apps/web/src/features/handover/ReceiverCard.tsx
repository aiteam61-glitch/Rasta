import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { PinResult } from "@rasta/shared";
import { api, ApiError, useApi } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { Button, Card, PageSkeleton } from "../../components/ui";

interface CardData {
  guardianId: string;
  name: string;
  relation: string;
  photo: string | null;
  childName: string;
  hasPin: boolean;
  authorised: boolean;
}

/**
 * /rider/children/:riderId/guardians/:guardianId/card: a printable card for a guardian who has no phone. It carries their photo, name and a fixed PIN.
 * The PIN is shown once when it is created (we keep only a hash), so print it then. A lost card is replaced by creating a new PIN, which retires the old one.
 */
export function ReceiverCardPage() {
  const { riderId = "", guardianId = "" } = useParams();
  const { data, error, loading } = useApi<CardData>(`/api/rider/children/${riderId}/guardians/${guardianId}/card`);
  const [pin, setPin] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function create() {
    if (data?.hasPin && !window.confirm("Create a new PIN? The old card will stop working.")) return;
    setBusy(true);
    setErr(null);
    try {
      setPin((await api<PinResult>(`/api/rider/children/${riderId}/guardians/${guardianId}/pin`, { method: "POST" })).pin);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Could not create a PIN.");
    } finally {
      setBusy(false);
    }
  }

  if (loading && !data) return <PageSkeleton className="rider-main" label="Loading the card" cards={1} />;
  if (error || !data) return <Card variant="notice" className="m-4" role="alert" title="Something did not load"><p>{error?.message ?? "Could not load the card."}</p><Button variant="alt" onClick={() => window.location.reload()}>Try again</Button></Card>;

  return (
    <section className="rider-main" aria-labelledby="card-h">
      <div className="row between no-print">
        <h1 id="card-h">Receiver card</h1>
        <Link className="link-btn" to="/rider/children">Back</Link>
      </div>
      <p className="mute no-print">For a guardian without a phone. The driver asks for the PIN on this card before handing {data.childName.split(" ")[0]} over. <DemoBadge>Demo</DemoBadge></p>

      <div className="card print-area receiver-card" role="group" aria-label={`Receiver card for ${data.name}`} style={{ borderWidth: 3, borderColor: "var(--teal)", alignItems: "center", textAlign: "center" }}>
        <p style={{ fontWeight: 700, color: "var(--teal-d)" }}>Rasta · Receiver card <DemoBadge>Demo</DemoBadge></p>
        {data.photo ? <img src={data.photo} alt={`Photo of ${data.name}`} width={140} height={140} style={{ borderRadius: 16, objectFit: "cover", border: "2px solid var(--line)" }} /> : <div className="avatar" style={{ width: 140, height: 140 }}>{data.name[0]}</div>}
        <p style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.1 }}>{data.name}</p>
        <p>{data.relation} of <strong>{data.childName}</strong></p>
        <p className="mute">May receive {data.childName.split(" ")[0]} at home</p>
        <div aria-label="PIN" style={{ fontSize: 44, letterSpacing: 12, fontWeight: 800, padding: "6px 16px", border: "3px dashed var(--ink)", borderRadius: 14, minWidth: 220 }}>
          {pin ?? "• • • •"}
        </div>
        <small>Show this card and say the PIN to the driver. Do not share the card. Demo: this is not a real ID or a real security check.</small>
      </div>

      {err && <p className="err" role="alert">⚠ {err}</p>}
      {data.authorised ? (
        <div className="no-print" style={{ display: "grid", gap: 8 }}>
          {!pin && data.hasPin && <p role="status">A PIN was created earlier. For safety it can't be shown again. Create a new PIN to print a card.</p>}
          {!pin && !data.hasPin && <p role="status">No PIN yet. Create one to print this card.</p>}
          <button type="button" className="btn" disabled={busy} onClick={() => void create()}>{busy ? "Creating…" : data.hasPin ? "Create a new PIN" : "Create PIN"}</button>
          {pin && <button type="button" className="btn alt" onClick={() => window.print()}>Print this card</button>}
        </div>
      ) : (
        <p role="alert" className="no-print">This guardian is not authorised to receive {data.childName.split(" ")[0]}, so they do not need a card.</p>
      )}
    </section>
  );
}
