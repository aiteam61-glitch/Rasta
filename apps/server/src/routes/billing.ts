import { Router } from "express";
import { z } from "zod";
import { billingConfigSchema, generateInvoicesSchema, invoicePeriodQuery, payInvoiceSchema, resolvePaymentSchema } from "@rasta/shared";
import { requireRole } from "../auth/middleware.js";
import { todayIst } from "../clock.js";
import type { DbHandle } from "../db/client.js";
import { parseBody, respond, sendError } from "../http.js";
import { billingOverview, billingSummary, issueInvoices, payInvoice, previewInvoice, resolvePayment } from "../modules/billing/service.js";
import { economicsView } from "../modules/economics/service.js";
import { priceConfigView, resetEconomicsAssumptions, saveBillingSettings, saveEconomicsAssumptions } from "../modules/settings/service.js";

const dateQuery = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01").optional() });
const periodQuery = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-12").optional() });

export function billingRouter(handle: DbHandle) {
  const { db } = handle;
  const router = Router();
  const payer = requireRole("parent", "adult");
  const ops = requireRole("ops_admin");
  const id = (v: unknown) => String(v);

  // ---- Payer: invoice preview, history, credits and simulated payments ----
  router.get("/rider/billing", payer, (req, res) => respond(res, () => billingOverview(db, req.auth!.user)));
  router.get("/rider/billing/preview", payer, (req, res) => {
    const q = invoicePeriodQuery.safeParse(req.query);
    if (!q.success) return void sendError(res, 400, "validation_failed", q.error.issues.map((i) => i.message).join("; "));
    respond(res, () => previewInvoice(db, req.auth!.user, q.data.subscriptionId, q.data.period));
  });
  router.post("/rider/invoices/:invoiceId/pay", payer, (req, res) => {
    const body = parseBody(payInvoiceSchema, req.body, res);
    if (!body) return;
    respond(res, () => payInvoice(handle, req.auth!.user, id(req.params.invoiceId), body));
  });
  router.post("/rider/payments/:paymentId/resolve", payer, (req, res) => {
    const body = parseBody(resolvePaymentSchema, req.body, res);
    if (!body) return;
    respond(res, () => resolvePayment(handle, req.auth!.user, id(req.params.paymentId), body.outcome));
  });

  // ---- Operations: price config, invoice generation, route economics ----
  router.get("/ops/billing/config", ops, (_req, res) => respond(res, () => priceConfigView(db)));
  router.put("/ops/billing/config", ops, (req, res) => {
    const body = parseBody(billingConfigSchema, req.body, res);
    if (!body) return;
    respond(res, () => saveBillingSettings(db, req.auth!.user, body));
  });
  router.post("/ops/billing/generate", ops, (req, res) => {
    const body = parseBody(generateInvoicesSchema, req.body, res);
    if (!body) return;
    respond(res, () => issueInvoices(handle, req.auth!.user, body.period));
  });
  router.get("/ops/billing/summary", ops, (req, res) => {
    const q = periodQuery.safeParse(req.query);
    if (!q.success) return void sendError(res, 400, "validation_failed", q.error.issues.map((i) => i.message).join("; "));
    respond(res, () => billingSummary(db, q.data.period ?? todayIst().slice(0, 7)));
  });
  router.get("/ops/economics", ops, (req, res) => {
    const q = dateQuery.safeParse(req.query);
    if (!q.success) return void sendError(res, 400, "validation_failed", q.error.issues.map((i) => i.message).join("; "));
    respond(res, () => economicsView(db, q.data.date ?? todayIst()));
  });
  router.put("/ops/economics/assumptions", ops, (req, res) => respond(res, () => ({ assumptions: saveEconomicsAssumptions(db, req.auth!.user, req.body) })));
  router.post("/ops/economics/assumptions/reset", ops, (req, res) => respond(res, () => ({ assumptions: resetEconomicsAssumptions(db, req.auth!.user) })));

  return router;
}
