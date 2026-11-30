import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Request, Response } from "express";
import type { SessionUser } from "@rasta/shared";
import { config } from "../config.js";
import type { Db } from "../db/client.js";
import { sessions, users } from "../db/schema.js";

export const COOKIE_NAME = "rasta_session";
const SESSION_HOURS = 12;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

/** Creates a session row and sets the httpOnly cookie. Only a hash of the token is stored. */
export function startSession(db: Db, res: Response, userId: string, method: "demo_otp" | "demo_switch"): void {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_HOURS * 3_600_000);
  db.insert(sessions).values({ id: `ses_${randomUUID()}`, tokenHash: hash(token), userId, method, expiresAt: expires.toISOString() }).run();
  res.cookie(COOKIE_NAME, token, { httpOnly: true, sameSite: "lax", secure: config.isProduction, path: "/", expires });
}

export interface AuthContext {
  user: SessionUser;
  sessionId: string;
}

export function resolveSession(db: Db, req: Request): AuthContext | null {
  const token = readCookie(req, COOKIE_NAME);
  if (!token) return null;
  const row = db
    .select({ sessionId: sessions.id, expiresAt: sessions.expiresAt, id: users.id, name: users.name, role: users.role, organisationId: users.organisationId, active: users.active })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, hash(token)))
    .get();
  // Session expiry uses the real wall clock; only domain logic (trips, document validity) uses the pinned demo clock.
  if (!row || !row.active || new Date(row.expiresAt) <= new Date()) return null;
  return { sessionId: row.sessionId, user: { id: row.id, name: row.name, role: row.role, organisationId: row.organisationId } };
}

export function endSession(db: Db, res: Response, sessionId: string): void {
  db.delete(sessions).where(eq(sessions.id, sessionId)).run();
  res.clearCookie(COOKIE_NAME, { path: "/" });
}
