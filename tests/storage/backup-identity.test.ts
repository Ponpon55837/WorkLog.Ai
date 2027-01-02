import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { backupDatabaseBeforeMigration, backupFromSeparateReader } from "../../packages/storage/src/backup.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import type { DatabaseInitializationError } from "../../packages/storage/src/database-connection.js";
import {
  acquireMaintenanceLock,
  initializeWorkIntelligenceDatabase,
} from "../../packages/storage/src/database-initialization.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/** While set, an upgrade here cannot announce itself, as where the lock file cannot be written, so another may overlap it. */
const announcement = vi.hoisted(() => ({ refused: false }));
vi.mock("../../packages/storage/src/database-open.js", async (original) => {
  const module = await original<typeof import("../../packages/storage/src/database-open.js")>();
  const announceLongWrite: typeof module.announceLongWrite = (path, attemptMs) =>
    announcement.refused ? undefined : module.announceLongWrite(path, attemptMs);
  return { ...module, announceLongWrite };
});

const FIXTURE = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
/** The first version the fixture lacks, which its upgrade backups are named after. */
const VERSION = 47;
const LOCK_BYTE = 2 ** 30;
/** A statement the upgrade runs first after its backup. */
const AFTER_BACKUP = "CREATE TABLE IF NOT EXISTS sessions";
const MiB = 2 ** 20;
const directories: string[] = [];

/** One upgrade in a process of its own, by the built package; prints the most memory it held, in KiB. */
const UPGRADE = `
  const { openDatabaseConnection } = await import(${JSON.stringify(dist("database-connection"))});
  const { initializeWorkIntelligenceDatabase } = await import(${JSON.stringify(dist("database-initialization"))});
  const db = openDatabaseConnection(process.argv[1]);
  initializeWorkIntelligenceDatabase(db, process.argv[1], { directory: process.argv[2] });
  db.close();
  console.log(process.resourceUsage().maxRSS);`;

function dist(module: string): string {
  return new URL(`../../packages/storage/dist/${module}.js`, import.meta.url).href;
}

