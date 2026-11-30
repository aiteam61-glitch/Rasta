import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import QRCode from "qrcode";
import {
  SELF_DROP_MIN_AGE, CONSENT_VERSION,
  type ChildProfileView, type GuardianInput, type GuardianView, type IdCardView, type PinResult, type SessionUser, type SmsMessageView,
} from "@rasta/shared";
import { liveNow } from "../../clock.js";
import type { Db, DbHandle } from "../../db/client.js";
import { auditLogs, children, consents, guardians, organisations, riders, smsMessages, subscriptions } from "../../db/schema.js";
import { HttpError } from "../../http.js";
import { riderIdsForUser } from "../../services/access.js";
import { freshCode, hashSecret, initialsAvatar, qrPayloadFor, secretMatches } from "./secrets.js";

const MAX_GUARDIANS = 6;

/** The child must be one this account can see (else it looks like it does not exist), and the account must be allowed to change their handover settings. */
function manageable(db: Db, user: SessionUser, riderId: string) {
  if (!riderIdsForUser(db, user).includes(riderId)) throw new HttpError(404, "not_found", "We couldn't find that child.");
  const child = db
    .select({ id: riders.id, name: riders.name, age: riders.age, rule: children.handoverRule, grade: children.grade, schoolId: children.schoolId })
    .from(riders)
    .innerJoin(children, eq(children.riderId, riders.id))
    .where(eq(riders.id, riderId))
    .get();
  if (!child) throw new HttpError(404, "not_found", "We couldn't find that child.");
  // The parent who set the child up (the primary guardian, or whoever pays) manages handover. A grandparent with an account can see the child but not change who may collect them.
  const isPrimary = !!db.select({ id: guardians.id }).from(guardians).where(and(eq(guardians.childRiderId, riderId), eq(guardians.userId, user.id), eq(guardians.isPrimary, true))).get();
  const pays = !!db.select({ id: subscriptions.id }).from(subscriptions).where(and(eq(subscriptions.riderId, riderId), eq(subscriptions.ownerUserId, user.id))).get();
  if (!isPrimary && !pays) throw new HttpError(403, "forbidden", "Only the parent who set this child up can change who may collect them.");
  return child;
}

const guardianViews = (db: Db, riderId: string): GuardianView[] =>
  db.select().from(guardians).where(eq(guardians.childRiderId, riderId)).orderBy(asc(guardians.priority), asc(guardians.id)).all().map((g) => ({
    id: g.id, name: g.name, relation: g.relation, phone: g.phone, hasPhone: g.phone !== "", photo: g.photo, authorisedHandover: g.authorisedHandover, priority: g.priority,
    isAccountHolder: g.userId !== null, hasPin: g.pinHash !== null, pinSetAt: g.pinSetAt,
  }));

const audit = (db: Db, user: SessionUser, action: string, riderId: string, after: unknown, reason: string, at: string) =>
  db.insert(auditLogs).values({ id: `aud_${randomUUID()}`, actorUserId: user.id, action, entityType: "child", entityId: riderId, before: null, after: JSON.stringify(after), reason, createdAt: at }).run();

export function listChildren(db: Db, user: SessionUser): ChildProfileView[] {
  const ids = riderIdsForUser(db, user);
  if (ids.length === 0) return [];
  const rows = db
    .select({ id: riders.id, name: riders.name, age: riders.age, rule: children.handoverRule, grade: children.grade })
    .from(riders)
    .innerJoin(children, eq(children.riderId, riders.id))
    .where(inArray(riders.id, ids))
    .orderBy(asc(riders.name))
    .all();
  return rows.map((c) => ({
    riderId: c.id, name: c.name, age: c.age, grade: c.grade, handoverRule: c.rule, selfDropEligible: (c.age ?? 0) >= SELF_DROP_MIN_AGE,
    selfDropConsented: !!db.select({ id: consents.id }).from(consents).where(and(eq(consents.subjectRiderId, c.id), eq(consents.scope, "self_drop"), isNull(consents.revokedAt))).get(),
    guardians: guardianViews(db, c.id),
  }));
}

const authorisedCount = (db: Db, riderId: string) => db.select({ id: guardians.id }).from(guardians).where(and(eq(guardians.childRiderId, riderId), eq(guardians.authorisedHandover, true))).all().length;

