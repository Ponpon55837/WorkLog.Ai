import { once } from "node:events";
import { statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { announceLongWrite, DEFAULT_BUSY_TIMEOUT_MS } from "../../packages/storage/src/database-open.js";
import { clearFileRewriteDebt, oweFileRewrite, rewriteFile } from "../../packages/storage/src/file-rewrite.js";
import { maintainDatabase, redactDatabase, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import type { LongWriteJob } from "../helpers/long-write-worker.js";
import { finalize, type LongWriteAnswer, LongWriteWorld, MARKER } from "../helpers/long-write.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { inspectDatabase } from "../helpers/old-writer-barrier.js";
import { everyProject } from "../helpers/every-project.js";

/*
 * The rewrite a permanent deletion owes the file (#659):
 *
 *   owed <=> change_revisions.rewrite_owed_revision is not NULL
 *
 * written with the deletion, cleared after the rewrite, so a process killed anywhere leaves "not deleted" or "deleted",
 * and a file that still holds what was deleted owes its rewrite.
 */

const worlds: LongWriteWorld[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const world of worlds.splice(0)) await world.dispose();
});

/** A project to delete, whose one Session holds the marker, beside one that stays. */
function doomed() {
  const made = new LongWriteWorld();
  worlds.push(made);
  const store = made.open();
  const kept = made.project(store, "orchard");
  finalize(store, kept.root, "kept");
  const project = made.project(store, "apiary");
  const session = finalize(store, project.root, "doomed", MARKER).session.id;
  return { made, store, kept, project, session };
}

/** VACUUM fails as on a full disk, so the deletion is done and its rewrite is not. */
function withoutVacuum<T>(run: () => T): T {
  const exec = DatabaseSync.prototype.exec;
  const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
    if (sql === "VACUUM") throw new Error("database or disk is full");
    return exec.call(this, sql);
  });
  try {
    return run();
  } finally {
    spy.mockRestore();
  }
}