afterEach(() => {
  vi.restoreAllMocks();
  announcement.refused = false;
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function oldFile() {
  const root = makeTemporaryDirectory("backup-identity-");
  directories.push(root);
  const databasePath = join(root, "work.sqlite");
  copyFileSync(FIXTURE, databasePath);
  return { databasePath, directory: join(root, "backups") };
}

type Old = ReturnType<typeof oldFile>;

/** Calls `at` on this connection when the upgrade reaches its first statement after the backup. */
function atAfterBackup(db: DatabaseSync, at: () => void): void {
  const exec = db.exec.bind(db);
  db.exec = (sql: string) => {
    if (sql.includes(AFTER_BACKUP)) at();
    exec(sql);
  };
}

const edit = ({ databasePath }: Old, sql: string) => {
  const db = new DatabaseSync(databasePath);
  db.exec(sql);
  db.close();
};

/** An upgrade whose first statement after its backup fails; answers with its error. */
function failure({ databasePath, directory }: Old): DatabaseInitializationError {
  const db = openDatabaseConnection(databasePath);
  atAfterBackup(db, () => {
    throw new Error("injected migration failure");
  });
  let thrown: unknown;
  try {
    initializeWorkIntelligenceDatabase(db, databasePath, { directory });
  } catch (error) {
    thrown = error;
  } finally {
    db.close();
  }
  expect(thrown).toMatchObject({ code: "DATABASE_MIGRATION_FAILED" });
  return thrown as DatabaseInitializationError;
}

/** The same; answers with the backups then in the folder. */
function failedUpgrade(old: Old): string[] {
  failure(old);
  return readdirSync(old.directory).sort();
}

/** The pre-upgrade backup of the file as it is, read as an upgrade reads it; no upgrade is attempted. */
function seedBackup({ databasePath, directory }: Old): string {
  return backupFromSeparateReader(databasePath, (reader) => {
    const backup = backupDatabaseBeforeMigration(reader, databasePath, VERSION, { directory });
    backup.close();
    return backup.fileName;
  });
}

const rename = (old: Old, name: string) => edit(old, `UPDATE projects SET name = '${name}'`);

/** One backup of each state named. */
const seedStates = (old: Old, ...names: string[]) =>
  names.map((name) => {
    rename(old, name);
    return seedBackup(old);
  });

const nameIn = (databasePath: string) => {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  const { name } = db.prepare("SELECT name FROM projects LIMIT 1").get() as { name: string };
  db.close();
  return name;
};

const contents = (directory: string) =>
  readdirSync(directory)
    .sort()
    .map((name) => [name, readFileSync(join(directory, name)).toString("base64")]);

describe("an upgrade uses the backup of the same state again (#676)", () => {
  it.each(["WAL", "DELETE"])("writes one backup for any number of attempts on an unchanged file (%s)", (mode) => {
    const old = oldFile();
    edit(old, `PRAGMA journal_mode = ${mode}`);
    const first = failedUpgrade(old);
    expect(first).toHaveLength(1);
    const before = contents(old.directory);
    const { mtimeMs } = statSync(join(old.directory, first[0]!));
    expect(failedUpgrade(old)).toEqual(first);
    expect(failedUpgrade(old)).toEqual(first);
    expect(contents(old.directory)).toEqual(before);
    expect(statSync(join(old.directory, first[0]!)).mtimeMs).toBe(mtimeMs);
  });

  it("writes another when only the WAL holds the change", () => {
    const old = oldFile();
    edit(old, "PRAGMA journal_mode = WAL");
    const reader = new DatabaseSync(old.databasePath, { readOnly: true });
    try {
      reader.exec("BEGIN");
      reader.prepare("SELECT count(*) FROM projects").get();
      edit(old, "UPDATE projects SET name = 'one'");
      expect(failedUpgrade(old)).toHaveLength(1);
      edit(old, "UPDATE projects SET name = 'two'");
      expect(failedUpgrade(old)).toHaveLength(2);
    } finally {
      reader.close();
    }
  });

  it("writes another when a stored letter of the backup changed, which quick_check cannot see", () => {
    const old = oldFile();
    const [name] = failedUpgrade(old);
    const file = join(old.directory, name!);
    const bytes = readFileSync(file);
    const at = bytes.lastIndexOf("Synthetic alpha");
    bytes[at] = bytes[at]! ^ 1;
    writeFileSync(file, bytes);
    const damaged = new DatabaseSync(file, { readOnly: true });
    expect(damaged.prepare("PRAGMA quick_check").get()).toEqual({ quick_check: "ok" });
    damaged.close();
    expect(failedUpgrade(old)).toHaveLength(2);
  });

  it("writes another when a byte past the first block of the backup changed", () => {
    const old = oldFile();
    edit(old, "CREATE TABLE padding (x); INSERT INTO padding VALUES (zeroblob(3145728))");
    const [name] = failedUpgrade(old);
    const file = join(old.directory, name!);
    const bytes = readFileSync(file);
    // The middle of a page of zeros, 1 MiB before the end.
    const at = Math.floor((bytes.length - MiB) / 4096) * 4096 + 2048;
    expect(at).toBeGreaterThan(MiB);
    expect(bytes[at]).toBe(0);
    bytes[at] = 1;
    writeFileSync(file, bytes);
    expect(failedUpgrade(old)).toHaveLength(2);
  });

  it("writes one beside a backup of another kind, even with the same bytes", () => {
    const old = oldFile();
    const [name] = failedUpgrade(old);
    const manual = name!.replace(/-pre-migration-v\d+-/, "-manual-");
    expect(manual).not.toBe(name);
    renameSync(join(old.directory, name!), join(old.directory, manual));
    expect(failedUpgrade(old)).toHaveLength(2);
  });

  it("writes another when the name of the backup it read was given to another file meanwhile", () => {
    const old = oldFile();
    const [name] = failedUpgrade(old);
    const file = join(old.directory, name!);
    const other = Buffer.from("not the backup that was read");
    let swapped = false;
    const close = DatabaseSync.prototype.close;
    // After the last look inside the backup: its check has closed it, and the name is read once more.
    vi.spyOn(DatabaseSync.prototype, "close").mockImplementation(function (this: DatabaseSync) {
      const checked = !swapped && this.location()?.endsWith(name!);
      close.call(this);
      if (!checked) return;
      swapped = true;
      renameSync(file, join(old.directory, "..", "moved.sqlite"));
      writeFileSync(file, other);
    });
    const after = failedUpgrade(old);
    expect(swapped).toBe(true);
    expect(after).toHaveLength(2);
    expect(readFileSync(file).equals(other)).toBe(true);
  });

  it.runIf(process.platform === "linux").each(["the same", "another"])(
    "holds no backup open after an upgrade of %s state failed",
    (state) => {
      const old = oldFile();
      for (const name of ["one", "two", "three"]) {
        rename(old, name);
        seedBackup(old);
      }
      if (state === "another") edit(old, "UPDATE projects SET name = 'four'");
      expect(failedUpgrade(old)).toHaveLength(3);
      const open = readdirSync("/proc/self/fd").flatMap((fd) => {
        try {
          return [readlinkSync(`/proc/self/fd/${fd}`)];
        } catch {
          return [];
        }
      });
      expect(open.filter((path) => path.startsWith(old.directory))).toEqual([]);
    },
  );

  it("keeps two after the upgrade commits, one of them the backup it used", () => {
    const old = oldFile();
    const first = seedBackup(old);
    seedStates(old, "one", "two");
    expect(readdirSync(old.directory)).toHaveLength(3);
    // Back to the first state, whose backup is the oldest: it is the one used and it stays.
    copyFileSync(FIXTURE, old.databasePath);
    const upgraded = openDatabaseConnection(old.databasePath);
    initializeWorkIntelligenceDatabase(upgraded, old.databasePath, { directory: old.directory });
    upgraded.close();
    const kept = readdirSync(old.directory);
    expect(kept).toHaveLength(2);
    expect(kept).toContain(first);
  });

  it("uses the first backup again when the data was changed and changed back", () => {
    const old = oldFile();
    const first = failedUpgrade(old);
    const away = "UPDATE projects SET name = name || '!'";
    const back = "UPDATE projects SET name = substr(name, 1, length(name) - 1)";
    // Every write is counted in the database too, so the count is put back with the text.
    edit(old, `${away}; UPDATE change_revisions SET data_revision = data_revision + 1`);
    const second = failedUpgrade(old);
    expect(second).toHaveLength(2);
    const db = new DatabaseSync(old.databasePath);
    const { n } = db.prepare("SELECT data_revision AS n FROM change_revisions").get() as { n: number };
    db.exec(back);
    const fresh = new DatabaseSync(FIXTURE, { readOnly: true });
    const start = fresh.prepare("SELECT data_revision AS n FROM change_revisions").get() as { n: number };
    fresh.close();
    expect(n).toBeGreaterThan(start.n);
    db.prepare("UPDATE change_revisions SET data_revision = ?").run(start.n);
    db.close();
    expect(failedUpgrade(old)).toEqual(second);
    expect(second).toContain(first[0]);
  });

  it("clears the staging folder of a killed attempt when it uses a backup again", () => {
    const old = oldFile();
    const first = failedUpgrade(old);
    // Killed between the backup taking its name and its staging folder going: a second link to the backup is left.
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    const left = join(old.directory, `.wi-${pid}-00000000-0000-0000-0000-000000000000.tmp`);
    mkdirSync(left);
    linkSync(join(old.directory, first[0]!), join(left, "snapshot.sqlite"));
    expect(failedUpgrade(old)).toEqual(first);
    expect(statSync(join(old.directory, first[0]!)).nlink).toBe(1);
  });

  it("needs no more memory for a larger database", () => {
    const peakOf = (padding: number) => {
      const old = oldFile();
      const db = new DatabaseSync(old.databasePath);
      db.exec(`PRAGMA synchronous = OFF; CREATE TABLE padding (x)`);
      if (padding > 0) db.prepare("INSERT INTO padding VALUES (zeroblob(?))").run(padding);
      db.close();
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", UPGRADE, old.databasePath, old.directory], {
        encoding: "utf8",
      });
      expect(run.stderr).toBe("");
      return Number(run.stdout) * 1024;
    };
    expect(peakOf(256 * MiB) - peakOf(0)).toBeLessThan(100 * MiB);
  });

  /*
   * Past 1 GiB the file has the lock-byte page, which another handle cannot read on Windows while the lock is held. Runs
   * on the Windows check (and with WI_LARGE_DATABASE=1): about 3.3 GiB of temporary disk.
   */
  it.runIf(process.platform === "win32" || process.env.WI_LARGE_DATABASE === "1")(
    "keeps one backup of a file past the lock-byte page",
    () => {
      const old = oldFile();
      const db = new DatabaseSync(old.databasePath);
      db.exec("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; CREATE TABLE padding (x)");
      const pad = db.prepare("INSERT INTO padding VALUES (zeroblob(?))");
      for (let part = 0; part < 5; part += 1) pad.run(210 * 2 ** 20);
      db.exec("PRAGMA journal_mode = DELETE");
      db.close();
      expect(statSync(old.databasePath).size).toBeGreaterThan(LOCK_BYTE);
      const first = failedUpgrade(old);
      expect(first).toHaveLength(1);
      const started = performance.now();
      expect(failedUpgrade(old)).toEqual(first);
      console.info(`a retry past the lock-byte page took ${((performance.now() - started) / 1000).toFixed(1)} s`);
    },
    300_000,
  );
});

