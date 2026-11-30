import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { DraftView, PathKind } from "@rasta/shared";
import { api, ApiError, useApi } from "../../api";
import { useAuth } from "../../auth";
import { PageSkeleton } from "../../components/ui";
import { AddressStep } from "./steps/Address";
import { ConsentPayStep } from "./steps/ConsentPay";
import { GuardiansStepScreen, SchoolAboutStep, SchoolScheduleStep, SchoolServiceStep } from "./steps/school";
import { EmployerStepScreen, ShiftStepScreen, WorkAboutStep, WorkScheduleStep } from "./steps/work";
import type { OnboardingInfo, SaveResult, StepCtx } from "./types";

const TOTAL = 6;

export function Onboarding() {
  const { user, refresh } = useAuth();
  const navigate = useNavigate();
  const info = useApi<OnboardingInfo>("/api/onboarding/state");
  // `undefined` means "use what the server sent"; anything else is a change made on this screen.
  const [draftOverride, setDraftOverride] = useState<DraftView | null | undefined>(undefined);
  const [stepOverride, setStepOverride] = useState<number | null>(null);
  const [choosing, setChoosing] = useState<boolean | null>(null);
  const [startError, setStartError] = useState<string | null>(null);

  if (info.loading && !info.data) return <PageSkeleton className="rider-main" label="Loading" cards={2} />;
  if (info.error || !info.data || !user) return <p className="rider-main" role="alert">⚠ {info.error?.message ?? "Could not load onboarding."}</p>;

  const serverDraft = info.data.draft?.status === "in_progress" ? info.data.draft : null;
  const draft = draftOverride === undefined ? serverDraft : draftOverride;
  const showChooser = choosing ?? !draft;
  const step = Math.min(Math.max(stepOverride ?? draft?.step ?? 1, 1), TOTAL);

  async function start(path: PathKind) {
    setStartError(null);
    try {
      const r = await api<{ draft: DraftView }>("/api/onboarding/start", { method: "POST", body: { path } });
      setDraftOverride(r.draft);
      setStepOverride(r.draft.step);
      setChoosing(false);
    } catch (e) {
      setStartError(e instanceof ApiError ? e.message : "Could not start. Please try again.");
    }
  }

  if (showChooser || !draft) {
    return <PathChoice info={info.data} draft={serverDraft ?? draft ?? null} error={startError} onPick={start} onResume={() => { setChoosing(false); setStepOverride(null); }} />;
  }

  const ctx: StepCtx = {
    draft,
    info: info.data,
    user,
    save: async (s, data): Promise<SaveResult> => {
      try {
        const r = await api<{ draft: DraftView }>("/api/onboarding/draft", { method: "PUT", body: { path: draft.path, step: s, data } });
        setDraftOverride(r.draft);
        setStepOverride(Math.min(s + 1, TOTAL));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof ApiError ? e : new ApiError("Something went wrong. Please try again.", 0, "error") };
      }
    },
    back: () => (step > 1 ? setStepOverride(step - 1) : setChoosing(true)),
    done: () => {
      void refresh().then(() => navigate("/rider/today", { replace: true, state: { welcome: true } }));
    },
  };

  const school = draft.path === "school";
  switch (step) {
    case 1: return school ? <SchoolAboutStep key="s1" ctx={ctx} /> : <WorkAboutStep key="w1" ctx={ctx} />;
    case 2: return <AddressStep key="addr" ctx={ctx} title="Where should we pick up?" />;
    case 3: return school ? <GuardiansStepScreen key="s3" ctx={ctx} /> : <EmployerStepScreen key="w3" ctx={ctx} />;
    case 4: return school ? <SchoolScheduleStep key="s4" ctx={ctx} /> : <ShiftStepScreen key="w4" ctx={ctx} />;
    case 5: return school ? <SchoolServiceStep key="s5" ctx={ctx} /> : <WorkScheduleStep key="w5" ctx={ctx} />;
    default: return <ConsentPayStep key="pay" ctx={ctx} />;
  }
}

function PathChoice({ info, draft, error, onPick, onResume }: { info: OnboardingInfo; draft: DraftView | null; error: string | null; onPick: (p: PathKind) => void; onResume: () => void }) {
  return (
    <>
      <div className="bar">
        <p className="mute">Welcome to Rasta</p>
        <h1>Who is this commute for?</h1>
      </div>
      <main className="rider-main">
        <p className="mute">Set it up once, in about 3 to 4 minutes. We'll prepare your trips in advance.</p>
        {error && <p className="card" role="alert" style={{ background: "var(--amber-t)", color: "var(--warn-ink)" }}>⚠ {error}</p>}
        {draft && (
          <button type="button" className="card opt sel" style={{ textAlign: "left", font: "inherit" }} onClick={onResume}>
            <h2>Continue where you left off</h2>
            <small>Your {draft.path === "school" ? "child's school" : "work"} commute, step {draft.step} of {TOTAL}. Your answers are saved.</small>
          </button>
        )}
        <button type="button" className="card opt" style={{ textAlign: "left", font: "inherit" }} onClick={() => onPick("school")}>
          <h2>My child's school commute</h2>
          <small>A parent or guardian manages the account. Adds guardians and a safe handover rule.</small>
        </button>
        <button type="button" className="card opt" style={{ textAlign: "left", font: "inherit" }} onClick={() => onPick("work")}>
          <h2>My own commute to work</h2>
          <small>Fixed days or an HR roster, day, evening or night shifts, and an optional safety contact.</small>
        </button>
        <p className="mute" style={{ textAlign: "center" }}>
          <Link to="/login" className="link-btn" style={{ display: "inline-flex", alignItems: "center" }}>I am a driver or a partner</Link>
          <br />
          <small>Drivers and partners have their own demo sign-ins. Currently serving: {info.serviceArea.name}.</small>
        </p>
      </main>
    </>
  );
}
