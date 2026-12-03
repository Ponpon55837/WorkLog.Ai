import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import {
  applySchemaMigrations,
  getAppliedSchemaVersions,
  LATEST_SCHEMA_VERSION,
  schemaMigrationSql,
} from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { expectStampInvariant } from "../helpers/stamp-invariant.js";

// walk_seq on session_links (migration 54): assigned by the database at insert, never changed, unique; the links walk
// is on it, so every link that stays live during a walk is listed once.

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function open(path: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return store;
}

function handle(store: WorkIntelligenceStore): DatabaseSync {
  return (store as unknown as { db: DatabaseSync }).db;
}

/** A disk database with one tracked project, a hub Session and `count` other Sessions. */
function seeded(count: number, keyPrefix = "") {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-walk-seq-"));
  directories.push(directory);
  const root = join(directory, "workspace");
  mkdirSync(root);
  const path = join(directory, "data", "work-intelligence.sqlite");
  const store = open(path);
  const project = store.addProject("Walk", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (key: string) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `Fictional summary for ${key}.`,
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    return result.session.id;
  };
  const hub = finalize(`${keyPrefix}hub`);
  const others = Array.from({ length: count }, (_, index) => finalize(`${keyPrefix}other-${index}`));
  return { directory, path, store, db: handle(store), hub, others };
}

function link(store: WorkIntelligenceStore, from: string, to: string, linked = true) {
  const result = store.linkSessions({ sessionId: from, relatedSessionId: to, relation: "related", linked });
  if (result.outcome !== "session_link_updated") throw new Error(`Got ${result.outcome}.`);
}

const counter = (db: DatabaseSync) =>
  (db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number }).data_revision;
const stamps = (db: DatabaseSync) =>
  db.prepare("SELECT id, walk_seq FROM session_links ORDER BY rowid").all() as Array<{ id: string; walk_seq: number }>;

function walk(store: WorkIntelligenceStore, sessionId: string, limit: number, between?: (page: number) => void) {
  const seen: string[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 1_000; page += 1) {
    const result = store.listSessionLinks({ sessionId, limit, ...(cursor ? { cursor } : {}) });
    if (result.outcome !== "session_links_page") throw new Error(`Got ${result.outcome}.`);
    seen.push(...result.items.map((item) => item.sessionId));
    cursor = "nextCursor" in result.completeness ? result.completeness.nextCursor : undefined;
    if (!cursor) return seen;
    between?.(page);
  }
  throw new Error("The walk did not end.");
}

