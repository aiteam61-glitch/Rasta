import type { ApiError } from "../../api";
import type { DraftView, LatLng, SessionUser } from "@rasta/shared";

export interface OnboardingInfo {
  draft: DraftView | null;
  hasSubscription: boolean;
  today: string;
  serviceArea: { name: string; center: LatLng; radiusKm: number };
  pricing: { taxPercent: number; taxLabel: string; pickupWindowMinutes: number; skipCutoffHours: number };
  demo: { hrCode: string } | null;
}

export type SaveResult = { ok: true } | { ok: false; error: ApiError };

export interface StepCtx {
  draft: DraftView;
  info: OnboardingInfo;
  user: SessionUser;
  /** Validates on the server, saves progress, and moves to the next step on success. */
  save: (step: number, data: unknown) => Promise<SaveResult>;
  back: () => void;
  /** Called once the subscription has been created: refreshes the session and opens Today. */
  done: () => void;
}

/** Saved data for a step, typed by the caller. */
export const saved = <T,>(draft: DraftView, step: number): T | undefined => draft.data[String(step)] as T | undefined;
