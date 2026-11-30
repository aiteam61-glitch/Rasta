import { useState } from "react";
import { STATUS_LABELS, type EconomicsAssumptions, type EconomicsStatus, type EconomicsView, type PriceConfigView, type RouteEconomicsRow, type VehicleType, type WaitlistAreaView } from "@rasta/shared";
import { api, ApiError, useApi } from "../../api";
import { DemoBadge } from "../../components/DemoBadge";
import { PageSkeleton } from "../../components/ui";
import { inr } from "../billing/money";

const ist = (iso: string) => (iso ? new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }) : "");
const input = "mt-1 block min-h-11 w-full rounded border border-slate-400 bg-white px-2";
const btn = "min-h-11 rounded-lg px-4 font-semibold disabled:opacity-50";

const STATUS_STYLE: Record<EconomicsStatus, { icon: string; cls: string }> = {
  viable: { icon: "✔", cls: "bg-green-100 text-green-900" },
  below_margin: { icon: "◐", cls: "bg-amber-100 text-amber-900" },
  loss: { icon: "✖", cls: "bg-slate-200 text-slate-900 ring-1 ring-slate-500" },
  no_revenue: { icon: "–", cls: "bg-slate-100 text-slate-800" },
};

/** An "Illustrative" tag that goes next to every number that comes from the assumptions. */
const Illustrative = () => <DemoBadge>Illustrative</DemoBadge>;

/**
 * /ops/economics: for each route, riders, seats, revenue, driver payout, operations cost, contribution, margin and break-even riders, from assumptions
 * operations can edit. All numbers are fictional and labelled Illustrative. Below the routes: the waitlist areas, including the one just below its opening threshold.
 */
export function EconomicsPage() {
  const [date, setDate] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const { data, error, loading } = useApi<EconomicsView>(`/api/ops/economics${date ? `?date=${date}` : ""}`, version);
  const reload = () => setVersion((v) => v + 1);

  return (
    <section style={{ display: "grid", gap: 16 }}>
      <div>
        <h1 className="text-2xl font-semibold">Route economics <Illustrative /></h1>
        <p className="mt-1 text-sm text-slate-600">What each route earns and costs in a typical month, and how many riders it needs. All figures come from the assumptions below, which are fictional and editable. This is not validated business performance.</p>
      </div>
      {error && <p role="alert" className="err">⚠ {error.message}</p>}
      {loading && !data && <PageSkeleton label="Loading route economics" cards={3} />}
      {data && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm font-medium">Routes on
              <input type="date" className="mt-1 block min-h-11 rounded border border-slate-400 px-2" value={date ?? data.date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <ul className="flex flex-wrap gap-2" aria-label="Summary">
              <Chip label="Routes" value={String(data.totals.routes)} />
              <Chip label="Monthly revenue" value={inr(data.totals.revenuePaise)} />
              <Chip label="Contribution" value={inr(data.totals.contributionPaise)} alarm={data.totals.contributionPaise < 0} />
              <Chip label="Margin" value={data.totals.marginPercent === null ? "n/a" : `${data.totals.marginPercent}%`} alarm={(data.totals.marginPercent ?? 0) < 0} />
              <Chip label="Meet the margin" value={String(data.totals.viable)} icon="✔" />
              <Chip label="Below it" value={String(data.totals.belowMargin)} icon="◐" />
              <Chip label="Lose money" value={String(data.totals.loss)} icon="✖" />
            </ul>
          </div>

          <RoutesTable routes={data.routes} />
          <WaitlistAreas areas={data.waitlist} required={data.assumptions.requiredMarginPercent} />
          <AssumptionsForm key={`${data.assumptionsUpdatedAt ?? "default"}`} view={data} onChanged={reload} />
          <BillingCard onChanged={reload} />
          <ul className="list-disc pl-5 text-sm text-slate-700">{data.notes.map((n) => <li key={n}>{n}</li>)}</ul>
        </>
      )}
    </section>
  );
}

function Chip({ label, value, icon, alarm }: { label: string; value: string; icon?: string; alarm?: boolean }) {
  return (
    <li className={`rounded-lg border px-3 py-2 ${alarm ? "border-ct-amber bg-ct-amber-tint text-ct-warn-ink" : "border-ct-line bg-ct-card"}`}>
      {icon && <span aria-hidden="true">{icon} </span>}<b>{value}</b> <span className="text-sm">{label}</span>
    </li>
  );
}