describe("the rewrite a permanent deletion owes", () => {
  it("is owed when the deletion is done and the rewrite is not, and paid by the next that tries", () => {
    const { made, store, project } = doomed();
    expect(store.owesFileRewrite()).toBe(false);
    expect(withoutVacuum(() => store.deleteProject(project.id, "apiary"))).toMatchObject({ fileRewritten: false });
    expect(store.owesFileRewrite()).toBe(true);
    expect(withoutVacuum(() => store.finishOwedDeletion())).toBe(false);
    expect(store.owesFileRewrite()).toBe(true);
    made.close(store);

    const later = made.open();
    expect(later.owesFileRewrite()).toBe(true);
    expect(later.finishOwedDeletion()).toBe(true);
    expect(later.owesFileRewrite()).toBe(false);
    expect(made.markerInFile()).toBe(false);
  });

  it("is owed in the transaction of the deletion, so one that rolls back owes nothing", () => {
    const { store, project } = doomed();
    const exec = DatabaseSync.prototype.exec;
    const owedBeforeCommit: boolean[] = [];
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (sql === "COMMIT" && this === store.databaseHandle && this.isTransaction) {
        const owed = store.owesFileRewrite();
        owedBeforeCommit.push(owed);
        if (owed) throw new Error("database or disk is full");
      }
      return exec.call(this, sql);
    });
    expect(() => store.deleteProject(project.id, "apiary")).toThrow("disk is full");
    vi.restoreAllMocks();
    expect(owedBeforeCommit.at(-1)).toBe(true);
    expect(store.getProjectById(project.id)).toBeDefined();
    expect(store.owesFileRewrite()).toBe(false);
  });

  it("stays when a deletion follows the start of the rewrite", () => {
    const { store } = doomed();
    const db = store.databaseHandle;
    const owe = () => runImmediateTransaction(db, () => oweFileRewrite(db));
    const revision = () => Number(db.prepare("SELECT data_revision AS n FROM change_revisions").get()?.n);
    db.exec("UPDATE change_revisions SET data_revision = data_revision + 1");
    owe();
    clearFileRewriteDebt(db, revision() - 1);
    expect(store.owesFileRewrite()).toBe(true);
    clearFileRewriteDebt(db, revision());
    expect(store.owesFileRewrite()).toBe(false);

    // The same, by the rewrite itself: another process deletes while VACUUM waits.
    owe();
    const exec = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (sql === "VACUUM") {
        exec.call(this, "UPDATE change_revisions SET data_revision = data_revision + 1");
        owe();
      }
      return exec.call(this, sql);
    });
    expect(rewriteFile(db)).toBe(true);
    expect(store.owesFileRewrite()).toBe(true);
  });

  it("waits for a reader that ends as long as a connection waits, and no longer for one that stays", () => {
    const { made, store, project, session } = doomed();
    const reader = new DatabaseSync(made.databasePath, { readOnly: true });
    reader.exec("BEGIN");
    reader.prepare("SELECT COUNT(*) FROM projects").get();
    store.setSessionVoid({ sessionId: session, voided: true, reason: "Recorded as a test." });
    const started = performance.now();
    expect(store.deleteSession(session)).toMatchObject({ fileRewritten: false });
    expect(performance.now() - started).toBeGreaterThan(DEFAULT_BUSY_TIMEOUT_MS);
    expect(performance.now() - started).toBeLessThan(DEFAULT_BUSY_TIMEOUT_MS + 2_000);

    const prepare = DatabaseSync.prototype.prepare;
    const endsAt = performance.now() + 2_000;
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql) {
      if (sql.includes("wal_checkpoint") && reader.isOpen && performance.now() > endsAt) reader.close();
      return prepare.call(this, sql);
    });
    expect(store.deleteProject(project.id, "apiary")).toMatchObject({ fileRewritten: true });
    expect(reader.isOpen).toBe(false);
    expect(made.markerInFile()).toBe(false);
  });

  it("does not wait for another's long write, and does nothing when nothing is owed", () => {
    const { made, store, project } = doomed();
    const statements = vi.spyOn(DatabaseSync.prototype, "exec");
    expect(store.finishOwedDeletion()).toBe(true);
    expect(statements).not.toHaveBeenCalled();
    statements.mockRestore();
    withoutVacuum(() => store.deleteProject(project.id, "apiary"));
    const other = announceLongWrite(made.databasePath, 0);
    const started = performance.now();
    expect(store.finishOwedDeletion()).toBe(false);
    expect(performance.now() - started).toBeLessThan(1_000);
    other?.close();
    expect(store.finishOwedDeletion()).toBe(true);
  });

  it("is left by a masking whose rewrite fails, and paid by a maintenance", () => {
    const { made, store, kept } = doomed();
    finalize(store, kept.root, "secret", `password=${"synthetic".repeat(3)}`);
    made.close(store);
    const { databasePath, backupDirectory } = made;
    const backup = { directory: backupDirectory };
    withoutVacuum(() =>
      expect(redactDatabase({ databasePath, apply: true, backup })).toMatchObject({ fileRewritten: false }),
    );
    const owed = () => {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      const row = db.prepare("SELECT rewrite_owed_revision AS owed FROM change_revisions").get();
      db.close();
      return row?.owed;
    };
    expect(owed()).toEqual(expect.any(Number));
    maintainDatabase({ databasePath, backup });
    expect(owed()).toBeNull();
  });

  it("adds nothing to the WAL while a reader keeps it, however often it is tried, and is paid once the reader left", () => {
    const { made, store, project } = doomed();
    const reader = new DatabaseSync(made.databasePath, { readOnly: true });
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM sessions").get();
    expect(store.deleteProject(project.id, "apiary")).toMatchObject({ fileRewritten: false });
    const walBytes = () => statSync(`${made.databasePath}-wal`).size;
    const before = walBytes();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(store.finishOwedDeletion()).toBe(false);
      expect(walBytes()).toBe(before);
    }
    reader.exec("COMMIT");
    reader.close();
    expect(store.finishOwedDeletion()).toBe(true);
    expect(walBytes()).toBe(0);
    expect(store.owesFileRewrite()).toBe(false);
    expect(made.markerInFile()).toBe(false);
  }, 60_000);

  it("is not in a backup, which is a rewrite itself", () => {
    const { made, store, project } = doomed();
    withoutVacuum(() => store.deleteProject(project.id, "apiary"));
    const backup = store.createBackup();
    if (backup.outcome !== "database_backups") throw new Error(backup.outcome);
    const copy = new DatabaseSync(join(made.backupDirectory, backup.created.fileName), { readOnly: true });
    try {
      expect(copy.prepare("SELECT rewrite_owed_revision AS owed FROM change_revisions").get()?.owed).toBeNull();
    } finally {
      copy.close();
    }
  });

  it.each([46, 76, 87])("starts as nothing owed on a file upgraded from schema %i", (version) => {
    const { made, store } = doomed();
    made.close(store);
    const old = new DatabaseSync(made.databasePath);
    undoMigrationsAfter(old, version);
    const columns = "SELECT name FROM pragma_table_info('change_revisions') WHERE name = 'rewrite_owed_revision'";
    expect(old.prepare(columns).get()).toBeUndefined();
    old.close();

    const upgraded = made.open();
    expect(inspectDatabase(made.databasePath)).toMatchObject({
      integrity: "ok",
      highestMigration: LATEST_SCHEMA_VERSION,
      projectNames: ["apiary", "orchard"],
    });
    expect(upgraded.owesFileRewrite()).toBe(false);
    const { id } = upgraded.listProjects().find(({ name }) => name === "apiary")!;
    expect(upgraded.deleteProject(id, "apiary")).toMatchObject({ fileRewritten: true });
    expect(made.markerInFile()).toBe(false);
  });
});

