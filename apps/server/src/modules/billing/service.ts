import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import {
  INVOICE_STATUS_LABELS, PLAN_LABELS, PRICING_CONFIG, addDays, invoiceTotals,
  type BillingOverview, type CreditLineView, type InvoiceStatus, type InvoiceView, type PaymentView, type SessionUser,
} from "@rasta/shared";
import { now, todayIst } from "../../clock.js";
import type { Db, DbHandle } from "../../db/client.js";
import { auditLogs, credits, invoices, payments, riders, subscriptions, trips } from "../../db/schema.js";
import { HttpError } from "../../http.js";
import { billingSettings, priceConfigView } from "../settings/service.js";

type Sub = typeof subscriptions.$inferSelect;
type InvoiceRow = typeof invoices.$inferSelect;
type PaymentRow = typeof payments.$inferSelect;

const FROZEN: InvoiceStatus[] = ["paid", "refunded", "disputed"];
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

export function periodBounds(period: string): { start: string; end: string; label: string } {
  const [y, m] = period.split("-").map(Number) as [number, number];
  const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
  return { start: `${period}-01`, end, label };
}
const nextPeriod = (period: string) => addDays(periodBounds(period).end, 1).slice(0, 7);
const periodOf = (date: string) => date.slice(0, 7);
const istDate = (iso: string) => new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 10);

function ownedSub(db: Db, user: SessionUser, subscriptionId: string): Sub {
  const sub = db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId)).get();
  // Not your subscription looks exactly like no subscription.
  if (!sub || sub.ownerUserId !== user.id) throw new HttpError(404, "not_found", "We couldn't find that plan.");
  return sub;
}

function includedTrips(sub: Sub): number {
  const days = (JSON.parse(sub.serviceDays) as number[]).length || 5;
  return Math.round(days * PRICING_CONFIG.weeksPerMonth * (sub.returnStart ? 2 : 1));
}

// ---- Credits ----------------------------------------------------------------------------------------------------------------------------

interface CreditEntry {
  id: string;
  reason: string;
  amountPaise: number;
  tripDate: string | null;
  effective: string;
  createdAt: string;
}

