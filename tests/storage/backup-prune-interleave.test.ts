import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// #659 M-r1: what a backup prunes is decided once, from the folder before it takes its name (P), holds no backup still in
// use because of the group it is in (G, tests/storage/backup-prune-groups.test.ts), and is bound to the files themselves,
// held open from that moment (I). Every case below keeps one copy, so any backup ranks every other one of its group
// out. `linkSync` (only publishing a snapshot calls it) is the moment another backup lands; `openSync`/`closeSync` are counted for the descriptors pruning holds ("r", the only
// flag a backup's own code opens a file with: SQLite opens its files through its own layer).
let onLink: (() => void) | undefined;
const held = new Map<number, string>();
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  return {
    ...original,
    linkSync: (...args: Parameters<typeof original.linkSync>) => {
      const result = original.linkSync(...args);
      const hook = onLink;
      onLink = undefined;
      hook?.();
      return result;
    },
    openSync: (...args: Parameters<typeof original.openSync>) => {
      const fd = original.openSync(...args);
      if (args[1] === "r") held.set(fd, String(args[0]));
      return fd;
    },
    closeSync: (fd: number) => {
      held.delete(fd);
      return original.closeSync(fd);
    },
  };
});

const {
  backupBeforeWrite,
  backupDatabase,
  backupDatabaseBeforeMaintenance,
  backupFromSeparateReader,
  deleteDatabaseBackup,
  listDatabaseBackups,
} = await import("../../packages/storage/src/backup.js");
const { runImmediateTransactionWithBackup } = await import("../../packages/storage/src/pre-write-backup.js");
const { runImmediateTransaction } = await import("../../packages/storage/src/sqlite-transaction.js");
const { WorkIntelligenceStore } = await import("../../packages/storage/src/store.js");
type Store = InstanceType<typeof WorkIntelligenceStore>;
type Pending = ReturnType<typeof backupBeforeWrite>;

const tempDirs: string[] = [];
const stores: Store[] = [];
const connections: DatabaseSync[] = [];
const pendings: Pending[] = [];
const T = new Date("2030-01-01T00:00:00Z");
const options = (directory: string, now?: Date) => ({ directory, keep: 1, automaticKeep: 1, now });

interface Place {
  readonly root: string;
  readonly databasePath: string;
  readonly directory: string;
  readonly store: Store;
  readonly projectId: string;
}

function place(): Place {
  const root = makeTemporaryDirectory("work-intelligence-prune-interleave-");
  tempDirs.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const directory = join(root, "backups");
  const store = new WorkIntelligenceStore(databasePath, { backup: { directory, keep: 1, automaticKeep: 1 } });
  stores.push(store);
  const projectRoot = join(root, "apiary");
  fs.mkdirSync(projectRoot);
  const project = store.addProject("Apiary", projectRoot);
  return { root, databasePath, directory, store, projectId: project.id };
}

/** A connection of its own whose wait for the write lock is short, so a held lock answers busy at once. */
function connection(databasePath: string): DatabaseSync {
  const db = new DatabaseSync(databasePath, { timeout: 20 });
  connections.push(db);
  return db;
}

function addProject(target: Place, name: string): void {
  const projectRoot = join(target.root, name.toLowerCase());
  fs.mkdirSync(projectRoot);
  target.store.addProject(name, projectRoot);
}

/** A pre-deletion backup taken as a write takes it: the lock held, nothing written yet, the transaction still open. */
function pendingUnderLock(db: DatabaseSync, target: Place, now?: Date): Pending {
  db.exec("BEGIN IMMEDIATE");
  const pending = backupFromSeparateReader(target.databasePath, (source) =>
    backupBeforeWrite(source, target.databasePath, "project_deletion", options(target.directory, now)),
  );
  pendings.push(pending);
  return pending;
}

/** A project deletion's backup whose write committed and whose process went before it pruned: one more of its group. */
function leftDeletion(target: Place, now: Date): string {
  const db = connection(target.databasePath);
  const pending = pendingUnderLock(db, target, now);
  db.exec("COMMIT");
  pending.close();
  db.close();
  return pending.fileName;
}

function files(directory: string): string[] {
  return fs
    .readdirSync(directory)
    .filter((name) => name.endsWith(".sqlite"))
    .sort();
}

