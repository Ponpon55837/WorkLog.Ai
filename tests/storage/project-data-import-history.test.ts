import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";
import type { ProjectDataExport, ProjectDataImportResult } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const START = Date.parse("2026-09-01T00:00:00.000Z");
const COUNT_FIELDS = [
  "additions",
  "skipped",
  "conflicts",
  "updates",
  "keptLocal",
  "renumbered",
  "replacedLocal",
  "strategy",
  "changed",
] as const;

const stores: WorkIntelligenceStore[] = [];
const roots: string[] = [];
let clock = START;

beforeEach(() => {
  clock = START;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(clock);
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tick(): void {
  clock += 1000;
  vi.setSystemTime(clock);
}

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-import-history-"));
  roots.push(root);
  return root;
}

function open(path: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return store;
}

function sourceBundle(root: string, name = "History alpha"): ProjectDataExport {
  const projectRoot = join(root, name.replaceAll(" ", "-"));
  mkdirSync(projectRoot);
  const source = open(":memory:");
  const project = source.addProject(name, projectRoot);
  source.updateProject(project.id, { status: "tracked" });
  for (const key of ["one", "two"]) {
    source.finalizeSession({
      projectRoot,
      idempotencyKey: `${name}-${key}`,
      title: `${name} ${key}`,
      summary: "Synthetic Session for the import history.",
    });
  }
  return source.exportProjectData({ type: "all" });
}

function recordedByResult(result: ProjectDataImportResult) {
  return Object.fromEntries(COUNT_FIELDS.map((field) => [field, result[field]]));
}

function audit(
  path: string,
  importedAt: string,
  columns: Partial<Record<"additions" | "skipped" | "conflicts" | "details" | "digest", string>> = {},
): void {
  const db = new DatabaseSync(path);
  try {
    db.prepare(
      `INSERT INTO project_data_import_audits
       (id, source_digest, imported_at, additions_json, skipped_json, conflicts_json, remapped_paths_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      columns.digest ?? randomUUID(),
      importedAt,
      columns.additions ?? '{"sessions":1}',
      columns.skipped ?? "{}",
      columns.conflicts ?? "{}",
      columns.details ?? "[]",
    );
  } finally {
    db.close();
  }
}

describe("import history", () => {
  it("lists committed imports newest first with the numbers each import returned", () => {
    const root = tempRoot();
    const bundle = sourceBundle(root);
    const path = join(root, "destination.sqlite");
    const destination = open(path);
    expect(destination.listImportHistory()).toEqual({ items: [], hasOlder: false });

    const first = destination.importProjectData({ bundle });
    tick();
    const repeated = destination.importProjectData({ bundle });
    tick();
    const changedBundle = structuredClone(bundle);
    const [kept, added] = changedBundle.tables.sessions;
    kept!.summary = "A different summary under the same ID.";
    changedBundle.tables.sessions.push({ ...added!, id: "history-added", idempotency_key: "history-added" });
    const partial = destination.importProjectData({ bundle: changedBundle });

    expect(partial.conflicts.sessions).toBe(1);
    expect(partial.additions.sessions).toBe(1);
    expect(repeated.changed).toBe(false);
    const history = destination.listImportHistory();
    expect(history.hasOlder).toBe(false);
    expect(history.items).toEqual([
      { importedAt: partial.importedAt, sameSourceAsPrevious: false, ...recordedByResult(partial) },
      { importedAt: repeated.importedAt, sameSourceAsPrevious: true, ...recordedByResult(repeated) },
      { importedAt: first.importedAt, sameSourceAsPrevious: false, ...recordedByResult(first) },
    ]);

    destination.close();
    stores.splice(stores.indexOf(destination), 1);
    expect(open(path).listImportHistory()).toEqual(history);
  });

  it("says the same file only when the choices are the same too", () => {
    const root = tempRoot();
    const bundle = sourceBundle(root);
    const destination = open(join(root, "destination.sqlite"));
    destination.importProjectData({ bundle });
    tick();
    destination.importProjectData({ bundle, strategy: "newer-wins" });
    expect(destination.listImportHistory().items.map((item) => item.sameSourceAsPrevious)).toEqual([false, false]);
  });

  it("records whether a backup was written before the import", () => {
    const root = tempRoot();
    const bundle = sourceBundle(root);
    const path = join(root, "destination.sqlite");
    const destination = open(path);
    destination.importProjectData({ bundle });
    tick();
    destination.importProjectData({ bundle });
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db
        .prepare(
          `SELECT json_extract(remapped_paths_json, '$.backedUp') AS backed_up
           FROM project_data_import_audits ORDER BY imported_at`,
        )
        .all() as Array<{ backed_up: number }>;
      expect(rows.map((entry) => entry.backed_up)).toEqual([1, 0]);
    } finally {
      db.close();
    }
  });

  it("adds nothing for a preview or a rolled back import", () => {
    const root = tempRoot();
    const bundle = sourceBundle(root);
    const path = join(root, "destination.sqlite");
    const destination = open(path);
    const db = new DatabaseSync(path);
    db.exec(
      "CREATE TRIGGER reject_import_event BEFORE INSERT ON work_events BEGIN SELECT RAISE(ABORT, 'test failure'); END;",
    );
    db.close();

    destination.previewProjectDataImport({ bundle });
    expect(() => destination.importProjectData({ bundle })).toThrow();
    expect(destination.listImportHistory()).toEqual({ items: [], hasOlder: false });
  });

  it("reads old and damaged rows without inventing what they did not record", () => {
    const path = join(tempRoot(), "audits.sqlite");
    const store = open(path);
    audit(path, "2026-09-01T00:00:00.000Z", { details: '[{"projects":1,"snapshots":2}]' });
    audit(path, "2026-09-02T00:00:00.000Z", { details: '{"strategy":"merge","updates":{"sessions":2}}' });
    audit(path, "2026-09-03T00:00:00.000Z", { details: "not json" });
    audit(path, "2026-09-04T00:00:00.000Z", { additions: "7" });
    audit(path, "2026-09-05T00:00:00.000Z", {
      additions: '{"sessions":1,"knowledge":-1,"evidence":1.5,"projects":"2","C:\\\\synthetic":3}',
      details: '{"strategy":"other","changed":"yes","updates":[1],"explicit":[{"projects":1}]}',
    });

    const unrecorded = { updates: null, keptLocal: null, renumbered: null, replacedLocal: null, changed: null };
    const plain = { additions: { sessions: 1 }, skipped: {}, conflicts: {}, sameSourceAsPrevious: false };
    expect(store.listImportHistory().items).toStrictEqual([
      { importedAt: "2026-09-05T00:00:00.000Z", ...plain, ...unrecorded, strategy: null },
      { importedAt: "2026-09-04T00:00:00.000Z", sameSourceAsPrevious: false, unreadable: true },
      { importedAt: "2026-09-03T00:00:00.000Z", sameSourceAsPrevious: false, unreadable: true },
      {
        importedAt: "2026-09-02T00:00:00.000Z",
        ...plain,
        ...unrecorded,
        strategy: "merge",
        updates: { sessions: 2 },
      },
      { importedAt: "2026-09-01T00:00:00.000Z", ...plain, ...unrecorded, strategy: null },
    ]);
  });

  it("stops at ten, says older ones exist, and compares the tenth with the one before it", () => {
    const path = join(tempRoot(), "audits.sqlite");
    const store = open(path);
    for (let day = 1; day <= 12; day += 1) {
      audit(path, `2026-09-${String(day).padStart(2, "0")}T00:00:00.000Z`, day <= 3 ? { digest: "same" } : {});
    }
    const history = store.listImportHistory();
    expect(history.hasOlder).toBe(true);
    expect(history.items.map((item) => item.importedAt.slice(8, 10))).toEqual([
      "12",
      "11",
      "10",
      "09",
      "08",
      "07",
      "06",
      "05",
      "04",
      "03",
    ]);
    expect(history.items.at(-1)?.sameSourceAsPrevious).toBe(true);
  });

  it("reads through the imported_at index without sorting the table", () => {
    const store = open(join(tempRoot(), "audits.sqlite"));
    const db = (store as unknown as { db: DatabaseSync }).db;
    const { totals } = withReadProbe(db, () => store.listImportHistory());
    const statements = [...totals.bySql.keys()].filter((sql) => sql.includes("project_data_import_audits"));
    expect(statements).toHaveLength(1);
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${statements[0]!}`).all() as Array<{ detail: string }>).map(
      (entry) => entry.detail,
    );
    expect(plan[0]).toBe("SCAN project_data_import_audits USING INDEX idx_project_data_import_audits_imported_at");
    expect(plan.join("\n")).not.toContain("TEMP B-TREE FOR ORDER BY");
  });

  it("stays out of a portable export", () => {
    const root = tempRoot();
    const path = join(root, "destination.sqlite");
    const destination = open(path);
    destination.importProjectData({ bundle: sourceBundle(root) });
    const exported = destination.exportProjectData({ type: "all" });
    expect(Object.keys(exported.tables).sort()).toEqual([...PROJECT_DATA_TABLES].sort());
    const db = new DatabaseSync(path, { readOnly: true });
    const { source_digest: digest } = db.prepare("SELECT source_digest FROM project_data_import_audits").get() as {
      source_digest: string;
    };
    db.close();
    expect(JSON.stringify(exported)).not.toContain(digest);
  });
});
