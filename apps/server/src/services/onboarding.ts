import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  CONSENT_VERSION, PRICING_CONFIG, SELF_DROP_MIN_AGE, STEP_SCHEMAS, DistanceOutOfRangeError, addDays, addMinutes, confirmSchema, inServiceArea,
  quoteMonthly, type DraftView, type GuardiansStep, type PathKind, type PlacePick, type Quote, type QuoteOption, type RideMode,
  type SchoolAbout, type SchoolSchedule, type SchoolService, type EmployerStep, type SessionUser, type ShiftStep, type VehicleType,
  type WorkAbout, type WorkSchedule,
} from "@rasta/shared";
import { now, todayIst } from "../clock.js";
import type { Db } from "../db/client.js";
import {
  auditLogs, children, consents, guardians, invoices, notifications, onboardingDrafts, organisations, payments, places, riders, safetyContacts,
  subscriptions, users, waitlistEntries,
} from "../db/schema.js";
import { HttpError, zodDetails } from "../http.js";
import { riderIdsForUser } from "./access.js";
import { getOrganisation } from "./places.js";

type Steps = Record<string, unknown>;

const id = (prefix: string) => `${prefix}_${randomUUID().slice(0, 8)}`;

function rowToView(row: typeof onboardingDrafts.$inferSelect): DraftView {
  return { id: row.id, path: row.path, step: row.step, status: row.status, data: JSON.parse(row.data) as Steps };
}

export function getDraft(db: Db, userId: string): DraftView | null {
  const row = db.select().from(onboardingDrafts).where(eq(onboardingDrafts.userId, userId)).get();
  return row ? rowToView(row) : null;
}

export function hasSubscription(db: Db, user: SessionUser): boolean {
  const ids = riderIdsForUser(db, user);
  if (ids.length === 0) return false;
  return db.select({ id: subscriptions.id, riderId: subscriptions.riderId }).from(subscriptions).all().some((s) => ids.includes(s.riderId));
}

/** Start (or restart on a different path) the user's onboarding. A finished draft is replaced by a fresh one. */
export function startDraft(db: Db, user: SessionUser, path: PathKind): DraftView {
  const existing = db.select().from(onboardingDrafts).where(eq(onboardingDrafts.userId, user.id)).get();
  if (existing && existing.status === "in_progress" && existing.path === path) return rowToView(existing);
  const fresh = { id: id("onb"), userId: user.id, path, step: 1, status: "in_progress" as const, data: "{}", result: null, updatedAt: now().toISOString() };
  if (existing) db.update(onboardingDrafts).set(fresh).where(eq(onboardingDrafts.userId, user.id)).run();
  else db.insert(onboardingDrafts).values(fresh).run();
  return getDraft(db, user.id)!;
}

export function discardDraft(db: Db, userId: string): void {
  db.delete(onboardingDrafts).where(eq(onboardingDrafts.userId, userId)).run();
}

const requireOpenDraft = (db: Db, userId: string, path?: PathKind): DraftView => {
  const draft = getDraft(db, userId);
  if (!draft) throw new HttpError(404, "no_draft", "Choose what this commute is for first.");
  if (draft.status !== "in_progress") throw new HttpError(409, "draft_closed", "This onboarding is already finished. Start a new one to add another commute.");
  if (path && draft.path !== path) throw new HttpError(409, "path_mismatch", "This draft is for a different kind of commute.");
  return draft;
};

const stepData = <T>(draft: DraftView, step: number): T | undefined => draft.data[String(step)] as T | undefined;

const REQUIRED_BEFORE: Record<PathKind, Record<number, number[]>> = {
  school: { 1: [], 2: [1], 3: [1, 2], 4: [1, 2, 3], 5: [1, 2, 3, 4] },
  work: { 1: [], 2: [1], 3: [1, 2], 4: [1, 2, 3], 5: [1, 2, 3, 4] },
};

function assertStartDate(startDate: string) {
  if (startDate <= todayIst()) {
    throw new HttpError(400, "validation_failed", "The start date must be tomorrow or later, because trips are planned the night before.", [{ path: "startDate", message: "Pick tomorrow or a later date" }]);
  }
}

function assertInArea(place: PlacePick) {
  if (!inServiceArea(place)) {
    throw new HttpError(422, "out_of_area", "This address is outside our pilot service area, so we can't offer a route here yet. You can join the waitlist and we'll tell you when a route opens.");
  }
}