function RoutesTable({ routes }: { routes: RouteEconomicsRow[] }) {
  if (routes.length === 0) return <p className="rounded-lg border border-slate-300 bg-white p-3">No routes on this date. Run the planner first.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
      <table className="w-full min-w-[980px] text-left text-sm">
        <caption className="p-2 text-left font-semibold">Monthly figures per route <Illustrative /></caption>
        <thead>
          <tr className="border-y border-slate-200 bg-slate-50">
            <th className="p-2">Route</th><th className="p-2">Riders / seats</th><th className="p-2 text-right">Revenue</th><th className="p-2 text-right">Driver payout</th>
            <th className="p-2 text-right">Operations cost</th><th className="p-2 text-right">Contribution</th><th className="p-2 text-right">Margin</th>
            <th className="p-2 text-right">Break-even riders</th><th className="p-2">Status</th>
          </tr>
        </thead>
        <tbody>
          {routes.map((r) => {
            const st = STATUS_STYLE[r.status];
            return (
              <tr key={r.routeId} className="border-b border-slate-100 align-top">
                <td className="p-2"><b>{ist(r.startsAt)} {r.direction === "outbound" ? "Outbound" : "Return"}</b><br /><span className="text-slate-600">{r.driverName ?? "No driver"} · {r.vehicle}</span><br /><span className="text-xs text-slate-600">{r.riderNames.join(", ")}</span></td>
                <td className="p-2">{r.riders} / {r.seats}<br /><span className="text-xs text-slate-600">{r.occupancyPercent}% full</span></td>
                <td className="p-2 text-right">{inr(r.revenuePaise)}</td>
                <td className="p-2 text-right">{inr(r.driverPayoutPaise)}</td>
                <td className="p-2 text-right" title={`Vehicle ${inr(r.costBreakdown.vehiclePaise)}, fuel ${inr(r.costBreakdown.fuelPaise)}, support ${inr(r.costBreakdown.supportPaise)}, overhead ${inr(r.costBreakdown.overheadPaise)}, fees, credits and standby ${inr(r.costBreakdown.revenueLinkedPaise)}`}>
                  {inr(r.operationsCostPaise)}<br /><span className="text-xs text-slate-600">{r.runsPerMonth} runs, {r.loadedKm} km</span>
                </td>
                <td className={`p-2 text-right font-semibold ${r.contributionPaise < 0 ? "text-ct-warn-ink" : ""}`}>{inr(r.contributionPaise)}</td>
                <td className="p-2 text-right">{r.marginPercent === null ? "n/a" : `${r.marginPercent}%`}</td>
                <td className="p-2 text-right">
                  {r.breakEvenRiders === null ? "never" : r.breakEvenRiders}
                  {r.targetRiders !== null && <><br /><span className="text-xs text-slate-600">{r.targetRiders} for the margin</span></>}
                  {!r.fitsVehicle && <><br /><span className="text-xs font-semibold text-ct-warn-ink">⚠ more than the seats</span></>}
                </td>
                <td className="p-2"><span className={`inline-block rounded px-2 py-0.5 text-xs font-bold ${st.cls}`}><span aria-hidden="true">{st.icon} </span>{STATUS_LABELS[r.status]}</span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function WaitlistAreas({ areas, required }: { areas: WaitlistAreaView[]; required: number }) {
  return (
    <section aria-label="Waitlist areas" style={{ display: "grid", gap: 10 }}>
      <h2 className="text-lg font-semibold">Waitlist areas <Illustrative /></h2>
      <p className="text-sm text-slate-600">People who asked for a route we don't run yet, grouped by area. An area's threshold is the riders a new route needs to reach the required margin ({required}%).</p>
      {areas.length === 0 && <p className="rounded-lg border border-slate-300 bg-white p-3">No one is waiting.</p>}
      {areas.map((a) => {
        const close = a.status === "just_below" || a.status === "meets_threshold";
        return (
          <article key={a.key} className={`rounded-lg border-2 p-3 ${a.status === "just_below" ? "border-amber-500 bg-amber-50" : a.status === "meets_threshold" ? "border-green-600 bg-green-50" : "border-slate-300 bg-white"}`} aria-label={`${a.label}: ${a.statusLabel}`}>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold">{a.label}</h3>
              <span className="text-xs text-slate-700">{a.path === "school" ? "School route" : "Work route"} to {a.destinationLabel} · {a.roadKm} km</span>
            </div>
            <p className="mt-1 font-semibold"><span aria-hidden="true">{a.status === "meets_threshold" ? "✔ " : a.status === "just_below" ? "◐ " : a.status === "cannot_fit" ? "✖ " : "○ "}</span>{a.statusLabel}</p>
            <div className="mt-2 flex flex-wrap items-end gap-4">
              <div aria-label="Progress to the threshold">
                <p className="text-2xl font-bold">{a.waiting}{a.threshold !== null ? ` of ${a.threshold}` : ""}</p>
                <p className="text-xs text-slate-700">waiting / riders needed</p>
                {a.threshold !== null && a.threshold <= 12 && (
                  <div className="mt-1 flex gap-1" aria-hidden="true">
                    {Array.from({ length: a.threshold }, (_, i) => <span key={i} className={`h-3 w-5 rounded-sm ${i < a.waiting ? "bg-teal-700" : "border border-slate-400 bg-white"}`} />)}
                  </div>
                )}
              </div>
              <dl className="grid grid-cols-2 gap-x-4 text-sm">
                <dt className="text-slate-600">Assumed vehicle</dt><dd>{a.vehicle}, {a.seats} seats</dd>
                <dt className="text-slate-600">Revenue per rider</dt><dd>{inr(a.avgRevenuePerRiderPaise)} a month (this route)</dd>
                <dt className="text-slate-600">Margin with those waiting</dt><dd>{a.now.marginPercent === null ? "n/a" : `${a.now.marginPercent}%`}</dd>
                {a.atThreshold && <><dt className="text-slate-600">Margin at the threshold</dt><dd>{a.atThreshold.marginPercent}%, contribution {inr(a.atThreshold.contributionPaise)}</dd></>}
              </dl>
            </div>
            {close && <p className="mt-2 text-sm">{a.status === "just_below" ? "One more request would reach the threshold. " : ""}Operations still has to approve a route: it needs a confirmed driver and vehicle, feasible pickup windows and standby cover.</p>}
            <details className="mt-2">
              <summary className="cursor-pointer text-sm font-medium">Who is waiting, in the order they will be considered</summary>
              <ol className="mt-1 list-decimal pl-5 text-sm">
                {a.entries.map((e) => <li key={e.id}>Asked {new Date(e.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}{e.note ? `: ${e.note}` : ""}</li>)}
              </ol>
            </details>
            <p className="mt-2 text-xs text-slate-700">{a.caveat}</p>
          </article>
        );
      })}
    </section>
  );
}

// ---- Editable assumptions -----------------------------------------------------------------------------------------------------

type Draft = Record<string, string>;
const VEHICLES: VehicleType[] = ["auto", "van", "car"];
const rupeeFields: [keyof EconomicsAssumptions | `${"driverPayoutPerRunPaise" | "vehicleCostPerRunPaise" | "fuelPerKmPaise"}.${VehicleType}`, string][] = [
  ...VEHICLES.map((v): [`driverPayoutPerRunPaise.${VehicleType}`, string] => [`driverPayoutPerRunPaise.${v}`, `Driver pay per run: ${v} (₹)`]),
  ["driverPayoutPerKmPaise", "Driver pay per loaded km (₹)"],
  ...VEHICLES.map((v): [`vehicleCostPerRunPaise.${VehicleType}`, string] => [`vehicleCostPerRunPaise.${v}`, `Vehicle cost per run: ${v} (₹)`]),
  ...VEHICLES.map((v): [`fuelPerKmPaise.${VehicleType}`, string] => [`fuelPerKmPaise.${v}`, `Fuel per km: ${v} (₹)`]),
  ["supportPerRunPaise", "Dispatch and support per run (₹)"],
  ["allocatedOverheadPerRouteMonthPaise", "Fixed overhead per route per month (₹)"],
];
const percentFields: [keyof EconomicsAssumptions, string][] = [
  ["emptyKmShare", "Empty km as a share of loaded km (0 to 2)"],
  ["paymentFeePercent", "Payment fees (% of revenue)"],
  ["expectedCreditsPercent", "Expected credits and refunds (% of revenue)"],
  ["standbyOverheadPercent", "Standby and dispatch overhead (% of revenue)"],
  ["requiredMarginPercent", "Required contribution margin (%)"],
];

const getPath = (a: EconomicsAssumptions, path: string): number => {
  const [k, sub] = path.split(".") as [keyof EconomicsAssumptions, VehicleType | undefined];
  const v = a[k] as unknown;
  return sub ? (v as Record<VehicleType, number>)[sub] : (v as number);
};

function draftOf(a: EconomicsAssumptions): Draft {
  const d: Draft = { waitlistVehicle: a.waitlistVehicle };
  for (const [k] of rupeeFields) d[k] = String(getPath(a, k) / 100);
  for (const [k] of percentFields) d[k] = String(a[k]);
  return d;
}

function assumptionsOf(d: Draft): unknown {
  const n = (k: string) => Number(d[k]);
  const paise = (k: string) => Math.round(n(k) * 100);
  const byVehicle = (prefix: string) => ({ auto: paise(`${prefix}.auto`), van: paise(`${prefix}.van`), car: paise(`${prefix}.car`) });
  return {
    driverPayoutPerRunPaise: byVehicle("driverPayoutPerRunPaise"), driverPayoutPerKmPaise: paise("driverPayoutPerKmPaise"),
    vehicleCostPerRunPaise: byVehicle("vehicleCostPerRunPaise"), fuelPerKmPaise: byVehicle("fuelPerKmPaise"),
    emptyKmShare: n("emptyKmShare"), supportPerRunPaise: paise("supportPerRunPaise"), allocatedOverheadPerRouteMonthPaise: paise("allocatedOverheadPerRouteMonthPaise"),
    paymentFeePercent: n("paymentFeePercent"), expectedCreditsPercent: n("expectedCreditsPercent"), standbyOverheadPercent: n("standbyOverheadPercent"),
    requiredMarginPercent: n("requiredMarginPercent"), waitlistVehicle: d.waitlistVehicle,
  };
}

function AssumptionsForm({ view, onChanged }: { view: EconomicsView; onChanged: () => void }) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(view.assumptions));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const changed = JSON.stringify(draft) !== JSON.stringify(draftOf(view.assumptions));
  const isDefault = JSON.stringify(view.assumptions) === JSON.stringify(view.defaults);

  async function save() {
    setBusy(true);
    setMessage(null);
    try {
      await api("/api/ops/economics/assumptions", { method: "PUT", body: assumptionsOf(draft) });
      setMessage({ ok: true, text: "Assumptions saved. Every figure above now uses them." });
      onChanged();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof ApiError ? e.details.map((d) => `${d.path}: ${d.message}`).join("; ") || e.message : "Could not save." });
    } finally {
      setBusy(false);
    }
  }
  async function reset() {
    setBusy(true);
    setMessage(null);
    try {
      await api("/api/ops/economics/assumptions/reset", { method: "POST" });
      setMessage({ ok: true, text: "Back to the illustrative defaults." });
      onChanged();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof ApiError ? e.message : "Could not reset." });
    } finally {
      setBusy(false);
    }
  }

  const field = (k: string, label: string, step: string) => (
    <label key={k} className="text-sm font-medium">{label}
      <input className={input} inputMode="decimal" type="number" min={0} step={step} value={draft[k] ?? ""} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
    </label>
  );

  return (
    <details className="rounded-lg border border-slate-300 bg-white p-4" open>
      <summary className="cursor-pointer text-lg font-semibold">Assumptions <Illustrative /></summary>
      <form className="mt-3" style={{ display: "grid", gap: 12 }} onSubmit={(e) => { e.preventDefault(); void save(); }} aria-label="Economics assumptions">
        <p className="text-sm text-slate-700">Fictional numbers for the demo. Change any of them and every route and waitlist area above is recalculated. {view.assumptionsUpdatedAt ? `Last edited ${new Date(view.assumptionsUpdatedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}.` : "Showing the defaults."}</p>
        <div className="grid gap-3 md:grid-cols-3">
          {rupeeFields.map(([k, label]) => field(k, label, "0.5"))}
          {percentFields.map(([k, label]) => field(k, label, "0.5"))}
          <label className="text-sm font-medium">Vehicle assumed for a new waitlist route
            <select className={input} value={draft.waitlistVehicle} onChange={(e) => setDraft({ ...draft, waitlistVehicle: e.target.value })}>{VEHICLES.map((v) => <option key={v}>{v}</option>)}</select>
          </label>
        </div>
        {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? "" : "err"}>{message.ok ? "✔" : "✖"} {message.text}</p>}
        <div className="flex flex-wrap gap-3">
          <button type="submit" disabled={busy || !changed} className={`${btn} bg-teal-800 text-white`}>{busy ? "Saving…" : "Save assumptions"}</button>
          <button type="button" disabled={busy || (isDefault && !changed)} className={`${btn} border border-slate-700`} onClick={() => void reset()}>Reset to the defaults</button>
        </div>
      </form>
    </details>
  );
}

