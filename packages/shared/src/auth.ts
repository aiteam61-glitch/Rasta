import { z } from "zod";
import type { Role } from "./roles.js";

/** Demo sign-in only: a fixed code, always shown with a Demo label. Never use for real authentication. */
export const DEMO_OTP_CODE = "123456";

/** Fixed demo "now" (06:00 IST on a Monday, before the first pickup of the day) so seeded data and planner output are repeatable. */
export const DEMO_NOW_ISO = "2026-11-30T00:30:00.000Z";

/** Normalise to E.164 for India: accepts "90000 10001", "+91 90000-10001", "09000010001". */
export function normalisePhone(input: string): string | null {
  const digits = input.replace(/[^\d+]/g, "");
  const bare = digits.startsWith("+91") ? digits.slice(3) : digits.replace(/^0+/, "");
  const ten = bare.startsWith("91") && bare.length === 12 ? bare.slice(2) : bare;
  return /^[6-9]\d{9}$/.test(ten) ? `+91${ten}` : null;
}

const phoneSchema = z
  .string()
  .min(10)
  .max(20)
  .transform((v, ctx) => {
    const n = normalisePhone(v);
    if (!n) ctx.addIssue({ code: "custom", message: "Enter a valid 10-digit mobile number" });
    return n ?? z.NEVER;
  });

export const requestCodeSchema = z.object({ phone: phoneSchema });
export const verifyCodeSchema = z.object({ phone: phoneSchema, code: z.string().regex(/^\d{6}$/, "Code is 6 digits") });
export const demoLoginSchema = z.object({ userId: z.string().min(1).max(64) });

export interface SessionUser {
  id: string;
  name: string;
  role: Role;
  organisationId: string | null;
}

export interface DemoUser extends SessionUser {
  phone: string;
  /** One-line description of why this seeded user exists, e.g. "Night shift". */
  note: string;
}
