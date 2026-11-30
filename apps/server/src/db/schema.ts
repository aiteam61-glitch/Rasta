import { sql } from "drizzle-orm";
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/**
 * Conventions
 * - Text primary keys. Seed uses stable readable ids so runs are deterministic.
 * - Timestamps are ISO-8601 UTC strings. Dates are "YYYY-MM-DD", times of day are "HH:MM" (local, Asia/Kolkata).
 * - Money is integer paise.
 * - Enum-like text columns use the allowed values documented beside them.
 */

const createdAt = () => text("created_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`);

// ---- Identity, tenants, sessions ------------------------------------------------------------

export const organisations = sqliteTable(
  "organisations",
  {
    id: text("id").primaryKey(),
    type: text("type", { enum: ["school", "company"] }).notNull(),
    name: text("name").notNull(),
    placeId: text("place_id"),
    /** Code an employer's HR gives to employees so they can find the company (demo placeholder). */
    joinCode: text("join_code"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("organisations_join_code_uq").on(t.joinCode)],
);

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    phone: text("phone").notNull(), // E.164, fictitious in demo
    name: text("name").notNull(),
    role: text("role", { enum: ["parent", "adult", "driver", "school_admin", "hr_admin", "ops_admin"] }).notNull(),
    /** Tenant for school_admin / hr_admin; null for everyone else. */
    organisationId: text("organisation_id").references(() => organisations.id),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("users_phone_uq").on(t.phone)],
);

export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    /** SHA-256 of the opaque cookie token; the raw token is never stored. */
    tokenHash: text("token_hash").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    method: text("method", { enum: ["demo_otp", "demo_switch"] }).notNull(),
    createdAt: createdAt(),
    expiresAt: text("expires_at").notNull(),
  },
  (t) => [uniqueIndex("sessions_token_uq").on(t.tokenHash), index("sessions_user_idx").on(t.userId)],
);

// ---- Places ---------------------------------------------------------------------------------

export const places = sqliteTable("places", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  kind: text("kind", { enum: ["home", "school", "workplace", "depot", "stop", "landmark"] }).notNull(),
  address: text("address").notNull(),
  locality: text("locality").notNull(),
  lat: real("lat").notNull(),
  lng: real("lng").notNull(),
  /** "Blue gate, opposite the temple": helps the driver find the exact pickup point. */
  gateNote: text("gate_note"),
  /** Only public landmarks and sample addresses are searchable; private homes never are. */
  searchable: integer("searchable", { mode: "boolean" }).notNull().default(false),
  /** Set for places a rider saved during onboarding. */
  ownerUserId: text("owner_user_id"),
});

// ---- Riders, children, guardians, consent -----------------------------------------------------

export const riders = sqliteTable(
  "riders",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["child", "adult"] }).notNull(),
    name: text("name").notNull(),
    age: integer("age"),
    /** Adult riders are their own user; children have no account in the MVP. */
    userId: text("user_id").references(() => users.id),
    organisationId: text("organisation_id").references(() => organisations.id), // school or employer
    homePlaceId: text("home_place_id").references(() => places.id),
    createdAt: createdAt(),
  },
  (t) => [index("riders_user_idx").on(t.userId), index("riders_org_idx").on(t.organisationId)],
);

export const children = sqliteTable("children", {
  riderId: text("rider_id")
    .primaryKey()
    .references(() => riders.id),
  schoolId: text("school_id")
    .notNull()
    .references(() => organisations.id),
  grade: integer("grade").notNull(),
  section: text("section"),
  /** How the child is handed over at home (Simple PRD section 7). */
  handoverRule: text("handover_rule", { enum: ["code_required", "code_or_photo", "self_drop"] }).notNull().default("code_required"),
  /** Siblings share a family_key; used for sibling grouping and household access checks. */
  familyKey: text("family_key").notNull(),
});

