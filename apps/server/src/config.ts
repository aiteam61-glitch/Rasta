import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Loads a `.env` file if there is one (the repository root's, or apps/server's), so `cp .env.example .env` works.
 * Variables already set in the shell win over the file, and tests never read it, so they stay repeatable.
 */
if (!process.env.VITEST) {
  for (const file of [path.resolve(process.cwd(), ".env"), path.resolve(process.cwd(), "../../.env")]) {
    if (existsSync(file)) {
      try {
        process.loadEnvFile(file);
      } catch (e) {
        console.error(`[config] could not read ${file}`, e);
      }
    }
  }
}

/** Scripts run with apps/server as the working directory (npm workspaces), so paths resolve from there. */
export const config = {
  port: Number(process.env.PORT ?? 4000),
  webOrigin: process.env.WEB_ORIGIN ?? "http://localhost:5173",
  databasePath: process.env.DATABASE_PATH ?? path.resolve(process.cwd(), "data/rasta.db"),
  /** The built web app (apps/web/dist). When it exists the server serves it, so one address hosts the whole product. */
  webDist: process.env.WEB_DIST ?? path.resolve(process.cwd(), "../web/dist"),
  migrationsFolder: process.env.MIGRATIONS_FOLDER ?? path.resolve(process.cwd(), "drizzle"),
  /** Demo mode enables demo sign-in, the role switcher and the reset endpoint. Defaults on for the prototype. */
  demoMode: (process.env.DEMO_MODE ?? "true") === "true",
  /** In demo mode the clock is pinned so seeded data and planner output are repeatable. */
  fixedClock: (process.env.FIXED_CLOCK ?? "true") === "true",
  /** Nightly trip generation. TRIP_JOB=off disables it; the manual endpoint always works. */
  tripJobEnabled: (process.env.TRIP_JOB ?? "on") !== "off",
  /** Default 21:30 Asia/Kolkata, so tomorrow's trips exist before the night planner runs. */
  tripJobCron: process.env.TRIP_JOB_CRON ?? "30 21 * * *",
  /** Signs the QR codes on children's ID cards. Demo value: set QR_SECRET for anything else. */
  qrSecret: process.env.QR_SECRET ?? "rasta-demo-qr-secret",
  isProduction: process.env.NODE_ENV === "production",
};