/** Validate one step with its zod schema plus the cross-checks that need the database or earlier steps. Returns the parsed data. */
export function saveStep(db: Db, user: SessionUser, input: { path: PathKind; step: number; data: unknown }): DraftView {
  const draft = requireOpenDraft(db, user.id, input.path);
  const schema = (STEP_SCHEMAS[input.path] as Record<number, { safeParse: (v: unknown) => { success: true; data: unknown } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }>)[input.step];
  if (!schema) throw new HttpError(400, "bad_step", "That step cannot be saved.");
  for (const needed of REQUIRED_BEFORE[input.path][input.step] ?? []) {
    if (!draft.data[String(needed)]) throw new HttpError(409, "step_out_of_order", `Finish step ${needed} first.`);
  }
  const parsed = schema.safeParse(input.data);
  if (!parsed.success) throw new HttpError(400, "validation_failed", parsed.error.issues.map((i) => i.message).join("; "), zodDetails(parsed.error));
  const data = parsed.data;

  if (input.path === "school") {
    if (input.step === 1) {
      const org = getOrganisation(db, (data as SchoolAbout).child.schoolId);
      if (!org || org.type !== "school") throw new HttpError(400, "validation_failed", "That school is not on our list.", [{ path: "child.schoolId", message: "Pick a school from the list, or ask us to add yours" }]);
    }
    if (input.step === 3) {
      const g = data as GuardiansStep;
      const age = stepData<SchoolAbout>(draft, 1)!.child.age;
      if (g.handoverRule === "self_drop" && (age < SELF_DROP_MIN_AGE || !g.selfDropConsent)) {
        throw new HttpError(400, "validation_failed", `Self-drop is only for children aged ${SELF_DROP_MIN_AGE} or older, and needs your explicit consent.`, [{ path: "handoverRule", message: `Self-drop needs age ${SELF_DROP_MIN_AGE}+ and your consent` }]);
      }
    }
    if (input.step === 4) assertStartDate((data as SchoolSchedule).startDate);
  } else {
    if (input.step === 3) {
      const org = getOrganisation(db, (data as EmployerStep).organisationId);
      if (!org || org.type !== "company") throw new HttpError(400, "validation_failed", "That employer is not on our list.", [{ path: "organisationId", message: "Pick your employer or enter the code your HR gave you" }]);
    }
    if (input.step === 5) assertStartDate((data as WorkSchedule).startDate);
  }
  if (input.step === 2) assertInArea((data as { place: PlacePick }).place);

  const merged = { ...draft.data, [String(input.step)]: data };
  db.update(onboardingDrafts)
    .set({ data: JSON.stringify(merged), step: Math.max(draft.step, Math.min(input.step + 1, 6)), updatedAt: now().toISOString() })
    .where(eq(onboardingDrafts.id, draft.id))
    .run();
  return getDraft(db, user.id)!;
}

// ---- Quote ------------------------------------------------------------------------------------------------

interface PlanFacts {
  path: PathKind;
  home: PlacePick;
  destination: { lat: number; lng: number; orgId: string };
  weekdays: number[];
  legs: 1 | 2;
  vehicle?: VehicleType;
  mode?: RideMode;
}

function planFacts(db: Db, draft: DraftView): PlanFacts {
  const need = draft.path === "school" ? [2, 4] : [2, 3, 4, 5];
  for (const n of need) if (!draft.data[String(n)]) throw new HttpError(409, "step_out_of_order", `Finish step ${n} first.`);
  const home = (draft.data["2"] as { place: PlacePick }).place;
  if (draft.path === "school") {
    const about = draft.data["1"] as SchoolAbout | undefined;
    if (!about) throw new HttpError(409, "step_out_of_order", "Finish step 1 first.");
    const schedule = draft.data["4"] as SchoolSchedule;
    const service = draft.data["5"] as SchoolService | undefined;
    const site = getOrganisation(db, about.child.schoolId)?.site;
    if (!site) throw new HttpError(400, "validation_failed", "Your school has no drop point on file yet.");
    return { path: "school", home, destination: { lat: site.lat, lng: site.lng, orgId: about.child.schoolId }, weekdays: schedule.weekdays, legs: schedule.returnEnabled ? 2 : 1, vehicle: service?.vehicle, mode: service?.mode };
  }
  const employer = draft.data["3"] as EmployerStep;
  const shift = draft.data["4"] as ShiftStep;
  const schedule = draft.data["5"] as WorkSchedule;
  const site = getOrganisation(db, employer.organisationId)?.site;
  if (!site) throw new HttpError(400, "validation_failed", "Your work site has no location on file yet.");
  // While the HR roster is pending, price on a typical Monday to Friday week and say so in the assumptions.
  const weekdays = shift.scheduleSource === "fixed" ? shift.weekdays : [1, 2, 3, 4, 5];
  return { path: "work", home, destination: { lat: site.lat, lng: site.lng, orgId: employer.organisationId }, weekdays, legs: schedule.returnEnabled ? 2 : 1, vehicle: schedule.vehicle, mode: schedule.mode };
}

