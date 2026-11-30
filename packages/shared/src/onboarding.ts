import { z } from "zod";
import { normalisePhone } from "./auth.js";

export const CONSENT_VERSION = "demo-v1";

export const LOCALITY_OPTIONS = ["Lakeview Colony", "Maple Heights", "Temple Road", "Orchard Enclave", "Somewhere else"] as const;
export const PARENT_RELATIONS = ["Mother", "Father", "Legal guardian", "Grandparent", "Other"] as const;
export const GUARDIAN_RELATIONS = ["Mother", "Father", "Grandmother", "Grandfather", "Aunt", "Uncle", "Neighbour", "Home helper", "Other"] as const;

export const HANDOVER_RULES = ["code_required", "code_or_photo", "self_drop"] as const;
export type HandoverRule = (typeof HANDOVER_RULES)[number];
export const HANDOVER_RULE_LABELS: Record<HandoverRule, { title: string; body: string }> = {
  code_required: { title: "Code required (default)", body: "The receiver gives a one-time code, or shows a printed PIN card, before the child is released." },
  code_or_photo: { title: "Code or photo check", body: "The driver may release the child after comparing the receiver with the guardian's photo." },
  self_drop: { title: "Self-drop (older child)", body: "No code. The driver confirms the drop with one tap and you are alerted at once. For children aged 12 or older." },
};
export const SELF_DROP_MIN_AGE = 12;

export type PathKind = "school" | "work";
export const STEPS_PER_PATH = 6;

export const SCHOOL_STEP_TITLES = ["About you and your child", "Home address", "Guardians and handover", "Schedule", "Service and price", "Consent and payment"] as const;
export const WORK_STEP_TITLES = ["About you", "Home address", "Employer and work site", "Shift pattern", "Schedule and ride type", "Consent and payment"] as const;

export const SHIFT_TYPES = ["day", "evening", "night"] as const;
export type ShiftType = (typeof SHIFT_TYPES)[number];
/** Default pickup and return times offered per shift type (matches the seeded roster windows). */
export const SHIFT_DEFAULT_TIMES: Record<ShiftType, { outbound: string; ret: string; label: string }> = {
  day: { outbound: "08:15", ret: "18:15", label: "Day shift (about 9 to 6)" },
  evening: { outbound: "13:00", ret: "22:15", label: "Evening shift (about 2 to 10)" },
  night: { outbound: "21:00", ret: "06:15", label: "Night shift (about 10 pm to 6 am)" },
};

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 07:30");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-01").refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), "Not a real date");
const name = z.string().trim().min(2, "Enter a name").max(80, "That name is too long");
const phone = z.string().min(10, "Enter a 10-digit mobile number").max(20).transform((v, ctx) => {
  const n = normalisePhone(v);
  if (!n) ctx.addIssue({ code: "custom", message: "Enter a valid 10-digit mobile number" });
  return n ?? z.NEVER;
});
const weekdays = z
  .array(z.number().int().min(1).max(7))
  .min(1, "Pick at least one travel day")
  .refine((d) => new Set(d).size === d.length, "Each day can only be picked once");

export const placePickSchema = z.object({
  label: z.string().trim().min(2).max(120),
  address: z.string().trim().min(3).max(200),
  locality: z.string().trim().min(1).max(80),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  gateNote: z.string().trim().max(140).optional(),
  source: z.enum(["search", "gps", "pin"]),
  seededPlaceId: z.string().max(64).optional(),
});
export type PlacePick = z.infer<typeof placePickSchema>;

// ---- Per-step schemas (steps 1 to 5 are saved as drafts; step 6 is the confirm call) --------------------

export const schoolAboutSchema = z.object({
  parentName: name,
  relation: z.enum(PARENT_RELATIONS, { error: "Pick your relation to the child" }),
  locality: z.enum(LOCALITY_OPTIONS, { error: "Pick your locality" }),
  child: z.object({
    name,
    age: z.number({ error: "Enter your child's age" }).int("Age must be a whole number").min(3, "Age must be 3 to 17").max(17, "Age must be 3 to 17"),
    grade: z.number({ error: "Pick a grade" }).int().min(1, "Pick a grade").max(12, "Pick a grade"),
    section: z.string().trim().max(3).optional(),
    schoolId: z.string().min(1, "Pick your child's school").max(64),
  }),
});

export const workAboutSchema = z.object({
  name,
  age: z.number({ error: "Enter your age" }).int("Age must be a whole number").min(18, "You must be 18 or older").max(80, "Enter your age"),
  locality: z.enum(LOCALITY_OPTIONS, { error: "Pick your locality" }),
});

export const addressStepSchema = z.object({ place: placePickSchema });

export const guardiansStepSchema = z.object({
  guardians: z.array(z.object({ name, relation: z.enum(GUARDIAN_RELATIONS, { error: "Pick a relation" }), phone, authorisedHandover: z.boolean() })).max(4, "Add up to 4 more guardians"),
  handoverRule: z.enum(HANDOVER_RULES, { error: "Pick a handover rule" }),
  selfDropConsent: z.boolean().optional(),
});

