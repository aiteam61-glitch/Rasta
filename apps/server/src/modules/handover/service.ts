import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, like } from "drizzle-orm";
import {
  HANDOVER_CONFIG, SELF_DROP_MIN_AGE, SOCKET_EVENTS,
  type HandoverReceiver, type HandoverStatus, type HandoverView, type HandoverRule, type SessionUser, type VerifyHandoverRequest, type VerifyHandoverResult,
} from "@rasta/shared";
import { liveNow } from "../../clock.js";
import type { Db, DbHandle } from "../../db/client.js";
import {
  auditLogs, children, consents, drivers, guardians, handoverAttempts, handoverCodes, handoverTasks, handovers, incidents, notifications, riders, routePlans,
  smsMessages, subscriptions, trips,
} from "../../db/schema.js";
import { HttpError } from "../../http.js";
import { recipientsFor } from "../../services/recipients.js";
import { createIncident } from "../dispatch/incidents.js";
import { opsUserIds, queueForPush } from "../notifications/pipeline.js";
import { rooms, type LiveBus } from "../tracking/live-bus.js";
import { freshCode, hashSecret, secretMatches } from "./secrets.js";

type HandoverRow = typeof handovers.$inferSelect;
const MIN = 60_000;
const clock = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

// ---- Which trips need a handover, and under which rule --------------------------------------------------------------------------

export interface TripHandoverInfo {
  /** A child on a return trip: someone has to receive them at home. */
  homeDropOff: boolean;
  rule: HandoverRule;
  /** Self-drop applies: the child is old enough and a parent opted in. */
  selfDrop: boolean;
  /** A guardian has to be verified before this trip can be completed. */
  required: boolean;
  riderId: string;
  firstName: string;
  direction: "outbound" | "return";
}

export function tripHandoverInfo(db: Db, tripId: string): TripHandoverInfo | null {
  const t = db
    .select({ riderId: trips.riderId, direction: trips.direction, name: riders.name, age: riders.age, kind: riders.kind, rule: children.handoverRule })
    .from(trips)
    .innerJoin(riders, eq(riders.id, trips.riderId))
    .leftJoin(children, eq(children.riderId, trips.riderId))
    .where(eq(trips.id, tripId))
    .get();
  if (!t) return null;
  const homeDropOff = t.kind === "child" && t.direction === "return";
  const rule = (t.rule ?? "code_required") as HandoverRule;
  // The rule only counts if it is still allowed: old enough, and the parent's opt-in is on record and not withdrawn.
  const consented = !!db.select({ id: consents.id }).from(consents).where(and(eq(consents.subjectRiderId, t.riderId), eq(consents.scope, "self_drop"), isNull(consents.revokedAt))).get();
  const selfDrop = homeDropOff && rule === "self_drop" && (t.age ?? 0) >= SELF_DROP_MIN_AGE && consented;
  return { homeDropOff, rule: selfDrop ? "self_drop" : rule === "self_drop" ? "code_required" : rule, selfDrop, required: homeDropOff && !selfDrop, riderId: t.riderId, firstName: t.name.split(" ")[0]!, direction: t.direction };
}

const handoverFor = (db: Db, tripId: string): HandoverRow | undefined => db.select().from(handovers).where(eq(handovers.tripId, tripId)).get();

function ensureHandover(db: Db, tripId: string, info: TripHandoverInfo, at: string): HandoverRow {
  const existing = handoverFor(db, tripId);
  if (existing) return existing;
  db.insert(handovers).values({ id: `ho_${tripId}`, tripId, riderId: info.riderId, rule: info.rule, status: "pending", wrongAttempts: 0, createdAt: at }).onConflictDoNothing().run();
  return handoverFor(db, tripId)!;
}

/** Authorised guardians of a child, in the order they are called. */
function authorisedGuardians(db: Db, riderId: string) {
  return db.select().from(guardians).where(and(eq(guardians.childRiderId, riderId), eq(guardians.authorisedHandover, true))).orderBy(asc(guardians.priority), asc(guardians.id)).all();
}

// ---- Notifying people ---------------------------------------------------------------------------------------------------------------

function tripContext(db: Db, tripId: string) {
  return db
    .select({ riderId: trips.riderId, routeId: trips.routePlanId, date: trips.serviceDate, name: riders.name, owner: subscriptions.ownerUserId })
    .from(trips)
    .innerJoin(riders, eq(riders.id, trips.riderId))
    .innerJoin(subscriptions, eq(subscriptions.id, trips.subscriptionId))
    .where(eq(trips.id, tripId))
    .get();
}

