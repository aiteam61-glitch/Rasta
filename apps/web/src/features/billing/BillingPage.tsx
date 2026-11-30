import { useState } from "react";
import { Link } from "react-router-dom";
import type { BillingOverview, CreditLineView, InvoiceStatus, InvoiceView } from "@rasta/shared";
import { api, ApiError, useApi } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { Button, Card, PageSkeleton } from "../../components/ui";
import { inr, shortDay } from "./money";

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random().toString(36).slice(2)}`);

const STATUS_ICON: Record<InvoiceStatus, string> = { preview: "◌", pending: "◷", paid: "✔", failed: "✖", refunded: "↩", disputed: "⚠" };
const chipFor = (s: InvoiceStatus, waiting: boolean) => (s === "paid" ? "chip ok" : s === "failed" ? "chip warn" : waiting || s === "pending" ? "chip" : "chip grey");

/**
 * /rider/billing: the next invoice for each plan as a preview (base price, tax line, credits, total), the payment state, and the credit ledger.
 * Everything here is a simulation: the prices are illustrative, the tax rate is a placeholder, and payments are Demo states with no real money.
 */
export function BillingPage() {
  const [version, setVersion] = useState(0);
  const { data, error, loading } = useApi<BillingOverview>("/api/rider/billing", version);
  const reload = () => setVersion((v) => v + 1);

  if (loading && !data) return <PageSkeleton className="rider-main" label="Loading your billing" cards={2} />;
  if (error || !data) return <Card variant="notice" className="m-4" role="alert" title="Something did not load"><p>{error?.message ?? "Could not load billing."}</p><Button variant="alt" onClick={reload}>Try again</Button></Card>;
  return (
    <section className="rider-main" aria-labelledby="bill-h">
      <div className="row between">
        <h1 id="bill-h">Billing</h1>
        <Link className="link-btn" to="/rider/today">Today</Link>
      </div>
      <p role="note" className="notice">
        <DemoBadge>Demo</DemoBadge> Prices are illustrative, not a real quote. Payments are simulated: no real money moves and no card or bank details are used. The tax rate is a placeholder ({data.priceConfig.taxPercent}%).
      </p>
      {data.subscriptions.length === 0 && <p className="card">No plans yet. An invoice preview appears once you have a commute plan.</p>}
      {data.subscriptions.map((s) => (
        <article key={s.subscriptionId} className="card" aria-label={`Billing for ${s.riderName}`}>
          <div className="row between">
            <h2>{s.riderName}</h2>
            <span className="chip grey">{s.planLabel} · {inr(s.monthlyPricePaise)} a month</span>
          </div>
          <Invoice invoice={s.next} heading="Next invoice" onChanged={reload} />
          <Credits credits={s.credits} />
          {s.history.length > 0 && (
            <details>
              <summary style={{ cursor: "pointer", fontWeight: 700 }}>Earlier invoices ({s.history.length})</summary>
              <div style={{ display: "grid", gap: 10, marginTop: 8 }}>
                {s.history.map((h) => <Invoice key={h.invoiceId ?? h.period.start} invoice={h} heading={h.period.label} compact onChanged={reload} />)}
              </div>
            </details>
          )}
        </article>
      ))}
      <details className="card">
        <summary style={{ cursor: "pointer", fontWeight: 700 }}>The price list behind these numbers <DemoBadge>Illustrative</DemoBadge></summary>
        <p className="mute">{data.priceConfig.note}</p>
        <ul>
          {data.priceConfig.distanceBands.map((b) => <li key={b.id}>{b.label}: {inr(b.perTripPaise)} per trip</li>)}
          <li>Minimum monthly price {inr(data.priceConfig.minimumMonthlyPaise)}</li>
          <li>Skip at least {data.priceConfig.skipCutoffHours} hours before pickup to earn a credit</li>
          <li>{data.priceConfig.taxLabel}: {data.priceConfig.taxPercent}%</li>
        </ul>
      </details>
    </section>
  );
}

function Invoice({ invoice: v, heading, compact, onChanged }: { invoice: InvoiceView; heading: string; compact?: boolean; onChanged: () => void }) {
  const [simulate, setSimulate] = useState<"success" | "failure" | "pending">("success");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function call(path: string, body: object) {
    setBusy(true);
    setMessage(null);
    try {
      await api(path, { method: "POST", body });
      onChanged();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 8, borderTop: compact ? "1px solid var(--line)" : undefined, paddingTop: compact ? 8 : 0 }} aria-label={`${heading}: ${v.period.label}`}>
      <div className="row between">
        <h3>{heading}: {v.period.label}</h3>
        <span className={chipFor(v.status, !!v.pendingPaymentId)}>{STATUS_ICON[v.status]} {v.statusLabel}</span>
      </div>
      <table style={{ width: "100%", borderCollapse: "collapse" }} aria-label="Invoice lines">
        <tbody>
          <tr><td>Plan price <small className="mute">({v.planLabel}, about {v.includedTrips} trips)</small></td><td style={{ textAlign: "right" }}>{inr(v.basePaise)}</td></tr>
          <tr><td>Credits from skipped trips</td><td style={{ textAlign: "right" }}>{v.creditsPaise > 0 ? `-${inr(v.creditsPaise)}` : inr(0)}</td></tr>
          <tr><td>{v.taxLabel} <small className="mute">({v.taxPercent}%)</small></td><td style={{ textAlign: "right" }}>{inr(v.taxPaise)}</td></tr>
          <tr style={{ fontWeight: 800, borderTop: "2px solid var(--ink)" }}><td>Total {v.status === "paid" ? "paid" : "due"}</td><td style={{ textAlign: "right" }}>{inr(v.totalPaise)}</td></tr>
        </tbody>
      </table>
      {v.creditsCarriedPaise > 0 && <small>{inr(v.creditsCarriedPaise)} of credit did not fit on this invoice and carries to the next one.</small>}
      {!compact && v.credits.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18 }} aria-label="Credits on this invoice">
          {v.credits.map((c) => <li key={c.id}><small>{inr(c.amountPaise)}: {c.reason}{c.tripDate ? ` (trip on ${shortDay(c.tripDate)})` : ""}</small></li>)}
        </ul>
      )}
      <small className="mute">Paid by simulation only <DemoBadge>Demo</DemoBadge></small>

      {v.payments.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18 }} aria-label="Payment attempts">
          {v.payments.map((p) => <li key={p.id}><small>{inr(p.amountPaise)}: {p.status === "successful" ? "✔ succeeded" : p.status === "failed" ? "✖ failed" : "◷ pending"} <DemoBadge>Demo</DemoBadge></small></li>)}
        </ul>
      )}

      {v.payable && v.invoiceId && (
        <div className="card" style={{ gap: 8 }} role="group" aria-label="Pay this invoice (simulated)">
          <label className="field">
            <span className="label">Simulated payment provider answers</span>
            <select className="select" value={simulate} onChange={(e) => setSimulate(e.target.value as typeof simulate)}>
              <option value="success">Payment succeeds</option>
              <option value="failure">Payment fails</option>
              <option value="pending">Payment stays pending</option>
            </select>
          </label>
          <button type="button" className="btn" disabled={busy} onClick={() => void call(`/api/rider/invoices/${v.invoiceId}/pay`, { simulate, idempotencyKey: newKey() })}>{busy ? "Paying…" : `Pay ${inr(v.totalPaise)} (Demo)`}</button>
        </div>
      )}
      {v.pendingPaymentId && (
        <div className="card" style={{ gap: 8 }} role="group" aria-label="Pending payment (simulated)">
          <p>◷ Waiting for the simulated provider. <DemoBadge>Demo</DemoBadge> A page saying "success" would not be proof of payment: only the provider's answer settles it.</p>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn alt" disabled={busy} onClick={() => void call(`/api/rider/payments/${v.pendingPaymentId}/resolve`, { outcome: "success" })}>Provider confirms</button>
            <button type="button" className="btn alt" disabled={busy} onClick={() => void call(`/api/rider/payments/${v.pendingPaymentId}/resolve`, { outcome: "failure" })}>Provider declines</button>
          </div>
        </div>
      )}
      {v.status === "preview" && <small>This is a preview. The invoice is issued before the month starts, and credits earned by then come off it.</small>}
      {message && <p role="alert" className="err">⚠ {message}</p>}
    </div>
  );
}

function Credits({ credits }: { credits: CreditLineView[] }) {
  return (
    <div style={{ display: "grid", gap: 6 }}>
      <h3>Credits</h3>
      {credits.length === 0 ? (
        <p className="mute">No credits yet. Skip a ride at least 12 hours before pickup and the credit appears here and on your next invoice.</p>
      ) : (
        <ul style={{ margin: 0, paddingLeft: 18 }} aria-label="Credit ledger">
          {credits.map((c) => (
            <li key={c.id}>
              <strong>{inr(c.amountPaise)}</strong> <small>{c.reason}{c.tripDate ? ` · trip on ${shortDay(c.tripDate)}` : ""} · {c.appliedTo ? `counted on the ${c.appliedTo} invoice` : "comes off your next invoice"}</small>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
