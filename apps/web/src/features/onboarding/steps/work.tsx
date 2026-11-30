import { useState } from "react";
import {
  LOCALITY_OPTIONS, SHIFT_DEFAULT_TIMES, SHIFT_TYPES, addDays, employerStepSchema, shiftStepSchema, workAboutSchema, workScheduleSchema,
  type CalendarEntryLite, type EmployerStep, type OrganisationResult, type ShiftStep, type ShiftType, type WorkAbout, type WorkSchedule,
} from "@rasta/shared";
import { useApi } from "../../../api";
import { DemoBadge } from "../../../components/DemoBadge";
import { StepFrame } from "../Frame";
import { OrgPicker, useOrganisation } from "../OrgPicker";
import { saved, type StepCtx } from "../types";
import { Check, Choice, Field, Group, WEEKDAYS, WeekdayChips, errorsFromApi, validate, type Errors } from "../ui";
import { ScheduleFields, type ScheduleValue } from "./ScheduleFields";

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

// ---- Step 1: about you -----------------------------------------------------------------------------------------

export function WorkAboutStep({ ctx }: { ctx: StepCtx }) {
  const prior = saved<WorkAbout>(ctx.draft, 1);
  const [name, setName] = useState(prior?.name ?? (ctx.user.name === "New rider" ? "" : ctx.user.name));
  const [age, setAge] = useState(prior ? String(prior.age) : "");
  const [locality, setLocality] = useState<string>(prior?.locality ?? "");
  const { busy, errors, error, submit } = useSubmit(ctx, 1);

  const onSubmit = () => {
    const payload = { name, age: age === "" ? NaN : Number(age), locality };
    void submit(payload, validate(workAboutSchema, payload));
  };

  return (
    <StepFrame step={1} total={6} title="About you" subtitle="You must be 18 or older to hold an account." error={error} busy={busy} primaryLabel="Continue" onPrimary={onSubmit} onBack={ctx.back}>
      <section className="card">
        <Field label="Your name" error={errors.name}><input className="input" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!errors.name} /></Field>
        <Field label="Your age" error={errors.age}><input className="input" inputMode="numeric" value={age} onChange={(e) => setAge(e.target.value.replace(/\D/g, "").slice(0, 2))} aria-invalid={!!errors.age} /></Field>
        <Field label="Your locality" error={errors.locality}>
          <select className="select" value={locality} onChange={(e) => setLocality(e.target.value)} aria-invalid={!!errors.locality}>
            <option value="">Choose…</option>
            {LOCALITY_OPTIONS.map((l) => <option key={l}>{l}</option>)}
          </select>
        </Field>
      </section>
    </StepFrame>
  );
}

// ---- Step 3: employer and work site ---------------------------------------------------------------------------------

export function EmployerStepScreen({ ctx }: { ctx: StepCtx }) {
  const prior = saved<EmployerStep>(ctx.draft, 3);
  const [via, setVia] = useState<"list" | "code">(prior?.via ?? "list");
  const [picked, setPicked] = useState<OrganisationResult | null | undefined>(undefined);
  const savedOrg = useOrganisation(prior?.organisationId);
  const org = picked === undefined ? savedOrg : picked;
  const { busy, errors, error, submit } = useSubmit(ctx, 3);

  const onSubmit = () => {
    const payload = { organisationId: org?.id ?? "", via };
    void submit(payload, validate(employerStepSchema, payload));
  };

  return (
    <StepFrame step={3} total={6} title="Your employer" subtitle="Your work location is filled in from the company." error={error} busy={busy} primaryLabel="Continue" onPrimary={onSubmit} onBack={ctx.back}>
      <Group legend="How do you want to find your employer?">
        <div className="chips">
          <button type="button" className="day-chip" aria-pressed={via === "list"} onClick={() => { setVia("list"); setPicked(null); }}>Search the list</button>
          <button type="button" className="day-chip" aria-pressed={via === "code"} onClick={() => { setVia("code"); setPicked(null); }}>I have an HR code</button>
        </div>
      </Group>
      {via === "list" ? (
        <OrgPicker key="list" type="company" value={org} onChange={setPicked} label="Company" placeholder="Search for your company" error={errors.organisationId} notListedReason="employer_not_listed" />
      ) : (
        <OrgPicker key="code" type="company" value={org} onChange={setPicked} label="Code from your HR team" placeholder="Enter your code" error={errors.organisationId} notListedReason="employer_not_listed" demoHint={ctx.info.demo ? `Demo code for the seeded company: ${ctx.info.demo.hrCode}` : undefined} />
      )}
    </StepFrame>
  );
}

