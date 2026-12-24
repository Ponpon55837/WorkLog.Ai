import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { restoreDatabase, RestoreDatabaseError } from "../../packages/storage/src/backup.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import {
  commitOnlyToWal,
  cutOffWrite,
  DATABASE_NAME,
  folderBytes,
  initializeStaging,
  keptIds,
  keptNames,
  projectNames,
  restoreWorld,
  stagingLeft,
  type RestoreWorld,
} from "../helpers/restore-world.js";
import { databaseName } from "../../packages/shared/src/database-path.js";

/*
 * #659 M-r2: a restore moves what is at the database's name to one kept set and never moves it back (advice-p1x2 2.1,
 * 2.2). `<db>.replaced-τ.leaving` marks a set whose database file has left while its side files may still be at the
 * name; whoever finds it finishes moving the same files to the same names. Each interruption point is a rename or link
 * the restore makes; a test stops the restore there (as a kill would, leaving the files as they are) and restores
 * again. The row `OnlyInWal` is committed by a process killed right before the restore claims the file, so it is in the
 * WAL alone when the set leaves (the restore's in-use look, as the last connection to close, folds an earlier WAL into
 * the file) (advice-p1x2 2.4, 2.8).
 */

/** Thrown right after a rename or link, standing for the process being killed there. */
class Killed extends Error {}

const faults = vi.hoisted(() => ({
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
      faults.beforeRename?.(String(from), String(to));
      actual.renameSync(from, to);
      faults.afterRename?.(String(from), String(to));
    }),
    linkSync: vi.fn((from: string, to: string) => {
      faults.beforeLink?.(String(from), String(to));
      actual.linkSync(from, to);
      faults.afterLink?.(String(from), String(to));
    }),
  };
});

const roots: string[] = [];