describe("failed upgrades in a row keep a bounded number of backups", () => {
  const KEPT = "更新前的備份已保留";
  const WITHDRAWN = "這次沒有多留一份";

  it.each(["WAL", "DELETE"])("twelve writes, each with a failed upgrade after it, leave two (%s)", (mode) => {
    const old = oldFile();
    edit(old, `PRAGMA journal_mode = ${mode}`);
    const answers = Array.from({ length: 12 }, (_, turn) => {
      rename(old, `state ${turn}`);
      const error = failure(old);
      expect(error.message.includes(KEPT)).toBe(turn < 2);
      expect(error.message.includes(WITHDRAWN)).toBe(turn >= 2);
      expect(error.upgrade).toEqual({ database: "unchanged", backup: turn < 2 ? "kept" : "none" });
      return readdirSync(old.directory).sort();
    });
    expect(answers.map((names) => names.length)).toEqual([1, ...Array<number>(11).fill(2)]);
    expect(answers.at(-1)).toEqual(answers[1]);
    // The cause has gone: the upgrade goes through, with a backup of the state it started from among the two kept.
    const db = openDatabaseConnection(old.databasePath);
    initializeWorkIntelligenceDatabase(db, old.databasePath, { directory: old.directory });
    db.close();
    const kept = readdirSync(old.directory);
    expect(kept).toHaveLength(2);
    expect(kept.map((name) => nameIn(join(old.directory, name)))).toContain("state 11");
  });

  it("removes none of more backups than it needs", () => {
    const old = oldFile();
    const seeded = seedStates(old, "one", "two", "three").sort();
    rename(old, "four");
    expect(failedUpgrade(old)).toEqual(seeded);
  });

  it("keeps the backup it used again, whatever else is there", () => {
    const old = oldFile();
    const seeded = seedStates(old, "one", "two", "three").sort();
    const error = failure(old);
    expect(readdirSync(old.directory).sort()).toEqual(seeded);
    expect(error.message).toContain(KEPT);
    expect(error.upgrade?.backup).toBe("kept");
  });

  it.each([
    [
      // Its header and its lineage read as before; only quick_check tells.
      "damaged",
      (old: Old, [first]: string[]) => {
        const path = join(old.directory, first!);
        const bytes = readFileSync(path);
        bytes.fill(0xff, 100 * 4096, 101 * 4096);
        writeFileSync(path, bytes);
        const db = new DatabaseSync(path, { readOnly: true });
        expect(db.prepare("SELECT count(*) AS n FROM schema_migrations").get()).toEqual({ n: 46 });
        expect(db.prepare("PRAGMA quick_check(1)").get()).not.toEqual({ quick_check: "ok" });
        db.close();
      },
    ],
    [
      "of another database",
      (old: Old, [first]: string[]) => {
        const db = new DatabaseSync(join(old.directory, first!));
        db.exec("UPDATE schema_migrations SET applied_at = '2020-01-01T00:00:00.000Z' WHERE version = 1");
        db.close();
      },
    ],
    [
      "of another version",
      (old: Old, [first]: string[]) =>
        renameSync(join(old.directory, first!), join(old.directory, first!.replace(`-v${VERSION}-`, "-v40-"))),
    ],
  ])("does not count a backup %s, and leaves it", (_label, change) => {
    const old = oldFile();
    change(old, seedStates(old, "one", "two"));
    const before = contents(old.directory);
    rename(old, "three");
    const error = failure(old);
    expect(error.message).toContain(KEPT);
    expect(contents(old.directory)).toEqual(expect.arrayContaining(before));
    expect(readdirSync(old.directory)).toHaveLength(3);
    // With two that count, the next one goes again.
    rename(old, "four");
    expect(failedUpgrade(old)).toHaveLength(3);
  });

  it("keeps its backup when the commit itself failed, which in WAL does not show the file unchanged", () => {
    const old = oldFile();
    edit(old, "PRAGMA journal_mode = WAL");
    seedStates(old, "one", "two");
    rename(old, "three");
    const db = openDatabaseConnection(old.databasePath);
    const exec = db.exec.bind(db);
    let failed = false;
    db.exec = (sql: string) => {
      if (sql === "COMMIT" && !failed) {
        failed = true;
        throw new Error("injected commit failure");
      }
      exec(sql);
    };
    try {
      expect(() => initializeWorkIntelligenceDatabase(db, old.databasePath, { directory: old.directory })).toThrow(
        expect.objectContaining({ upgrade: { database: "unconfirmed", backup: "kept" } }),
      );
    } finally {
      db.close();
    }
    expect(readdirSync(old.directory)).toHaveLength(3);
  });

  it("keeps its backup when another program has the write lock by then", () => {
    const old = oldFile();
    seedStates(old, "one", "two");
    rename(old, "three");
    const db = openDatabaseConnection(old.databasePath);
    const other = new DatabaseSync(old.databasePath, { timeout: 0 });
    atAfterBackup(db, () => {
      throw new Error("injected migration failure");
    });
    const exec = db.exec.bind(db);
    let locked = false;
    db.exec = (sql: string) => {
      exec(sql);
      if (sql !== "ROLLBACK" || locked) return;
      other.exec("BEGIN IMMEDIATE");
      locked = true;
    };
    try {
      expect(() => initializeWorkIntelligenceDatabase(db, old.databasePath, { directory: old.directory })).toThrow(
        expect.objectContaining({ message: expect.stringContaining(KEPT) as string }),
      );
    } finally {
      other.close();
      db.close();
    }
    expect(locked).toBe(true);
    expect(readdirSync(old.directory)).toHaveLength(3);
  });

  it("keeps its backup when another process upgraded the file with it meanwhile", () => {
    const old = oldFile();
    seedStates(old, "one", "two");
    rename(old, "three");
    const db = openDatabaseConnection(old.databasePath);
    atAfterBackup(db, () => {
      throw new Error("injected migration failure");
    });
    const exec = db.exec.bind(db);
    let upgraded = false;
    announcement.refused = true;
    db.exec = (sql: string) => {
      exec(sql);
      if (sql !== "ROLLBACK" || upgraded) return;
      upgraded = true;
      const run = spawnSync(process.execPath, ["--input-type=module", "-e", UPGRADE, old.databasePath, old.directory], {
        encoding: "utf8",
      });
      expect(run.stderr).toBe("");
    };
    try {
      expect(() => initializeWorkIntelligenceDatabase(db, old.databasePath, { directory: old.directory })).toThrow();
    } finally {
      db.close();
    }
    expect(upgraded).toBe(true);
    // The two the other process kept: the one it upgraded under is the one made here.
    const kept = readdirSync(old.directory);
    expect(kept).toHaveLength(2);
    expect(kept.map((name) => nameIn(join(old.directory, name)))).toContain("three");
  });
});