function note(db: Db, userId: string, tripId: string | null, type: string, title: string, body: string, dedupeKey: string, priority: "normal" | "high", at: string): void {
  const row = { id: `nt_${randomUUID()}`, userId, tripId, type, title, body, dedupeKey, priority, readAt: null, createdAt: at };
  if (db.insert(notifications).values(row).onConflictDoNothing().run().changes > 0) queueForPush({ id: row.id, userId, type, title, body, tripId, priority, createdAt: at, readAt: null });
}

/** Tells the parent and every guardian with an account. Nobody else. */
function tellFamily(db: Db, tripId: string, type: string, title: string, body: string, key: string, priority: "normal" | "high", at: string): void {
  const c = tripContext(db, tripId);
  if (!c) return;
  for (const userId of recipientsFor(db, c.riderId, c.owner)) note(db, userId, tripId, type, title, body, `${key}:${userId}`, priority, at);
}

function tellOps(db: Db, tripId: string, type: string, title: string, body: string, key: string, at: string): void {
  for (const opId of opsUserIds(db)) note(db, opId, tripId, type, title, body, `${key}:${opId}`, "high", at);
}

/** The incident operations works from. One open handover incident per trip. */
function openHandoverIncident(db: Db, tripId: string, title: string, detail: string, at: string): void {
  const c = tripContext(db, tripId);
  if (!c) return;
  const open = db.select({ id: incidents.id }).from(incidents).where(and(eq(incidents.kind, "handover"), eq(incidents.status, "open"), like(incidents.tripIds, `%"${tripId}"%`))).get();
  if (open) return;
  const route = c.routeId ? db.select({ driverId: routePlans.driverId }).from(routePlans).where(eq(routePlans.id, c.routeId)).get() : undefined;
  createIncident(db, { kind: "handover", source: "driver", severity: "high", title, detail, serviceDate: c.date, routeId: c.routeId, driverId: route?.driverId ?? null, tripIds: [tripId], openedByUserId: null, at });
}

const audit = (db: Db, actor: string | null, action: string, tripId: string, after: unknown, reason: string, at: string) =>
  db.insert(auditLogs).values({ id: `aud_${randomUUID()}`, actorUserId: actor, action, entityType: "handover", entityId: tripId, before: null, after: JSON.stringify(after), reason, createdAt: at }).run();

// ---- Issuing the one-time codes ----------------------------------------------------------------------------------------------------

/**
 * Creates a fresh 4-digit code for each authorised guardian who has a phone, and "sends" it to the Demo SMS panel. A code is for this child and this trip
 * only. Issuing again (a reissue) retires every earlier code. Returns how many were sent.
 */
