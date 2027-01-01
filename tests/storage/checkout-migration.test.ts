import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { DATABASE_SCHEMA } from "../../packages/storage/src/database-schema.js";
import { sessionCheckout } from "../../packages/storage/src/session-record-codecs.js";
import {
  applySchemaMigrations,
  restoreStoredTimeTriggers,
  schemaMigrationSql,
  stampedTableSql,
} from "../../packages/storage/src/schema-migrations.js";
import { requestCellLast, undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { counterOf, seedSessionStampWorld } from "../helpers/session-stamp-world.js";
import { setProjectRoot } from "../helpers/project-rows.js";

// Migration 68 adds `sessions.checkout` (with the half of rule I_src a CHECK can hold) and `projects.follow_worktrees`
// (with the trigger that ends a grant when the root changes). Every test starts from a database that really is at
// schema 67 (the base schema and migrations 1 to 67, 68 held back) and holds rows.

const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function schema67(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(DATABASE_SCHEMA);
  db.exec(`CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL
  ); INSERT INTO schema_migrations VALUES (68, 'held back', ''), (69, 'held back too', ''),
    (70, 'held back also', ''),
    -- Migration 71 adds a column to \`sessions\`, which this file does not test.
    (71, 'session-request-fingerprint', 'fixture'), (72, 'knowledge-page-review-basis', 'fixture'), (73, 'outstanding-item-membership', 'fixture'), (74, 'one-open-request-per-scope', 'fixture'),
    -- Migration 76 renames the counting triggers of \`sessions\`, which this file does not test.
    (76, 'record-changes', 'fixture'),
    -- Migration 77 makes the tables of a projection, which an older schema has not, and 78 changes them.
    (77, 'session-paths', 'fixture'), (78, 'graph-files', 'fixture'),
    -- Migration 79 makes another and drops the related-work marks an older schema has.
    (79, 'session-text', 'fixture'),
    -- Migration 80 makes a table of the path projection, which an older schema has not.
    (80, 'knowledge-applies', 'fixture'),
    -- Migration 81 adds a column to knowledge_pages, which this file does not test.
    (81, 'attention-seen-records', 'fixture'),
    -- Migrations 82 and 83 only change indexes of \`sessions\`, which this file does not test.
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
    -- Migration 94 makes a table of the update requests an older schema keeps in knowledge_pages.
    (94, 'knowledge-page-update-requests', 'fixture'),
    -- Migration 95 adds a column to \`knowledge\`, which this file does not test.
    (95, 'knowledge-own-status', 'fixture'), (96, 'row-versions', 'fixture'),
    -- Migration 97 adds a column to \`session_decisions\`, whose triggers it makes over the ones of 96.
    (97, 'decision-left', 'fixture'),
    -- Migration 98 makes the triggers of 96 again.
    (98, 'unreadable-versions', 'fixture'),
    -- Migration 99 adds a column to \`outstanding_cleanup_proposals\`, which this file does not test.
    (99, 'cleanup-evidence-count', 'fixture')`);
  applySchemaMigrations(db, { timeHashes: null });
  restoreStoredTimeTriggers(db, { timeHashes: null });
  db.exec("DELETE FROM schema_migrations WHERE name LIKE 'held back%'");
  return db;
}

function world67(): DatabaseSync {
  const db = schema67();
  seedSessionStampWorld(db);
  db.exec("UPDATE sessions SET title = 'Edited', commit_sha = 'abc1234', git_branch = 'main' WHERE id = 's2'");
  return db;
}

/** To schema 69: migration 70 replaces the root trigger this file tests, and has its own test (git-checkout-root.test.ts). */
function upgrade(db: DatabaseSync): void {
  db.exec("INSERT INTO schema_migrations (version, name, applied_at) VALUES (70, 'held back', '')");
  db.exec("BEGIN IMMEDIATE");
  applySchemaMigrations(db, { timeHashes: null });
  db.exec("COMMIT");
}

const rowsOf = (db: DatabaseSync, sql: string) => db.prepare(sql).all() as Array<Record<string, unknown>>;
const triggerNames = (db: DatabaseSync) =>
  rowsOf(db, "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").map(({ name }) => String(name));

function schemaOf(db: DatabaseSync): Map<string, string> {
  const rows = rowsOf(
    db,
    "SELECT type, name, sql FROM sqlite_master WHERE name <> 'schema_migrations' AND sql IS NOT NULL",
  ) as Array<{ type: string; name: string; sql: string }>;
  return new Map(
    rows.map(({ type, name, sql }) => [`${type} ${name}`, requestCellLast(sql.replace(/\s+/g, " ").trim())]),
  );
}

describe("migration 68 on a database with rows", () => {
  it("keeps every business value and both stamps, reads every old Session as unknown, and every project as not following", () => {
    const db = world67();
    const before = {
      sessions: rowsOf(db, "SELECT * FROM sessions ORDER BY id"),
      projects: rowsOf(db, "SELECT * FROM projects ORDER BY id"),
      counter: counterOf(db),
    };
    expect(before.sessions).toHaveLength(3);
    upgrade(db);
    expect(rowsOf(db, "SELECT * FROM sessions ORDER BY id")).toEqual(
      before.sessions.map((row) => ({ ...row, checkout: null })),
    );
    expect(rowsOf(db, "SELECT * FROM projects ORDER BY id")).toEqual(
      before.projects.map((row) => ({ ...row, follow_worktrees: 0 })),
    );
    expect(counterOf(db)).toBe(before.counter);
    for (const row of rowsOf(db, "SELECT checkout FROM sessions")) {
      expect(sessionCheckout(row.checkout as string | null)).toBeUndefined();
    }
    // An old commit (a prefix, as 1.7 stored it) stays the claim it was.
    expect(rowsOf(db, "SELECT commit_sha FROM sessions WHERE id = 's2'")).toEqual([{ commit_sha: "abc1234" }]);
  });

  it("creates the root-change trigger, and a Session guard that names checkout", () => {
    const db = world67();
    upgrade(db);
    expect(triggerNames(db)).toContain("trg_projects_follow_root");
    const guard = rowsOf(db, "SELECT sql FROM sqlite_master WHERE name = 'trg_stamp_sessions_alone'")[0] as {
      sql: string;
    };
    expect(guard.sql).toContain("NEW.checkout IS OLD.checkout");
    // What the generator would write now is what the table has: no column is listed twice or left out.
    expect(schemaMigrationSql(68, db)).toContain("NEW.checkout IS OLD.checkout");
    expect(schemaMigrationSql(68, db)!.match(/NEW\.checkout IS OLD\.checkout/g)).toHaveLength(1);
  });

  it("advances change_seq on a legal write, and refuses a stamp written with any business column, checkout included", () => {
    const db = world67();
    upgrade(db);
    const seq = () =>
      (rowsOf(db, "SELECT change_seq FROM sessions WHERE id = 's1'")[0] as { change_seq: number }).change_seq;
    const first = seq();
    db.exec("UPDATE sessions SET title = 'Again' WHERE id = 's1'");
    const moved = seq();
    expect(moved).toBeGreaterThan(first);
    db.exec("UPDATE sessions SET commit_sha = '" + "a".repeat(40) + "', checkout = 'main' WHERE id = 's1'");
    expect(seq()).toBeGreaterThan(moved);

    const columns = rowsOf(db, "PRAGMA table_info(sessions)")
      .map(({ name }) => String(name))
      .filter((name) => name !== "walk_seq" && name !== "change_seq" && name !== "vv");
    expect(columns).toContain("checkout");
    for (const column of columns) {
      // Each column takes a value that is legal alone, so a refusal can only come from the guard.
      const other =
        column === "checkout"
          ? "'main'"
          : `CASE WHEN ${column} IS NULL THEN 'x' WHEN typeof(${column}) = 'integer' THEN ${column} + 1 ELSE ${column} || 'x' END`;
      const sql = `UPDATE sessions SET change_seq = ${counterOf(db)}, ${column} = ${other} WHERE id = 's3'`;
      expect(() => db.exec(sql), column).toThrow(/a stamp is written alone/);
    }
  });

  it("is a fixed point of its own generator", () => {
    const db = world67();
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
});

describe("the CHECK of sessions.checkout", () => {
  const OID = "a".repeat(40);
  const OID64 = "b".repeat(64);
  const insert = (db: DatabaseSync, checkout: string | null, commit: string | null) =>
    db
      .prepare(
        `INSERT INTO sessions (id, project_id, idempotency_key, title, summary, completed_at, status, created_at, commit_sha, checkout)
         VALUES (?, 'p1', ?, 'T', 'S', '2026-02-01T00:00:00.000Z', 'finalized', '2026-02-01T00:00:00.000Z', ?, ?)`,
      )
      .run(`n${Math.random()}`, `k${Math.random()}`, commit, checkout);

  it("accepts a source beside a complete lower-case id or none, and a claim beside anything", () => {
    const db = world67();
    upgrade(db);
    const accepted: Array<[string | null, string | null]> = [
      ["main", OID],
      ["main", null],
      ["main", OID64],
      ["linked:wt", OID64],
      ["linked:" + "n".repeat(255), OID],
      [null, "abc1234"],
      [null, "Not-A-Sha"],
      [null, null],
    ];
    for (const [checkout, commit] of accepted)
      expect(() => insert(db, checkout, commit), `${checkout} ${commit}`).not.toThrow();
  });

  it("refuses a source beside an abbreviation, an upper-case id, or a form that is not main or linked:<one segment>", () => {
    const db = world67();
    upgrade(db);
    const refused: Array<[string, string | null]> = [
      ["main", "abc1234"],
      ["main", OID.toUpperCase()],
      ["main", "a".repeat(41)],
      ["LINKED:x", OID],
      ["linked:", OID],
      ["linked:a/b", OID],
      ["linked:a\\b", OID],
      ["/abs/path", OID],
      ["", OID],
      ["linked:" + "n".repeat(256), OID],
    ];
    for (const [checkout, commit] of refused) {
      expect(() => insert(db, checkout, commit), `${checkout} ${commit}`).toThrow(/CHECK constraint failed/);
    }
  });

  it("refuses a claim written over a record that has a source, and takes it once the source is cleared", () => {
    const db = world67();
    upgrade(db);
    db.exec(`UPDATE sessions SET commit_sha = '${OID}', checkout = 'main' WHERE id = 's1'`);
    expect(() => db.exec("UPDATE sessions SET commit_sha = 'abc1234' WHERE id = 's1'")).toThrow(
      /CHECK constraint failed/,
    );
    expect(() => db.exec("UPDATE sessions SET commit_sha = 'abc1234', checkout = NULL WHERE id = 's1'")).not.toThrow();
  });
});

describe("projects.follow_worktrees", () => {
  const follow = (db: DatabaseSync) =>
    (rowsOf(db, "SELECT follow_worktrees AS f FROM projects WHERE id = 'p1'")[0] as { f: number }).f;

  it("holds 0 or 1", () => {
    const db = world67();
    upgrade(db);
    db.exec("UPDATE projects SET follow_worktrees = 1 WHERE id = 'p1'");
    expect(follow(db)).toBe(1);
    expect(() => db.exec("UPDATE projects SET follow_worktrees = 2 WHERE id = 'p1'")).toThrow(
      /CHECK constraint failed/,
    );
    expect(() => db.exec("UPDATE projects SET follow_worktrees = NULL WHERE id = 'p1'")).toThrow(/NOT NULL/);
  });

  it("ends the grant when the root changes, by any writer, and only then", () => {
    const db = world67();
    upgrade(db);
    db.exec("UPDATE projects SET follow_worktrees = 1 WHERE id = 'p1'");
    setProjectRoot(db, "/fictional/p1", { id: "p1", form: "as-written" });
    db.exec("UPDATE projects SET name = 'Renamed' WHERE id = 'p1'");
    expect(follow(db)).toBe(1);
    // A raw statement that moves the project, as a restore does.
    setProjectRoot(db, "/fictional/moved", { id: "p1", form: "as-written" });
    expect(follow(db)).toBe(0);
    // The same statement that moves it and sets 1 ends with 0: a grant is given by a later statement.
    setProjectRoot(db, "/fictional/again", { id: "p1", also: { follow_worktrees: 1 }, form: "as-written" });
    expect(follow(db)).toBe(0);
    db.exec("UPDATE projects SET follow_worktrees = 1 WHERE id = 'p1'");
    expect(follow(db)).toBe(1);
  });
});

describe("undoing migration 68", () => {
  it("gives a schema equal to the real schema 67, and keeps the rows", () => {
    const real = world67();
    const undone = new DatabaseSync(":memory:");
    databases.push(undone);
    initializeWorkIntelligenceDatabase(undone, ":memory:");
    seedSessionStampWorld(undone);
    undone.exec("UPDATE sessions SET title = 'Edited', commit_sha = 'abc1234', git_branch = 'main' WHERE id = 's2'");
    const sessions = rowsOf(undone, "SELECT * FROM sessions ORDER BY id").map(
      ({
        checkout,
        request_fingerprint: _fingerprint,
        content_seq: _content,
        first_idempotency_key: _first,
        vv: _version,
        ...row
      }) => {
        expect(checkout).toBeNull();
        return row;
      },
    );
    undoMigrationsAfter(undone, 67);
    const wanted = schemaOf(real);
    const actual = schemaOf(undone);
    expect([...actual.keys()].sort()).toEqual([...wanted.keys()].sort());
    for (const [name, sql] of wanted) expect(actual.get(name), name).toBe(sql);
    expect(rowsOf(undone, "SELECT * FROM sessions ORDER BY id")).toEqual(sessions);
  });
});
