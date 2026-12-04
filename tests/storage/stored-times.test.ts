import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  NOT_TIME_COLUMNS,
  readInstant,
  readStoredTime,
  storedTimeFindingLine,
  TIME_COLUMN_LIST,
  TIME_COLUMNS,
  TIME_JSON_FIELDS,
  type TimeColumn,
} from "../../packages/core/src/index.js";
import { maintainDatabase, repairStoredTimes } from "../../packages/storage/src/database-maintenance.js";
import {
  DatabaseInitializationError,
  initializeWorkIntelligenceDatabase,
} from "../../packages/storage/src/database-initialization.js";
import {
  applySchemaMigrations,
  getAppliedSchemaVersions,
  readStoredTimePreflight,
} from "../../packages/storage/src/schema-migrations.js";
import { SearchRepository } from "../../packages/storage/src/search-repository.js";
import {
  storedTimeIndexMarksSql,
  storedTimeRewriteSql,
  storedTimeTriggers,
  storedTimeTriggersSql,
} from "../../packages/storage/src/stored-times.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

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

// R1 (#659 B32): a derived index's copy of a stored time is not a stored time. The upgrade and the trigger rebuild mark
// the documents whose source time they rewrite, so a copy outside the dirty tables always equals its source.
const SAMPLE_46 = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const DERIVED_TIME_TABLES = ["search_chunks", "search_paths", "related_work_paths"] as const;

const SOURCE_TIME_SQL = (alias: string) => `CASE ${alias}.doc_type
    WHEN 'session' THEN (SELECT completed_at FROM sessions WHERE id = ${alias}.doc_id)
    ELSE (SELECT updated_at FROM knowledge WHERE id = ${alias}.doc_id) END`;

/** Index rows whose copy differs from its source although their document is not marked for rebuilding. */
function staleCopies(db: DatabaseSync): Record<string, number> {
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const search = (table: string) =>
    count(`SELECT count(*) AS n FROM ${table} c WHERE c.doc_date IS NOT (${SOURCE_TIME_SQL("c")})
      AND NOT EXISTS (SELECT 1 FROM search_dirty d WHERE d.doc_type = c.doc_type AND d.doc_id = c.doc_id)`);
  return {
    search_chunks: search("search_chunks"),
    search_paths: search("search_paths"),
    related_work_paths: count(`SELECT count(*) AS n FROM related_work_paths r
      WHERE r.doc_date IS NOT (SELECT completed_at FROM sessions WHERE id = r.doc_id)
      AND NOT EXISTS (SELECT 1 FROM related_work_dirty d WHERE d.session_id = r.doc_id)`),
  };
}

const NO_STALE_COPY = { search_chunks: 0, search_paths: 0, related_work_paths: 0 };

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

