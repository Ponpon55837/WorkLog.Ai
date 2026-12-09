import { readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { restoreDatabase, type RestoreDatabaseResult } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox, type Waiter } from "../helpers/old-writer-barrier.js";

// External red team point 2: restore(A) answers success only for the copy that restore A itself built, checked and
// published. Two restores of one database are interleaved at the swap and at a failure's cleanup, in one process (the
// second restore runs inside the first one's `initializeStaging`) and in two real processes. Every success is checked
// against what the database holds right after it: the source's projects, by name. A restore whose database was
// replaced or written after its safety backup (another restore's swap, a write) refuses to swap (#659 M-r2), so what it
// would replace is never lost: run again, it backs that database up first, as two restores one after the other.
const WORKER = join(import.meta.dirname, "../helpers/migration-interruption-worker.ts");
const BACKUP_A = ["Apiary", "Beehive"];
const BACKUP_B = ["Cellar", "Dovecote", "Eyrie"];
const sandboxes: BarrierSandbox[] = [];

interface World {
  readonly root: string;
  readonly databasePath: string;
  readonly backupDirectory: string;
  readonly a: string;
  readonly b: string;
}

function backupOf(root: string, name: string, projects: readonly string[]): string {
  const store = new WorkIntelligenceStore(join(root, `${name}-source.sqlite`));
  try {
    for (const project of projects) store.addProject(project, join(root, project.toLowerCase()));
    const backup = join(root, `${name}.sqlite`);
    store.exportTo(backup);
    return backup;
  } finally {
    store.close();
  }
}

function world(): World {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  const { root, databasePath } = sandbox;
  const a = backupOf(root, "a", BACKUP_A);
  const b = backupOf(root, "b", BACKUP_B);
  const store = new WorkIntelligenceStore(databasePath);
  try {
    for (const project of ["Apiary", "Beehive", "Live"]) store.addProject(project, join(root, project.toLowerCase()));
  } finally {
    store.close();
  }
  return { root, databasePath, backupDirectory: join(root, "backups"), a, b };
}

function projectNames(databasePath: string): string[] {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return (database.prepare("SELECT name FROM projects ORDER BY name").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
  } finally {
    database.close();
  }
}

function initializeStaging(database: DatabaseSync): void {
  initializeWorkIntelligenceDatabase(database, ":memory:");
}

function restoreCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

function restore(source: string, place: World, initialize = initializeStaging): RestoreDatabaseResult {
  return restoreDatabase({
    source,
    databasePath: place.databasePath,
    backupDirectory: place.backupDirectory,
    initializeStaging: initialize,
  });
}

/** Staging left in the database's folder: a restore's own directory, or the shared name older versions used. */
function stagingLeft(root: string): string[] {
  return readdirSync(root).filter((name) => name.startsWith(".wi-") || name.includes(".restoring"));
}

/** A restore in its own process, stopped inside its `initializeStaging` until `tell` says "continue" or "fail". */
async function pausedRestore(place: World, source: string, name: string) {
  const signal = join(place.root, `${name}.signal`);
  const sandbox = sandboxes[sandboxes.length - 1]!;
  const worker: Waiter = sandbox.spawnIpc(WORKER, [
    "pause-restore",
    place.databasePath,
    place.backupDirectory,
    source,
    signal,
  ]);
  await worker.waitFor("mid");
  return {
    /** The restore's answer: the projects it reports restored, or the message it failed with. */
    async tell(answer: "continue" | "fail"): Promise<{ restored?: number; failed?: string; code?: string }> {
      writeFileSync(`${signal}.part`, answer);
      renameSync(`${signal}.part`, signal);
      const { restored, failed, code } = await worker.waitFor<{
        type: "outcome";
        restored?: number;
        failed?: string;
        code?: string;
      }>("outcome");
      await worker.exited;
      return { restored, failed, code };
    },
  };
}

