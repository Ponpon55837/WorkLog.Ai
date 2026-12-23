import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  NOT_TIME_COLUMNS,
  PROJECT_DATA_TABLES,
  readStoredTime,
  storedTimeFindingLine,
  TIME_COLUMN_COPIES,
  TIME_COLUMN_LIST,
  TIME_COLUMNS,
  TIME_JSON_FIELDS,
  type TimeColumn,
} from "../../packages/core/src/index.js";
import { maintainDatabase, repairStoredTimes } from "../../packages/storage/src/database-maintenance.js";
import { DatabaseInitializationError } from "../../packages/storage/src/database-connection.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import {
  applySchemaMigrations,
  getAppliedSchemaVersions,
  readStoredTimePreflight,
} from "../../packages/storage/src/schema-migrations.js";
import { SearchRepository } from "../../packages/storage/src/search-repository.js";
import {
  reorderedSessions,
  respellStoredTimes,
  storedTimeCopyTriggers,
  storedTimeTriggers,
  storedTimeTriggersSql,
  timeColumnCopyFollowSql,
  timeColumnCopyMismatchSql,
  presentTimeColumns,
} from "../../packages/storage/src/stored-times.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { copySample } from "../helpers/sample-copy.js";
import { applyMigrationsThrough, undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { seedProjectDataWorld } from "./project-data-world.js";

// Stored times (plan K2, migration 57; r7m, r7n): every listed column holds NULL or a stored instant (the coverage time
// also the empty text), held by generated triggers. The upgrade rewrites other spellings of the same instant and stops,
// before its backup and without changing a byte, on a value that denotes no stored instant; `db:repair-instants` takes a
// reading per text and runs the same upgrade. Import refuses such a value with the same lines.

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function open(path: string, backupDirectory?: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path, backupDirectory ? { backup: { directory: backupDirectory } } : {});
  stores.push(store);
  return store;
}

function close(store: WorkIntelligenceStore): void {
  stores.splice(stores.indexOf(store), 1);
  store.close();
}

const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;
const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const backupCount = (directory: string) => (existsSync(directory) ? readdirSync(directory).length : 0);

/** A disk database with Sessions completed at `times`, one Knowledge record each, at schema 56 (before migration 57). */
function seeded(times: readonly string[]) {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-stored-times-"));
  directories.push(directory);
  const root = join(directory, "workspace");
  mkdirSync(root);
  const path = join(directory, "work-intelligence.sqlite");
  const backups = join(directory, "backups");
  const store = open(path, backups);
  const project = store.addProject("Instants", root);
  store.updateProject(project.id, { status: "tracked" });
  const sessions = times.map((completedAt, index) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `session-${index}`,
      title: `Session ${index}`,
      summary: `Fictional summary ${index}.`,
      startedAt: completedAt,
      completedAt,
      changedFiles: [],
      verification: { status: "passed" },
      events: [{ type: "note", summary: `Note ${index}.`, occurredAt: completedAt }],
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    return result.session.id;
  });
  const knowledge = times.map((_, index) => {
    const result = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `knowledge-${index}`,
      kind: "gotcha",
      title: `Rule ${index}`,
      body: `Fictional rule body ${index}.`,
      appliesTo: [`src/file-${index}.ts`],
    });
    if (result.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
    return result.knowledge.id;
  });
  undoMigrationsAfter(handle(store), 56);
  return { directory, root, path, backups, store, db: handle(store), sessions, knowledge };
}

/** Sets values as an earlier version stored them, and closes the database so a later open is a start. */
function storeAsEarlierVersion(here: ReturnType<typeof seeded>, writes: Array<[string, string, string, string]>) {
  for (const [table, column, id, value] of writes)
    here.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(value, id);
  close(here.store);
}

function refusal(path: string, backups: string): DatabaseInitializationError {
  try {
    open(path, backups);
  } catch (error) {
    if (error instanceof DatabaseInitializationError) return error;
    throw error;
  }
  throw new Error("Expected the upgrade to stop.");
}

const sessionTimes = (db: DatabaseSync) =>
  db.prepare("SELECT id, started_at, completed_at FROM sessions ORDER BY id").all() as Array<{
    id: string;
    started_at: string | null;
    completed_at: string;
  }>;

// What 1.7.9's MCP finalize stored for local year 0000 with a positive offset (r7n, run through the 1.7.9 build).
const YEAR_MINUS_ONE = [
  "-000001-12-31T00:01:00.000Z",
  "-000001-12-31T22:00:00.000Z",
  "-000001-12-31T23:00:00.000Z",
  "-000001-12-31T23:59:00.000Z",
] as const;

// S-1 (#659 B32): a derived index's copy of a stored time is not a stored time. It is named once, with its source, in
// `TIME_COLUMN_COPIES`; the upgrade and the trigger rebuild set each copy of a respelled source in the same transaction,
// so no copy ever differs from its source and nothing is left for a read to rebuild.
const SAMPLE_46 = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const DERIVED_TIME_TABLES = ["search_chunks", "search_paths", "related_work_paths"] as const;

/** Per copy in the list, the rows whose text differs from their source's, dirty or not. */
function copyMismatches(db: DatabaseSync): number[] {
  return TIME_COLUMN_COPIES.map((copy) => (db.prepare(timeColumnCopyMismatchSql(copy)).get() as { n: number }).n);
}

const NO_MISMATCH = TIME_COLUMN_COPIES.map(() => 0);

/** Per copy table split by kind of document, the kinds that carry a time and that no `TIME_COLUMN_COPIES` entry names. */
function rowsOutsideTheList(db: DatabaseSync): string[] {
  const found: string[] = [];
  for (const table of new Set(TIME_COLUMN_COPIES.map((copy) => copy.table))) {
    const copies = TIME_COLUMN_COPIES.filter((copy) => copy.table === table);
    for (const column of new Set(copies.map((copy) => copy.column))) {
      const split = copies.filter((copy) => copy.column === column && copy.docType);
      if (split.length === 0) continue;
      const kind = split[0]!.docType!.column;
      const declared = split.map((copy) => `'${copy.docType!.value}'`).join(", ");
      const rows = db
        .prepare(
          `SELECT DISTINCT ${kind} AS kind FROM ${table} WHERE ${column} IS NOT NULL AND ${kind} NOT IN (${declared})`,
        )
        .all() as Array<{ kind: string }>;
      found.push(...rows.map((row) => `${table}.${column}[${row.kind}]`));
    }
  }
  return found;
}

/**
 * Columns of the derived tables, whatever their name, that hold an instant but are neither a stored time nor a listed
 * copy: a time the indexer copies under a name the column-name test would not recognise (`last_seen`, `seen`).
 */
function undeclaredTimeCopies(db: DatabaseSync): string[] {
  const declared = new Set(TIME_COLUMN_COPIES.map((copy) => `${copy.table}.${copy.column}`));
  const tables = (
    db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string; sql: string }>
  ).filter(
    (table) =>
      !/VIRTUAL/i.test(table.sql) &&
      !TIME_COLUMNS[table.name] &&
      !NOT_TIME_COLUMNS[table.name] &&
      !table.name.startsWith("sqlite_"),
  );
  const found: string[] = [];
  for (const { name: table } of tables) {
    for (const { name: column } of db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>) {
      if (declared.has(`${table}.${column}`)) continue;
      const instant = db
        .prepare(
          `SELECT 1 FROM "${table}" WHERE typeof("${column}") = 'text' AND "${column}" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:*' LIMIT 1`,
        )
        .get();
      if (instant) found.push(`${table}.${column}`);
    }
  }
  return found;
}

/** Every copy set to its source's text, as 1.7's indexer left the index after its last read. */
function followSources(db: DatabaseSync): void {
  for (const copy of TIME_COLUMN_COPIES) db.exec(timeColumnCopyFollowSql(copy));
}

/**
 * The search index as rows: per document its chunks and paths in id order without the id, and the FTS vocabulary. Equal
 * digests mean a rebuild would write the same index (S-1 acceptance).
 */
function searchIndexDigest(db: DatabaseSync): string {
  const hash = createHash("sha256");
  for (const row of db
    .prepare(
      `SELECT doc_type, doc_id, project_id, field, heading, content, weight, doc_date, content_hash FROM search_chunks
       ORDER BY doc_type, doc_id, id`,
    )
    .all())
    hash.update(JSON.stringify(row));
  for (const row of db
    .prepare(
      `SELECT doc_type, doc_id, project_id, path, basename, weight, doc_date FROM search_paths
       ORDER BY doc_type, doc_id, rowid`,
    )
    .all())
    hash.update(JSON.stringify(row));
  db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.digest_vocab USING fts5vocab(main, 'search_fts', 'row')");
  for (const row of db.prepare("SELECT term, doc, cnt FROM temp.digest_vocab ORDER BY term").all())
    hash.update(JSON.stringify(row));
  db.exec("DROP TABLE temp.digest_vocab");
  return hash.digest("hex");
}

const relatedWorkRows = (db: DatabaseSync) =>
  db.prepare("SELECT doc_id, project_id, path, doc_date FROM related_work_paths ORDER BY doc_id, path").all();

/** Every Session's related-work paths rebuilt from the facts, one read per tracked project. */
function rebuildRelatedWork(store: WorkIntelligenceStore, db: DatabaseSync): void {
  db.exec(`INSERT OR IGNORE INTO related_work_dirty (session_id, project_id)
    SELECT id, project_id FROM sessions WHERE project_id IS NOT NULL`);
  const anchors = db
    .prepare(
      `SELECT min(s.id) AS id FROM sessions s JOIN projects p ON p.id = s.project_id
       WHERE s.voided_at IS NULL GROUP BY s.project_id`,
    )
    .all() as Array<{ id: string }>;
  for (const anchor of anchors) store.getRelatedWork(anchor.id);
}

const dirtyDocuments = (db: DatabaseSync) => ({
  search: (
    db.prepare("SELECT doc_type, doc_id FROM search_dirty ORDER BY doc_type, doc_id").all() as Array<{
      doc_type: string;
      doc_id: string;
    }>
  ).map((row) => `${row.doc_type}:${row.doc_id}`),
  related: (
    db.prepare("SELECT session_id, project_id FROM related_work_dirty ORDER BY session_id").all() as Array<{
      session_id: string;
      project_id: string;
    }>
  ).map((row) => `${row.session_id}:${row.project_id}`),
});

/** `iso` respelled with a +08:00 offset: the same instant, as a 1.7 writer could have stored it. */
const plusEight = (iso: string) => `${new Date(Date.parse(iso) + 8 * 3_600_000).toISOString().slice(0, 23)}+08:00`;