/**
 * Opening and closing the live file by any other handle drops every POSIX lock this process holds on it (fcntl(2)), so
 * another program then writes under the upgrade and what it saved is lost, or the file is damaged. Asked from another
 * process after the backup: it goes red if anything on the way there does that.
 */
describe("the upgrade keeps its lock on the live file while it backs it up", () => {
  const write = (databasePath: string) =>
    spawnSync(
      process.execPath,
      [
        "-e",
        `const { DatabaseSync } = require("node:sqlite");
         const db = new DatabaseSync(process.argv[1], { timeout: 0 });
         try {
           // Takes the lock on the file itself, which in WAL a plain write does not ask for.
           db.exec("PRAGMA locking_mode = EXCLUSIVE");
           db.exec("UPDATE projects SET name = 'written by another program'");
           console.log("committed");
         } catch (error) {
           console.log(error.message);
         }
         db.close();`,
        databasePath,
      ],
      { encoding: "utf8" },
    ).stdout.trim();

  it.each([
    ["DELETE", false],
    ["WAL", false],
    ["DELETE", true],
    ["WAL", true],
  ])("another process is refused (%s, exclusive: %s)", (mode, exclusive) => {
    const old = oldFile();
    edit(old, `PRAGMA journal_mode = ${mode}`);
    const db = openDatabaseConnection(old.databasePath);
    if (exclusive) acquireMaintenanceLock(db, (error) => error as Error);
    let answer: string | undefined;
    atAfterBackup(db, () => {
      answer = write(old.databasePath);
    });
    initializeWorkIntelligenceDatabase(db, old.databasePath, { directory: old.directory });
    db.close();
    expect(answer).toBe("database is locked");
  });
});