export const guardians = sqliteTable(
  "guardians",
  {
    id: text("id").primaryKey(),
    childRiderId: text("child_rider_id")
      .notNull()
      .references(() => riders.id),
    /** Set when the guardian has an account (a parent user). Null for authorised contacts without an account. */
    userId: text("user_id").references(() => users.id),
    name: text("name").notNull(),
    phone: text("phone").notNull(),
    relation: text("relation").notNull(),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    /** Order in which guardians are called when nobody answers at the door (1 = first). */
    priority: integer("priority").notNull().default(1),
    /** May complete the evening handover (demo verification flow). */
    authorisedHandover: integer("authorised_handover", { mode: "boolean" }).notNull().default(true),
    /** A small image as a data URL. Null means the app shows initials, labelled as a demo placeholder. */
    photo: text("photo"),
    /** Hash of the fixed PIN printed on this guardian's receiver card (for guardians without a phone). Never the PIN itself. */
    pinHash: text("pin_hash"),
    pinSetAt: text("pin_set_at"),
  },
  (t) => [index("guardians_child_idx").on(t.childRiderId), index("guardians_user_idx").on(t.userId)],
);

export const consents = sqliteTable(
  "consents",
  {
    id: text("id").primaryKey(),
    subjectRiderId: text("subject_rider_id")
      .notNull()
      .references(() => riders.id),
    consentingUserId: text("consenting_user_id")
      .notNull()
      .references(() => users.id),
    scope: text("scope", { enum: ["location_tracking", "pooling", "data_processing", "self_drop"] }).notNull(),
    version: text("version").notNull(),
    grantedAt: text("granted_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (t) => [index("consents_subject_idx").on(t.subjectRiderId)],
);

// ---- Calendars and rosters ----------------------------------------------------------------------

export const calendarEntries = sqliteTable(
  "calendar_entries",
  {
    id: text("id").primaryKey(),
    organisationId: text("organisation_id")
      .notNull()
      .references(() => organisations.id),
    date: text("date").notNull(),
    type: text("type", { enum: ["holiday", "exam", "half_day", "closure"] }).notNull(),
    note: text("note").notNull(),
    /** For half_day / exam: adjusted dismissal time ("HH:MM"). */
    dismissalTime: text("dismissal_time"),
  },
  (t) => [uniqueIndex("calendar_org_date_uq").on(t.organisationId, t.date)],
);

/** One row per employee per date: the monthly roster. */
export const rosters = sqliteTable(
  "rosters",
  {
    id: text("id").primaryKey(),
    organisationId: text("organisation_id")
      .notNull()
      .references(() => organisations.id),
    riderId: text("rider_id")
      .notNull()
      .references(() => riders.id),
    month: text("month").notNull(), // YYYY-MM
    date: text("date").notNull(),
    shift: text("shift", { enum: ["day", "evening", "night", "weekly_off", "leave"] }).notNull(),
    shiftStart: text("shift_start"),
    shiftEnd: text("shift_end"),
    note: text("note"),
  },
  (t) => [uniqueIndex("rosters_rider_date_uq").on(t.riderId, t.date), index("rosters_org_month_idx").on(t.organisationId, t.month)],
);

// ---- Supply: drivers, vehicles, documents ------------------------------------------------------------

export const vehicles = sqliteTable("vehicles", {
  id: text("id").primaryKey(),
  type: text("type", { enum: ["auto", "van", "car"] }).notNull(),
  registration: text("registration").notNull(), // placeholder registration, not real
  /** Usable passenger seats, excluding the driver. */
  capacity: integer("capacity").notNull(),
  state: text("state", { enum: ["active", "unavailable", "suspended", "retired"] }).notNull(),
});

export const drivers = sqliteTable(
  "drivers",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    state: text("state", {
      enum: ["invited", "documents_pending", "under_review", "approved", "unavailable", "suspended", "inactive"],
    }).notNull(),
    isStandby: integer("is_standby", { mode: "boolean" }).notNull().default(false),
    vehicleId: text("vehicle_id").references(() => vehicles.id),
    /** Seeded 0-1 reliability score (demo data). */
    reliability: real("reliability").notNull(),
    homePlaceId: text("home_place_id").references(() => places.id),
  },
  (t) => [uniqueIndex("drivers_user_uq").on(t.userId)],
);

export const documents = sqliteTable(
  "documents",
  {
    id: text("id").primaryKey(),
    ownerType: text("owner_type", { enum: ["driver", "vehicle"] }).notNull(),
    ownerId: text("owner_id").notNull(),
    docType: text("doc_type", { enum: ["licence", "badge", "insurance", "permit", "fitness"] }).notNull(),
    /** Placeholder reference, never a real document number. */
    reference: text("reference").notNull(),
    validUntil: text("valid_until").notNull(),
    status: text("status", { enum: ["valid", "expired", "under_review", "missing"] }).notNull(),
  },
  (t) => [index("documents_owner_idx").on(t.ownerType, t.ownerId)],
);

// ---- Pools -----------------------------------------------------------------------------------------

export const pools = sqliteTable("pools", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["school", "commute"] }).notNull(),
  status: text("status", { enum: ["active", "paused"] }).notNull(),
  maxDetourMinutes: integer("max_detour_minutes").notNull(),
});

