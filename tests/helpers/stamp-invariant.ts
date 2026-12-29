import type { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";

/** The tables that carry a `walk_seq` stamp in this database, read from the schema so a newly stamped table joins. */
export function stampedTables(db: DatabaseSync): string[] {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  return tables
    .map((table) => table.name)
    .filter((name) =>
      (db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>).some(
        (column) => column.name === "walk_seq",
      ),
    );
}

/**
 * The stamp invariant (plan A2.1): every stamped row has a `walk_seq` of at least 1, and the counter is at or above
 * every value in use, so the next insert's value (`data_revision + 1`) is new and 0 is before every row.
 */
export function expectStampInvariant(db: DatabaseSync, when: string): void {
  const counter = (db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number })
    .data_revision;
  for (const table of stampedTables(db)) {
    const { missing, lowest, highest } = db
      .prepare(
        `SELECT SUM(walk_seq IS NULL) AS missing, MIN(walk_seq) AS lowest, MAX(walk_seq) AS highest FROM "${table}"`,
      )
      .get() as { missing: number | null; lowest: number | null; highest: number | null };
    expect(missing ?? 0, `${when}: ${table} rows without walk_seq`).toBe(0);
    if (lowest !== null) expect(lowest, `${when}: ${table} smallest walk_seq`).toBeGreaterThanOrEqual(1);
    if (highest !== null) expect(counter, `${when}: data_revision against ${table}`).toBeGreaterThanOrEqual(highest);
  }
}

/** A column the database assigns on insert and refuses when given: a copy of a row leaves it out. */
export function isStampColumn(column: string): boolean {
  return column === "walk_seq" || column === "change_seq" || column === "content_seq" || column === "vv";
}