export function issueCodes(db: Db, tripId: string, at: string, opts: { reissue?: boolean } = {}): number {
  const info = tripHandoverInfo(db, tripId);
  if (!info?.required) return 0;
  const h = ensureHandover(db, tripId, info, at);
  if (h.status === "verified") return 0;
  if (h.codesIssuedAt && !opts.reissue) return 0;

  if (opts.reissue) db.update(handoverCodes).set({ supersededAt: at }).where(and(eq(handoverCodes.handoverId, h.id), isNull(handoverCodes.supersededAt))).run();
  const gs = authorisedGuardians(db, info.riderId);
  // A code must not equal any fixed PIN of this child's guardians, or the receiver could not be told apart.
  const used = new Set<string>();
  const pinOwners = gs.filter((g) => g.pinHash);
  const sent: string[] = [];
  for (const g of gs) {
    if (!g.phone) continue; // no phone: this guardian uses a receiver card with a PIN
    let code = freshCode(used);
    while (pinOwners.some((p) => secretMatches(code, p.pinHash!))) code = freshCode(used);
    used.add(code);
    db.insert(handoverCodes).values({ id: `hc_${randomUUID()}`, handoverId: h.id, guardianId: g.id, codeHash: hashSecret(code), createdAt: at }).run();
    db.insert(smsMessages).values({
      id: `sms_${randomUUID()}`, toPhone: g.phone, guardianId: g.id, tripId, kind: "handover_code",
      body: `Rasta (Demo): ${info.firstName}'s driver is about ${HANDOVER_CONFIG.etaMinutes} minutes from home. Handover code: ${code}. Give it to the driver only when you receive ${info.firstName}. It works for this trip only, expires ${HANDOVER_CONFIG.codeTtlMinutes} minutes after arrival, and locks after ${HANDOVER_CONFIG.maxWrongAttempts} wrong tries.`,
      createdAt: at,
    }).run();
    sent.push(g.name);
  }
  const arrived = h.arrivedAt !== null;
  db.update(handovers)
    .set({
      codesIssuedAt: at, status: "codes_sent", ...(opts.reissue ? { wrongAttempts: 0, lockedAt: null, escalatedAt: null, tasksCreatedAt: null, waitStartedAt: null, expiresAt: arrived ? new Date(Date.parse(at) + HANDOVER_CONFIG.codeTtlMinutes * MIN).toISOString() : null } : {}),
    })
    .where(eq(handovers.id, h.id))
    .run();
  if (opts.reissue) db.delete(handoverTasks).where(eq(handoverTasks.handoverId, h.id)).run();
  tellFamily(db, tripId, "handover_codes_sent", `${info.firstName}'s driver is nearly home`,
    `A 4-digit handover code was sent to ${sent.length === 0 ? "no one (no authorised guardian has a phone: use a receiver card)" : `${sent.join(", ")} (Demo SMS)`}. The driver can only hand ${info.firstName} over to someone with a valid code or PIN.`,
    `ho:${h.id}:codes:${at}`, "normal", at);
  return sent.length;
}

/** The driver confirmed arrival at the child's home: the clock on the codes starts. */
export function onArrivedHome(db: Db, tripId: string, at: string): void {
  const info = tripHandoverInfo(db, tripId);
  if (!info?.required) return;
  const h = ensureHandover(db, tripId, info, at);
  db.update(handovers).set({ arrivedAt: at, expiresAt: new Date(Date.parse(at) + HANDOVER_CONFIG.codeTtlMinutes * MIN).toISOString() }).where(eq(handovers.id, h.id)).run();
  // If the vehicle was not tracked, the codes have not gone out yet: send them now.
  if (!h.codesIssuedAt) issueCodes(db, tripId, at);
}

// ---- The gate on completing a trip --------------------------------------------------------------------------------------------------

export interface GateResult {
  method: "self_drop" | "code" | "pin" | "photo" | null;
  receiver: { guardianId: string; name: string } | null;
}

/**
 * A home drop-off can only be completed after a valid handover, or when the child's rule is self-drop. Anything else is refused. This is what
 * stops a child being released without verification, whatever the app sends.
 */
export function handoverGate(db: Db, tripId: string): GateResult {
  const info = tripHandoverInfo(db, tripId);
  if (!info?.homeDropOff) return { method: null, receiver: null };
  if (info.selfDrop) return { method: "self_drop", receiver: null };
  const h = handoverFor(db, tripId);
  if (!h || h.status !== "verified" || !h.verifiedGuardianId) {
    throw new HttpError(409, "handover_required", `${info.firstName}: the handover has not been verified, so ${info.firstName} cannot be dropped off. Ask the person at the door for their code or PIN.`);
  }
  const g = db.select({ name: guardians.name }).from(guardians).where(eq(guardians.id, h.verifiedGuardianId)).get();
  return { method: h.verifiedMethod, receiver: { guardianId: h.verifiedGuardianId, name: g?.name ?? "the guardian" } };
}

// ---- Verifying a handover -----------------------------------------------------------------------------------------------------------

const receiverOf = (db: Db, h: HandoverRow): HandoverReceiver | null => {
  if (!h.verifiedGuardianId || !h.verifiedMethod || !h.verifiedAt) return null;
  const g = db.select().from(guardians).where(eq(guardians.id, h.verifiedGuardianId)).get();
  return g ? { guardianId: g.id, name: g.name, relation: g.relation, photo: g.photo, method: h.verifiedMethod, at: h.verifiedAt } : null;
};

type Outcome = { kind: "ok"; receiver: HandoverReceiver; replayed: boolean } | { kind: "error"; error: HttpError };

/**
 * The driver enters a code (or a guardian's fixed PIN), or confirms a photo check where the rule allows it. Every attempt is logged, the value entered never is.
 * Three wrong attempts lock the handover and alert the parent and operations. A code stops working 30 minutes after arrival.
 */
