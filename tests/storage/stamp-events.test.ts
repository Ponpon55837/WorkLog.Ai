import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { applySchemaMigrations, LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copySample } from "../helpers/sample-copy.js";
import { changeSeqs, counterOf, insertVoidAudit, seedSessionStampWorld } from "../helpers/session-stamp-world.js";
import { expectStampInvariant } from "../helpers/stamp-invariant.js";

// An update of a stamped table is either a stamp event (it writes stamp columns only) or a business event (it writes
// none). The stamp triggers and every other AFTER UPDATE trigger run on business events only; the guards refuse a write
// that mixes the two, a change of a walk_seq already set and an insert that supplies a stamp.

/** Every stamped table and its stamps. */
const STAMPED: Readonly<Record<string, readonly string[]>> = {
  sessions: ["walk_seq", "change_seq", "content_seq", "vv"],
  knowledge: ["walk_seq", "change_seq", "vv"],
  knowledge_candidates: ["walk_seq", "vv"],
  session_decisions: ["vv"],
  session_diagrams: ["vv"],
  agent_review_request_items: ["walk_seq"],
  knowledge_audit: ["walk_seq"],
  knowledge_feedback: ["walk_seq"],
  knowledge_page_versions: ["walk_seq"],
  knowledge_pages: ["walk_seq", "vv"],
  outstanding_items: ["walk_seq", "vv"],
  session_links: ["walk_seq", "vv"],
  evidence: ["walk_seq", "vv"],
  outstanding_cleanup_requests: ["walk_seq"],
  report_synthesis_requests: ["walk_seq"],
  metadata_backfill_requests: ["walk_seq"],
  projects: ["walk_seq"],
  attention_preferences: ["walk_seq"],
};
/** The queue rows of the changed entity an update of a row leaves, by table. */
const MARKS: Readonly<Record<string, { sql: string; count: number }>> = {
  sessions: { sql: "(SELECT COUNT(*) FROM record_changes WHERE entity_type = 'session')", count: 1 },
  knowledge: { sql: "(SELECT COUNT(*) FROM record_changes WHERE entity_type = 'knowledge')", count: 1 },
};
const SAMPLE = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const TIME = "2026-02-01T00:00:00.000Z";

const stores: WorkIntelligenceStore[] = [];
const databases: DatabaseSync[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const db of databases.splice(0)) db.close();
});

/**
 * The schema-46 sample upgraded, with a row in every stamped table (the sample has no Agent review item, feedback,
 * cleanup, report synthesis or metadata backfill request).
 */
function upgradedSample(): DatabaseSync {
  const store = new WorkIntelligenceStore(copySample(SAMPLE).databasePath);
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const { id: knowledgeId, project_id: projectId } = db
    .prepare("SELECT id, project_id FROM knowledge LIMIT 1")
    .get() as {
    id: string;
    project_id: string;
  };
  db.prepare(
    `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, item_count)
     VALUES ('review-1', ?, 'review-key-1', 'completed', ?, 1)`,
  ).run(projectId, TIME);
  db.prepare(
    `INSERT INTO agent_review_request_items (id, request_id, project_id, item_kind, item_id, position, fingerprint, decided_at)
     VALUES ('review-item-1', 'review-1', ?, 'knowledge', ?, 0, 'fingerprint', ?)`,
  ).run(projectId, knowledgeId, TIME);
  db.prepare(
    `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, kind, occurred_at)
     VALUES ('feedback-1', ?, ?, 'manual_confirm', ?)`,
  ).run(knowledgeId, projectId, TIME);
  db.prepare(
    `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, item_count)
     VALUES ('cleanup-1', ?, 'cleanup-key-1', 'completed', ?, 0)`,
  ).run(projectId, TIME);
  db.prepare(
    `INSERT INTO report_synthesis_requests (id, idempotency_key, scope_type, project_id, period, range_from, range_to,
       status, requested_at)
     VALUES ('synthesis-1', 'synthesis-key-1', 'project', ?, 'day', '2026-01-01', '2026-01-01', 'completed', ?)`,
  ).run(projectId, TIME);
  db.prepare(
    `INSERT INTO metadata_backfill_requests (id, idempotency_key, scope_type, project_id, status, requested_at)
     VALUES ('backfill-1', 'backfill-key-1', 'project', ?, 'completed', ?)`,
  ).run(projectId, TIME);
  db.prepare(
    `INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, revision, updated_at)
     VALUES ('choice-1', ?, 'outstanding', ?, 'seen', 'hidden', 1, ?)`,
  ).run(projectId, projectId, TIME);
  const { id: sessionId, project_id: owner } = db.prepare("SELECT id, project_id FROM sessions LIMIT 1").get() as {
    id: string;
    project_id: string;
  };
  db.prepare(
    `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
     VALUES ('decision-1', ?, ?, 90, 'Fictional choice', 'agent_autonomous', 'pending')`,
  ).run(sessionId, owner);
  db.prepare(
    `INSERT INTO session_diagrams (id, session_id, project_id, idempotency_key, title, kind, source, created_at)
     VALUES ('diagram-1', ?, ?, 'diagram-key-1', 'Fictional', 'mermaid', 'flowchart LR', ?)`,
  ).run(sessionId, owner, TIME);
  // Rows are deleted and written again below; what is under test is the triggers, not the references.
  db.exec("PRAGMA foreign_keys = OFF");
  return db;
}