function priceFor(facts: PlanFacts, vehicle: VehicleType, mode: RideMode): Quote {
  try {
    return quoteMonthly({ from: facts.home, to: facts.destination, vehicle, mode, daysPerWeek: facts.weekdays.length, legs: facts.legs });
  } catch (e) {
    if (e instanceof DistanceOutOfRangeError) throw new HttpError(422, "distance_out_of_range", "This trip is longer than our current price bands cover, so we can't quote it yet.");
    throw e;
  }
}

/** Server-authoritative price options from the saved draft. School shows every option as plan cards. */
export function quoteFromDraft(db: Db, user: SessionUser): { options: QuoteOption[]; selected: { vehicle: VehicleType; mode: RideMode } | null } {
  const draft = requireOpenDraft(db, user.id);
  const facts = planFacts(db, draft);
  const vehicles: VehicleType[] = facts.path === "school" ? ["auto", "van"] : ["auto", "van", "car"];
  const options: QuoteOption[] = [];
  for (const vehicle of vehicles) for (const mode of ["solo", "pool"] as RideMode[]) options.push({ vehicle, mode, quote: priceFor(facts, vehicle, mode) });
  return { options, selected: facts.vehicle && facts.mode ? { vehicle: facts.vehicle, mode: facts.mode } : null };
}

// ---- Confirm ---------------------------------------------------------------------------------------------------

export interface ConfirmResult {
  subscriptionId: string;
  riderId: string;
  totalPaise: number;
}