export const poolApprovals = sqliteTable(
  "pool_approvals",
  {
    id: text("id").primaryKey(),
    poolId: text("pool_id")
      .notNull()
      .references(() => pools.id),
    riderId: text("rider_id")
      .notNull()
      .references(() => riders.id),
    approvedByUserId: text("approved_by_user_id")
      .notNull()
      .references(() => users.id),
    approvedAt: text("approved_at").notNull(),
  },
  (t) => [uniqueIndex("pool_approvals_uq").on(t.poolId, t.riderId)],
);

// ---- Subscriptions and billing -------------------------------------------------------------------------

export const subscriptions = sqliteTable(
  "subscriptions",
  {
    id: text("id").primaryKey(),
    riderId: text("rider_id")
      .notNull()
      .references(() => riders.id),
    /** Who manages and pays: the parent, or the adult rider. */
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id),
    plan: text("plan", { enum: ["fixed_commute", "school_return", "corporate_roster", "flexible_days", "direct_low_pooling"] }).notNull(),
    state: text("state", {
      enum: ["draft", "pending_confirmation", "active", "paused", "payment_overdue", "cancellation_pending", "cancelled", "expired"],
    }).notNull(),
    originPlaceId: text("origin_place_id")
      .notNull()
      .references(() => places.id),
    destinationPlaceId: text("destination_place_id")
      .notNull()
      .references(() => places.id),
    /** JSON array of ISO weekdays, 1 = Monday. Roster plans derive days from rosters instead. */
    serviceDays: text("service_days").notNull(),
    /** Outbound (origin to destination) pickup window, "HH:MM". */
    outboundStart: text("outbound_start").notNull(),
    outboundEnd: text("outbound_end").notNull(),
    /** Return pickup window at the destination, "HH:MM". Null when the return trip is switched off. */
    returnStart: text("return_start"),
    returnEnd: text("return_end"),
    /** Work plans: day, evening or night. Night shifts return on the morning after. */
    shiftType: text("shift_type", { enum: ["day", "evening", "night"] }),
    /** fixed: the rider's own weekdays. hr_roster: trips follow the employer's roster once it arrives. */
    scheduleSource: text("schedule_source", { enum: ["fixed", "hr_roster"] }).notNull().default("fixed"),
    vehicleClass: text("vehicle_class", { enum: ["auto", "van", "car"] }).notNull(),
    mode: text("mode", { enum: ["solo", "pool"] }).notNull(),
    poolId: text("pool_id").references(() => pools.id),
    monthlyPricePaise: integer("monthly_price_paise").notNull(),
    startDate: text("start_date").notNull(),
    endDate: text("end_date"),
    createdAt: createdAt(),
  },
  (t) => [index("subscriptions_rider_idx").on(t.riderId), index("subscriptions_owner_idx").on(t.ownerUserId)],
);

