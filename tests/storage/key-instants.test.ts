import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { repairKeyInstants } from "../../packages/storage/src/database-maintenance.js";
import { DatabaseInitializationError } from "../../packages/storage/src/database-initialization.js";
import { applySchemaMigrations, getAppliedSchemaVersions } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

// Key times have one contract on every path (review-r6.md, r6b): the upgrade of migration 55 and import both store
// `parseInstant`'s value; an upgrade meeting a text no product writer produced stops before changing anything, names
// every such row, and `db:repair-instants` sets each one on the database as it is (schema 54).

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

const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

/** A disk database with Sessions completed at `times` and one Knowledge record per Session, at the latest schema. */
function seeded(times: readonly string[]) {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-key-instants-"));
  directories.push(directory);
  const root = join(directory, "workspace");
  mkdirSync(root);
  const path = join(directory, "work-intelligence.sqlite");
  const store = open(path);
  const project = store.addProject("Instants", root);
  store.updateProject(project.id, { status: "tracked" });
  const sessions = times.map((completedAt, index) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `session-${index}`,
      title: `Session ${index}`,
      summary: `Fictional summary ${index}.`,
      completedAt,
      changedFiles: [],
      verification: { status: "passed" },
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
  return { directory, path, store, db: handle(store), sessions, knowledge };
}

function upgrade(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    applySchemaMigrations(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

const keyTimes = (db: DatabaseSync) => ({
  sessions: db.prepare("SELECT id, completed_at, started_at FROM sessions ORDER BY id").all(),
  knowledge: db.prepare("SELECT id, created_at, updated_at FROM knowledge ORDER BY id").all(),
});

/** The order of each display list's time over the whole table (ties, broken by arrival in a list, are put in ID order). */
const keyOrders = (db: DatabaseSync) =>
  ["sessions:completed_at", "sessions:started_at", "knowledge:created_at", "knowledge:updated_at"].map((key) => {
    const [table, column] = key.split(":");
    return db.prepare(`SELECT id FROM ${table} ORDER BY ${column} DESC, id`).all();
  });

describe("key times: one value by upgrade and by import (B4)", () => {
  it("upgrades in place and imports into a new database to equal values, orders and re-export", () => {
    // Distinct instants, so each list's order is the order of its times alone.
    const times = [
      "2026-01-01T00:00:00.000Z",
      "2026-01-02T00:00:00.000Z",
      "2026-01-03T00:00:00.000Z",
      "2026-01-04T00:00:00.000Z",
      "2026-01-05T00:00:00.000Z",
    ];
    const here = seeded(times);
    // The legacy values of the data set: a year 0000 value, the year -1 form 1.7 stored for local year 0000 with a
    // positive offset, four fraction digits, an offset and a time without seconds (as an older import let in).
    const legacy = [
      "0000-06-01T00:00:00.000Z",
      "-000001-12-31T23:00:00.000Z",
      "2026-01-01T00:00:00.1239Z",
      "2026-03-01T17:00:00+08:00",
      "2026-04-01T16:00+08:00",
    ];
    const bundle = here.store.exportProjectData({ type: "all" });
    const bySession = new Map(here.sessions.map((id, index) => [id, legacy[index]!]));
    const byKnowledge = new Map(here.knowledge.map((id, index) => [id, legacy[(index + 2) % legacy.length]!]));
    for (const row of bundle.tables.sessions) row.completed_at = bySession.get(String(row.id))!;
    for (const row of bundle.tables.knowledge) row.created_at = row.updated_at = byKnowledge.get(String(row.id))!;

    undoMigrationsAfter(here.db, 54);
    const setSession = here.db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?");
    for (const [id, value] of bySession) setSession.run(value, id);
    const setKnowledge = here.db.prepare("UPDATE knowledge SET created_at = ?, updated_at = ? WHERE id = ?");
    for (const [id, value] of byKnowledge) setKnowledge.run(value, value, id);
    upgrade(here.db);

    const there = open(join(here.directory, "imported.sqlite"));
    there.importProjectData({ bundle });

    expect(keyTimes(handle(there))).toEqual(keyTimes(here.db));
    expect(
      keyTimes(here.db)
        .sessions.map((row) => (row as { completed_at: string }).completed_at)
        .sort(),
    ).toEqual([
      "0000-01-01T00:00:00.000Z",
      "0000-06-01T00:00:00.000Z",
      "2026-01-01T00:00:00.123Z",
      "2026-03-01T09:00:00.000Z",
      "2026-04-01T08:00:00.000Z",
    ]);
    expect(keyOrders(handle(there))).toEqual(keyOrders(here.db));
    const listed = (store: WorkIntelligenceStore) => store.listSessionsPage({ pageSize: 100 }).items.map((s) => s.id);
    expect(listed(there)).toEqual(listed(here.store));
    // An imported project starts paused (an import rule of its own); every other exported value is equal.
    const reExport = (store: WorkIntelligenceStore) => {
      const { tables } = store.exportProjectData({ type: "all" });
      return { ...tables, projects: tables.projects.map(({ status: _status, ...project }) => project) };
    };
    expect(reExport(there)).toEqual(reExport(here.store));
  });
});

describe("an upgrade meeting a key time no writer produced (B3, decision L4)", () => {
  it("upgrades a schema 54 database holding only year 0000 values and the year -1 form without stopping", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    undoMigrationsAfter(here.db, 54);
    here.db
      .prepare("UPDATE sessions SET completed_at = ? WHERE id = ?")
      .run("0000-01-01T00:00:00.000Z", here.sessions[0]!);
    here.db
      .prepare("UPDATE sessions SET completed_at = ? WHERE id = ?")
      .run("-000001-12-31T23:00:00.000Z", here.sessions[1]!);
    upgrade(here.db);
    expect(here.db.prepare("SELECT DISTINCT completed_at FROM sessions").all()).toEqual([
      { completed_at: "0000-01-01T00:00:00.000Z" },
    ]);
    // A page that ends on such a row writes its cursor, and the next page continues from it.
    const first = here.store.listSessionsByCursor({}, { limit: 1 });
    if (first.outcome !== "sessions" || !("nextCursor" in first.completeness)) throw new Error("Expected a cursor.");
    const next = here.store.listSessionsByCursor({}, { limit: 1, cursor: first.completeness.nextCursor });
    if (next.outcome !== "sessions") throw new Error(`Got ${next.outcome}.`);
    expect([...first.items, ...next.items].map((item) => item.id).sort()).toEqual([...here.sessions].sort());
  });

  it("stops before changing anything, names every row, and runs after db:repair-instants sets each one", () => {
    const here = seeded(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
    undoMigrationsAfter(here.db, 54);
    here.db.prepare("UPDATE sessions SET completed_at = 'last tuesday' WHERE id = ?").run(here.sessions[0]!);
    here.db.prepare("UPDATE knowledge SET updated_at = '2026-01-01T00:00:00' WHERE id = ?").run(here.knowledge[1]!);
    const before = here.db.prepare("SELECT * FROM sessions ORDER BY id").all();
    stores.splice(stores.indexOf(here.store), 1);
    here.store.close();

    let refused: unknown;
    try {
      open(here.path);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(DatabaseInitializationError);
    expect((refused as DatabaseInitializationError).code).toBe("DATABASE_UNREADABLE_KEY_TIMES");
    const message = (refused as Error).message;
    expect(message).toContain(`sessions ${here.sessions[0]} completed_at: "last tuesday"`);
    expect(message).toContain(`knowledge ${here.knowledge[1]} updated_at: "2026-01-01T00:00:00"`);
    expect(message).toMatch(/db:repair-instants/);

    const listed = repairKeyInstants({ databasePath: here.path });
    expect(listed.remaining.map((row) => [row.table, row.id, row.column])).toEqual([
      ["sessions", here.sessions[0], "completed_at"],
      ["knowledge", here.knowledge[1], "updated_at"],
    ]);
    // Nothing changed: still schema 54, the same rows.
    const peek = new DatabaseSync(here.path);
    expect(getAppliedSchemaVersions(peek)).not.toContain(55);
    expect(peek.prepare("SELECT * FROM sessions ORDER BY id").all()).toEqual(before);
    peek.close();

    // Only a named row can be set, and only to a time.
    expect(() =>
      repairKeyInstants({
        databasePath: here.path,
        repair: { table: "sessions", id: here.sessions[1]!, column: "completed_at", value: "2026-01-01T00:00:00Z" },
      }),
    ).toThrow(/不是升級無法讀取的時間/);
    expect(() =>
      repairKeyInstants({
        databasePath: here.path,
        repair: { table: "sessions", id: here.sessions[0]!, column: "completed_at", value: "next week" },
      }),
    ).toThrow(/不是帶 UTC 時差/);

    const repaired = repairKeyInstants({
      databasePath: here.path,
      repair: { table: "sessions", id: here.sessions[0]!, column: "completed_at", value: "2025-12-30T09:00:00+08:00" },
    });
    expect(repaired.stored).toBe("2025-12-30T01:00:00.000Z");
    expect(repaired.backupFileName).toEqual(expect.any(String));
    expect(repaired.remaining).toHaveLength(1);
    expect(
      repairKeyInstants({
        databasePath: here.path,
        repair: {
          table: "knowledge",
          id: here.knowledge[1]!,
          column: "updated_at",
          value: "2026-01-01T00:00:00+08:00",
        },
      }).remaining,
    ).toEqual([]);

    const upgraded = open(here.path);
    expect(keyTimes(handle(upgraded)).sessions).toContainEqual(
      expect.objectContaining({ id: here.sessions[0], completed_at: "2025-12-30T01:00:00.000Z" }),
    );
    expect(keyTimes(handle(upgraded)).knowledge).toContainEqual(
      expect.objectContaining({ id: here.knowledge[1], updated_at: "2025-12-31T16:00:00.000Z" }),
    );
    // A database that ran migration 55 has nothing to repair.
    stores.splice(stores.indexOf(upgraded), 1);
    upgraded.close();
    expect(repairKeyInstants({ databasePath: here.path })).toEqual({ remaining: [] });
  });
});
