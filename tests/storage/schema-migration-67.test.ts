import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DATABASE_SCHEMA } from "../../packages/storage/src/database-schema.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import {
  applySchemaMigrations,
  restoreStoredTimeTriggers,
  schemaMigrationSql,
  storedTimesPending,
  stampedTableSql,
} from "../../packages/storage/src/schema-migrations.js";
import { counterOf, insertVoidAudit, seedSessionStampWorld } from "../helpers/session-stamp-world.js";
import { requestCellLast, undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

// Migration 67 gives `sessions` the write stamp `change_seq` and makes `void_audit` stamp the Session it targets. Every
// test starts from a database that really is at schema 66 (the base schema and migrations 1 to 66, 67 held back) and
// holds rows: an `ADD COLUMN ... NOT NULL` passes on an empty table and fails on one with rows.

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

/** `before72`: without the columns of migration 72 and the table of 94 either, for the comparison with a rewound database. */
function schema66({ before72 = false } = {}): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(DATABASE_SCHEMA);
  db.exec(`CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL
  ); INSERT INTO schema_migrations VALUES (67, 'held back', '');
  -- Migration 68 adds a business column to \`sessions\` and generates its guard again; it is marked applied so that this
  -- file keeps testing 67 alone (68 has its own test, checkout-migration.test.ts, on a real 67).
  INSERT INTO schema_migrations VALUES (68, 'session-checkout', 'fixture');
  -- Migration 69 adds a column to \`work_events\`, which this file does not test either.
  INSERT INTO schema_migrations VALUES (69, 'work-event-origin', 'fixture');
  -- Migration 70 replaces a trigger of 68, which is not made here.
  INSERT INTO schema_migrations VALUES (70, 'project-git-checkout-root', 'fixture');
  -- Migration 71 generates the \`sessions\` guard again from the list of stamps 67 makes, which is not there yet.
  INSERT INTO schema_migrations VALUES (71, 'session-request-fingerprint', 'fixture');
  -- Migration 76 makes the counting triggers again, from the columns the ones above add.
  INSERT INTO schema_migrations VALUES (76, 'record-changes', 'fixture'),
    -- Migration 77 makes the tables of a projection, which an older schema has not, and 78 changes them.
    (77, 'session-paths', 'fixture'), (78, 'graph-files', 'fixture'),
    -- Migration 79 makes another and drops the related-work marks this file reads.
    (79, 'session-text', 'fixture'),
    -- Migration 80 makes a table of the path projection, which an older schema has not.
    (80, 'knowledge-applies', 'fixture'),
    -- Migration 81 adds a column to knowledge_pages, which this file does not test.
    (81, 'attention-seen-records', 'fixture'),
    -- Migration 82 only makes indexes of \`sessions\`, which this file does not test.
    (82, 'session-time-indexes', 'fixture'), (83, 'session-list-keys', 'fixture'),
    -- Migration 84 makes another one, and an index over a table of 77.
    (84, 'knowledge-waiting', 'fixture'),
    -- Migration 85 makes the queue triggers again, which an older schema has not.
    (85, 'knowledge-page-state', 'fixture'),
    -- Migration 86 makes the triggers of \`sessions\` again, over a column an older schema has not.
    (86, 'attention-streams', 'fixture'),
    -- Migration 87 adds indexes, which an older schema has not.
    (87, 'foreign-key-child-indexes', 'fixture'),
    -- Migration 88 adds a column to \`change_revisions\`, which an older schema has not.
    (88, 'file-rewrite-debt', 'fixture'),
    -- Migration 89 reads and indexes the links, which this fixture has not.
    (89, 'one-link-per-pair', 'fixture'),
    -- Migration 90 widens a CHECK that an older schema has not.
    (90, 'request-status-elsewhere', 'fixture'),
    -- Migration 91 puts triggers on tables and columns an older schema has not.
    (91, 'deletion-record', 'fixture'),
    -- Migration 92 adds indexes, which an older schema has not.
    (92, 'answer-row-indexes', 'fixture'),
    -- Migration 93 makes the triggers of \`sessions\` again, over the stamps an older schema has not.
    (93, 'first-idempotency-key', 'fixture'),
    -- Migration 95 adds a column to \`knowledge\`, which this file does not test.
    (95, 'knowledge-own-status', 'fixture'), (96, 'row-versions', 'fixture'),
    -- Migration 97 adds a column to \`session_decisions\`, whose triggers it makes over the ones of 96.
    (97, 'decision-left', 'fixture'),
    -- Migration 98 makes the triggers of 96 again.
    (98, 'unreadable-versions', 'fixture'),
    -- Migration 99 adds a column to \`outstanding_cleanup_proposals\`, which this file does not test.
    (99, 'cleanup-evidence-count', 'fixture')`);
  if (before72)
    db.exec(`INSERT INTO schema_migrations VALUES (72, 'knowledge-page-review-basis', 'fixture'),
      (73, 'outstanding-item-membership', 'fixture'), (74, 'one-open-request-per-scope', 'fixture'),
      (94, 'knowledge-page-update-requests', 'fixture')`);
  applySchemaMigrations(db, { timeHashes: null });
  restoreStoredTimeTriggers(db, { timeHashes: null });
  db.exec("DELETE FROM schema_migrations WHERE name = 'held back'");
  return db;
}