export const invoices = sqliteTable(
  "invoices",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => subscriptions.id),
    periodStart: text("period_start").notNull(),
    periodEnd: text("period_end").notNull(),
    /** Base amount before tax. */
    amountPaise: integer("amount_paise").notNull(),
    /** Placeholder tax line (configurable percentage; real treatment needs a tax advisor). */
    taxPaise: integer("tax_paise").notNull().default(0),
    taxPercent: real("tax_percent").notNull().default(0),
    creditsAppliedPaise: integer("credits_applied_paise").notNull().default(0),
    status: text("status", { enum: ["preview", "pending", "paid", "failed", "refunded", "disputed"] }).notNull(),
    /** Always true in the prototype: payments are simulated and shown with a Demo label. */
    simulated: integer("simulated", { mode: "boolean" }).notNull().default(true),
    paidAt: text("paid_at"),
  },
  (t) => [uniqueIndex("invoices_sub_period_uq").on(t.subscriptionId, t.periodStart)],
);

/** Append-only credit ledger. Corrections are new rows with reversal_of set. */
export const credits = sqliteTable(
  "credits",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => subscriptions.id),
    tripId: text("trip_id"),
    reason: text("reason").notNull(),
    amountPaise: integer("amount_paise").notNull(),
    actorUserId: text("actor_user_id").references(() => users.id),
    reversalOf: text("reversal_of"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("credits_sub_idx").on(t.subscriptionId)],
);

// ---- Trips, routes, events, tracking --------------------------------------------------------------------

export const routePlans = sqliteTable(
  "route_plans",
  {
    id: text("id").primaryKey(),
    serviceDate: text("service_date").notNull(),
    direction: text("direction", { enum: ["outbound", "return"] }).notNull(),
    driverId: text("driver_id").references(() => drivers.id),
    vehicleId: text("vehicle_id").references(() => vehicles.id),
    status: text("status", { enum: ["draft", "published", "locked", "completed", "cancelled"] }).notNull(),
    /** Human-readable assignment rationale (PRD DSP-05). */
    explanation: text("explanation").notNull(),
    /** The planner run that created this plan, when there was one. */
    plannerRunId: text("planner_run_id"),
    /** The driver's total planner score (0 to 1). */
    score: real("score"),
    /** When the route starts (driver leaves for the first stop) and ends, ISO UTC. Used to keep a driver off overlapping routes. */
    startsAt: text("starts_at"),
    endsAt: text("ends_at"),
    /** Cached route geometry: JSON [{lat,lng}] from the driver's home through every stop. The simulator drives along it (Demo: straight segments, no routing service). */
    waypoints: text("waypoints"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("route_plans_date_idx").on(t.serviceDate), index("route_plans_driver_idx").on(t.driverId)],
);

export const trips = sqliteTable(
  "trips",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => subscriptions.id),
    riderId: text("rider_id")
      .notNull()
      .references(() => riders.id),
    serviceDate: text("service_date").notNull(),
    direction: text("direction", { enum: ["outbound", "return"] }).notNull(),
    windowStart: text("window_start").notNull(),
    windowEnd: text("window_end").notNull(),
    /** Days after service_date on which the pickup window happens. 1 for the morning return of a night shift, which still belongs to the shift's start date. */
    dayOffset: integer("day_offset").notNull().default(0),
    state: text("state", {
      enum: [
        "scheduled", "assigned", "reassigned", "en_route", "at_pickup", "boarded", "in_transit",
        "at_destination", "completed", "skipped", "cancelled", "no_show", "exception",
      ],
    }).notNull(),
    routePlanId: text("route_plan_id").references(() => routePlans.id),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("trips_sub_date_dir_uq").on(t.subscriptionId, t.serviceDate, t.direction),
    index("trips_rider_date_idx").on(t.riderId, t.serviceDate),
    index("trips_plan_idx").on(t.routePlanId),
  ],
);

