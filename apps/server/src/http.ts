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

/** Runs a service call and sends its result, mapping HttpError to the JSON error shape. */
export function respond(res: Response, fn: () => unknown) {
  try {
    res.json(fn());
  } catch (e) {
    if (e instanceof HttpError) return void sendError(res, e.status, e.code, e.message, e.details);
    throw e;
  }
}

/** Parse and validate untrusted input; responds 400 and returns null on failure. */
export function parseBody<T>(schema: ZodType<T>, body: unknown, res: Response): T | null {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  sendError(res, 400, "validation_failed", result.error.issues.map((i) => i.message).join("; "), zodDetails(result.error));
  return null;
}