/** The credit ledger for a plan, oldest first. A credit counts from the date of the trip that was skipped, or from when it was recorded. */
function ledger(db: Db, subscriptionId: string): CreditEntry[] {
  const rows = db
    .select({ c: credits, tripDate: trips.serviceDate })
    .from(credits)
    .leftJoin(trips, eq(trips.id, credits.tripId))
    .where(eq(credits.subscriptionId, subscriptionId))
    .orderBy(asc(credits.createdAt), asc(credits.id))
    .all();
  return rows
    .map(({ c, tripDate }) => ({ id: c.id, reason: c.reason, amountPaise: c.amountPaise, tripDate: tripDate ?? null, effective: tripDate ?? istDate(c.createdAt), createdAt: c.createdAt }))
    .sort((a, b) => a.effective.localeCompare(b.effective) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** Takes `paise` from the front of the ledger (first in, first out), returning what is left and what was taken. */
function consume(entries: CreditEntry[], paise: number): { left: CreditEntry[]; taken: CreditEntry[] } {
  let todo = paise;
  const left: CreditEntry[] = [];
  const taken: CreditEntry[] = [];
  for (const e of entries) {
    if (e.amountPaise <= 0 || todo <= 0) {
      left.push(e);
      continue;
    }
    const use = Math.min(todo, e.amountPaise);
    todo -= use;
    taken.push({ ...e, amountPaise: use });
    if (use < e.amountPaise) left.push({ ...e, amountPaise: e.amountPaise - use });
  }
  return { left, taken };
}

/** Credits not already used by an earlier issued invoice, as they stand when `period` is billed. */
function creditsAvailable(db: Db, sub: Sub, period: string): CreditEntry[] {
  const earlier = db.select().from(invoices).where(and(eq(invoices.subscriptionId, sub.id), lt(invoices.periodStart, `${period}-01`))).orderBy(asc(invoices.periodStart)).all();
  const bounds = periodBounds(period);
  let pool = ledger(db, sub.id).filter((e) => e.effective <= bounds.end);
  for (const inv of earlier) pool = consume(pool, inv.creditsAppliedPaise).left;
  return pool;
}

function creditLine(e: CreditEntry, appliedTo: string | null): CreditLineView {
  return { id: e.id, reason: e.reason, amountPaise: e.amountPaise, tripDate: e.tripDate, createdAt: e.createdAt, appliedTo };
}

// ---- Invoice views --------------------------------------------------------------------------------------------------------------------

const ASSUMPTIONS = [
  "Demo: the price list is illustrative, not a real quote.",
  "Demo: payments are simulated. No real money moves and no card or bank details are used.",
  "The tax line is a placeholder rate. The real GST treatment has to be confirmed with a tax advisor.",
  "Credits come from trips skipped before the cut-off. They come off the price first, and tax is worked out on what is left.",
];

function statusLabel(status: InvoiceStatus, pendingPayment: boolean): string {
  if (pendingPayment) return "Payment pending: waiting for the simulated provider (Demo)";
  if (status === "pending") return "Issued: payment due (Demo)";
  if (status === "failed") return "Payment failed: you can try again (Demo)";
  if (status === "paid") return "Paid (Demo)";
  return `${INVOICE_STATUS_LABELS[status]} (Demo)`;
}

function payments_(db: Db, invoiceId: string): PaymentRow[] {
  return db.select().from(payments).where(eq(payments.invoiceId, invoiceId)).orderBy(sql`rowid`).all(); // in the order they were made, even under the pinned demo clock
}

/** One invoice (issued or just a preview) as the payer sees it. Unpaid invoices always show today's credits, so a skip is reflected straight away. */
export function invoiceView(db: Db, sub: Sub, period: string, existing: InvoiceRow | undefined): InvoiceView {
  const bounds = periodBounds(period);
  const rider = db.select({ name: riders.name }).from(riders).where(eq(riders.id, sub.riderId)).get();
  const tax = billingSettings(db);
  const pays = existing ? payments_(db, existing.id) : [];
  const pendingPay = pays.find((p) => p.status === "pending") ?? null;
  const status: InvoiceStatus = existing?.status ?? "preview";

  let basePaise = existing?.amountPaise ?? sub.monthlyPricePaise;
  let creditsPaise: number;
  let carried = 0;
  let taxPaise: number;
  let totalPaise: number;
  let lines: CreditLineView[] = [];
  const taxPercent = existing?.taxPercent ?? tax.taxPercent;

  if (existing && FROZEN.includes(existing.status)) {
    creditsPaise = existing.creditsAppliedPaise;
    taxPaise = existing.taxPaise;
    totalPaise = basePaise - creditsPaise + taxPaise;
  } else {
    const pool = creditsAvailable(db, sub, period);
    const poolTotal = pool.reduce((n, e) => n + Math.max(0, e.amountPaise), 0);
    const t = invoiceTotals(basePaise, poolTotal, taxPercent);
    creditsPaise = t.creditsPaise;
    carried = t.creditsCarriedPaise;
    taxPaise = t.taxPaise;
    totalPaise = t.totalPaise;
    lines = consume(pool, creditsPaise).taken.map((e) => creditLine(e, period));
  }
  basePaise = existing?.amountPaise ?? basePaise;

  return {
    invoiceId: existing?.id ?? null, subscriptionId: sub.id, riderName: rider?.name ?? "Rider", planLabel: PLAN_LABELS[sub.plan] ?? sub.plan, period: bounds,
    includedTrips: includedTrips(sub), status, statusLabel: statusLabel(status, !!pendingPay), basePaise, creditsPaise, creditsCarriedPaise: carried,
    taxLabel: tax.taxLabel, taxPercent, taxPaise, totalPaise, credits: lines,
    payments: pays.map((p): PaymentView => ({ id: p.id, amountPaise: p.amountPaise, status: p.status, createdAt: p.createdAt, simulated: p.simulated })),
    paidAt: existing?.paidAt ?? null, payable: !!existing && (existing.status === "pending" || existing.status === "failed") && !pendingPay, pendingPaymentId: pendingPay?.id ?? null,
    simulated: true, assumptions: ASSUMPTIONS,
  };
}

const invoiceFor = (db: Db, subId: string, period: string) => db.select().from(invoices).where(and(eq(invoices.subscriptionId, subId), eq(invoices.periodStart, `${period}-01`))).get();

/** A preview of any month for one of the payer's plans. It changes nothing. */
export function previewInvoice(db: Db, user: SessionUser, subscriptionId: string, period: string): InvoiceView {
  const sub = ownedSub(db, user, subscriptionId);
  return invoiceView(db, sub, period, invoiceFor(db, sub.id, period));
}

export function billingOverview(db: Db, user: SessionUser): BillingOverview {
  const subs = db.select().from(subscriptions).where(eq(subscriptions.ownerUserId, user.id)).orderBy(asc(subscriptions.createdAt), asc(subscriptions.id)).all();
  const thisMonth = periodOf(todayIst());
  return {
    priceConfig: priceConfigView(db),
    subscriptions: subs.map((sub) => {
      const issued = db.select().from(invoices).where(eq(invoices.subscriptionId, sub.id)).orderBy(desc(invoices.periodStart)).all();
      const history = issued.map((i) => invoiceView(db, sub, periodOf(i.periodStart), i));
      const unpaid = [...issued].reverse().find((i) => i.status === "pending" || i.status === "failed");
      const latest = issued[0] ? periodOf(issued[0].periodStart) : null;
      const upcoming = nextPeriod(latest && latest >= thisMonth ? latest : thisMonth);
      const next = unpaid ? history.find((h) => h.invoiceId === unpaid.id)! : invoiceView(db, sub, upcoming, undefined);
      // Where each credit lands: first in, first out across the invoices already issued, else the next invoice.
      let pool = ledger(db, sub.id);
      const placed: CreditLineView[] = [];
      for (const inv of [...issued].reverse()) {
        const { left, taken } = consume(pool, inv.creditsAppliedPaise);
        pool = left;
        for (const e of taken) placed.push(creditLine(e, periodOf(inv.periodStart)));
      }
      const open = pool.filter((e) => e.amountPaise > 0).map((e) => creditLine(e, null));
      return {
        subscriptionId: sub.id, riderName: next.riderName, planLabel: PLAN_LABELS[sub.plan] ?? sub.plan, monthlyPricePaise: sub.monthlyPricePaise, next,
        history: history.filter((h) => h.invoiceId !== next.invoiceId), credits: [...placed, ...open].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      };
    }),
  };
}

// ---- Issuing invoices --------------------------------------------------------------------------------------------------------------------

/** Creates the month's invoices for every active plan that has none. Safe to run again: it never duplicates or changes an existing invoice. */
export function issueInvoices({ db, sqlite }: DbHandle, ops: SessionUser, period: string): { period: string; created: number; existing: number; totalPaise: number } {
  const bounds = periodBounds(period);
  const at = now().toISOString();
  return sqlite.transaction(() => {
    let created = 0;
    let existing = 0;
    let totalPaise = 0;
    const tax = billingSettings(db);
    for (const sub of db.select().from(subscriptions).where(eq(subscriptions.state, "active")).orderBy(asc(subscriptions.id)).all()) {
      if (sub.startDate > bounds.end || (sub.endDate && sub.endDate < bounds.start)) continue;
      if (invoiceFor(db, sub.id, period)) {
        existing++;
        continue;
      }
      const pool = creditsAvailable(db, sub, period);
      const t = invoiceTotals(sub.monthlyPricePaise, pool.reduce((n, e) => n + Math.max(0, e.amountPaise), 0), tax.taxPercent);
      db.insert(invoices).values({
        id: `inv_${sub.id}_${period.replace("-", "_")}`, subscriptionId: sub.id, periodStart: bounds.start, periodEnd: bounds.end, amountPaise: t.basePaise, taxPaise: t.taxPaise,
        taxPercent: tax.taxPercent, creditsAppliedPaise: t.creditsPaise, status: "pending", simulated: true, paidAt: null,
      }).run();
      created++;
      totalPaise += t.totalPaise;
    }
    db.insert(auditLogs).values({
      id: `aud_${randomUUID()}`, actorUserId: ops.id, action: "billing.generated", entityType: "billing", entityId: period, before: null, after: JSON.stringify({ created, existing, totalPaise }),
      reason: `Invoices generated for ${bounds.label} (Demo: simulated billing)`, createdAt: at,
    }).run();
    return { period, created, existing, totalPaise };
  })();
}

// ---- Simulated payments ------------------------------------------------------------------------------------------------------------------

function settle(db: Db, invoice: InvoiceRow, outcome: "success" | "failure", at: string): void {
  db.update(invoices).set(outcome === "success" ? { status: "paid", paidAt: at } : { status: "failed" }).where(eq(invoices.id, invoice.id)).run();
}

/**
 * A simulated payment attempt on an unpaid invoice. The Demo control chooses what the "provider" answers: success, failure, or pending (resolved later).
 * The invoice is brought up to date with any credits first, so the amount charged is the amount shown. A retry with the same key returns the first
 * attempt and creates nothing new, and only the payer can pay.
 */
export function payInvoice({ db, sqlite }: DbHandle, user: SessionUser, invoiceId: string, input: { simulate: "success" | "failure" | "pending"; idempotencyKey: string }): InvoiceView {
  const invoice = db.select().from(invoices).where(eq(invoices.id, invoiceId)).get();
  const sub = invoice ? db.select().from(subscriptions).where(eq(subscriptions.id, invoice.subscriptionId)).get() : undefined;
  if (!invoice || !sub || sub.ownerUserId !== user.id) throw new HttpError(404, "not_found", "We couldn't find that invoice.");
  const period = periodOf(invoice.periodStart);
  const key = `pay:${invoice.id}:${input.idempotencyKey}`;
  const at = now().toISOString();

  return sqlite.transaction(() => {
    if (db.select({ id: payments.id }).from(payments).where(eq(payments.idempotencyKey, key)).get()) return invoiceView(db, sub, period, db.select().from(invoices).where(eq(invoices.id, invoiceId)).get());
    const fresh = db.select().from(invoices).where(eq(invoices.id, invoiceId)).get()!;
    if (fresh.status === "paid") throw new HttpError(409, "already_paid", "This invoice has already been paid.");
    if (fresh.status !== "pending" && fresh.status !== "failed") throw new HttpError(409, "not_payable", "This invoice can't be paid now.");
    if (payments_(db, fresh.id).some((p) => p.status === "pending")) throw new HttpError(409, "payment_in_progress", "A payment is already waiting for the provider to answer.");

    // Bring the invoice up to date with the credits the plan has now, so the charge matches what is shown.
    const pool = creditsAvailable(db, sub, period);
    const t = invoiceTotals(fresh.amountPaise, pool.reduce((n, e) => n + Math.max(0, e.amountPaise), 0), fresh.taxPercent);
    db.update(invoices).set({ creditsAppliedPaise: t.creditsPaise, taxPaise: t.taxPaise }).where(eq(invoices.id, fresh.id)).run();
    const current = { ...fresh, creditsAppliedPaise: t.creditsPaise, taxPaise: t.taxPaise };

    const state = input.simulate === "success" ? "successful" : input.simulate === "failure" ? "failed" : "pending";
    db.insert(payments).values({ id: `pay_${randomUUID()}`, invoiceId: fresh.id, amountPaise: t.totalPaise, status: state, simulated: true, idempotencyKey: key, createdAt: at }).run();
    if (input.simulate !== "pending") settle(db, current, input.simulate, at);
    db.insert(auditLogs).values({
      id: `aud_${randomUUID()}`, actorUserId: user.id, action: "billing.payment_attempt", entityType: "invoice", entityId: fresh.id, before: JSON.stringify({ status: fresh.status }),
      after: JSON.stringify({ payment: state, amountPaise: t.totalPaise }), reason: `Simulated payment of ${rupees(t.totalPaise)}: ${state} (Demo)`, createdAt: at,
    }).run();
    return invoiceView(db, sub, period, db.select().from(invoices).where(eq(invoices.id, invoiceId)).get());
  })();
}

/** The simulated provider answers a pending payment. Repeating the same answer changes nothing; a different answer is refused. */
export function resolvePayment({ db, sqlite }: DbHandle, user: SessionUser, paymentId: string, outcome: "success" | "failure"): InvoiceView {
  const pay = db.select().from(payments).where(eq(payments.id, paymentId)).get();
  const invoice = pay ? db.select().from(invoices).where(eq(invoices.id, pay.invoiceId)).get() : undefined;
  const sub = invoice ? db.select().from(subscriptions).where(eq(subscriptions.id, invoice.subscriptionId)).get() : undefined;
  if (!pay || !invoice || !sub || sub.ownerUserId !== user.id) throw new HttpError(404, "not_found", "We couldn't find that payment.");
  const at = now().toISOString();
  return sqlite.transaction(() => {
    const want = outcome === "success" ? "successful" : "failed";
    if (pay.status !== "pending") {
      if (pay.status === want) return invoiceView(db, sub, periodOf(invoice.periodStart), db.select().from(invoices).where(eq(invoices.id, invoice.id)).get());
      throw new HttpError(409, "already_resolved", `This payment already ${pay.status === "successful" ? "succeeded" : "failed"}.`);
    }
    db.update(payments).set({ status: want }).where(eq(payments.id, pay.id)).run();
    settle(db, invoice, outcome, at);
    db.insert(auditLogs).values({
      id: `aud_${randomUUID()}`, actorUserId: user.id, action: "billing.payment_resolved", entityType: "invoice", entityId: invoice.id, before: JSON.stringify({ payment: "pending" }),
      after: JSON.stringify({ payment: want }), reason: `Simulated provider answered: ${want} (Demo)`, createdAt: at,
    }).run();
    return invoiceView(db, sub, periodOf(invoice.periodStart), db.select().from(invoices).where(eq(invoices.id, invoice.id)).get());
  })();
}

/** Counts by status for the operations billing card. */
export function billingSummary(db: Db, period: string): { period: string; counts: Record<string, number>; totalPaise: number } {
  const bounds = periodBounds(period);
  const rows = db.select().from(invoices).where(inArray(invoices.periodStart, [bounds.start])).all();
  const counts: Record<string, number> = {};
  let totalPaise = 0;
  for (const r of rows) {
    counts[r.status] = (counts[r.status] ?? 0) + 1;
    totalPaise += r.amountPaise - r.creditsAppliedPaise + r.taxPaise;
  }
  return { period, counts, totalPaise };
}