export const routeStops = sqliteTable(
  "route_stops",
  {
    id: text("id").primaryKey(),
    routePlanId: text("route_plan_id")
      .notNull()
      .references(() => routePlans.id),
    tripId: text("trip_id").references(() => trips.id),
    seq: integer("seq").notNull(),
    placeId: text("place_id")
      .notNull()
      .references(() => places.id),
    stopType: text("stop_type", { enum: ["pickup", "dropoff"] }).notNull(),
    plannedTime: text("planned_time").notNull(), // ISO UTC
  },
  (t) => [uniqueIndex("route_stops_plan_seq_uq").on(t.routePlanId, t.seq)],
);

/** Immutable operational timeline. idempotency_key makes driver actions and retries safe. */
export const tripEvents = sqliteTable(
  "trip_events",
  {
    id: text("id").primaryKey(),
    tripId: text("trip_id")
      .notNull()
      .references(() => trips.id),
    type: text("type", {
      enum: ["scheduled", "skipped", "assigned", "en_route", "arrived_pickup", "boarded", "no_show", "in_transit", "arrived_destination", "dropped", "cancelled", "reassigned", "exception", "deviation", "sos"],
    }).notNull(),
    actorUserId: text("actor_user_id").references(() => users.id),
    idempotencyKey: text("idempotency_key").notNull(),
    lat: real("lat"),
    lng: real("lng"),
    payload: text("payload"), // JSON
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("trip_events_idem_uq").on(t.idempotencyKey), index("trip_events_trip_idx").on(t.tripId, t.createdAt)],
);

export const locationPings = sqliteTable(
  "location_pings",
  {
    id: text("id").primaryKey(),
    routePlanId: text("route_plan_id")
      .notNull()
      .references(() => routePlans.id),
    driverId: text("driver_id")
      .notNull()
      .references(() => drivers.id),
    lat: real("lat").notNull(),
    lng: real("lng").notNull(),
    /** Seeded and simulator pings are synthetic; flagged so the UI can label them Demo. */
    simulated: integer("simulated", { mode: "boolean" }).notNull().default(true),
    recordedAt: text("recorded_at").notNull(),
  },
  (t) => [index("pings_plan_time_idx").on(t.routePlanId, t.recordedAt)],
);

// ---- Notifications and audit ------------------------------------------------------------------------------

export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    tripId: text("trip_id").references(() => trips.id),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    /** Prevents duplicate notifications for the same event and recipient on retry. */
    dedupeKey: text("dedupe_key").notNull(),
    /** High priority is for operations: an SOS or a deviation. */
    priority: text("priority", { enum: ["normal", "high"] }).notNull().default("normal"),
    readAt: text("read_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("notifications_dedupe_uq").on(t.dedupeKey), index("notifications_user_idx").on(t.userId, t.createdAt)],
);

/** Operations-editable configuration, one JSON document per key ("billing", "economics"). Absent means the built-in defaults apply. */
export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull(),
  updatedByUserId: text("updated_by_user_id").references(() => users.id),
});

// ---- Child handover (PRD 6.1, SAF-02) ------------------------------------------------------------------------------------------