/** Every copy is a stored instant and equals its source, as a rebuild from the facts writes it. */
function indexCopies(db: DatabaseSync): unknown[] {
  const copies = (
    db
      .prepare(
        `SELECT doc_date FROM search_chunks UNION SELECT doc_date FROM search_paths
         UNION SELECT doc_date FROM related_work_paths
           WHERE doc_id NOT IN (SELECT session_id FROM related_work_dirty)`,
      )
      .all() as Array<{ doc_date: string }>
  ).map((row) => row.doc_date);
  for (const copy of copies) expect(readInstant(copy), copy).toEqual({ kind: "instant", value: copy });
  return [
    db
      .prepare("SELECT doc_type, doc_id, field, heading, content, doc_date FROM search_chunks ORDER BY 1, 2, 3, 4, 5")
      .all(),
    db.prepare("SELECT doc_type, doc_id, path, weight, doc_date FROM search_paths ORDER BY 1, 2, 3").all(),
    db.prepare("SELECT doc_id, project_id, path, doc_date FROM related_work_paths ORDER BY 1, 3").all(),
  ];
}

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
  it("changes no row, stamp, revision, statistic or schema text, and reports nothing", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    here.db.exec("ANALYZE");
    const state = (db: DatabaseSync) => ({
      revision: db.prepare("SELECT data_revision FROM change_revisions").get(),
      stamps: db.prepare("SELECT id, walk_seq FROM sessions ORDER BY id").all(),
      knowledge: db.prepare("SELECT id, walk_seq, change_seq FROM knowledge ORDER BY id").all(),
      stat: db.prepare("SELECT tbl, idx, stat FROM sqlite_stat1 ORDER BY tbl, idx").all(),
      schema: db
        .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'trg_instant_%' ORDER BY type, name")
        .all()
        .filter((row) => (row as { name: string }).name !== "schema_migrations"),
      rows: Object.keys(TIME_COLUMNS).map(
        (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number },
      ),
      times: TIME_COLUMN_LIST.map((entry) =>
        db.prepare(`SELECT group_concat(${entry.column}, '|') AS v FROM ${entry.table}`).get(),
      ),
    });
    const before = state(here.db);
    here.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(here.db);
    here.db.exec("COMMIT");
    expect(state(here.db)).toEqual(before);
    expect(here.db.prepare("SELECT report FROM schema_migrations WHERE version = 57").get()).toEqual({ report: "{}" });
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
    applySchemaMigrations(here.db);
    here.db.exec("COMMIT");
    expect(
      JSON.parse(
        (here.db.prepare("SELECT report FROM schema_migrations WHERE version = 57").get() as { report: string }).report,
      ),
    ).toEqual({
      "sessions.completed_at": 1,
      "sessions.started_at": 1,
    });
    expect(sessionTimes(here.db)[0]).toMatchObject({
      started_at: "2026-01-01T00:00:00.999Z",
      completed_at: "2026-01-01T00:00:00.000Z",
    });
    const after = sessionTimes(here.db);
    // The rewrite statement again: every value is stored, so no row is written.
    here.db.function("stored_instant", () => {
      throw new Error("a stored value was rewritten twice");
    });
    here.db.exec(storedTimeRewriteSql(TIME_COLUMN_LIST));
    expect(sessionTimes(here.db)).toEqual(after);
    // Nor is an index document marked again (A6).
    here.db.exec("DELETE FROM search_dirty; DELETE FROM related_work_dirty");
    here.db.exec(storedTimeIndexMarksSql(TIME_COLUMN_LIST));
    expect(
      here.db
        .prepare("SELECT (SELECT count(*) FROM search_dirty) + (SELECT count(*) FROM related_work_dirty) AS n")
        .get(),
    ).toEqual({ n: 0 });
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
    expect([...listed, ...excluded].sort()).toEqual(found.sort());
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).toHaveLength(79);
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
      db.function("stored_instant", (_key, value) => value);
      expect(() => db.exec(storedTimeRewriteSql(columns))).not.toThrow();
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
    applySchemaMigrations(here.db);
    here.db.exec("COMMIT");
    const bundle = here.store.exportProjectData({ type: "all" });
    const edited = structuredClone(bundle);
    edited.tables.sessions[0]!.completed_at = YEAR_MINUS_ONE[2];
    edited.tables.sessions[1]!.completed_at = "2026-02-30T12:00:00.000Z";
    const target = open(join(here.directory, "target.sqlite"));
    let message = "";
    try {
      target.importProjectData({ bundle: edited });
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
      expect(message).toContain(storedTimeFindingLine(finding));
    expect(handle(target).prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("stores the truncated instant of a longer fraction and an offset, and a re-export holds the same values", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z"]);
    here.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(here.db);
    here.db.exec("COMMIT");
    const bundle = here.store.exportProjectData({ type: "all" });
    bundle.tables.sessions[0]!.completed_at = "2026-12-31T23:59:59.9999Z";
    bundle.tables.sessions[0]!.started_at = "2027-01-01T07:59:59+08:00";
    const target = open(join(here.directory, "target.sqlite"));
    target.importProjectData({ bundle });
    expect(sessionTimes(handle(target))[0]).toMatchObject({
      started_at: "2026-12-31T23:59:59.000Z",
      completed_at: "2026-12-31T23:59:59.999Z",
    });
    const again = target.exportProjectData({ type: "all" });
    expect(again.tables.sessions[0]).toMatchObject({
      started_at: "2026-12-31T23:59:59.000Z",
      completed_at: "2026-12-31T23:59:59.999Z",
    });
  });
});

describe("Knowledge page coverage across the upgrade (B31)", () => {
  function written() {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    here.db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(here.db);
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

  const token = (fields: Record<string, unknown>) =>
    `kpr1.${Buffer.from(JSON.stringify(fields), "utf8").toString("base64url")}`;
  const decode = (text: string) =>
    JSON.parse(Buffer.from(text.slice("kpr1.".length), "base64url").toString("utf8")) as Record<string, unknown>;

  it("reads a 1.7 token's time like a stored time: another spelling of the saved point is that point (B31 token)", () => {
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
    // An unreadable time is no token; the same instant with an offset is the token 1.7 built for the old row.
    expect(save(token({ ...fields, at: "2026-02-30T10:00:00Z" }), "unreadable")).toBe("invalid_review_token");
    expect(save(token({ ...fields, at: "0000-01-01T00:00:00+01:00" }), "outside")).toBe("invalid_review_token");
    expect(save(token({ ...fields, at: "2026-01-03T18:00:00+08:00" }), "offset")).toBe("knowledge_page_saved");
  });

  it("keeps each 1.7 coverage state, with only a time's spelling changed, and counts the list from the context's position (B31 state, readers)", () => {
    const here = written();
    const raw = here.db;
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
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      return result.session.id;
    });
    const [first, second] = [...tied].sort();
    raw
      .prepare(
        "UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = NULL, checked_through_session_id = ? WHERE id = ?",
      )
      .run(t, first!, page.id);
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
    const kept: unknown[] = [];
    for (const [time, id] of states) {
      undoMigrationsAfter(raw, 56);
      raw
        .prepare(
          "UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = ? WHERE id = ?",
        )
        .run(time, id, page.id);
      raw.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(raw);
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
      { t: null, i: null },
      { t, i: first },
    ]);
  });
});