export function verifyHandover({ db, sqlite }: DbHandle, user: SessionUser, routeId: string, input: VerifyHandoverRequest, nowMs: number = liveNow().getTime()): VerifyHandoverResult {
  const at = new Date(nowMs).toISOString();
  const trip = db.select().from(trips).where(eq(trips.id, input.tripId)).get();
  const driver = db.select({ id: drivers.id }).from(drivers).where(eq(drivers.userId, user.id)).get();
  const route = db.select({ driverId: routePlans.driverId }).from(routePlans).where(eq(routePlans.id, routeId)).get();
  // Not your route, or not a trip on it: indistinguishable from not existing.
  if (!trip || !driver || !route || route.driverId !== driver.id || trip.routePlanId !== routeId) throw new HttpError(404, "not_found", "We couldn't find that rider on your route.");
  const info = tripHandoverInfo(db, trip.id);
  if (!info?.required) throw new HttpError(409, "handover_not_required", info?.selfDrop ? `${info.firstName} is set to self-drop, so no handover is needed.` : "This trip does not need a guardian handover.");

  const outcome = sqlite.transaction((): Outcome => {
    const h = ensureHandover(db, trip.id, info, at);
    const log = (method: "code" | "pin" | "photo", result: "ok" | "wrong" | "locked" | "expired" | "not_arrived", guardianId: string | null) =>
      db.insert(handoverAttempts).values({ id: `ha_${randomUUID()}`, handoverId: h.id, tripId: trip.id, at, actorUserId: user.id, method, result, guardianId }).run();
    const attemptedMethod = input.method === "photo" ? "photo" : "code";

    if (trip.state !== "at_destination") {
      log(attemptedMethod, "not_arrived", null);
      return { kind: "error", error: new HttpError(409, "not_arrived", "Confirm arrival at the home first, then ask for the code.") };
    }
    if (h.status === "verified") return { kind: "ok", receiver: receiverOf(db, h)!, replayed: true };
    if (h.status === "locked") {
      log(attemptedMethod, "locked", null);
      return { kind: "error", error: new HttpError(423, "handover_locked", `Too many wrong tries, so this handover is locked. Do not hand ${info.firstName} over. Operations and the parent have been alerted.`) };
    }
    if (h.expiresAt && nowMs > Date.parse(h.expiresAt)) {
      log(attemptedMethod, "expired", null);
      return { kind: "error", error: new HttpError(410, "handover_expired", `The codes expired ${HANDOVER_CONFIG.codeTtlMinutes} minutes after arrival. Do not hand ${info.firstName} over. Ask operations for new codes.`) };
    }

    let match: { guardianId: string; method: "code" | "pin" | "photo" } | null = null;
    if (input.method === "photo") {
      if (info.rule !== "code_or_photo") {
        return { kind: "error", error: new HttpError(403, "photo_not_allowed", `${info.firstName}'s rule needs a code. A photo check is not allowed.`) };
      }
      const g = authorisedGuardians(db, info.riderId).find((x) => x.id === input.guardianId);
      if (!g) return { kind: "error", error: new HttpError(422, "not_authorised", "That person is not an authorised guardian for this child.") };
      match = { guardianId: g.id, method: "photo" };
    } else {
      const codes = db.select().from(handoverCodes).where(and(eq(handoverCodes.handoverId, h.id), isNull(handoverCodes.supersededAt))).all();
      const hit = codes.find((c) => secretMatches(input.code, c.codeHash));
      const guardianOk = (id: string) => authorisedGuardians(db, info.riderId).some((g) => g.id === id);
      if (hit && guardianOk(hit.guardianId)) match = { guardianId: hit.guardianId, method: "code" };
      else {
        const pin = authorisedGuardians(db, info.riderId).find((g) => g.pinHash && secretMatches(input.code, g.pinHash));
        if (pin) match = { guardianId: pin.id, method: "pin" };
      }
    }

    if (match) {
      log(match.method, "ok", match.guardianId);
      db.update(handovers).set({ status: "verified", verifiedAt: at, verifiedGuardianId: match.guardianId, verifiedMethod: match.method }).where(eq(handovers.id, h.id)).run();
      const g = db.select({ name: guardians.name }).from(guardians).where(eq(guardians.id, match.guardianId)).get();
      audit(db, user.id, "handover.verified", trip.id, { guardianId: match.guardianId, method: match.method }, `Handover verified: ${g?.name ?? "guardian"} (${match.method})`, at);
      return { kind: "ok", receiver: receiverOf(db, { ...h, status: "verified", verifiedAt: at, verifiedGuardianId: match.guardianId, verifiedMethod: match.method })!, replayed: false };
    }

    // A wrong code.
    const wrong = h.wrongAttempts + 1;
    log("code", "wrong", null);
    if (wrong >= HANDOVER_CONFIG.maxWrongAttempts) {
      db.update(handovers).set({ wrongAttempts: wrong, status: "locked", lockedAt: at }).where(eq(handovers.id, h.id)).run();
      log("code", "locked", null);
      audit(db, user.id, "handover.locked", trip.id, { wrongAttempts: wrong }, `Handover locked after ${wrong} wrong attempts`, at);
      tellFamily(db, trip.id, "handover_locked", `Handover locked for ${info.firstName}`,
        `The handover code was entered wrongly ${wrong} times at ${clock(at)}, so it is locked. ${info.firstName} will not be handed over until operations has checked. Operations has been alerted.`, `ho:${h.id}:locked`, "high", at);
      tellOps(db, trip.id, "handover_locked", `Handover locked: ${info.firstName}`, `${wrong} wrong codes were entered at ${info.firstName}'s home. The child has not been handed over. Check who is at the door, then reissue codes or arrange a safe alternative.`, `ho:${h.id}:locked`, at);
      openHandoverIncident(db, trip.id, `Handover locked for ${info.firstName}`, `${wrong} wrong codes were entered at the door. The child has not been released.`, at);
      return { kind: "error", error: new HttpError(423, "handover_locked", `Too many wrong tries, so this handover is now locked. Do not hand ${info.firstName} over. Operations and the parent have been alerted.`) };
    }
    db.update(handovers).set({ wrongAttempts: wrong }).where(eq(handovers.id, h.id)).run();
    const left = HANDOVER_CONFIG.maxWrongAttempts - wrong;
    return { kind: "error", error: new HttpError(422, "wrong_code", `That code is not right. ${left} ${left === 1 ? "try" : "tries"} left before it locks.`) };
  })();

  if (outcome.kind === "error") throw outcome.error;
  return { ok: true, receiver: outcome.receiver, replayed: outcome.replayed };
}