/** Last day of the first billing period: one month from the start date. */
function periodEnd(startDate: string): string {
  const d = new Date(`${startDate}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return addDays(d.toISOString().slice(0, 10), -1);
}

export function confirmOnboarding(db: Db, user: SessionUser, body: unknown): ConfirmResult {
  const parsedBody = confirmSchema.safeParse(body);
  if (!parsedBody.success) throw new HttpError(400, "validation_failed", parsedBody.error.issues.map((i) => i.message).join("; "), zodDetails(parsedBody.error));

  const row = db.select().from(onboardingDrafts).where(eq(onboardingDrafts.userId, user.id)).get();
  if (!row) throw new HttpError(404, "no_draft", "Choose what this commute is for first.");
  // Retried confirm: same answer, nothing created twice.
  if (row.status === "completed" && row.result) return JSON.parse(row.result) as ConfirmResult;
  if (row.status !== "in_progress") throw new HttpError(409, "draft_closed", "This onboarding is no longer open.");
  const draft = rowToView(row);

  // Re-validate every saved step so a tampered or stale draft can never create a subscription.
  const schemas = STEP_SCHEMAS[draft.path] as Record<number, { safeParse: (v: unknown) => { success: boolean } }>;
  for (let step = 1; step <= 5; step++) {
    const saved = draft.data[String(step)];
    if (!saved || !schemas[step]!.safeParse(saved).success) throw new HttpError(409, "step_incomplete", `Step ${step} is missing or no longer valid. Go back and check it.`);
  }
  const facts = planFacts(db, draft);
  assertInArea(facts.home);
  if (!facts.vehicle || !facts.mode) throw new HttpError(409, "step_incomplete", "Choose a ride type first.");
  const quote = priceFor(facts, facts.vehicle, facts.mode);
  const at = now().toISOString();
  const alreadyRider = riderIdsForUser(db, user).length > 0;
  // The destination is the organisation's own site place.
  const orgPlaceId = db.select({ placeId: organisations.placeId }).from(organisations).where(eq(organisations.id, facts.destination.orgId)).get()?.placeId;
  if (!orgPlaceId) throw new HttpError(500, "internal_error", "Destination place is missing.");

  return db.transaction((tx) => {
    const isSchool = draft.path === "school";
    const about = isSchool ? (draft.data["1"] as SchoolAbout) : (draft.data["1"] as WorkAbout);
    const parentName = isSchool ? (about as SchoolAbout).parentName : (about as WorkAbout).name;

    // Account: a new family account becomes a parent; the name from "about you" is saved.
    tx.update(users).set({ name: parentName, ...(isSchool && !alreadyRider && user.role === "adult" ? { role: "parent" as const } : {}) }).where(eq(users.id, user.id)).run();
    const userRow = tx.select().from(users).where(eq(users.id, user.id)).get()!;

    const homePick = facts.home;
    const homeId = id("pl");
    tx.insert(places).values({ id: homeId, label: homePick.label, kind: "home", address: homePick.address, locality: homePick.locality, lat: homePick.lat, lng: homePick.lng, gateNote: homePick.gateNote ?? null, searchable: false, ownerUserId: user.id }).run();
    const riderId = id("rdr");
    let scheduleRow: { weekdays: number[]; outbound: string; ret: string | null; start: string; end: string | null };
    if (isSchool) {
      const a = about as SchoolAbout;
      const sched = draft.data["4"] as SchoolSchedule;
      scheduleRow = { weekdays: sched.weekdays, outbound: sched.outboundTime, ret: sched.returnEnabled ? sched.returnTime! : null, start: sched.startDate, end: sched.endDate };
      const gs = draft.data["3"] as GuardiansStep;
      tx.insert(riders).values({ id: riderId, kind: "child", name: a.child.name, age: a.child.age, userId: null, organisationId: a.child.schoolId, homePlaceId: homeId, createdAt: at }).run();
      tx.insert(children).values({ riderId, schoolId: a.child.schoolId, grade: a.child.grade, section: a.child.section ?? null, handoverRule: gs.handoverRule, familyKey: `fam_${user.id}` }).run();
      // The account holder is always guardian 1; extra guardians follow in priority order.
      tx.insert(guardians).values({ id: id("gd"), childRiderId: riderId, userId: user.id, name: a.parentName, phone: userRow.phone, relation: a.relation, isPrimary: true, priority: 1, authorisedHandover: true }).run();
      gs.guardians.forEach((g, i) => tx.insert(guardians).values({ id: id("gd"), childRiderId: riderId, userId: null, name: g.name, phone: g.phone, relation: g.relation, isPrimary: false, priority: i + 2, authorisedHandover: g.authorisedHandover }).run());
      const consentScopes: ("location_tracking" | "data_processing" | "pooling" | "self_drop")[] = ["location_tracking", "data_processing"];
      if (facts.mode === "pool") consentScopes.push("pooling");
      if (gs.handoverRule === "self_drop") consentScopes.push("self_drop");
      for (const scope of consentScopes) tx.insert(consents).values({ id: id("con"), subjectRiderId: riderId, consentingUserId: user.id, scope, version: CONSENT_VERSION, grantedAt: at }).run();
    } else {
      const a = about as WorkAbout;
      const shift = draft.data["4"] as ShiftStep;
      const sched = draft.data["5"] as WorkSchedule;
      scheduleRow = { weekdays: shift.scheduleSource === "fixed" ? shift.weekdays : [], outbound: sched.outboundTime, ret: sched.returnEnabled ? sched.returnTime! : null, start: sched.startDate, end: sched.endDate };
      tx.insert(riders).values({ id: riderId, kind: "adult", name: a.name, age: a.age, userId: user.id, organisationId: facts.destination.orgId, homePlaceId: homeId, createdAt: at }).run();
      if (sched.safetyContact) tx.insert(safetyContacts).values({ id: id("sc"), riderId, name: sched.safetyContact.name, phone: sched.safetyContact.phone, createdAt: at }).run();
      const scopes: ("location_tracking" | "data_processing" | "pooling")[] = ["location_tracking", "data_processing"];
      if (facts.mode === "pool") scopes.push("pooling");
      for (const scope of scopes) tx.insert(consents).values({ id: id("con"), subjectRiderId: riderId, consentingUserId: user.id, scope, version: CONSENT_VERSION, grantedAt: at }).run();
    }

    const shift = !isSchool ? (draft.data["4"] as ShiftStep) : null;
    const window = PRICING_CONFIG.pickupWindowMinutes;
    const subscriptionId = id("sub");
    tx.insert(subscriptions).values({
      id: subscriptionId, riderId, ownerUserId: user.id,
      plan: isSchool ? (scheduleRow.ret ? "school_return" : "fixed_commute") : shift!.scheduleSource === "hr_roster" ? "corporate_roster" : "fixed_commute",
      state: "active", originPlaceId: homeId, destinationPlaceId: orgPlaceId,
      serviceDays: JSON.stringify(scheduleRow.weekdays),
      outboundStart: scheduleRow.outbound, outboundEnd: addMinutes(scheduleRow.outbound, window),
      returnStart: scheduleRow.ret, returnEnd: scheduleRow.ret ? addMinutes(scheduleRow.ret, window) : null,
      shiftType: shift?.shiftType ?? null, scheduleSource: shift?.scheduleSource ?? "fixed",
      vehicleClass: facts.vehicle!, mode: facts.mode!, poolId: null,
      monthlyPricePaise: quote.basePaise, startDate: scheduleRow.start, endDate: scheduleRow.end, createdAt: at,
    }).run();

    // Simulated invoice and payment. Nothing here moves real money.
    const invoiceId = id("inv");
    tx.insert(invoices).values({
      id: invoiceId, subscriptionId, periodStart: scheduleRow.start, periodEnd: periodEnd(scheduleRow.start), amountPaise: quote.basePaise,
      taxPaise: quote.taxPaise, taxPercent: quote.taxPercent, creditsAppliedPaise: 0, status: "paid", simulated: true, paidAt: at,
    }).run();
    tx.insert(payments).values({ id: id("pay"), invoiceId, amountPaise: quote.totalPaise, status: "successful", simulated: true, idempotencyKey: `onboarding:${draft.id}`, createdAt: at }).run();

    tx.insert(notifications).values({
      id: id("nt"), userId: user.id, tripId: null, type: "plan_active", title: "Your commute plan is active",
      body: `We'll prepare your first trip and show the assigned driver once it is confirmed. Demo payment of ₹${(quote.totalPaise / 100).toLocaleString("en-IN")} recorded.`,
      dedupeKey: `onboarding:${draft.id}:${user.id}`, readAt: null, createdAt: at,
    }).run();
    tx.insert(auditLogs).values({
      id: id("aud"), actorUserId: user.id, action: "onboarding.confirmed", entityType: "subscription", entityId: subscriptionId,
      before: null, after: JSON.stringify({ path: draft.path, riderId, mode: facts.mode, vehicle: facts.vehicle, basePaise: quote.basePaise }), reason: "Subscription created from onboarding (Demo payment)", createdAt: at,
    }).run();

    const result: ConfirmResult = { subscriptionId, riderId, totalPaise: quote.totalPaise };
    tx.update(onboardingDrafts).set({ status: "completed", result: JSON.stringify(result), updatedAt: at }).where(eq(onboardingDrafts.id, draft.id)).run();
    return result;
  });
}

// ---- Waitlist --------------------------------------------------------------------------------------------------------

export function joinWaitlist(db: Db, user: SessionUser, input: { reason: "out_of_area" | "school_not_listed" | "employer_not_listed"; note?: string | undefined; place?: { address: string; lat: number; lng: number } | undefined }) {
  const draft = requireOpenDraft(db, user.id);
  const place = input.place ?? (draft.data["2"] as { place?: PlacePick } | undefined)?.place;
  const entryId = id("wl");
  db.insert(waitlistEntries).values({
    id: entryId, userId: user.id, reason: input.reason, path: draft.path, note: input.note ?? null,
    address: place?.address ?? null, lat: place?.lat ?? null, lng: place?.lng ?? null, requested: JSON.stringify(draft.data), status: "waiting", createdAt: now().toISOString(),
  }).run();
  // The draft stays open so the user can try another address, school or employer without losing their answers.
  return { id: entryId, status: "waiting" as const };
}
