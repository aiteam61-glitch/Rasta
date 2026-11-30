import type { ReactNode } from "react";
import type { ZodType } from "zod";
import { ApiError } from "../../api";

export type Errors = Record<string, string>;

/** Map zod issues (or server error details) to a path-keyed message map, keeping the first message per field. */
export function issuesToErrors(issues: { path: PropertyKey[] | string; message: string }[]): Errors {
  const out: Errors = {};
  for (const i of issues) {
    const key = Array.isArray(i.path) ? i.path.map(String).join(".") : i.path;
    if (!(key in out)) out[key] = i.message;
  }
  return out;
}

export function validate<T>(schema: ZodType<T>, value: unknown): { ok: true; data: T } | { ok: false; errors: Errors } {
  const r = schema.safeParse(value);
  return r.success ? { ok: true, data: r.data } : { ok: false, errors: issuesToErrors(r.error.issues) };
}

export const errorsFromApi = (e: ApiError): Errors => issuesToErrors(e.details);

export function Field({ label, error, hint, children }: { label: string; error?: string | undefined; hint?: string | undefined; children: ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
      {error && <span className="err" role="alert">✖ {error}</span>}
    </label>
  );
}

export function Group({ legend, error, children }: { legend: string; error?: string | undefined; children: ReactNode }) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      {children}
      {error && <span className="err" role="alert">✖ {error}</span>}
    </fieldset>
  );
}

/** A selectable card in the style of the plan cards in the mockups. Radio input keeps it keyboard accessible. */
export function Choice({ name, selected, onSelect, title, children, right }: { name: string; selected: boolean; onSelect: () => void; title: string; children?: ReactNode; right?: ReactNode }) {
  return (
    <label className={`card opt${selected ? " sel" : ""}`} style={{ position: "relative" }}>
      <input type="radio" name={name} checked={selected} onChange={onSelect} />
      <div className="row between">
        <h2>{title}</h2>
        {right}
      </div>
      {children}
    </label>
  );
}

export function Check({ checked, onChange, children, error }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; error?: string | undefined }) {
  return (
    <div>
      <label className="check">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span>{children}</span>
      </label>
      {error && <span className="err" role="alert">✖ {error}</span>}
    </div>
  );
}

export const WEEKDAYS = [
  { n: 1, short: "Mon", long: "Monday" },
  { n: 2, short: "Tue", long: "Tuesday" },
  { n: 3, short: "Wed", long: "Wednesday" },
  { n: 4, short: "Thu", long: "Thursday" },
  { n: 5, short: "Fri", long: "Friday" },
  { n: 6, short: "Sat", long: "Saturday" },
  { n: 7, short: "Sun", long: "Sunday" },
];

export function WeekdayChips({ value, onChange, legend, error }: { value: number[]; onChange: (v: number[]) => void; legend: string; error?: string | undefined }) {
  return (
    <Group legend={legend} error={error}>
      <div className="chips">
        {WEEKDAYS.map((d) => (
          <button
            key={d.n}
            type="button"
            className="day-chip"
            aria-pressed={value.includes(d.n)}
            aria-label={d.long}
            onClick={() => onChange(value.includes(d.n) ? value.filter((x) => x !== d.n) : [...value, d.n].sort())}
          >
            {d.short}
          </button>
        ))}
      </div>
    </Group>
  );
}

const fmt = (date: string, opts: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { ...opts, timeZone: "UTC" });
export const longDate = (d: string) => fmt(d, { weekday: "long", day: "numeric", month: "long" });
export const shortDate = (d: string) => fmt(d, { day: "numeric", month: "short" });
export const weekdayShort = (d: string) => fmt(d, { weekday: "short" });
export const to12 = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
export const rupees = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
