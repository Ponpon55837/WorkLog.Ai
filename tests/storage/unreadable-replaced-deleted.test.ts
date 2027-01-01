import { readFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROJECT_DATA_CARRIED_TABLES } from "../../packages/core/src/index.js";
import { jsonColumnNames } from "../../packages/storage/src/project-data-json-shapes.js";
import { DamagedWorlds, damageCell, MARK } from "../helpers/damaged-cell.js";
import { exported, seeded } from "../helpers/damaged-cell-lifecycle.js";
import { importThrough } from "../helpers/import-paths.js";
import { rowsOf } from "../helpers/row-changes.js";
import type { WriteWorld } from "../helpers/write-world.js";

// The original of a text an import replaced is a copy of a part of its row:
//   a permanent deletion removes the row  ⟹ the database file holds the original nowhere

/** Every table a file carries that has JSON. */
const TABLES = PROJECT_DATA_CARRIED_TABLES.filter((table) => jsonColumnNames(table).length > 0);
/** What an import leaves here as it is, so there is no second copy: a decision's rest is asked about, a report is joined. */
const LEFT_ALONE: ReadonlySet<string> = new Set(["session_decisions", "knowledge_feedback"]);

type Row = Record<string, unknown>;

let worlds: DamagedWorlds;
beforeAll(() => (worlds = new DamagedWorlds()));
afterAll(() => worlds.close());
const open = seeded(() => worlds);

const rowsWithIt = (db: DatabaseSync, table: string): Row[] =>
  (db.prepare(`SELECT * FROM ${table}`).all() as Row[]).filter((row) => JSON.stringify(row).includes(MARK));

/** A world where an import replaced a bad text in each JSON column of `table`, and the rows they were in. */
function replaced(table: (typeof TABLES)[number]) {
  const { w, db } = open();
  const file = exported(w);
  const isVersioned = db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = 'vv'").get(table) !== undefined;
  const versions = isVersioned ? db.prepare(`SELECT id, vv FROM ${table}`).all() : [];
  for (const name of jsonColumnNames(table)) {
    if (name === "kind") continue;
    // Where the schema takes only JSON, a text of another type.
    const column = `${table}.${name}`;
    const hit = damageCell(db, column, "not JSON", "first") ?? damageCell(db, column, "a text", "first");
    expect(hit?.text, column).toContain(MARK);
  }
  // A text goes bad without a write, so the version stays.
  for (const { id, vv } of versions) db.prepare(`UPDATE ${table} SET vv = ? WHERE id = ?`).run(vv!, id!);
  const rows = rowsWithIt(db, table);
  const result = importThrough("bundle", w.store, file, { strategy: "newer-wins" });
  return { w, db, rows, kept: result.unreadableReplaced ?? 0 };
}

/** The tables with the original in a row, or the file itself where no row holds it. */
function holders(db: DatabaseSync): string[] {
  const tables = [...rowsOf(db)].filter(([, rows]) => JSON.stringify([...rows.values()]).includes(MARK));
  if (tables.length > 0) return tables.map(([table]) => table);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  return readFileSync(db.location()!).includes(MARK) ? ["the file"] : [];
}

/** Each permanent deletion, of whatever the rows name. */
const DELETIONS: Readonly<Record<string, (w: WriteWorld, table: string, rows: readonly Row[]) => void>> = {
  session: (w, table, rows) => {
    const named = rows.flatMap((row) => [
      ...Object.entries(row).flatMap(([key, id]) => (key.endsWith("session_id") ? [id] : [])),
      ...(table === "sessions" ? [row.id] : []),
    ]);
    for (const id of new Set(named)) {
      if (typeof id !== "string" || !w.store.getSessionDetail(id)) continue;
      w.store.setSessionVoid({ sessionId: id, voided: true, reason: "x" });
      expect(w.store.deleteSession(id).outcome).toBe("session_deleted");
    }
  },
  page: (w, table, rows) => {
    const named = rows.map((row) => (table === "knowledge_pages" ? row.id : row.page_id));
    for (const id of new Set(named))
      if (typeof id === "string") expect(w.store.deleteKnowledgePage(id).outcome).toBe("knowledge_page_deleted");
  },
  project: (w) => {
    const { name } = w.store.getProjectById(w.projectId)!;
    expect(w.store.deleteProject(w.projectId, name).outcome).toBe("project_deleted");
  },
};

describe("the original of a text an import replaced goes with its row", () => {
  it.each(TABLES)("%s", (table) => {
    const removedBy: string[] = [];
    for (const [deletion, remove] of Object.entries(DELETIONS)) {
      const { w, db, rows, kept } = replaced(table);
      if (LEFT_ALONE.has(table)) expect(kept).toBe(0);
      else expect(kept).toBeGreaterThan(0);
      expect(holders(db)).not.toEqual([]);
      remove(w, table, rows);
      const isHere = db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`);
      if (rows.some(({ id }) => isHere.get(String(id)))) continue;
      removedBy.push(deletion);
      expect(holders(db), deletion).toEqual([]);
    }
    expect(removedBy).toContain("project");
  });
});