/** A page saved with two cited sections, at schema 56 again, so 1.7 values can be written without triggers. */
function seededWithPage() {
  const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
  here.db.exec("BEGIN IMMEDIATE");
  applySchemaMigrations(here.db);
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
    expect(readdirSync(here.directory).filter((name) => name.startsWith("work-intelligence.sqlite"))).toEqual([
      "work-intelligence.sqlite",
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
    expect(perPass).toBe(TIME_COLUMN_LIST.length + TIME_JSON_FIELDS.length);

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
    expect(JSON.parse(report.report)).toMatchObject({ "knowledge_pages.sections_json[].sourcedThrough": 1 });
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
    applySchemaMigrations(here.db);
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
    const refusedTarget = open(join(here.directory, "refused.sqlite"));
    expect(() =>
      refusedTarget.importProjectData({ bundle: withBaselines(["2026-02-30T00:00:00Z", "2026-01-01T00:00:00Z"]) }),
    ).toThrow('knowledge_pages.sections_json[].sourcedThrough "2026-02-30T00:00:00Z" ×1 — unreadable: not a time');
    const target = open(join(here.directory, "target.sqlite"));
    target.importProjectData({ bundle: withBaselines(["2026-01-01T08:00:00+08:00", "2026-01-02T00:00:00Z"]) });
    expect(baselines(handle(target))).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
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

describe("derived index copies of stored times across the upgrade (B32 R1)", () => {
  it("lists 79 stored times and no index copy, with no instant trigger on an index table (A1)", () => {
    expect(TIME_COLUMN_LIST).toHaveLength(79);
    expect(new Set(TIME_COLUMN_LIST.map((entry) => entry.table)).size).toBe(40);
    for (const table of DERIVED_TIME_TABLES) {
      expect(TIME_COLUMNS[table], table).toBeUndefined();
      expect(NOT_TIME_COLUMNS[table]?.doc_date, table).toMatch(/derived index copy/);
    }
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

  it("marks exactly the documents whose source time it rewrites, and a read rebuilds their copies (A2)", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-index-copies-"));
    directories.push(directory);
    const path = join(directory, "work-intelligence.sqlite");
    const backups = join(directory, "backups");
    copyFileSync(SAMPLE_46, path);
    const raw = new DatabaseSync(path);
    const sessions = raw
      .prepare(
        "SELECT s.id, s.project_id, p.name FROM sessions s JOIN projects p ON p.id = s.project_id ORDER BY s.rowid",
      )
      .all() as Array<{ id: string; project_id: string; name: string }>;
    const [alpha1, alpha2, alpha3, beta1, beta2] = sessions as [
      (typeof sessions)[0],
      (typeof sessions)[0],
      (typeof sessions)[0],
      (typeof sessions)[0],
      (typeof sessions)[0],
    ];
    expect(new Set([alpha1, alpha2, alpha3].map((row) => row.project_id)).size).toBe(1);
    expect(new Set([beta1, beta2].map((row) => row.project_id)).size).toBe(1);
    expect(alpha1.project_id).not.toBe(beta1.project_id);
    const knowledge1 = (raw.prepare("SELECT id FROM knowledge ORDER BY rowid LIMIT 1").get() as { id: string }).id;
    const respell = raw.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?");
    const completedAt = (id: string) =>
      (raw.prepare("SELECT completed_at FROM sessions WHERE id = ?").get(id) as { completed_at: string }).completed_at;
    for (const session of [alpha1, alpha3, beta1, beta2]) respell.run(plusEight(completedAt(session.id)), session.id);
    raw.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(beta1.id);
    const knowledgeAt = (
      raw.prepare("SELECT updated_at FROM knowledge WHERE id = ?").get(knowledge1) as {
        updated_at: string;
      }
    ).updated_at;
    raw.prepare("UPDATE knowledge SET updated_at = ? WHERE id = ?").run(plusEight(knowledgeAt), knowledge1!);
    raw.prepare("UPDATE projects SET status = 'paused' WHERE id = ?").run(beta1.project_id);
    // The index as 1.7 left it after its last read: every copy is its source's text, nothing is dirty.
    raw.exec(`UPDATE search_chunks SET doc_date = ${SOURCE_TIME_SQL("search_chunks")};
      UPDATE search_paths SET doc_date = ${SOURCE_TIME_SQL("search_paths")};
      INSERT INTO related_work_paths (doc_id, project_id, path, doc_date)
        SELECT s.id, s.project_id, j.value, s.completed_at FROM sessions s, json_each(s.changed_files_json) j
        WHERE s.project_id IS NOT NULL;
      DELETE FROM search_dirty; DELETE FROM related_work_dirty;`);
    // Already dirty before the upgrade: one document with a stored time, one whose dirty row names another project.
    raw.prepare("INSERT INTO search_dirty (doc_type, doc_id) VALUES ('session', ?)").run(alpha2.id);
    raw
      .prepare("INSERT INTO related_work_dirty (session_id, project_id) VALUES (?, ?)")
      .run(alpha3.id, beta1.project_id);
    raw.close();

    const store = open(path, backups);
    const db = handle(store);
    expect(getAppliedSchemaVersions(db)).toContain(57);
    expect(dirtyDocuments(db)).toEqual({
      search: [
        `knowledge:${knowledge1}`,
        ...[alpha1, alpha2, alpha3, beta1, beta2].map((row) => `session:${row.id}`).sort(),
      ],
      related: [alpha1, alpha3, beta1, beta2].map((row) => `${row.id}:${row.project_id}`).sort(),
    });
    expect(staleCopies(db)).toEqual(NO_STALE_COPY);

    new SearchRepository(db).syncIndex();
    expect(store.getRelatedWork(alpha2.id).outcome).toBe("related_work");
    expect(dirtyDocuments(db)).toEqual({
      search: [],
      related: [beta1, beta2].map((row) => `${row.id}:${row.project_id}`).sort(),
    });
    expect(staleCopies(db)).toEqual(NO_STALE_COPY);
    const afterSync = indexCopies(db);
    new SearchRepository(db).rebuildIndex();
    expect(indexCopies(db)).toEqual(afterSync);
  });

  it("marks the documents whose source the trigger rebuild respells at the next start (T2, A2)", () => {
    const directory = mkdtempSync(join(tmpdir(), "work-intelligence-index-copies-"));
    directories.push(directory);
    const root = join(directory, "workspace");
    mkdirSync(root);
    const path = join(directory, "work-intelligence.sqlite");
    const backups = join(directory, "backups");
    const store = open(path, backups);
    const project = store.addProject("Copies", root);
    store.updateProject(project.id, { status: "tracked" });
    const ids = ["a", "b"].map((key) => {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: `Session ${key}`,
        summary: `Fictional summary ${key}.`,
        startedAt: "2026-01-01T00:00:00.000Z",
        completedAt: "2026-01-01T00:00:00.000Z",
        changedFiles: ["src/shared.ts"],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      return result.session.id;
    }) as [string, string];
    const db = handle(store);
    db.exec("DROP TRIGGER trg_instant_sessions_update");
    db.prepare("UPDATE sessions SET completed_at = '2026-01-01T08:00:00+08:00' WHERE id = ?").run(ids[0]);
    new SearchRepository(db).syncIndex();
    expect(store.getRelatedWork(ids[1]).outcome).toBe("related_work");
    expect(db.prepare("SELECT DISTINCT doc_date FROM related_work_paths WHERE doc_id = ?").all(ids[0])).toEqual([
      { doc_date: "2026-01-01T08:00:00+08:00" },
    ]);
    expect(dirtyDocuments(db)).toEqual({ search: [], related: [] });
    close(store);

    const reopenedStore = open(path, backups);
    const reopened = handle(reopenedStore);
    expect(reopened.prepare("SELECT completed_at FROM sessions WHERE id = ?").get(ids[0])).toEqual({
      completed_at: "2026-01-01T00:00:00.000Z",
    });
    expect(dirtyDocuments(reopened)).toEqual({ search: [`session:${ids[0]}`], related: [`${ids[0]}:${project.id}`] });
    expect(staleCopies(reopened)).toEqual(NO_STALE_COPY);
    new SearchRepository(reopened).syncIndex();
    expect(reopenedStore.getRelatedWork(ids[1]).outcome).toBe("related_work");
    expect(dirtyDocuments(reopened)).toEqual({ search: [], related: [] });
    expect(staleCopies(reopened)).toEqual(NO_STALE_COPY);
    indexCopies(reopened);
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
