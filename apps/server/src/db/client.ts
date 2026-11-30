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

export function runMigrations({ db }: DbHandle, migrationsFolder: string = config.migrationsFolder): void {
  migrate(db, { migrationsFolder });
}
