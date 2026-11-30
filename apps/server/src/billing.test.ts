/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PRICING_CONFIG, creditPerTripPaise } from "@rasta/shared";
import { makeClient, signInAs, startTestServer, type Api, type TestServer } from "./test-utils.js";

let ts: TestServer;
let ops: Api;
beforeAll(async () => {
  ts = await startTestServer();
});
afterAll(() => ts.live.close());
beforeEach(async () => {
  ts.reseed();
  ops = await signInAs(ts.base, "usr_ops_1");
});

const sql = <T = Record<string, any>>(q: string, ...a: unknown[]) => ts.handle.sqlite.prepare(q).all(...a) as T[];
const count = (q: string, ...a: unknown[]) => (sql<{ c: number }>(q, ...a)[0] as { c: number }).c;
const overview = async (api: Api) => (await api("GET", "/api/rider/billing")).json;
const sub = (o: any, rider: string) => o.subscriptions.find((s: any) => s.riderName === rider);
const pay = (api: Api, invoiceId: string, simulate: string, key = randomUUID()) => api("POST", `/api/rider/invoices/${invoiceId}/pay`, { simulate, idempotencyKey: key });
const tax = (taxable: number) => Math.round((taxable * PRICING_CONFIG.taxPercent) / 100);

describe("the invoice preview", () => {
  it("shows base price, a tax line, credits and the total, labelled Demo", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const o = await overview(rao);
    expect(o.subscriptions.map((s: any) => s.riderName).sort()).toEqual(["Aarav Rao", "Anika Rao"]);
    const next = sub(o, "Aarav Rao").next;
    expect(next).toMatchObject({ status: "pending", basePaise: 300_000, creditsPaise: 0, taxPercent: 5, taxPaise: tax(300_000), totalPaise: 300_000 + tax(300_000), simulated: true });
    expect(next.taxLabel).toContain("placeholder");
    expect(next.period).toMatchObject({ start: "2026-12-01", end: "2026-12-31", label: "December 2026" });
    expect(next.planLabel).toBe("School return");
    expect(next.includedTrips).toBe(Math.round(5 * PRICING_CONFIG.weeksPerMonth * 2));
    expect(next.statusLabel).toContain("Demo");
    expect(next.assumptions.join(" ")).toMatch(/illustrative/i);
    expect(next.assumptions.join(" ")).toMatch(/simulated/i);
    expect(o.priceConfig.note).toMatch(/Illustrative/);
    expect(o.priceConfig.editable).toEqual(["taxPercent", "taxLabel"]);
    expect(o.priceConfig.distanceBands.length).toBeGreaterThan(2);
    // The November invoice is history, paid in the simulation.
    expect(sub(o, "Aarav Rao").history[0]).toMatchObject({ status: "paid", period: { label: "November 2026" } });
  });

  it("applies credits from skips to the next invoice, and works the tax out on the net price", async () => {
    // Myra Iyer skipped a trip before the cut-off in the seeded data.
    const iyer = await signInAs(ts.base, "usr_parent_iyer");
    const myra = sub(await overview(iyer), "Myra Iyer");
    const credit = creditPerTripPaise(240_000, 5, 2, PRICING_CONFIG.weeksPerMonth);
    expect(myra.next).toMatchObject({ basePaise: 240_000, creditsPaise: credit, taxPaise: tax(240_000 - credit), totalPaise: 240_000 - credit + tax(240_000 - credit) });
    expect(myra.next.credits).toHaveLength(1);
    expect(myra.next.credits[0]).toMatchObject({ amountPaise: credit, tripDate: "2026-11-26", appliedTo: "2026-12" });
    expect(myra.next.credits[0].reason).toContain("Skipped before cut-off");
    expect(myra.credits[0]).toMatchObject({ amountPaise: credit, appliedTo: "2026-12" });
    // Another plan's credit (Kabir Menon's) is on his own invoice only.
    const kabir = sub(await overview(await signInAs(ts.base, "usr_parent_menon")), "Kabir Menon");
    expect(kabir.next.creditsPaise).toBe(creditPerTripPaise(240_000, 5, 2, PRICING_CONFIG.weeksPerMonth));
    expect((await overview(await signInAs(ts.base, "usr_parent_rao"))).subscriptions.every((s: any) => s.next.creditsPaise === 0)).toBe(true);
  });

  it("CREDITS FROM SKIPS: a skip before the cut-off earns a credit that shows on the next invoice; one after the cut-off earns nothing", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const before = sub(await overview(rao), "Aarav Rao");
    expect(before.credits).toEqual([]);

    // Dec 2 is well before the cut-off (12 hours before pickup, from the demo clock of 6 am on 30 Nov).
    const early = await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-12-02_o/skip");
    expect(early.status).toBe(200);
    const credit = early.json.creditPaise as number;
    expect(credit).toBe(creditPerTripPaise(300_000, 5, 2, PRICING_CONFIG.weeksPerMonth));
    const after = sub(await overview(rao), "Aarav Rao");
    expect(after.next.creditsPaise).toBe(credit);
    expect(after.next.totalPaise).toBe(300_000 - credit + tax(300_000 - credit));
    expect(after.next.totalPaise).toBeLessThan(before.next.totalPaise);
    expect(after.next.credits[0]).toMatchObject({ amountPaise: credit, tripDate: "2026-12-02" });
    expect(after.credits).toHaveLength(1);

    // Today's morning trip is inside the cut-off: it cannot be skipped, so nothing is credited.
    const late = await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-11-30_o/skip");
    expect(late.status).toBe(409);
    expect(late.json.error.code).toBe("skip_cutoff_passed");
    expect(count("SELECT COUNT(*) c FROM credits WHERE subscription_id = 'sub_aarav'")).toBe(1);
    expect(sub(await overview(rao), "Aarav Rao").next.creditsPaise).toBe(credit);
  });

  it("never credits more than the price, and carries the rest to the following invoice", async () => {
    ts.handle.sqlite.prepare("INSERT INTO credits (id, subscription_id, trip_id, reason, amount_paise, actor_user_id, reversal_of, created_at) VALUES ('cr_big', 'sub_aarav', NULL, 'Goodwill credit (test)', 400000, 'usr_ops_1', NULL, '2026-11-29T12:00:00.000Z')").run();
    const o = sub(await overview(await signInAs(ts.base, "usr_parent_rao")), "Aarav Rao");
    expect(o.next).toMatchObject({ creditsPaise: 300_000, creditsCarriedPaise: 100_000, taxPaise: 0, totalPaise: 0 });
  });

  it("never applies the same credit twice across invoices", async () => {
    // January's invoice is generated after December's, which has already taken Myra's credit.
    await ops("POST", "/api/ops/billing/generate", { period: "2027-01" });
    const myra = sub(await overview(await signInAs(ts.base, "usr_parent_iyer")), "Myra Iyer");
    const jan = [myra.next, ...myra.history].find((i: any) => i.period.start === "2027-01-01");
    expect(jan.creditsPaise).toBe(0);
    expect(jan.totalPaise).toBe(240_000 + tax(240_000));
    expect(myra.history.concat(myra.next).find((i: any) => i.period.start === "2026-12-01").creditsPaise).toBeGreaterThan(0);
  });

  it("previews any month without saving anything", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const before = count("SELECT COUNT(*) c FROM invoices");
    const p = await rao("GET", "/api/rider/billing/preview?subscriptionId=sub_aarav&period=2027-03");
    expect(p.status).toBe(200);
    expect(p.json).toMatchObject({ invoiceId: null, status: "preview", basePaise: 300_000, period: { label: "March 2027" }, payable: false });
    expect(p.json.statusLabel).toContain("not issued");
    expect(count("SELECT COUNT(*) c FROM invoices")).toBe(before);
    expect((await rao("GET", "/api/rider/billing/preview?subscriptionId=sub_aarav&period=2027-13")).status).toBe(400);
    expect((await rao("GET", "/api/rider/billing/preview?period=2027-03")).status).toBe(400);
  });

  it("belongs to the payer only: another family, a driver and a signed-out visitor are refused", async () => {
    const iyer = await signInAs(ts.base, "usr_parent_iyer");
    expect((await iyer("GET", "/api/rider/billing/preview?subscriptionId=sub_aarav&period=2026-12")).status).toBe(404);
    expect((await overview(iyer)).subscriptions.map((s: any) => s.riderName)).toEqual(["Myra Iyer"]);
    expect((await (await signInAs(ts.base, "usr_drv_1"))("GET", "/api/rider/billing")).status).toBe(403);
    expect((await ops("GET", "/api/rider/billing")).status).toBe(403);
    expect((await makeClient(ts.base)("GET", "/api/rider/billing")).status).toBe(401);
  });
});

