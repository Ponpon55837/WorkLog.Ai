import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { databaseName } from "../../packages/shared/src/database-path.js";
import {
  initializeWorkIntelligenceDatabase,
  restoreDatabase,
  WorkIntelligenceStore,
} from "../../packages/storage/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import {
  fullTextRowCount,
  keepsRowCount,
  mergeFtsStep,
  runFtsWrite,
  withFtsWrites,
} from "../../packages/storage/src/sqlite-fts.js";
import { runImmediateTransaction, runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { indexSearch, rebuildSearch } from "../helpers/build-projections.js";

/*
 * The number of rows FTS5 keeps for itself is the number of rows there are, after everything that changes the index.
 */

const KEPT = "SELECT block FROM search_fts_data WHERE id = 1";
const COUNTED = "SELECT COUNT(*) AS rows FROM search_fts_docsize";
const UPGRADE_SAMPLE = resolve(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "wi-row-count-"));
  directories.push(directory);
  return directory;
}

function open(path = join(temporaryDirectory(), "work-intelligence.sqlite")) {
  const store = new WorkIntelligenceStore(path, { backup: { directory: join(temporaryDirectory(), "backups") } });
  stores.push(store);
  return { store, db: store.databaseHandle, path };
}

function track(store: WorkIntelligenceStore, name: string) {
  const root = join(temporaryDirectory(), name);
  mkdirSync(root);
  const { id } = store.addProject(name, root);
  store.updateProject(id, { status: "tracked" });
  return { id, root, name };
}

function finalize(store: WorkIntelligenceStore, projectRoot: string, count: number): void {
  for (let index = 0; index < count; index += 1) {
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `${projectRoot}-${index}`,
      title: `Alpha 茶葉 ${index}`,
      summary: "Synthetic summary.",
    } as never);
    expect(result.outcome).toBe("finalized");
  }
}

function filled(sessions = 30) {
  const made = open();
  const project = track(made.store, "orchard");
  finalize(made.store, project.root, sessions);
  indexSearch(made.db);
  return { ...made, project };
}

/** The table's row count, and which of the two ways gave it. */
function counted(db: DatabaseSync, table = "search_fts") {
  const { value, totals } = withReadProbe(db, () => fullTextRowCount(db, table));
  return { rows: value, read: [...totals.bySql.keys()] };
}

const inTables = (db: DatabaseSync) => (db.prepare(COUNTED).get() as { rows: number }).rows;

function expectKept(db: DatabaseSync): number {
  const rows = inTables(db);
  expect(counted(db)).toEqual({ rows, read: [KEPT] });
  expect(runReadTransaction(db, () => counted(db))).toEqual({ rows, read: [KEPT] });
  return rows;
}

/** Writes the averages record, which SQLite lets no one do while the connection is defensive. */
function plant(db: DatabaseSync, hex: string): void {
  db.enableDefensive(false);
  db.prepare("UPDATE search_fts_data SET block = unhex(?) WHERE id = 1").run(hex);
}

