import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { restoreDatabase, type RestoreDatabaseResult } from "../../packages/storage/src/backup.js";
import {
  advanceRevisions,
  initializeStaging,
  insertProject,
  keptNames,
  projectNames,
  type RestoreWorld,
  restoreWorld,
  revisionsOf,
} from "../helpers/restore-world.js";
import { databaseName } from "../../packages/shared/src/database-path.js";

/*
 * #659 M-r2, rule V (advice-p1x2 cases 1-4, advice-p1x3 cases 27-32): a write the replaced database took while the copy
 * was built, or right before the restore claimed it, is no longer refused. It goes with the replaced set (into the safety
 * backup, or under the kept name), and each revision of the restored database goes past both the source's and that
 * set's, read after it left the name: R_new = max(R_kept, R_source) + 1, for data and audit apart, with a new database id.
 */
const hooks = vi.hoisted(() => ({
  beforeRename: undefined as ((from: string, to: string) => void) | undefined,
  afterRename: undefined as ((from: string, to: string) => void) | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync: vi.fn((from: string, to: string) => {
      hooks.beforeRename?.(String(from), String(to));
      actual.renameSync(from, to);
      hooks.afterRename?.(String(from), String(to));
    }),
  };
});

const roots: string[] = [];
const held: DatabaseSync[] = [];

/** The two sources of advice-p1x3: one ahead in audit (甲), one ahead in data (乙); the database is at (16, 42). */
const SOURCES = [
  { label: "甲", source: [10, 60], restored: [18, 61] },
  { label: "乙", source: [40, 10], restored: [41, 43] },
] as const;

function place(source: readonly [number, number]): RestoreWorld {
  const world = restoreWorld(roots);
  advanceRevisions(world.source, source[0], source[1]);
  advanceRevisions(world.databasePath, 16, 42);
  return world;
}

function restore(world: RestoreWorld, meanwhile: () => void = () => {}): RestoreDatabaseResult {
  return restoreDatabase({
    source: world.source,
    databasePath: world.databasePath,
    upgradeAllowedAt: databaseName(world.databasePath),
    backup: { directory: world.backupDirectory },
    initializeStaging: (db) => {
      initializeStaging(db);
      meanwhile();
    },
  });
}

/** One write by a connection of this process that closes: data_revision + 1. */
function writeAndClose(path: string, project: string): void {
  const db = new DatabaseSync(path, { timeout: 5_000 });
  try {
    db.exec(insertProject(project));
  } finally {
    db.close();
  }
}

function errorOf(run: () => unknown): { code?: string; previousKeptAs?: string } {
  try {
    run();
  } catch (error) {
    return error as { code?: string; previousKeptAs?: string };
  }
  throw new Error("The restore did not stop.");
}