afterEach(() => {
  faults.beforeRename = undefined;
  faults.afterRename = undefined;
  faults.beforeLink = undefined;
  faults.afterLink = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function restore(world: RestoreWorld) {
  return restoreDatabase({
    source: world.source,
    databasePath: world.databasePath,
    upgradeAllowedAt: databaseName(world.databasePath),
    backup: { directory: world.backupDirectory },
    initializeStaging,
  });
}

function stoppedWith(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("The restore did not stop.");
}

/** The rename of the database file to its leaving name, of each side file, and the one that closes the set. */
type RenamePoint = "claimed" | "-journal" | "-wal" | "-shm" | "sealed";

function isPoint(point: RenamePoint, from: string, to: string): boolean {
  if (point === "claimed") return to.endsWith(".leaving");
  if (point === "sealed") return from.endsWith(".leaving");
  return from.endsWith(`${DATABASE_NAME}${point}`) && to.endsWith(point);
}

/** Kills the next restore right after its rename at `point`. */
function killAfter(point: RenamePoint): void {
  faults.afterRename = (from, to) => {
    if (!isPoint(point, from, to)) return;
    faults.afterRename = undefined;
    throw new Killed(point);
  };
}

/** A world whose next restore finds the row `OnlyInWal` only in the WAL when it claims the database file. */
function walOnlyAtClaim(): RestoreWorld {
  const world = restoreWorld(roots);
  const outer = faults.beforeRename;
  faults.beforeRename = (from, to) => {
    if (from === world.databasePath && to.endsWith(".leaving")) {
      faults.beforeRename = outer;
      commitOnlyToWal(world.databasePath, "OnlyInWal");
    }
    outer?.(from, to);
  };
  return world;
}

describe("a restore cut off while its set leaves the database's name", () => {
  // advice-p1x2 2.8 case 6 (external red team p1x2, point b).
  it("takes over a set whose database file left and whose WAL is still at the name, and the WAL's commit is in the safety backup", () => {
    const world = restoreWorld(roots);
    commitOnlyToWal(world.databasePath, "OnlyInWal");
    renameSync(world.databasePath, `${world.databasePath}.replaced-20261210T000000Z-0a1b2c3d.leaving`);

    const result = restore(world);

    expect(projectNames(join(world.backupDirectory, result.safetyBackup!))).toEqual(["Live", "OnlyInWal"]);
    expect(result.previousKeptAs).toBeUndefined();
    expect(projectNames(world.databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(keptIds(world.root).length).toBeLessThanOrEqual(1);
  });

  // Case 7: each interruption point while the set leaves; the restore after it finishes moving the same set.
  it.each(["claimed", "-wal", "-shm"] as const)(
    "a restore killed after %s: the next one finishes moving the same set, and its safety backup holds the WAL's commit",
    (point) => {
      const world = walOnlyAtClaim();
      killAfter(point);
      expect(stoppedWith(() => restore(world))).toBeInstanceOf(Error);
      expect(existsSync(world.databasePath)).toBe(false);
      expect(keptIds(world.root)).toHaveLength(1);

      const result = restore(world);

      expect(projectNames(join(world.backupDirectory, result.safetyBackup!))).toEqual(["Live", "OnlyInWal"]);
      expect(projectNames(world.databasePath)).toEqual(["Apiary", "Beehive"]);
      expect(keptNames(world.root)).toEqual([]);
    },
  );

  it("a restore killed after it closed the set: the next one fills the empty name and the kept set holds the WAL's commit", () => {
    const world = walOnlyAtClaim();
    killAfter("sealed");
    stoppedWith(() => restore(world));
    const [kept] = keptNames(world.root);
    expect(kept).toMatch(/\.replaced-\d{8}T\d{6}Z-[0-9a-f]{8}$/);

    const result = restore(world);

    // The next restore does not report a set it did not move (advice-p1x2 §5 point 4, decided to stay so).
    expect(result).not.toHaveProperty("previousKeptAs");
    expect(result).not.toHaveProperty("safetyBackup");
    expect(projectNames(world.databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(projectNames(join(world.root, kept!))).toEqual(["Live", "OnlyInWal"]);
  });

  it("a restore killed after its safety backup and before it published: the next one fills the name, and both copies hold the commit", () => {
    const world = walOnlyAtClaim();
    faults.beforeLink = (_from, to) => {
      if (to !== world.databasePath) return;
      faults.beforeLink = undefined;
      // As EEXIST, so the publish does not fall back to its path for file systems without hard links: it stops here.
      throw Object.assign(new Killed("backed up"), { code: "EEXIST" });
    };
    stoppedWith(() => restore(world));
    const [kept] = keptNames(world.root);
    const [backup] = readdirSync(world.backupDirectory);

    restore(world);

    expect(projectNames(world.databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(projectNames(join(world.root, kept!))).toEqual(["Live", "OnlyInWal"]);
    expect(projectNames(join(world.backupDirectory, backup!))).toEqual(["Live", "OnlyInWal"]);
  });

  it("a restore killed after it published and before it removed its set: the next one replaces that database as usual", () => {
    const world = walOnlyAtClaim();
    faults.afterLink = (_from, to) => {
      if (to !== world.databasePath) return;
      faults.afterLink = undefined;
      throw new Killed("published");
    };
    stoppedWith(() => restore(world));
    const [kept] = keptNames(world.root);
    expect(projectNames(world.databasePath)).toEqual(["Apiary", "Beehive"]);

    const result = restore(world);

    expect(projectNames(join(world.backupDirectory, result.safetyBackup!))).toEqual(["Apiary", "Beehive"]);
    expect(projectNames(join(world.root, kept!))).toEqual(["Live", "OnlyInWal"]);
  });

  // Case 8: a hot rollback journal leaves with its file to the same prefix and is never applied.
  it.each(["claimed", "-journal"] as const)(
    "a set with a hot journal cut off after %s ends whole under one prefix, unapplied, reported as kept",
    (point) => {
      const world = restoreWorld(roots);
      const journal = cutOffWrite(world.databasePath);
      const file = readFileSync(world.databasePath);
      killAfter(point);
      stoppedWith(() => restore(world));

      const result = restore(world);

      expect(result.safetyBackup).toBeUndefined();
      const kept = result.previousKeptAs!;
      expect(kept).toMatch(/\.replaced-\d{8}T\d{6}Z-[0-9a-f]{8}$/);
      expect(keptNames(world.root)).toEqual([kept, `${kept}-journal`]);
      expect(readFileSync(join(world.root, kept)).equals(file)).toBe(true);
      expect(readFileSync(join(world.root, `${kept}-journal`)).equals(journal)).toBe(true);
      expect(projectNames(world.databasePath)).toEqual(["Apiary", "Beehive"]);
    },
  );

  // Case 17: a side file that will not move leaves the set leaving; the next restore finishes it.
  it("answers files locked when a side file will not move, leaves the set leaving, and the next restore finishes it", () => {
    faults.beforeRename = (from) => {
      if (from.endsWith(`${DATABASE_NAME}-wal`)) throw Object.assign(new Error("EBUSY: locked"), { code: "EBUSY" });
    };
    const world = walOnlyAtClaim();

    const stopped = stoppedWith(() => restore(world)) as RestoreDatabaseError;

    expect(stopped).toBeInstanceOf(RestoreDatabaseError);
    expect(stopped.code).toBe("RESTORE_FILES_LOCKED");
    expect(stopped.previousKeptAs).toMatch(/\.replaced-\d{8}T\d{6}Z-[0-9a-f]{8}\.leaving$/);
    expect(existsSync(world.databasePath)).toBe(false);
    expect(existsSync(`${world.databasePath}-wal`)).toBe(true);
    expect(keptNames(world.root).filter((name) => name.endsWith(".leaving"))).toHaveLength(1);

    faults.beforeRename = undefined;
    const result = restore(world);
    expect(projectNames(join(world.backupDirectory, result.safetyBackup!))).toEqual(["Live", "OnlyInWal"]);
    expect(keptNames(world.root)).toEqual([]);
  });
});

describe("files a restore cannot tell apart", () => {
  // Case 13: only another program makes these; the restore moves nothing.
  it.each([
    {
      what: "two database files leaving",
      arrange: (world: RestoreWorld) => {
        renameSync(world.databasePath, `${world.databasePath}.replaced-20261210T000000Z-0a1b2c3d.leaving`);
        writeFileSync(`${world.databasePath}.replaced-20261210T000001Z-0e1f2a3b.leaving`, "another leaving file");
      },
    },
    {
      what: "a database file at the name while one is leaving",
      arrange: (world: RestoreWorld) => {
        writeFileSync(`${world.databasePath}.replaced-20261210T000001Z-0e1f2a3b.leaving`, "a leaving file");
      },
    },
  ])("refuses $what and changes no name or byte", ({ arrange }) => {
    const world = restoreWorld(roots);
    arrange(world);
    const before = folderBytes(world.root);

    const stopped = stoppedWith(() => restore(world)) as RestoreDatabaseError;

    expect(stopped.code).toBe("RESTORE_FILES_LOCKED");
    expect(stopped.message).toContain(".leaving");
    expect(folderBytes(world.root)).toEqual(before);
    expect(stagingLeft(world.root)).toEqual([]);
  });
});

describe("the name while a set is leaving or kept", () => {
  // Case 15: the existing open and create boundary already refuses both states (advice-p1x2 2.1).
  it.each([
    {
      state: "S1 (a set leaving, its WAL still at the name)",
      arrange: (world: RestoreWorld) =>
        renameSync(world.databasePath, `${world.databasePath}.replaced-20261210T000000Z-0a1b2c3d.leaving`),
    },
    {
      state: "S2 (the name empty, a kept set beside it)",
      arrange: (world: RestoreWorld) => {
        const kept = `${world.databasePath}.replaced-20261210T000000Z-0a1b2c3d`;
        for (const suffix of ["", "-wal", "-shm"])
          if (existsSync(`${world.databasePath}${suffix}`))
            renameSync(`${world.databasePath}${suffix}`, `${kept}${suffix}`);
      },
    },
  ])("in $state another store cannot open or create the database there", ({ arrange }) => {
    const world = restoreWorld(roots);
    commitOnlyToWal(world.databasePath, "OnlyInWal");
    arrange(world);
    const before = folderBytes(world.root);

    expect(() => new WorkIntelligenceStore(world.databasePath)).toThrow(
      expect.objectContaining({ code: "DATABASE_NEEDS_RECOVERY" }),
    );
    expect(() => openDatabaseConnection(world.databasePath)).toThrow();
    expect(existsSync(world.databasePath)).toBe(false);
    expect(folderBytes(world.root)).toEqual(before);
  });
});
