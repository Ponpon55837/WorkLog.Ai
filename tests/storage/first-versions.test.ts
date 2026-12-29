// The first count of a row that changed before changes were counted (`vv`, #659): two computers with one content give it
// one code, so a later change on either is known to follow it; two contents share no code, so their order is unknown.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_EXPORT_COLUMNS,
  VERSIONED_TABLES,
  type ProjectDataExport,
  type ProjectDataRow,
  type VersionedTable,
} from "../../packages/core/src/index.js";
import { firstVersion } from "../../packages/storage/src/first-versions.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { exportOf17 } from "../helpers/export-of-17.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { copySample } from "../helpers/sample-copy.js";

const sampleOf = (schema: number) => join(import.meta.dirname, `../fixtures/upgrade/schema-${schema}.sqlite`);

const stores: WorkIntelligenceStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

interface Computer {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  roots: ReadonlyMap<string, string>;
}

/** The released database, changed as an older version would (`edit`), then opened by this one. */
function upgraded(edit?: (db: DatabaseSync) => void, schema = 46): Computer {
  const { databasePath, roots } = copySample(sampleOf(schema));
  if (edit) {
    const db = new DatabaseSync(databasePath);
    edit(db);
    db.close();
  }
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  for (const { id } of store.listProjects()) store.updateProject(id, { status: "tracked" });
  return { store, db: store.databaseHandle, roots };
}

const fileOf = ({ store }: Computer) => store.exportProjectData(everyProject(store));

function bring(to: Computer, from: Computer, path: ImportPath, bundle: ProjectDataExport = fileOf(from)) {
  const remap = [...from.roots].map(([recorded, root]) => ({ from: root, to: to.roots.get(recorded)! }));
  const result = importThrough(path, to.store, bundle, { remap, strategy: "newer-wins" });
  for (const { id } of to.store.listProjects()) to.store.updateProject(id, { status: "tracked" });
  return result;
}

const versionsOf = (db: DatabaseSync) =>
  Object.fromEntries(
    VERSIONED_TABLES.map((table) => [table, db.prepare(`SELECT id, vv FROM ${table} ORDER BY id`).all()]),
  );
const codeOf = (db: DatabaseSync, table: string, id: string) =>
  String(db.prepare(`SELECT vv FROM ${table} WHERE id = ?`).get(id)!.vv);
const firstId = (db: DatabaseSync, table: string) =>
  String(db.prepare(`SELECT id FROM ${table} ORDER BY id LIMIT 1`).get()!.id);
const titleOf = ({ db }: Computer, id: string) => db.prepare("SELECT title FROM sessions WHERE id = ?").get(id)!.title;

describe("two computers that upgrade with the same rows", () => {
  it("give each row the same count, and none under their own code", () => {
    const [a, b] = [upgraded(), upgraded()];
    const versions = versionsOf(a.db);
    expect(versionsOf(b.db)).toEqual(versions);
    const author = String(a.db.prepare("SELECT author FROM change_revisions").get()!.author);
    const counted = Object.values(versions).flat() as Array<{ vv: string }>;
    expect(counted.length).toBeGreaterThan(20);
    for (const { vv } of counted) {
      expect(vv).toMatch(/^\{"~[\w-]{11}":1\}$/);
      expect(vv).not.toContain(author);
    }
    expect(new Set(counted.map(({ vv }) => vv)).size).toBe(counted.length);
  });

  it.each(IMPORT_PATHS)("take every later change of the other where only one side ever imports (%s)", (path) => {
    const [a, b] = [upgraded(), upgraded()];
    const sessionId = firstId(a.db, "sessions");
    const evidenceId = firstId(a.db, "evidence");
    expect(bring(b, a, path).conflictDetails).toEqual([]);
    for (const round of [1, 2, 3]) {
      a.store.updateSessionTitle({ sessionId, title: `Round ${round}` });
      a.store.setEvidenceVoid({ evidenceId, voided: round % 2 === 1, reason: "Synthetic." });
      expect(bring(b, a, path).conflictDetails).toEqual([]);
      expect(titleOf(b, sessionId)).toBe(`Round ${round}`);
      expect(b.db.prepare("SELECT voided_at IS NOT NULL AS voided FROM evidence WHERE id = ?").get(evidenceId)).toEqual(
        {
          voided: round % 2,
        },
      );
    }
  });
});

describe("rows that differed before the upgrade", () => {
  it.each(IMPORT_PATHS)("are listed with their order unknown, and each side keeps its own (%s)", (path) => {
    const title = (text: string, at: string) => (db: DatabaseSync) =>
      db
        .prepare("UPDATE sessions SET title = ?, updated_at = ?, content_updated_at = ? WHERE id = ?")
        .run(text, at, at, firstId(db, "sessions"));
    const a = upgraded(title("Said on A", "2026-12-20T00:00:00.000Z"));
    const b = upgraded(title("Said on B", "2026-12-21T00:00:00.000Z"));
    const id = firstId(a.db, "sessions");
    for (const [to, from] of [
      [b, a],
      [a, b],
      [b, a],
    ] as const) {
      expect(bring(to, from, path).conflictDetails).toMatchObject([
        {
          table: "sessions",
          id,
          category: "order_unknown",
          reason: expect.stringContaining("升級到 1.8.0 之前就不同"),
        },
      ]);
    }
    expect([titleOf(a, id), titleOf(b, id)]).toEqual(["Said on A", "Said on B"]);
  });

  it("are not one version where one says again what it said before, dated later", () => {
    const evidence = (at: string) => (db: DatabaseSync) =>
      db.prepare("UPDATE evidence SET state_changed_at = ? WHERE id = ?").run(at, firstId(db, "evidence"));
    const [once, again] = [upgraded(), upgraded(evidence("2026-12-20T00:00:00.000Z"))];
    const id = firstId(once.db, "evidence");
    expect(codeOf(again.db, "evidence", id)).not.toBe(codeOf(once.db, "evidence", id));
  });

  it("are one version of a Session that says again what it said before: its times also move for a link", () => {
    const touched = upgraded((db) => db.exec("UPDATE sessions SET updated_at = '2026-12-20T00:00:00.000Z'"));
    const id = firstId(touched.db, "sessions");
    expect(codeOf(touched.db, "sessions", id)).toBe(codeOf(upgraded().db, "sessions", id));
  });
});

