import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import * as schema from "./schema.js";

export type Db = BetterSQLite3Database<typeof schema>;
export type Sqlite = Database.Database;
export interface DbHandle {
  db: Db;
  sqlite: Sqlite;
}

export function openDatabase(file: string = config.databasePath): DbHandle {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const sqlite = new Database(file);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  return { db: drizzle(sqlite, { schema }), sqlite };
}

/**
 * SQLite cannot change a column's nullability in place, so generated migrations recreate the table (copy, drop, rename).
 * That needs foreign keys off for the duration, set outside the migration's own transaction. They are verified afterwards.
 */
export function runMigrations({ db, sqlite }: DbHandle, migrationsFolder: string = config.migrationsFolder): void {
  sqlite.pragma("foreign_keys = OFF");
  try {
    migrate(db, { migrationsFolder });
    const violations = sqlite.pragma("foreign_key_check") as unknown[];
    if (violations.length > 0) throw new Error(`Migration left ${violations.length} foreign key violation(s)`);
  } finally {
    sqlite.pragma("foreign_keys = ON");
  }
}