// ---- Step 4: shift pattern ------------------------------------------------------------------------------------------------

export function ShiftStepScreen({ ctx }: { ctx: StepCtx }) {
  const prior = saved<ShiftStep>(ctx.draft, 4);
  const [source, setSource] = useState<"fixed" | "hr_roster">(prior?.scheduleSource ?? "fixed");
  const [shift, setShift] = useState<ShiftType>(prior?.shiftType ?? "day");
  const [weekdays, setWeekdays] = useState<number[]>(prior?.weekdays?.length ? prior.weekdays : [1, 2, 3, 4, 5]);
  const { busy, errors, error, submit } = useSubmit(ctx, 4);
  const offDays = WEEKDAYS.filter((d) => !weekdays.includes(d.n)).map((d) => d.short).join(", ");

  const onSubmit = () => {
    const payload = { scheduleSource: source, shiftType: shift, weekdays: source === "fixed" ? weekdays : [] };
    void submit(payload, validate(shiftStepSchema, payload));
  };

  return (
    <StepFrame step={4} total={6} title="Your shift pattern" subtitle="This decides which trips are created. Off days and holidays create no trips." error={error} busy={busy} primaryLabel="Continue" onPrimary={onSubmit} onBack={ctx.back}>
      <Group legend="Where does your schedule come from?" error={errors.scheduleSource}>
        <Choice name="source" selected={source === "fixed"} onSelect={() => setSource("fixed")} title="Fixed days"><small>The same days every week. You choose them.</small></Choice>
        <Choice name="source" selected={source === "hr_roster"} onSelect={() => setSource("hr_roster")} title="My roster comes from HR"><small>Trips follow your employer's roster. No trips are created until HR uploads it, and the preview will say so.</small></Choice>
      </Group>
      <Group legend="Which shift do you work?" error={errors.shiftType}>
        {SHIFT_TYPES.map((s) => (
          <Choice key={s} name="shift" selected={shift === s} onSelect={() => setShift(s)} title={SHIFT_DEFAULT_TIMES[s].label}>
            {s === "night" && <small>Night trips get an optional safety contact in the next step.</small>}
          </Choice>
        ))}
      </Group>
      {source === "fixed" && (
        <>
          <WeekdayChips legend="Working days" value={weekdays} onChange={setWeekdays} error={errors.weekdays} />
          <p className="hint">{offDays ? `Weekly off: ${offDays}` : "No weekly off"}</p>
        </>
      )}
    </StepFrame>
  );
}

// ---- Step 5: schedule, ride type and safety contact --------------------------------------------------------------------------

const VEHICLES = [
  { id: "auto", label: "Auto" },
  { id: "van", label: "Van" },
  { id: "car", label: "Car (cab)" },
] as const;

