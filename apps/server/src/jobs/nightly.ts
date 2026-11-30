import cron, { type ScheduledTask } from "node-cron";
import { addDays } from "@rasta/shared";
import { todayIst } from "../clock.js";
import { config } from "../config.js";
import type { DbHandle } from "../db/client.js";
import { withPush } from "../modules/notifications/pipeline.js";
import type { LiveBus } from "../modules/tracking/live-bus.js";
import { GENERATION_WINDOW_DAYS, generateTrips, type GenerationReport } from "../services/trip-generator.js";

/** What the nightly job does: generate the next 7 days of trips, starting tomorrow. */
export function runNightlyGeneration(handle: DbHandle): GenerationReport {
  return generateTrips(handle, { from: addDays(todayIst(), 1), days: GENERATION_WINDOW_DAYS, actorUserId: null });
}

/** Schedules the nightly job. Returns null when disabled or when the cron expression is invalid. */
export function startNightlyJob(handle: DbHandle, bus?: LiveBus): ScheduledTask | null {
  if (!config.tripJobEnabled) return null;
  if (!cron.validate(config.tripJobCron)) {
    console.error(`[jobs] invalid TRIP_JOB_CRON "${config.tripJobCron}", nightly trip generation is not scheduled`);
    return null;
  }
  const task = cron.schedule(
    config.tripJobCron,
    () => {
      try {
        const r = bus ? withPush(bus, () => runNightlyGeneration(handle)) : runNightlyGeneration(handle);
        console.log(`[jobs] nightly trips ${r.from}..${r.to}: ${r.created} created, ${r.updated} updated, ${r.cancelled} cancelled, ${r.conflicts.length} conflicts`);
      } catch (e) {
        console.error("[jobs] nightly trip generation failed", e);
      }
    },
    { timezone: "Asia/Kolkata" },
  );
  console.log(`[jobs] nightly trip generation scheduled: "${config.tripJobCron}" (Asia/Kolkata)`);
  return task;
}
