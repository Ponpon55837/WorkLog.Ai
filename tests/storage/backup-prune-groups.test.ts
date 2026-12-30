import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BarrierSandbox, REPOSITORY_ROOT } from "../helpers/old-writer-barrier.js";
import { copySample } from "../helpers/sample-copy.js";
import { lockTestFolder, removeLockTestFolder, withoutWriteAccessTo } from "../helpers/without-write-access.js";
import { databaseName } from "../../packages/shared/src/database-path.js";

/*
 * #659 M-r1, rule G (card G): every retention group is either standalone (its backups prune as soon as they have their
 * names) or pending (its backups are taken under their write's lock, shown to be a write lock, and prune after the write
 * committed); no group mixes the two. So a prune never removes a backup still in use and takes no lock, whatever kind of
 * connection made the backup: read-only (the App's backup worker), writable, or "writable" on a file this user cannot
 * write. Every case keeps one copy.
 */
let onLink: (() => void) | undefined;
/** Every snapshot published (a backup taking its name, a restore publishing its file), counted while set. */
let links: string[] | undefined;
/** Backups whose removal is refused as Windows refuses a file another program has open. */
const stuck = new Set<string>();
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  return {
    ...original,
    unlinkSync: (path: Parameters<typeof original.unlinkSync>[0]) => {
      if ([...stuck].some((name) => String(path).endsWith(name))) {
        throw Object.assign(new Error("EBUSY: resource busy or locked, unlink"), { code: "EBUSY" });
      }
      return original.unlinkSync(path);
    },
    linkSync: (...args: Parameters<typeof original.linkSync>) => {
      const result = original.linkSync(...args);
      links?.push(String(args[1]));
      const hook = onLink;
      onLink = undefined;
      hook?.();
      return result;
    },
  };
});
const {
  backupBeforeWrite,
  backupDatabase,
  backupDatabaseBeforeMaintenance,
  backupDatabaseBeforeMigration,
  backupFromSeparateReader,
  listDatabaseBackups,
  restoreDatabase,
} = await import("../../packages/storage/src/backup.js");
const { BackupExportStore } = await import("../../packages/storage/src/backup-export-store.js");
const { acquireMaintenanceLock, initializeWorkIntelligenceDatabase } =
  await import("../../packages/storage/src/database-initialization.js");
const { maintainDatabase } = await import("../../packages/storage/src/database-maintenance.js");
const { runImmediateTransactionWithBackup } = await import("../../packages/storage/src/pre-write-backup.js");
const { LATEST_SCHEMA_VERSION } = await import("../../packages/storage/src/schema-migrations.js");
const { WorkIntelligenceStore } = await import("../../packages/storage/src/store.js");
type Pending = ReturnType<typeof backupBeforeWrite>;

const folders: string[] = [];
const closers: (() => void)[] = [];
const sandboxes: InstanceType<typeof BarrierSandbox>[] = [];
afterEach(async () => {
  onLink = undefined;
  links = undefined;
  stuck.clear();
  for (const close of closers.splice(0).reverse()) {
    try {
      close();
    } catch {
      // Closed already.
    }
  }
  for (const folder of folders.splice(0)) removeLockTestFolder(folder);
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    fs.rmSync(sandbox.root, { recursive: true, force: true });
  }
});

interface Place {
  readonly root: string;
  readonly databasePath: string;
  readonly directory: string;
}
const at = (second: number): Date => new Date(Date.UTC(2030, 0, 1, 0, 0, second));
const day = (n: number): Date => new Date(Date.UTC(2030, 0, n, 12));
const keepOne = (target: Place, now?: Date) => ({ directory: target.directory, keep: 1, automaticKeep: 1, now });

function place(journal: "WAL" | "DELETE" = "WAL", root = lockTestFolder("wi-prune-groups-")): Place {
  folders.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const directory = join(root, "backups");
  const store = new WorkIntelligenceStore(databasePath, { backup: { directory } });
  fs.mkdirSync(join(root, "apiary"), { recursive: true });
  store.addProject("Apiary", join(root, "apiary"));
  store.close();
  if (journal === "DELETE") {
    const db = new DatabaseSync(databasePath);
    db.exec("PRAGMA journal_mode = DELETE");
    db.close();
  }
  fs.mkdirSync(directory, { recursive: true });
  return { root, databasePath, directory };
}

