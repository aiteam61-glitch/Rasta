import { existsSync, rmSync } from "node:fs";
import { config } from "../config.js";
import { openDatabase, runMigrations } from "./client.js";
import { resetAndSeed } from "./reset.js";
import { tableCounts } from "./summary.js";

/**
 * Usage: tsx src/db/cli.ts <migrate | seed | reset>
 *   migrate  apply migrations only
 *   seed     migrate, then wipe application data and reload the deterministic seed (keeps the file)
 *   reset    delete the database file, migrate, seed (a completely fresh database)
 */
const command = process.argv[2];

if (command === "reset" && config.databasePath !== ":memory:") {
  for (const suffix of ["", "-wal", "-shm"]) {
    if (existsSync(config.databasePath + suffix)) rmSync(config.databasePath + suffix);
  }
}

const handle = openDatabase();
runMigrations(handle);

if (command === "migrate") {
  console.log("[db] migrations applied");
} else if (command === "seed" || command === "reset") {
  resetAndSeed(handle);
  console.log(`[db] ${command === "reset" ? "database recreated and " : ""}seeded: ${config.databasePath}`);
  console.table(tableCounts(handle.sqlite));
} else {
  console.error("Usage: tsx src/db/cli.ts <migrate | seed | reset>");
  process.exit(1);
}
handle.sqlite.close();
