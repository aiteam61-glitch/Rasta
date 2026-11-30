import type { DbHandle, Sqlite } from "./client.js";
import { todayIst } from "../clock.js";
import { GENERATION_WINDOW_DAYS, generateTrips } from "../services/trip-generator.js";
import { seedDatabase } from "./seed/index.js";

/** Tables wiped on reset. `sessions` is deliberately kept: seeded user ids are stable, so existing sign-ins stay valid. */
const WIPE_ORDER = [
  "app_settings", "sms_messages", "handover_attempts", "handover_tasks", "handover_codes", "handovers", "driver_positions", "location_pings", "trip_events", "planner_runs", "skips", "schedule_exclusions", "subscription_pauses", "leaves", "notifications", "credits", "payments", "invoices", "route_stops", "trips", "route_plans",
  "pool_approvals", "subscriptions", "pools", "consents", "guardians", "children", "safety_contacts", "rosters", "calendar_entries",
  "documents", "drivers", "vehicles", "riders", "audit_logs", "incidents", "onboarding_drafts", "waitlist_entries", "users", "organisations", "places",
] as const;

export function wipeData(sqlite: Sqlite): void {
  for (const table of WIPE_ORDER) sqlite.prepare(`DELETE FROM ${table}`).run();
}

/** Wipe and reseed in one transaction. Same seed in, same rows out. */
export function resetAndSeed({ db, sqlite }: DbHandle): void {
  // Foreign keys are switched off while the wipe and reload run, then verified before commit.
  sqlite.pragma("foreign_keys = OFF");
  try {
    sqlite.transaction(() => {
      wipeData(sqlite);
      seedDatabase(db);
      // "Last night's run": the nightly generator has already created today's and the coming week's trips.
      generateTrips({ db, sqlite }, { from: todayIst(), days: GENERATION_WINDOW_DAYS, actorUserId: null });
      // Sessions of users that no longer exist (for example accounts created through sign-up) cannot stay valid.
      // This must run before the foreign key check, which would otherwise flag them.
      sqlite.prepare("DELETE FROM sessions WHERE user_id NOT IN (SELECT id FROM users)").run();
      const violations = sqlite.pragma("foreign_key_check") as unknown[];
      if (violations.length > 0) throw new Error(`Seed left ${violations.length} foreign key violation(s)`);
    })();
  } finally {
    sqlite.pragma("foreign_keys = ON");
  }
}