/** One handover per child per home drop-off. A guardian handover must be verified before the trip can be completed (unless the child's rule is self-drop). */
export const handovers = sqliteTable(
  "handovers",
  {
    id: text("id").primaryKey(),
    tripId: text("trip_id")
      .notNull()
      .references(() => trips.id),
    riderId: text("rider_id")
      .notNull()
      .references(() => riders.id),
    /** The child's rule when the handover was created. */
    rule: text("rule", { enum: ["code_required", "code_or_photo", "self_drop"] }).notNull(),
    status: text("status", { enum: ["pending", "codes_sent", "verified", "locked", "waiting", "calling", "escalated"] }).notNull(),
    codesIssuedAt: text("codes_issued_at"),
    /** When the driver confirmed arrival at the home. Codes expire 30 minutes after this. */
    arrivedAt: text("arrived_at"),
    expiresAt: text("expires_at"),
    /** Wrong attempts so far. Three locks the handover. */
    wrongAttempts: integer("wrong_attempts").notNull().default(0),
    lockedAt: text("locked_at"),
    verifiedAt: text("verified_at"),
    verifiedGuardianId: text("verified_guardian_id"),
    verifiedMethod: text("verified_method", { enum: ["code", "pin", "photo"] }),
    /** The driver reported nobody came to the door. */
    waitStartedAt: text("wait_started_at"),
    tasksCreatedAt: text("tasks_created_at"),
    escalatedAt: text("escalated_at"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("handovers_trip_uq").on(t.tripId)],
);

/** One one-time code per authorised guardian with a phone, valid for this child and this trip only. Stored as a salted hash. */
export const handoverCodes = sqliteTable(
  "handover_codes",
  {
    id: text("id").primaryKey(),
    handoverId: text("handover_id")
      .notNull()
      .references(() => handovers.id),
    guardianId: text("guardian_id")
      .notNull()
      .references(() => guardians.id),
    codeHash: text("code_hash").notNull(),
    createdAt: text("created_at").notNull(),
    /** Set when the codes are reissued: an old code never works again. */
    supersededAt: text("superseded_at"),
  },
  (t) => [index("handover_codes_idx").on(t.handoverId)],
);

/** Every attempt, right or wrong. The value entered is never stored. */
export const handoverAttempts = sqliteTable(
  "handover_attempts",
  {
    id: text("id").primaryKey(),
    handoverId: text("handover_id")
      .notNull()
      .references(() => handovers.id),
    tripId: text("trip_id").notNull(),
    at: text("at").notNull(),
    actorUserId: text("actor_user_id").references(() => users.id),
    method: text("method", { enum: ["code", "pin", "photo"] }).notNull(),
    result: text("result", { enum: ["ok", "wrong", "locked", "expired", "not_arrived"] }).notNull(),
    guardianId: text("guardian_id"),
  },
  (t) => [index("handover_attempts_idx").on(t.handoverId, t.at)],
);

/** "Call this guardian" tasks, created in priority order when nobody comes to the door. */
export const handoverTasks = sqliteTable(
  "handover_tasks",
  {
    id: text("id").primaryKey(),
    handoverId: text("handover_id")
      .notNull()
      .references(() => handovers.id),
    guardianId: text("guardian_id")
      .notNull()
      .references(() => guardians.id),
    seq: integer("seq").notNull(),
    status: text("status", { enum: ["pending", "no_answer", "reached"] }).notNull().default("pending"),
    doneAt: text("done_at"),
    doneByUserId: text("done_by_user_id").references(() => users.id),
  },
  (t) => [index("handover_tasks_idx").on(t.handoverId, t.seq)],
);

/** The simulated SMS outbox shown at /demo/sms. Nothing is ever sent to a real phone. */
export const smsMessages = sqliteTable(
  "sms_messages",
  {
    id: text("id").primaryKey(),
    toPhone: text("to_phone").notNull(),
    guardianId: text("guardian_id"),
    tripId: text("trip_id"),
    kind: text("kind").notNull(),
    body: text("body").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("sms_phone_idx").on(t.toPhone, t.createdAt)],
);

/** A disruption operations has to track to a recorded outcome (PRD 24). One row per incident; the recovery reasoning is stored as JSON. */
export const incidents = sqliteTable(
  "incidents",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["driver_cancelled", "vehicle_issue", "delay", "safety", "handover", "other"] }).notNull(),
    source: text("source", { enum: ["driver", "ops_simulated", "ops_manual"] }).notNull(),
    status: text("status", { enum: ["open", "recovered", "unresolved", "closed"] }).notNull(),
    severity: text("severity", { enum: ["normal", "high"] }).notNull().default("normal"),
    title: text("title").notNull(),
    detail: text("detail"),
    serviceDate: text("service_date").notNull(),
    /** The route this is about: for a cancellation, the route that was given up. */
    routePlanId: text("route_plan_id"),
    /** The driver who could not do it. */
    driverId: text("driver_id"),
    /** JSON array of the trips affected. */
    tripIds: text("trip_ids").notNull(),
    /** JSON: the latest recovery attempt and its reasoning (RecoveryLog). */
    recovery: text("recovery"),
    attempts: integer("attempts").notNull().default(0),
    /** Demo: what the simulated partner fleet answers when asked. */
    partnerFleet: text("partner_fleet", { enum: ["available", "unavailable"] }).notNull().default("available"),
    openedByUserId: text("opened_by_user_id").references(() => users.id),
    createdAt: text("created_at").notNull(),
    resolvedAt: text("resolved_at"),
    closedAt: text("closed_at"),
    closedByUserId: text("closed_by_user_id").references(() => users.id),
    remedy: text("remedy", { enum: ["replacement_confirmed", "partner_fleet", "alternative_time", "credit", "refund", "other"] }),
    closeNote: text("close_note"),
  },
  (t) => [index("incidents_status_idx").on(t.status, t.createdAt), index("incidents_route_idx").on(t.routePlanId)],
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").references(() => users.id),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    before: text("before"), // JSON
    after: text("after"), // JSON
    reason: text("reason"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("audit_entity_idx").on(t.entityType, t.entityId)],
);

