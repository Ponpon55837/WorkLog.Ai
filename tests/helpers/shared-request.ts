// Two computers holding one open request: what a database upgraded before imports stopped carrying open requests can
// hold. An import no longer makes that state, so a test that needs it copies the rows across.
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

/** Inserts `rows` into `table`, leaving rows it already holds; `overrides` replaces columns in every row. */
export function insertShared(
  to: DatabaseSync,
  table: string,
  rows: ReadonlyArray<object>,
  overrides: Record<string, SQLInputValue> = {},
): void {
  const columns = (to.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .map(({ name }) => name)
    // The receipt order is each database's own.
    .filter((name) => name !== "walk_seq");
  for (const row of rows) {
    const values: Record<string, unknown> = { ...row, ...overrides };
    const present = columns.filter((column) => values[column] !== undefined);
    to.prepare(
      `INSERT OR IGNORE INTO ${table} (${present.join(", ")}) VALUES (${present.map(() => "?").join(", ")})`,
    ).run(...present.map((column) => values[column] as SQLInputValue));
  }
}

/** Copies the rows of `table` from one database to the other. */
export function shareRequests(from: DatabaseSync, to: DatabaseSync, table: string): void {
  const columns = (from.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    ({ name }) => name,
  );
  insertShared(to, table, from.prepare(`SELECT ${columns.join(", ")} FROM ${table}`).all() as object[]);
}