describe("walk_seq stamps", () => {
  it("gives each row of a multi-row insert its own value, in one statement and one transaction", () => {
    const { db, hub, others } = seeded(7);
    const before = counter(db);
    db.exec("BEGIN");
    db.prepare(
      `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       VALUES ('m1', ?, ?, 'related', 'web', '2030-01-01T00:00:00.000Z'),
              ('m2', ?, ?, 'related', 'web', '2030-01-01T00:00:00.000Z'),
              ('m3', ?, ?, 'related', 'web', '2030-01-01T00:00:00.000Z')`,
    ).run(hub, others[0]!, hub, others[1]!, hub, others[2]!);
    db.prepare(
      `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       SELECT 's' || key, ?, value, 'related', 'web', '2030-01-01T00:00:00.000Z' FROM json_each(?)`,
    ).run(hub, JSON.stringify(others.slice(3)));
    db.exec("COMMIT");
    expect(stamps(db).map((row) => row.walk_seq)).toEqual(Array.from({ length: 7 }, (_, index) => before + 1 + index));
    expect(counter(db)).toBe(before + 7);
  });

  it("keeps a link's value when it is removed, linked again or updated; a plain UPDATE moves the counter once", () => {
    const { store, db, hub, others } = seeded(2);
    link(store, hub, others[0]!);
    link(store, hub, others[1]!);
    const [first] = stamps(db);
    link(store, hub, others[0]!, false);
    link(store, hub, others[0]!);
    expect(stamps(db)[0]).toEqual(first);
    const before = counter(db);
    db.prepare("UPDATE session_links SET relation = 'continues' WHERE id = ?").run(first!.id);
    expect(counter(db)).toBe(before + 1);
    db.exec("PRAGMA recursive_triggers = ON");
    db.prepare("UPDATE session_links SET relation = 'related' WHERE id = ?").run(first!.id);
    expect(counter(db)).toBe(before + 2);
    expect(stamps(db)[0]).toEqual(first);
  });

  it("refuses a given value and any change, and reuses a rolled-back value for one row only", () => {
    const { store, db, hub, others } = seeded(3);
    link(store, hub, others[0]!);
    const { id, walk_seq: stamp } = stamps(db)[0]!;
    for (const sql of [
      `UPDATE session_links SET walk_seq = 999 WHERE id = '${id}'`,
      `UPDATE session_links SET walk_seq = NULL WHERE id = '${id}'`,
    ])
      expect(() => db.exec(sql), sql).toThrow(/walk_seq is assigned once/);
    expect(() =>
      db
        .prepare(
          `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at, walk_seq)
           VALUES ('given', ?, ?, 'related', 'web', '2030-01-01T00:00:00.000Z', 5)`,
        )
        .run(hub, others[1]!),
    ).toThrow(/walk_seq is assigned by the database/);
    expect(stamps(db)[0]).toEqual({ id, walk_seq: stamp });

    const insert = db.prepare(
      `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       VALUES (?, ?, ?, 'related', 'web', '2030-01-01T00:00:00.000Z')`,
    );
    db.exec("BEGIN");
    insert.run("rolled-back", hub, others[1]!);
    const rolledBack = stamps(db)[1]!.walk_seq;
    db.exec("ROLLBACK");
    insert.run("retried", hub, others[2]!);
    expect(stamps(db)).toEqual([
      { id, walk_seq: stamp },
      { id: "retried", walk_seq: rolledBack },
    ]);
  });

  it("is written by no code but its triggers: no source names walk_seq or change_seq in a write", () => {
    // An UPDATE that sets a stamp to the counter's value would pass the guard and skip the stamp trigger: the row would
    // change without the counter moving. Only the migrations (which create the triggers) may name a stamp in a write.
    const roots = ["packages", "apps"].map((directory) => join(import.meta.dirname, "../..", directory));
    const assignment = /\b(walk_seq|change_seq)\s*=(?!=)/;
    const insertColumns = /INSERT\s+(?:OR\s+\w+\s+)?INTO\s+\w+\s*\([^)]*\b(walk_seq|change_seq)\b/i;
    const offending = roots.flatMap((root) =>
      readdirSync(root, { recursive: true, encoding: "utf8" })
        .filter((file) => /\/src\/.*\.ts$/.test(file) && !file.includes("node_modules"))
        .filter((file) => !file.endsWith("schema-migrations.ts"))
        .filter((file) => {
          const source = readFileSync(join(root, file), "utf8");
          return assignment.test(source) || insertColumns.test(source);
        }),
    );
    expect(offending).toEqual([]);
  });

  it("is written by no INSERT OR REPLACE in storage (a replace would be a new row with a new position)", () => {
    const sources = join(import.meta.dirname, "../../packages/storage/src");
    const offending = readdirSync(sources, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .filter((file) =>
        /(INSERT\s+OR\s+REPLACE|REPLACE)\s+INTO\s+session_links\b/i.test(readFileSync(join(sources, file), "utf8")),
      );
    expect(offending).toEqual([]);
  });
});

describe("walking a Session's links on walk_seq", () => {
  it("lists a link linked again between pages at its old position: once if the walk passed it", () => {
    const { store, hub, others } = seeded(4);
    for (const other of others) link(store, hub, other);
    const seen = walk(store, hub, 1, (page) => {
      if (page !== 1) return;
      // Behind the cursor: removed and linked again, it keeps its passed position and is not listed again.
      link(store, hub, others[0]!, false);
      link(store, hub, others[0]!);
      // Ahead of the cursor: removed and linked again, it is still listed at its position.
      link(store, hub, others[3]!, false);
      link(store, hub, others[3]!);
    });
    expect(seen).toEqual(others);
  });

  it("lists every link of two connections writing to one Session once, with distinct values", () => {
    const { path, store, db, hub, others } = seeded(40);
    const second = open(path);
    others.forEach((other, index) =>
      link(index % 2 === 0 ? store : second, index % 3 === 0 ? other : hub, index % 3 === 0 ? hub : other),
    );
    const values = stamps(db).map((row) => row.walk_seq);
    expect(new Set(values).size).toBe(others.length);
    expect(walk(store, hub, 7).sort()).toEqual([...others].sort());
    expect(counter(db)).toBeGreaterThanOrEqual(Math.max(...values));
  });

  it("refuses a cursor after a real restore, and gives a new link a value above every restored one", () => {
    const { directory, path, store, hub, others } = seeded(3);
    for (const other of others) link(store, hub, other);
    const first = store.listSessionLinks({ sessionId: hub, limit: 1 });
    if (first.outcome !== "session_links_page" || !("nextCursor" in first.completeness))
      throw new Error("Expected a cursor.");
    const exported = join(directory, "export.sqlite");
    store.exportTo(exported);
    stores.splice(stores.indexOf(store), 1);
    store.close();
    restoreDatabase({
      source: exported,
      databasePath: path,
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
    });

    const restored = open(path);
    expect(restored.listSessionLinks({ sessionId: hub, cursor: first.completeness.nextCursor })).toEqual({
      outcome: "invalid_cursor",
      reason: "other_database",
    });
    const db = handle(restored);
    expectStampInvariant(db, "after a restore");
    const highest = Math.max(...stamps(db).map((row) => row.walk_seq));
    expect(counter(db)).toBeGreaterThanOrEqual(highest);
    link(restored, others[0]!, others[1]!);
    expect(stamps(db).at(-1)!.walk_seq).toBeGreaterThan(highest);
    expect(walk(restored, hub, 1)).toEqual(others);
  });
});

describe("migration 54", () => {
  it("numbers existing links in (created_at, rowid) order above the counter and moves the counter to the largest", () => {
    const { db, hub, others } = seeded(4);
    undoMigrationsAfter(db, 53);
    const insert = db.prepare(
      `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       VALUES (?, ?, ?, 'related', 'web', ?)`,
    );
    // Insert order differs from time order; the last two share a time, so rowid breaks the tie.
    insert.run("late", hub, others[0]!, "2030-01-03T00:00:00.000Z");
    insert.run("early", hub, others[1]!, "2030-01-01T00:00:00.000Z");
    insert.run("tie-first", hub, others[2]!, "2030-01-02T00:00:00.000Z");
    insert.run("tie-second", others[3]!, hub, "2030-01-02T00:00:00.000Z");
    const base = counter(db);
    db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(db);
    db.exec("COMMIT");
    expect(db.prepare("SELECT id, walk_seq FROM session_links ORDER BY walk_seq").all()).toEqual([
      { id: "early", walk_seq: base + 1 },
      { id: "tie-first", walk_seq: base + 2 },
      { id: "tie-second", walk_seq: base + 3 },
      { id: "late", walk_seq: base + 4 },
    ]);
    expect(counter(db)).toBe(base + 4);
    expect(db.prepare("SELECT COUNT(*) AS total FROM session_links WHERE walk_seq IS NULL").get()).toEqual({
      total: 0,
    });
  });
});

describe("the stamp invariant", () => {
  it("holds after every migration from schema 51, with links already recorded", () => {
    const { db, hub, others } = seeded(3);
    undoMigrationsAfter(db, 51);
    const insert = db.prepare(
      `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       VALUES (?, ?, ?, 'related', 'web', ?)`,
    );
    others.forEach((other, index) => insert.run(`old-${index}`, hub, other, `2030-01-0${index + 1}T00:00:00.000Z`));
    const versions = Array.from({ length: LATEST_SCHEMA_VERSION }, (_, index) => index + 1).filter(
      (version) => schemaMigrationSql(version) !== undefined,
    );
    const mark = db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'held back', '')");
    const unmark = db.prepare("DELETE FROM schema_migrations WHERE version = ? AND name = 'held back'");
    let stepped = 0;
    for (;;) {
      const applied = new Set(getAppliedSchemaVersions(db));
      const pending = versions.filter((version) => !applied.has(version));
      if (pending.length === 0) break;
      // Apply exactly the next migration: the later ones are marked applied for this one call.
      const later = pending.slice(1);
      for (const version of later) mark.run(version);
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db);
      db.exec("COMMIT");
      for (const version of later) unmark.run(version);
      stepped += 1;
      expectStampInvariant(db, `after migration ${pending[0]}`);
    }
    expect(stepped).toBeGreaterThanOrEqual(LATEST_SCHEMA_VERSION - 51);
  });

  it("gives a link an import adds a value above every existing one, and leaves no row without one", () => {
    const here = seeded(2);
    link(here.store, here.hub, here.others[0]!);
    link(here.store, here.hub, here.others[1]!);
    const there = seeded(2, "there-");
    link(there.store, there.hub, there.others[0]!);
    link(there.store, there.others[1]!, there.hub);
    const highest = Math.max(...stamps(here.db).map((row) => row.walk_seq));
    const before = new Set(stamps(here.db).map((row) => row.id));
    const result = here.store.importProjectData({ bundle: there.store.exportProjectData({ type: "all" }) });
    expect(result.additions.session_links).toBe(2);
    const added = stamps(here.db).filter((row) => !before.has(row.id));
    expect(added).toHaveLength(2);
    for (const row of added) expect(row.walk_seq).toBeGreaterThan(highest);
    expectStampInvariant(here.db, "after an import");
  });
});