// ---- Nobody home: wait, call, then alert operations -----------------------------------------------------------------------------------

function driverOwnsTrip(db: Db, user: SessionUser, routeId: string, tripId: string) {
  const trip = db.select().from(trips).where(eq(trips.id, tripId)).get();
  const driver = db.select({ id: drivers.id }).from(drivers).where(eq(drivers.userId, user.id)).get();
  const route = db.select({ driverId: routePlans.driverId }).from(routePlans).where(eq(routePlans.id, routeId)).get();
  if (!trip || !driver || !route || route.driverId !== driver.id || trip.routePlanId !== routeId) throw new HttpError(404, "not_found", "We couldn't find that rider on your route.");
  const info = tripHandoverInfo(db, tripId);
  if (!info?.required) throw new HttpError(409, "handover_not_required", "This trip does not need a guardian handover.");
  if (trip.state !== "at_destination") throw new HttpError(409, "not_arrived", "Confirm arrival at the home first.");
  return { trip, info };
}

/** The driver reports that nobody came to the door. The 5-minute wait starts. Safe to repeat: it never restarts the clock. */
export function startWaiting({ db, sqlite }: DbHandle, user: SessionUser, routeId: string, tripId: string, nowMs: number = liveNow().getTime()): HandoverView {
  const at = new Date(nowMs).toISOString();
  const { info } = driverOwnsTrip(db, user, routeId, tripId);
  sqlite.transaction(() => {
    const h = ensureHandover(db, tripId, info, at);
    if (h.status === "verified") throw new HttpError(409, "already_verified", "This child has already been handed over.");
    if (h.status === "locked") throw new HttpError(409, "handover_locked", "This handover is locked. Operations has been alerted.");
    if (h.waitStartedAt) return;
    db.update(handovers).set({ status: "waiting", waitStartedAt: at }).where(eq(handovers.id, h.id)).run();
    audit(db, user.id, "handover.waiting", tripId, { waitStartedAt: at }, "Driver reported nobody at the door", at);
    tellFamily(db, tripId, "handover_waiting", `Your driver is at home with ${info.firstName}`,
      `Nobody has come to the door. The driver will wait ${HANDOVER_CONFIG.waitBeforeCallsMinutes} minutes, then call the authorised guardians in order. Please come to the door now. ${info.firstName} will not be left with anyone who cannot give a valid code.`,
      `ho:${h.id}:waiting`, "high", at);
  })();
  return handoverViewFor(db, tripId, nowMs)!;
}

