import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CELLS } from "../../packages/storage/src/stored-cells.js";
import { decode } from "../../packages/core/src/index.js";
import { DamagedWorlds, jsonColumns, keyOf, parts, type Column } from "../helpers/damaged-cell.js";
import { seeded } from "../helpers/damaged-cell-lifecycle.js";
import type { WriteWorld } from "../helpers/write-world.js";

// With D a permanent deletion of d, c a cell of a row that stays, and "names" a text that holds the id of d:
//   D takes d out of c where c can be read  ⟹ after D no text of that column names d, whoever can read it

let worlds: DamagedWorlds;
beforeAll(() => (worlds = new DamagedWorlds()));
afterAll(() => worlds.close());
const openSeed = seeded(() => worlds);

const KINDS = {
  session: {
    ids: "SELECT id FROM sessions ORDER BY id",
    remove: ({ store }: WriteWorld, id: string) => {
      store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." });
      expect(store.deleteSession(id).outcome).toBe("session_deleted");
    },
    clears: ["knowledge_feedback.seen_json", "knowledge_pages.review_basis_json", "knowledge_pages.source_marks_json"],
  },
  page: {
    ids: "SELECT id FROM knowledge_pages ORDER BY id",
    remove: ({ store }: WriteWorld, id: string) =>
      expect(store.deleteKnowledgePage(id).outcome).toBe("knowledge_page_deleted"),
    clears: ["project_data_import_audits.remapped_paths_json"],
  },
  project: {
    ids: "SELECT id FROM projects WHERE status = 'tracked' ORDER BY id",
    remove: ({ store }: WriteWorld, id: string) =>
      expect(store.deleteProject(id, store.getProjectById(id)!.name).outcome).toBe("project_deleted"),
    clears: ["project_data_import_audits.remapped_paths_json"],
  },
} as const;
type Kind = keyof typeof KINDS;

/** The seed, where the cells made on this computer alone name `id` too. */
function open(id: string) {
  const { w, db } = openSeed();
  const kept = (other: string) => ({ projectId: other, owner: other, table: "knowledge_pages", previous: other });
  db.prepare("UPDATE project_data_import_audits SET remapped_paths_json = ?").run(
    JSON.stringify({ changed: true, replacedUnreadable: [kept(id), kept("another")] }),
  );
  db.prepare("UPDATE knowledge_pages SET source_marks_json = ?").run(
    JSON.stringify([{ k: 1, stale: [id, "another"] }]),
  );
  return { w, db };
}

/** The rows of `column` that name `id`, by what names a row, with their texts. */
function naming(db: DatabaseSync, column: Column, id: string): Map<unknown, string> {
  const [table, name] = parts(column);
  const rows = db.prepare(`SELECT ${keyOf(table)} AS at, ${name} AS text FROM ${table} WHERE instr(${name}, ?) > 0`);
  return new Map((rows.all(id) as Array<{ at: unknown; text: string }>).map(({ at, text }) => [at, text]));
}

const isHere = (db: DatabaseSync, column: Column, at: unknown): boolean => {
  const [table] = parts(column);
  return db.prepare(`SELECT 1 FROM ${table} WHERE ${keyOf(table)} = ?`).get(at as string) !== undefined;
};

/** The columns where the deletion of `id` takes its name out of a row that stays. */
function clearedBy(kind: Kind, id: string): Column[] {
  const { w, db } = open(id);
  const before = jsonColumns(db).map((column) => [column, naming(db, column, id)] as const);
  KINDS[kind].remove(w, id);
  return before.flatMap(([column, rows]) => {
    const after = naming(db, column, id);
    return [...rows.keys()].some((at) => !after.has(at) && isHere(db, column, at)) ? [column] : [];
  });
}

/** A text nobody can read: no JSON, and JSON with an entry of another type, which the schema takes in every column. */
const UNREADABLE = [(id: string) => `{"cut": "${id}`, (id: string) => JSON.stringify(`no list of ${id}`)];

describe("a name a permanent deletion takes out of a cell", () => {
  it.each(Object.keys(KINDS) as Kind[])("is in no cell nobody can read either: a %s", (kind) => {
    const { ids, remove, clears } = KINDS[kind];
    const all = (openSeed().db.prepare(ids).all() as Array<{ id: string }>).map(({ id }) => id);
    const cleared = new Set(all.flatMap((id) => clearedBy(kind, id)));
    expect([...cleared].sort()).toEqual(clears);

    for (const column of clears) {
      const [table, name] = parts(column);
      const cell = (CELLS as Record<string, Record<string, Parameters<typeof decode>[0]>>)[table]![name]!;
      for (const id of all) {
        let tried = 0;
        for (const text of UNREADABLE.map((make) => make(id))) {
          expect(decode(cell, text).kind).toBe("unreadable");
          const { w, db } = open(id);
          const other = text.replace(id, "another");
          try {
            db.prepare(`UPDATE ${table} SET ${name} = ? WHERE ${name} IS NOT NULL`).run(text);
          } catch (error) {
            expect(String(error)).toContain("CHECK constraint failed");
            continue;
          }
          const rows = [...naming(db, column, id).keys()];
          const spared = rows.length > 1 ? rows.at(-1) : undefined;
          // One row of several holds no name of it: that text stays as it is.
          if (spared !== undefined)
            db.prepare(`UPDATE ${table} SET ${name} = ? WHERE ${keyOf(table)} = ?`).run(other, spared as string);
          remove(w, id);
          expect([...naming(db, column, id)], `${column} ${text}`).toEqual([]);
          if (spared !== undefined && isHere(db, column, spared))
            expect(
              db.prepare(`SELECT ${name} AS text FROM ${table} WHERE ${keyOf(table)} = ?`).get(spared as string),
            ).toEqual({ text: other });
          tried += 1;
        }
        expect(tried, column).toBeGreaterThan(0);
      }
    }
  });
});
