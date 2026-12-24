import { readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { restoreDatabase, type RestoreDatabaseResult } from "../../packages/storage/src/backup.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox, type Waiter } from "../helpers/old-writer-barrier.js";
import {
  commitOnlyToWal,
  folderBytes,
  initializeStaging,
  keptIds,
  projectNames,
  stagingLeft,
} from "../helpers/restore-world.js";
import { databaseName } from "../../packages/shared/src/database-path.js";

/*
 * External red team point 2 and advice-p1x2 point a (#659 M-r2): two restores of one database, interleaved. A restore
 * claims the database file by one rename and takes the name back only by a publish that never replaces a file (rules
 * I1, I3): exactly one of two interleaved restores publishes, the other never touches the winner's database, and what
 * either moved aside stays readable in a safety backup or a kept set. Interleaved in one process (the second restore runs
 * whole at a rename or link of the first) and in two real processes.
 */
const WORKER = join(import.meta.dirname, "../helpers/migration-interruption-worker.ts");
const BACKUP_A = ["Apiary", "Beehive"];
const BACKUP_B = ["Cellar", "Dovecote", "Eyrie"];
const LIVE = ["Granary", "Live"];
const sandboxes: BarrierSandbox[] = [];

const steps = vi.hoisted(() => ({
  beforeRename: undefined as ((from: string, to: string) => void) | undefined,
  afterRename: undefined as ((from: string, to: string) => void) | undefined,
  beforeLink: undefined as ((from: string, to: string) => void) | undefined,
  afterLink: undefined as ((from: string, to: string) => void) | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync: vi.fn((from: string, to: string) => {
      steps.beforeRename?.(String(from), String(to));
      actual.renameSync(from, to);
      steps.afterRename?.(String(from), String(to));
    }),
    linkSync: vi.fn((from: string, to: string) => {
      steps.beforeLink?.(String(from), String(to));
      actual.linkSync(from, to);
      steps.afterLink?.(String(from), String(to));
    }),
  };
});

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
    for (const project of LIVE) store.addProject(project, join(root, project.toLowerCase()));
  } finally {
    store.close();
  }
  return { root, databasePath, backupDirectory: join(root, "backups"), a, b };
}

function restore(source: string, place: World, backupDirectory = place.backupDirectory): RestoreDatabaseResult {
  return restoreDatabase({
    source,
    databasePath: place.databasePath,
    upgradeAllowedAt: databaseName(place.databasePath),
    backup: { directory: backupDirectory },
    initializeStaging,
  });
}

interface Outcome {
  readonly result?: RestoreDatabaseResult;
  readonly code?: string;
  readonly keptAs?: string;
}

function outcome(run: () => RestoreDatabaseResult): Outcome {
  try {
    return { result: run() };
  } catch (error) {
    const { code, previousKeptAs } = error as { code?: string; previousKeptAs?: string };
    return { code, keptAs: previousKeptAs };
  }
}

function sideFilesAtName(place: World): string[] {
  return readdirSync(place.root).filter((name) => /^work-intelligence\.sqlite-(journal|wal|shm)$/.test(name));
}

/** Every database in the backups folder and every kept set, by the projects it holds. */
function oldCopies(place: World): string[][] {
  const backups = (() => {
    try {
      return readdirSync(place.backupDirectory).map((name) => join(place.backupDirectory, name));
    } catch {
      return [];
    }
  })();
  const kept = readdirSync(place.root)
    .filter((name) => /^work-intelligence\.sqlite\.replaced-[^.-]+-[0-9a-f]{8}$/.test(name))
    .map((name) => join(place.root, name));
  return [...backups, ...kept].map((path) => projectNames(path));
}

function hooksOff(): void {
  steps.beforeRename = undefined;
  steps.afterRename = undefined;
  steps.beforeLink = undefined;
  steps.afterLink = undefined;
}