describe("a process killed at every step", () => {
  type Action = LongWriteJob["action"];
  const at = 4;
  // Status, signal and stderr of a process that killed itself: Windows has no signal to report. An error of the job is
  // answered and ends with 0, any other is on stderr.
  const KILLED = process.platform === "win32" ? [1, null, ""] : [null, "SIGKILL", ""];

  /** The files as they are before the job, so that each kill starts from them. */
  async function killedBeforeEachStep(prepare: () => { made: LongWriteWorld; action: Action }): Promise<{
    steps: string[];
    outcomes: string[];
  }> {
    const whole = prepare();
    const { steps } = await whole.made.run(whole.action);
    const outcomes = Array.from<string>({ length: steps.length });
    const next = Array.from(steps.keys());
    await Promise.all(
      Array.from({ length: at }, async () => {
        for (let index = next.shift(); index !== undefined; index = next.shift()) {
          const { made, action } = prepare();
          const worker = await made.worker(action, index);
          worker.markKilled();
          const closed = once(worker.child, "close");
          worker.child.send({ type: "go" });
          expect([...(await closed), worker.stderr()]).toEqual(KILLED);
          outcomes[index] = settled(made, `${index} ${steps[index]}`);
        }
      }),
    );
    return { steps, outcomes };
  }

  /** What is left after a kill, then after the catch-up and the next backup; anything else than whole fails. */
  function settled(made: LongWriteWorld, step: string): string {
    const store = made.open();
    const names = store.listProjects().map(({ name }) => name);
    const left = names.includes("apiary") ? "not deleted" : "deleted";
    const sessions = Number(store.databaseHandle.prepare("SELECT count(*) AS n FROM sessions").get()?.n);
    expect(sessions, step).toBe(left === "deleted" ? 1 : 2);
    if (left === "deleted" && made.markerInFile()) expect(store.owesFileRewrite(), step).toBe(true);
    if (left === "not deleted") expect(store.owesFileRewrite(), step).toBe(false);

    expect(store.finishOwedDeletion(), step).toBe(true);
    expect(store.owesFileRewrite(), step).toBe(false);
    if (left === "deleted") expect(made.markerInFile(), step).toBe(false);
    // The next deletion clears what the killed one left beside its backup.
    const orchard = store.listProjects().find(({ name }) => name === "orchard")!;
    store.deleteProject(orchard.id, "orchard");
    expect(made.staging(), step).toEqual([]);
    for (const name of made.backups()) {
      expect(inspectDatabase(join(made.backupDirectory, name)).integrity, step).toBe("ok");
    }
    made.close(store);
    expect(inspectDatabase(made.databasePath).integrity, step).toBe("ok");
    return left;
  }

  it("leaves a project deleted or not, and a debt that the catch-up clears", async () => {
    const { steps, outcomes } = await killedBeforeEachStep(() => {
      const { made, store, project } = doomed();
      made.close(store);
      return { made, action: { type: "delete-project", id: project.id, name: "apiary" } };
    });
    // One step, the COMMIT of the deletion, parts the two outcomes.
    const first = outcomes.indexOf("deleted");
    expect(steps[first - 1]).toBe("COMMIT");
    expect(outcomes).toEqual(steps.map((_, index) => (index < first ? "not deleted" : "deleted")));
    expect(steps).toContain("VACUUM");
  }, 180_000);

  it("leaves an interrupted catch-up to be taken up again", async () => {
    const { steps, outcomes } = await killedBeforeEachStep(() => {
      const { made, store, project } = doomed();
      withoutVacuum(() => store.deleteProject(project.id, "apiary"));
      made.close(store);
      return { made, action: { type: "catch-up" } };
    });
    expect(steps).toContain("VACUUM");
    expect(new Set(outcomes)).toEqual(new Set(["deleted"]));
  }, 180_000);
});

