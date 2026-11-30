import path from "node:path";

/** Scripts run with apps/server as the working directory (npm workspaces), so paths resolve from there. */
export const config = {
  port: Number(process.env.PORT ?? 4000),
  webOrigin: process.env.WEB_ORIGIN ?? "http://localhost:5173",
  databasePath: process.env.DATABASE_PATH ?? path.resolve(process.cwd(), "data/rasta.db"),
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