const counter = (db: DatabaseSync) =>
  (db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number }).data_revision;

function columnsOf(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(({ name }) => name);
}

function businessColumns(db: DatabaseSync, table: string): string[] {
  return columnsOf(db, table).filter((column) => !STAMPED[table]!.includes(column));
}

/** One row's business values, to write it again. */
function rowOf(db: DatabaseSync, table: string, id: string): Record<string, unknown> {
  return db.prepare(`SELECT ${businessColumns(db, table).join(", ")} FROM ${table} WHERE id = ?`).get(id) as Record<
    string,
    unknown
  >;
}

function insertSql(db: DatabaseSync, table: string): string {
  const columns = businessColumns(db, table);
  return `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
}

/** The vector of a row this database made. */
const firstVersion = (db: DatabaseSync) =>
  (db.prepare("SELECT json_object(author, 1) AS vv FROM change_revisions").get() as { vv: string }).vv;

function stampsOf(db: DatabaseSync, table: string, id: string): Record<string, number | string | null> {
  return db.prepare(`SELECT ${STAMPED[table]!.join(", ")} FROM ${table} WHERE id = ?`).get(id) as Record<
    string,
    number | string | null
  >;
}

function marks(db: DatabaseSync, table: string): number {
  const sql = MARKS[table]?.sql;
  return sql ? (db.prepare(`SELECT ${sql} AS marks`).get() as { marks: number }).marks : 0;
}

function clearMarks(db: DatabaseSync): void {
  db.exec("DELETE FROM record_changes;");
}

/** What one statement did: the counter's move, the marks it left (from none) and the row's stamps after it. */
function effect(db: DatabaseSync, table: string, id: string, statement: () => void) {
  clearMarks(db);
  const before = counter(db);
  statement();
  return { counter: counter(db) - before, marks: marks(db, table), stamps: stampsOf(db, table, id) };
}

/** A business write: it touches the row without naming a stamp. */
const touch = (table: string) => `UPDATE ${table} SET id = id WHERE id = ?`;

describe.each(Object.keys(STAMPED))("stamp events on %s", (table) => {
  const firesMarks = MARKS[table]?.count ?? 0;
  const hasChange = STAMPED[table]!.includes("change_seq");
  const hasWalk = STAMPED[table]!.includes("walk_seq");

  function pick(db: DatabaseSync): string {
    return (db.prepare(`SELECT id FROM ${table} ORDER BY rowid LIMIT 1`).get() as { id: string }).id;
  }

  it("stamps a first insert with one counter value", () => {
    const db = upgradedSample();
    const id = pick(db);
    const row = rowOf(db, table, id);
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    const result = effect(db, table, id, () =>
      db.prepare(insertSql(db, table)).run(...(Object.values(row) as never[])),
    );
    const value = counter(db);
    expect(result.counter).toBe(1);
    expect(result.stamps).toEqual(
      Object.fromEntries(STAMPED[table]!.map((column) => [column, column === "vv" ? firstVersion(db) : value])),
    );
    expectStampInvariant(db, `insert into ${table}`);
  });

  it("moves the counter and fires every update trigger once on a business update, keeping walk_seq", () => {
    const db = upgradedSample();
    const id = pick(db);
    const before = stampsOf(db, table, id);
    const result = effect(db, table, id, () => db.prepare(touch(table)).run(id));
    expect(result.counter).toBe(1);
    expect(result.marks).toBe(firesMarks);
    expect([result.stamps.walk_seq, result.stamps.vv]).toEqual([before.walk_seq, before.vv]);
    if (hasChange) expect(result.stamps.change_seq).toBe(counter(db));
  });

  it("treats an upsert that updates an existing row as one business update", () => {
    const db = upgradedSample();
    const id = pick(db);
    const before = stampsOf(db, table, id);
    const row = rowOf(db, table, id);
    const result = effect(db, table, id, () =>
      db
        .prepare(`${insertSql(db, table)} ON CONFLICT(id) DO UPDATE SET id = excluded.id`)
        .run(...(Object.values(row) as never[])),
    );
    expect(result.counter).toBe(1);
    expect(result.marks).toBe(firesMarks);
    expect([result.stamps.walk_seq, result.stamps.vv]).toEqual([before.walk_seq, before.vv]);
    if (hasChange) expect(result.stamps.change_seq).toBe(counter(db));
  });

  it.runIf(hasWalk)(
    "fires a business update on a row whose walk_seq is still NULL, and numbers it as a pure stamp",
    () => {
      const db = upgradedSample();
      const id = pick(db);
      const row = rowOf(db, table, id);
      // A row as ADD COLUMN leaves it before the backfill: written without its stamp trigger.
      const stampTrigger = db
        .prepare("SELECT name, sql FROM sqlite_master WHERE name IN (?, ?)")
        .get(`trg_stamp_${table}_insert`, `trg_queue_${table}_insert`) as { name: string; sql: string };
      db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
      db.exec(`DROP TRIGGER ${stampTrigger.name}`);
      db.prepare(insertSql(db, table)).run(...(Object.values(row) as never[]));
      db.exec(stampTrigger.sql);
      expect(stampsOf(db, table, id).walk_seq).toBeNull();

      const business = effect(db, table, id, () => db.prepare(touch(table)).run(id));
      expect(business.counter).toBe(1);
      expect(business.marks).toBe(firesMarks);
      expect(business.stamps.walk_seq).toBeNull();
      if (hasChange) expect(business.stamps.change_seq).toBe(counter(db));

      const changeBefore = business.stamps.change_seq;
      const backfill = effect(db, table, id, () =>
        db.prepare(`UPDATE ${table} SET walk_seq = ? WHERE id = ?`).run(counter(db) + 1, id),
      );
      expect(backfill.counter).toBe(0);
      expect(backfill.marks).toBe(0);
      if (hasChange) expect(backfill.stamps.change_seq).toBe(changeBefore);
    },
  );

  it("refuses a write that mixes a stamp with a business column, changes a set walk_seq or supplies a stamp", () => {
    const db = upgradedSample();
    const id = pick(db);
    const before = stampsOf(db, table, id);
    const revision = counter(db);
    // The guard compares values: a business column that keeps its value is not a business write.
    const refused = [
      ...(hasWalk
        ? [
            `UPDATE ${table} SET id = id || '-x', walk_seq = walk_seq + 1000 WHERE id = '${id}'`,
            `UPDATE ${table} SET walk_seq = walk_seq + 1000 WHERE id = '${id}'`,
            `UPDATE ${table} SET walk_seq = NULL WHERE id = '${id}'`,
          ]
        : []),
      ...(before.vv === undefined ? [] : [`UPDATE ${table} SET id = id || '-x', vv = '{}' WHERE id = '${id}'`]),
      ...(hasChange ? [`UPDATE ${table} SET id = id || '-x', change_seq = ${revision} WHERE id = '${id}'`] : []),
    ];
    for (const sql of refused) expect(() => db.exec(sql), sql).toThrow(/stamp is written alone|assigned/);
    const row = rowOf(db, table, id);
    db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    for (const stamp of STAMPED[table]!) {
      const columns = [...businessColumns(db, table), stamp];
      expect(() =>
        db
          .prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
          .run(...(Object.values(row) as never[]), 7),
      ).toThrow(/assigned by the database/);
    }
    db.prepare(insertSql(db, table)).run(...(Object.values(row) as never[]));
    if (hasWalk) expect(stampsOf(db, table, id).walk_seq).not.toBe(before.walk_seq);
  });
});

describe("stamped table triggers", () => {
  function triggers(db: DatabaseSync, table: string) {
    return db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?")
      .all(table) as Array<{
      name: string;
      sql: string;
    }>;
  }

  it("guard every AFTER UPDATE trigger with the business-write condition, and compare every other column", () => {
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const db = (store as unknown as { db: DatabaseSync }).db;
    for (const [table, stamps] of Object.entries(STAMPED)) {
      const condition = stamps.map((column) => `NEW.${column} IS OLD.${column}`).join(" AND ");
      const afterUpdate = triggers(db, table).filter(({ sql }) => /\bAFTER\s+UPDATE\b/i.test(sql));
      expect(afterUpdate.length, table).toBeGreaterThan(0);
      for (const { name, sql } of afterUpdate) {
        expect(sql.replace(/\s+/g, " "), `${table}.${name}`).toMatch(
          new RegExp(`\\bWHEN ${condition.replace(/\./g, "\\.")}(?: AND \\(| BEGIN)`),
        );
      }
      const guard = triggers(db, table).find(({ name }) => name === `trg_stamp_${table}_alone`)!.sql;
      const compared = [...guard.matchAll(/NEW\.(\w+) IS OLD\.\1/g)]
        .map(([, column]) => column!)
        .filter((column) => !stamps.includes(column));
      expect(compared, table).toEqual(columnsOf(db, table).filter((column) => !stamps.includes(column)));
    }
  });
});

describe("the walk_seq backfill (migration 55)", () => {
  /** The sample with changes queued, then the latest migration. */
  function upgradeWithPendingMarks() {
    const db = new DatabaseSync(copySample(SAMPLE).databasePath);
    databases.push(db);
    db.exec("BEGIN IMMEDIATE");
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (${LATEST_SCHEMA_VERSION}, 'held back', '')`);
    applySchemaMigrations(db, { timeHashes: null });
    db.exec(`DELETE FROM schema_migrations WHERE version = ${LATEST_SCHEMA_VERSION}`);
    db.exec("COMMIT");
    db.exec("UPDATE sessions SET id = id");
    const read = () => ({
      queued: db.prepare("SELECT * FROM record_changes ORDER BY entity_type, entity_id").all(),
      changeSeq: db.prepare("SELECT id, change_seq FROM knowledge ORDER BY id").all(),
    });
    const before = read();
    db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(db, { timeHashes: null });
    db.exec("COMMIT");
    return { db, before, after: read() };
  }

  it("keeps every pending mark, adds none and leaves change_seq as it was", () => {
    const { db, before, after } = upgradeWithPendingMarks();
    expect(before.queued.length).toBeGreaterThan(0);
    expect(after).toEqual(before);
    expectStampInvariant(db, "after migration 55");
  });
});