// ---- Onboarding, waitlist, payments, safety contacts ------------------------------------------------------

/** One in-progress (or finished) onboarding per user. Steps are saved as the user goes so they can resume. */
export const onboardingDrafts = sqliteTable(
  "onboarding_drafts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    path: text("path", { enum: ["school", "work"] }).notNull(),
    /** The step to resume at (1 to 6). */
    step: integer("step").notNull().default(1),
    status: text("status", { enum: ["in_progress", "completed", "waitlisted"] }).notNull().default("in_progress"),
    /** JSON object keyed by step number. Each value passed that step's zod schema when saved. */
    data: text("data").notNull().default("{}"),
    /** JSON {subscriptionId, riderId} once confirmed, so a retried confirm returns the same result. */
    result: text("result"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [uniqueIndex("onboarding_drafts_user_uq").on(t.userId)],
);

export const waitlistEntries = sqliteTable(
  "waitlist_entries",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    reason: text("reason", { enum: ["out_of_area", "school_not_listed", "employer_not_listed"] }).notNull(),
    path: text("path", { enum: ["school", "work"] }).notNull(),
    note: text("note"),
    address: text("address"),
    lat: real("lat"),
    lng: real("lng"),
    /** Requested plan details as saved so far (JSON), so ops can see demand. */
    requested: text("requested"),
    status: text("status", { enum: ["waiting", "offered", "accepted", "expired"] }).notNull().default("waiting"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("waitlist_user_idx").on(t.userId)],
);

/** Simulated payments only. idempotency_key makes a retried confirm safe. */
export const payments = sqliteTable(
  "payments",
  {
    id: text("id").primaryKey(),
    invoiceId: text("invoice_id")
      .notNull()
      .references(() => invoices.id),
    amountPaise: integer("amount_paise").notNull(),
    status: text("status", { enum: ["pending", "successful", "failed"] }).notNull(),
    simulated: integer("simulated", { mode: "boolean" }).notNull().default(true),
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("payments_idem_uq").on(t.idempotencyKey)],
);

export const safetyContacts = sqliteTable(
  "safety_contacts",
  {
    id: text("id").primaryKey(),
    riderId: text("rider_id")
      .notNull()
      .references(() => riders.id),
    name: text("name").notNull(),
    phone: text("phone").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("safety_contacts_rider_idx").on(t.riderId)],
);

// ---- Schedule rules: exclusions, pauses, leave, skips ---------------------------------------------------------

/** Why a service date has no trip (or no trip in one direction). Rewritten each time trips are generated for that date. */
export const scheduleExclusions = sqliteTable(
  "schedule_exclusions",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => subscriptions.id),
    serviceDate: text("service_date").notNull(),
    /** outbound, return, or both for a fully excluded date. */
    direction: text("direction", { enum: ["outbound", "return", "both"] }).notNull(),
    code: text("code", {
      enum: ["before_start", "after_end", "paused", "holiday", "closure", "leave", "not_travel_day", "weekly_off", "awaiting_roster", "skipped"],
    }).notNull(),
    reason: text("reason").notNull(),
    generatedAt: text("generated_at").notNull(),
  },
  (t) => [uniqueIndex("schedule_exclusions_uq").on(t.subscriptionId, t.serviceDate, t.direction), index("schedule_exclusions_date_idx").on(t.serviceDate)],
);