/** Creates the call tasks in priority order. Refused until the wait is over. */
function makeTasks(db: Db, h: HandoverRow, info: TripHandoverInfo, tripId: string, at: string): void {
  const gs = authorisedGuardians(db, info.riderId).filter((g) => g.phone);
  gs.forEach((g, i) => db.insert(handoverTasks).values({ id: `htk_${randomUUID()}`, handoverId: h.id, guardianId: g.id, seq: i + 1, status: "pending" }).run());
  db.update(handovers).set({ status: "calling", tasksCreatedAt: at }).where(eq(handovers.id, h.id)).run();
  audit(db, null, "handover.tasks_created", tripId, { guardians: gs.map((g) => g.id) }, `Call tasks created for ${gs.length} guardian(s) in priority order`, at);
  tellFamily(db, tripId, "handover_calling", `We are calling to reach you for ${info.firstName}`,
    `Nobody answered at the door after ${HANDOVER_CONFIG.waitBeforeCallsMinutes} minutes. The driver is calling the authorised guardians in order. ${info.firstName} will not be released without a valid code or PIN.`, `ho:${h.id}:calling`, "high", at);
  if (gs.length === 0) escalate(db, h.id, info, tripId, at, "No authorised guardian has a phone number to call.");
}

export function createCallTasks({ db, sqlite }: DbHandle, user: SessionUser | null, routeId: string, tripId: string, nowMs: number = liveNow().getTime()): HandoverView {
  const at = new Date(nowMs).toISOString();
  const { info } = user ? driverOwnsTrip(db, user, routeId, tripId) : { info: tripHandoverInfo(db, tripId)! };
  sqlite.transaction(() => {
    const h = handoverFor(db, tripId);
    if (!h || !h.waitStartedAt) throw new HttpError(409, "wait_not_started", "Tell us nobody came to the door first.");
    if (h.status === "verified") throw new HttpError(409, "already_verified", "This child has already been handed over.");
    if (h.tasksCreatedAt) return; // already created
    const readyAt = Date.parse(h.waitStartedAt) + HANDOVER_CONFIG.waitBeforeCallsMinutes * MIN;
    if (nowMs < readyAt) {
      const secs = Math.ceil((readyAt - nowMs) / 1000);
      throw new HttpError(409, "wait_not_over", `Keep waiting: ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")} left before the app creates the call tasks.`);
    }
    makeTasks(db, h, info, tripId, at);
  })();
  return handoverViewFor(db, tripId, nowMs)!;
}

export function completeTask({ db, sqlite }: DbHandle, user: SessionUser, routeId: string, tripId: string, taskId: string, result: "no_answer" | "reached", nowMs: number = liveNow().getTime()): HandoverView {
  const at = new Date(nowMs).toISOString();
  const { info } = driverOwnsTrip(db, user, routeId, tripId);
  sqlite.transaction(() => {
    const h = handoverFor(db, tripId);
    const task = h ? db.select().from(handoverTasks).where(and(eq(handoverTasks.id, taskId), eq(handoverTasks.handoverId, h.id))).get() : undefined;
    if (!h || !task) throw new HttpError(404, "not_found", "No such call task.");
    if (task.status !== "pending") return;
    db.update(handoverTasks).set({ status: result, doneAt: at, doneByUserId: user.id }).where(eq(handoverTasks.id, task.id)).run();
    audit(db, user.id, "handover.task_done", tripId, { taskId, result }, `Call task ${task.seq}: ${result}`, at);
    const all = db.select().from(handoverTasks).where(eq(handoverTasks.handoverId, h.id)).all();
    const anyReached = all.some((t) => t.status === "reached");
    // Every guardian tried and nobody reached: operations has to take over.
    if (all.every((t) => t.status !== "pending") && !anyReached && h.status !== "escalated") escalate(db, h.id, info, tripId, at, "Every authorised guardian was called and nobody could be reached.");
  })();
  return handoverViewFor(db, tripId, nowMs)!;
}

