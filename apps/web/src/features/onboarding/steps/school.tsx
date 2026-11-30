import { useState } from "react";
import {
  GUARDIAN_RELATIONS, HANDOVER_RULES, HANDOVER_RULE_LABELS, LOCALITY_OPTIONS, PARENT_RELATIONS, SELF_DROP_MIN_AGE, addDays,
  guardiansStepSchema, schoolAboutSchema, schoolScheduleSchema, schoolServiceSchema,
  type CalendarEntryLite, type GuardiansStep, type HandoverRule, type OrganisationResult, type QuoteOption, type SchoolAbout, type SchoolSchedule, type SchoolService,
} from "@rasta/shared";
import { useApi } from "../../../api";
import { DemoBadge } from "../../../components/DemoBadge";
import { SkeletonText } from "../../../components/ui";
import { StepFrame } from "../Frame";
import { OrgPicker, useOrganisation } from "../OrgPicker";
import { saved, type StepCtx } from "../types";
import { Check, Choice, Field, Group, errorsFromApi, rupees, validate, type Errors } from "../ui";
import { ScheduleFields, type ScheduleValue } from "./ScheduleFields";

/** Runs client validation, then the server save. Returns field errors or a screen error without leaving the step. */
function useSubmit(ctx: StepCtx, step: number) {
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState<string | null>(null);
  const submit = async (payload: unknown, check: { ok: true } | { ok: false; errors: Errors }) => {
    setError(null);
    if (!check.ok) return void setErrors(check.errors);
    setErrors({});
    setBusy(true);
    const r = await ctx.save(step, payload);
    setBusy(false);
    if (!r.ok) {
      setErrors(errorsFromApi(r.error));
      setError(r.error.message);
    }
  };
  return { busy, errors, error, submit };
}

// ---- Step 1: about you and your child ----------------------------------------------------------------------

export function SchoolAboutStep({ ctx }: { ctx: StepCtx }) {
  const prior = saved<SchoolAbout>(ctx.draft, 1);
  const [parentName, setParentName] = useState(prior?.parentName ?? (ctx.user.name === "New rider" ? "" : ctx.user.name));
  const [relation, setRelation] = useState<string>(prior?.relation ?? "");
  const [locality, setLocality] = useState<string>(prior?.locality ?? "");
  const [childName, setChildName] = useState(prior?.child.name ?? "");
  const [age, setAge] = useState(prior ? String(prior.child.age) : "");
  const [grade, setGrade] = useState(prior ? String(prior.child.grade) : "");
  const [section, setSection] = useState(prior?.child.section ?? "");
  // undefined means "use the school saved earlier"; null means the user pressed Change.
  const [pickedSchool, setPickedSchool] = useState<OrganisationResult | null | undefined>(undefined);
  const savedSchool = useOrganisation(prior?.child.schoolId);
  const shownSchool = pickedSchool === undefined ? savedSchool : pickedSchool;
  const { busy, errors, error, submit } = useSubmit(ctx, 1);

  const onSubmit = () => {
    const payload = { parentName, relation, locality, child: { name: childName, age: age === "" ? NaN : Number(age), grade: grade === "" ? NaN : Number(grade), section: section.trim() || undefined, schoolId: shownSchool?.id ?? "" } };
    void submit(payload, validate(schoolAboutSchema, payload));
  };

  return (
    <StepFrame step={1} total={6} title="About you and your child" subtitle="A child never gets their own account. You manage everything." error={error} busy={busy} primaryLabel="Continue" onPrimary={onSubmit} onBack={ctx.back}>
      <section className="card">
        <h2>You</h2>
        <Field label="Your name" error={errors.parentName}><input className="input" autoComplete="name" value={parentName} onChange={(e) => setParentName(e.target.value)} aria-invalid={!!errors.parentName} /></Field>
        <Field label="Your relation to the child" error={errors.relation}>
          <select className="select" value={relation} onChange={(e) => setRelation(e.target.value)} aria-invalid={!!errors.relation}>
            <option value="">Choose…</option>
            {PARENT_RELATIONS.map((r) => <option key={r}>{r}</option>)}
          </select>
        </Field>
        <Field label="Your locality" error={errors.locality}>
          <select className="select" value={locality} onChange={(e) => setLocality(e.target.value)} aria-invalid={!!errors.locality}>
            <option value="">Choose…</option>
            {LOCALITY_OPTIONS.map((l) => <option key={l}>{l}</option>)}
          </select>
        </Field>
      </section>
      <section className="card">
        <h2>Your child</h2>
        <Field label="Child's name" error={errors["child.name"]}><input className="input" value={childName} onChange={(e) => setChildName(e.target.value)} aria-invalid={!!errors["child.name"]} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
          <Field label="Age" error={errors["child.age"]}><input className="input" inputMode="numeric" value={age} onChange={(e) => setAge(e.target.value.replace(/\D/g, "").slice(0, 2))} aria-invalid={!!errors["child.age"]} /></Field>
          <Field label="Grade" error={errors["child.grade"]}>
            <select className="select" value={grade} onChange={(e) => setGrade(e.target.value)} aria-invalid={!!errors["child.grade"]}>
              <option value="">–</option>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((g) => <option key={g}>{g}</option>)}
            </select>
          </Field>
          <Field label="Section" hint="Optional"><input className="input" maxLength={3} value={section} onChange={(e) => setSection(e.target.value)} /></Field>
        </div>
        <OrgPicker type="school" value={shownSchool} onChange={setPickedSchool} label="School" placeholder="Search for your child's school" error={errors["child.schoolId"]} notListedReason="school_not_listed" />
      </section>
    </StepFrame>
  );
}