afterEach(async () => {
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

describe("each restore publishes only the copy it built (one process)", () => {
  it("B runs whole, to its swap, inside A's region: B's answer is its source, and A refuses to replace B's database", () => {
    const place = world();
    let answerB: RestoreDatabaseResult | undefined;
    let afterB: string[] = [];

    const codeA = restoreCode(() =>
      restore(place.a, place, (database) => {
        initializeStaging(database);
        answerB = restore(place.b, place);
        afterB = projectNames(place.databasePath);
      }),
    );

    expect(answerB?.projects).toBe(BACKUP_B.length);
    expect(afterB).toEqual(BACKUP_B);
    expect(codeA).toBe("RESTORE_DATABASE_IN_USE");
    expect(projectNames(place.databasePath)).toEqual(BACKUP_B);
    expect(stagingLeft(place.root)).toEqual([]);
    // Run again, A backs B's database up first and then swaps: two restores one after the other.
    const again = restore(place.a, place);
    expect(again.projects).toBe(BACKUP_A.length);
    expect(projectNames(place.databasePath)).toEqual(BACKUP_A);
    expect(projectNames(join(place.backupDirectory, again.safetyBackup!))).toEqual(BACKUP_B);
  });

  it("B swaps inside A's region and a program writes to B's database: A refuses, and the write stays", () => {
    const place = world();

    const codeA = restoreCode(() =>
      restore(place.a, place, (database) => {
        initializeStaging(database);
        restore(place.b, place);
        const writer = new WorkIntelligenceStore(place.databasePath);
        try {
          writer.addProject("Granary", join(place.root, "granary"));
        } finally {
          writer.close();
        }
      }),
    );

    expect(codeA).toBe("RESTORE_DATABASE_IN_USE");
    expect(projectNames(place.databasePath)).toEqual([...BACKUP_B, "Granary"]);
    expect(stagingLeft(place.root)).toEqual([]);
  });

  it("B fails and cleans up inside A's region: A's copy is untouched and A publishes it", () => {
    const place = world();
    let failureB: unknown;

    const answerA = restore(place.a, place, (database) => {
      initializeStaging(database);
      try {
        restore(place.b, place, () => {
          throw new Error("B stops before its swap");
        });
      } catch (error) {
        failureB = error;
      }
    });

    expect(String(failureB)).toContain("B stops before its swap");
    expect(answerA.projects).toBe(BACKUP_A.length);
    expect(projectNames(place.databasePath)).toEqual(BACKUP_A);
    expect(stagingLeft(place.root)).toEqual([]);
  });

  it("A fails and cleans up inside B's region: B's copy is untouched and B publishes it", () => {
    const place = world();

    const answerB = restore(place.b, place, (database) => {
      initializeStaging(database);
      expect(() =>
        restore(place.a, place, () => {
          throw new Error("A stops before its swap");
        }),
      ).toThrow("A stops before its swap");
    });

    expect(answerB.projects).toBe(BACKUP_B.length);
    expect(projectNames(place.databasePath)).toEqual(BACKUP_B);
    expect(stagingLeft(place.root)).toEqual([]);
  });
});

describe("each restore publishes only the copy it built (two processes)", () => {
  it("B runs whole, to its swap, while A waits inside its region; then A refuses to replace B's database", async () => {
    const place = world();
    const restoreA = await pausedRestore(place, place.a, "a");
    const restoreB = await pausedRestore(place, place.b, "b");

    expect(await restoreB.tell("continue")).toMatchObject({ restored: BACKUP_B.length, failed: undefined });
    expect(projectNames(place.databasePath)).toEqual(BACKUP_B);
    expect(await restoreA.tell("continue")).toMatchObject({ restored: undefined, code: "RESTORE_DATABASE_IN_USE" });
    expect(projectNames(place.databasePath)).toEqual(BACKUP_B);
    expect(stagingLeft(place.root)).toEqual([]);
  });

  it("B fails and cleans up while A waits inside its region; A then publishes its own copy", async () => {
    const place = world();
    const restoreA = await pausedRestore(place, place.a, "a");
    const restoreB = await pausedRestore(place, place.b, "b");

    expect(await restoreB.tell("fail")).toMatchObject({ restored: undefined, failed: "told to stop before its swap" });
    expect(await restoreA.tell("continue")).toMatchObject({ restored: BACKUP_A.length, failed: undefined });
    expect(projectNames(place.databasePath)).toEqual(BACKUP_A);
    expect(stagingLeft(place.root)).toEqual([]);
  });

  it("A fails and cleans up while B waits inside its region; B then publishes its own copy", async () => {
    const place = world();
    const restoreB = await pausedRestore(place, place.b, "b");
    const restoreA = await pausedRestore(place, place.a, "a");

    expect(await restoreA.tell("fail")).toMatchObject({ restored: undefined, failed: "told to stop before its swap" });
    expect(await restoreB.tell("continue")).toMatchObject({ restored: BACKUP_B.length, failed: undefined });
    expect(projectNames(place.databasePath)).toEqual(BACKUP_B);
    expect(stagingLeft(place.root)).toEqual([]);
  });
});
