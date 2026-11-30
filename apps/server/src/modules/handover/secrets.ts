import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { config } from "../../config.js";

/** One-way hash of a short code or PIN. The salt is stored with it: "<salt>:<hash>". Short codes are protected by the attempt lock, not by the hash. */
export function hashSecret(secret: string, salt: string = randomBytes(8).toString("hex")): string {
  return `${salt}:${createHash("sha256").update(`${salt}:${secret}`).digest("hex")}`;
}

export function secretMatches(secret: string, stored: string): boolean {
  const [salt] = stored.split(":");
  if (!salt) return false;
  const a = Buffer.from(hashSecret(secret, salt));
  const b = Buffer.from(stored);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A random 4-digit code, never one in `avoid`. */
export function freshCode(avoid: Set<string> = new Set()): string {
  for (let i = 0; i < 200; i++) {
    const c = String(randomInt(0, 10_000)).padStart(4, "0");
    if (!avoid.has(c)) return c;
  }
  throw new Error("Could not find an unused 4-digit code");
}

// ---- Child ID card QR ----------------------------------------------------------------------------------------------------------------

const sign = (riderId: string) => createHmac("sha256", config.qrSecret).update(`child:${riderId}`).digest("hex").slice(0, 12);

/** What the QR code on a child's ID card holds. It names the child and carries a signature, so a made-up code is refused. */
export const qrPayloadFor = (riderId: string): string => `rasta:child:${riderId}.${sign(riderId)}`;

/** The child a scanned or pasted payload names, or null if it is not one of ours or the signature is wrong. */
export function riderIdFromQr(payload: string): string | null {
  const m = /^rasta:child:([A-Za-z0-9_-]{1,80})\.([0-9a-f]{12})$/.exec(payload.trim());
  if (!m) return null;
  const expected = Buffer.from(sign(m[1]!));
  const given = Buffer.from(m[2]!);
  return expected.length === given.length && timingSafeEqual(expected, given) ? m[1]! : null;
}

// ---- Demo avatars --------------------------------------------------------------------------------------------------------------------

const COLOURS = ["#0f766e", "#4338ca", "#b45309", "#be123c", "#0369a1", "#4d7c0f", "#a21caf", "#475569"];

/** A drawn avatar from initials. The prototype has no real photos: this stands in, and the apps label it as a demo placeholder. */
export function initialsAvatar(name: string): string {
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
  const colour = COLOURS[[...name].reduce((n, c) => n + c.charCodeAt(0), 0) % COLOURS.length]!;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160"><rect width="160" height="160" fill="${colour}"/><text x="80" y="104" font-family="Arial,sans-serif" font-size="68" font-weight="700" fill="#fff" text-anchor="middle">${initials}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}