describe("the stamp lists", () => {
  it("name, for every table, exactly the stamp columns it has", () => {
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const db = (store as unknown as { db: DatabaseSync }).db;
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>;
    const actual = Object.fromEntries(
      tables
        // A derived table copies the stamp of its source.
        .filter(({ name }) => !(DERIVED_TABLES as readonly string[]).includes(name) && name !== "open_sessions")
        .map(({ name }) => [
          name,
          columnsOf(db, name)
            .filter((column) => ["walk_seq", "change_seq", "content_seq", "vv"].includes(column))
            .sort(),
        ])
        .filter(([, stamps]) => stamps!.length > 0),
    );
    expect(actual).toEqual(
      Object.fromEntries(Object.entries(STAMPED).map(([table, stamps]) => [table, [...stamps].sort()])),
    );
  });
});

// A Session's `change_seq` is the counter at the last write of D(s): its row and every `void_audit` row that targets
// it. Each row event of the second kind moves the counter once and then stamps the Session it targeted before or after
// the event (migration 67). The probes run on the latest schema, so a later migration that rebuilds `void_audit` or
// stamps it through the generator cannot lose them unseen.
describe("void_audit stamps the Session it targets", () => {
  function world() {
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const db = (store as unknown as { db: DatabaseSync }).db;
    seedSessionStampWorld(db);
    return db;
  }
  /** What one row event did: the counter's move, the Sessions it stamped and the Session marks it left. */
  function event(db: DatabaseSync, statement: () => void) {
    const stamps = changeSeqs(db);
    clearMarks(db);
    const before = counter(db);
    statement();
    const after = changeSeqs(db);
    return {
      moved: counter(db) - before,
      stamped: Object.keys(after).filter((id) => after[id] !== stamps[id]),
      value: counter(db),
      after,
      marks: marks(db, "sessions"),
    };
  }

  it("stamps the new target on insert, once, though the Session was the last row written", () => {
    const db = world();
    db.prepare(touch("sessions")).run("s2");
    expect(changeSeqs(db).s2).toBe(counter(db));
    const result = event(db, () => insertVoidAudit(db, "a3", "session", "s2", "s2"));
    expect(result).toMatchObject({ moved: 1, stamped: ["s2"], marks: 0 });
    expect(result.after.s2).toBe(result.value);
  });

  it("stamps the new and the old target on update, and the target alone on a change of the reason", () => {
    const db = world();
    const moved = event(db, () =>
      db.prepare("UPDATE void_audit SET target_id = 's2', session_id = 's2' WHERE id = 'a1'").run(),
    );
    expect(moved).toMatchObject({ moved: 1, stamped: ["s1", "s2"], marks: 0 });
    expect(moved.after.s1).toBe(moved.value);
    expect(moved.after.s2).toBe(moved.value);
    const redacted = event(db, () => db.prepare("UPDATE void_audit SET reason = NULL WHERE id = 'a1'").run());
    expect(redacted).toMatchObject({ moved: 1, stamped: ["s2"], marks: 0 });
    expect(redacted.after.s2).toBe(redacted.value);
  });

  it("stamps the old target on delete", () => {
    const db = world();
    const result = event(db, () => db.prepare("DELETE FROM void_audit WHERE id = 'a1'").run());
    expect(result).toMatchObject({ moved: 1, stamped: ["s1"], marks: 0 });
    expect(result.after.s1).toBe(result.value);
  });

  it("moves the counter and stamps no Session for a record whose target is Evidence", () => {
    const db = world();
    const inserted = event(db, () => insertVoidAudit(db, "a3", "evidence", "e2", "s2"));
    expect(inserted).toMatchObject({ moved: 1, stamped: [] });
    const updated = event(db, () => db.prepare("UPDATE void_audit SET reason = NULL WHERE id = 'a3'").run());
    expect(updated).toMatchObject({ moved: 1, stamped: [] });
    const deleted = event(db, () => db.prepare("DELETE FROM void_audit WHERE id = 'a3'").run());
    expect(deleted).toMatchObject({ moved: 1, stamped: [] });
  });

  it("stamps the Session a row targets even when the row names another Session (a hostile file's row)", () => {
    const db = world();
    // Target `s3`, held by `s1`: deleting `s1` for good deletes the row, which changes what is recorded about `s3`.
    insertVoidAudit(db, "a3", "session", "s3", "s1");
    const result = event(db, () => db.prepare("DELETE FROM void_audit WHERE session_id = 's1'").run());
    expect(result.stamped).toContain("s3");
    expect(result.after.s3).toBeGreaterThan(0);
  });

  it("is equal to the counter after each row event of a statement and at most it after the statement", () => {
    const db = world();
    insertVoidAudit(db, "a3", "session", "s2", "s2");
    const before = changeSeqs(db);
    const result = event(db, () => db.prepare("DELETE FROM void_audit WHERE target_type = 'session'").run());
    expect(result.moved).toBe(2);
    expect(result.stamped).toEqual(["s1", "s2"]);
    for (const id of ["s1", "s2"]) expect(result.after[id]).toBeGreaterThan(before[id]!);
    expect(Math.max(result.after.s1!, result.after.s2!)).toBe(result.value);
  });

  it("leaves the counter and every stamp as they were when the write is rolled back", () => {
    const db = world();
    const before = { stamps: changeSeqs(db), counter: counterOf(db) };
    db.exec("BEGIN");
    insertVoidAudit(db, "a3", "session", "s2", "s2");
    db.prepare("UPDATE void_audit SET target_id = 's3', session_id = 's3' WHERE id = 'a1'").run();
    db.exec("ROLLBACK");
    expect({ stamps: changeSeqs(db), counter: counterOf(db) }).toEqual(before);
  });
});