/** Schema 66 with rows, some of them written after the first so that the Sessions carry different `walk_seq`. */
function world66(options?: { before72: boolean }): DatabaseSync {
  const db = schema66(options);
  seedSessionStampWorld(db);
  db.exec("UPDATE sessions SET title = 'Edited' WHERE id = 's2'");
  return db;
}

function upgrade(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  applySchemaMigrations(db, { timeHashes: null });
  db.exec("COMMIT");
}

/** Every schema object by name, its text with whitespace collapsed (a dropped column leaves different spacing). */
function schemaOf(db: DatabaseSync): Map<string, string> {
  const rows = db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE name <> 'schema_migrations' AND sql IS NOT NULL")
    .all() as Array<{ type: string; name: string; sql: string }>;
  return new Map(
    rows.map(({ type, name, sql }) => [`${type} ${name}`, requestCellLast(sql.replace(/\s+/g, " ").trim())]),
  );
}

const rowsOf = (db: DatabaseSync, sql: string) => db.prepare(sql).all() as Array<Record<string, unknown>>;
const triggerNames = (db: DatabaseSync, table: string) =>
  rowsOf(db, `SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = '${table}' ORDER BY name`).map(
    ({ name }) => String(name),
  );

describe("migration 67 on a database with rows", () => {
  it("leaves every Session column, the counter, the marks and the void records as they were, and starts change_seq at 0", () => {
    const db = world66();
    const read = () => ({
      sessions: rowsOf(db, "SELECT * FROM sessions ORDER BY id"),
      voidAudit: rowsOf(db, "SELECT * FROM void_audit ORDER BY id"),
      counter: counterOf(db),
      related: rowsOf(db, "SELECT * FROM related_work_dirty ORDER BY session_id"),
    });
    const before = read();
    expect(before.sessions).toHaveLength(3);
    expect(before.related.length).toBeGreaterThan(0);
    expect(new Set(before.sessions.map((row) => row.walk_seq)).size).toBe(3);

    upgrade(db);
    const after = read();
    expect(after.sessions).toEqual(before.sessions.map((row) => ({ ...row, change_seq: 0 })));
    expect({ ...after, sessions: before.sessions }).toEqual(before);
  });

  it("writes the same SQL before and after it has run, so an interrupted upgrade is recognised", () => {
    const db = world66();
    const first = schemaMigrationSql(67, db);
    upgrade(db);
    expect(first).toBeTruthy();
    expect(schemaMigrationSql(67, db)).toBe(first);
  });

  it("replaces the three data-revision triggers of void_audit by the three stamp triggers", () => {
    const db = world66();
    expect(triggerNames(db, "void_audit").filter((name) => name.startsWith("trg_data_revision_"))).toHaveLength(3);
    upgrade(db);
    expect(triggerNames(db, "void_audit").filter((name) => !name.startsWith("trg_instant_"))).toEqual([
      "trg_stamp_void_audit_delete",
      "trg_stamp_void_audit_insert",
      "trg_stamp_void_audit_update",
    ]);
  });

  it("keeps the stored-time triggers of sessions as they were", () => {
    const db = world66();
    const instants = () =>
      rowsOf(
        db,
        "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_instant_%' ORDER BY name",
      );
    const before = instants();
    expect(before.length).toBeGreaterThan(0);
    upgrade(db);
    expect(storedTimesPending(db)).toBe(false);
    const after = instants();
    expect(after.map(({ name }) => name)).toEqual(before.map(({ name }) => name));
    // The AFTER UPDATE one carries the business-write condition now; no other text changed.
    const changed = after.filter(({ sql }, index) => sql !== before[index]!.sql).map(({ name }) => String(name));
    expect(changed.every((name) => name.startsWith("trg_instant_sessions_"))).toBe(true);
  });

  it("stamps the Session the first write after the upgrade targets, whatever else it holds", () => {
    const db = world66();
    upgrade(db);
    insertVoidAudit(db, "a3", "session", "s3", "s3");
    expect(rowsOf(db, "SELECT id, change_seq FROM sessions ORDER BY id")).toEqual([
      { id: "s1", change_seq: 0 },
      { id: "s2", change_seq: 0 },
      { id: "s3", change_seq: counterOf(db) },
    ]);
  });

  it("refuses a write of change_seq with a business column, on every business column, by the guard's own message", () => {
    const db = world66();
    upgrade(db);
    const columns = rowsOf(db, "PRAGMA table_info(sessions)")
      .map(({ name }) => String(name))
      .filter((name) => name !== "walk_seq" && name !== "change_seq");
    expect(columns.length).toBeGreaterThan(10);
    for (const column of columns) {
      // Another value in the column (a number moves by one, a text takes a suffix, NULL becomes text): the update is a
      // business write by comparison, so only the guard of a stamp written alone may refuse it.
      const other = `CASE WHEN ${column} IS NULL THEN 'x' WHEN typeof(${column}) = 'integer' THEN ${column} + 1 ELSE ${column} || 'x' END`;
      const sql = `UPDATE sessions SET change_seq = ${counterOf(db)}, ${column} = ${other} WHERE id = 's1'`;
      expect(() => db.exec(sql), column).toThrow(/a stamp is written alone/);
    }
    expect(() => db.exec("UPDATE sessions SET change_seq = 999 WHERE id = 's1'")).toThrow(
      /change_seq is assigned by the database/,
    );
    expect(() =>
      db.exec(`INSERT INTO sessions (id, project_id, idempotency_key, title, summary, completed_at, status, created_at, change_seq)
        VALUES ('s9', 'p1', 'key-s9', 'T', 'S', '2026-02-01T00:00:00.000Z', 'finalized', '2026-02-01T00:00:00.000Z', 5)`),
    ).toThrow(/assigned by the database/);
  });

  it("is a fixed point of its own generator: a later migration given the full list rebuilds the same triggers", () => {
    const db = world66();
    upgrade(db);
    const before = schemaOf(db);
    db.exec("BEGIN IMMEDIATE");
    db.exec(
      stampedTableSql(db, {
        table: "sessions",
        stamps: ["walk_seq", "change_seq"],
        previous: ["walk_seq", "change_seq"],
      }),
    );
    db.exec("COMMIT");
    expect(schemaOf(db)).toEqual(before);
  });

  it("is a stamp of D(s): a record that targets one Session and is held by another stamps the target when it goes", () => {
    const db = world66();
    upgrade(db);
    // The hostile row: target `s3`, held by `s1`. Deleting `s1` for good deletes the row (`DELETE FROM void_audit WHERE
    // session_id = ?`), which changes what is recorded about `s3` and must move its stamp.
    insertVoidAudit(db, "a3", "session", "s3", "s1");
    const before = (db.prepare("SELECT change_seq FROM sessions WHERE id = 's3'").get() as { change_seq: number })
      .change_seq;
    db.prepare("DELETE FROM void_audit WHERE session_id = 's1'").run();
    const after = (db.prepare("SELECT change_seq FROM sessions WHERE id = 's3'").get() as { change_seq: number })
      .change_seq;
    expect(after).toBeGreaterThan(before);
    expect(after).toBe(counterOf(db));
  });
});