describe("an upgrade meeting stored times it cannot keep (B3b, B3c, B19)", () => {
  it("stops in the preflight with no backup and no byte changed, listing each text by class", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "2026-01-03T00:00:00.000Z"]);
    const [a, b, c] = here.sessions as [string, string, string];
    storeAsEarlierVersion(here, [
      ["sessions", "started_at", a, YEAR_MINUS_ONE[1]],
      ["sessions", "completed_at", a, YEAR_MINUS_ONE[2]],
      ["sessions", "started_at", b, YEAR_MINUS_ONE[1]],
      ["sessions", "completed_at", b, "0000-01-01T00:00:00.000Z"],
      ["sessions", "started_at", c, YEAR_MINUS_ONE[0]],
      ["sessions", "completed_at", c, YEAR_MINUS_ONE[3]],
    ]);
    // 1.7's index copies of those times are no stored times: the list names the Sessions' columns only (A4).
    const raw = new DatabaseSync(here.path);
    raw.exec(`INSERT INTO search_paths (doc_type, doc_id, project_id, path, basename, weight, doc_date)
        SELECT 'session', id, project_id, 'src/x.ts', 'x.ts', 1, completed_at FROM sessions;
      INSERT INTO related_work_paths (doc_id, project_id, path, doc_date)
        SELECT id, project_id, 'src/x.ts', completed_at FROM sessions;`);
    raw.close();
    const before = sha(here.path);

    const stopped = refusal(here.path, here.backups);
    expect(stopped.message).not.toMatch(/search_|related_work_paths/);
    expect(stopped.code).toBe("DATABASE_UNREADABLE_TIMES");
    expect(backupCount(here.backups)).toBe(0);
    expect(sha(here.path)).toBe(before);
    expect(stopped.message).toContain("stopped before changing anything or writing a backup");
    expect(stopped.message).toContain(
      'sessions.started_at "-000001-12-31T22:00:00.000Z" ×2 — outside:before, reads as -000001-12-31T22:00:00.000Z: a valid time an earlier version accepted; 1.8 stores UTC years 0000–9999',
    );
    expect(stopped.message).toContain('db:repair-instants "--read=-000001-12-31T23:00:00.000Z" "--as=<time>"');
    // No line says who wrote the value (r7n C6).
    expect(stopped.message).not.toMatch(/writer|produced|no version/i);

    const listed = repairStoredTimes({ databasePath: here.path, backup: { directory: here.backups } });
    expect(listed.upgraded).toBe(false);
    expect(new Set(listed.remaining.map((finding) => finding.value))).toEqual(new Set(YEAR_MINUS_ONE));
    expect(listed.remaining.every((finding) => finding.kind === "outside" && finding.side === "before")).toBe(true);
    expect(new Set(listed.remaining.map((finding) => finding.table))).toEqual(new Set(["sessions"]));
    expect(sha(here.path)).toBe(before);
  });

  it("names three classes in one list: before the range, after it, and not a time (B3c)", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    storeAsEarlierVersion(here, [
      ["sessions", "completed_at", here.sessions[0]!, YEAR_MINUS_ONE[2]],
      ["sessions", "completed_at", here.sessions[1]!, "2026-02-30T12:00:00.000Z"],
      ["knowledge", "updated_at", here.knowledge[0]!, "+010000-01-01T00:00:00.000Z"],
    ]);
    const message = refusal(here.path, here.backups).message;
    expect(message).toContain(
      'knowledge.updated_at "+010000-01-01T00:00:00.000Z" ×1 — outside:after, reads as +010000-01-01T00:00:00.000Z: a valid time an earlier version accepted',
    );
    expect(message).toContain(`sessions.completed_at "${YEAR_MINUS_ONE[2]}" ×1 — outside:before`);
    expect(message).toContain('sessions.completed_at "2026-02-30T12:00:00.000Z" ×1 — unreadable: not a time');
    expect(backupCount(here.backups)).toBe(0);
  });

  it("lists the empty text where it is no stored value, and keeps it where it is (r7m), with NULL for the empty flag", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z"]);
    here.db
      .prepare(
        "INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, snoozed_until, revision, updated_at) SELECT 'pref', project_id, 'outstanding', 'x', '1', 'snoozed', '', 1, '2026-01-01T00:00:00Z' FROM sessions LIMIT 1",
      )
      .run();
    storeAsEarlierVersion(here, [["knowledge", "convention_confirmed_at", here.knowledge[0]!, ""]]);
    const listed = repairStoredTimes({ databasePath: here.path });
    expect(
      listed.remaining.map((finding) => [`${finding.table}.${finding.column}`, finding.value, finding.kind]),
    ).toEqual([["attention_preferences.snoozed_until", "", "unreadable"]]);
    // One reading for the text, in every column that holds it; the no-fraction `updated_at` is only a spelling.
    const repaired = repairStoredTimes({
      databasePath: here.path,
      readings: [{ read: "", as: "2026-01-05T00:00:00+08:00" }],
      backup: { directory: here.backups },
    });
    expect(repaired).toMatchObject({ upgraded: true, remaining: [] });
    expect(repaired.rewritten).toMatchObject({
      "attention_preferences.snoozed_until": 1,
      "attention_preferences.updated_at": 1,
      "knowledge.convention_confirmed_at": 1,
    });
    const db = new DatabaseSync(here.path, { readOnly: true });
    expect(db.prepare("SELECT snoozed_until, updated_at FROM attention_preferences").get()).toEqual({
      snoozed_until: "2026-01-04T16:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    expect(db.prepare("SELECT convention_confirmed_at FROM knowledge WHERE id = ?").get(here.knowledge[0]!)).toEqual({
      convention_confirmed_at: null,
    });
    db.close();
  });
});

describe("db:repair-instants (B3d)", () => {
  it("takes one reading per text for every column, refuses an unlisted text and a time outside the range", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    const [a, b] = here.sessions as [string, string];
    storeAsEarlierVersion(here, [
      ["sessions", "started_at", a, YEAR_MINUS_ONE[1]],
      ["sessions", "completed_at", a, YEAR_MINUS_ONE[2]],
      ["sessions", "started_at", b, YEAR_MINUS_ONE[0]],
      ["sessions", "completed_at", b, YEAR_MINUS_ONE[3]],
    ]);
    const raw = new DatabaseSync(here.path);
    raw.prepare("UPDATE work_events SET occurred_at = (SELECT completed_at FROM sessions WHERE id = session_id)").run();
    raw
      .prepare(
        "UPDATE search_chunks SET doc_date = (SELECT completed_at FROM sessions WHERE id = doc_id) WHERE doc_type = 'session'",
      )
      .run();
    raw.close();
    const before = sha(here.path);
    const repair = (readings: Array<{ read: string; as: string }>) =>
      repairStoredTimes({ databasePath: here.path, readings, backup: { directory: here.backups } });

    expect(() => repair([{ read: "2026-01-01T00:00:00.000Z", as: "2026-01-01T00:00:00Z" }])).toThrow(
      expect.objectContaining({ code: "TIME_READING_NOT_LISTED" }),
    );
    expect(() => repair([{ read: YEAR_MINUS_ONE[2], as: "0000-01-01T00:00:00+01:00" }])).toThrow(
      expect.objectContaining({ code: "TIME_READING_INVALID" }),
    );
    // Readings that leave a text unread list it, and change nothing.
    expect(repair([{ read: YEAR_MINUS_ONE[2], as: "0000-01-01T23:00:00Z" }])).toMatchObject({ upgraded: false });
    expect(sha(here.path)).toBe(before);
    expect(backupCount(here.backups)).toBe(0);

    const readings = YEAR_MINUS_ONE.map((read, index) => ({ read, as: `0000-01-01T0${index + 1}:00:00Z` }));
    expect(repair(readings)).toMatchObject({ upgraded: true, remaining: [] });
    expect(backupCount(here.backups)).toBe(1);
    const db = new DatabaseSync(here.path, { readOnly: true });
    const times = Object.fromEntries(sessionTimes(db).map((row) => [row.id, row]));
    // Distinct readings give distinct values in the order given; the duration is kept.
    expect(times[a]).toMatchObject({
      started_at: "0000-01-01T02:00:00.000Z",
      completed_at: "0000-01-01T03:00:00.000Z",
    });
    expect(times[b]).toMatchObject({
      started_at: "0000-01-01T01:00:00.000Z",
      completed_at: "0000-01-01T04:00:00.000Z",
    });
    // Copies equal their Session.
    expect(
      db
        .prepare(
          `SELECT count(*) AS differ FROM work_events e JOIN sessions s ON s.id = e.session_id WHERE e.occurred_at <> s.completed_at`,
        )
        .get(),
    ).toEqual({ differ: 0 });
    // An index copy is rebuilt from its Session: the repaired Sessions are marked, and the next read rebuilds them (A5).
    expect(dirtyDocuments(db).search).toEqual(expect.arrayContaining([`session:${a}`, `session:${b}`]));
    expect(getAppliedSchemaVersions(db)).toContain(57);
    db.close();
    // Nothing is left to repair; the store opens.
    expect(repairStoredTimes({ databasePath: here.path })).toEqual({ upgraded: false, remaining: [], warnings: [] });
    const reopened = handle(open(here.path, here.backups));
    new SearchRepository(reopened).syncIndex();
    const copies = reopened
      .prepare(
        `SELECT count(*) AS indexed, sum(c.doc_date <> s.completed_at) AS differ FROM search_chunks c
         JOIN sessions s ON s.id = c.doc_id WHERE c.doc_type = 'session'`,
      )
      .get() as { indexed: number; differ: number };
    expect(copies.indexed).toBeGreaterThan(0);
    expect(copies.differ).toBe(0);
  });
});

