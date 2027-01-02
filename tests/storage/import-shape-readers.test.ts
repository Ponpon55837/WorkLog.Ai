import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "./project-data-world.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// #659: a value an import takes is a value its readers read, and a value an older version wrote is one it takes.
// Synthetic data only.

const directory = makeTemporaryDirectory("work-intelligence-shape-readers-");
const stores: WorkIntelligenceStore[] = [];
let world: ProjectDataExport;

/** The store after an import of the world with `edit` applied, its projects tracked so that every write is open. */
function imported(path: ImportPath, edit: (tables: ProjectDataExport["tables"]) => void): WorkIntelligenceStore {
  const bundle = structuredClone(world);
  edit(bundle.tables);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  importThrough(path, store, bundle);
  for (const project of store.listProjects()) store.updateProject(project.id, { status: "tracked" });
  return store;
}

beforeAll(() => {
  const { store } = seedProjectDataWorld(directory);
  stores.push(store);
  world = store.exportProjectData(everyProject(store));
});

afterAll(() => {
  for (const store of stores) store.close();
  rmSync(directory, { recursive: true, force: true });
});

describe.each(IMPORT_PATHS)("what an import takes is read (%s)", (path) => {
  it("takes a work summary update whose decisions carry their origin, as versions up to 1.7 wrote it", () => {
    const cell = '{"decisions":[{"text":"a","origin":"user_requested"}]}';
    const store = imported(path, (tables) => {
      tables.session_work_summary_updates[0]!.work_summary_json = cell;
    });
    const again = store.exportProjectData(everyProject(store));
    expect(again.tables.session_work_summary_updates[0]!.work_summary_json).toBe(cell);
  });

  // No version writes null there, so it is a text nobody can read: only the whole lists may take its place (#659).
  it.each([
    ["changed_files_json", "stored_value_unreadable"],
    ["changed_files_provenance_json", "stored_value_unreadable"],
    ["changed_file_changes_json", "updated"], // The update says nothing of this column, so it stays as it is.
  ])("takes JSON null in %s, shows lists, and a merge is %s", (column, outcome) => {
    const store = imported(path, (tables) => tables.sessions.forEach((row) => (row[column] = "null")));
    const sessionId = String(world.tables.sessions[0]!.id);
    const before = store.getSessionById(sessionId)!;
    for (const list of [before.changedFiles, before.changedFilesProvenance, before.changedFileChanges])
      expect(Array.isArray(list)).toBe(true);
    const files = { sessionId, changedFiles: ["b.ts"] };
    expect(store.updateSessionMetadata({ ...files, changedFilesMode: "merge" }).outcome).toBe(outcome);
    expect(store.updateSessionMetadata({ ...files, changedFilesMode: "replace" }).outcome).toBe("updated");
    expect(store.getSessionById(sessionId)!.changedFiles).toEqual(["b.ts"]);
  });

  it("shows no review, withdrawal, verification or earlier snapshot for a JSON null", () => {
    const store = imported(path, (tables) => {
      tables.knowledge_feedback = [];
      for (const row of tables.knowledge)
        Object.assign(row, { review_json: "null", convention_withdrawal_json: "null" });
      for (const row of tables.sessions) row.verification_json = "null";
      for (const row of tables.session_verification_updates) row.previous_json = "null";
      for (const row of tables.knowledge_audit) row.before_json = "null";
    });
    const found = store.searchKnowledge({ limit: 100 });
    if (found.outcome !== "knowledge") throw new Error("Expected the Knowledge");
    expect(found.items.length).toBeGreaterThan(0);
    for (const knowledge of found.items) {
      expect(knowledge).not.toHaveProperty("review");
      expect(knowledge).not.toHaveProperty("conventionWithdrawal");
    }
    const { tables } = store.exportProjectData(everyProject(store));
    expect(tables.sessions.map((row) => row.verification_json)).toEqual(tables.sessions.map(() => null));
    expect(tables.session_verification_updates.map((row) => row.previous_json)).toEqual(
      tables.session_verification_updates.map(() => null),
    );
    expect(tables.knowledge_audit.map((row) => row.before_json)).toEqual(tables.knowledge_audit.map(() => null));
  });

  it.each(["$x", "", '"', "$[", "content"])("reads the changed field of a history by its name: %j", (field) => {
    const store = imported(path, (tables) => {
      for (const row of tables.knowledge_audit) {
        row.action = "updated";
        row.before_json = JSON.stringify({ [field]: { nested: [true, null, "a"] }, other: 1 });
        row.after_json = JSON.stringify({ [field]: null, other: 2 });
        row.changed_fields_json = JSON.stringify([field]);
      }
    });
    for (const { knowledge_id } of world.tables.knowledge_audit) {
      const history = store.getKnowledgeHistory({ knowledgeId: String(knowledge_id), view: "changes" });
      if (history.outcome !== "knowledge_changes") throw new Error("Expected the changes");
      expect(history.changes.items.length).toBeGreaterThan(0);
      for (const change of history.changes.items)
        expect(change).toMatchObject({
          before: { [field]: { nested: [true, null, "a"] } },
          after: { [field]: null },
        });
    }
  });

  it.each([
    ["sessions", "changed_files_provenance_json", '[{"path":"","sources":["agent"]}]', true],
    ["sessions", "changed_files_provenance_json", '[{"path":"a.ts","sources":[1]}]', false],
    ["sessions", "changed_file_changes_json", '[{"path":"","status":"added"}]', true],
    ["agent_review_requests", "completion_pages_json", '[{"slug":"a","title":"b","reasons":[{"code":1}]}]', true],
  ] as const)(
    "asks of %s.%s only what a reader does, and takes the rest as unreadable: %s",
    (table, column, cell, readable) => {
      const run = (): WorkIntelligenceStore =>
        imported(path, (tables) => {
          for (const row of tables[table]) row[column] = cell;
        });
      expect(world.tables[table].length).toBeGreaterThan(0);
      const store = run();
      expect(
        store.writeProjectDataExport(
          everyProject(store),
          join(makeTemporaryDirectory("export-", directory), "all.json"),
        ).unreadableCells,
      ).toBe(readable ? 0 : world.tables[table].length);
      expect(store.exportProjectData(everyProject(store)).tables[table][0]![column]).toBe(cell);
    },
  );

  // Written past the import, as a database an older version filled may hold them.
  it.each(["-0", '"\\ud800"', "12345678901234567890", "1.10", "1e400", "true", '{"a\\"$":[-0,false]}'])(
    "reads a changed field of a history as the stored text reads: %s",
    (stored) => {
      const store = imported(path, () => {});
      const snapshot = `{${JSON.stringify('a"$')}:${stored}}`;
      (store as unknown as { db: DatabaseSync }).db
        .prepare(
          `UPDATE knowledge_audit SET action = 'updated', before_json = ?, after_json = ?, changed_fields_json = ?`,
        )
        .run(snapshot, snapshot, JSON.stringify(['a"$']));
      const value: unknown = JSON.parse(stored);
      const history = store.getKnowledgeHistory({
        knowledgeId: String(world.tables.knowledge_audit[0]!.knowledge_id),
        view: "changes",
      });
      if (history.outcome !== "knowledge_changes") throw new Error("Expected the changes");
      expect(history.changes.items.length).toBeGreaterThan(0);
      for (const change of history.changes.items)
        expect(change).toMatchObject({ before: { 'a"$': value }, after: { 'a"$': value } });
    },
  );

  it("reads a history whose changed field is a NUL character", () => {
    const store = imported(path, (tables) => {
      for (const row of tables.knowledge_audit) row.changed_fields_json = '["\\u0000"]';
    });
    for (const { knowledge_id } of world.tables.knowledge_audit)
      expect(store.getKnowledgeHistory({ knowledgeId: String(knowledge_id), view: "changes" }).outcome).toBe(
        "knowledge_changes",
      );
  });

  it("reads the null parts of a verification as undeclared, and the same verification again changes nothing", () => {
    const store = imported(path, (tables) => {
      for (const row of tables.sessions) row.verification_json = '{"status":"passed","summary":null,"gaps":null}';
    });
    const sessionId = String(world.tables.sessions[0]!.id);
    expect(store.getSessionById(sessionId)!.verification).toEqual({ status: "passed" });
    store.updateSessionMetadata({ sessionId, verification: { status: "passed", gaps: ["a"] } });
    expect(store.getSessionById(sessionId)!.verification).toEqual({ status: "passed", gaps: ["a"] });
  });

  describe("a page section without its Sessions", () => {
    const LACKING = ['[{"heading":"a","content":"b"}]', '[{"heading":"a","content":"b","sourceSessionIds":null}]'];
    const withSections = (sections: string) => (tables: ProjectDataExport["tables"]) => {
      for (const row of [...tables.knowledge_pages, ...tables.knowledge_page_versions]) row.sections_json = sections;
    };

    it.each(LACKING)("cites none, in every read of the page: %s", (sections) => {
      const store = imported(path, withSections(sections));
      for (const { id } of world.tables.sessions) expect(() => store.getSessionVoidImpact(String(id))).not.toThrow();
      const pages = store.listKnowledgePages();
      if (pages.outcome !== "knowledge_pages") throw new Error("Expected the pages");
      expect(pages.items.length).toBeGreaterThan(0);
      for (const page of pages.items)
        expect(page.sections).toEqual([{ heading: "a", content: "b", sourceSessionIds: [] }]);
      const { id } = world.tables.knowledge_page_versions[0]!;
      const pageId = String(world.tables.knowledge_page_versions[0]!.page_id);
      expect(store.getKnowledgePageVersion({ pageId, versionId: String(id) })).toMatchObject({
        version: { sections: [{ heading: "a", content: "b", sourceSessionIds: [] }] },
      });
    });

    it.each(LACKING)("is the same content on a second import, of the file and of its export: %s", (sections) => {
      const store = imported(path, withSections(sections));
      const exported = store.exportProjectData(everyProject(store));
      const file = structuredClone(world);
      withSections(sections)(file.tables);
      const written = structuredClone(world);
      withSections('[{"heading":"a","content":"b","sourceSessionIds":[]}]')(written.tables);
      for (const bundle of [file, exported, written]) {
        const result = importThrough(path, store, bundle);
        expect(Object.values(result.conflicts).every((count) => count === 0)).toBe(true);
        for (const table of ["knowledge_pages", "knowledge_page_versions"] as const)
          expect(result.skipped[table], table).toBe(bundle.tables[table].length);
      }
    });
  });
});

it("invents no review or withdrawal for a value a database already holds that is no object", () => {
  const store = imported("bundle", () => {});
  const { db } = store as unknown as { db: DatabaseSync };
  for (const value of ["null", "[]", "5", "{"]) {
    db.prepare("UPDATE knowledge SET review_json = @value, convention_withdrawal_json = @value").run({ value });
    const found = store.searchKnowledge({ limit: 100 });
    if (found.outcome !== "knowledge") throw new Error("Expected the Knowledge");
    expect(found.items.length).toBeGreaterThan(0);
    for (const knowledge of found.items) {
      expect(knowledge, value).not.toHaveProperty("review");
      expect(knowledge, value).not.toHaveProperty("conventionWithdrawal");
    }
  }
});
