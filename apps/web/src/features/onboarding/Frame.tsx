import type { FormEvent, ReactNode } from "react";
import { Button, Card } from "../../components/ui";

interface Props {
  step: number;
  total: number;
  title: string;
  subtitle?: ReactNode;
  /** Message for the whole screen, such as a server error. Field errors sit beside their fields. */
  error?: string | null;
  busy?: boolean;
  primaryLabel: string;
  primaryDisabled?: boolean;
  onPrimary: () => void;
  onBack?: () => void;
  children: ReactNode;
}

/** One screen of the wizard: "Step X of Y", the title, the fields, exactly one main button and a clear way back. */
export function StepFrame({ step, total, title, subtitle, error, busy, primaryLabel, primaryDisabled, onPrimary, onBack, children }: Props) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy && !primaryDisabled) onPrimary();
  };
  return (
    <>
      <div className="bar">
        <small aria-live="polite">Step {step} of {total}</small>
        <div className="meter" style={{ marginTop: 6 }} role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={step} aria-label={`Step ${step} of ${total}`}>
          <i style={{ width: `${(step / total) * 100}%` }} />
        </div>
      </div>
      <form className="rider-main" onSubmit={submit} noValidate>
        <div style={{ display: "grid", gap: 4 }}>
          <h1>{title}</h1>
          {subtitle && <p className="mute">{subtitle}</p>}
        </div>
        {error && <Card variant="notice" role="alert"><p>⚠ {error}</p></Card>}
        {children}
        <Button id="step-continue" type="submit" loading={busy} disabled={primaryDisabled} whyDisabled="Answer the questions above to continue.">{primaryLabel}</Button>
        {onBack && <Button variant="quiet" inline onClick={onBack}>← Back</Button>}
      </form>
    </>
  );
}