// ---- Billing configuration and invoice generation ----------------------------------------------------------------------------

function BillingCard({ onChanged }: { onChanged: () => void }) {
  const cfg = useApi<PriceConfigView>("/api/ops/billing/config");
  const [period, setPeriod] = useState("2027-01");
  const summary = useApi<{ period: string; counts: Record<string, number>; totalPaise: number }>(`/api/ops/billing/summary?period=${period}`, 0);
  const [tax, setTax] = useState<{ percent: string; label: string } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const view = cfg.data;
  const shown = tax ?? (view ? { percent: String(view.taxPercent), label: view.taxLabel } : null);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ ok: true, text: await fn() });
      cfg.reload();
      summary.reload();
      onChanged();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof ApiError ? e.details.map((d) => d.message).join("; ") || e.message : "That did not work." });
    } finally {
      setBusy(false);
    }
  }

  if (!view || !shown) return null;
  return (
    <section className="rounded-lg border border-slate-300 bg-white p-4" aria-label="Billing" style={{ display: "grid", gap: 12 }}>
      <h2 className="text-lg font-semibold">Billing <DemoBadge>Demo</DemoBadge> <Illustrative /></h2>
      <p className="text-sm text-slate-700">{view.note}</p>
      <form className="flex flex-wrap items-end gap-3" aria-label="Tax line" onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          await api("/api/ops/billing/config", { method: "PUT", body: { taxPercent: Number(shown.percent), taxLabel: shown.label } });
          setTax(null);
          return "Tax line saved. It applies to invoices issued from now on; invoices already issued keep their rate.";
        });
      }}>
        <label className="text-sm font-medium">Tax label<input className={input} value={shown.label} onChange={(e) => setTax({ ...shown, label: e.target.value })} /></label>
        <label className="text-sm font-medium">Tax rate (%)<input className={input} type="number" min={0} max={28} step="0.5" value={shown.percent} onChange={(e) => setTax({ ...shown, percent: e.target.value })} /></label>
        <button type="submit" disabled={busy || tax === null} className={`${btn} bg-teal-800 text-white`}>Save tax line</button>
      </form>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm font-medium">Invoice month<input className={input} type="month" value={period} onChange={(e) => e.target.value && setPeriod(e.target.value)} /></label>
        <button type="button" disabled={busy} className={`${btn} border border-teal-800 text-teal-900`} onClick={() => void run(async () => {
          const r = await api<{ created: number; existing: number }>("/api/ops/billing/generate", { method: "POST", body: { period } });
          return `${r.created} invoice${r.created === 1 ? "" : "s"} created for ${period}; ${r.existing} already existed. Nothing was duplicated.`;
        })}>Generate invoices (Demo)</button>
        {summary.data && <p className="text-sm" role="status">{period}: {Object.keys(summary.data.counts).length === 0 ? "no invoices yet" : Object.entries(summary.data.counts).map(([k, v]) => `${v} ${k}`).join(", ")}{summary.data.totalPaise > 0 ? ` · ${inr(summary.data.totalPaise)} in total` : ""}</p>}
      </div>
      {message && <p role={message.ok ? "status" : "alert"} className={message.ok ? "" : "err"}>{message.ok ? "✔" : "✖"} {message.text}</p>}
    </section>
  );
}
