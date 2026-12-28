import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { ProjectDataImportInput } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { TABLE_ORDER, UNIQUE_FIELDS } from "../../packages/storage/src/project-data-transfer.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

// Fictional data only.
const stores: WorkIntelligenceStore[] = [];
const databases: DatabaseSync[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Machine {
  readonly store: WorkIntelligenceStore;
  readonly root: string;
  readonly db: DatabaseSync;
}

function machines(...names: string[]): Machine[] {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-unique-keys-")));
  tempDirs.push(parent);
  return names.map((name) => {
    const root = join(parent, name);
    mkdirSync(root);
    const file = join(parent, `${name}.sqlite`);
    const store = new WorkIntelligenceStore(file);
    stores.push(store);
    const db = new DatabaseSync(file, { readOnly: true });
    databases.push(db);
    return { store, root, db };
  });
}

/** Unique indexes the planner settles without looking the key up, and how. */
const SETTLED_ELSEWHERE: Readonly<Record<string, string>> = {
  "projects(root_path)": "the caller maps the root",
  "session_links(session_id,related_session_id)": "holds within the key of the pair",
  "session_links(<expression>,<expression>)": "a file's link is planned against the row of its pair (planLink)",
  "knowledge_feedback(knowledge_id,occurred_at)": "a person's reports of one time are one report (joinReports)",
  "knowledge_page_versions(page_id,version)": "versions are numbered again by time",
  "outstanding_items(source_session_id,position)": "the list's membership places the rows",
  "metadata_backfill_requests(open)": "one open request a scope (request-merge)",
  "knowledge_candidate_requests(open)": "one open request a scope (request-merge)",
  "outstanding_cleanup_requests(open)": "one open request a scope (request-merge)",
  "agent_review_requests(open)": "one open request a scope (request-merge)",
};

describe("unique keys of an import", () => {
  it("looks up every unique key an imported table has, or says how it is settled", () => {
    const { db } = machines("schema")[0]!;
    const unknown: string[] = [];
    for (const table of TABLE_ORDER) {
      const indexes = db.prepare('SELECT name, origin FROM pragma_index_list(?) WHERE "unique" = 1').all(table) as {
        name: string;
        origin: string;
      }[];
      for (const { name, origin } of indexes) {
        if (origin === "pk") continue;
        const columns = (
          db.prepare("SELECT name FROM pragma_index_info(?)").all(name) as { name: string | null }[]
        ).map((column) => column.name ?? "<expression>");
        // `walk_seq` is this machine's own number, and a key holding the ID is taken only by the same row.
        if (columns.includes("walk_seq") || columns.includes("id")) continue;
        const { sql } = db.prepare("SELECT sql FROM sqlite_schema WHERE name = ?").get(name) as { sql: string | null };
        const key = `${table}(${/WHERE status IN/i.test(sql ?? "") ? "open" : columns.join(",")})`;
        const looked = (UNIQUE_FIELDS[table] ?? []).some(
          (fields) => [...fields].sort().join() === [...columns].sort().join(),
        );
        if (!looked && !(key in SETTLED_ELSEWHERE)) unknown.push(key);
      }
    }
    expect(unknown).toEqual([]);
  });

  it("two machines that noted the same Knowledge on one Session import each other", () => {
    const [a, b] = machines("a", "b") as [Machine, Machine];
    const project = a.store.addProject("Unique keys", a.root);
    a.store.updateProject(project.id, { status: "tracked" });
    const recorded = a.store.recordKnowledge({
      projectRoot: a.root,
      idempotencyKey: "rule",
      kind: "decision",
      title: "Rule",
      body: "Keep one queue.",
    });
    const finalized = a.store.finalizeSession({
      projectRoot: a.root,
      idempotencyKey: "work",
      title: "Work",
      summary: "Some work.",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      workSummary: { outcomes: ["o"], scope: ["s"], decisions: [], verification: ["v"], nextSteps: [] },
    });
    if (recorded.outcome !== "knowledge_recorded" || finalized.outcome !== "finalized") throw new Error("not set up");
    const send = (from: Machine, to: Machine) => {
      const input: ProjectDataImportInput = {
        bundle: from.store.exportProjectData({ type: "project", projectId: project.id }),
        strategy: "newer-wins",
        remap: [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }],
      };
      const preview = to.store.previewProjectDataImport(input);
      const result = to.store.importProjectData(input);
      expect(Object.values(result.conflicts).filter(Boolean)).toEqual([]);
      expect(result.changed).toBe(preview.writesData);
    };
    send(a, b);
    b.store.updateProject(project.id, { status: "tracked" });
    for (const machine of [a, b]) {
      machine.store.updateSessionMetadata({
        sessionId: finalized.session.id,
        appliedKnowledgeIds: [recorded.knowledge.id],
      });
    }
    const counts = (machine: Machine) =>
      machine.db.prepare("SELECT kind, COUNT(*) AS n FROM knowledge_feedback GROUP BY kind").all();
    const before = counts(a);
    expect(before).toEqual([{ kind: "applied", n: 1 }]);
    expect(counts(b)).toEqual(before);
    send(a, b);
    send(b, a);
    send(a, b);
    expect(counts(a)).toEqual(before);
    expect(counts(b)).toEqual(before);
  });
});
