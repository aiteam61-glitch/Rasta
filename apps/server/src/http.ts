import type { Response } from "express";
import type { ZodType } from "zod";

export interface ErrorDetail {
  path: string;
  message: string;
}

export function sendError(res: Response, status: number, code: string, message: string, details?: ErrorDetail[]) {
  return res.status(status).json({ error: { code, message, ...(details ? { details } : {}) } });
}

/** Thrown by services and turned into a JSON error by the route layer. */
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: ErrorDetail[],
  ) {
    super(message);
  }
}

export function zodDetails(error: { issues: { path: PropertyKey[]; message: string }[] }): ErrorDetail[] {
  return error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message }));
}

/** Parse and validate untrusted input; responds 400 and returns null on failure. */
export function parseBody<T>(schema: ZodType<T>, body: unknown, res: Response): T | null {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  sendError(res, 400, "validation_failed", result.error.issues.map((i) => i.message).join("; "), zodDetails(result.error));
  return null;
}