describe("two processes upgrading the same file at once", () => {
  it("both fail, again and again, with two backups left", async () => {
    const old = oldFile();
    const failing = UPGRADE.replace(
      "initializeWorkIntelligenceDatabase(db,",
      `const exec = db.exec.bind(db);
       db.exec = (sql) => {
         if (sql.includes(${JSON.stringify(AFTER_BACKUP)})) throw new Error("injected migration failure");
         exec(sql);
       };
       $&`,
    );
    const run = () =>
      new Promise<string>((resolve) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", failing, old.databasePath, old.directory]);
        let error = "";
        child.stderr.on("data", (chunk) => (error += String(chunk)));
        child.on("close", () => resolve(error));
      });
    let withdrawn = 0;
    for (let turn = 0; turn < 6; turn += 1) {
      rename(old, `state ${turn}`);
      const before = turn === 0 ? [] : readdirSync(old.directory);
      const errors = await Promise.all([run(), run()]);
      for (const error of errors) expect(error).toContain("DATABASE_MIGRATION_FAILED");
      const after = readdirSync(old.directory);
      expect(after).toEqual(expect.arrayContaining(before));
      // One that cannot take the lock at once leaves its backup: at most one more, and the message says it is there.
      const both = errors.every((error) => error.includes("這次沒有多留一份"));
      if (both) withdrawn += 1;
      expect(after).toHaveLength(both ? before.length : before.length + 1);
      expect(both && turn < 2).toBe(false);
    }
    expect(withdrawn).toBeGreaterThan(0);
  }, 60_000);

  it("both finish, with one backup of the state they started from", async () => {
    const old = oldFile();
    const run = () =>
      new Promise<{ code: number | null; error: string }>((resolve) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", UPGRADE, old.databasePath, old.directory]);
        let error = "";
        child.stderr.on("data", (chunk) => (error += String(chunk)));
        child.on("close", (code) => resolve({ code, error }));
      });
    expect(await Promise.all([run(), run()])).toEqual([
      { code: 0, error: "" },
      { code: 0, error: "" },
    ]);
    expect(readdirSync(old.directory)).toHaveLength(1);
    const db = new DatabaseSync(old.databasePath, { readOnly: true });
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
    db.close();
  });
});
