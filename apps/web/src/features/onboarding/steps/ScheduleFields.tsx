import { useMemo } from "react";
import { addDays, previewSchedule, type CalendarEntryLite, type PreviewDay } from "@rasta/shared";
import { Check, Field, WeekdayChips, longDate, shortDate, to12, weekdayShort, type Errors } from "../ui";
import type { OnboardingInfo } from "../types";

export interface ScheduleValue {
  weekdays: number[];
  outboundTime: string;
  returnEnabled: boolean;
  returnTime: string;
  startDate: string;
  endDate: string | null;
}

interface Props {
  variant: "school" | "work";
  value: ScheduleValue;
  onChange: (patch: Partial<ScheduleValue>) => void;
  errors: Errors;
  info: OnboardingInfo;
  calendar: CalendarEntryLite[];
  /** Work with fixed days: the days come from the shift step, so the chips are not shown. */
  fixedWeekdays?: number[];
  returnNextDay?: boolean;
  rosterPending?: boolean;
  outboundLabel: string;
  returnLabel: string;
}

/** Weekday chips, times, dates and the 7-day preview that explains every day without a trip. */
export function ScheduleFields({ variant, value, onChange, errors, info, calendar, fixedWeekdays, returnNextDay, rosterPending, outboundLabel, returnLabel }: Props) {
  const tomorrow = addDays(info.today, 1);
  const days = useMemo(
    () =>
      previewSchedule({
        variant,
        weekdays: fixedWeekdays ?? value.weekdays,
        outbound: value.outboundTime || null,
        ret: value.returnEnabled && value.returnTime ? value.returnTime : null,
        startDate: value.startDate || tomorrow,
        endDate: value.endDate,
        windowMinutes: info.pricing.pickupWindowMinutes,
        today: info.today,
        calendar,
        ...(returnNextDay ? { returnNextDay } : {}),
        ...(rosterPending ? { rosterPending } : {}),
      }),
    [variant, fixedWeekdays, value, info, calendar, returnNextDay, rosterPending, tomorrow],
  );

  return (
    <>
      {!fixedWeekdays && <WeekdayChips legend="Travel days" value={value.weekdays} onChange={(weekdays) => onChange({ weekdays })} error={errors.weekdays} />}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, alignItems: "start" }}>
        <Field label={`${outboundLabel} pickup time`} error={errors.outboundTime} hint={`Window: ${info.pricing.pickupWindowMinutes} minutes`}>
          <input className="input" type="time" value={value.outboundTime} onChange={(e) => onChange({ outboundTime: e.target.value })} aria-invalid={!!errors.outboundTime} />
        </Field>
        <Field label={`${returnLabel} pickup time`} error={errors.returnTime} hint={returnNextDay ? "Next morning, after the shift" : undefined}>
          <input className="input" type="time" value={value.returnTime} disabled={!value.returnEnabled} onChange={(e) => onChange({ returnTime: e.target.value })} aria-invalid={!!errors.returnTime} />
        </Field>
      </div>
      <Check checked={value.returnEnabled} onChange={(returnEnabled) => onChange({ returnEnabled })}>Include the return trip</Check>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <Field label="Start date" error={errors.startDate} hint="Trips are planned the night before">
          <input className="input" type="date" min={tomorrow} value={value.startDate} onChange={(e) => onChange({ startDate: e.target.value })} aria-invalid={!!errors.startDate} />
        </Field>
        <Field label="End date" error={errors.endDate}>
          <input className="input" type="date" min={value.startDate || tomorrow} disabled={value.endDate === null} value={value.endDate ?? ""} onChange={(e) => onChange({ endDate: e.target.value })} aria-invalid={!!errors.endDate} />
        </Field>
      </div>
      <Check checked={value.endDate === null} onChange={(open) => onChange({ endDate: open ? null : value.startDate || tomorrow })}>
        {variant === "school" ? "Until the end of the term" : "No end date"}
      </Check>

      <Preview days={days} outboundLabel={outboundLabel} returnLabel={returnLabel} />
    </>
  );
}

export function Preview({ days, outboundLabel, returnLabel }: { days: PreviewDay[]; outboundLabel: string; returnLabel: string }) {
  return (
    <section className="card" aria-label="Your next 7 days">
      <h2>Your next 7 days</h2>
      <div>
        {days.map((d) => (
          <div key={d.date} className={`pv${d.trips.length === 0 ? " off" : ""}`}>
            <div className="d">
              {weekdayShort(d.date)}
              <br />
              <small>{shortDate(d.date)}</small>
            </div>
            <div aria-label={longDate(d.date)}>
              {d.trips.length > 0
                ? d.trips.map((t) => (
                    <p key={t.direction}>
                      ✔ {to12(t.windowStart)} to {to12(t.windowEnd)} · {t.direction === "outbound" ? outboundLabel : returnLabel}
                      {t.note && <><br /><small>{t.note}</small></>}
                    </p>
                  ))
                : <p>○ {d.reason?.text}</p>}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
