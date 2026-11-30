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
  isProduction: process.env.NODE_ENV === "production",
};
