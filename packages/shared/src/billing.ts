import { z } from "zod";

/**
 * Billing (PRD 7.9, 30). Everything here is simulated: invoices are previews of an illustrative price list, payments are Demo states, and the tax
 * rate is a placeholder to be confirmed with a tax advisor. No real money moves and no real payment credentials are ever used.
 */

export type InvoiceStatus = "preview" | "pending" | "paid" | "failed" | "refunded" | "disputed";
export type PaymentState = "pending" | "successful" | "failed";

/** The figures on an invoice. Credits come off the base price first; tax is then worked out on what is left. */
export interface InvoiceTotals {
  basePaise: number;
  /** Credits actually applied: never more than the base price. */
  creditsPaise: number;
  /** Credits that did not fit on this invoice and carry to the next one. */
  creditsCarriedPaise: number;
  taxablePaise: number;
  taxPaise: number;
  totalPaise: number;
}

export function invoiceTotals(basePaise: number, availableCreditsPaise: number, taxPercent: number): InvoiceTotals {
  const available = Math.max(0, Math.round(availableCreditsPaise));
  const creditsPaise = Math.min(basePaise, available);
  const taxablePaise = basePaise - creditsPaise;
  const taxPaise = Math.round((taxablePaise * taxPercent) / 100);
  return { basePaise, creditsPaise, creditsCarriedPaise: available - creditsPaise, taxablePaise, taxPaise, totalPaise: taxablePaise + taxPaise };
}

export interface CreditLineView {
  id: string;
  reason: string;
  amountPaise: number;
  /** The skipped trip's date, when the credit came from a skip. */
  tripDate: string | null;
  createdAt: string;
  /** Which invoice period it is counted against. */
  appliedTo: string | null;
}

export interface PaymentView {
  id: string;
  amountPaise: number;
  status: PaymentState;
  createdAt: string;
  /** Always true in the prototype. */
  simulated: boolean;
}

export interface InvoiceView {
  /** Null for a preview that has not been issued yet. */
  invoiceId: string | null;
  subscriptionId: string;
  riderName: string;
  planLabel: string;
  period: { start: string; end: string; label: string };
  /** About how many trips the month includes. */
  includedTrips: number;
  status: InvoiceStatus;
  /** Plain words for the state, with the demo caveat. */
  statusLabel: string;
  basePaise: number;
  creditsPaise: number;
  creditsCarriedPaise: number;
  taxLabel: string;
  taxPercent: number;
  taxPaise: number;
  totalPaise: number;
  credits: CreditLineView[];
  payments: PaymentView[];
  paidAt: string | null;
  /** The invoice can be paid now (it is issued and not paid). */
  payable: boolean;
  /** A payment is waiting for the (simulated) provider to answer. */
  pendingPaymentId: string | null;
  simulated: true;
  assumptions: string[];
}

export interface BillingOverview {
  /** What the numbers are based on, always shown with the invoice. */
  priceConfig: PriceConfigView;
  subscriptions: {
    subscriptionId: string;
    riderName: string;
    planLabel: string;
    monthlyPricePaise: number;
    /** The next invoice: the unpaid one if it exists, else a preview of the next month. */
    next: InvoiceView;
    history: InvoiceView[];
    credits: CreditLineView[];
  }[];
}

export interface PriceConfigView {
  taxPercent: number;
  taxLabel: string;
  skipCutoffHours: number;
  minimumMonthlyPaise: number;
  weeksPerMonth: number;
  distanceBands: { id: string; label: string; perTripPaise: number }[];
  vehicleMultiplier: Record<string, number>;
  modeMultiplier: Record<string, number>;
  /** The tax rate and label are the editable part. */
  editable: ("taxPercent" | "taxLabel")[];
  updatedAt: string | null;
  note: string;
}

export const PLAN_LABELS: Record<string, string> = {
  fixed_commute: "Fixed commute",
  school_return: "School return",
  corporate_roster: "Company roster",
  flexible_days: "Flexible days",
  direct_low_pooling: "Direct, low pooling",
};

const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-12");

export const invoicePeriodQuery = z.object({ subscriptionId: z.string().min(1).max(120), period });
export const generateInvoicesSchema = z.object({ period });

export const payInvoiceSchema = z.object({
  /** Demo control: what the simulated payment provider answers. */
  simulate: z.enum(["success", "failure", "pending"], { error: "Pick a simulated result" }),
  idempotencyKey: z.string().min(8, "Missing idempotency key").max(80),
});
export const resolvePaymentSchema = z.object({ outcome: z.enum(["success", "failure"], { error: "Pick a simulated result" }) });

export const billingConfigSchema = z.object({
  taxPercent: z.number().min(0, "Tax can't be negative").max(28, "That is higher than any GST slab"),
  taxLabel: z.string().trim().min(3, "Give the tax line a label").max(60),
});
export type BillingConfigInput = z.infer<typeof billingConfigSchema>;

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  preview: "Preview: not issued yet",
  pending: "Payment pending",
  paid: "Paid",
  failed: "Payment failed",
  refunded: "Refunded",
  disputed: "Disputed",
};