const scheduleFields = {
  outboundTime: time,
  returnEnabled: z.boolean(),
  returnTime: time.optional(),
  startDate: isoDate,
  /** null means "until the end of the term" (school) or open-ended (work). */
  endDate: isoDate.nullable(),
};

function scheduleRefine<T extends { returnEnabled: boolean; returnTime?: string | undefined; startDate: string; endDate: string | null }>(v: T, ctx: z.RefinementCtx) {
  if (v.returnEnabled && !v.returnTime) ctx.addIssue({ code: "custom", path: ["returnTime"], message: "Pick a return time or switch the return trip off" });
  if (v.endDate && v.endDate < v.startDate) ctx.addIssue({ code: "custom", path: ["endDate"], message: "The end date must be on or after the start date" });
}

export const schoolScheduleSchema = z
  .object({ weekdays, ...scheduleFields })
  .superRefine((v, ctx) => {
    scheduleRefine(v, ctx);
    if (v.returnEnabled && v.returnTime && v.returnTime <= v.outboundTime) ctx.addIssue({ code: "custom", path: ["returnTime"], message: "The return time must be after the morning pickup" });
  });

export const schoolServiceSchema = z
  .object({ vehicle: z.enum(["auto", "van"]), mode: z.enum(["solo", "pool"]), poolConsent: z.boolean().optional() })
  .superRefine((v, ctx) => {
    if (v.mode === "pool" && !v.poolConsent) ctx.addIssue({ code: "custom", path: ["poolConsent"], message: "Agree to share the vehicle to choose a pooled ride" });
  });

export const employerStepSchema = z.object({ organisationId: z.string().min(1, "Pick your employer").max(64), via: z.enum(["list", "code"]) });

export const shiftStepSchema = z
  .object({ scheduleSource: z.enum(["fixed", "hr_roster"]), shiftType: z.enum(SHIFT_TYPES), weekdays: z.array(z.number().int().min(1).max(7)).max(7) })
  .superRefine((v, ctx) => {
    if (v.scheduleSource === "fixed" && v.weekdays.length === 0) ctx.addIssue({ code: "custom", path: ["weekdays"], message: "Pick at least one working day" });
  });

export const workScheduleSchema = z
  .object({
    ...scheduleFields,
    vehicle: z.enum(["auto", "van", "car"]),
    mode: z.enum(["solo", "pool"]),
    poolConsent: z.boolean().optional(),
    safetyContact: z.object({ name, phone }).optional(),
  })
  .superRefine((v, ctx) => {
    scheduleRefine(v, ctx);
    if (v.mode === "pool" && !v.poolConsent) ctx.addIssue({ code: "custom", path: ["poolConsent"], message: "Agree to share the vehicle to choose a pooled ride" });
  });

export const confirmSchema = z.object({
  trackingConsent: z.literal(true, { error: "Tracking consent is needed to start your plan" }),
  dataConsent: z.literal(true, { error: "Agree to the data use terms to continue" }),
  payment: z.object({ method: z.literal("demo") }),
});

export const STEP_SCHEMAS = {
  school: { 1: schoolAboutSchema, 2: addressStepSchema, 3: guardiansStepSchema, 4: schoolScheduleSchema, 5: schoolServiceSchema },
  work: { 1: workAboutSchema, 2: addressStepSchema, 3: employerStepSchema, 4: shiftStepSchema, 5: workScheduleSchema },
} as const;

export type SchoolAbout = z.infer<typeof schoolAboutSchema>;
export type WorkAbout = z.infer<typeof workAboutSchema>;
export type GuardiansStep = z.infer<typeof guardiansStepSchema>;
export type SchoolSchedule = z.infer<typeof schoolScheduleSchema>;
export type SchoolService = z.infer<typeof schoolServiceSchema>;
export type EmployerStep = z.infer<typeof employerStepSchema>;
export type ShiftStep = z.infer<typeof shiftStepSchema>;
export type WorkSchedule = z.infer<typeof workScheduleSchema>;

export const draftSaveSchema = z.object({
  path: z.enum(["school", "work"]),
  step: z.number().int().min(1).max(5),
  data: z.unknown(),
});
export const startSchema = z.object({ path: z.enum(["school", "work"]) });
export const locateSchema = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
export const waitlistSchema = z.object({
  reason: z.enum(["out_of_area", "school_not_listed", "employer_not_listed"]),
  note: z.string().trim().max(200).optional(),
  /** The address that was out of area, sent with the request because it could not be saved as a step. */
  place: z.object({ address: z.string().trim().max(200), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
});

// ---- API response shapes shared with the web app -----------------------------------------------------------

export interface DraftView {
  id: string;
  path: PathKind;
  /** The step the user should resume at (1 to 6). */
  step: number;
  status: "in_progress" | "completed" | "waitlisted";
  data: Record<string, unknown>;
}

export interface PlaceResult {
  id: string;
  label: string;
  address: string;
  locality: string;
  lat: number;
  lng: number;
  inServiceArea: boolean;
}

export interface OrganisationResult {
  id: string;
  name: string;
  type: "school" | "company";
  site: { label: string; address: string; lat: number; lng: number } | null;
}

export interface QuoteOption {
  vehicle: "auto" | "van" | "car";
  mode: "solo" | "pool";
  quote: import("./pricing.js").Quote;
}
