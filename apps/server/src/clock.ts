import { DEMO_NOW_ISO } from "@rasta/shared";
import { config } from "./config.js";

/** Single source of "now". Pinned in demo mode (FIXED_CLOCK=true) so results are repeatable. */
export function now(): Date {
  return config.fixedClock ? new Date(DEMO_NOW_ISO) : new Date();
}

/** Today's date in Asia/Kolkata as YYYY-MM-DD. */
export function todayIst(): string {
  return new Date(now().getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/** Real time, always. Live tracking (positions, driver events, staleness) is inherently real-time; only planning and calendar logic use the pinned demo clock. */
export function liveNow(): Date {
  return new Date();
}