describe("simulated payment states", () => {
  const dec = async (api: Api, rider = "Aarav Rao") => sub(await overview(api), rider).next;

  it("PAID: a successful simulated payment settles the invoice, once", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const inv = await dec(rao);
    const r = await pay(rao, inv.invoiceId, "success");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ status: "paid", payable: false, simulated: true });
    expect(r.json.statusLabel).toBe("Paid (Demo)");
    expect(r.json.paidAt).toBeTruthy();
    expect(r.json.payments).toMatchObject([{ status: "successful", amountPaise: inv.totalPaise, simulated: true }]);
    expect((await pay(rao, inv.invoiceId, "success")).json.error.code).toBe("already_paid");
    expect(count("SELECT COUNT(*) c FROM payments WHERE invoice_id = ?", inv.invoiceId)).toBe(1);
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'billing.payment_attempt' AND entity_id = ?", inv.invoiceId)).toBe(1);
  });

  it("FAILED: a failed payment leaves the invoice failed and payable again, and a retry can succeed", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const inv = await dec(rao);
    const failed = await pay(rao, inv.invoiceId, "failure");
    expect(failed.json).toMatchObject({ status: "failed", payable: true });
    expect(failed.json.statusLabel).toContain("failed");
    expect(failed.json.statusLabel).toContain("Demo");
    const retry = await pay(rao, inv.invoiceId, "success");
    expect(retry.json.status).toBe("paid");
    expect(retry.json.payments.map((p: any) => p.status)).toEqual(["failed", "successful"]);
  });

  it("PENDING: a pending payment waits for the provider, blocks a second attempt, and settles when resolved", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const inv = await dec(rao);
    const p = await pay(rao, inv.invoiceId, "pending");
    expect(p.json).toMatchObject({ status: "pending", payable: false });
    expect(p.json.pendingPaymentId).toBeTruthy();
    expect(p.json.statusLabel).toContain("waiting for the simulated provider");
    expect((await pay(rao, inv.invoiceId, "success")).json.error.code).toBe("payment_in_progress");

    const done = await rao("POST", `/api/rider/payments/${p.json.pendingPaymentId}/resolve`, { outcome: "success" });
    expect(done.json).toMatchObject({ status: "paid", pendingPaymentId: null });
    // The provider repeating itself changes nothing; contradicting itself is refused.
    expect((await rao("POST", `/api/rider/payments/${p.json.pendingPaymentId}/resolve`, { outcome: "success" })).json.status).toBe("paid");
    const contradiction = await rao("POST", `/api/rider/payments/${p.json.pendingPaymentId}/resolve`, { outcome: "failure" });
    expect(contradiction.status).toBe(409);
    expect(contradiction.json.error.code).toBe("already_resolved");
    expect(count("SELECT COUNT(*) c FROM payments WHERE invoice_id = ?", inv.invoiceId)).toBe(1);
  });

  it("a pending payment that fails puts the invoice back to failed", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const inv = await dec(rao);
    const p = await pay(rao, inv.invoiceId, "pending");
    const r = await rao("POST", `/api/rider/payments/${p.json.pendingPaymentId}/resolve`, { outcome: "failure" });
    expect(r.json).toMatchObject({ status: "failed", payable: true });
  });

  it("is idempotent: a retried request with the same key creates no second payment", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const inv = await dec(rao);
    const key = randomUUID();
    const a = await pay(rao, inv.invoiceId, "success", key);
    const b = await pay(rao, inv.invoiceId, "success", key);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(b.json).toMatchObject({ status: "paid" });
    expect(count("SELECT COUNT(*) c FROM payments WHERE invoice_id = ?", inv.invoiceId)).toBe(1);
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'billing.payment_attempt'")).toBe(1);
    // The same key cannot be borrowed for a different invoice.
    const other = await dec(rao, "Anika Rao");
    expect((await pay(rao, other.invoiceId, "success", key)).status).toBe(200);
    expect(count("SELECT COUNT(*) c FROM payments")).toBe(2);
  });

  it("charges what the invoice shows, including a skip made after the invoice was issued", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const inv = await dec(rao);
    const skip = await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-12-02_o/skip");
    const credit = skip.json.creditPaise as number;
    const shown = await dec(rao);
    expect(shown.creditsPaise).toBe(credit);
    expect(shown.totalPaise).toBeLessThan(inv.totalPaise);
    const r = await pay(rao, inv.invoiceId, "success");
    expect(r.json.payments[0].amountPaise).toBe(shown.totalPaise);
    expect(r.json.totalPaise).toBe(shown.totalPaise);
    expect(sql<any>("SELECT credits_applied_paise, tax_paise FROM invoices WHERE id = ?", inv.invoiceId)[0]).toEqual({ credits_applied_paise: credit, tax_paise: tax(300_000 - credit) });
    // Once paid the figures are frozen: a later skip goes to the next invoice instead.
    await rao("POST", "/api/rider/trips/trip_sub_aarav_2026-12-03_o/skip").catch(() => undefined);
    expect((await dec(rao)).period.start).not.toBe("2026-12-01");
  });

  it("only the payer can pay or resolve, and only with valid input", async () => {
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const inv = await dec(rao);
    const iyer = await signInAs(ts.base, "usr_parent_iyer");
    expect((await pay(iyer, inv.invoiceId, "success")).status).toBe(404);
    expect((await pay(await signInAs(ts.base, "usr_drv_1"), inv.invoiceId, "success")).status).toBe(403);
    expect((await pay(makeClient(ts.base), inv.invoiceId, "success")).status).toBe(401);
    expect((await pay(rao, inv.invoiceId, "magic")).status).toBe(400);
    expect((await rao("POST", `/api/rider/invoices/${inv.invoiceId}/pay`, { simulate: "success", idempotencyKey: "x" })).status).toBe(400);
    expect((await pay(rao, "inv_missing", "success")).status).toBe(404);
    const p = await pay(rao, inv.invoiceId, "pending");
    expect((await iyer("POST", `/api/rider/payments/${p.json.pendingPaymentId}/resolve`, { outcome: "success" })).status).toBe(404);
    expect(sql<any>("SELECT status FROM invoices WHERE id = ?", inv.invoiceId)[0].status).toBe("pending");
  });

  it("zero to pay after credits: the invoice settles with a zero payment", async () => {
    ts.handle.sqlite.prepare("INSERT INTO credits (id, subscription_id, trip_id, reason, amount_paise, actor_user_id, reversal_of, created_at) VALUES ('cr_big', 'sub_aarav', NULL, 'Goodwill credit (test)', 400000, 'usr_ops_1', NULL, '2026-11-29T12:00:00.000Z')").run();
    const rao = await signInAs(ts.base, "usr_parent_rao");
    const r = await pay(rao, (await dec(rao)).invoiceId, "success");
    expect(r.json).toMatchObject({ status: "paid", totalPaise: 0 });
    expect(r.json.payments[0].amountPaise).toBe(0);
  });
});