afterEach(async () => {
  hooksOff();
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

describe("two restores interleaved at the swap (one process)", () => {
  // advice-p1x4 X5 in one process (replaces p1x2 2.8 case 9): A has moved the database aside and backed it up; B arrives
  // right before A publishes. A holds the name (X), so B is refused and touches nothing; A publishes.
  it("B arrives right before A publishes: B answers in use and changes no name or byte; A publishes and its data is kept", () => {
    const place = world();
    let answerB: Outcome | undefined;
    let before: Record<string, string> | undefined;
    let after: Record<string, string> | undefined;
    steps.beforeLink = (_from, to) => {
      if (to !== place.databasePath) return;
      hooksOff();
      before = folderBytes(place.root);
      answerB = outcome(() => restore(place.b, place));
      after = folderBytes(place.root);
    };

    const a = outcome(() => restore(place.a, place));

    expect(answerB).toEqual({ code: "RESTORE_DATABASE_IN_USE", keptAs: undefined });
    expect(after).toEqual(before);
    // Read first: a read-only read of a WAL database leaves its side files.
    const beside = sideFilesAtName(place);
    expect(a.result?.projects).toBe(BACKUP_A.length);
    expect(projectNames(place.databasePath)).toEqual(BACKUP_A);
    expect(beside).toEqual([]);
    expect(oldCopies(place)).toContainEqual(LIVE);
    expect(stagingLeft(place.root)).toEqual([]);
  });

  // The same when A has no safety backup (its backups folder cannot be created): B is still refused, A publishes and
  // keeps the replaced set whole under its kept name (no move-back).
  it("A without a safety backup: B arriving before the publish is refused; A publishes and keeps its set whole", () => {
    const place = world();
    const blocked = join(place.root, "not-a-folder");
    writeFileSync(blocked, "a file where the backups folder would be");
    let answerB: Outcome | undefined;
    steps.beforeLink = (_from, to) => {
      if (to !== place.databasePath) return;
      hooksOff();
      answerB = outcome(() => restore(place.b, place));
    };

    const a = outcome(() => restore(place.a, place, join(blocked, "backups")));

    expect(answerB?.code).toBe("RESTORE_DATABASE_IN_USE");
    expect(projectNames(place.databasePath)).toEqual(BACKUP_A);
    expect(a.result?.previousKeptAs).toMatch(/^work-intelligence\.sqlite\.replaced-\d{8}T\d{6}Z-[0-9a-f]{8}$/);
    expect(projectNames(join(place.root, a.result!.previousKeptAs!))).toEqual(LIVE);
  });

  // Case 10: B restores whole at each of A's steps after A claimed the file, then A goes on. The database has a WAL
  // with a commit only in it when A claims the file, so the steps that move the side files happen.
  const points: Array<[string, "rename" | "link", (place: World, from: string, to: string) => boolean]> = [
    ["after A claimed the file", "rename", (_place, _from, to) => to.endsWith(".leaving")],
    ["after A moved the WAL", "rename", (_place, from) => from.endsWith(".sqlite-wal")],
    ["after A moved the shared memory", "rename", (_place, from) => from.endsWith(".sqlite-shm")],
    ["after A closed the set", "rename", (_place, from) => from.endsWith(".leaving")],
    ["after A's safety backup", "link", (place, _from, to) => to.startsWith(place.backupDirectory)],
  ];
  it.each(points)(
    "B restores whole %s: exactly one publishes, at most one kept set, and the replaced data is readable",
    (_name, kind, point) => {
      const place = world();
      steps.beforeRename = (from, to) => {
        if (from !== place.databasePath || !to.endsWith(".leaving")) return;
        steps.beforeRename = undefined;
        commitOnlyToWal(place.databasePath, "OnlyInWal");
      };
      let answerB: Outcome | undefined;
      const runB = (from: string, to: string): void => {
        if (!point(place, from, to)) return;
        hooksOff();
        answerB = outcome(() => restore(place.b, place));
      };
      if (kind === "rename") steps.afterRename = runB;
      else steps.afterLink = runB;

      const a = outcome(() => restore(place.a, place));
      const beside = sideFilesAtName(place);

      expect(answerB).toBeDefined();
      const published = [a, answerB!].filter((answer) => answer.result !== undefined);
      expect(published).toHaveLength(1);
      expect(projectNames(place.databasePath)).toEqual(published[0] === a ? BACKUP_A : BACKUP_B);
      expect(beside).toEqual([]);
      expect(keptIds(place.root).length).toBeLessThanOrEqual(1);
      expect(oldCopies(place)).toContainEqual([...LIVE, "OnlyInWal"]);
      expect(stagingLeft(place.root)).toEqual([]);
    },
  );
});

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

describe("two restores, each building its copy while the other runs (two processes)", () => {
  it("B finishes while A builds; A then moves B's database aside, backs it up and publishes: two restores in a row", async () => {
    const place = world();
    const restoreA = await pausedRestore(place, place.a, "a");
    const restoreB = await pausedRestore(place, place.b, "b");

    expect(await restoreB.tell("continue")).toMatchObject({ restored: BACKUP_B.length, failed: undefined });
    expect(projectNames(place.databasePath)).toEqual(BACKUP_B);
    expect(await restoreA.tell("continue")).toMatchObject({ restored: BACKUP_A.length, failed: undefined });
    expect(projectNames(place.databasePath)).toEqual(BACKUP_A);
    expect(oldCopies(place)).toEqual(expect.arrayContaining([LIVE, BACKUP_B]));
    expect(keptIds(place.root)).toEqual([]);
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