describe("migration 57 on a database holding only stored instants (B28)", () => {
  it("changes no row, stamp, revision or schema text, and reports nothing", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    const state = (db: DatabaseSync) => ({
      revision: db.prepare("SELECT data_revision FROM change_revisions").get(),
      stamps: db.prepare("SELECT id, walk_seq FROM sessions ORDER BY id").all(),
      knowledge: db.prepare("SELECT id, walk_seq, change_seq FROM knowledge ORDER BY id").all(),
      schema: db
        .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'trg_instant_%' ORDER BY type, name")
        .all()
        .filter((row) => (row as { name: string }).name !== "schema_migrations"),
      rows: Object.keys(TIME_COLUMNS).map(
        (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number },
      ),
      times: presentTimeColumns(db, TIME_COLUMN_LIST).map((entry) =>
        db.prepare(`SELECT group_concat(${entry.column}, '|') AS v FROM ${entry.table}`).get(),
      ),
    });
    const before = state(here.db);
    // Migration 57 alone: later migrations (59 adds Evidence stamps and indexes) change the schema on purpose.
    applyMigrationsThrough(here.db, 57);
    expect(state(here.db)).toEqual(before);
    expect(here.db.prepare("SELECT report FROM schema_migrations WHERE version = 57").get()).toEqual({
      report: JSON.stringify({ rewritten: {}, reindexedSessions: 0 }),
    });
    // The trigger set is the generated one: two per listed table, whatever an earlier build left.
    const triggers = (
      here.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_instant_%' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(triggers).toEqual(
      Object.keys(TIME_COLUMNS)
        .flatMap((table) => [`trg_instant_${table}_insert`, `trg_instant_${table}_update`])
        .sort(),
    );
  });

  it("rewrites only spellings, counted per column, and a second pass changes nothing (idempotent)", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z"]);
    here.db
      .prepare(
        "UPDATE sessions SET completed_at = '2026-01-01T08:00:00+08:00', started_at = '2026-01-01T00:00:00.9999Z'",
      )
      .run();
    here.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(here.db, { timeHashes: null });
    here.db.exec("COMMIT");
    expect(
      JSON.parse(
        (here.db.prepare("SELECT report FROM schema_migrations WHERE version = 57").get() as { report: string }).report,
      ),
    ).toEqual({
      rewritten: { "sessions.completed_at": 1, "sessions.started_at": 1 },
      reindexedSessions: 0,
    });
    expect(sessionTimes(here.db)[0]).toMatchObject({
      started_at: "2026-01-01T00:00:00.999Z",
      completed_at: "2026-01-01T00:00:00.000Z",
    });
    const after = sessionTimes(here.db);
    // The respelling again: every value is stored, so no row is written and nothing is counted.
    here.db.exec("CREATE TEMP TABLE row_writes (n INTEGER); INSERT INTO row_writes VALUES (0)");
    here.db.exec(`CREATE TEMP TRIGGER count_session_writes AFTER UPDATE ON main.sessions BEGIN
      UPDATE row_writes SET n = n + 1; END`);
    // Nor is an index copy written again (A6): the copy triggers fire only on a source that changes.
    const copies = storedTimeCopyTriggers(TIME_COLUMN_LIST);
    here.db.exec("CREATE TEMP TABLE copy_writes (n INTEGER); INSERT INTO copy_writes VALUES (0)");
    here.db.exec(`CREATE TEMP TRIGGER count_copy_writes AFTER UPDATE ON main.search_chunks BEGIN
      UPDATE copy_writes SET n = n + 1; END`);
    here.db.exec(copies.create);
    expect(respellStoredTimes(here.db, TIME_COLUMN_LIST, [], undefined)).toEqual(new Map());
    here.db.exec(copies.drop);
    expect(sessionTimes(here.db)).toEqual(after);
    expect(here.db.prepare("SELECT n FROM row_writes").get()).toEqual({ n: 0 });
    expect(here.db.prepare("SELECT n FROM copy_writes").get()).toEqual({ n: 0 });
  });
});

describe("the definition of the stored times (B18)", () => {
  function schemaDatabase(): DatabaseSync {
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    return handle(store);
  }

  it("lists every column whose name reads like a time, once, with no default, CHECK or unique index naming it", () => {
    const db = schemaDatabase();
    const tables = (
      db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL").all() as Array<{
        name: string;
        sql: string;
      }>
    ).filter((table) => !/VIRTUAL/i.test(table.sql));
    const found: string[] = [];
    for (const { name: table, sql } of tables) {
      const columns = db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; dflt_value: unknown }>;
      for (const column of columns) {
        if (!/(_at|_until|_through|_date|^doc_date|range_from|range_to|time_zone)$/.test(column.name)) continue;
        found.push(`${table}.${column.name}`);
        const entry = TIME_COLUMNS[table]?.[column.name];
        if (!entry) continue;
        expect(column.dflt_value, `${table}.${column.name} has a default`).toBeNull();
        const checks = [...sql.matchAll(/CHECK\s*\(([^()]|\([^()]*\))*\)/gi)].map((match) => match[0]);
        // A CHECK may test a listed column for NULL only: the upgrade keeps NULL and non-NULL as they are.
        const named = checks.filter((check) =>
          new RegExp(`\\b${column.name}\\b`).test(
            check.replace(new RegExp(`\\b${column.name}\\s+IS\\s+(NOT\\s+)?NULL`, "gi"), ""),
          ),
        );
        expect(named, `${table}.${column.name}`).toEqual([]);
      }
      for (const index of db.prepare(`PRAGMA index_list("${table}")`).all() as Array<{
        name: string;
        unique: number;
      }>) {
        if (!index.unique) continue;
        const names = (db.prepare(`PRAGMA index_info("${index.name}")`).all() as Array<{ name: string }>).map(
          (row) => row.name,
        );
        expect(
          names.filter((name) => TIME_COLUMNS[table]?.[name]),
          index.name,
        ).toEqual([]);
      }
    }
    const listed = TIME_COLUMN_LIST.map((entry) => `${entry.table}.${entry.column}`);
    const excluded = Object.entries(NOT_TIME_COLUMNS).flatMap(([table, columns]) =>
      Object.keys(columns).map((column) => `${table}.${column}`),
    );
    const copies = [...new Set(TIME_COLUMN_COPIES.map((copy) => `${copy.table}.${copy.column}`))];
    expect([...listed, ...excluded, ...copies].sort()).toEqual(found.sort());
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).toHaveLength(81);
  });

  it('quotes every identifier: columns named order, to, ended at and a"b compile and refuse', () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`CREATE TABLE "odd table" ("order" TEXT, "to" TEXT, "ended at" TEXT, "a""b" TEXT)`);
      const columns: TimeColumn[] = ["order", "to", "ended at", 'a"b'].map((column) => ({
        table: "odd table",
        column,
      }));
      db.exec(storedTimeTriggersSql(columns));
      const insert = db.prepare(`INSERT INTO "odd table" VALUES (?, ?, ?, ?)`);
      insert.run("2026-01-01T00:00:00.000Z", null, null, "9999-12-31T23:59:59.999Z");
      for (const value of ["2026-01-01T00:00:00Z", "", "2026-01-01T00:00:00.000Z\0", "-000001-12-31T23:00:00.000Z"])
        expect(() => insert.run(null, null, value, null), JSON.stringify(value)).toThrow(
          "a stored time must be an instant in the form YYYY-MM-DDTHH:mm:ss.SSSZ",
        );
      expect(() => db.prepare(`UPDATE "odd table" SET "a""b" = 'soon'`).run()).toThrow(
        "a stored time must be an instant",
      );
      db.exec(
        `DROP TRIGGER trg_instant_odd_table_insert; INSERT INTO "odd table" VALUES ('2026-01-01T08:00:00+08:00', NULL, NULL, NULL);`,
      );
      expect(respellStoredTimes(db, columns, [], undefined)).toEqual(new Map([["odd table.order", 1]]));
      expect(db.prepare(`SELECT "order" FROM "odd table" WHERE rowid = 2`).get()).toEqual({
        order: "2026-01-01T00:00:00.000Z",
      });
    } finally {
      db.close();
    }
  });

  it("keeps the empty text only in the coverage time, and reads a stored time once as it reads it twice", () => {
    const db = schemaDatabase();
    expect(() => db.exec("UPDATE knowledge_pages SET covered_through_completed_at = ''")).not.toThrow();
    const texts = [
      "",
      "2026-01-01T08:00:00+08:00",
      "2026-01-01T00:00:00.000Z",
      "-000001-12-31T23:00:00.000Z",
      "x",
      null,
    ];
    for (const entry of TIME_COLUMN_LIST)
      for (const text of texts) {
        const once = readStoredTime(entry, text);
        if (once.kind !== "stored") continue;
        expect(readStoredTime(entry, once.value), `${entry.table}.${entry.column} ${text}`).toEqual(once);
      }
    expect(readStoredTime(TIME_COLUMNS.knowledge_pages!.covered_through_completed_at!, "")).toEqual({
      kind: "stored",
      value: "",
    });
    expect(readStoredTime(TIME_COLUMNS.knowledge_pages!.sourced_through!, "")).toEqual({ kind: "unreadable" });
    expect(readStoredTime(TIME_COLUMNS.knowledge!.convention_confirmed_at!, "")).toEqual({
      kind: "stored",
      value: null,
    });
  });
});