/** A pause stops trip generation for the dates it covers. A null end date means paused until resumed. */
export const subscriptionPauses = sqliteTable(
  "subscription_pauses",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => subscriptions.id),
    startDate: text("start_date").notNull(),
    endDate: text("end_date"),
    reason: text("reason"),
    createdByUserId: text("created_by_user_id").references(() => users.id),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("subscription_pauses_sub_idx").on(t.subscriptionId)],
);

/** Approved leave for a rider (inclusive dates). Applies to every plan type, including roster plans. */
export const leaves = sqliteTable(
  "leaves",
  {
    id: text("id").primaryKey(),
    riderId: text("rider_id")
      .notNull()
      .references(() => riders.id),
    startDate: text("start_date").notNull(),
    endDate: text("end_date").notNull(),
    reason: text("reason"),
    status: text("status", { enum: ["approved", "pending", "rejected"] }).notNull().default("approved"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("leaves_rider_idx").on(t.riderId)],
);

/**
 * A rider's skip of one trip, made before the cut-off. It exists independently of the trip row so that trips
 * generated later still respect it. One skip per trip direction and date.
 */
export const skips = sqliteTable(
  "skips",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => subscriptions.id),
    serviceDate: text("service_date").notNull(),
    direction: text("direction", { enum: ["outbound", "return", "both"] }).notNull(),
    tripId: text("trip_id"),
    creditId: text("credit_id"),
    status: text("status", { enum: ["approved"] }).notNull().default("approved"),
    actorUserId: text("actor_user_id").references(() => users.id),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("skips_uq").on(t.subscriptionId, t.serviceDate, t.direction)],
);

// ---- Planner run log ---------------------------------------------------------------------------------------------

/** One row per committed planner run: counts, timing, warnings and the full result with a reason for every assignment and every unassigned trip. */
export const plannerRuns = sqliteTable(
  "planner_runs",
  {
    id: text("id").primaryKey(),
    serviceDate: text("service_date").notNull(),
    actorUserId: text("actor_user_id").references(() => users.id),
    inputTrips: integer("input_trips").notNull(),
    groupCount: integer("group_count").notNull(),
    routeCount: integer("route_count").notNull(),
    assignedTrips: integer("assigned_trips").notNull(),
    unassignedCount: integer("unassigned_count").notNull(),
    warnings: text("warnings").notNull(), // JSON array
    executionMs: integer("execution_ms").notNull(),
    travelSource: text("travel_source", { enum: ["straight_line_estimate", "cached_matrix"] }).notNull(),
    config: text("config").notNull(), // JSON: the weights and limits used
    result: text("result").notNull(), // JSON: groups, routes with explanations, unassigned trips with reasons
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("planner_runs_date_idx").on(t.serviceDate)],
);

// ---- Live tracking ---------------------------------------------------------------------------------------------------

/**
 * The latest known position of a driver, kept only while a route is active (location is collected only during active trips).
 * The row is deleted when the route ends. History goes to location_pings.
 */
export const driverPositions = sqliteTable("driver_positions", {
  driverId: text("driver_id")
    .primaryKey()
    .references(() => drivers.id),
  routePlanId: text("route_plan_id")
    .notNull()
    .references(() => routePlans.id),
  lat: real("lat").notNull(),
  lng: real("lng").notNull(),
  accuracy: real("accuracy"),
  speedKmph: real("speed_kmph"),
  heading: real("heading"),
  /** When the device took the reading. */
  recordedAt: text("recorded_at").notNull(),
  /** When the server received it. Staleness is measured from this. */
  receivedAt: text("received_at").notNull(),
  source: text("source", { enum: ["device", "simulator"] }).notNull(),
  /** Set once a "location is stale" notice has been sent, so it is sent once per outage. */
  staleNotified: integer("stale_notified", { mode: "boolean" }).notNull().default(false),
});