function escalate(db: Db, handoverId: string, info: TripHandoverInfo, tripId: string, at: string, why: string): void {
  db.update(handovers).set({ status: "escalated", escalatedAt: at }).where(eq(handovers.id, handoverId)).run();
  audit(db, null, "handover.escalated", tripId, { why }, why, at);
  tellOps(db, tripId, "handover_escalated", `No one home: ${info.firstName} cannot be handed over`, `${why} The driver is waiting with ${info.firstName}, who has NOT been released. Contact the guardians and decide the next step.`, `ho:${handoverId}:esc`, at);
  tellFamily(db, tripId, "handover_escalated", `Operations is helping to reach you for ${info.firstName}`, `We could not reach an authorised guardian. Operations has been told and will contact you. ${info.firstName} has not been released.`, `ho:${handoverId}:esc`, "high", at);
  openHandoverIncident(db, tripId, `No one home for ${info.firstName}`, why, at);
}

/** The driver (or the sweep) alerts operations. */
export function alertOps({ db, sqlite }: DbHandle, user: SessionUser, routeId: string, tripId: string, nowMs: number = liveNow().getTime()): HandoverView {
  const at = new Date(nowMs).toISOString();
  const { info } = driverOwnsTrip(db, user, routeId, tripId);
  sqlite.transaction(() => {
    const h = handoverFor(db, tripId);
    if (!h || !h.waitStartedAt) throw new HttpError(409, "wait_not_started", "Tell us nobody came to the door first.");
    if (h.status === "verified") throw new HttpError(409, "already_verified", "This child has already been handed over.");
    if (h.status !== "escalated") escalate(db, h.id, info, tripId, at, "The driver asked operations for help at the door.");
  })();
  return handoverViewFor(db, tripId, nowMs)!;
}

/** Operations issues new codes after checking who is at the door: for a locked or expired handover. Never verifies anyone itself. */
export function reissueHandover({ db, sqlite }: DbHandle, ops: SessionUser, tripId: string, reason: string, nowMs: number = liveNow().getTime()): { sent: number } {
  const at = new Date(nowMs).toISOString();
  const info = tripHandoverInfo(db, tripId);
  const trip = db.select({ state: trips.state }).from(trips).where(eq(trips.id, tripId)).get();
  if (!info?.required || !trip) throw new HttpError(404, "not_found", "No handover for that trip.");
  const h = handoverFor(db, tripId);
  if (h?.status === "verified") throw new HttpError(409, "already_verified", "This child has already been handed over.");
  if (trip.state !== "at_destination") throw new HttpError(409, "not_arrived", "New codes can be issued once the vehicle is at the home.");
  return sqlite.transaction(() => {
    const sent = issueCodes(db, tripId, at, { reissue: true });
    audit(db, ops.id, "handover.reissued", tripId, { sent }, reason, at);
    return { sent };
  })();
}

// ---- The driver's view -----------------------------------------------------------------------------------------------------------