function projectsIn(file: string): number {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return (db.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number }).n;
  } finally {
    db.close();
  }
}

/** Calls `hook` right after the next COMMIT on `db` returns, before anything that follows it runs. */
function afterNextCommit(db: DatabaseSync, hook: () => void): void {
  const exec = db.exec.bind(db);
  let pendingHook: (() => void) | undefined = hook;
  db.exec = (sql: string) => {
    exec(sql);
    if (sql === "COMMIT" && pendingHook) {
      const run = pendingHook;
      pendingHook = undefined;
      run();
    }
  };
}

function storeConnection(store: Store): DatabaseSync {
  const db = (store as unknown as { db: DatabaseSync }).db;
  db.exec("PRAGMA busy_timeout = 20");
  return db;
}

afterEach(() => {
  onLink = undefined;
  for (const pending of pendings.splice(0)) pending.close();
  for (const db of connections.splice(0)) if (db.isOpen) db.close();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  held.clear();
});

describe("pruning decided at publication, with no lock (P, G)", () => {
  it("1: a deletion's prune after COMMIT leaves another write's pending backup; that write's own prune then leaves it alone", () => {
    const target = place();
    leftDeletion(target, new Date(0));
    const b = connection(target.databasePath);
    let pendingB: Pending | undefined;
    afterNextCommit(storeConnection(target.store), () => {
      pendingB = pendingUnderLock(b, target);
    });

    expect(target.store.deleteProject(target.projectId, "Apiary").outcome).toBe("project_deleted");
    expect(pendingB).toBeDefined();
    expect(files(target.directory)).toContain(pendingB!.fileName);

    b.exec("COMMIT");
    pendingB!.keep();
    expect(files(target.directory)).toEqual([pendingB!.fileName]);
  });

  it("2: a manual backup taken while a deletion's backup is pending leaves it, in a group of its own, and succeeds", () => {
    const target = place();
    const pending = pendingUnderLock(connection(target.databasePath), target);
    const manual = backupDatabase(connection(target.databasePath), target.databasePath, options(target.directory));
    expect(manual.created.fileName).not.toBe(pending.fileName);
    expect(files(target.directory)).toEqual([manual.created.fileName, pending.fileName].sort());
  });

  it("3: so does the backup before maintenance, of the manual group", () => {
    const target = place();
    const pending = pendingUnderLock(connection(target.databasePath), target);
    const maintenance = backupDatabaseBeforeMaintenance(
      connection(target.databasePath),
      target.databasePath,
      options(target.directory),
    );
    expect(files(target.directory)).toEqual([maintenance.created.fileName, pending.fileName].sort());
  });

  it("4: a deletion that prunes after a later deletion finished whole removes nothing of that one", () => {
    // B, the whole of it (backup, COMMIT, prune), runs between A's COMMIT and A's prune. A ranked the folder before B's
    // backup had its name; ranking it again at its late prune and keeping its own would remove B's, the newer one.
    const target = place();
    leftDeletion(target, new Date(0));
    const b = connection(target.databasePath);
    let later: string | undefined;
    afterNextCommit(storeConnection(target.store), () => {
      const pendingB = pendingUnderLock(b, target, new Date("2031-01-01T00:00:00Z"));
      b.exec("COMMIT");
      pendingB.keep();
      later = pendingB.fileName;
    });

    target.store.deleteProject(target.projectId, "Apiary");
    expect(later).toBeDefined();
    expect(files(target.directory)).toEqual([later]);
  });

  it("5: a backup written with the clock set back stays, with the newest other one by name", () => {
    const target = place();
    const db = connection(target.databasePath);
    const keepTwo = { directory: target.directory, keep: 2 };
    backupDatabase(db, target.databasePath, { ...keepTwo, now: new Date("2030-01-02T00:00:00Z") });
    const newest = backupDatabase(db, target.databasePath, { ...keepTwo, now: new Date("2030-01-03T00:00:00Z") });
    const early = backupDatabase(db, target.databasePath, { ...keepTwo, now: new Date("2030-01-01T00:00:00Z") });
    expect(files(target.directory)).toEqual([early.created.fileName, newest.created.fileName].sort());
  });

  it("6: a write whose COMMIT fails prunes nothing", () => {
    const target = place();
    const db = connection(target.databasePath);
    const old = backupDatabase(db, target.databasePath, options(target.directory, new Date(0)));
    const exec = db.exec.bind(db);
    db.exec = (sql: string) => {
      if (sql === "COMMIT") throw Object.assign(new Error("disk I/O error"), { errcode: 10 });
      exec(sql);
    };
    expect(() =>
      runImmediateTransactionWithBackup(
        db,
        target.databasePath,
        { kind: "project_deletion", options: options(target.directory), failed: (error) => error as Error },
        (backUp) => {
          backUp();
          db.prepare("DELETE FROM projects").run();
        },
      ),
    ).toThrow(/disk I\/O error/);
    expect(files(target.directory)).toContain(old.created.fileName);
    expect(held.size).toBe(0);
  });

  it("7: a process gone between COMMIT and its prune leaves one more copy; the group's next backup takes it back to K", () => {
    const target = place();
    leftDeletion(target, new Date(0));
    leftDeletion(target, new Date(1000));
    expect(files(target.directory)).toHaveLength(2);
    const db = connection(target.databasePath);
    const next = pendingUnderLock(db, target);
    db.exec("COMMIT");
    next.keep();
    expect(files(target.directory)).toEqual([next.fileName]);
  });

  it("8: with the write lock held by another connection a manual backup still prunes its group", () => {
    const target = place();
    backupDatabase(connection(target.databasePath), target.databasePath, options(target.directory, new Date(0)));
    connection(target.databasePath).exec("BEGIN IMMEDIATE");
    const manual = backupDatabase(connection(target.databasePath), target.databasePath, options(target.directory));
    expect(files(target.directory)).toEqual([manual.created.fileName]);
    expect(held.size).toBe(0);
  });

  it("a backup that lands after this one took its name is not among what this one prunes", () => {
    // A publishes; B, the whole of it, runs at that moment; only then would A rank the folder if it ranked it late.
    const target = place();
    const a = connection(target.databasePath);
    const b = connection(target.databasePath);
    backupDatabase(a, target.databasePath, options(target.directory, new Date(0)));
    let second: string | undefined;
    onLink = () => {
      second = backupDatabase(b, target.databasePath, options(target.directory, new Date(2000))).created.fileName;
    };
    backupDatabase(a, target.databasePath, options(target.directory, new Date(1000)));
    expect(second).toBeDefined();
    expect(files(target.directory)).toEqual([second]);
  });
});

