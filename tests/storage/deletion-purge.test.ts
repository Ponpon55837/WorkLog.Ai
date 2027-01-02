import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { maintainDatabase } from "../../packages/storage/src/database-maintenance.js";
import { PROJECTIONS, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { clearDerived } from "../../packages/storage/src/projector/derived-tables.js";
import { finishDeletion } from "../../packages/storage/src/projector/maintenance.js";
import { owesPurge, resetProjection, runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { SEARCH } from "../../packages/storage/src/projector/search.js";
import { SESSION_TEXT } from "../../packages/storage/src/projector/session-text.js";
import { SWEEP_IDLE_MS } from "../../packages/storage/src/projector/sweep.js";
import { buildProjections } from "../helpers/build-projections.js";
import { randomFrom } from "../helpers/random-text.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * What a permanent deletion owes the full-text indexes, done in slices after it commits (#659). A deleted Session's text
 * holds a word whose characters no other record has, so its trigrams share no prefix with another term and stand whole in
 * the blocks of the index; a query cannot be the measure, since it passes over a row that is only marked as deleted.
 */

const FIRST = "곐곑곒";
const SECOND = "틁틂틃";
const INDEXED = [SEARCH, SESSION_TEXT];
const BOTH = ["search_fts", "session_text_fts"];

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function open(directory: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(join(directory, "work-intelligence.sqlite"), {
    backup: { directory: join(directory, "backups") },
  });
  stores.push(store);
  return store;
}

/** Two voided Sessions with a word of their own among others whose index takes many merge steps, everything indexed. */
function fixture() {
  const directory = makeTemporaryDirectory("wi-deletion-purge-");
  directories.push(directory);
  const store = open(directory);
  const root = join(directory, "root");
  mkdirSync(root);
  store.updateProject(store.addProject("Orchard", root).id, { status: "tracked" });
  const next = randomFrom(7);
  const text = () => Array.from({ length: 20_000 }, () => String.fromCharCode(0x4e00 + next(8_000))).join("");
  let serial = 0;
  const finalize = (title: string) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s${(serial += 1)}`,
      title,
      summary: text(),
      changedFiles: ["src/fixture.ts"],
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    buildProjections(store);
    return result.session.id;
  };
  for (let i = 0; i < 12; i += 1) finalize(`Kept ${i}`);
  const [first, second] = [FIRST, SECOND].map((word) => finalize(`Doomed ${word}`)) as [string, string];
  for (const sessionId of [first, second]) store.setSessionVoid({ sessionId, voided: true, reason: "Synthetic." });
  buildProjections(store);
  return { directory, store, db: store.databaseHandle, first, second, finalize };
}

/** Which of the full-text indexes have a block that holds the first two characters of `word`: one cuts words in pairs. */
function indexesWith(db: DatabaseSync, word: string): string[] {
  return BOTH.filter((table) =>
    db.prepare(`SELECT 1 FROM ${table}_data WHERE instr(block, CAST(? AS BLOB)) > 0`).get(word.slice(0, 2)),
  );
}

function inFile(path: string, word: string): boolean {
  return [path, `${path}-wal`].some((file) => existsSync(file) && readFileSync(file).includes(Buffer.from(word)));
}

const owed = (db: DatabaseSync) => PROJECTIONS.filter((projection) => owesPurge(db, projection)).length;

/** The merges fail after `count` of them, as on a full disk: what a process that ends there leaves, but for the answer. */
function mergesFailAfter(count: number): { mockRestore(): void } {
  const prepare = DatabaseSync.prototype.prepare;
  let left = count;
  return vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql) {
    if (sql.includes("'merge'") && (left -= 1) < 0) throw new Error("database or disk is full");
    return prepare.call(this, sql);
  });
}

/** One merge step of each index that owes one. */
function oneStepEach(db: DatabaseSync): void {
  for (const projection of INDEXED) runProjectionSlice(db, projection, "purge", { maxEntities: 1, budgetMs: 0 });
}

/** A deletion whose merges all fail: everything it owes is left. */
function owedAfterDeleting(store: WorkIntelligenceStore, sessionId: string): void {
  const failing = mergesFailAfter(0);
  expect(store.deleteSession(sessionId)).toMatchObject({ fileRewritten: false });
  failing.mockRestore();
}

describe("what a permanent deletion owes the full-text indexes", () => {
  it("is done when the deletion answers that the file was rewritten", () => {
    const { store, db, first } = fixture();
    expect(indexesWith(db, FIRST)).toEqual(BOTH);
    expect(store.deleteSession(first)).toMatchObject({ fileRewritten: true });
    expect(owed(db)).toBe(0);
    expect(indexesWith(db, FIRST)).toEqual([]);
    // The other voided Session was marked as deleted before, by a write that owes nothing.
    expect(inFile(store.databasePath, FIRST)).toBe(false);
  });

  it("stays owed when a merge fails, with no VACUUM, and the next call finishes it", () => {
    const { store, db, first } = fixture();
    const vacuums: string[] = [];
    const exec = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (sql === "VACUUM") vacuums.push(sql);
      return exec.call(this, sql);
    });
    const failing = mergesFailAfter(0);
    expect(store.deleteSession(first)).toMatchObject({ outcome: "session_deleted", fileRewritten: false });
    failing.mockRestore();
    expect([owed(db), vacuums.length]).toEqual([2, 0]);
    expect(indexesWith(db, FIRST)).toEqual(BOTH);
    expect(finishDeletion(db, PROJECTIONS)).toBe(true);
    expect([owed(db), vacuums.length, indexesWith(db, FIRST)]).toEqual([0, 1, []]);
  });

  it.each(["{", "7", '["a"]', ""])("is paid by a new build where nobody can read what is owed: %s", (text) => {
    const { store, db, first } = fixture();
    owedAfterDeleting(store, first);
    const documents = () => db.prepare("SELECT COUNT(*) AS n FROM search_documents").get()!.n;
    const indexed = documents();
    expect(indexed).toBeGreaterThan(0);
    db.prepare("UPDATE projection_state SET owed_segments = ? WHERE owed_segments IS NOT NULL").run(text);
    expect(finishDeletion(db, PROJECTIONS)).toBe(true);
    expect([owed(db), indexesWith(db, FIRST), inFile(store.databasePath, FIRST)]).toEqual([0, [], false]);
    buildProjections(store);
    expect(documents()).toBe(indexed);
  });

  it("half done when the process ends, is finished by the sweep of the next one", () => {
    const { directory, store, db, first } = fixture();
    const failing = mergesFailAfter(1);
    expect(store.deleteSession(first)).toMatchObject({ fileRewritten: false });
    failing.mockRestore();
    oneStepEach(db);
    expect(owed(db)).toBe(2);
    stores.splice(stores.indexOf(store), 1);
    store.close();

    const later = open(directory);
    vi.useFakeTimers();
    later.startProjectionSweep();
    for (let looks = 0; looks < 20 && owed(later.databaseHandle) > 0; looks += 1) vi.advanceTimersByTime(SWEEP_IDLE_MS);
    expect(owed(later.databaseHandle)).toBe(0);
    expect(indexesWith(later.databaseHandle, FIRST)).toEqual([]);
  });

  it("half done when another deletion commits, is finished with it", () => {
    const { store, db, first, second, finalize } = fixture();
    const failing = mergesFailAfter(0);
    expect(store.deleteSession(first)).toMatchObject({ fileRewritten: false });
    failing.mockRestore();
    oneStepEach(db);
    // An ordinary write between two slices, which adds a segment the merge in progress does not take.
    finalize("Between");
    expect(owed(db)).toBe(2);
    expect(store.deleteSession(second)).toMatchObject({ fileRewritten: true });
    expect([owed(db), indexesWith(db, FIRST), indexesWith(db, SECOND)]).toEqual([0, [], []]);
    expect(inFile(store.databasePath, FIRST) || inFile(store.databasePath, SECOND)).toBe(false);
  });

  it("goes into no backup made meanwhile", () => {
    const { directory, store, first } = fixture();
    const failing = mergesFailAfter(0);
    expect(store.deleteSession(first)).toMatchObject({ fileRewritten: false });
    failing.mockRestore();
    const backup = store.createBackup();
    if (!("created" in backup)) throw new Error("Expected a backup");
    const file = join(directory, "backups", backup.created.fileName);
    expect(inFile(file, FIRST)).toBe(false);
    // Still the single file, in rollback-journal mode, that a backup is known by.
    expect([...readFileSync(file).subarray(18, 20)]).toEqual([1, 1]);
    expect(owed(store.databaseHandle)).toBe(2);
  });

  it("goes into no backup of an upgrade, whose every attempt uses the same one", () => {
    const { directory, store, db, first } = fixture();
    owedAfterDeleting(store, first);
    const { databasePath } = store;
    db.exec("DROP TABLE knowledge_applies; DELETE FROM schema_migrations WHERE version = 80");
    stores.splice(stores.indexOf(store), 1);
    store.close();
    const backups = join(directory, "backups");
    const kept = () => readdirSync(backups).filter((name) => name.includes("-pre-migration-"));
    // The first statement after the backup.
    const exec = DatabaseSync.prototype.exec;
    const failing = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (sql.includes("CREATE TABLE IF NOT EXISTS sessions")) throw new Error("injected migration failure");
      return exec.call(this, sql);
    });
    expect(() => open(directory)).toThrow(expect.objectContaining({ code: "DATABASE_MIGRATION_FAILED" }));
    const made = kept();
    expect(made).toHaveLength(1);
    expect(inFile(join(backups, made[0]!), FIRST)).toBe(false);
    // The database still owes what its backup was cleared of.
    expect(inFile(databasePath, FIRST)).toBe(true);
    expect(() => open(directory)).toThrow(expect.objectContaining({ code: "DATABASE_MIGRATION_FAILED" }));
    expect(kept()).toEqual(made);
    failing.mockRestore();

    const upgraded = open(directory);
    expect(kept()).toEqual(made);
    expect(owed(upgraded.databaseHandle)).toBe(2);
  });

  it.each([
    ["this build", 0],
    ["an older build", -1],
    ["a newer build", 1],
  ])("is done by the maintenance of the database, whoever keeps the first index: %s", (_, versions) => {
    const { directory, store, db, first } = fixture();
    owedAfterDeleting(store, first);
    db.prepare("UPDATE projection_state SET version = version + ? WHERE name = 'search'").run(versions);
    const { databasePath } = store;
    stores.splice(stores.indexOf(store), 1);
    store.close();
    expect(inFile(databasePath, FIRST)).toBe(true);
    maintainDatabase({ databasePath, backup: { directory: join(directory, "backups") } });
    expect(inFile(databasePath, FIRST)).toBe(false);
  });

  it("is done by the deletion of a Knowledge page, which owes nothing itself", () => {
    const { directory, store, db, first } = fixture();
    owedAfterDeleting(store, first);
    const page = store.requestKnowledgePageUpdate({
      projectRoot: join(directory, "root"),
      slug: "pears",
      title: "Pears",
      question: "Which pears?",
    });
    if (page.outcome !== "knowledge_page_update_requested") throw new Error(page.outcome);
    expect(store.deleteKnowledgePage(page.page.id)).toMatchObject({ fileRewritten: true });
    expect(owed(db)).toBe(0);
    expect(inFile(store.databasePath, FIRST)).toBe(false);
  });

  it("leaves every merge to the slices, however many Sessions go at once", () => {
    const directory = makeTemporaryDirectory("wi-deletion-purge-");
    directories.push(directory);
    const store = open(directory);
    const db = store.databaseHandle;
    const add = (name: string, count: number) => {
      const root = join(directory, name);
      mkdirSync(root);
      const project = store.addProject(name, root);
      store.updateProject(project.id, { status: "tracked" });
      for (let i = 0; i < count; i += 1) {
        const made = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `${name}${i}`,
          title: `${name} ${i}`,
          summary: "s",
        });
        if (made.outcome !== "finalized") throw new Error(made.outcome);
        // Each index gets a segment per twenty Sessions: from four on, a COMMIT may merge them.
        if (i % 20 === 19) buildProjections(store);
      }
      return project;
    };
    add("kept", 60);
    const doomed = add("doomed", 120);
    const segments = () =>
      BOTH.map((table) =>
        db
          .prepare(`SELECT DISTINCT segid FROM ${table}_idx ORDER BY 1`)
          .all()
          .map((row) => row.segid),
      );
    const before = segments();
    const failing = mergesFailAfter(0);
    expect(store.deleteProject(doomed.id, doomed.name)).toMatchObject({ fileRewritten: false });
    failing.mockRestore();
    expect(segments()).toEqual(before);
    // The ordinary writes merge again.
    for (const table of BOTH) {
      expect(db.prepare(`SELECT v FROM ${table}_config WHERE k = 'automerge'`).get()?.v ?? 4).toBe(4);
    }
  });

  it("is zeroed in the file when the index is reset instead, with no VACUUM to follow", () => {
    const { store, db, first } = fixture();
    const failing = mergesFailAfter(0);
    expect(store.deleteSession(first)).toMatchObject({ fileRewritten: false });
    failing.mockRestore();
    expect(inFile(store.databasePath, FIRST)).toBe(true);
    db.exec("BEGIN IMMEDIATE");
    for (const projection of INDEXED) resetProjection(db, projection);
    db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
    expect(owed(db)).toBe(0);
    expect(inFile(store.databasePath, FIRST)).toBe(false);
  });

  it("is zeroed in the file when everything derived is cleared, with no VACUUM to follow", () => {
    const { store, db, first } = fixture();
    owedAfterDeleting(store, first);
    db.exec("BEGIN IMMEDIATE");
    clearDerived(db);
    db.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
    expect(inFile(store.databasePath, FIRST)).toBe(false);
  });

  it("is zeroed in the file by a deletion that resets an older index, though the rewrite fails", () => {
    const { store, db, first } = fixture();
    db.prepare("UPDATE projection_state SET version = version - 1").run();
    const exec = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (sql === "VACUUM") throw new Error("database or disk is full");
      return exec.call(this, sql);
    });
    expect(store.deleteSession(first)).toMatchObject({ outcome: "session_deleted", fileRewritten: false });
    expect(inFile(store.databasePath, FIRST)).toBe(false);
  });

  it("ends without an answer of success at a projection a newer build has taken over", () => {
    const { store, db, first } = fixture();
    const failing = mergesFailAfter(0);
    store.deleteSession(first);
    failing.mockRestore();
    db.prepare("UPDATE projection_state SET version = version + 1 WHERE name = 'search'").run();
    expect(finishDeletion(db, PROJECTIONS)).toBe(false);
  });

  it("empties the WAL once a writer that was in the way has gone, and gives up on a reader that stays", () => {
    const { store, first, second } = fixture();
    const prepare = DatabaseSync.prototype.prepare;
    let answers: number[] = [];
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql) {
      const statement = prepare.call(this, sql);
      if (sql === "PRAGMA wal_checkpoint(TRUNCATE)" && answers.length > 0) {
        const busy = answers.shift()!;
        if (busy) return prepare.call(this, "SELECT 1 AS busy");
      }
      return statement;
    });
    // Before the VACUUM, after it, and once more.
    answers = [0, 1, 0];
    expect(store.deleteSession(first)).toMatchObject({ fileRewritten: true });
    answers = Array<number>(1_000).fill(1);
    expect(store.deleteSession(second)).toMatchObject({ fileRewritten: false });
  });
});