// ---- Step 3: guardians and the handover rule ----------------------------------------------------------------------

interface GuardianRow { name: string; relation: string; phone: string; authorisedHandover: boolean }

export function GuardiansStepScreen({ ctx }: { ctx: StepCtx }) {
  const about = saved<SchoolAbout>(ctx.draft, 1)!;
  const prior = saved<GuardiansStep>(ctx.draft, 3);
  const [rows, setRows] = useState<GuardianRow[]>(prior?.guardians.map((g) => ({ ...g })) ?? []);
  const [rule, setRule] = useState<HandoverRule>(prior?.handoverRule ?? "code_required");
  const [selfDropConsent, setSelfDropConsent] = useState(prior?.selfDropConsent ?? false);
  const { busy, errors, error, submit } = useSubmit(ctx, 3);
  const childFirst = about.child.name.split(" ")[0];
  const canSelfDrop = about.child.age >= SELF_DROP_MIN_AGE;

  const update = (i: number, patch: Partial<GuardianRow>) => setRows((r) => r.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  const onSubmit = () => {
    const payload = { guardians: rows, handoverRule: rule, selfDropConsent: rule === "self_drop" ? selfDropConsent : undefined };
    const check = validate(guardiansStepSchema, payload);
    if (check.ok && rule === "self_drop" && !selfDropConsent) return void submit(payload, { ok: false, errors: { selfDropConsent: "Tick the box to allow self-drop" } });
    void submit(payload, check);
  };

  return (
    <StepFrame step={3} total={6} title="Who can receive your child" subtitle={`These adults can receive ${childFirst} at home, in the order you list them.`} error={error} busy={busy} primaryLabel="Continue" onPrimary={onSubmit} onBack={ctx.back}>
      <section className="card">
        <h2>Guardians, in priority order</h2>
        <div className="row between"><div><p><strong>1. {about.parentName}</strong> (you)</p><small>{about.relation} · receives the code on your phone</small></div><span className="chip ok">✔ Always included</span></div>
        {rows.map((g, i) => (
          <div key={i} className="card" style={{ background: "var(--bg)" }}>
            <div className="row between"><h2>{i + 2}. Guardian</h2><button type="button" className="link-btn" onClick={() => setRows((r) => r.filter((_, j) => j !== i))}>Remove</button></div>
            <Field label="Name" error={errors[`guardians.${i}.name`]}><input className="input" value={g.name} onChange={(e) => update(i, { name: e.target.value })} aria-invalid={!!errors[`guardians.${i}.name`]} /></Field>
            <Field label="Relation" error={errors[`guardians.${i}.relation`]}>
              <select className="select" value={g.relation} onChange={(e) => update(i, { relation: e.target.value })} aria-invalid={!!errors[`guardians.${i}.relation`]}>
                <option value="">Choose…</option>
                {GUARDIAN_RELATIONS.map((r) => <option key={r}>{r}</option>)}
              </select>
            </Field>
            <Field label="Mobile number" error={errors[`guardians.${i}.phone`]} hint="The code arrives by SMS (Demo: shown on screen)"><input className="input" inputMode="tel" value={g.phone} onChange={(e) => update(i, { phone: e.target.value })} aria-invalid={!!errors[`guardians.${i}.phone`]} /></Field>
            <Check checked={g.authorisedHandover} onChange={(v) => update(i, { authorisedHandover: v })}>Allowed to receive {childFirst} at home</Check>
          </div>
        ))}
        {errors.guardians && <span className="err" role="alert">⚠ {errors.guardians}</span>}
        {rows.length < 4 && <button type="button" className="link-btn" onClick={() => setRows((r) => [...r, { name: "", relation: "", phone: "", authorisedHandover: true }])}>+ Add a guardian</button>}
      </section>

      <Group legend="Handover rule at home" error={errors.handoverRule}>
        {HANDOVER_RULES.map((r) => {
          const disabled = r === "self_drop" && !canSelfDrop;
          return (
            <Choice key={r} name="handover" selected={rule === r} onSelect={() => !disabled && setRule(r)} title={HANDOVER_RULE_LABELS[r].title} right={disabled ? <span className="chip grey">Age {SELF_DROP_MIN_AGE}+</span> : undefined}>
              <small>{HANDOVER_RULE_LABELS[r].body}</small>
            </Choice>
          );
        })}
      </Group>
      {rule === "self_drop" && (
        <Check checked={selfDropConsent} onChange={setSelfDropConsent} error={errors.selfDropConsent ?? errors.handoverRule}>I allow {childFirst} to come home without an adult at the door. I get an instant alert on every drop. This consent is logged.</Check>
      )}
      <p className="hint">The child never holds or says a code. <DemoBadge />The code shows in a simulated SMS panel. The age limit is a proposal that needs school and legal review.</p>
    </StepFrame>
  );
}

// ---- Step 4: schedule ------------------------------------------------------------------------------------------------

export function SchoolScheduleStep({ ctx }: { ctx: StepCtx }) {
  const about = saved<SchoolAbout>(ctx.draft, 1)!;
  const prior = saved<SchoolSchedule>(ctx.draft, 4);
  const tomorrow = addDays(ctx.info.today, 1);
  const [value, setValue] = useState<ScheduleValue>({
    weekdays: prior?.weekdays ?? [1, 2, 3, 4, 5], outboundTime: prior?.outboundTime ?? "07:30", returnEnabled: prior?.returnEnabled ?? true,
    returnTime: prior?.returnTime ?? "15:30", startDate: prior?.startDate ?? tomorrow, endDate: prior ? prior.endDate : null,
  });
  const cal = useApi<{ entries: CalendarEntryLite[] }>(`/api/onboarding/organisations/${about.child.schoolId}/calendar`);
  const { busy, errors, error, submit } = useSubmit(ctx, 4);

  const onSubmit = () => {
    const payload = { weekdays: value.weekdays, outboundTime: value.outboundTime, returnEnabled: value.returnEnabled, returnTime: value.returnEnabled ? value.returnTime : undefined, startDate: value.startDate, endDate: value.endDate };
    void submit(payload, validate(schoolScheduleSchema, payload));
  };

  return (
    <StepFrame step={4} total={6} title="Build the schedule" subtitle="The school calendar is applied automatically, so holidays create no trips." error={error} busy={busy} primaryLabel="Confirm days and times" onPrimary={onSubmit} onBack={ctx.back}>
      <ScheduleFields variant="school" value={value} onChange={(p) => setValue((v) => ({ ...v, ...p }))} errors={errors} info={ctx.info} calendar={cal.data?.entries ?? []} outboundLabel="To school" returnLabel="Home from school" />
    </StepFrame>
  );
}

// ---- Step 5: service and price ------------------------------------------------------------------------------------------

const VEHICLE_LABEL = { auto: "Auto", van: "Van", car: "Car" } as const;

export function SchoolServiceStep({ ctx }: { ctx: StepCtx }) {
  const prior = saved<SchoolService>(ctx.draft, 5);
  const quote = useApi<{ options: QuoteOption[]; selected: { vehicle: string; mode: string } | null }>("/api/onboarding/quote");
  const [pick, setPick] = useState<{ vehicle: "auto" | "van"; mode: "solo" | "pool" } | null>(prior ? { vehicle: prior.vehicle, mode: prior.mode } : null);
  const [poolConsent, setPoolConsent] = useState(prior?.poolConsent ?? false);
  const { busy, errors, error, submit } = useSubmit(ctx, 5);
  const options = quote.data?.options ?? [];
  const chosen = pick ? options.find((o) => o.vehicle === pick.vehicle && o.mode === pick.mode) : undefined;
  const maxMinutes = Math.max(1, ...options.map((o) => o.quote.rideMinutes));

  const onSubmit = () => {
    if (!pick) return void submit({}, { ok: false, errors: { vehicle: "Choose a ride type to continue" } });
    const payload = { vehicle: pick.vehicle, mode: pick.mode, poolConsent: pick.mode === "pool" ? poolConsent : undefined };
    void submit(payload, validate(schoolServiceSchema, payload));
  };

  return (
    <StepFrame step={5} total={6} title="Pick how your child travels" subtitle={<>One fixed price a month, no surge. <DemoBadge>Sample prices</DemoBadge></>} error={error ?? (quote.error?.message ?? null)} busy={busy} primaryLabel="Continue to consent" primaryDisabled={quote.loading || !!quote.error} onPrimary={onSubmit} onBack={ctx.back}>
      {quote.loading && <div role="status"><span className="sr-only">Working out your prices</span><SkeletonText lines={3} /></div>}
      <Group legend="Vehicle and ride type" error={errors.vehicle}>
        {options.map((o) => {
          const selected = pick?.vehicle === o.vehicle && pick?.mode === o.mode;
          return (
            <Choice key={`${o.vehicle}-${o.mode}`} name="plan" selected={selected} onSelect={() => setPick({ vehicle: o.vehicle as "auto" | "van", mode: o.mode })} title={`${VEHICLE_LABEL[o.vehicle]}, ${o.mode === "solo" ? "solo" : "shared (pool)"}`} right={<b>{rupees(o.quote.basePaise)}</b>}>
              <small>About {rupees(o.quote.perDayPaise)} a travel day. {o.quote.rideMinutes} min ride. {o.quote.tripsPerMonth} trips a month.</small>
              <div className="meter" aria-hidden="true"><i style={{ width: `${(o.quote.rideMinutes / maxMinutes) * 100}%` }} /></div>
              {o.mode === "pool" && <span className="chip ok" style={{ justifySelf: "start" }}>Cheaper: shared with approved riders</span>}
            </Choice>
          );
        })}
      </Group>
      {pick?.mode === "pool" && (
        <Check checked={poolConsent} onChange={setPoolConsent} error={errors.poolConsent}>I agree that my child may share the vehicle with other approved riders on this route, within time and detour limits.</Check>
      )}
      {chosen && <PriceLines quote={chosen.quote} />}
    </StepFrame>
  );
}

export function PriceLines({ quote }: { quote: QuoteOption["quote"] }) {
  return (
    <section className="card" aria-label="Price with tax">
      <h2>Your monthly price <DemoBadge>Sample</DemoBadge></h2>
      <div className="row between"><span>Monthly price</span><b>{rupees(quote.basePaise)}</b></div>
      <div className="row between"><span>{quote.taxLabel}, {quote.taxPercent}%</span><b>{rupees(quote.taxPaise)}</b></div>
      <div className="row between" style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}><span>Total a month</span><b>{rupees(quote.totalPaise)}</b></div>
      <small>{quote.assumptions.join(" · ")}</small>
    </section>
  );
}

