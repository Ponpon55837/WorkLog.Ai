import { afterAll, beforeAll, expect, it } from "vitest";
import { DamagedWorlds, damageCell, MARK, type Column } from "../helpers/damaged-cell.js";
import { exported, seeded } from "../helpers/damaged-cell-lifecycle.js";
import { importThrough } from "../helpers/import-paths.js";
import { rowsOf } from "../helpers/row-changes.js";

// The original of a text an import replaced stays in the record of the import. A permanent deletion takes that one too.

const PAGE: Column = "knowledge_page_versions.sections_json";
const ITEM: Column = "knowledge.tags_json";
const SESSION: Column = "sessions.work_summary_json";

let worlds: DamagedWorlds;
beforeAll(() => (worlds = new DamagedWorlds()));
afterAll(() => worlds.close());
const open = seeded(() => worlds);

it("keeps the original of what an import replaced, and deletes it with its page, Session or project", () => {
  const { w, db } = open();
  const file = exported(w);
  const ownerOf = new Map<Column, string>();
  for (const column of [PAGE, ITEM, SESSION]) {
    const [table, name] = column.split(".") as [string, string];
    const isVersioned = column === ITEM || column === SESSION;
    const versions = isVersioned ? db.prepare(`SELECT id, vv FROM ${table}`).all() : [];
    expect(damageCell(db, column, "not JSON", "first"), column).toBeDefined();
    // A text goes bad without a write, so the version stays.
    for (const { id, vv } of versions) db.prepare(`UPDATE ${table} SET vv = ? WHERE id = ?`).run(vv!, id!);
    const key = column === PAGE ? "page_id" : "id";
    ownerOf.set(
      column,
      String(db.prepare(`SELECT ${key} AS id FROM ${table} WHERE ${name} LIKE ?`).get(`%${MARK}%`)!.id),
    );
  }
  importThrough("bundle", w.store, file, { strategy: "newer-wins" });

  const kept = () =>
    db
      .prepare(
        `SELECT value ->> 'table' AS "table" FROM project_data_import_audits, json_each(remapped_paths_json, '$.replacedUnreadable')
         WHERE value LIKE ? ORDER BY 1`,
      )
      .all(`%${MARK}%`)
      .map((row) => row.table);
  const tablesWithIt = () =>
    [...rowsOf(db)].filter(([, rows]) => JSON.stringify([...rows.values()]).includes(MARK)).map(([table]) => table);
  expect(kept()).toEqual(["knowledge", "knowledge_page_versions"]);
  expect(tablesWithIt()).toContain("work_events");

  expect(w.store.deleteKnowledgePage(ownerOf.get(PAGE)!).outcome).toBe("knowledge_page_deleted");
  expect(kept()).toEqual(["knowledge"]);
  w.store.setSessionVoid({ sessionId: ownerOf.get(SESSION)!, voided: true, reason: "x" });
  expect(w.store.deleteSession(ownerOf.get(SESSION)!).outcome).toBe("session_deleted");
  expect(tablesWithIt()).toEqual(["project_data_import_audits"]);
  const { name } = w.store.getProjectById(w.projectId)!;
  expect(w.store.deleteProject(w.projectId, name).outcome).toBe("project_deleted");
  expect(tablesWithIt()).toEqual([]);
});