export function handoverViewFor(db: Db, tripId: string, nowMs: number = liveNow().getTime()): HandoverView | null {
  const info = tripHandoverInfo(db, tripId);
  if (!info?.homeDropOff) return null;
  const trip = db.select({ state: trips.state }).from(trips).where(eq(trips.id, tripId)).get();
  const h = handoverFor(db, tripId);
  const arrived = trip?.state === "at_destination";
  const verified = h ? receiverOf(db, h) : null;
  const locked = h?.status === "locked";
  const expired = !!h?.expiresAt && nowMs > Date.parse(h.expiresAt) && h.status !== "verified";
  const status: HandoverStatus = (h?.status as HandoverStatus | undefined) ?? "pending";
  const attemptsLeft = Math.max(0, HANDOVER_CONFIG.maxWrongAttempts - (h?.wrongAttempts ?? 0));
  const tries = `${attemptsLeft} ${attemptsLeft === 1 ? "try" : "tries"}`;
  const canVerify = info.required && arrived && !verified && !locked && !expired;
  const photoCandidates = info.rule === "code_or_photo" && canVerify ? authorisedGuardians(db, info.riderId).map((g) => ({ guardianId: g.id, name: g.name, relation: g.relation, photo: g.photo })) : [];
  const readyAtMs = h?.waitStartedAt ? Date.parse(h.waitStartedAt) + HANDOVER_CONFIG.waitBeforeCallsMinutes * MIN : 0;
  const tasks = h
    ? db.select({ t: handoverTasks, g: guardians }).from(handoverTasks).innerJoin(guardians, eq(guardians.id, handoverTasks.guardianId)).where(eq(handoverTasks.handoverId, h.id)).orderBy(asc(handoverTasks.seq)).all()
        .map(({ t, g }) => ({ id: t.id, seq: t.seq, guardianId: g.id, name: g.name, relation: g.relation, phone: g.phone, status: t.status }))
    : [];

  let message: string;
  if (info.selfDrop) message = `${info.firstName} is set to self-drop: you can drop ${info.firstName} off without a code.`;
  else if (verified) message = `Handover verified: ${info.firstName} is received by ${verified.name}. You can mark the drop-off.`;
  else if (locked) message = `Locked after ${HANDOVER_CONFIG.maxWrongAttempts} wrong tries. Do not hand ${info.firstName} over. Operations and the parent have been alerted.`;
  else if (status === "escalated") message = `Operations has been alerted. Keep ${info.firstName} with you and wait for instructions. Do not hand ${info.firstName} over without a valid code.`;
  else if (expired) message = `The codes expired. Do not hand ${info.firstName} over. Ask operations for new codes.`;
  else if (!arrived) message = h?.codesIssuedAt ? `Codes were sent to the guardians at ${clock(h.codesIssuedAt)} (Demo SMS). Confirm arrival, then ask for the code.` : `Codes are sent to the guardians when you are about ${HANDOVER_CONFIG.etaMinutes} minutes away.`;
  else if (status === "calling") message = "Nobody answered at the door. Call the guardians below, in this order.";
  else if (status === "waiting") message = `Waiting for someone to come to the door. Call tasks appear after ${HANDOVER_CONFIG.waitBeforeCallsMinutes} minutes.`;
  else message = info.rule === "code_or_photo" ? `Ask for the 4-digit code or PIN, or check the person against the guardian photos. ${tries} left.` : `Ask the person at the door for their 4-digit code or the PIN on their receiver card. ${tries} left.`;

  return {
    required: info.required, rule: info.rule, selfDrop: info.selfDrop, status, canVerify, locked, expired, expiresAt: h?.expiresAt ?? null, attemptsLeft, verified, photoCandidates,
    wait: h?.waitStartedAt ? { startedAt: h.waitStartedAt, readyAt: new Date(readyAtMs).toISOString(), ready: nowMs >= readyAtMs } : null, tasks, message,
  };
}

// ---- Background rules ---------------------------------------------------------------------------------------------------------------

/**
 * Applies the waiting rules without anyone pressing a button: after 5 minutes at the door the call tasks appear, and if the calls have not
 * resolved 10 minutes later, operations is alerted. Takes the time as an argument so it can be tested.
 */
export function sweepHandovers({ db, sqlite }: DbHandle, bus: LiveBus | null, nowMs: number): number {
  let changed = 0;
  const at = new Date(nowMs).toISOString();
  const rows = db.select().from(handovers).where(inArray(handovers.status, ["waiting", "calling"])).orderBy(desc(handovers.createdAt)).all();
  for (const h of rows) {
    const info = tripHandoverInfo(db, h.tripId);
    if (!info?.required) continue;
    sqlite.transaction(() => {
      const fresh = handoverFor(db, h.tripId)!;
      if (fresh.status === "waiting" && fresh.waitStartedAt && nowMs >= Date.parse(fresh.waitStartedAt) + HANDOVER_CONFIG.waitBeforeCallsMinutes * MIN) {
        makeTasks(db, fresh, info, h.tripId, at);
        changed++;
      } else if (fresh.status === "calling" && fresh.tasksCreatedAt && nowMs >= Date.parse(fresh.tasksCreatedAt) + HANDOVER_CONFIG.escalateAfterTasksMinutes * MIN) {
        escalate(db, fresh.id, info, h.tripId, at, `Nobody has come for ${info.firstName} ${HANDOVER_CONFIG.escalateAfterTasksMinutes} minutes after the guardians were called.`);
        changed++;
      }
    })();
  }
  if (changed > 0 && bus) bus.toRooms([rooms.ops], SOCKET_EVENTS.opsIncident, { incidentId: null, status: "open", outcome: "handover" });
  return changed;
}

