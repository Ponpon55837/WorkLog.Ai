import { rmSync, statSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { emptyDerivedTables, runFtsWrite, withFtsWrites } from "../../packages/storage/src/sqlite-fts.js";
import { withoutBusyWait } from "../../packages/storage/src/sqlite-transaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const MAX_SAFE_ROWID = "9007199254740991";
const FILLER_ROWS = 20_000;
const FILLER_ROWID_START = 1_000_000;
const tempDirs: string[] = [];

afterEach(() => {
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const directory = makeTemporaryDirectory("work-intelligence-fts-test-");
  tempDirs.push(directory);
  return directory;
}

/** Fills the FTS index so later deletes land in a merged segment and write tombstone pages. */
function fillFts(db: DatabaseSync, table: string, start: number): void {
  const insert = db.prepare(`INSERT INTO ${table} (rowid, tokens) VALUES (?, ?)`);
  db.exec("BEGIN");
  for (let index = 0; index < FILLER_ROWS; index += 1) {
    insert.run(start + index, `orchard pear w${index} w${index % 97} w${index % 13}`);
  }
  db.exec("COMMIT");
}

function tombstoneCount(db: DatabaseSync, table: string): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM ${table}_data WHERE rowid > CAST(? AS INTEGER)`)
    .get(MAX_SAFE_ROWID) as { count: number };
  return row.count;
}

describe("FTS5 tombstone rowids", () => {
  it("re-indexes every document when many already-indexed documents are dirty at once", () => {
    const root = tempDir();
    const databasePath = join(tempDir(), "work-intelligence.sqlite");
    const store = builtBeforeReads(new WorkIntelligenceStore(databasePath));
    try {
      const project = store.addProject("Orchard", root);
      store.updateProject(project.id, { status: "tracked" });
      const sessionIds: string[] = [];
      for (let index = 0; index < 25; index += 1) {
        const finalized = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `bulk-${index}`,
          title: `Prune row ${index}`,
          summary: `Grafted pear tree ${index}.`,
          workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
          changedFiles: [],
          verification: { status: "passed" },
        });
        if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session");
        sessionIds.push(finalized.session.id);
      }
      expect(store.recall({ q: "grafted", projectRoot: root, limit: 30 })).toMatchObject({ outcome: "recall" });

      const raw = new DatabaseSync(databasePath);
      raw.exec("UPDATE sessions SET summary = replace(summary, 'Grafted', 'Budded')");
      raw.close();

      const budded = store.recall({ q: "budded", projectRoot: root, limit: 30 });
      const grafted = store.recall({ q: "grafted", projectRoot: root, limit: 30 });
      expect(budded.outcome === "recall" ? budded.hits.map((hit) => hit.id).sort() : []).toEqual(
        [...sessionIds].sort(),
      );
      expect(grafted.outcome === "recall" ? grafted.hits : ["not recall"]).toEqual([]);
      const check = new DatabaseSync(databasePath, { readOnly: true });
      check.close();
    } finally {
      store.close();
    }
  });

  it("deletes from a contentless_delete index without exposing the shadow rowid", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE VIRTUAL TABLE fts USING fts5(tokens, content = '', contentless_delete = 1)");
    db.exec("CREATE TABLE plain (id INTEGER PRIMARY KEY)");
    fillFts(db, "fts", 1);

    const remove = db.prepare("DELETE FROM fts WHERE rowid = ?");
    for (const rowid of [7, 9_000, 15_000]) {
      runFtsWrite(remove, rowid);
    }

    expect(tombstoneCount(db, "fts")).toBeGreaterThan(0);
    expect(db.prepare("DELETE FROM plain WHERE id = 1").run().changes).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS count FROM fts WHERE fts MATCH 'pear'").get()).toEqual({
      count: FILLER_ROWS - 3,
    });
    db.close();
  });

  it("leaves the connection usable when a write fails after its tombstones", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE VIRTUAL TABLE fts USING fts5(tokens, content = '', contentless_delete = 1)");
    db.exec("CREATE TABLE plain (id INTEGER PRIMARY KEY)");
    fillFts(db, "fts", 1);
    const lastRowid = () => BigInt(db.prepare("SELECT CAST(last_insert_rowid() AS TEXT) AS id").get()!.id as string);
    const remove = db.prepare("DELETE FROM fts WHERE rowid = ?");
    const failAfterTombstones = (...rowids: number[]) => {
      for (const rowid of rowids) runFtsWrite(remove, rowid);
      expect(lastRowid()).toBeGreaterThan(BigInt(MAX_SAFE_ROWID));
      throw new Error("database or disk is full");
    };
    db.exec("PRAGMA busy_timeout = 1234");

    db.exec("BEGIN");
    expect(() => withoutBusyWait(db, () => failAfterTombstones(7, 9_000))).toThrow("disk is full");
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 1234 });
    expect(() => withFtsWrites(db, () => failAfterTombstones(15_000, 16_000))).toThrow("disk is full");
    db.exec("ROLLBACK");
    expect(db.prepare("DELETE FROM plain WHERE id = 1").run().changes).toBe(0);
    db.close();
  });

  it("keeps recall and reports working after a Session reindex writes tombstone pages", () => {
    const root = tempDir();
    const databasePath = join(tempDir(), "work-intelligence.sqlite");
    const store = builtBeforeReads(new WorkIntelligenceStore(databasePath));
    try {
      const project = store.addProject("Orchard", root);
      store.updateProject(project.id, { status: "tracked" });
      const finalized = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: "fts-tombstone",
        title: "Prune branches",
        summary: "Routine maintenance.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (finalized.outcome !== "finalized") {
        throw new Error("Expected a finalized Session");
      }
      expect(store.recall({ q: "prune", projectRoot: root })).toMatchObject({ outcome: "recall" });

      const raw = new DatabaseSync(databasePath);
      fillFts(raw, "search_fts", FILLER_ROWID_START);
      raw.close();

      store.updateSessionSummary({
        sessionId: finalized.session.id,
        idempotencyKey: "fts-tombstone-summary",
        mode: "replace",
        summary: "Switched the grafting procedure.",
      });
      const recall = store.recall({ q: "grafting", projectRoot: root });
      expect(recall.outcome === "recall" ? recall.hits.map((hit) => hit.id) : []).toEqual([finalized.session.id]);
      expect(() => store.getReport({ language: "zh-TW", period: "week", date: "2026-11-07" })).not.toThrow();

      const check = new DatabaseSync(databasePath, { readOnly: true });
      expect(tombstoneCount(check, "search_fts")).toBeGreaterThan(0);
      check.close();
    } finally {
      store.close();
    }
  });
});

describe("emptying derived tables", () => {
  /** A database in WAL mode whose connection zeroes what it frees, as the product's do, with an index and a table. */
  function filled() {
    const path = join(tempDir(), "derived.sqlite");
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; PRAGMA secure_delete = ON;
      CREATE VIRTUAL TABLE some_fts USING fts5(tokens, content = '', contentless_delete = 1);
      CREATE TABLE plain (id INTEGER PRIMARY KEY, text TEXT)`);
    fillFts(db, "some_fts", 1);
    db.prepare("INSERT INTO plain (text) SELECT hex(zeroblob(200)) FROM json_each(?)").run(
      JSON.stringify(Array.from({ length: 5_000 }, (_, index) => index)),
    );
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    return { db, path };
  }

  it("does not write the pages it frees, and zeroes again afterwards", () => {
    const { db, path } = filled();
    const size = statSync(path).size;
    db.exec("BEGIN IMMEDIATE");
    emptyDerivedTables(db, ["plain", "some_fts"]);
    db.exec("COMMIT");
    expect(statSync(`${path}-wal`).size).toBeLessThan(size / 10);
    expect(db.prepare("PRAGMA secure_delete").get()).toEqual({ secure_delete: 1 });
    for (const table of ["plain", "some_fts_docsize"]) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
    db.close();
  });

  it("zeroes again after a table that cannot be emptied", () => {
    const { db } = filled();
    expect(() => emptyDerivedTables(db, ["some_fts", "missing"])).toThrow("no such table");
    expect(db.prepare("PRAGMA secure_delete").get()).toEqual({ secure_delete: 1 });
    db.close();
  });
});