export function setHandoverRule(db: Db, user: SessionUser, riderId: string, input: { rule: "code_required" | "code_or_photo" | "self_drop"; selfDropConsent?: boolean | undefined }): ChildProfileView {
  const child = manageable(db, user, riderId);
  const at = liveNow().toISOString();
  if (input.rule === "self_drop") {
    if ((child.age ?? 0) < SELF_DROP_MIN_AGE) throw new HttpError(422, "self_drop_too_young", `Self-drop is only for children aged ${SELF_DROP_MIN_AGE} or older.`, [{ path: "rule", message: `${child.name} is ${child.age ?? "under " + SELF_DROP_MIN_AGE}` }]);
    if (!input.selfDropConsent) throw new HttpError(422, "self_drop_needs_consent", "Self-drop needs you to opt in: tick the box to confirm you agree.", [{ path: "selfDropConsent", message: "Opt in to self-drop" }]);
    const have = db.select({ id: consents.id }).from(consents).where(and(eq(consents.subjectRiderId, riderId), eq(consents.scope, "self_drop"), isNull(consents.revokedAt))).get();
    if (!have) db.insert(consents).values({ id: `con_${randomUUID()}`, subjectRiderId: riderId, consentingUserId: user.id, scope: "self_drop", version: CONSENT_VERSION, grantedAt: at }).run();
  } else {
    // Leaving self-drop withdraws the opt-in, so it can never apply again by accident.
    db.update(consents).set({ revokedAt: at }).where(and(eq(consents.subjectRiderId, riderId), eq(consents.scope, "self_drop"), isNull(consents.revokedAt))).run();
    if (authorisedCount(db, riderId) === 0) throw new HttpError(422, "no_authorised_guardian", "Add at least one authorised guardian before choosing a rule that needs a handover.");
  }
  db.update(children).set({ handoverRule: input.rule }).where(eq(children.riderId, riderId)).run();
  audit(db, user, "child.handover_rule", riderId, { rule: input.rule }, `Handover rule set to ${input.rule}`, at);
  return listChildren(db, user).find((c) => c.riderId === riderId)!;
}

export function addGuardian(db: Db, user: SessionUser, riderId: string, input: GuardianInput): GuardianView[] {
  manageable(db, user, riderId);
  const existing = db.select({ id: guardians.id, priority: guardians.priority }).from(guardians).where(eq(guardians.childRiderId, riderId)).all();
  if (existing.length >= MAX_GUARDIANS) throw new HttpError(422, "too_many_guardians", `A child can have up to ${MAX_GUARDIANS} guardians.`);
  const at = liveNow().toISOString();
  const id = `gd_${randomUUID()}`;
  db.insert(guardians).values({
    id, childRiderId: riderId, userId: null, name: input.name, phone: input.phone, relation: input.relation, isPrimary: false, priority: Math.max(0, ...existing.map((g) => g.priority)) + 1,
    authorisedHandover: input.authorisedHandover, photo: input.photo ?? initialsAvatar(input.name),
  }).run();
  audit(db, user, "guardian.added", riderId, { guardianId: id, authorised: input.authorisedHandover, hasPhone: input.phone !== "" }, `Guardian added: ${input.name}`, at);
  return guardianViews(db, riderId);
}

const guardianOf = (db: Db, riderId: string, guardianId: string) => {
  const g = db.select().from(guardians).where(and(eq(guardians.id, guardianId), eq(guardians.childRiderId, riderId))).get();
  if (!g) throw new HttpError(404, "not_found", "We couldn't find that guardian.");
  return g;
};

export function updateGuardian(db: Db, user: SessionUser, riderId: string, guardianId: string, patch: Partial<GuardianInput>): GuardianView[] {
  const child = manageable(db, user, riderId);
  const g = guardianOf(db, riderId, guardianId);
  const at = liveNow().toISOString();
  if (patch.authorisedHandover === false && g.authorisedHandover && authorisedCount(db, riderId) <= 1 && child.rule !== "self_drop") {
    throw new HttpError(422, "no_authorised_guardian", "At least one guardian must stay authorised to receive this child.");
  }
  // The account holder's phone is their sign-in number: it is changed there, not here.
  const set: Partial<typeof guardians.$inferInsert> = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.relation !== undefined) set.relation = patch.relation;
  if (patch.phone !== undefined && g.userId === null) set.phone = patch.phone;
  if (patch.authorisedHandover !== undefined) set.authorisedHandover = patch.authorisedHandover;
  if (patch.photo !== undefined) set.photo = patch.photo ?? initialsAvatar(patch.name ?? g.name);
  if (Object.keys(set).length > 0) db.update(guardians).set(set).where(eq(guardians.id, guardianId)).run();
  audit(db, user, "guardian.updated", riderId, { guardianId, fields: Object.keys(set) }, `Guardian updated: ${g.name}`, at);
  return guardianViews(db, riderId);
}