describe("two long writes at once", () => {
  const start = async (made: LongWriteWorld, actions: Array<LongWriteJob["action"]>) => {
    const workers = await Promise.all(actions.map((action) => made.worker(action)));
    for (const worker of workers) worker.go();
    return Promise.all(workers.map((worker) => worker.waitFor<LongWriteAnswer>("done")));
  };

  it("deletes two projects from two processes", async () => {
    const { made, store, kept, project } = doomed();
    made.close(store);
    const answers = await start(made, [
      { type: "delete-project", id: project.id, name: "apiary" },
      { type: "delete-project", id: kept.id, name: "orchard" },
    ]);
    for (const { result } of answers) expect(result).toMatchObject({ outcome: "project_deleted", fileRewritten: true });
    const later = made.open();
    expect(later.listProjects()).toEqual([]);
    expect(later.owesFileRewrite()).toBe(false);
    expect(made.markerInFile()).toBe(false);
  });

  it("upgrades the file while another process waits to delete from it", async () => {
    const { made, store, project } = doomed();
    made.close(store);
    const old = new DatabaseSync(made.databasePath);
    undoMigrationsAfter(old, 76);
    old.close();
    const answers = await start(made, [
      { type: "open" },
      { type: "delete-project", id: project.id, name: "apiary" },
      { type: "open" },
    ]);
    for (const { result } of answers) expect(result ?? {}).not.toHaveProperty("failed");
    expect(inspectDatabase(made.databasePath)).toMatchObject({
      integrity: "ok",
      highestMigration: LATEST_SCHEMA_VERSION,
      projectNames: ["orchard"],
    });
    expect(made.markerInFile()).toBe(false);
  });

  it("deletes a project while another process imports others", async () => {
    const { made, store, project } = doomed();
    const other = new LongWriteWorld();
    worlds.push(other);
    const source = new WorkIntelligenceStore(other.databasePath);
    const imported = other.project(source, "vineyard");
    finalize(source, imported.root, "imported");
    const bundle = join(other.sandbox.root, "bundle.json");
    writeFileSync(bundle, JSON.stringify(source.exportProjectData(everyProject(source))));
    source.close();
    made.close(store);
    const answers = await start(made, [
      { type: "delete-project", id: project.id, name: "apiary" },
      { type: "import", bundle },
    ]);
    for (const { result } of answers) expect(result).not.toHaveProperty("failed");
    expect(inspectDatabase(made.databasePath)).toMatchObject({
      integrity: "ok",
      projectNames: ["orchard", "vineyard"],
      sessionTitles: ["Synthetic imported", "Synthetic kept"],
    });
  });
});
