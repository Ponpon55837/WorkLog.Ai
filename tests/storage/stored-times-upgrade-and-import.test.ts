// Gate B rows about stored times that had no whole test (C4 list): B4 (upgrade in place equals import of the 1.7
// export), B20 (a repaired database equals the import of its export), B29 (1.7.9 reads a 1.8 file), B30 (the three
// stored hashes).
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { RETIRED_TIME_COLUMN_LIST, TIME_COLUMN_LIST, type ProjectDataExport } from "../../packages/core/src/index.js";
import { PROJECT_DATA_LEGACY_COLUMNS, projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { maintainDatabase, repairStoredTimes } from "../../packages/storage/src/database-maintenance.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { copySample } from "../helpers/sample-copy.js";
import { copyOf17Database } from "../helpers/time-hash-fixture.js";
import { everyProject } from "../helpers/every-project.js";

const SAMPLE_46 = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type Rows = Record<string, Array<Record<string, unknown>>>;
const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;
const rowsOf = (bundle: ProjectDataExport) => bundle.tables as unknown as Rows;

function open(path: string, backups: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path, { backup: { directory: backups } });
  stores.push(store);
  return store;
}

const columnsOf = (db: DatabaseSync, table: string) =>
  (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((column) => column.name);

/** Runs `task` with the triggers of `db` off (some 1.7 tables are append-only). */
function withoutTriggers(db: DatabaseSync, task: () => void): void {
  const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{
    name: string;
    sql: string;
  }>;
  for (const { name } of triggers) db.exec(`DROP TRIGGER "${name}"`);
  task();
  for (const { sql } of triggers) db.exec(sql);
}

/** The spellings 1.7 accepted of the instant `text`, or of one inside the same millisecond. */
function spellings(text: string): string[] {
  const at = Date.parse(text);
  const offset = (hours: number) =>
    `${new Date(at + hours * 3_600_000).toISOString().slice(0, 23)}${hours < 0 ? "-" : "+"}${String(Math.abs(hours)).padStart(2, "0")}:00`;
  return [
    text,
    offset(8),
    text.replace("Z", "9Z"),
    offset(-7),
    at % 1000 === 0 ? text.replace(".000Z", "Z") : offset(14),
  ];
}

/** The rows a 1.7 export of `db` holds: each exported column the schema has, by ID; format 1. */
function exportOf17(db: DatabaseSync): ProjectDataExport {
  const tables = Object.fromEntries(
    Object.entries(projectDataExportTableColumns).map(([table, exported]) => {
      const present = columnsOf(db, table);
      const legacy = PROJECT_DATA_LEGACY_COLUMNS[table as keyof typeof PROJECT_DATA_LEGACY_COLUMNS] ?? [];
      const columns = [...exported, ...legacy].filter((column) => present.includes(column));
      if (columns.length === 0) return [table, []];
      const order = table === "outstanding_item_events" ? "created_at, id" : "id";
      return [
        table,
        db
          .prepare(`SELECT ${columns.join(", ")} FROM "${table}" ORDER BY ${order}`)
          .all()
          .map((row) => ({ ...row })),
      ];
    }),
  );
  return {
    format: "work-intelligence-export",
    formatVersion: 1,
    schemaVersion: 46,
    exportedAt: "2026-12-05T00:00:00.000Z",
    scope: { type: "all" },
    tables,
  } as unknown as ProjectDataExport;
}

/** What the two databases may differ in by design: a new project starts paused; 1.7 exported no audit step number. */
function comparable(bundle: ProjectDataExport): Rows {
  const tables = structuredClone(rowsOf(bundle));
  for (const project of tables.projects!) delete project.status;
  for (const audit of tables.knowledge_audit!) delete audit.sequence;
  // The version time of a Session: the upgrade keeps a content time that is not before `updated_at`, an import of an
  // older file takes none.
  for (const session of tables.sessions!) session.content_updated_at ??= session.updated_at;
  return tables;
}

const LISTS = [
  ["sessions", "completed_at DESC, walk_seq DESC"],
  ["sessions", "walk_seq DESC"],
  ["knowledge", "updated_at DESC, walk_seq DESC"],
  ["knowledge", "walk_seq DESC"],
  ["knowledge_candidates", "created_at DESC, walk_seq DESC"],
  ["knowledge_candidates", "decided_at DESC, walk_seq DESC"],
  ["knowledge_page_versions", "page_id, version DESC"],
  ["knowledge_audit", "knowledge_id, occurred_at DESC, sequence DESC, walk_seq DESC"],
  ["outstanding_items", "walk_seq"],
  ["session_links", "walk_seq"],
] as const;

describe("one 1.7 file, upgraded in place and imported (B4)", () => {
  it.each(IMPORT_PATHS)("stores the same values, orders each keyset list alike and exports the same (%s)", (path) => {
    const sample = copySample(SAMPLE_46);
    const raw = new DatabaseSync(sample.databasePath);
    let respelled = 0;
    withoutTriggers(raw, () => {
      let next = 0;
      for (const { table, column } of [...TIME_COLUMN_LIST, ...RETIRED_TIME_COLUMN_LIST]) {
        if (!columnsOf(raw, table).includes(column)) continue;
        const rows = raw
          .prepare(
            `SELECT rowid AS r, "${column}" AS v FROM "${table}" WHERE "${column}" IS NOT NULL AND "${column}" <> ''`,
          )
          .all() as Array<{ r: number; v: string }>;
        for (const { r, v } of rows) {
          const text = spellings(v)[next++ % 5]!;
          if (text !== v) respelled += 1;
          raw.prepare(`UPDATE "${table}" SET "${column}" = ? WHERE rowid = ?`).run(text, r);
        }
      }
      const ids = (raw.prepare("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: string }>).map(
        (row) => row.id,
      );
      const set = raw.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?");
      // The first UTC year, and one instant in three spellings, so a tie is ordered by the last key.
      set.run("0000-01-01T08:00:00+08:00", ids[0]!);
      set.run("2026-12-02T14:48:41.700Z", ids[1]!);
      set.run("2026-12-02T22:48:41.700+08:00", ids[2]!);
      set.run("2026-12-02T14:48:41.7009Z", ids[3]!);
    });
    expect(respelled).toBeGreaterThan(50);
    const file = exportOf17(raw);
    raw.close();
    const upgraded = open(sample.databasePath, join(sample.directory, "backups"));
    const imported = open(join(sample.directory, "imported.sqlite"), join(sample.directory, "backups-2"));
    expect(importThrough(path, imported, file).outcome).toBe("project_data_imported");

    const left = upgraded.exportProjectData(everyProject(upgraded));
    const right = imported.exportProjectData(everyProject(imported));
    expect(comparable(right)).toEqual(comparable(left));
    expect(left.tables.sessions.map((row) => row.completed_at)).toContain("0000-01-01T00:00:00.000Z");
    for (const [table, order] of LISTS) {
      const list = (store: WorkIntelligenceStore) =>
        (handle(store).prepare(`SELECT id FROM ${table} ORDER BY ${order}`).all() as Array<{ id: string }>).map(
          (row) => row.id,
        );
      expect(list(upgraded).length, table).toBeGreaterThan(0);
      expect(list(imported), `${table}: ${order}`).toEqual(list(upgraded));
    }
    expect(imported.listSessions({ limit: 100 }).map((session) => session.id)).toEqual(
      upgraded.listSessions({ limit: 100 }).map((session) => session.id),
    );
  });
});

describe("a repaired database and the import of its export (B20)", () => {
  it.each(IMPORT_PATHS)("hold the same values (%s)", (path) => {
    const sample = copySample(SAMPLE_46);
    const backups = join(sample.directory, "backups");
    const raw = new DatabaseSync(sample.databasePath);
    const [first, second] = raw.prepare("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: string }>;
    const BEFORE = "-000001-12-31T23:00:00.000Z";
    withoutTriggers(raw, () => {
      raw.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(BEFORE, first!.id);
      raw.prepare("UPDATE work_events SET occurred_at = ? WHERE session_id = ?").run(BEFORE, first!.id);
      raw.prepare("UPDATE sessions SET completed_at = '2026-12-02T22:48:41.1239+08:00' WHERE id = ?").run(second!.id);
    });
    const file = exportOf17(raw);
    raw.close();
    // The upgrade stops, and the file's export is refused for the same text.
    expect(() => open(sample.databasePath, backups)).toThrow(BEFORE);
    const target = open(join(sample.directory, "imported.sqlite"), join(sample.directory, "backups-2"));
    expect(() => importThrough(path, target, file)).toThrow(BEFORE);

    expect(
      repairStoredTimes({
        databasePath: sample.databasePath,
        readings: [{ read: BEFORE, as: "0000-01-01T09:00:00+08:00" }],
        backup: { directory: backups },
      }),
    ).toMatchObject({ upgraded: true, remaining: [] });
    const repaired = open(sample.databasePath, backups);
    const fresh = repaired.exportProjectData(everyProject(repaired));
    expect(importThrough(path, target, fresh).outcome).toBe("project_data_imported");
    const times = Object.fromEntries(fresh.tables.sessions.map((row) => [row.id, row.completed_at]));
    expect(times[first!.id]).toBe("0000-01-01T01:00:00.000Z");
    expect(times[second!.id]).toBe("2026-12-02T14:48:41.123Z");
    // A format-2 file carries the step number, so only the project's state differs.
    const values = (store: WorkIntelligenceStore) => {
      const tables = structuredClone(rowsOf(store.exportProjectData(everyProject(store))));
      for (const project of tables.projects!) delete project.status;
      return tables;
    };
    expect(values(target)).toEqual(values(repaired));
  });
});

/*
 * What 1.7.9 (schema 45) runs on a database before it opens it, copied from its database-inspection.ts and
 * database-preflight.ts: these texts are frozen and never follow the current source.
 */
const V179 = {
  schemaVersion: "SELECT MAX(version) AS version FROM schema_migrations",
  lineage: "SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC LIMIT 1",
  projectNames: "SELECT name FROM projects ORDER BY updated_at DESC, name ASC LIMIT 5",
  projectCount: "SELECT COUNT(*) AS total FROM projects",
  maintenance: `SELECT started_at, completed_at, status, backup_file_name, indexed_sessions,
                  indexed_knowledge, indexed_chunks, indexed_paths, failure_code
           FROM database_maintenance_runs ORDER BY started_at DESC LIMIT 1`,
} as const;
const V179_FAILURES = ["DATABASE_INTEGRITY_FAILED", "DATABASE_MAINTENANCE_FAILED"];

describe("1.7.9 reads a database of this version (B29)", () => {
  it("names its version, lineage and projects, and reads each maintenance record this version writes", () => {
    const sample = copySample(SAMPLE_46);
    const backup = { directory: join(sample.directory, "backups") };
    const written = maintainDatabase({ databasePath: sample.databasePath, backup });
    const db = new DatabaseSync(sample.databasePath);
    try {
      expect((db.prepare(V179.schemaVersion).get() as { version: number }).version).toBeGreaterThan(46);
      expect(db.prepare(V179.lineage).get()).toMatchObject({
        version: 1,
        name: expect.any(String),
        applied_at: expect.any(String),
      });
      expect(db.prepare(V179.projectCount).get()).toEqual({ total: 2 });
      expect(db.prepare(V179.projectNames).all()).toEqual([{ name: "Synthetic alpha" }, { name: "Synthetic beta" }]);
      expect(db.prepare(V179.maintenance).get()).toEqual({
        started_at: written.startedAt,
        completed_at: written.completedAt,
        status: "completed",
        backup_file_name: written.backupFileName,
        indexed_sessions: written.indexedSessions,
        indexed_knowledge: written.indexedKnowledge,
        indexed_chunks: written.indexedChunks,
        indexed_paths: written.indexedPaths,
        failure_code: null,
      });
      // 1.7.9 drops a record whose status or failure code it does not know; the table takes no other.
      const insert = db.prepare(
        `INSERT INTO database_maintenance_runs (id, started_at, completed_at, status, backup_file_name, failure_code)
         VALUES (?, '2099-01-01T00:00:00.000Z', '2099-01-01T00:00:01.000Z', ?, 'b.sqlite', ?)`,
      );
      for (const code of V179_FAILURES) insert.run(code, "failed", code);
      expect(() => insert.run("other", "failed", "DATABASE_BACKUP_FAILED")).toThrow(/CHECK/);
      expect(() => insert.run("other", "paused", null)).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });
});

/*
 * The hashes 1.7.36 computes over the time-hash fixture (tests/fixtures/time-hashes) with its two offset times written
 * as the standard text, obtained by running that build over the same rows.
 */
const STANDARD = {
  attention: {
    decision: "4d730f4766bef784fa125d815d8887b5442d123dd943f642c751e7925e08ed05",
    knowledge: "4b5b8abf5eba304d2e312237fd78ce85c6f426a2429513ff8e116ea0527a12b4",
    metadata: "49bb0c5c721b7f0be3d8b3d0bbc97834ac35d68164d1a6df1f6d762ed75d9b3e",
    outstanding: "97f4a962300374a2b503059b807d9ddf6d383802a121e0cf625a9e683d57f42d",
  },
  cleanup: ["a2ad8a45ea41c3c7199560ed627c7865254c6b71b448dc5b8240ae243d9d11a8"],
  review: {
    decision: "267974cad8bc8e246bca58ca0e0b564cba168e06064c74ea096739657d867399",
    knowledge: "485f0e70b54fca7cb947df6cd2e78b2dc4e9951a82551001f02d56a05d9ffd98",
  },
};

function storedHashes(db: DatabaseSync): typeof STANDARD {
  const pairs = (sql: string) =>
    Object.fromEntries((db.prepare(sql).all() as Array<{ k: string; h: string }>).map((row) => [row.k, row.h]));
  return {
    attention: pairs("SELECT kind AS k, source_revision AS h FROM attention_preferences"),
    cleanup: Object.values(pairs("SELECT id AS k, source_fingerprint AS h FROM outstanding_cleanup_request_items")),
    review: pairs("SELECT item_kind AS k, fingerprint AS h FROM agent_review_request_items"),
  } as typeof STANDARD;
}

/** A choice 1.7 made is not read by this form: its reminder shows again, and the stored value stays as it was. */
function expectShownAgain(store: WorkIntelligenceStore, before: typeof STANDARD): void {
  const attention = store.getAttention();
  if (attention.outcome !== "attention") throw new Error(attention.outcome);
  expect(attention.items.map((item) => item.kind)).toEqual(expect.arrayContaining(Object.keys(STANDARD.attention)));
  expect(storedHashes(handle(store)).attention).toEqual(before.attention);
}

describe("the three hashes 1.7 stored over times (B30)", () => {
  /** The rewrites per column the upgrade reported on migration 57's row. */
  const reported = (db: DatabaseSync) =>
    (
      JSON.parse(
        String((db.prepare("SELECT report AS r FROM schema_migrations WHERE version = 57").get() as { r: unknown }).r),
      ) as {
        rewritten: Record<string, number>;
      }
    ).rewritten;

  it("keeps each one over standard times, bit for bit, and reports no rewrite", () => {
    const copy = copyOf17Database();
    const raw = new DatabaseSync(copy.databasePath);
    raw.exec(`UPDATE sessions SET completed_at = '2026-01-01T00:00:00.000Z' WHERE completed_at LIKE '%+08:00';
      UPDATE knowledge SET last_confirmed_at = '2026-01-01T00:00:00.000Z' WHERE last_confirmed_at LIKE '%+08:00';`);
    for (const [kind, hash] of Object.entries(STANDARD.attention))
      raw.prepare("UPDATE attention_preferences SET source_revision = ? WHERE kind = ?").run(hash, kind);
    raw
      .prepare(
        "UPDATE outstanding_cleanup_request_items SET source_fingerprint = ?, source_completed_at = '2026-01-01T00:00:00.000Z'",
      )
      .run(STANDARD.cleanup[0]!);
    for (const [kind, hash] of Object.entries(STANDARD.review))
      raw.prepare("UPDATE agent_review_request_items SET fingerprint = ? WHERE item_kind = ?").run(hash, kind);
    raw.close();
    const store = open(copy.databasePath, join(copy.directory, "backups"));
    expect(reported(handle(store))).toEqual({});
    expect(storedHashes(handle(store))).toEqual(STANDARD);
    expectShownAgain(store, STANDARD);
  });

  it("changes one over an offset time once, to the standard value, and reports the rewritten times", () => {
    const copy = copyOf17Database();
    const raw = new DatabaseSync(copy.databasePath, { readOnly: true });
    const before = storedHashes(raw);
    expect(before).not.toEqual(STANDARD);
    raw.close();
    const store = open(copy.databasePath, join(copy.directory, "backups"));
    expect(reported(handle(store))).toMatchObject({ "sessions.completed_at": 1, "knowledge.last_confirmed_at": 1 });
    expectShownAgain(store, before);
    const upgraded = storedHashes(handle(store));
    stores.splice(stores.indexOf(store), 1);
    store.close();
    const reopened = open(copy.databasePath, join(copy.directory, "backups"));
    expect(storedHashes(handle(reopened))).toEqual(upgraded);
    expect({ cleanup: upgraded.cleanup, review: upgraded.review }).toEqual({
      cleanup: STANDARD.cleanup,
      // Placed for later work, which the upgrade cannot tell yet: the item turns stale instead of being carried.
      review: { ...STANDARD.review, knowledge: before.review.knowledge },
    });
  });
});