describe("a file of a version that did not count", () => {
  it.each(IMPORT_PATHS.flatMap((path) => [31, 36, 43, 46].map((schema) => [path, schema] as const)))(
    "gives its rows the counts its computer gives them when it upgrades (%s, schema %i)",
    (path, schema) => {
      let bundle: ProjectDataExport | undefined;
      const a = upgraded((db) => {
        bundle = { ...exportOf17(db), schemaVersion: schema };
      }, schema);
      const store = new WorkIntelligenceStore(join(copySample(sampleOf(schema)).directory, "new.sqlite"));
      stores.push(store);
      expect(importThrough(path, store, bundle!).conflictDetails).toEqual([]);
      expect(versionsOf(store.databaseHandle)).toEqual(versionsOf(a.db));
    },
  );

  it.each(IMPORT_PATHS)(
    "changes nothing where the rows are the ones here, and later changes are known (%s)",
    (path) => {
      let bundle: ProjectDataExport | undefined;
      const a = upgraded((db) => {
        bundle = exportOf17(db);
      });
      const b = upgraded();
      const before = versionsOf(b.db);
      expect(bring(b, a, path, bundle)).toMatchObject({ conflictDetails: [] });
      expect(versionsOf(b.db)).toEqual(before);
      const sessionId = firstId(b.db, "sessions");
      b.store.updateSessionTitle({ sessionId, title: "Changed here since" });
      expect(bring(b, a, path, bundle).conflictDetails).toEqual([]);
      expect(titleOf(b, sessionId)).toBe("Changed here since");
    },
  );
});

describe("the first count of a row", () => {
  const SESSION = {
    id: "00000000-0000-4000-8000-000000000001",
    project_id: "here",
    idempotency_key: "key",
    title: "Synthetic",
    summary: "A valve.",
    work_summary_json: '{"outcomes":["Dry."],"scope":["src"]}',
    changed_files_json: '["src/a.ts"]',
    changed_files_provenance_json: '[{"path":"a","sources":["agent"]},{"path":"b","sources":["agent"]}]',
    voided_at: null,
    updated_at: "2026-01-01T00:00:00.000Z",
  };
  const code = (change: ProjectDataRow = {}) => firstVersion("sessions", { ...SESSION, ...change });

  it.each([
    [
      "the project and the address, which are each computer's own",
      { project_id: "there", idempotency_key: "record:1" },
    ],
    ["the order of JSON keys", { work_summary_json: '{ "scope": ["src"], "outcomes": ["Dry."] }' }],
    [
      "the order of the files' sources",
      { changed_files_provenance_json: '[{"sources":["agent"],"path":"b"},{"path":"a","sources":["agent"]}]' },
    ],
    ["a column it lacks", { git_branch: null }],
    ["a column of a later version", { added_later: "text" }],
  ] satisfies Array<[string, ProjectDataRow]>)("is the same whatever %s", (_what, change) => {
    expect(code(change)).toBe(code());
  });

  it.each([
    ["another row", { id: "00000000-0000-4000-8000-000000000002" }],
    ["another line ending", { summary: "A\r\nvalve." }],
    ["another path", { changed_files_json: '["src\\\\a.ts"]' }],
    ["another list", { work_summary_json: '{"outcomes":["Dry."],"scope":["src","b"]}' }],
    ["a state", { voided_at: "2026-01-01T00:00:00.000Z" }],
  ] satisfies Array<[string, ProjectDataRow]>)("is another with %s", (_what, change) => {
    expect(code(change)).not.toBe(code());
  });

  it("stays the one already given: these are stored on computers and in files", () => {
    const row = (table: VersionedTable): ProjectDataRow =>
      Object.fromEntries(
        PROJECT_DATA_EXPORT_COLUMNS[table].map((column) => [
          column,
          column.endsWith("_at") ? "2026-01-01T00:00:00.000Z" : column.endsWith("_json") ? '["a"]' : column,
        ]),
      );
    expect(VERSIONED_TABLES.map((table) => firstVersion(table, row(table)))).toMatchInlineSnapshot(`
      [
        "{"~RKtGsF47IOs":1}",
        "{"~EmXt99fIEOA":1}",
        "{"~wKUgub4Ju5o":1}",
        "{"~jRVYe2t8NtY":1}",
        "{"~du3R5-DjFTw":1}",
        "{"~9wBBidkg1HY":1}",
        "{"~R-1bJlnUrlI":1}",
        "{"~TGzaaCIG5h4":1}",
        "{"~wh_xZtJX75Y":1}",
      ]
    `);
  });
});
