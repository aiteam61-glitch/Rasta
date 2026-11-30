import { z } from "zod";
import { normalisePhone } from "./auth.js";
import { GUARDIAN_RELATIONS, HANDOVER_RULES, type HandoverRule } from "./onboarding.js";

/**
 * Child handover without a phone (PRD 6.1, 7.6 SAF-02). At a home drop-off the driver may only complete the trip once an authorised
 * guardian has been verified, unless the child's rule is self-drop. Everything here is a simulation: codes go to a Demo SMS panel,
 * and verification is a demo of the process, never real identity assurance.
 */
export const HANDOVER_CONFIG = {
  /** The one-time codes are sent when the vehicle is about this many minutes from the child's home. */
  etaMinutes: 5,
  /** A code stops working this long after the vehicle arrives. */
  codeTtlMinutes: 30,
  /** Wrong attempts before the handover locks. */
  maxWrongAttempts: 3,
  /** How long the driver waits at the door before the app creates call-guardian tasks. */
  waitBeforeCallsMinutes: 5,
  /** If the call tasks have not reached anyone this long after they were created, operations is alerted. */
  escalateAfterTasksMinutes: 10,
} as const;

/** A fixed PIN for a guardian with no phone is this many digits. */
export const PIN_LENGTH = 4;

export type HandoverStatus = "pending" | "codes_sent" | "verified" | "locked" | "waiting" | "calling" | "escalated";

export const HANDOVER_RULE_SHORT: Record<HandoverRule, string> = {
  code_required: "Code required",
  code_or_photo: "Code or photo check",
  self_drop: "Self-drop",
};

// ---- Parent: guardians and the handover rule ----------------------------------------------------------------------------------------

const photo = z
  .string()
  .max(150_000, "That photo is too large")
  .regex(/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/, "Use a PNG, JPEG or WebP photo");

/** A phone number, or empty for a guardian who has no phone (they use a receiver card with a PIN). */
const optionalPhone = z
  .string()
  .trim()
  .max(20)
  .transform((v, ctx) => {
    if (v === "") return "";
    const n = normalisePhone(v);
    if (!n) ctx.addIssue({ code: "custom", message: "Enter a valid 10-digit mobile number, or leave it empty" });
    return n ?? z.NEVER;
  });

export const guardianInputSchema = z.object({
  name: z.string().trim().min(2, "Enter a name").max(80),
  relation: z.enum(GUARDIAN_RELATIONS, { error: "Pick a relation" }),
  phone: optionalPhone.default(""),
  authorisedHandover: z.boolean().default(true),
  photo: photo.nullable().optional(),
});
export type GuardianInput = z.infer<typeof guardianInputSchema>;
export const guardianPatchSchema = guardianInputSchema.partial();

export const reorderGuardiansSchema = z.object({ order: z.array(z.string().min(1).max(120)).min(1).max(12) });

export const updateHandoverRuleSchema = z.object({
  rule: z.enum(HANDOVER_RULES, { error: "Pick a handover rule" }),
  /** Self-drop needs the parent's explicit opt-in. */
  selfDropConsent: z.boolean().optional(),
});

export interface GuardianView {
  id: string;
  name: string;
  relation: string;
  phone: string;
  hasPhone: boolean;
  /** A small image as a data URL; null shows initials marked as a demo placeholder. */
  photo: string | null;
  authorisedHandover: boolean;
  /** 1 is called first. */
  priority: number;
  /** The signed-in account holder: cannot be removed here. */
  isAccountHolder: boolean;
  hasPin: boolean;
  pinSetAt: string | null;
}

export interface ChildProfileView {
  riderId: string;
  name: string;
  age: number | null;
  grade: number;
  handoverRule: HandoverRule;
  /** Old enough for self-drop (12 or over). */
  selfDropEligible: boolean;
  selfDropConsented: boolean;
  guardians: GuardianView[];
}

export interface IdCardView {
  riderId: string;
  name: string;
  /** What the QR code holds. A driver can scan it or paste it. */
  payload: string;
  /** The QR code as an SVG data URL. */
  qr: string;
  schoolLabel: string | null;
}

export interface PinResult {
  guardianId: string;
  /** Shown once, so it can be printed. It is stored only as a hash, so it cannot be looked up again. */
  pin: string;
}

// ---- Driver: boarding by QR, and the home handover -------------------------------------------------------------------------------

const key = z.string().min(8, "Missing idempotency key").max(80);

export const scanSchema = z.object({ payload: z.string().trim().min(5, "Scan or paste the code on the child's ID card").max(200), idempotencyKey: key });

export const verifyHandoverSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("code"), tripId: z.string().min(1).max(120), code: z.string().regex(/^\d{4}$/, "Enter the 4 digits") }),
  z.object({ method: z.literal("photo"), tripId: z.string().min(1).max(120), guardianId: z.string().min(1).max(120) }),
]);
export type VerifyHandoverRequest = z.infer<typeof verifyHandoverSchema>;

export const handoverTripSchema = z.object({ tripId: z.string().min(1).max(120) });
export const taskResultSchema = z.object({ result: z.enum(["no_answer", "reached"], { error: "Pick what happened" }) });
export const reissueHandoverSchema = z.object({ reason: z.string().trim().min(3, "Say why the codes are being reissued").max(200) });

export interface HandoverReceiver {
  guardianId: string;
  name: string;
  relation: string;
  photo: string | null;
  method: "code" | "pin" | "photo";
  at: string;
}

export interface HandoverTaskView {
  id: string;
  seq: number;
  guardianId: string;
  name: string;
  relation: string;
  phone: string;
  status: "pending" | "no_answer" | "reached";
}

/** What the driver needs to know about one child's handover. Never includes the code. */
export interface HandoverView {
  /** A guardian handover is needed to complete this trip. */
  required: boolean;
  rule: HandoverRule;
  /** Self-drop applies, so the child can be dropped without a handover. */
  selfDrop: boolean;
  status: HandoverStatus;
  /** The driver may enter a code now: the vehicle has arrived, and the handover is not locked or expired. */
  canVerify: boolean;
  locked: boolean;
  expired: boolean;
  expiresAt: string | null;
  attemptsLeft: number;
  verified: HandoverReceiver | null;
  /** Only for "code or photo": the authorised guardians' photos, to compare with the person at the door. */
  photoCandidates: { guardianId: string; name: string; relation: string; photo: string | null }[];
  /** The driver has told us nobody came to the door. */
  wait: { startedAt: string; readyAt: string; ready: boolean } | null;
  tasks: HandoverTaskView[];
  /** Plain language for the driver. */
  message: string;
}

export interface VerifyHandoverResult {
  ok: true;
  receiver: HandoverReceiver;
  /** True when this had already been verified: nothing new was recorded. */
  replayed: boolean;
}

export interface SmsMessageView {
  id: string;
  to: string;
  /** Who the guardian is, for the demo panel. */
  toName: string;
  body: string;
  createdAt: string;
  kind: string;
}