afterEach(() => {
  hooks.beforeRename = undefined;
  hooks.afterRename = undefined;
  for (const db of held.splice(0)) db.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("rule V: a write the replaced database took during the restore", () => {
  it.each(SOURCES)(
    "safety backup path, source $label: written and closed while the copy is built; restored, the write is in the safety backup",
    ({ source, restored }) => {
      const world = place(source);
      const before = revisionsOf(world.databasePath);

      const result = restore(world, () => writeAndClose(world.databasePath, "Granary"));

      expect(result.safetyBackup).toBeDefined();
      expect(result.previousKeptAs).toBeUndefined();
      const backup = join(world.backupDirectory, result.safetyBackup!);
      expect(projectNames(backup)).toContain("Granary");
      expect(revisionsOf(backup)).toMatchObject({ data: 17, audit: 42 });
      const now = revisionsOf(world.databasePath);
      expect([now.data, now.audit]).toEqual(restored);
      expect(now.databaseId).not.toBe(before.databaseId);
      expect(now.databaseId).not.toBe(revisionsOf(world.source).databaseId);
    },
  );

  it("another process wrote and exited while the copy is built: restored, the write is in the safety backup", () => {
    const world = place([10, 60]);
    const script = `const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(process.argv[1],{timeout:5000});d.exec(process.argv[2]);d.close();`;

    const result = restore(world, () =>
      execFileSync(process.execPath, ["-e", script, world.databasePath, insertProject("OtherProcess")], {
        stdio: "pipe",
      }),
    );

    expect(projectNames(join(world.backupDirectory, result.safetyBackup!))).toContain("OtherProcess");
    expect(revisionsOf(world.databasePath)).toMatchObject({ data: 18, audit: 61 });
  });

  it("the write lands after the copy is built and right before the claim: restored past it (data 19)", () => {
    const world = place([10, 60]);
    hooks.beforeRename = (from) => {
      if (from !== world.databasePath) return;
      hooks.beforeRename = undefined;
      writeAndClose(world.databasePath, "Granary");
      writeAndClose(world.databasePath, "Silo");
    };

    const result = restore(world);

    expect(projectNames(join(world.backupDirectory, result.safetyBackup!))).toEqual(
      expect.arrayContaining(["Granary", "Silo"]),
    );
    expect(revisionsOf(world.databasePath)).toMatchObject({ data: 19, audit: 61 });
  });

  it("a database without change_revisions, written while the copy is built: restored, the write is in the safety backup", () => {
    const world = restoreWorld(roots);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${world.databasePath}${suffix}`, { force: true });
    const plain = new DatabaseSync(world.databasePath);
    plain.exec("PRAGMA journal_mode = WAL; CREATE TABLE notes (body TEXT)");
    plain.close();
    const source = revisionsOf(world.source);

    const result = restore(world, () => {
      const db = new DatabaseSync(world.databasePath);
      db.exec("INSERT INTO notes VALUES ('written meanwhile')");
      db.close();
    });

    const backup = new DatabaseSync(join(world.backupDirectory, result.safetyBackup!), { readOnly: true });
    try {
      expect(backup.prepare("SELECT body FROM notes").all()).toEqual([{ body: "written meanwhile" }]);
    } finally {
      backup.close();
    }
    expect(revisionsOf(world.databasePath)).toMatchObject({ data: source.data + 1, audit: source.audit + 1 });
  });

  it("previousKeptAs path, source 乙: the safety backup cannot be written; the kept set holds the write, restored past it", () => {
    const world = place([40, 10]);
    writeFileSync(world.backupDirectory, "not a folder");

    const result = restore(world, () => writeAndClose(world.databasePath, "Granary"));

    expect(result.safetyBackup).toBeUndefined();
    expect(result.previousKeptAs).toBeDefined();
    const kept = join(world.root, result.previousKeptAs!);
    expect(projectNames(kept)).toContain("Granary");
    expect(revisionsOf(kept)).toMatchObject({ data: 17, audit: 42 });
    expect(revisionsOf(world.databasePath)).toMatchObject({ data: 41, audit: 43 });
  });

  it("held exclusively by another right after the set is sealed: in use with previousKeptAs, the name empty, the set untouched; released, the next restore fills the empty name and leaves the kept set alone", () => {
    const world = place([10, 60]);
    let keptBytes: Record<string, string> = {};
    hooks.afterRename = (from, to) => {
      if (!from.endsWith(".leaving")) return;
      hooks.afterRename = undefined;
      const holder = new DatabaseSync(to, { timeout: 0 });
      holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
      held.push(holder);
      keptBytes = Object.fromEntries(
        keptNames(world.root).map((n) => [n, readFileSync(join(world.root, n)).toString("base64")]),
      );
    };

    const stopped = errorOf(() => restore(world));

    expect(stopped.code).toBe("RESTORE_DATABASE_IN_USE");
    expect(stopped.previousKeptAs).toBeDefined();
    expect(() => readFileSync(world.databasePath)).toThrow();
    expect(
      Object.fromEntries(keptNames(world.root).map((n) => [n, readFileSync(join(world.root, n)).toString("base64")])),
    ).toEqual(keptBytes);

    held.splice(0).forEach((db) => db.close());
    // advice-p1x5: a sealed kept set is never taken over or moved back; the next restore swaps nothing out, so V has no
    // replaced set to go past, and the new database id alone tells the restored file from the kept one.
    const kept = revisionsOf(join(world.root, stopped.previousKeptAs!));
    const again = restore(world);
    expect(again.safetyBackup).toBeUndefined();
    expect(again.previousKeptAs).toBeUndefined();
    expect(revisionsOf(join(world.root, stopped.previousKeptAs!))).toEqual(kept);
    expect(revisionsOf(world.databasePath).databaseId).not.toBe(kept.databaseId);
  });

  it("⊥: the file at the name is not a database: restored to the source + 1 with a new id, the file kept", () => {
    const world = restoreWorld(roots);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${world.databasePath}${suffix}`, { force: true });
    writeFileSync(world.databasePath, "this is not a database file, only some text of its own");
    const source = revisionsOf(world.source);

    const result = restore(world);

    expect(result.previousKeptAs).toBeDefined();
    const now = revisionsOf(world.databasePath);
    expect(now).toMatchObject({ data: source.data + 1, audit: source.audit + 1 });
    expect(now.databaseId).not.toBe(source.databaseId);
  });
});