describe("import and export of stored times (B20)", () => {
  it("refuses a file holding a time outside the range or not a time, with the upgrade's lines, streamed or not", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    here.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(here.db, { timeHashes: null });
    here.db.exec("COMMIT");
    const bundle = here.store.exportProjectData({ type: "all" });
    const edited = structuredClone(bundle);
    edited.tables.sessions[0]!.completed_at = YEAR_MINUS_ONE[2];
    edited.tables.sessions[1]!.completed_at = "2026-02-30T12:00:00.000Z";
    for (const path of IMPORT_PATHS) {
      const target = open(join(here.directory, `target-${path}.sqlite`));
      let message = "";
      try {
        importThrough(path, target, edited);
      } catch (error) {
        message = (error as Error).message;
      }
      for (const finding of [
        {
          kind: "outside" as const,
          side: "before" as const,
          exact: YEAR_MINUS_ONE[2],
          table: "sessions",
          column: "completed_at",
          value: YEAR_MINUS_ONE[2],
          count: 1,
        },
        {
          kind: "unreadable" as const,
          table: "sessions",
          column: "completed_at",
          value: "2026-02-30T12:00:00.000Z",
          count: 1,
        },
      ])
        expect(message, path).toContain(storedTimeFindingLine(finding));
      expect(handle(target).prepare("SELECT count(*) AS n FROM sessions").get(), path).toEqual({ n: 0 });
    }
  });

  it("stores the truncated instant of a longer fraction and an offset, and a re-export holds the same values", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z"]);
    here.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(here.db, { timeHashes: null });
    here.db.exec("COMMIT");
    const bundle = here.store.exportProjectData({ type: "all" });
    bundle.tables.sessions[0]!.completed_at = "2026-12-31T23:59:59.9999Z";
    bundle.tables.sessions[0]!.started_at = "2027-01-01T07:59:59+08:00";
    bundle.tables.work_events[0]!.occurred_at = "2027-01-01T07:59:59.5+08:00";
    for (const path of IMPORT_PATHS) {
      const target = open(join(here.directory, `target-${path}.sqlite`));
      importThrough(path, target, bundle);
      expect(sessionTimes(handle(target))[0], path).toMatchObject({
        started_at: "2026-12-31T23:59:59.000Z",
        completed_at: "2026-12-31T23:59:59.999Z",
      });
      const event = String(bundle.tables.work_events[0]!.id);
      expect(handle(target).prepare("SELECT occurred_at FROM work_events WHERE id = ?").get(event), path).toEqual({
        occurred_at: "2026-12-31T23:59:59.500Z",
      });
      const again = target.exportProjectData({ type: "all" });
      expect(again.tables.sessions[0], path).toMatchObject({
        started_at: "2026-12-31T23:59:59.000Z",
        completed_at: "2026-12-31T23:59:59.999Z",
      });
    }
  });

  // #659 mcp-a round 8 (X-1): the streamed import spills every long text before the plan, so a respelling done at plan
  // time never saw these values and the trigger refused the file. Every listed time of every exported table, from the
  // one list, is respelled with an offset in one file of a world with a row in every table, and stored in its one
  // spelling on both paths.
  it("stores every listed time of every exported table in its stored spelling, on both import paths (X-1)", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-stored-times-world-"));
    directories.push(directory);
    const world = seedProjectDataWorld(directory);
    stores.push(world.store);
    const bundle = structuredClone(world.store.exportProjectData({ type: "all" }));
    const tables = bundle.tables as unknown as Record<string, Array<Record<string, unknown>>>;
    const withOffset = (instant: string) =>
      `${new Date(Date.parse(instant) + 8 * 3_600_000).toISOString().slice(0, 23)}+08:00`;
    const expected: Array<{ table: string; column: string; id: string; stored: string | null }> = [];
    // Only a row outside its Session's list holds a time of leaving it.
    const retired = {
      ...tables.outstanding_items![0]!,
      id: "retired-item",
      text: "An item no list holds",
      position: 9,
      retired_at: "2026-09-20T10:00:00.250Z",
    };
    tables.outstanding_items!.push(retired);
    const exported = TIME_COLUMN_LIST.filter((entry) =>
      (PROJECT_DATA_TABLES as readonly string[]).includes(entry.table),
    );
    for (const { table, column } of exported) {
      const rows = tables[table]!;
      // A row holding the time, or else one that keeps it: an import withdraws an archived Knowledge's convention.
      const row =
        rows.find((candidate) => typeof candidate[column] === "string" && candidate[column] !== "") ??
        rows.find(
          (candidate) => table !== "knowledge" || (candidate.status === "active" && candidate.review_json === null),
        );
      expect(row, `${table} has a row`).toBeDefined();
      const stored =
        typeof row![column] === "string" && row![column] !== "" ? String(row![column]) : "2026-09-20T10:00:00.250Z";
      expect(readStoredTime({}, stored)).toEqual({ kind: "stored", value: stored });
      row![column] = withOffset(stored);
      // A snooze time is held only by a snoozed preference, and an import makes every preference visible again.
      const snooze = table === "attention_preferences" && column === "snoozed_until";
      if (snooze) row!.state = "snoozed";
      expected.push({ table, column, id: String(row!.id), stored: snooze ? null : stored });
    }
    for (const field of TIME_JSON_FIELDS) {
      const row = tables[field.table]!.find((candidate) => Array.isArray(JSON.parse(String(candidate[field.column]))));
      expect(row, `${field.table}.${field.column} has a list`).toBeDefined();
      const elements = JSON.parse(String(row![field.column])) as Array<Record<string, unknown>>;
      if (elements.length === 0) elements.push({ heading: "Lamp", content: "The lamp turns.", sourceSessionIds: [] });
      elements[0]![field.key] = withOffset("2026-09-20T10:00:00.250Z");
      row![field.column] = JSON.stringify(elements);
      expected.push({
        table: field.table,
        column: field.column,
        id: String(row!.id),
        stored: "2026-09-20T10:00:00.250Z",
      });
    }
    expect(expected.length).toBe(exported.length + TIME_JSON_FIELDS.length);
    for (const path of IMPORT_PATHS) {
      const target = open(join(directory, `target-${path}.sqlite`));
      importThrough(path, target, bundle);
      for (const { table, column, id, stored } of expected) {
        const value = (
          handle(target).prepare(`SELECT "${column}" AS value FROM "${table}" WHERE id = ?`).get(id) as
            { value: unknown } | undefined
        )?.value;
        if (TIME_JSON_FIELDS.some((field) => field.table === table && field.column === column))
          expect(String(value), `${path} ${table}.${column}`).toContain(`"${stored}"`);
        else expect(value, `${path} ${table}.${column}`).toBe(stored);
      }
    }
  });

  it("imports a file of stored times and exports it again byte for byte, on both import paths", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-stored-times-trip-"));
    directories.push(directory);
    const world = seedProjectDataWorld(directory);
    stores.push(world.store);
    const bundle = world.store.exportProjectData({ type: "all" });
    // An import adds projects paused and makes attention preferences visible; the export's time and scope are its own.
    const bytes = (file: typeof bundle) => {
      const { exportedAt: _exportedAt, scope: _scope, ...rest } = structuredClone(file);
      for (const project of rest.tables.projects) delete project.status;
      for (const preference of rest.tables.attention_preferences) Object.assign(preference, { state: "visible" });
      return JSON.stringify(rest);
    };
    for (const path of IMPORT_PATHS) {
      const target = open(join(directory, `trip-${path}.sqlite`));
      expect(target.previewProjectDataImport({ bundle }).instantsRewritten, path).toBeUndefined();
      importThrough(path, target, bundle);
      expect(bytes(target.exportProjectData({ type: "all" })), path).toBe(bytes(bundle));
    }
  });
});

