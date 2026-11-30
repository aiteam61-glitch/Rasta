import type { Sqlite } from "./client.js";

export interface TableCount {
  table: string;
  rows: number;
}

/** Row count for every application table, derived from sqlite_master so new tables appear automatically. */
export function tableCounts(sqlite: Sqlite): TableCount[] {
  const names = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_\\_%' ESCAPE '\\' ORDER BY name")
    .all() as { name: string }[];
  return names.map(({ name }) => ({
    table: name,
    rows: (sqlite.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get() as { c: number }).c,
  }));
}
