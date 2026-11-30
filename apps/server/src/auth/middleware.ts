import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { Role } from "@rasta/shared";
import { config } from "../config.js";
import type { Db } from "../db/client.js";
import { sendError } from "../http.js";
import { resolveSession, type AuthContext } from "./session.js";

declare module "express-serve-static-core" {
  interface Request {
    auth?: AuthContext;
  }
}

/** Attaches req.auth when a valid session cookie is present. Never rejects by itself. */
export function loadSession(db: Db): RequestHandler {
  return (req, _res, next) => {
    const ctx = resolveSession(db, req);
    if (ctx) req.auth = ctx;
    next();
  };
}

export const requireAuth: RequestHandler = (req, res, next) => {
  if (!req.auth) return void sendError(res, 401, "unauthenticated", "Sign in to continue.");
  next();
};

/** Backend role gate: 401 when signed out, 403 when the role is not allowed. The frontend only mirrors this. */
export function requireRole(...roles: Role[]): RequestHandler {
  return (req, res, next) => {
    if (!req.auth) return void sendError(res, 401, "unauthenticated", "Sign in to continue.");
    if (!roles.includes(req.auth.user.role)) {
      return void sendError(res, 403, "forbidden", `This action needs one of these roles: ${roles.join(", ")}.`);
    }
    next();
  };
}

/** Basic CSRF defence for cookie sessions: state-changing requests must come from the web app's origin (or no Origin, e.g. curl/tests). */
export function checkOrigin(req: Request, res: Response, next: NextFunction) {
  const unsafe = !["GET", "HEAD", "OPTIONS"].includes(req.method);
  const origin = req.headers.origin;
  // Allowed: the configured web origin, or the address this server is itself being reached at (when it serves the web app, as in a deployment).
  const sameHost = (() => {
    try {
      return !!origin && new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  })();
  if (unsafe && origin && origin !== config.webOrigin && !sameHost) return void sendError(res, 403, "bad_origin", "Request origin is not allowed.");
  next();
}