describe("Knowledge page coverage across the upgrade (B31)", () => {
  function written() {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    here.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(here.db, { timeHashes: null });
    here.db.exec("COMMIT");
    const { store, root } = here;
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
    const read = store.getKnowledgePageContext({ projectRoot: root, slug: "architecture" }) as { reviewToken: string };
    const saved = store.saveKnowledgePage({
      projectRoot: root,
      slug: "architecture",
      idempotencyKey: "page-1",
      reviewToken: read.reviewToken,
      sections: [{ heading: "Lamp", content: "The lamp turns.", sourceSessionIds: [...here.sessions] }],
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    return here;
  }

  const token = (fields: Record<string, unknown>, prefix = "kpr3.") =>
    `${prefix}${Buffer.from(JSON.stringify(fields), "utf8").toString("base64url")}`;
  const decode = (text: string) =>
    JSON.parse(Buffer.from(text.slice("kpr3.".length), "base64url").toString("utf8")) as Record<string, unknown>;

  it("reads a token's time like a stored time: another spelling of the saved point is that point (B31 token)", () => {
    const here = written();
    const later = here.store.finalizeSession({
      projectRoot: here.root,
      idempotencyKey: "later",
      title: "Later",
      summary: "Later work.",
      completedAt: "2026-01-03T10:00:00.000Z",
      changedFiles: [],
      verification: { status: "passed" },
    });
    expect(later.outcome).toBe("finalized");
    const read = here.store.getKnowledgePageContext({ projectRoot: here.root, slug: "architecture" }) as {
      reviewToken: string;
    };
    const fields = decode(read.reviewToken);
    expect(fields.at).toBe("2026-01-03T10:00:00.000Z");
    const save = (reviewToken: string, key: string) =>
      here.store.saveKnowledgePage({
        projectRoot: here.root,
        slug: "architecture",
        idempotencyKey: key,
        reviewToken,
        sections: [{ heading: "Lamp", content: `The lamp turns ${key}.`, sourceSessionIds: [...here.sessions] }],
      }).outcome;
    // An unreadable time is no token; the same instant with an offset is that instant. A 1.7 token (`kpr1.`, no read
    // time) is refused: the read is made again (#697).
    expect(save(token(fields, "kpr1."), "old-prefix")).toBe("invalid_review_token");
    expect(save(token({ ...fields, at: "2026-02-30T10:00:00Z" }), "unreadable")).toBe("invalid_review_token");
    expect(save(token({ ...fields, at: "0000-01-01T00:00:00+01:00" }), "outside")).toBe("invalid_review_token");
    expect(save(token({ ...fields, at: "2026-01-03T18:00:00+08:00" }), "offset")).toBe("knowledge_page_saved");
  });

  it("keeps each 1.7 coverage state, with only a time's spelling changed, and counts the list from the context's position (B31 state, readers)", () => {
    const here = written();
    const raw = here.db;
    // The cited Sessions change a known file, so a Session of another file is unrelated to the page.
    raw.exec(`UPDATE sessions SET changed_files_json = '["src/lamp.ts"]'`);
    const page = raw.prepare("SELECT id FROM knowledge_pages WHERE version > 0").get() as { id: string };
    // Two Sessions at one time; the page covers that time without an ID and its review cursor names the first.
    const t = "2026-01-05T00:00:00.000Z";
    const tied = ["tie-a", "tie-b"].map((key) => {
      const result = here.store.finalizeSession({
        projectRoot: here.root,
        idempotencyKey: key,
        title: key,
        summary: `${key}.`,
        completedAt: t,
        changedFiles: [`src/${key}.ts`],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      return result.session.id;
    });
    const [first, second] = [...tied].sort();
    raw
      .prepare(
        "UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = ?, checked_through_session_id = ? WHERE id = ?",
      )
      .run(t, first!, first!, page.id);
    const listed = here.store.listKnowledgePages({ projectRoot: here.root }) as unknown as {
      items?: Array<{ slug: string; newSessionCount: number }>;
      pages?: Array<{ slug: string; newSessionCount: number }>;
    };
    const entry = (listed.items ?? listed.pages ?? []).find((item) => item.slug === "architecture");
    const context = here.store.getKnowledgePageContext({ projectRoot: here.root, slug: "architecture" }) as {
      sessions: Array<{ id: string; reasons: string[] }>;
    };
    const fresh = context.sessions.filter((session) => session.reasons.includes("new")).map((session) => session.id);
    expect(fresh).toEqual([second]);
    expect(entry?.newSessionCount).toBe(fresh.length);

    // A 1.7 database holding the states as 1.7 stored them: after migration 57 each is kept, a time only respelled.
    const states: Array<[string | null, string | null]> = [
      ["2026-01-05T08:00:00+08:00", null],
      ["", null],
      [null, null],
      ["2026-01-05T00:00:00Z", first!],
    ];
    const saved = (
      raw.prepare("SELECT sourced_through FROM knowledge_pages WHERE id = ?").get(page.id) as {
        sourced_through: string;
      }
    ).sourced_through;
    const kept: unknown[] = [];
    for (const [time, id] of states) {
      undoMigrationsAfter(raw, 56);
      raw
        .prepare(
          "UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = ?, checked_through_session_id = ? WHERE id = ?",
        )
        .run(time, id, id, page.id);
      raw.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(raw, { timeHashes: null });
      raw.exec("COMMIT");
      kept.push(
        raw
          .prepare(
            "SELECT covered_through_completed_at AS t, covered_through_session_id AS i FROM knowledge_pages WHERE id = ?",
          )
          .get(page.id),
      );
    }
    expect(kept).toEqual([
      { t, i: null },
      { t: "", i: null },
      // A written page is given its save time by migration 72.
      { t: saved, i: null },
      { t, i: first },
    ]);
  });
});

/** A page saved with two cited sections, at schema 56 again, so 1.7 values can be written without triggers. */
function seededWithPage() {
  const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
  here.db.exec("BEGIN IMMEDIATE");
  applySchemaMigrations(here.db, { timeHashes: null });
  here.db.exec("COMMIT");
  here.store.requestKnowledgePageUpdate({ projectRoot: here.root, slug: "architecture" });
  const read = here.store.getKnowledgePageContext({ projectRoot: here.root, slug: "architecture" }) as {
    reviewToken: string;
  };
  const saved = here.store.saveKnowledgePage({
    projectRoot: here.root,
    slug: "architecture",
    idempotencyKey: "page-1",
    reviewToken: read.reviewToken,
    sections: [
      { heading: "Lamp", content: "The lamp turns.", sourceSessionIds: [here.sessions[0]!] },
      { heading: "Bell", content: "The bell rings.", sourceSessionIds: [here.sessions[1]!] },
    ],
  });
  expect(saved.outcome).toBe("knowledge_page_saved");
  undoMigrationsAfter(here.db, 56);
  return here;
}

function setBaselines(db: DatabaseSync, baselines: ReadonlyArray<string | null>): void {
  const { sections_json: json } = db.prepare("SELECT sections_json FROM knowledge_pages WHERE version > 0").get() as {
    sections_json: string;
  };
  const sections = (JSON.parse(json) as Array<Record<string, unknown>>).map((section, index) =>
    index < baselines.length ? { ...section, sourcedThrough: baselines[index] } : section,
  );
  db.prepare("UPDATE knowledge_pages SET sections_json = ? WHERE version > 0").run(JSON.stringify(sections));
}

function baselines(db: DatabaseSync): unknown[] {
  const { sections_json: json } = db.prepare("SELECT sections_json FROM knowledge_pages WHERE version > 0").get() as {
    sections_json: string;
  };
  return (JSON.parse(json) as Array<Record<string, unknown>>).map((section) => section.sourcedThrough);
}

/** Runs `task` counting the preflight's statements: one GROUP BY scan per stored time read. */
function preflightScans(task: () => unknown): number {
  const prototype = DatabaseSync.prototype;
  const prepare = prototype.prepare;
  let scans = 0;
  prototype.prepare = function (this: DatabaseSync, sql: string) {
    if (/GROUP BY/.test(sql) && /typeof\(/.test(sql)) scans += 1;
    return prepare.call(this, sql);
  } as typeof prepare;
  try {
    task();
  } finally {
    prototype.prepare = prepare;
  }
  return scans;
}

const header = (path: string) => [...readFileSync(path).subarray(18, 20)];

describe("a stopped upgrade leaves the file as found (M3, T3)", () => {
  it("leaves a rollback-journal file byte for byte, header included; a passing one ends in WAL", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    storeAsEarlierVersion(here, [["sessions", "completed_at", here.sessions[0]!, YEAR_MINUS_ONE[2]]]);
    const raw = new DatabaseSync(here.path);
    raw.exec("PRAGMA journal_mode = DELETE");
    raw.close();
    const before = sha(here.path);
    expect(header(here.path)).toEqual([1, 1]);

    expect(refusal(here.path, here.backups).code).toBe("DATABASE_UNREADABLE_TIMES");
    expect(sha(here.path)).toBe(before);
    expect(header(here.path)).toEqual([1, 1]);
    // The empty lock file every product connection holds S on (#659 M-r2, rule R2) stays beside the database.
    expect(readdirSync(here.directory).filter((name) => name.startsWith("work-intelligence.sqlite"))).toEqual([
      "work-intelligence.sqlite",
      "work-intelligence.sqlite.name-lock",
    ]);
    expect(backupCount(here.backups)).toBe(0);

    repairStoredTimes({
      databasePath: here.path,
      readings: [{ read: YEAR_MINUS_ONE[2], as: "0000-01-01T00:00:00Z" }],
      backup: { directory: here.backups },
    });
    expect(header(here.path)).toEqual([2, 2]);
    expect(backupCount(here.backups)).toBe(1);
  });

  it("refuses a UTF-16 file at open, fresh or not, before anything is written", () => {
    for (const [encoding, populated] of [
      ["UTF-16le", false],
      ["UTF-16be", true],
    ] as const) {
      const directory = mkdtempSync(join(tmpdir(), "work-intelligence-utf16-"));
      directories.push(directory);
      const path = join(directory, "work-intelligence.sqlite");
      const raw = new DatabaseSync(path);
      raw.exec(`PRAGMA encoding = '${encoding}'; PRAGMA journal_mode = DELETE; CREATE TABLE t (a TEXT);`);
      if (populated) raw.exec("CREATE TABLE projects (id TEXT); CREATE TABLE sessions (id TEXT);");
      else raw.exec("DROP TABLE t");
      raw.close();
      const before = sha(path);
      const stopped = refusal(path, join(directory, "backups"));
      expect(stopped.code, encoding).toBe("DATABASE_TEXT_ENCODING_UNSUPPORTED");
      expect(stopped.message).toContain("not stored as UTF-8");
      expect(sha(path)).toBe(before);
      expect(backupCount(join(directory, "backups"))).toBe(0);
    }
  });
});

describe("the preflight reads the file once per entry point (M4)", () => {
  function copyOf(source: string, name: string): string {
    const path = join(dirname(source), `${name}.sqlite`);
    const raw = new DatabaseSync(source);
    raw.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
    raw.close();
    return path;
  }

  it("scans each stored time once: open, exclusive open, repair listing, repair with readings, db:maintain", () => {
    const here = seededWithPage();
    close(here.store);
    const clean = copyOf(here.path, "clean");
    const raw = new DatabaseSync(here.path);
    raw.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(YEAR_MINUS_ONE[2], here.sessions[0]!);
    raw.close();
    const backup = { directory: here.backups };
    const perPass = preflightScans(() => {
      const db = new DatabaseSync(clean, { readOnly: true });
      readStoredTimePreflight(db);
      db.close();
    });
    // The file is at schema 56, so a column a later migration adds is not scanned.
    const scanned = new DatabaseSync(clean, { readOnly: true });
    expect(perPass).toBe(presentTimeColumns(scanned, TIME_COLUMN_LIST).length + TIME_JSON_FIELDS.length);
    scanned.close();

    const opened = copyOf(clean, "opened");
    const counts = {
      open: preflightScans(() => new WorkIntelligenceStore(opened, { backup }).close()),
      exclusiveOpen: preflightScans(() => {
        const path = copyOf(here.path, "exclusive");
        const db = new DatabaseSync(path);
        db.exec("PRAGMA locking_mode = EXCLUSIVE");
        try {
          expect(() => initializeWorkIntelligenceDatabase(db, path, backup)).toThrow(/stopped before changing/);
        } finally {
          db.close();
        }
      }),
      repairListing: preflightScans(() => repairStoredTimes({ databasePath: copyOf(here.path, "listing") })),
      repairWithReadings: preflightScans(() =>
        expect(
          repairStoredTimes({
            databasePath: copyOf(here.path, "readings"),
            readings: [{ read: YEAR_MINUS_ONE[2], as: "0000-01-01T00:00:00Z" }],
            backup,
          }).upgraded,
        ).toBe(true),
      ),
      maintain: preflightScans(() => maintainDatabase({ databasePath: copyOf(clean, "maintain"), backup })),
      maintainCurrent: preflightScans(() => maintainDatabase({ databasePath: opened, backup })),
      openCurrent: preflightScans(() => new WorkIntelligenceStore(opened, { backup }).close()),
    };
    expect(counts).toEqual({
      open: perPass,
      exclusiveOpen: perPass,
      repairListing: perPass,
      repairWithReadings: perPass,
      maintain: perPass,
      maintainCurrent: 0,
      openCurrent: 0,
    });
  });
});

describe("readings given to db:repair-instants (M1, T7)", () => {
  function stopped() {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    const [a, b] = here.sessions as [string, string];
    storeAsEarlierVersion(here, [
      ["sessions", "started_at", a, YEAR_MINUS_ONE[1]],
      ["sessions", "completed_at", a, YEAR_MINUS_ONE[2]],
      ["sessions", "completed_at", b, YEAR_MINUS_ONE[3]],
    ]);
    return here;
  }

  it("refuses one text given two different times, changing nothing; the same time twice is one reading", () => {
    const here = stopped();
    const before = sha(here.path);
    const readings = [
      { read: YEAR_MINUS_ONE[1], as: "0000-01-01T01:00:00Z" },
      { read: YEAR_MINUS_ONE[2], as: "0000-01-01T02:00:00Z" },
      { read: YEAR_MINUS_ONE[3], as: "0000-01-01T03:00:00Z" },
    ];
    let refused: unknown;
    try {
      repairStoredTimes({
        databasePath: here.path,
        readings: [...readings, { read: YEAR_MINUS_ONE[1], as: "1999-09-09T09:09:09Z" }],
        backup: { directory: here.backups },
      });
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({ code: "TIME_READING_CONFLICT" });
    expect((refused as Error).message).toContain("0000-01-01T01:00:00.000Z、1999-09-09T09:09:09.000Z");
    expect(sha(here.path)).toBe(before);
    expect(backupCount(here.backups)).toBe(0);

    const repaired = repairStoredTimes({
      databasePath: here.path,
      readings: [...readings, { read: YEAR_MINUS_ONE[1], as: "0000-01-01T09:00:00+08:00" }],
      backup: { directory: here.backups },
    });
    expect(repaired).toMatchObject({ upgraded: true, remaining: [] });
    const db = new DatabaseSync(here.path, { readOnly: true });
    expect(sessionTimes(db).find((row) => row.id === here.sessions[0])).toMatchObject({
      started_at: "0000-01-01T01:00:00.000Z",
      completed_at: "0000-01-01T02:00:00.000Z",
    });
    db.close();
  });

  it("applies readings that put a start after its completion or a completion before the creation, and names them", () => {
    const here = stopped();
    const [a, b] = here.sessions as [string, string];
    const repaired = repairStoredTimes({
      databasePath: here.path,
      readings: [
        { read: YEAR_MINUS_ONE[1], as: "0000-01-01T05:00:00Z" },
        { read: YEAR_MINUS_ONE[2], as: "0000-01-01T02:00:00Z" },
        { read: YEAR_MINUS_ONE[3], as: "0000-01-01T03:00:00Z" },
      ],
      backup: { directory: here.backups },
    });
    expect(repaired.upgraded).toBe(true);
    const created = (id: string) => {
      const db = new DatabaseSync(here.path, { readOnly: true });
      const row = db.prepare("SELECT created_at FROM sessions WHERE id = ?").get(id) as { created_at: string };
      db.close();
      return row.created_at;
    };
    expect(repaired.warnings).toEqual([
      {
        sessionId: a,
        kind: "started_after_completed",
        createdAt: created(a),
        startedAt: "0000-01-01T05:00:00.000Z",
        completedAt: "0000-01-01T02:00:00.000Z",
      },
      {
        sessionId: a,
        kind: "completed_before_created",
        createdAt: created(a),
        startedAt: "0000-01-01T05:00:00.000Z",
        completedAt: "0000-01-01T02:00:00.000Z",
      },
      {
        sessionId: b,
        kind: "started_after_completed",
        createdAt: created(b),
        startedAt: "2026-01-02T00:00:00.000Z",
        completedAt: "0000-01-01T03:00:00.000Z",
      },
      {
        sessionId: b,
        kind: "completed_before_created",
        createdAt: created(b),
        startedAt: "2026-01-02T00:00:00.000Z",
        completedAt: "0000-01-01T03:00:00.000Z",
      },
    ]);
    // Stored as read: the state the owner accepted (r7k decision 6).
    const db = new DatabaseSync(here.path, { readOnly: true });
    expect(sessionTimes(db).find((row) => row.id === a)).toMatchObject({
      started_at: "0000-01-01T05:00:00.000Z",
      completed_at: "0000-01-01T02:00:00.000Z",
    });
    db.close();
  });
});

describe("a section's baseline time inside the page JSON (T1)", () => {
  it("is respelled by the upgrade as a function of its own value, and counted", () => {
    const here = seededWithPage();
    setBaselines(here.db, ["2026-01-01T08:00:00+08:00", null]);
    close(here.store);
    const store = open(here.path, here.backups);
    expect(baselines(handle(store))).toEqual(["2026-01-01T00:00:00.000Z", null]);
    const report = handle(store).prepare("SELECT report FROM schema_migrations WHERE version = 57").get() as {
      report: string;
    };
    expect(JSON.parse(report.report).rewritten).toMatchObject({ "knowledge_pages.sections_json[].sourcedThrough": 1 });
  });

  it("joins the preflight's list when it is not a time or outside the range, and a reading repairs it", () => {
    const here = seededWithPage();
    setBaselines(here.db, ["2026-02-30T00:00:00Z", YEAR_MINUS_ONE[0]]);
    close(here.store);
    const before = sha(here.path);
    const message = refusal(here.path, here.backups).message;
    expect(message).toContain(
      'knowledge_pages.sections_json[].sourcedThrough "2026-02-30T00:00:00Z" ×1 — unreadable: not a time',
    );
    expect(message).toContain(
      `knowledge_pages.sections_json[].sourcedThrough "${YEAR_MINUS_ONE[0]}" ×1 — outside:before`,
    );
    expect(sha(here.path)).toBe(before);
    expect(backupCount(here.backups)).toBe(0);
    const repaired = repairStoredTimes({
      databasePath: here.path,
      readings: [
        { read: "2026-02-30T00:00:00Z", as: "2026-03-01T00:00:00Z" },
        { read: YEAR_MINUS_ONE[0], as: "0000-01-01T00:00:00Z" },
      ],
      backup: { directory: here.backups },
    });
    expect(repaired).toMatchObject({ upgraded: true, remaining: [] });
    const db = new DatabaseSync(here.path, { readOnly: true });
    expect(baselines(db)).toEqual(["2026-03-01T00:00:00.000Z", "0000-01-01T00:00:00.000Z"]);
    db.close();
  });

  it("is held by the page's trigger against any writer, and kept stored by the product's section update", () => {
    const here = seededWithPage();
    close(here.store);
    const store = open(here.path, here.backups);
    const db = handle(store);
    for (const value of ["2026-01-01T00:00:00Z", "", "x", 5])
      expect(() => setBaselines(db, [value as string]), JSON.stringify(value)).toThrow(
        "a stored time must be an instant",
      );
    expect(() => setBaselines(db, ["2026-01-01T00:00:00.000Z", null])).not.toThrow();
    expect(() =>
      db.prepare("UPDATE knowledge_pages SET sections_json = 'not json' WHERE version > 0").run(),
    ).not.toThrow();
  });

  it("is respelled by the write boundary even if a non-stored spelling reached the row", () => {
    const here = seededWithPage();
    close(here.store);
    const store = open(here.path, here.backups);
    const db = handle(store);
    db.exec("DROP TRIGGER trg_instant_knowledge_pages_update");
    setBaselines(db, ["2026-01-01T08:00:00+08:00", "2026-01-02T08:00:00+08:00"]);
    const read = store.getKnowledgePageContext({ projectRoot: here.root, slug: "architecture" }) as {
      reviewToken: string;
    };
    const saved = store.saveKnowledgePage({
      projectRoot: here.root,
      slug: "architecture",
      idempotencyKey: "section-update",
      reviewToken: read.reviewToken,
      upsertSections: [{ heading: "Lamp", content: "The lamp turns twice.", sourceSessionIds: [here.sessions[0]!] }],
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    expect(baselines(db)[1]).toBe("2026-01-02T00:00:00.000Z");
  });

  it("is respelled by import and refused with the upgrade's line when it is not a time", () => {
    const here = seededWithPage();
    here.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(here.db, { timeHashes: null });
    here.db.exec("COMMIT");
    const bundle = here.store.exportProjectData({ type: "all" });
    const withBaselines = (values: string[]) => {
      const edited = structuredClone(bundle);
      const page = edited.tables.knowledge_pages.find((row) => Number(row.version) > 0)!;
      page.sections_json = JSON.stringify(
        (JSON.parse(String(page.sections_json)) as Array<Record<string, unknown>>).map((section, index) => ({
          ...section,
          sourcedThrough: values[index],
        })),
      );
      return edited;
    };
    for (const path of IMPORT_PATHS) {
      const refusedTarget = open(join(here.directory, `refused-${path}.sqlite`));
      expect(
        () => importThrough(path, refusedTarget, withBaselines(["2026-02-30T00:00:00Z", "2026-01-01T00:00:00Z"])),
        path,
      ).toThrow('knowledge_pages.sections_json[].sourcedThrough "2026-02-30T00:00:00Z" ×1 — unreadable: not a time');
      const target = open(join(here.directory, `target-${path}.sqlite`));
      importThrough(path, target, withBaselines(["2026-01-01T08:00:00+08:00", "2026-01-02T00:00:00Z"]));
      expect(baselines(handle(target)), path).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    }
  });

  // #659 mcp-a round 8 (R-1): the respelling runs before the stored-value check on both paths, so a page under
  // 2,000,000 characters in the file that its respelled baselines lengthen past it is refused on the first import, as
  // its export would be, instead of being stored and then refused when exported and imported again.
  it("refuses a page its respelled baselines lengthen past 2,000,000 characters, changing nothing (R-1)", () => {
    const here = seededWithPage();
    here.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(here.db, { timeHashes: null });
    here.db.exec("COMMIT");
    const bundle = here.store.exportProjectData({ type: "all" });
    const edited = structuredClone(bundle);
    const page = edited.tables.knowledge_pages.find((row) => Number(row.version) > 0)!;
    const sections = JSON.parse(String(page.sections_json)) as Array<Record<string, unknown>>;
    const filler = { sourcedThrough: "2026-01-01T00:00Z" };
    const count = Math.floor((1_999_000 - JSON.stringify(sections).length) / (JSON.stringify(filler).length + 1));
    page.sections_json = JSON.stringify([...sections, ...Array.from({ length: count }, () => filler)]);
    expect(String(page.sections_json).length).toBeLessThan(2_000_000);
    // Each baseline gains seven characters (`:00.000`), so the stored text would be about 2,360,000 characters.
    expect(String(page.sections_json).length + count * 7).toBeGreaterThan(2_000_000);
    for (const path of IMPORT_PATHS) {
      const target = open(join(here.directory, `r1-${path}.sqlite`));
      importThrough(path, target, bundle);
      const db = handle(target);
      const revision = target.getChangeToken().dataRevision;
      const audits = () =>
        (db.prepare("SELECT COUNT(*) AS n FROM project_data_import_audits").get() as { n: number }).n;
      const auditsBefore = audits();
      const pagesBefore = db.prepare("SELECT * FROM knowledge_pages ORDER BY id").all();
      const sessionsBefore = db.prepare("SELECT * FROM sessions ORDER BY id").all();
      expect(() => importThrough(path, target, edited), path).toThrow(
        "tables.knowledge_pages[0].sections_json 超過每個值 2,000,000 字元的大小上限。",
      );
      expect(target.getChangeToken().dataRevision, path).toBe(revision);
      expect(audits(), path).toBe(auditsBefore);
      expect(db.prepare("SELECT * FROM knowledge_pages ORDER BY id").all(), path).toEqual(pagesBefore);
      expect(db.prepare("SELECT * FROM sessions ORDER BY id").all(), path).toEqual(sessionsBefore);
    }
  });
});

describe("the instant triggers are part of the current schema (T2)", () => {
  it("rebuilds missing triggers at the next start, respelling what was written meanwhile", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z"]);
    close(here.store);
    open(here.path, here.backups);
    const store = stores.at(-1)!;
    const db = handle(store);
    db.exec("DROP TRIGGER trg_instant_sessions_insert; DROP TRIGGER trg_instant_sessions_update");
    db.prepare("UPDATE sessions SET updated_at = '2026-01-01T08:00:00+08:00'").run();
    close(store);

    const reopened = handle(open(here.path, here.backups));
    expect(
      reopened.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'trg_instant_sessions_%'").get(),
    ).toEqual({ n: 2 });
    expect(reopened.prepare("SELECT updated_at FROM sessions").get()).toEqual({
      updated_at: "2026-01-01T00:00:00.000Z",
    });
    expect(() => reopened.prepare("UPDATE sessions SET updated_at = '2026-01-01T00:00:00Z'").run()).toThrow(
      "a stored time must be an instant",
    );
  });

  it("stops before a backup on a value written while a trigger was missing, and db:repair-instants reads it", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z"]);
    close(here.store);
    const store = open(here.path, here.backups);
    const db = handle(store);
    db.exec("DROP TRIGGER trg_instant_sessions_update");
    db.prepare("UPDATE sessions SET updated_at = 'yesterday'").run();
    close(store);
    const before = sha(here.path);
    const backups = backupCount(here.backups);
    expect(refusal(here.path, here.backups).message).toContain('sessions.updated_at "yesterday" ×1 — unreadable');
    expect(sha(here.path)).toBe(before);
    expect(backupCount(here.backups)).toBe(backups);
    expect(
      repairStoredTimes({
        databasePath: here.path,
        readings: [{ read: "yesterday", as: "2025-12-31T00:00:00Z" }],
        backup: { directory: here.backups },
      }),
    ).toMatchObject({ upgraded: true, remaining: [] });
    const reopened = handle(open(here.path, here.backups));
    expect(reopened.prepare("SELECT updated_at FROM sessions").get()).toEqual({
      updated_at: "2025-12-31T00:00:00.000Z",
    });
  });
});

/**
 * A store at schema 56 whose three indexes the 1.8 indexer built, with paths shared across Sessions and Knowledge.
 * `respell` returns writes made as a 1.7 writer could have stored them, before the indexer reads them: the index copies
 * the old text by the indexer's own code, as 1.7's next read did, not by the list under test.
 */
function indexedAt56(
  respell: (ids: { sessions: string[]; knowledge: string[] }) => Array<[string, string, string, string]> = () => [],
) {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-index-copies-"));
  directories.push(directory);
  const root = join(directory, "workspace");
  mkdirSync(root);
  const path = join(directory, "work-intelligence.sqlite");
  const backups = join(directory, "backups");
  const store = open(path, backups);
  const project = store.addProject("Copies", root);
  store.updateProject(project.id, { status: "tracked" });
  const sessions = ["a", "b", "c"].map((key, index) => {
    const at = `2026-01-0${index + 1}T00:00:00.000Z`;
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `Fictional summary ${key}.`,
      startedAt: at,
      completedAt: at,
      changedFiles: ["src/shared.ts", `src/${key}.ts`],
      verification: { status: "passed" },
      events: [
        { type: "note", summary: `First note ${key}.`, occurredAt: at },
        { type: "note", summary: `Second note ${key}.`, occurredAt: at },
      ],
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    return result.session.id;
  }) as [string, string, string];
  const knowledge = ["one", "two"].map((key) => {
    const result = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `knowledge-${key}`,
      kind: "gotcha",
      title: `Rule ${key}`,
      body: `Fictional rule body ${key}.`,
      appliesTo: ["src/shared.ts"],
      references: ["src/shared.ts"],
    });
    if (result.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
    return result.knowledge.id;
  }) as [string, string];
  const db = handle(store);
  const writes = respell({ sessions, knowledge });
  db.exec("DROP TRIGGER trg_instant_sessions_update; DROP TRIGGER trg_instant_knowledge_update");
  for (const [table, column, id, value] of writes)
    db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`).run(value, id);
  new SearchRepository(db).syncIndex();
  rebuildRelatedWork(store, db);
  expect(dirtyDocuments(db)).toEqual({ search: [], related: [] });
  for (const [table, , id, value] of writes)
    if (table === "sessions")
      expect(db.prepare("SELECT DISTINCT doc_date FROM related_work_paths WHERE doc_id = ?").all(id)).toEqual([
        { doc_date: value },
      ]);
  undoMigrationsAfter(db, 56);
  return { directory, path, backups, store, db, project, sessions, knowledge };
}

describe("derived index copies of stored times across the upgrade (B32 S-1, F-1)", () => {
  it("lists 81 stored times, names each index copy with its source once, with no instant trigger on an index table (A1)", () => {
    expect(TIME_COLUMN_LIST).toHaveLength(81);
    expect(new Set(TIME_COLUMN_LIST.map((entry) => entry.table)).size).toBe(40);
    for (const table of DERIVED_TIME_TABLES) {
      expect(TIME_COLUMNS[table], table).toBeUndefined();
      expect(NOT_TIME_COLUMNS[table], table).toBeUndefined();
    }
    expect(
      TIME_COLUMN_COPIES.map(
        (copy) =>
          `${copy.table}.${copy.column}[${copy.docType?.value ?? "*"}] <- ${copy.source.table}.${copy.source.column}`,
      ),
    ).toEqual([
      "search_chunks.doc_date[session] <- sessions.completed_at",
      "search_chunks.doc_date[knowledge] <- knowledge.updated_at",
      "search_paths.doc_date[session] <- sessions.completed_at",
      "search_paths.doc_date[knowledge] <- knowledge.updated_at",
      "related_work_paths.doc_date[*] <- sessions.completed_at",
    ]);
    for (const copy of TIME_COLUMN_COPIES) expect(TIME_COLUMNS[copy.source.table]?.[copy.source.column]).toEqual({});
    const fresh = new WorkIntelligenceStore(":memory:");
    stores.push(fresh);
    const instantTriggers = handle(fresh)
      .prepare("SELECT tbl_name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_instant_%'")
      .all() as Array<{ tbl_name: string }>;
    expect(instantTriggers).toHaveLength(80);
    expect(instantTriggers.filter((row) => (DERIVED_TIME_TABLES as readonly string[]).includes(row.tbl_name))).toEqual(
      [],
    );
  });

  it("holds the indexer to the list: after a full rebuild no copy differs from its source (T5)", () => {
    const here = indexedAt56();
    close(here.store);
    const store = open(here.path, here.backups);
    const db = handle(store);
    new SearchRepository(db).rebuildIndex();
    rebuildRelatedWork(store, db);
    expect(copyMismatches(db)).toEqual(NO_MISMATCH);
    // Each copy has rows to compare, so a 0 above is a real check.
    for (const copy of TIME_COLUMN_COPIES) {
      const where = copy.docType ? ` WHERE ${copy.docType.column} = '${copy.docType.value}'` : "";
      expect((db.prepare(`SELECT count(*) AS n FROM ${copy.table}${where}`).get() as { n: number }).n).toBeGreaterThan(
        0,
      );
    }
    // S-4 (B32 round 3): the list binds the indexer both ways. A kind of document the indexer adds to a copy table
    // without a list entry, or a time it copies under a column name the list does not know, fails here.
    expect(rowsOutsideTheList(db)).toEqual([]);
    expect(undeclaredTimeCopies(db)).toEqual([]);
    // A copy written apart from its source is found.
    db.exec(
      "UPDATE related_work_paths SET doc_date = '1999-01-01T00:00:00.000Z' WHERE (doc_id, path) IN (SELECT doc_id, path FROM related_work_paths LIMIT 1)",
    );
    expect(copyMismatches(db).at(-1)).toBe(1);
    // So is a new kind of document in a copy table (today its CHECK allows two; a migration widening it would pass that
    // check), and a time copied under a name no test recognises.
    db.exec(`
      CREATE TABLE seen_index (doc_id TEXT, last_seen TEXT);
      INSERT INTO seen_index SELECT id, completed_at FROM sessions LIMIT 1;
      PRAGMA ignore_check_constraints = ON;
      UPDATE search_paths SET doc_type = 'decision' WHERE rowid = (SELECT min(rowid) FROM search_paths);`);
    expect(rowsOutsideTheList(db)).toEqual(["search_paths.doc_date[decision]"]);
    expect(undeclaredTimeCopies(db)).toEqual(["seen_index.last_seen"]);
  });

  it("leaves every index equal to a full rebuild, marking nothing, when only the sources' spelling changes (T1)", () => {
    const here = indexedAt56(({ sessions, knowledge }) => [
      ["sessions", "completed_at", sessions[0]!, "2026-01-01T08:00:00+08:00"],
      ["sessions", "completed_at", sessions[2]!, "2026-01-03T00:00:00Z"],
      ["knowledge", "updated_at", knowledge[1]!, "2026-01-05T08:00:00+08:00"],
    ]);
    // Already dirty before the upgrade: kept as it was, to be rebuilt by the next read like any dirty document.
    here.db.prepare("INSERT INTO search_dirty (doc_type, doc_id) VALUES ('session', ?)").run(here.sessions[1]);
    close(here.store);

    const store = open(here.path, here.backups);
    const db = handle(store);
    expect(getAppliedSchemaVersions(db)).toContain(57);
    expect(dirtyDocuments(db)).toEqual({ search: [`session:${here.sessions[1]}`], related: [] });
    expect(copyMismatches(db)).toEqual(NO_MISMATCH);
    expect(
      db.prepare("SELECT DISTINCT doc_date FROM related_work_paths WHERE doc_id = ?").all(here.sessions[0]),
    ).toEqual([{ doc_date: "2026-01-01T00:00:00.000Z" }]);
    expect(db.prepare("SELECT name FROM sqlite_temp_master").all()).toEqual([]);
    new SearchRepository(db).syncIndex();
    const upgraded = { search: searchIndexDigest(db), related: relatedWorkRows(db) };
    new SearchRepository(db).rebuildIndex();
    rebuildRelatedWork(store, db);
    expect({ search: searchIndexDigest(db), related: relatedWorkRows(db) }).toEqual(upgraded);
  });

  it("matches a full rebuild on the index 1.7 built, rebuilding in the upgrade only the Sessions whose event order changes (T1, F-1)", () => {
    const { directory, databasePath: path } = copySample(SAMPLE_46);
    const backups = join(directory, "backups");
    const raw = new DatabaseSync(path);
    const sessions = (raw.prepare("SELECT id FROM sessions ORDER BY rowid").all() as Array<{ id: string }>).map(
      (row) => row.id,
    );
    const [swapped, kept, respelled, voided] = sessions as [string, string, string, string];
    const knowledge1 = (raw.prepare("SELECT id FROM knowledge ORDER BY rowid LIMIT 1").get() as { id: string }).id;
    const events = (session: string) =>
      (
        raw.prepare("SELECT id FROM work_events WHERE session_id = ? ORDER BY rowid").all(session) as Array<{
          id: string;
        }>
      ).map((row) => row.id);
    const setEvent = raw.prepare("UPDATE work_events SET occurred_at = ? WHERE id = ?");
    // As text `.500Z` sorts before `Z` (`.` < `Z`), so 1.7 joined e1, e2, e3; as instants e2 is first.
    const [s1, s2, s3] = events(swapped) as [string, string, string];
    setEvent.run("2026-01-01T10:00:00.500Z", s1);
    setEvent.run("2026-01-01T10:00:00Z", s2);
    setEvent.run("2026-01-01T11:00:00.000Z", s3);
    // A respelled event whose place does not change: the Session's document already equals a rebuild.
    const [k1, k2, k3] = events(kept) as [string, string, string];
    setEvent.run("2026-01-01T02:00:00+00:00", k1);
    setEvent.run("2026-01-01T03:00:00.000Z", k2);
    setEvent.run("2026-01-01T04:00:00.000Z", k3);
    const respell = raw.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?");
    const completedAt = (id: string) =>
      (raw.prepare("SELECT completed_at FROM sessions WHERE id = ?").get(id) as { completed_at: string }).completed_at;
    for (const session of [swapped, respelled, voided]) respell.run(plusEight(completedAt(session)), session);
    const knowledgeAt = (
      raw.prepare("SELECT updated_at FROM knowledge WHERE id = ?").get(knowledge1) as { updated_at: string }
    ).updated_at;
    raw.prepare("UPDATE knowledge SET updated_at = ? WHERE id = ?").run(plusEight(knowledgeAt), knowledge1);
    raw.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(voided);
    // The index as 1.7 left it after its last read: copies follow their source, the voided Session is gone, the event
    // blocks join in text order, nothing is dirty.
    const voidedChunks = `SELECT id FROM search_chunks WHERE doc_type = 'session' AND doc_id = '${voided}'`;
    raw.exec(`DELETE FROM search_fts WHERE rowid IN (${voidedChunks}); DELETE FROM search_chunks WHERE id IN (${voidedChunks});
      DELETE FROM search_paths WHERE doc_type = 'session' AND doc_id = '${voided}';
      UPDATE search_chunks SET content = (SELECT group_concat(summary, char(10)) FROM
        (SELECT summary FROM work_events WHERE session_id = search_chunks.doc_id ORDER BY occurred_at, rowid))
        WHERE field = 'event';`);
    followSources(raw);
    raw.exec("DELETE FROM search_dirty");
    const swappedBlock = () =>
      (
        raw.prepare("SELECT content FROM search_chunks WHERE doc_id = ? AND field = 'event'").get(swapped) as {
          content: string;
        }
      ).content;
    const textOrder = swappedBlock();
    raw.close();

    const store = open(path, backups);
    const db = handle(store);
    // Rebuilt in the upgrade's transaction: nothing is left for the first read (B32 round 3).
    expect(dirtyDocuments(db).search).toEqual([]);
    expect(db.prepare("SELECT name FROM sqlite_temp_master WHERE name LIKE 'stored_time%'").all()).toEqual([]);
    expect(copyMismatches(db)).toEqual(NO_MISMATCH);
    expect(db.prepare("SELECT occurred_at FROM work_events WHERE id = ?").get(k1)).toEqual({
      occurred_at: "2026-01-01T02:00:00.000Z",
    });
    const event = db.prepare("SELECT content FROM search_chunks WHERE doc_id = ? AND field = 'event'").get(swapped) as {
      content: string;
    };
    expect(event.content).not.toBe(textOrder);
    // The report says how many Sessions the upgrade rebuilt, for the bench and support to read (S-d).
    const report = db.prepare("SELECT report FROM schema_migrations WHERE version = 57").get() as { report: string };
    expect(JSON.parse(report.report).reindexedSessions).toBe(1);
    const upgraded = searchIndexDigest(db);
    new SearchRepository(db).rebuildIndex();
    expect(searchIndexDigest(db)).toBe(upgraded);
  });

  it("marks a Session by the order of its rows in each ordered source, events and snapshots alike (F-1)", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`CREATE TABLE work_events (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, occurred_at TEXT NOT NULL);
      CREATE TABLE raw_snapshots (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, captured_at TEXT NOT NULL);
      CREATE TABLE search_dirty (doc_type TEXT NOT NULL, doc_id TEXT NOT NULL, PRIMARY KEY (doc_type, doc_id)) WITHOUT ROWID;
      INSERT INTO work_events VALUES ('e1', 'event-swap', '2026-01-01T10:00:00.500Z'), ('e2', 'event-swap', '2026-01-01T10:00:00Z'),
        ('e3', 'event-same', '2026-01-01T09:00:00Z'), ('e4', 'event-same', '2026-01-01T10:00:00.000Z'),
        ('e5', 'event-alone', '2026-01-01T10:00:00+08:00');
      INSERT INTO raw_snapshots VALUES ('r1', 'snapshot-swap', '2026-01-01T08:00:00+08:00'), ('r2', 'snapshot-swap', '2026-01-01T01:00:00.000Z'),
        ('r3', 'snapshot-tie', '2026-01-01T00:00:00Z'), ('r4', 'snapshot-tie', '2026-01-01T00:00:00.000Z');`);
    const columns = TIME_COLUMN_LIST.filter((entry) => ["work_events", "raw_snapshots"].includes(entry.table));
    // `snapshot-tie`: 1.7 put r4 (`.000Z`) before r3 (`Z`); equal instants then fall back to rowid, r3 first.
    expect(reorderedSessions(db, columns, undefined).sort()).toEqual(["event-swap", "snapshot-swap", "snapshot-tie"]);
    // Read only, before the respelling: nothing is written, not even a temporary table, and nothing marked for a read.
    expect(db.prepare("SELECT name FROM sqlite_temp_master").all()).toEqual([]);
    expect(db.prepare("SELECT count(*) AS n FROM search_dirty").get()).toEqual({ n: 0 });
    // The reading it uses is the respelling's: after the respelling the old order is gone and nothing is listed.
    respellStoredTimes(db, columns, [], undefined);
    expect(reorderedSessions(db, columns, undefined)).toEqual([]);
    db.close();
  });

  it("drops its temporary triggers with a rolled-back transaction", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE sessions (id TEXT PRIMARY KEY, completed_at TEXT); CREATE TABLE knowledge (id TEXT PRIMARY KEY, updated_at TEXT)",
    );
    const copies = storedTimeCopyTriggers(TIME_COLUMN_LIST);
    db.exec("BEGIN");
    db.exec(copies.create);
    expect(db.prepare("SELECT count(*) AS n FROM sqlite_temp_master WHERE type = 'trigger'").get()).toEqual({ n: 2 });
    db.exec("ROLLBACK");
    expect(db.prepare("SELECT count(*) AS n FROM sqlite_temp_master").get()).toEqual({ n: 0 });
    db.close();
  });

  it("copies the stored form of a reading the repair gave for a source time (T3, K9)", () => {
    const here = indexedAt56(({ sessions }) => [["sessions", "completed_at", sessions[1]!, "yesterday"]]);
    close(here.store);
    expect(
      repairStoredTimes({
        databasePath: here.path,
        readings: [{ read: "yesterday", as: "2026-01-02T08:00:00+08:00" }],
        backup: { directory: here.backups },
      }),
    ).toMatchObject({ upgraded: true, remaining: [] });
    const db = handle(open(here.path, here.backups));
    expect(copyMismatches(db)).toEqual(NO_MISMATCH);
    expect(db.prepare("SELECT DISTINCT doc_date FROM search_chunks WHERE doc_id = ?").all(here.sessions[1])).toEqual([
      { doc_date: "2026-01-02T00:00:00.000Z" },
    ]);
    expect(dirtyDocuments(db)).toEqual({ search: [], related: [] });
  });

  it("sets the copies of what the trigger rebuild respells at the next start, marking nothing (T2)", () => {
    const here = indexedAt56();
    close(here.store);
    const store = open(here.path, here.backups);
    const db = handle(store);
    db.exec("DROP TRIGGER trg_instant_sessions_update");
    db.prepare("UPDATE sessions SET completed_at = '2026-01-01T08:00:00+08:00' WHERE id = ?").run(here.sessions[0]);
    new SearchRepository(db).syncIndex();
    expect(store.getRelatedWork(here.sessions[1]).outcome).toBe("related_work");
    expect(
      db.prepare("SELECT DISTINCT doc_date FROM related_work_paths WHERE doc_id = ?").all(here.sessions[0]),
    ).toEqual([{ doc_date: "2026-01-01T08:00:00+08:00" }]);
    expect(dirtyDocuments(db)).toEqual({ search: [], related: [] });
    close(store);

    const reopenedStore = open(here.path, here.backups);
    const reopened = handle(reopenedStore);
    expect(reopened.prepare("SELECT completed_at FROM sessions WHERE id = ?").get(here.sessions[0])).toEqual({
      completed_at: "2026-01-01T00:00:00.000Z",
    });
    expect(dirtyDocuments(reopened)).toEqual({ search: [], related: [] });
    expect(copyMismatches(reopened)).toEqual(NO_MISMATCH);
    expect(reopened.prepare("SELECT name FROM sqlite_temp_master").all()).toEqual([]);
    const upgraded = { search: searchIndexDigest(reopened), related: relatedWorkRows(reopened) };
    new SearchRepository(reopened).rebuildIndex();
    rebuildRelatedWork(reopenedStore, reopened);
    expect({ search: searchIndexDigest(reopened), related: relatedWorkRows(reopened) }).toEqual(upgraded);
  });

  it("converges a file the unreleased branch upgraded with instant triggers on the index tables (A7, N2)", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z"]);
    close(here.store);
    const first = open(here.path, here.backups);
    const db = handle(first);
    const derived: TimeColumn[] = DERIVED_TIME_TABLES.map((table) => ({ table, column: "doc_date" }));
    db.exec(storedTimeTriggersSql(derived));
    expect(storedTimeTriggers(derived)).toHaveLength(6);
    close(first);
    const backups = backupCount(here.backups);

    // A file at 57 with another trigger set is not one any release writes (only this branch before R1, or a hand edit).
    // The store checks and backs it up like an upgrade; the desktop preflight compares versions only and calls it current.
    const converge = preflightScans(() => open(here.path, here.backups));
    expect(converge).toBe(TIME_COLUMN_LIST.length + TIME_JSON_FIELDS.length);
    const reopened = handle(stores.at(-1)!);
    expect(
      reopened
        .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_instant_%'")
        .get(),
    ).toEqual({ n: 80 });
    expect(backupCount(here.backups)).toBe(backups + 1);
    close(stores.at(-1)!);
    expect(preflightScans(() => open(here.path, here.backups))).toBe(0);
  });
});
