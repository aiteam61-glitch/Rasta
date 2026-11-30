import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { Router } from "express";
import { DEMO_OTP_CODE, demoLoginSchema, requestCodeSchema, verifyCodeSchema } from "@rasta/shared";
import { config } from "../config.js";
import type { Db } from "../db/client.js";
import { users } from "../db/schema.js";
import { parseBody, sendError } from "../http.js";
import { listDemoUsers } from "../services/demo.js";
import { requireAuth } from "./middleware.js";
import { createRateLimiter } from "./rate-limit.js";
import { endSession, startSession } from "./session.js";

export function authRouter(db: Db) {
  const router = Router();
  // OTP endpoints are rate limited per phone (tight) and per client address (loose, since many users can share one IP).
  const phoneLimiter = createRateLimiter(5, 60_000);
  const ipLimiter = createRateLimiter(30, 60_000);
  const limited = (phone: string, ip: string | undefined) => !(phoneLimiter.take(phone) && ipLimiter.take(ip ?? "unknown"));

  if (!config.demoMode) {
    // Real SMS verification is out of scope for the prototype; without demo mode there is no sign-in path.
    router.use(["/request-code", "/verify", "/demo-login", "/demo-users"], (_req, res) => sendError(res, 404, "demo_mode_disabled", "Demo sign-in is disabled."));
  }

  /** Demo: no SMS is sent. The response says so, so the UI can show the fixed code with a Demo label. */
  router.post("/request-code", (req, res) => {
    const body = parseBody(requestCodeSchema, req.body, res);
    if (!body) return;
    if (limited(body.phone, req.ip)) return void sendError(res, 429, "rate_limited", "Too many attempts. Wait a minute and try again.");
    // Same answer whether or not the number is registered, so this cannot be used to probe accounts.
    res.json({ demo: true, message: `Demo mode: no SMS is sent. Use the fixed code ${DEMO_OTP_CODE}.` });
  });

  router.post("/verify", (req, res) => {
    const body = parseBody(verifyCodeSchema, req.body, res);
    if (!body) return;
    if (limited(body.phone, req.ip)) return void sendError(res, 429, "rate_limited", "Too many attempts. Wait a minute and try again.");
    if (body.code !== DEMO_OTP_CODE) return void sendError(res, 401, "invalid_credentials", "That phone number or code is not right.");
    let user = db.select().from(users).where(eq(users.phone, body.phone)).get();
    let isNew = false;
    if (!user) {
      // A new number with the right demo code becomes a new rider account; onboarding sets their name and role.
      const created = { id: `usr_${randomUUID().slice(0, 8)}`, phone: body.phone, name: "New rider", role: "adult" as const, organisationId: null, active: true, createdAt: new Date().toISOString() };
      db.insert(users).values(created).run();
      user = created;
      isNew = true;
    }
    if (!user.active) return void sendError(res, 401, "invalid_credentials", "That phone number or code is not right.");
    startSession(db, res, user.id, "demo_otp");
    res.json({ user: { id: user.id, name: user.name, role: user.role, organisationId: user.organisationId }, isNew });
  });

  /** Demo role switcher: signs in as a seeded user without a code. */
  router.get("/demo-users", (_req, res) => {
    res.json({ demo: true, users: listDemoUsers(db) });
  });

  router.post("/demo-login", (req, res) => {
    const body = parseBody(demoLoginSchema, req.body, res);
    if (!body) return;
    const user = db.select().from(users).where(eq(users.id, body.userId)).get();
    if (!user || !user.active) return void sendError(res, 404, "not_found", "No such demo user.");
    startSession(db, res, user.id, "demo_switch");
    res.json({ user: { id: user.id, name: user.name, role: user.role, organisationId: user.organisationId } });
  });

  router.get("/me", (req, res) => {
    if (!req.auth) return void sendError(res, 401, "unauthenticated", "Sign in to continue.");
    res.json({ user: req.auth.user });
  });

  router.post("/logout", requireAuth, (req, res) => {
    endSession(db, res, req.auth!.sessionId);
    res.json({ ok: true });
  });

  return router;
}