/** Lets the user `withoutWriteAccessTo` runs as write the backup folder and what is in it. */
function openTo(directory: string): void {
  fs.chmodSync(directory, 0o777);
  for (const name of fs.readdirSync(directory)) fs.chmodSync(join(directory, name), 0o666);
}

function open(target: Place, options: { readOnly?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(target.databasePath, { timeout: 0, ...options });
  closers.push(() => db.close());
  return db;
}

function names(target: Place, kind?: string): string[] {
  return listDatabaseBackups(target.databasePath, target.directory)
    .filter((backup) => kind === undefined || backup.kind === kind)
    .map((backup) => backup.fileName)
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

const PENDING = {
  project_deletion: (source: DatabaseSync, target: Place, now?: Date) =>
    backupBeforeWrite(source, target.databasePath, "project_deletion", keepOne(target, now)),
  session_deletion: (source: DatabaseSync, target: Place, now?: Date) =>
    backupBeforeWrite(source, target.databasePath, "session_deletion", keepOne(target, now)),
  import: (source: DatabaseSync, target: Place, now?: Date) =>
    backupBeforeWrite(source, target.databasePath, "import", keepOne(target, now)),
  migration: (source: DatabaseSync, target: Place, now?: Date) =>
    backupDatabaseBeforeMigration(source, target.databasePath, LATEST_SCHEMA_VERSION, keepOne(target, now) as never),
} as const;
type PendingKind = keyof typeof PENDING;

/** A backup taken as a write takes it: `writer` holds the write lock, nothing written yet, the transaction still open. */
function pendingUnder(
  writer: DatabaseSync,
  target: Place,
  kind: PendingKind,
  now?: Date,
  begin = "BEGIN IMMEDIATE",
): Pending {
  writer.exec(begin);
  const pending = backupFromSeparateReader(target.databasePath, (source) => PENDING[kind](source, target, now));
  closers.push(() => pending.close());
  return pending;
}

/** Every way a backup no write follows is made, each run twice so that its second run has something to rank out. */
const STANDALONE: Record<string, (target: Place) => { group: string; made: string[] }> = {
  "the App's backup worker, manual (read-only connection)": (target) => {
    const made = [1, 2].map((n) => {
      const worker = new BackupExportStore(target.databasePath, {
        expectedSchemaVersion: LATEST_SCHEMA_VERSION,
        backup: keepOne(target, at(10 + n)) as never,
      });
      try {
        return worker.createBackup().created.fileName;
      } finally {
        worker.close();
      }
    });
    return { group: "manual", made };
  },
  "the App's backup worker, automatic (read-only connection)": (target) => {
    const worker = new BackupExportStore(target.databasePath, {
      expectedSchemaVersion: LATEST_SCHEMA_VERSION,
      backup: keepOne(target),
    });
    try {
      return { group: "automatic", made: [1, 2].map((n) => worker.backupIfDue(day(n))!.created.fileName) };
    } finally {
      worker.close();
    }
  },
  "a writable connection, manual": (target) => ({
    group: "manual",
    made: [1, 2].map(
      (n) => backupDatabase(open(target), target.databasePath, keepOne(target, at(10 + n))).created.fileName,
    ),
  }),
  "the backup before maintenance": (target) => ({
    group: "maintenance",
    made: [1, 2].map(
      () => backupDatabaseBeforeMaintenance(open(target), target.databasePath, keepOne(target)).created.fileName,
    ),
  }),
};

describe("G: no retention group mixes pending and standalone backups, so pruning takes no lock", () => {
  for (const journal of ["WAL", "DELETE"] as const) {
    for (const kind of Object.keys(PENDING) as PendingKind[]) {
      for (const [entry, run] of Object.entries(STANDALONE)) {
        it(`${journal}: a pending ${kind} backup outlives ${entry}, which still prunes to its kept count`, () => {
          const target = place(journal);
          const writer = open(target);
          const pending = pendingUnder(writer, target, kind, at(1));
          const { group, made } = run(target);
          // The pending backup is there, whole, as its writer's transaction found the database.
          expect(names(target)).toContain(pending.fileName);
          expect(projectsIn(join(target.directory, pending.fileName))).toBe(1);
          // The write lock held elsewhere did not stop the standalone group's own prune: K = 1 of it is left.
          expect(names(target, group)).toEqual([made[1]]);
          writer.exec("ROLLBACK");
        });
      }
    }
  }

  it("on a database this user cannot write, a backup still prunes its group and leaves another program's pending backup", () => {
    const target = place();
    const writer = open(target);
    const pending = pendingUnder(writer, target, "project_deletion", at(1));
    openTo(target.directory);
    const made = withoutWriteAccessTo(target.root, [target.databasePath], () => {
      return [1, 2, 3].map((n) => {
        const mine = new DatabaseSync(target.databasePath, { timeout: 0 });
        try {
          return backupDatabase(mine, target.databasePath, keepOne(target, at(10 + n))).created.fileName;
        } finally {
          mine.close();
        }
      });
    });
    expect(names(target, "manual")).toEqual([made[2]]);
    expect(names(target)).toContain(pending.fileName);
    writer.exec("ROLLBACK");
  });

  it("while another connection holds EXCLUSIVE on a rollback-journal file no backup is made and the folder is untouched", () => {
    const target = place("DELETE");
    const old = backupDatabase(open(target), target.databasePath, keepOne(target, at(1))).created.fileName;
    const writer = open(target);
    writer.exec("BEGIN EXCLUSIVE");
    expect(() => backupDatabase(open(target, { readOnly: true }), target.databasePath, keepOne(target, at(2)))).toThrow(
      /locked|busy/i,
    );
    expect(fs.readdirSync(target.directory)).toEqual([old]);
    writer.exec("ROLLBACK");
  });

  it("while another connection holds BEGIN EXCLUSIVE on a WAL file a backup is made and prunes; a pending one stays", () => {
    const target = place("WAL");
    const old = backupDatabase(open(target), target.databasePath, keepOne(target, at(1))).created.fileName;
    const writer = open(target);
    const pending = pendingUnder(writer, target, "project_deletion", at(2), "BEGIN EXCLUSIVE");
    const made = backupDatabase(open(target, { readOnly: true }), target.databasePath, keepOne(target, at(3)));
    expect(names(target)).toEqual([made.created.fileName, pending.fileName].sort());
    expect(names(target)).not.toContain(old);
    writer.exec("ROLLBACK");
  });
});

/** A child process of its own, through the repository's TypeScript: its exit code with what it printed. */
function inAnotherProcess(sandbox: InstanceType<typeof BarrierSandbox>, target: Place, args: string[]): string {
  const run = spawnSync(process.execPath, ["--import", sandbox.loaderUrl, ...args], {
    env: sandbox.environment({ WORK_INTELLIGENCE_BACKUP_DIR: target.directory }),
    encoding: "utf8",
    timeout: 60_000,
  });
  return `exit ${run.status}: ${run.stdout.trim()} ${run.stderr.trim()}`;
}

const STORE_BACKUP = `
  const { WorkIntelligenceStore } = await import(${JSON.stringify(pathToFileURL(join(REPOSITORY_ROOT, "packages/storage/src/store.ts")).href)});
  const [databasePath, directory] = process.argv.slice(-2);
  try {
    const store = new WorkIntelligenceStore(databasePath, { backup: { directory } });
    try { console.log("made " + store.createBackup().created.fileName); } finally { store.close(); }
  } catch (error) { console.log("refused " + (error.code ?? "") + " " + error.message); process.exitCode = 1; }
`;

describe("G: a standalone backup a write follows is made under a lock that keeps other backups out", () => {
  // M-a: the moment is the restored file published at the database's name, with the replaced set (whose copy the safety
  // backup is) not yet removed and X still held; the attempts come from a second process, which X excludes (in this
  // process the restore's X lets opens of the name through, E3), and each must be refused by a lock, not by a missing file.
  it("between a restore publishing its file and the removal of what it replaced, another process makes no backup", () => {
    const sandbox = new BarrierSandbox();
    sandboxes.push(sandbox);
    const target = place("WAL", sandbox.root);
    expect(target.databasePath).toBe(sandbox.databasePath);
    const source = backupDatabase(open(target), target.databasePath, { directory: target.directory, now: at(1) });
    for (const close of closers.splice(0)) close();
    const restore = () =>
      restoreDatabase({
        source: join(target.directory, source.created.fileName),
        databasePath: target.databasePath,
        upgradeAllowedAt: databaseName(target.databasePath),
        backup: { directory: target.directory },
        initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"),
      });
    // A connection that could back the database up holds S for as long as it is open, so X is not given beside it.
    const worker = new BackupExportStore(target.databasePath, {
      expectedSchemaVersion: LATEST_SCHEMA_VERSION,
      backup: keepOne(target),
    });
    expect(restore).toThrow(expect.objectContaining({ code: "RESTORE_DATABASE_IN_USE" }));
    worker.close();
    let safety: string | undefined;
    let moment: { published: boolean; replaced: string[]; answers: string[] } | undefined;
    const watch = (): void => {
      if (safety === undefined) {
        safety = names(target).find((name) => name !== source.created.fileName);
        onLink = watch;
        return;
      }
      // The link after the safety backup took its name: the restored file's.
      moment = {
        published: fs.existsSync(target.databasePath),
        replaced: fs.readdirSync(target.root).filter((name) => name.includes(".replaced-")),
        answers: [
          inAnotherProcess(sandbox, target, [join(REPOSITORY_ROOT, "apps/server/src/cli.ts"), "backup"]),
          inAnotherProcess(sandbox, target, [
            "--input-type=module",
            "-e",
            STORE_BACKUP,
            target.databasePath,
            target.directory,
          ]),
          inAnotherProcess(sandbox, target, [join(REPOSITORY_ROOT, "apps/server/src/cli.ts"), "maintain"]),
        ],
      };
    };
    onLink = watch;
    const restored = restore();
    expect(safety).toBe(restored.safetyBackup);
    expect(moment?.published).toBe(true);
    expect(moment?.replaced.length).toBeGreaterThan(0);
    for (const answer of moment!.answers) {
      expect(answer).not.toMatch(/^exit 0/);
      expect(answer).toMatch(/database is locked|無法取得獨佔鎖|could not be locked for exclusive use/);
      expect(answer).not.toMatch(/NEEDS_RECOVERY|找不到|No database was found/);
    }
    expect(names(target).sort()).toEqual([source.created.fileName, restored.safetyBackup].sort());
  }, 120_000);
});

/*
 * M-b, rule W for the pending groups: a writer shows its write lock on its own connection before its backup takes a name
 * (`runImmediateTransactionWithBackup`). On a file this user cannot write, `BEGIN IMMEDIATE` succeeds as a read
 * transaction; that writer must not publish into a group whose backup another writer is still using. The probe changes
 * nothing, because the transaction it runs in commits.
 */
function deletionWithBackup(db: DatabaseSync, target: Place): string {
  return runImmediateTransactionWithBackup(
    db,
    target.databasePath,
    { kind: "project_deletion", options: keepOne(target, at(9)), failed: (error) => error as Error },
    (backUp) => {
      const name = backUp();
      db.prepare("DELETE FROM projects").run();
      return name ?? "no backup";
    },
  );
}

function freePages(db: DatabaseSync): number {
  return (db.prepare("PRAGMA freelist_count").get() as { freelist_count: number }).freelist_count;
}

describe("W for the pending groups: a writer that cannot write publishes no backup", () => {
  for (const journal of ["WAL", "DELETE"] as const) {
    it(`${journal}: a writer on a file this user cannot write is refused before its backup takes a name`, () => {
      const target = place(journal);
      const writer = open(target);
      const pending = pendingUnder(writer, target, "project_deletion", at(1));
      const before = names(target);
      openTo(target.directory);
      links = [];
      const failure = withoutWriteAccessTo(target.root, [target.databasePath], () => {
        const mine = new DatabaseSync(target.databasePath, { timeout: 0 });
        try {
          deletionWithBackup(mine, target);
          return undefined;
        } catch (error) {
          return error as { errcode?: number; message?: string };
        } finally {
          mine.close();
        }
      });
      expect(failure).toMatchObject({ errcode: 8 });
      expect(links).toEqual([]);
      expect(names(target)).toEqual(before);
      writer.exec("COMMIT");
      pending.keep();
      expect(names(target)).toEqual([pending.fileName]);
    });
  }

  it("a writable writer makes its backup, commits, and prunes its group", () => {
    const target = place();
    const writer = open(target);
    const old = backupDatabase(writer, target.databasePath, keepOne(target, at(1))).created.fileName;
    const earlier = pendingUnder(writer, target, "project_deletion", at(2));
    writer.exec("COMMIT");
    earlier.close();
    const made = deletionWithBackup(writer, target);
    expect(names(target)).toEqual([made, old].sort());
    expect(projectsIn(join(target.directory, made))).toBe(1);
    expect(projectsIn(target.databasePath)).toBe(0);
  });

  it.each(["WAL", "DELETE"] as const)(
    "%s: on a file in incremental auto-vacuum mode with free pages the probe frees none and writes nothing",
    (journal) => {
      const target = place(journal);
      const setup = new DatabaseSync(target.databasePath);
      setup.exec("PRAGMA auto_vacuum = INCREMENTAL; VACUUM; CREATE TABLE ballast(b BLOB)");
      const fill = setup.prepare("INSERT INTO ballast VALUES (randomblob(3000))");
      for (let n = 0; n < 20; n += 1) fill.run();
      setup.exec("DROP TABLE ballast");
      if (journal === "WAL") setup.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      const free = freePages(setup);
      setup.close();
      expect(free).toBeGreaterThan(0);
      const bytes = fs.readFileSync(target.databasePath);
      const db = open(target);
      const made = runImmediateTransactionWithBackup(
        db,
        target.databasePath,
        { kind: "project_deletion", options: keepOne(target, at(9)), failed: (error) => error as Error },
        (backUp) => backUp(),
      );
      expect(names(target)).toEqual([made]);
      expect(freePages(db)).toBe(free);
      expect(fs.readFileSync(target.databasePath).equals(bytes)).toBe(true);
      if (journal === "WAL") expect(fs.statSync(`${target.databasePath}-wal`).size).toBe(0);
    },
  );
});

describe("a backup that has its name is made, whatever its prune could remove (K + f)", () => {
  it("a standalone backup whose ranked-out file cannot be removed succeeds; the file stays and the next one removes it", () => {
    const target = place();
    const db = open(target);
    const old = backupDatabase(db, target.databasePath, keepOne(target, at(1))).created.fileName;
    stuck.add(old);
    const made = backupDatabase(db, target.databasePath, keepOne(target, at(2)));
    expect(made.backups.map((backup) => backup.fileName).sort()).toEqual([made.created.fileName, old].sort());
    expect(names(target)).toHaveLength(1 + 1);
    stuck.clear();
    const next = backupDatabase(db, target.databasePath, keepOne(target, at(3)));
    expect(names(target)).toEqual([next.created.fileName]);
  });

  it("a restore whose ranked-out safety backup cannot be removed succeeds, and the next restore removes it", () => {
    const target = place();
    const source = backupDatabase(open(target), target.databasePath, { ...keepOne(target), now: at(1) }).created;
    for (const close of closers.splice(0)) close();
    const restore = (): string =>
      restoreDatabase({
        source: join(target.directory, source.fileName),
        databasePath: target.databasePath,
        upgradeAllowedAt: databaseName(target.databasePath),
        backup: keepOne(target),
        initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"),
      }).safetyBackup!;
    const old = restore();
    stuck.add(old);
    const made = restore();
    expect(names(target, "restore")).toEqual([old, made].sort());
    stuck.clear();
    const next = restore();
    expect(names(target)).toEqual([source.fileName, next].sort());
  });

  it("a pending backup's prune does the same, and removes the rest of what it ranked out", () => {
    const target = place();
    const db = open(target);
    const kept = [1, 2].map((second) => {
      const pending = pendingUnder(db, target, "project_deletion", at(second));
      db.exec("COMMIT");
      pending.close();
      return pending.fileName;
    });
    stuck.add(kept[1]!);
    const pending = pendingUnder(db, target, "project_deletion", at(3));
    db.exec("COMMIT");
    const result = pending.keep();
    expect(result.backups.map((backup) => backup.fileName).sort()).toEqual([kept[1], pending.fileName].sort());
    expect(names(target)).toEqual([kept[1], pending.fileName].sort());
  });
});

describe("a pending group's backups are published one writer at a time (P under the write lock)", () => {
  it("a committed deletion's prune leaves the next deletion's pending backup, even one named older (clock set back)", () => {
    const target = place();
    const a = open(target);
    const b = open(target);
    const first = pendingUnder(a, target, "project_deletion", at(30));
    a.exec("COMMIT");
    first.keep();
    const pendingA = pendingUnder(a, target, "project_deletion", at(40));
    a.exec("COMMIT");
    // B takes the lock and its backup before A prunes; its name sorts before every other one's.
    const pendingB = pendingUnder(b, target, "project_deletion", at(5));
    pendingA.keep();
    expect(names(target)).toEqual([pendingA.fileName, pendingB.fileName].sort());
    b.exec("COMMIT");
    pendingB.keep();
    expect(names(target)).toEqual([pendingB.fileName]);
  });

  it("a deletion that prunes late, after a later deletion finished whole, removes nothing of that one", () => {
    const target = place();
    const a = open(target);
    const b = open(target);
    const pendingA = pendingUnder(a, target, "project_deletion", at(40));
    a.exec("COMMIT");
    const pendingB = pendingUnder(b, target, "project_deletion", at(50));
    b.exec("COMMIT");
    pendingB.keep();
    pendingA.keep();
    expect(names(target)).toEqual([pendingB.fileName]);
  });

  it("project deletion backups keep their own count: manual backups neither push them out nor are pushed out by them", () => {
    const target = place();
    const db = open(target);
    const manual = backupDatabase(db, target.databasePath, keepOne(target, at(1))).created.fileName;
    const deletions = [2, 3].map((second) => {
      const pending = pendingUnder(db, target, "project_deletion", at(second));
      db.exec("COMMIT");
      pending.keep();
      return pending.fileName;
    });
    const later = backupDatabase(db, target.databasePath, keepOne(target, at(4))).created.fileName;
    expect(names(target)).toEqual([later, deletions[1]].sort());
    expect(names(target)).not.toContain(manual);
  });
});

describe("splitting the group removes nothing sooner (rank_new(b) ≤ rank_old(b))", () => {
  // Manual and project deletion backups interleaved in time, K = 2. The old rule ranked them as one group in the folder's
  // order; each new backup must leave every file the old rule would have left, and may leave more.
  it.each(["manual", "project_deletion"] as const)("a %s backup keeps every file the shared group kept", (kind) => {
    const target = place();
    const db = open(target);
    const k = { directory: target.directory, keep: 2, automaticKeep: 2 };
    for (const [second, made] of [
      [1, "manual"],
      [2, "project_deletion"],
      [3, "manual"],
      [4, "project_deletion"],
      [5, "project_deletion"],
      [6, "manual"],
    ] as const) {
      if (made === "manual") backupDatabase(db, target.databasePath, { ...k, now: at(second), keep: 99 });
      else {
        const options = { ...k, keep: 99, now: at(second) };
        const pending = backupFromSeparateReader(target.databasePath, (source) =>
          backupBeforeWrite(source, target.databasePath, "project_deletion", options),
        );
        pending.close();
      }
    }
    // The old rule: the folder's order over both kinds, the newest K − 1 stay beside the new one.
    const oldKept = listDatabaseBackups(target.databasePath, target.directory)
      .filter((backup) => backup.kind === "manual" || backup.kind === "deletion")
      .slice(0, k.keep - 1)
      .map((backup) => backup.fileName);
    let created: string;
    if (kind === "manual") created = backupDatabase(db, target.databasePath, { ...k, now: at(7) }).created.fileName;
    else {
      const options = { ...k, now: at(7) };
      db.exec("BEGIN IMMEDIATE");
      const pending = backupFromSeparateReader(target.databasePath, (source) =>
        backupBeforeWrite(source, target.databasePath, "project_deletion", options),
      );
      db.exec("COMMIT");
      created = pending.keep().created.fileName;
    }
    const left = names(target);
    expect(left).toContain(created);
    for (const name of oldKept) expect(left).toContain(name);
    // Each group holds K.
    expect(names(target, kind === "manual" ? "manual" : "deletion")).toHaveLength(k.keep);
  });
});

describe("W for the maintenance lock: shown to be held before the backup", () => {
  it("a database this user cannot write is refused as read-only, and the backups are as they were", () => {
    const target = place();
    const seed = open(target);
    const before = [1, 2, 3].map(
      (second) =>
        backupDatabase(seed, target.databasePath, { directory: target.directory, now: at(second) }).created.fileName,
    );
    seed.close();
    openTo(target.directory);
    const codes = withoutWriteAccessTo(target.root, [target.databasePath], () => {
      return [1, 2, 3].map(() => {
        try {
          maintainDatabase({ databasePath: target.databasePath, backup: { directory: target.directory } });
          return "done";
        } catch (error) {
          return (error as { code?: string }).code;
        }
      });
    });
    expect(codes).toEqual(["DATABASE_READ_ONLY", "DATABASE_READ_ONLY", "DATABASE_READ_ONLY"]);
    expect(fs.readdirSync(target.directory).sort()).toEqual(before.sort());
  });

  it("a failure SQLite ended the transaction on goes up as it is, not as the ROLLBACK that then has nothing to end", () => {
    const failure = Object.assign(new Error("disk I/O error"), { errcode: 10 });
    const db = {
      isTransaction: false,
      exec: (sql: string) => {
        if (sql === "ROLLBACK") throw new Error("cannot rollback - no transaction is active");
      },
      prepare: () => {
        throw failure;
      },
    };
    expect(() => acquireMaintenanceLock(db as never, (error) => new Error("lock", { cause: error }))).toThrow(
      expect.objectContaining({ message: "lock", cause: failure }),
    );
  });

  it("a ROLLBACK that fails after a refused proof does not hide the refusal", () => {
    const db = {
      isTransaction: true,
      exec: (sql: string) => {
        if (sql === "ROLLBACK") throw new Error("disk I/O error");
      },
      prepare: () => ({
        get: () => {
          throw Object.assign(new Error("attempt to write a readonly database"), { errcode: 8 });
        },
      }),
    };
    expect(() => acquireMaintenanceLock(db as never, () => new Error("in use"))).toThrow(
      expect.objectContaining({ code: "DATABASE_READ_ONLY" }),
    );
  });

  it("an upgrade in exclusive locking mode (maintenance of an older file) this user cannot write makes no backup", () => {
    const target = place("DELETE");
    fs.copyFileSync(
      copySample(join(REPOSITORY_ROOT, "tests/fixtures/upgrade/schema-46.sqlite")).databasePath,
      target.databasePath,
    );
    const before = [1, 2].map(
      (second) =>
        backupDatabase(open(target), target.databasePath, { directory: target.directory, now: at(second) }).created
          .fileName,
    );
    for (const close of closers.splice(0)) close();
    openTo(target.directory);
    links = [];
    const code = withoutWriteAccessTo(target.root, [target.databasePath], () => {
      try {
        maintainDatabase({ databasePath: target.databasePath, backup: { directory: target.directory, keep: 1 } });
        return "done";
      } catch (error) {
        return (error as { code?: string }).code;
      }
    });
    expect(code).toBe("DATABASE_READ_ONLY");
    expect(links).toEqual([]);
    expect(fs.readdirSync(target.directory).sort()).toEqual(before.sort());
  });

  it("a lock refused as read-only when it is asked for is answered as read-only too", () => {
    const db = {
      isTransaction: false,
      exec: () => {
        throw Object.assign(new Error("attempt to write a readonly database"), { errcode: 8 });
      },
    };
    expect(() => acquireMaintenanceLock(db as never, () => new Error("in use"))).toThrow(
      expect.objectContaining({ code: "DATABASE_READ_ONLY" }),
    );
  });

  it.each(["DELETE", "WAL"] as const)(
    "on a writable %s file the lock keeps every other connection out and leaves the file byte for byte",
    (journal) => {
      const target = place(journal);
      const bytes = fs.readFileSync(target.databasePath);
      const db = open(target);
      acquireMaintenanceLock(db, (error) => error as Error);
      expect(() => open(target, { readOnly: true }).prepare("SELECT COUNT(*) FROM projects").get()).toThrow(
        /locked|busy/,
      );
      expect(fs.readdirSync(target.root).filter((name) => name.endsWith("-journal"))).toEqual([]);
      db.close();
      expect(fs.readFileSync(target.databasePath).equals(bytes)).toBe(true);
    },
  );
});