describe("undoing migration 67", () => {
  it("gives a schema equal to the real schema 66, and keeps the rows", () => {
    const real = world66({ before72: true });
    const undone = new DatabaseSync(":memory:");
    databases.push(undone);
    initializeWorkIntelligenceDatabase(undone, ":memory:");
    seedSessionStampWorld(undone);
    undone.exec("UPDATE sessions SET title = 'Edited' WHERE id = 's2'");
    const sessions = rowsOf(undone, "SELECT * FROM sessions ORDER BY id").map(
      ({
        change_seq,
        checkout: _checkout,
        request_fingerprint: _fingerprint,
        content_seq: _content,
        first_idempotency_key: _first,
        vv: _version,
        ...row
      }) => {
        // `checkout` and `request_fingerprint` are the columns of 68 and 71: the rewind to 66 takes it away too, so the rows are compared without it.
        expect(change_seq).toBeTypeOf("number");
        return row;
      },
    );
    undoMigrationsAfter(undone, 66);

    const wanted = schemaOf(real);
    const actual = schemaOf(undone);
    expect([...actual.keys()].sort()).toEqual([...wanted.keys()].sort());
    for (const [name, sql] of wanted) expect(actual.get(name), name).toBe(sql);
    expect(rowsOf(undone, "SELECT * FROM sessions ORDER BY id")).toEqual(sessions);
  });
});
