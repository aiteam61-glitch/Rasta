import { useState } from "react";
import {
  HANDOVER_RULE_LABELS, confirmSchema,
  type EmployerStep, type GuardiansStep, type PlacePick, type QuoteOption, type SchoolAbout, type SchoolSchedule, type ShiftStep, type WorkAbout, type WorkSchedule,
} from "@rasta/shared";
import { api, ApiError, useApi } from "../../../api";
import { DemoBadge } from "../../../components/DemoBadge";
import { StepFrame } from "../Frame";
import { OrgSummaryName } from "../OrgPicker";
import { saved, type StepCtx } from "../types";
import { Check, WEEKDAYS, issuesToErrors, longDate, rupees, to12, type Errors } from "../ui";
import { PriceLines } from "./school";

const VEHICLE = { auto: "Auto", van: "Van", car: "Car (cab)" } as const;

/** Step 6 on both paths: review, consent, then a simulated payment that creates the subscription. */
export function ConsentPayStep({ ctx }: { ctx: StepCtx }) {
  const { draft, info } = ctx;
  const school = draft.path === "school";
  const quote = useApi<{ options: QuoteOption[]; selected: { vehicle: "auto" | "van" | "car"; mode: "solo" | "pool" } | null }>("/api/onboarding/quote");
  const [tracking, setTracking] = useState(false);
  const [data, setData] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const chosen = quote.data?.selected ? quote.data.options.find((o) => o.vehicle === quote.data!.selected!.vehicle && o.mode === quote.data!.selected!.mode) : undefined;
  const place = saved<{ place: PlacePick }>(draft, 2)?.place;

  // Summary facts, from the saved steps.
  const lines: [string, string][] = [];
  if (school) {
    const a = saved<SchoolAbout>(draft, 1)!;
    const g = saved<GuardiansStep>(draft, 3)!;
    const s = saved<SchoolSchedule>(draft, 4)!;
    lines.push(["Child", `${a.child.name}, age ${a.child.age}, grade ${a.child.grade}`]);
    lines.push(["Guardians", [a.parentName, ...g.guardians.map((x) => x.name)].join(", ")]);
    lines.push(["Handover at home", HANDOVER_RULE_LABELS[g.handoverRule].title]);
    lines.push(["Days", s.weekdays.map((d) => WEEKDAYS[d - 1]!.short).join(", ")]);
    lines.push(["Times", `Pickup ${to12(s.outboundTime)}${s.returnEnabled && s.returnTime ? `, return ${to12(s.returnTime)}` : ", no return trip"}`]);
    lines.push(["Starts", s.startDate ? longDate(s.startDate) : ""]);
  } else {
    const a = saved<WorkAbout>(draft, 1)!;
    const sh = saved<ShiftStep>(draft, 4)!;
    const w = saved<WorkSchedule>(draft, 5)!;
    lines.push(["You", `${a.name}, age ${a.age}`]);
    lines.push(["Shift", `${sh.shiftType} shift, ${sh.scheduleSource === "hr_roster" ? "roster from HR (no trips until it arrives)" : sh.weekdays.map((d) => WEEKDAYS[d - 1]!.short).join(", ")}`]);
    lines.push(["Times", `Pickup ${to12(w.outboundTime)}${w.returnEnabled && w.returnTime ? `, return ${to12(w.returnTime)}` : ", no return trip"}`]);
    if (w.safetyContact) lines.push(["Safety contact", w.safetyContact.name]);
    lines.push(["Starts", longDate(w.startDate)]);
  }
  if (place) lines.unshift(["Pickup", `${place.label}${place.gateNote ? ` (${place.gateNote})` : ""}`]);
  if (chosen) lines.push(["Ride", `${VEHICLE[chosen.vehicle]}, ${chosen.mode === "solo" ? "solo" : "shared (pool)"}`]);

  async function onPrimary() {
    const payload = { trackingConsent: tracking, dataConsent: data, payment: { method: "demo" } };
    const check = confirmSchema.safeParse(payload);
    setError(null);
    if (!check.success) return void setErrors(issuesToErrors(check.error.issues));
    setErrors({});
    setBusy(true);
    try {
      await api("/api/onboarding/confirm", { method: "POST", body: check.data });
      ctx.done();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong. Nothing was charged. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <StepFrame
      step={6} total={6} title="Review, consent and pay" subtitle="Check everything, agree to tracking, then start your plan."
      error={error ?? quote.error?.message ?? null} busy={busy} primaryDisabled={!chosen}
      primaryLabel={chosen ? `Pay ${rupees(chosen.quote.totalPaise)} (Demo) and start my plan` : "Working out your price…"}
      onPrimary={onPrimary} onBack={ctx.back}
    >
      <section className="card">
        <h2>Your plan</h2>
        {draft.path === "work" && <OrgSummaryName id={saved<EmployerStep>(draft, 3)?.organisationId} />}
        {lines.map(([k, v]) => (
          <div key={k} className="row between" style={{ alignItems: "flex-start" }}><small style={{ minWidth: 96 }}>{k}</small><span style={{ textAlign: "right" }}>{v}</span></div>
        ))}
      </section>

      {chosen && <PriceLines quote={chosen.quote} />}

      <section className="card">
        <h2>Policy</h2>
        <small>One fixed price a month, no surge. Skip at least {info.pricing.skipCutoffHours} hours before pickup and you earn a trip credit on your next invoice; later skips earn none. Prices here are estimates, not a final quote.</small>
      </section>

      <section className="card">
        <h2>Consent</h2>
        <Check checked={tracking} onChange={setTracking} error={errors.trackingConsent}>
          I agree to location tracking <strong>during active trips only</strong>. Only {school ? "me, the guardians I listed" : "me and my safety contact"} and operations can see it.
        </Check>
        <Check checked={data} onChange={setData} error={errors.dataConsent}>I agree to the use of my details to run this service (alerts, safety and billing).</Check>
        <small>Recorded with the consent version and time.</small>
      </section>

      <section className="card" style={{ background: "var(--amber-t)", borderColor: "var(--amber)" }}>
        <h2><DemoBadge>Demo payment</DemoBadge></h2>
        <p>No real money moves and no card details are collected. Tapping the button below records a simulated successful payment.</p>
      </section>
    </StepFrame>
  );
}