describe("operations: price config and generating invoices", () => {
  it("generates a month's invoices once, for active plans only, and is safe to repeat", async () => {
    const active = count("SELECT COUNT(*) c FROM subscriptions WHERE state = 'active'");
    const first = await ops("POST", "/api/ops/billing/generate", { period: "2027-01" });
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ period: "2027-01", created: active, existing: 0 });
    expect(first.json.totalPaise).toBeGreaterThan(0);
    expect(count("SELECT COUNT(*) c FROM invoices WHERE period_start = '2027-01-01' AND status = 'pending' AND simulated = 1")).toBe(active);
    const again = await ops("POST", "/api/ops/billing/generate", { period: "2027-01" });
    expect(again.json).toMatchObject({ created: 0, existing: active });
    expect(count("SELECT COUNT(*) c FROM invoices WHERE period_start = '2027-01-01'")).toBe(active);
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'billing.generated'")).toBe(2);
    // December was seeded, so generating it creates nothing.
    expect((await ops("POST", "/api/ops/billing/generate", { period: "2026-12" })).json.created).toBe(0);
    const summary = (await ops("GET", "/api/ops/billing/summary?period=2027-01")).json;
    expect(summary.counts).toEqual({ pending: active });
  });

  it("is for operations only and validates the month", async () => {
    for (const who of ["usr_parent_rao", "usr_drv_1"]) expect((await (await signInAs(ts.base, who))("POST", "/api/ops/billing/generate", { period: "2027-01" })).status, who).toBe(403);
    expect((await makeClient(ts.base)("POST", "/api/ops/billing/generate", { period: "2027-01" })).status).toBe(401);
    expect((await ops("POST", "/api/ops/billing/generate", { period: "January" })).status).toBe(400);
    expect((await ops("GET", "/api/ops/billing/summary?period=bad")).status).toBe(400);
  });

  it("lets operations edit the tax line: it applies to invoices issued afterwards, never to ones already issued", async () => {
    const cfg = await ops("PUT", "/api/ops/billing/config", { taxPercent: 12, taxLabel: "GST (test rate)" });
    expect(cfg.status).toBe(200);
    expect(cfg.json).toMatchObject({ taxPercent: 12, taxLabel: "GST (test rate)" });
    expect(cfg.json.updatedAt).toBeTruthy();
    expect((await ops("GET", "/api/ops/billing/config")).json.taxPercent).toBe(12);
    await ops("POST", "/api/ops/billing/generate", { period: "2027-02" });
    expect(sql<any>("SELECT tax_percent, tax_paise, amount_paise FROM invoices WHERE id = 'inv_sub_aarav_2027_02'")[0]).toEqual({ tax_percent: 12, tax_paise: Math.round(300_000 * 0.12), amount_paise: 300_000 });
    // The December invoice was issued at 5% and keeps it.
    const o = sub(await overview(await signInAs(ts.base, "usr_parent_rao")), "Aarav Rao");
    expect(o.next).toMatchObject({ taxPercent: 5, taxPaise: tax(300_000) });
    expect(o.priceConfig ?? (await overview(await signInAs(ts.base, "usr_parent_rao"))).priceConfig).toMatchObject({ taxPercent: 12 });
    expect(count("SELECT COUNT(*) c FROM audit_logs WHERE action = 'settings.billing'")).toBe(1);
  });

  it("validates the tax line and is for operations only", async () => {
    expect((await ops("PUT", "/api/ops/billing/config", { taxPercent: -1, taxLabel: "GST" })).status).toBe(400);
    expect((await ops("PUT", "/api/ops/billing/config", { taxPercent: 80, taxLabel: "GST rate" })).status).toBe(400);
    expect((await ops("PUT", "/api/ops/billing/config", { taxPercent: 5, taxLabel: "" })).status).toBe(400);
    expect((await (await signInAs(ts.base, "usr_parent_rao"))("PUT", "/api/ops/billing/config", { taxPercent: 5, taxLabel: "GST rate" })).status).toBe(403);
    expect((await ops("GET", "/api/ops/billing/config")).json.taxPercent).toBe(5);
  });

  it("a reset restores the default price config", async () => {
    await ops("PUT", "/api/ops/billing/config", { taxPercent: 18, taxLabel: "Changed" });
    ts.reseed();
    expect((await ops("GET", "/api/ops/billing/config")).json).toMatchObject({ taxPercent: 5, updatedAt: null });
  });
});