describe("the row count FTS5 keeps", () => {
  it("is right with no row, with one, and when the last one has gone", () => {
    const { store, db } = open();
    expect(expectKept(db)).toBe(0);
    const project = track(store, "orchard");
    finalize(store, project.root, 1);
    indexSearch(db);
    expect(expectKept(db)).toBeGreaterThan(0);
    withFtsWrites(db, () => {
      const remove = db.prepare("DELETE FROM search_fts WHERE rowid = ?");
      for (const { id } of db.prepare("SELECT id FROM search_fts_docsize").all()) runFtsWrite(remove, id!);
    });
    expect(expectKept(db)).toBe(0);

    withFtsWrites(db, () => {
      const insert = db.prepare("INSERT INTO search_fts (rowid, tokens) VALUES (?, ?)");
      runFtsWrite(insert, 7, "alpha");
    });
    expect(expectKept(db)).toBe(1);
  });

  it("is right after deletions, a merge, an optimize and a rebuild", () => {
    const { store, db, project } = filled();
    const kept = track(store, "kept");
    finalize(store, kept.root, 3);
    indexSearch(db);
    const before = expectKept(db);
    expect(store.deleteProject(project.id, project.name)).toMatchObject({ outcome: "project_deleted" });
    indexSearch(db);
    const after = expectKept(db);
    expect(after).toBeGreaterThan(0);
    expect(after).toBeLessThan(before);
    while (mergeFtsStep(db, "search_fts"));
    expect(expectKept(db)).toBe(after);
    withFtsWrites(db, () => db.exec("INSERT INTO search_fts(search_fts) VALUES ('optimize')"));
    expect(expectKept(db)).toBe(after);
    rebuildSearch(db);
    expect(expectKept(db)).toBe(after);
    db.exec("VACUUM");
    expect(expectKept(db)).toBe(after);
  });

  it("is right after an import and in a restored database", () => {
    const { store, db } = filled();
    const rows = expectKept(db);
    const target = open();
    const bundle = store.exportProjectData({ type: "all" });
    expect(target.store.importProjectData({ bundle, remap: [] } as never)).toMatchObject({
      outcome: "project_data_imported",
    });
    indexSearch(target.db);
    expect(expectKept(target.db)).toBe(rows);

    const source = join(temporaryDirectory(), "export.sqlite");
    store.exportTo(source);
    const databasePath = join(temporaryDirectory(), "work-intelligence.sqlite");
    new WorkIntelligenceStore(databasePath).close();
    restoreDatabase({
      source,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      remap: [],
      initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
    });
    const restored = open(databasePath);
    expectKept(restored.db);
    indexSearch(restored.db);
    expect(expectKept(restored.db)).toBe(rows);
  });

  it("is right in a database upgraded from an old version", () => {
    const path = join(temporaryDirectory(), "work-intelligence.sqlite");
    copyFileSync(UPGRADE_SAMPLE, path);
    const { db } = open(path);
    expectKept(db);
    indexSearch(db);
    expect(expectKept(db)).toBeGreaterThan(0);
  });

  it("is not read by a connection that is writing, which counts the rows", () => {
    const { db, path } = filled();
    const before = expectKept(db);
    const reader = new DatabaseSync(path, { readOnly: true });
    try {
      runImmediateTransaction(db, () => {
        withFtsWrites(db, () => runFtsWrite(db.prepare("INSERT INTO search_fts (rowid, tokens) VALUES (7, 'alpha')")));
        expect(counted(db)).toEqual({ rows: before + 1, read: [COUNTED] });
        expect(runReadTransaction(db, () => counted(db))).toEqual({ rows: before + 1, read: [COUNTED] });
        expect(counted(reader)).toEqual({ rows: before, read: [KEPT] });
      });
    } finally {
      reader.close();
    }
    expect(expectKept(db)).toBe(before + 1);
  });

  it("is read by a table's number of columns", () => {
    const { db } = open();
    db.exec("CREATE VIRTUAL TABLE two_fts USING fts5(a, b, content = '', contentless_delete = 1)");
    const insert = db.prepare("INSERT INTO two_fts (rowid, a, b) VALUES (?, 'alpha beta', 'gamma')");
    for (let id = 1; id <= 200; id += 1) insert.run(id);
    expect(fullTextRowCount(db, "two_fts", 2)).toBe(200);
    expect(fullTextRowCount(db, "two_fts")).toBe(200);
    db.prepare("DELETE FROM two_fts WHERE rowid > 150").run();
    expect(fullTextRowCount(db, "two_fts", 2)).toBe(150);
  });

  it.each([
    ["ends inside a number", "8105" + "81"],
    ["holds one number", "05"],
    ["holds three numbers", "050607"],
    ["holds a number past the exact ones", "ffffffffffffffff7f" + "05"],
  ])("is counted when the record %s", (_name, hex) => {
    const { db } = filled(3);
    const rows = expectKept(db);
    plant(db, hex);
    expect(counted(db)).toEqual({ rows, read: [KEPT, COUNTED] });
  });

  it("is believed only under an SQLite that counts deletions", () => {
    const versions = ["3.47.2", "3.53.3", "3.54.0", "3.54.1", "4.0.0", "", undefined, "unknown"];
    expect(versions.map(keepsRowCount)).toEqual([false, false, true, true, true, false, false, false]);
    expect(keepsRowCount(process.versions.sqlite)).toBe(true);

    const { db } = filled(3);
    const rows = expectKept(db);
    const versionsHere = Object.getOwnPropertyDescriptor(process, "versions")!;
    Object.defineProperty(process, "versions", { ...versionsHere, value: { ...process.versions, sqlite: "3.53.3" } });
    try {
      expect(counted(db)).toEqual({ rows, read: [COUNTED] });
    } finally {
      Object.defineProperty(process, "versions", versionsHere);
    }
  });

  it("is counted when there is no record", () => {
    const { db } = filled(3);
    const rows = expectKept(db);
    db.enableDefensive(false);
    db.exec("DELETE FROM search_fts_data WHERE id = 1");
    expect(counted(db)).toEqual({ rows, read: [KEPT, COUNTED] });
  });
});