export function removeGuardian(db: Db, user: SessionUser, riderId: string, guardianId: string): GuardianView[] {
  const child = manageable(db, user, riderId);
  const g = guardianOf(db, riderId, guardianId);
  const at = liveNow().toISOString();
  if (g.userId !== null) throw new HttpError(422, "account_holder", "A guardian with a Rasta account can't be removed here.");
  if (g.authorisedHandover && authorisedCount(db, riderId) <= 1 && child.rule !== "self_drop") throw new HttpError(422, "no_authorised_guardian", "At least one guardian must stay authorised to receive this child.");
  db.delete(guardians).where(eq(guardians.id, guardianId)).run();
  // Close the gap in the call order.
  guardianViews(db, riderId).forEach((v, i) => db.update(guardians).set({ priority: i + 1 }).where(eq(guardians.id, v.id)).run());
  audit(db, user, "guardian.removed", riderId, { guardianId }, `Guardian removed: ${g.name}`, at);
  return guardianViews(db, riderId);
}

/** Sets the order guardians are called in. The list must name every guardian of the child exactly once. */
export function reorderGuardians(db: Db, user: SessionUser, riderId: string, order: string[]): GuardianView[] {
  manageable(db, user, riderId);
  const ids = db.select({ id: guardians.id }).from(guardians).where(eq(guardians.childRiderId, riderId)).all().map((g) => g.id).sort();
  if (order.length !== ids.length || [...order].sort().join("|") !== ids.join("|")) throw new HttpError(422, "bad_order", "List every guardian exactly once.");
  order.forEach((id, i) => db.update(guardians).set({ priority: i + 1 }).where(eq(guardians.id, id)).run());
  audit(db, user, "guardian.reordered", riderId, { order }, "Guardian call order changed", liveNow().toISOString());
  return guardianViews(db, riderId);
}

/** Creates (or replaces) the fixed PIN for a receiver card. It is shown once, so it can be printed, and stored only as a hash. */
export function setGuardianPin(db: Db, user: SessionUser, riderId: string, guardianId: string): PinResult {
  manageable(db, user, riderId);
  const g = guardianOf(db, riderId, guardianId);
  if (!g.authorisedHandover) throw new HttpError(422, "not_authorised", "This guardian is not authorised to receive the child, so they do not need a card.");
  const others = db.select().from(guardians).where(eq(guardians.childRiderId, riderId)).all().filter((x) => x.id !== g.id && x.pinHash);
  let pin = freshCode();
  while (others.some((o) => secretMatches(pin, o.pinHash!))) pin = freshCode();
  const at = liveNow().toISOString();
  db.update(guardians).set({ pinHash: hashSecret(pin), pinSetAt: at }).where(eq(guardians.id, g.id)).run();
  audit(db, user, "guardian.pin_set", riderId, { guardianId }, `Receiver card PIN created for ${g.name}`, at);
  return { guardianId, pin };
}

/** The child's ID card: a signed QR code the driver can scan or paste to board the child. */
export async function idCard(db: Db, user: SessionUser, riderId: string): Promise<IdCardView> {
  if (!riderIdsForUser(db, user).includes(riderId)) throw new HttpError(404, "not_found", "We couldn't find that child.");
  const row = db
    .select({ name: riders.name, school: organisations.name })
    .from(riders)
    .innerJoin(children, eq(children.riderId, riders.id))
    .leftJoin(organisations, eq(organisations.id, children.schoolId))
    .where(eq(riders.id, riderId))
    .get();
  if (!row) throw new HttpError(404, "not_found", "We couldn't find that child.");
  const payload = qrPayloadFor(riderId);
  const svg = await QRCode.toString(payload, { type: "svg", margin: 1, errorCorrectionLevel: "M", width: 240 });
  return { riderId, name: row.name, payload, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`, schoolLabel: row.school ?? null };
}

/** A guardian's receiver card needs the guardian, their photo and the child's name. The PIN is supplied by the caller (it is never stored). */
export function receiverCard(db: Db, user: SessionUser, riderId: string, guardianId: string) {
  manageable(db, user, riderId);
  const g = guardianOf(db, riderId, guardianId);
  const child = db.select({ name: riders.name }).from(riders).where(eq(riders.id, riderId)).get();
  return { guardianId: g.id, name: g.name, relation: g.relation, photo: g.photo, childName: child?.name ?? "", hasPin: g.pinHash !== null, authorised: g.authorisedHandover };
}

// ---- The simulated SMS panel ---------------------------------------------------------------------------------------------------------

/** Everything the Demo SMS panel shows, newest first, optionally for one phone. Nothing here was ever sent to a real phone. */
export function listSms(handle: DbHandle, phone?: string): SmsMessageView[] {
  const { db } = handle;
  const rows = (phone ? db.select().from(smsMessages).where(eq(smsMessages.toPhone, phone)) : db.select().from(smsMessages)).orderBy(desc(smsMessages.createdAt), desc(smsMessages.id)).limit(100).all();
  return rows.map((m) => {
    const g = m.guardianId ? db.select({ name: guardians.name }).from(guardians).where(eq(guardians.id, m.guardianId)).get() : undefined;
    return { id: m.id, to: m.toPhone, toName: g?.name ?? "Unknown", body: m.body, createdAt: m.createdAt, kind: m.kind };
  });
}