describe("pruning bound to the files it ranked out, held open (I)", () => {
  /**
   * 9: A ranks X out and holds it; X is deleted; B, of the same second and kind, takes X's very name; A prunes. The
   * variant gives B X's size and modification time, so a check by those two cannot tell them apart. All three are manual
   * backups, so the moment between A's ranking and A's prune is the moment A's own backup takes its name.
   */
  it.each([["a reused name"], ["a reused name, size and modification time"]])(
    "9: A's prune leaves B's backup that took a name A ranked out (%s)",
    (variant) => {
      const target = place();
      const a = connection(target.databasePath);
      const b = connection(target.databasePath);
      const x = backupDatabase(b, target.databasePath, options(target.directory, T)).created;
      const xStats = fs.statSync(join(target.directory, x.fileName));
      addProject(target, "Burrow");
      let path: string | undefined;
      onLink = () => {
        expect(deleteDatabaseBackup(target.databasePath, x.fileName, options(target.directory)).outcome).toBe(
          "backup_deleted",
        );
        const created = backupDatabase(b, target.databasePath, options(target.directory, T)).created;
        // Windows may keep a held file's name until it is closed; B then takes the next number, and still must stay.
        if (process.platform !== "win32") expect(created.fileName).toBe(x.fileName);
        path = join(target.directory, created.fileName);
        if (variant !== "a reused name") {
          expect(fs.statSync(path).size).toBe(xStats.size);
          fs.utimesSync(path, xStats.atime, xStats.mtime);
        }
      };

      backupDatabase(a, target.databasePath, options(target.directory, new Date(T.getTime() + 1000)));
      expect(path).toBeDefined();
      expect(fs.existsSync(path!)).toBe(true);
      expect(projectsIn(path!)).toBe(2);
      expect(held.size).toBe(0);
    },
  );

  /**
   * 9b: the same race over a pending group's long window (L-6): A's deletion ranked X out and committed, and has not
   * pruned yet; X is deleted; B, a deletion of the same second, takes X's very name; A prunes. B's prune never runs (its
   * process went), so only A's prune could remove it.
   */
  it("9b: a deletion's late prune leaves a later deletion's backup that took a name it ranked out", () => {
    const target = place();
    const x = leftDeletion(target, T);
    const a = connection(target.databasePath);
    const pendingA = pendingUnderLock(a, target, new Date(T.getTime() + 1000));
    a.exec("COMMIT");
    expect(deleteDatabaseBackup(target.databasePath, x, options(target.directory)).outcome).toBe("backup_deleted");
    addProject(target, "Burrow");
    const b = leftDeletion(target, T);
    // Windows may keep a held file's name until it is closed; B then takes the next number, and still must stay.
    if (process.platform !== "win32") expect(b).toBe(x);

    pendingA.keep();
    const path = join(target.directory, b);
    expect(fs.existsSync(path)).toBe(true);
    expect(projectsIn(path)).toBe(2);
    expect(files(target.directory)).toEqual([pendingA.fileName, b].sort());
    expect(held.size).toBe(0);
  });

  it("10: when nothing took the freed name, A's prune neither throws nor removes anything", () => {
    const target = place();
    const a = connection(target.databasePath);
    const x = backupDatabase(a, target.databasePath, options(target.directory, T)).created;
    onLink = () => {
      deleteDatabaseBackup(target.databasePath, x.fileName, options(target.directory));
    };
    const made = backupDatabase(a, target.databasePath, options(target.directory, new Date(T.getTime() + 1000)));
    expect(files(target.directory)).toEqual([made.created.fileName]);
    expect(held.size).toBe(0);
  });

  it.each([["keep"], ["discard"], ["close"]] as const)(
    "11: the pending backup and each one it ranks out are held exactly once until %s, and nothing is held after",
    (end) => {
      const target = place();
      const db = connection(target.databasePath);
      const older = [new Date(0), new Date(1000)].map((now) => leftDeletion(target, now));
      const pending = pendingUnderLock(db, target);
      expect([...held.values()].sort()).toEqual(
        [...older, pending.fileName].map((fileName) => join(target.directory, fileName)).sort(),
      );

      db.exec("COMMIT");
      if (end === "keep") pending.keep();
      else if (end === "discard") pending.discard();
      else pending.close();
      expect(held.size).toBe(0);
      pending.close();
      expect(files(target.directory)).toHaveLength(end === "keep" ? 1 : end === "discard" ? 2 : 3);
    },
  );

  it("11: a backup whose write rolls back with an outer transaction (neither kept nor discarded) holds nothing after", () => {
    const target = place();
    const db = connection(target.databasePath);
    leftDeletion(target, new Date(0));
    expect(() =>
      runImmediateTransaction(db, () => {
        runImmediateTransactionWithBackup(
          db,
          target.databasePath,
          { kind: "project_deletion", options: options(target.directory), failed: (error) => error as Error },
          (backUp) => {
            backUp();
            db.prepare("DELETE FROM projects").run();
          },
        );
        expect(held.size).toBe(2);
        throw new Error("the outer write failed");
      }),
    ).toThrow(/the outer write failed/);
    expect(held.size).toBe(0);
    expect(listDatabaseBackups(target.databasePath, target.directory)).toHaveLength(2);
  });

  it("12: discarding a pending backup leaves another file that took its name, and removes its own", () => {
    const target = place();
    const db = connection(target.databasePath);
    const taken = pendingUnderLock(db, target);
    const path = join(target.directory, taken.fileName);
    const other = join(target.root, "other.sqlite");
    fs.writeFileSync(other, "keep this file");
    // The pending backup is held open, and Windows renames an open file but replaces none.
    fs.renameSync(path, join(target.root, "moved.sqlite"));
    fs.renameSync(other, path);
    taken.discard();
    expect(fs.readFileSync(path, "utf8")).toBe("keep this file");

    db.exec("ROLLBACK");
    const own = pendingUnderLock(db, target);
    expect(files(target.directory)).toContain(own.fileName);
    own.discard();
    expect(files(target.directory)).toEqual([taken.fileName]);
    db.exec("ROLLBACK");
    expect(held.size).toBe(0);
  });
});
