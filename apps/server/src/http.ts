import type { Response } from "express";
import type { ZodType } from "zod";

export function sendError(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

/** Parse and validate untrusted input; responds 400 and returns null on failure. */
export function parseBody<T>(schema: ZodType<T>, body: unknown, res: Response): T | null {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  sendError(res, 400, "validation_failed", result.error.issues.map((i) => i.message).join("; "));
  return null;
}