export function WorkScheduleStep({ ctx }: { ctx: StepCtx }) {
  const employer = saved<EmployerStep>(ctx.draft, 3)!;
  const shift = saved<ShiftStep>(ctx.draft, 4)!;
  const prior = saved<WorkSchedule>(ctx.draft, 5);
  const times = SHIFT_DEFAULT_TIMES[shift.shiftType];
  const tomorrow = addDays(ctx.info.today, 1);
  const [value, setValue] = useState<ScheduleValue>({
    weekdays: shift.weekdays, outboundTime: prior?.outboundTime ?? times.outbound, returnEnabled: prior?.returnEnabled ?? true,
    returnTime: prior?.returnTime ?? times.ret, startDate: prior?.startDate ?? tomorrow, endDate: prior ? prior.endDate : null,
  });
  const [vehicle, setVehicle] = useState<"auto" | "van" | "car">(prior?.vehicle ?? "car");
  const [mode, setMode] = useState<"solo" | "pool">(prior?.mode ?? "solo");
  const [poolConsent, setPoolConsent] = useState(prior?.poolConsent ?? false);
  const [contactName, setContactName] = useState(prior?.safetyContact?.name ?? "");
  const [contactPhone, setContactPhone] = useState(prior?.safetyContact?.phone ?? "");
  const cal = useApi<{ entries: CalendarEntryLite[] }>(`/api/onboarding/organisations/${employer.organisationId}/calendar`);
  const { busy, errors, error, submit } = useSubmit(ctx, 5);
  const night = shift.shiftType === "night";

  const onSubmit = () => {
    const hasContact = contactName.trim() || contactPhone.trim();
    const payload = {
      outboundTime: value.outboundTime, returnEnabled: value.returnEnabled, returnTime: value.returnEnabled ? value.returnTime : undefined,
      startDate: value.startDate, endDate: value.endDate, vehicle, mode, poolConsent: mode === "pool" ? poolConsent : undefined,
      safetyContact: hasContact ? { name: contactName, phone: contactPhone } : undefined,
    };
    void submit(payload, validate(workScheduleSchema, payload));
  };

  return (
    <StepFrame step={5} total={6} title="Schedule and ride type" subtitle="Pickup and return times for your shift, then how you want to travel." error={error} busy={busy} primaryLabel="Continue to consent" onPrimary={onSubmit} onBack={ctx.back}>
      <ScheduleFields
        variant="work" value={value} onChange={(p) => setValue((v) => ({ ...v, ...p }))} errors={errors} info={ctx.info} calendar={cal.data?.entries ?? []}
        {...(shift.scheduleSource === "fixed" ? { fixedWeekdays: shift.weekdays } : { rosterPending: true })}
        {...(night ? { returnNextDay: true } : {})}
        outboundLabel="To work" returnLabel="Home from work"
      />
      <Group legend="Ride type" error={errors.vehicle}>
        <div className="chips">
          {VEHICLES.map((v) => <button key={v.id} type="button" className="day-chip" aria-pressed={vehicle === v.id} onClick={() => setVehicle(v.id)}>{v.label}</button>)}
        </div>
        <Choice name="mode" selected={mode === "solo"} onSelect={() => setMode("solo")} title="Solo"><small>Just you in the vehicle. The premium tier.</small></Choice>
        <Choice name="mode" selected={mode === "pool"} onSelect={() => setMode("pool")} title="Shared (pool)"><small>Cheaper. Matches only colleagues from the same office.</small></Choice>
      </Group>
      {mode === "pool" && <Check checked={poolConsent} onChange={setPoolConsent} error={errors.poolConsent}>I agree to share the vehicle with colleagues from my office, within time and detour limits.</Check>}

      <section className="card">
        <h2>Safety contact {night ? "(recommended for night trips)" : "(optional)"}</h2>
        <p className="hint">A person you trust who can follow your trip. <DemoBadge />No message is sent in this prototype; the expiring trip link arrives with live tracking.</p>
        <Field label="Name" error={errors["safetyContact.name"]}><input className="input" value={contactName} onChange={(e) => setContactName(e.target.value)} aria-invalid={!!errors["safetyContact.name"]} /></Field>
        <Field label="Mobile number" error={errors["safetyContact.phone"]}><input className="input" inputMode="tel" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} aria-invalid={!!errors["safetyContact.phone"]} /></Field>
      </section>
    </StepFrame>
  );
}
