import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  claimFailureMessage,
  inspectDatabaseBackup,
  listDatabaseBackups,
  restoreDatabase,
  RestoreDatabaseError,
} from "../../packages/storage/src/backup.js";
import { createDatabaseFile } from "../../packages/storage/src/database-file-permissions.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/** A restore's own staging directory (`stagingDirectoryName`) and the copy it builds inside it. */
const staging = vi.hoisted(() => ({
  isDirectory: (path: string) => /^\.wi-\d+-[0-9a-f-]+\.tmp$/.test(path.split(/[/\\]/).pop() ?? ""),
  isCopy: (path: string) => /[/\\]\.wi-\d+-[0-9a-f-]+\.tmp[/\\]work-intelligence\.sqlite$/.test(path),
}));

const failures = vi.hoisted(() => ({
  /** The restore's copy cannot be hard-linked to the database's name (a volume without hard links). */
  link: undefined as string | undefined,
  rename: undefined as { code: string; message: string; times: number } | undefined,
  /** The claim of the database file (its rename to `<kept>.leaving`) is refused with this errno, every time. */
  claim: undefined as string | undefined,
  /** The error object the last refused staging rename threw, so a test can tell it from a copy. */
  renameError: undefined as unknown,
  /** Renames from a kept `.replaced-` name back to the database's own name are refused with this code. */
  renameBack: undefined as string | undefined,
  /** Only the database file is refused on its way back; its side files go back. */
  renameBackMainOnly: false,
  /** A side file that went back is refused when it moves under the kept name again. */
  moveAgainRefused: false,
  returned: [] as string[],
  locked: [] as string[],
  removed: [] as string[],
  unremovable: [] as string[],
  /** A restore's staging directory cannot be removed (a scanner holding the copy in it). */
  stagingUnremovable: false,
  /** A restore's staging directory cannot be removed while `whilePresent` exists (its copy kept open once it took its place). */
  stagingUnremovableWhile: undefined as string | undefined,
  /** Paths that hold stale content right before they are emptied (SQLite deletes a WAL when its last connection closes). */
  stale: [] as string[],
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    linkSync: vi.fn((...args: Parameters<typeof actual.linkSync>) => {
      if (failures.link && staging.isCopy(String(args[0])))
        throw Object.assign(new Error(`${failures.link}: no hard links`), { code: failures.link });
      return actual.linkSync(...args);
    }),
    rmSync: vi.fn((...args: Parameters<typeof actual.rmSync>) => {
      failures.removed.push(String(args[0]));
      if (failures.unremovable.includes(String(args[0]))) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      const held = failures.stagingUnremovableWhile;
      if (
        staging.isDirectory(String(args[0])) &&
        (failures.stagingUnremovable || (held !== undefined && actual.existsSync(held)))
      ) {
        throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      }
      return actual.rmSync(...args);
    }),
    truncateSync: vi.fn((...args: Parameters<typeof actual.truncateSync>) => {
      if (failures.stale.includes(String(args[0])))
        actual.writeFileSync(args[0], "stale frames that must not be replayed");
      if (failures.locked.includes(String(args[0]))) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      return actual.truncateSync(...args);
    }),
    writeFileSync: vi.fn((...args: Parameters<typeof actual.writeFileSync>) => {
      if (failures.locked.includes(String(args[0]))) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
      return actual.writeFileSync(...args);
    }),
    renameSync: vi.fn((...args: Parameters<typeof actual.renameSync>) => {
      const failure = failures.rename;
      // Only the publish of the restore's own copy at the database's name is refused (a rename only without hard links).
      if (failure && staging.isCopy(String(args[0]))) {
        failure.times -= 1;
        if (failure.times <= 0) failures.rename = undefined;
        failures.renameError = Object.assign(new Error(failure.message), { code: failure.code });
        throw failures.renameError;
      }
      const [from, to] = [String(args[0]), String(args[1])];
      if (failures.claim && to.endsWith(".leaving"))
        throw Object.assign(new Error(`${failures.claim}: rename refused`), { code: failures.claim });
      const goingBack = from.includes(".replaced-") && !to.includes(".replaced-");
      const sideFile = /-(journal|wal|shm)$/.test(to);
      if (failures.renameBack && goingBack && (!failures.renameBackMainOnly || !sideFile)) {
        throw Object.assign(new Error(`${failures.renameBack}: refused`), { code: failures.renameBack });
      }
      if (failures.moveAgainRefused && failures.returned.includes(from)) {
        throw Object.assign(new Error("EBUSY: refused"), { code: "EBUSY" });
      }
      const result = actual.renameSync(...args);
      if (goingBack) failures.returned.push(to);
      return result;
    }),
  };
});

/**
 * While `waits.database` names a file: for each statement a connection to that file runs, the statement and the busy
 * timeout the connection had as it began, read from the connection itself (`PRAGMA busy_timeout`). Any statement can
 * meet a lock (a read takes a shared one), and the wait can be changed after the open, so the wait is read per
 * statement, not taken from the open. `exec` text is run one statement at a time for that; a text that cannot be split
 * on `;` (a trigger body) is refused, not checked as a whole.
 */
const waits = vi.hoisted(() => ({
  database: undefined as string | undefined,
  seen: [] as Array<{ sql: string; busyTimeout: number }>,
}));

vi.mock("node:sqlite", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:sqlite")>();
  const { realpathSync } = await import("node:fs");
  const RUNS = new Set<PropertyKey>(["run", "get", "all", "iterate"]);
  class RecordedDatabaseSync extends actual.DatabaseSync {
    public override exec(sql: string): void {
      if (!this.atDatabase()) return super.exec(sql);
      if (/\bTRIGGER\b/i.test(sql))
        throw new Error("restore-safety: cannot check the wait of each statement in this text");
      for (const statement of sql
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        this.noteWait(statement);
        super.exec(statement);
      }
    }

    public override prepare(sql: string): ReturnType<typeof actual.DatabaseSync.prototype.prepare> {
      const statement = super.prepare(sql);
      if (!this.atDatabase()) return statement;
      return new Proxy(statement, {
        get: (target, key) => {
          const value: unknown = Reflect.get(target, key, target);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (RUNS.has(key)) this.noteWait(sql);
            return (value as (...inner: unknown[]) => unknown).apply(target, args);
          };
        },
      });
    }

    private atDatabase(): boolean {
      // SQLite reports the file's full path with links resolved (macOS's temporary directory is one), so both sides are.
      const location = this.isOpen ? this.location() : null;
      return (
        waits.database !== undefined &&
        location !== null &&
        realpathSync.native(location) === realpathSync.native(waits.database)
      );
    }

    private noteWait(sql: string): void {
      const row = super.prepare("PRAGMA busy_timeout").get() as { timeout: number };
      waits.seen.push({ sql, busyTimeout: row.timeout });
    }
  }
  return { ...actual, DatabaseSync: RecordedDatabaseSync };
});

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];
let killSpy: { mockRestore: () => void } | undefined;

afterEach(() => {
  failures.link = undefined;
  failures.rename = undefined;
  failures.claim = undefined;
  failures.renameError = undefined;
  failures.renameBack = undefined;
  failures.renameBackMainOnly = false;
  failures.moveAgainRefused = false;
  failures.returned = [];
  failures.locked = [];
  failures.unremovable = [];
  failures.stagingUnremovable = false;
  failures.stagingUnremovableWhile = undefined;
  failures.stale = [];
  failures.removed = [];
  killSpy?.mockRestore();
  killSpy = undefined;
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function initializeStaging(database: DatabaseSync): void {
  initializeWorkIntelligenceDatabase(database, ":memory:");
}

function directory(): string {
  const root = makeTemporaryDirectory("work-intelligence-restore-safety-");
  tempDirs.push(root);
  return root;
}

function fixture() {
  const root = directory();
  const databasePath = join(root, "work-intelligence.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  stores.push(store);
  store.addProject("Apiary", join(root, "apiary"));
  const snapshot = join(root, "snapshot.sqlite");
  store.addProject("Beehive", join(root, "beehive"));
  store.exportTo(snapshot);
  return { root, databasePath, store, snapshot };
}

function closeStore(store: WorkIntelligenceStore): void {
  store.close();
  stores.splice(stores.indexOf(store), 1);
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

/** Staging names in the database's folder: a restore's own directory, or the shared name older versions used. */
function stagingLeft(databasePath: string): string[] {
  return readdirSync(dirname(databasePath)).filter((name) => staging.isDirectory(name) || name.includes(".restoring"));
}

/** Answers that `processId`'s process is gone, as `cleanupOrphanedStagingDirectories` asks it, and every other as alive. */
function processGone(processId: number): void {
  const kill = process.kill.bind(process);
  killSpy = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid === processId && signal === 0) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    return kill(pid, signal);
  });
}

function codeOf(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof RestoreDatabaseError ? error.code : ((error as { code?: string }).code ?? "other");
  }
  return undefined;
}

/**
 * #659 p1x6 decision D3-B: the database file and its side files at the name, as they are when a restore's look for a
 * program outside the name lock is about to run; a refused restore leaves exactly these in place.
 */
function filesAtName(databasePath: string): string[] {
  return ["", "-wal", "-shm", "-journal"].filter((suffix) => existsSync(`${databasePath}${suffix}`));
}

describe("looking at a backup read-only", () => {
  it("reads the schema version and counts of a Work Intelligence database", () => {
    const { snapshot } = fixture();
    expect(inspectDatabaseBackup(snapshot)).toEqual({
      status: "ok",
      schemaVersion: LATEST_SCHEMA_VERSION,
      needsMigration: false,
      projects: 2,
      sessions: 0,
    });
  });

  it("reports a schema newer than this version before anything else, even without the integrity check", () => {
    const { snapshot } = fixture();
    const database = new DatabaseSync(snapshot);
    database
      .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'future', '2030-01-01')")
      .run(LATEST_SCHEMA_VERSION + 1);
    database.close();
    expect(inspectDatabaseBackup(snapshot)).toEqual({
      status: "newer-schema",
      schemaVersion: LATEST_SCHEMA_VERSION + 1,
    });
    expect(inspectDatabaseBackup(snapshot, { integrity: false }).status).toBe("newer-schema");
  });

  it("refuses a file that is not an SQLite database, an empty file, and a database without our tables", () => {
    const root = directory();
    const text = join(root, "notes.txt");
    writeFileSync(text, "this is not a database, only some synthetic text ".repeat(40));
    expect(inspectDatabaseBackup(text).status).toBe("not-database");

    const empty = join(root, "empty.sqlite");
    writeFileSync(empty, "");
    expect(inspectDatabaseBackup(empty).status).toBe("not-database");

    const foreign = join(root, "foreign.sqlite");
    const other = new DatabaseSync(foreign);
    other.exec("CREATE TABLE notes (body TEXT)");
    other.close();
    expect(inspectDatabaseBackup(foreign).status).toBe("not-database");
  });

  it("refuses a damaged database file and a file that is missing", () => {
    const { snapshot } = fixture();
    const bytes = readFileSync(snapshot);
    const damaged = join(directory(), "damaged.sqlite");
    const copy = Buffer.from(bytes);
    copy.fill(0xab, Math.floor(copy.length / 2), copy.length);
    writeFileSync(damaged, copy);
    expect(["corrupt", "not-database"]).toContain(inspectDatabaseBackup(damaged).status);
    expect(inspectDatabaseBackup(join(directory(), "missing.sqlite")).status).not.toBe("ok");
  });
});

describe("a restore that cannot finish never loses data", () => {
  it("classifies a database in use, touches nothing and makes no replacement", () => {
    const { databasePath, snapshot } = fixture();
    const code = codeOf(() =>
      restoreDatabase({
        source: snapshot,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging,
      }),
    );
    expect(code).toBe("RESTORE_DATABASE_IN_USE");
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  /*
   * #672 N1: the probe asks for no wait, so a file another connection holds is "in use" at once; with the 5 s default it
   * would be a raw "database is locked" after the wait. Where the lock is met depends on the lock: the connection
   * settings (the first, `journal_size_limit`, reads the header) meet an exclusive lock (maintenance, redaction, an
   * exclusive upgrade); a write lock lets them read, and the probe's own `BEGIN EXCLUSIVE` meets it. The test reads the
   * wait each statement on the file began with, not the clock: a wait of any length, set at the open or after it, fails
   * it however fast the machine.
   */
  it.each([
    {
      lock: "an exclusive lock",
      take: "PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;",
      meets: /^PRAGMA journal_size_limit\b/,
    },
    { lock: "a write lock", take: "BEGIN IMMEDIATE", meets: /^BEGIN EXCLUSIVE$/ },
  ])("answers in use at once while another connection holds $lock", ({ take, meets }) => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    const holder = new DatabaseSync(databasePath);
    try {
      holder.exec(take);
      const atName = filesAtName(databasePath);
      waits.seen.length = 0;
      waits.database = databasePath;
      let code: string | undefined;
      try {
        code = codeOf(() =>
          restoreDatabase({
            source: snapshot,
            databasePath,
            upgradeAllowedAt: databaseName(databasePath),
            initializeStaging,
          }),
        );
      } finally {
        waits.database = undefined;
      }
      expect(code).toBe("RESTORE_DATABASE_IN_USE");
      // The last statement the restore ran on the file is the one that met the lock; SQLite waits there only as long as
      // the connection's busy timeout is as it begins, and every statement began with none.
      expect(waits.seen.at(-1)?.sql).toMatch(meets);
      expect(waits.seen.filter(({ busyTimeout }) => busyTimeout !== 0)).toEqual([]);
      expect(filesAtName(databasePath)).toEqual(atName);
    } finally {
      if (holder.isTransaction) holder.exec("ROLLBACK");
      holder.close();
    }
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  it("looks again right before emptying the WAL: a connection opened during the restore refuses it, and nothing is touched", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    const before = projectNames(databasePath);
    let holder: DatabaseSync | undefined;
    let atName: string[] = [];
    try {
      const code = codeOf(() =>
        restoreDatabase({
          source: snapshot,
          databasePath,
          upgradeAllowedAt: databaseName(databasePath),
          initializeStaging: (database) => {
            initializeStaging(database);
            holder = new DatabaseSync(databasePath);
            holder.exec("BEGIN IMMEDIATE");
            atName = filesAtName(databasePath);
          },
        }),
      );
      expect(code).toBe("RESTORE_DATABASE_IN_USE");
      expect(atName).toEqual(["", "-wal", "-shm"]);
      expect(filesAtName(databasePath)).toEqual(atName);
    } finally {
      holder?.exec("ROLLBACK");
      holder?.close();
    }
    expect(failures.removed).not.toContain(`${databasePath}-wal`);
    expect(failures.removed).not.toContain(`${databasePath}-shm`);
    expect(stagingLeft(databasePath)).toEqual([]);
    expect(projectNames(databasePath)).toEqual(before);
  });

  it("refuses a newer schema or a foreign file before the current database is even backed up", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const before = projectNames(databasePath);
    const newer = join(root, "newer.sqlite");
    writeFileSync(newer, readFileSync(snapshot));
    const database = new DatabaseSync(newer);
    database
      .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'future', '2030-01-01')")
      .run(LATEST_SCHEMA_VERSION + 1);
    database.close();
    const foreign = join(root, "foreign.sqlite");
    const other = new DatabaseSync(foreign);
    other.exec("CREATE TABLE notes (body TEXT)");
    other.close();

    expect(
      codeOf(() =>
        restoreDatabase({
          source: newer,
          databasePath,
          upgradeAllowedAt: databaseName(databasePath),
          initializeStaging,
        }),
      ),
    ).toBe("RESTORE_SCHEMA_TOO_NEW");
    expect(
      codeOf(() =>
        restoreDatabase({
          source: foreign,
          databasePath,
          upgradeAllowedAt: databaseName(databasePath),
          initializeStaging,
        }),
      ),
    ).toBe("RESTORE_NOT_DATABASE");
    expect(projectNames(databasePath)).toEqual(before);
    expect(listDatabaseBackups(databasePath)).toEqual([]);
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  // #659 M-r2: the publish is a hard link, or, on a volume without hard links, a rename under the name lock. Refused
  // after the set moved aside, it never goes back (rule I3): the set stays whole under its kept name, its safety backup
  // stays, the name stays empty, and the next restore fills it.
  it.each(["EBUSY", "EPERM", "ENOSPC"])(
    "keeps the set it took aside, named, and its safety backup when the publish is refused (%s) without hard links",
    (code) => {
      const { root, store, databasePath, snapshot } = fixture();
      closeStore(store);
      const original = new DatabaseSync(databasePath);
      original.prepare("DELETE FROM projects WHERE name = 'Beehive'").run();
      original.close();
      failures.link = "EPERM";
      failures.rename = { code, message: `${code}: refused`, times: Infinity };

      let thrown: unknown;
      try {
        restoreDatabase({
          source: snapshot,
          databasePath,
          upgradeAllowedAt: databaseName(databasePath),
          initializeStaging,
        });
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toMatchObject({ code: "RESTORE_FILES_LOCKED" });
      const keptAs = (thrown as RestoreDatabaseError).previousKeptAs ?? "";
      expect(existsSync(databasePath)).toBe(false);
      expect(projectNames(join(root, keptAs))).toEqual(["Apiary"]);
      const backups = listDatabaseBackups(databasePath);
      expect(backups).toHaveLength(1);
      expect(projectNames(join(root, "backups", backups[0]?.fileName ?? ""))).toEqual(["Apiary"]);
      expect(stagingLeft(databasePath)).toEqual([]);

      failures.rename = undefined;
      const result = restoreDatabase({
        source: snapshot,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging,
      });
      expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
      expect(result.safetyBackup).toBeUndefined();
      expect(projectNames(join(root, keptAs))).toEqual(["Apiary"]);
    },
  );

  it("retries a publish rename that a file lock refuses only briefly", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    failures.link = "EPERM";
    failures.rename = { code: "EBUSY", message: "EBUSY: resource busy or locked", times: 2 };
    restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  it("removes the replaced set, side files included, once the copy took the name and the safety backup holds it", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    writeFileSync(`${databasePath}-wal`, "");
    writeFileSync(`${databasePath}-shm`, "");
    const result = restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });
    expect(result.safetyBackup).toBeDefined();
    expect(readdirSync(root).filter((name) => name.includes(".replaced-") || /-(wal|shm)$/.test(name))).toEqual([]);
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  it("restores when nothing is wrong, and the safety backup holds what was replaced", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const original = new DatabaseSync(databasePath);
    original.prepare("DELETE FROM projects WHERE name = 'Beehive'").run();
    original.close();

    const result = restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });
    expect(result).toMatchObject({ projects: 2, schemaVersion: LATEST_SCHEMA_VERSION });
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(projectNames(join(root, "backups", result.safetyBackup ?? ""))).toEqual(["Apiary"]);
  });

  it("restores into a missing database (nothing to back up, nothing lost)", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    rmSync(databasePath);
    rmSync(`${databasePath}-wal`, { force: true });
    rmSync(`${databasePath}-shm`, { force: true });
    const result = restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });
    expect(result.safetyBackup).toBeUndefined();
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  it("publishes a restore into a missing database whole, under one name, with no staging name left", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
    restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });
    expect(statSync(databasePath).nlink).toBe(1);
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  // An Agent publishes the database while the restore builds its copy: its file is built aside and takes the name with a
  // link, as `publishDatabaseFile` does. The restore must not replace that database or empty its
  // side files: the Agent's writes would go to a removed file.
  it("never takes over a database another process created while it was building, and leaves that one's files alone", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
    const aside = join(root, "agent-staging", basename(databasePath));
    let agent: DatabaseSync | undefined;
    let created: bigint | undefined;
    try {
      const code = codeOf(() =>
        restoreDatabase({
          source: snapshot,
          databasePath,
          upgradeAllowedAt: databaseName(databasePath),
          initializeStaging: (database) => {
            initializeStaging(database);
            expect(createDatabaseFile(aside)).toBe(true);
            linkSync(aside, databasePath);
            rmSync(dirname(aside), { recursive: true });
            created = statSync(databasePath, { bigint: true }).ino;
            agent = new DatabaseSync(databasePath);
            agent.exec("CREATE TABLE agent_notes(note TEXT); INSERT INTO agent_notes VALUES ('during the restore')");
          },
        }),
      );
      expect(code).toBe("RESTORE_DATABASE_IN_USE");
      expect(filesAtName(databasePath)).toEqual(["", "-wal", "-shm"]);
      expect(statSync(`${databasePath}-shm`).size).toBeGreaterThan(0);
      expect(statSync(`${databasePath}-wal`).size).toBeGreaterThan(0);
      agent!.exec("INSERT INTO agent_notes VALUES ('after the restore')");
      const reader = new DatabaseSync(databasePath, { readOnly: true });
      try {
        const notes = reader.prepare("SELECT note FROM agent_notes ORDER BY rowid").all() as Array<{ note: string }>;
        expect(notes.map((row) => row.note)).toEqual(["during the restore", "after the restore"]);
      } finally {
        reader.close();
      }
      expect(created).toBeDefined();
      expect(statSync(databasePath, { bigint: true }).ino).toBe(created);
      expect(stagingLeft(databasePath)).toEqual([]);
    } finally {
      agent?.close();
    }
  });

  // A set an earlier restore could not put back holds the place: no database is made there, but a restore fills it and
  // leaves that set as it is.
  it("fills the place a kept set left empty and leaves that set as it is", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const kept = `${databasePath}.replaced-20260101T000000Z-0a1b2c3d`;
    renameSync(databasePath, kept);
    rmSync(`${databasePath}-wal`, { force: true });
    rmSync(`${databasePath}-shm`, { force: true });
    const before = readFileSync(kept);
    expect(codeOf(() => new WorkIntelligenceStore(databasePath).close())).toBe("DATABASE_NEEDS_RECOVERY");

    const result = restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });

    expect(result.previousKeptAs).toBeUndefined();
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(readFileSync(kept).equals(before)).toBe(true);
    expect(readdirSync(root).filter((name) => name.includes(".replaced-"))).toEqual([basename(kept)]);
  });

  /** Kills a writer inside its transaction, leaving the hot rollback journal of that write beside `databasePath`. */
  function cutOffWrite(databasePath: string): Buffer {
    const writer = new DatabaseSync(databasePath);
    writer.exec("PRAGMA journal_mode = DELETE");
    writer.close();
    const script = `
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(${JSON.stringify(databasePath)});
      db.exec("PRAGMA cache_size = 2; BEGIN IMMEDIATE; CREATE TABLE junk (v BLOB)");
      db.exec("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000) INSERT INTO junk SELECT randomblob(600) FROM c; UPDATE projects SET name = name");
      process.kill(process.pid, "SIGKILL");`;
    spawnSync(process.execPath, ["-e", script]);
    const journal = readFileSync(`${databasePath}-journal`);
    expect(journal.length).toBeGreaterThan(0);
    return journal;
  }

  function integrityOf(databasePath: string): unknown {
    const check = new DatabaseSync(databasePath, { readOnly: true });
    try {
      return check.prepare("PRAGMA integrity_check").get();
    } finally {
      check.close();
    }
  }

  /** The files a restore kept under the `.replaced-` name, by the suffix after it. */
  function replacedSet(root: string, keptAs: string | undefined): Record<string, Buffer> {
    expect(keptAs).toMatch(/^work-intelligence\.sqlite\.replaced-\d{8}T\d{6}Z-[0-9a-f]{8}$/);
    return Object.fromEntries(
      readdirSync(root)
        .filter((name) => name.startsWith(keptAs as string))
        .map((name) => [name.slice((keptAs as string).length), readFileSync(join(root, name))]),
    );
  }

  // issue 677: the database file is gone but the hot journal of a write cut off in it is still there. Left beside the
  // restored file, the next open would apply it to that file and damage it; emptied, its bytes would be lost unseen.
  it("moves a stray rollback journal aside under the kept name and never applies it to the restored file", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const journal = cutOffWrite(databasePath);
    rmSync(databasePath);

    const result = restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });

    expect(existsSync(`${databasePath}-journal`)).toBe(false);
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(integrityOf(databasePath)).toEqual({ integrity_check: "ok" });
    // The name reported is a file that is there: the journal, not a database file that never existed.
    expect(result.previousKeptAs).toMatch(/-journal$/);
    expect(readFileSync(join(root, result.previousKeptAs as string)).equals(journal)).toBe(true);
    expect(replacedSet(root, result.previousKeptAs?.replace(/-journal$/, ""))).toEqual({ "-journal": journal });
    expect(existsSync(join(root, "backups"))).toBe(false);
  });

  // The kept set moved, then the restored copy could not take the database's place (a scanner holding it).
  /** What sits in the folder besides the backups and the restore's own staging names: bytes per file, "folder" for one. */
  function filesBeside(root: string): Record<string, string> {
    return Object.fromEntries(
      readdirSync(root)
        .filter((name) => name !== "backups" && name !== "snapshot.sqlite" && !staging.isDirectory(name))
        .map((name) => {
          const path = join(root, name);
          return [name, statSync(path).isDirectory() ? "folder" : readFileSync(path).toString("base64")];
        }),
    );
  }

  // 672g L1, then #659 M-r2: the second look for another user fails for a reason that is not a lock. Nothing holds the
  // file, so the restore goes on (the restore never depends on the current file being readable, p1x2 case 16): the set
  // leaves whole under one kept name, which the answer reports, and the restored copy takes the name.
  it.each([
    {
      change: "is no longer a database",
      inject: (databasePath: string) => {
        for (const suffix of ["-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
        writeFileSync(databasePath, Buffer.alloc(8192, 0x5a));
      },
      failure: { primary: 26 },
    },
    {
      change: "is replaced by a folder",
      inject: (databasePath: string) => {
        for (const suffix of ["", "-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
        mkdirSync(databasePath);
      },
      failure: { primary: 14 },
    },
    {
      change: "is left with an unfinished change",
      inject: (databasePath: string) => {
        cutOffWrite(databasePath);
      },
      failure: { code: "DATABASE_NEEDS_RECOVERY" },
    },
  ])("keeps the database whole under a kept name when it $change during the restore, and restores", ({ inject }) => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    let injected: Record<string, string> = {};
    const result = restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging: (database) => {
        initializeStaging(database);
        inject(databasePath);
        injected = filesBeside(root);
      },
    });

    expect(result.safetyBackup).toBeUndefined();
    const keptAs = result.previousKeptAs ?? "";
    expect(keptAs).toMatch(/^work-intelligence\.sqlite\.replaced-/);
    const name = basename(databasePath);
    const set = Object.fromEntries(
      Object.entries(injected)
        .filter(([entry]) => entry === name || /^-(journal|wal|shm)$/.test(entry.slice(name.length)))
        .map(([entry, bytes]) => [entry.slice(name.length), bytes]),
    );
    const kept = Object.fromEntries(
      Object.entries(filesBeside(root))
        .filter(([entry]) => entry.startsWith(keptAs))
        .map(([entry, bytes]) => [entry.slice(keptAs.length), bytes]),
    );
    expect(kept).toEqual(set);
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(stagingLeft(databasePath)).toEqual([]);
  });
  // Red team rstage M1, then #659 M-r2: the publish is refused after the unreadable set moved aside (no hard links, the
  // rename refused), and the staging directory can no longer be removed (a scanner holding the copy in it). The cleanup
  // that fails does not hide the answer: the set stays whole under the kept name the answer reports, the name stays
  // empty, and the next restore removes that directory once its process is gone and fills the name.
  it("answers the refused publish with the set kept and named even when its staging directory cannot be removed", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const journal = cutOffWrite(databasePath);
    const file = readFileSync(databasePath);
    failures.link = "EPERM";
    failures.rename = { code: "EIO", message: "EIO: i/o error", times: Infinity };

    let thrown: unknown;
    try {
      restoreDatabase({
        source: snapshot,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging: (database) => {
          initializeStaging(database);
          failures.stagingUnremovable = true;
        },
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toMatchObject({ code: "RESTORE_FILES_LOCKED", cause: failures.renameError });
    const keptAs = (thrown as RestoreDatabaseError).previousKeptAs;
    expect(replacedSet(root, keptAs)).toEqual({ "": file, "-journal": journal });
    expect(existsSync(databasePath)).toBe(false);
    expect(stagingLeft(databasePath)).toHaveLength(1);

    failures.link = undefined;
    failures.rename = undefined;
    failures.stagingUnremovable = false;
    processGone(process.pid);
    restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(replacedSet(root, keptAs)).toEqual({ "": file, "-journal": journal });
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  // Red team rstage L1, external red team point 2: nothing keeps two restores of one database apart (the App and the
  // command line are separate processes). A restore removes only its own staging directory and those whose process is
  // gone; another restore's, whose process lives, is never touched.
  it("leaves another restore's staging directory alone while its process lives, and removes one whose process is gone", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const goneProcess = 4_194_305;
    const live = join(root, `.wi-${process.pid}-0a1b2c3d-0000-4000-8000-00000000000a.tmp`);
    const gone = join(root, `.wi-${goneProcess}-0a1b2c3d-0000-4000-8000-00000000000b.tmp`);
    for (const directory of [live, gone]) {
      mkdirSync(directory);
      writeFileSync(join(directory, basename(databasePath)), "another restore's staging copy");
    }
    processGone(goneProcess);

    const result = restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });

    expect(result.projects).toBe(2);
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(readFileSync(join(live, basename(databasePath)), "utf8")).toBe("another restore's staging copy");
    expect(existsSync(gone)).toBe(false);
    expect(stagingLeft(databasePath)).toEqual([basename(live)]);
  });

  // The other side of that boundary: once the restored file has taken the database's name, the copy left in the staging
  // directory is only a second name of it. A failure to remove that directory is no failure of the restore, and the
  // restored file stays.
  it("keeps the restored file and its answer when its staging directory cannot go after the file took its place", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
    failures.stagingUnremovableWhile = databasePath;

    const result = restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });

    expect(result.projects).toBe(2);
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    const left = stagingLeft(databasePath);
    expect(left).toHaveLength(1);
    expect(statSync(join(dirname(databasePath), left[0]!, basename(databasePath))).ino).toBe(
      statSync(databasePath).ino,
    );

    failures.stagingUnremovableWhile = undefined;
    processGone(process.pid);
    restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  // issue 677 (red team M4): a hot journal beside the current database. A writable connection to it would make SQLite
  // apply that journal; the restore opens none, keeps the whole set under one new name and restores at once.
  it("keeps the current database and its hot journal byte for byte under one new name, without opening it to write", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const journal = cutOffWrite(databasePath);
    const file = readFileSync(databasePath);

    const result = restoreDatabase({
      source: snapshot,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      initializeStaging,
    });

    expect(result.safetyBackup).toBeUndefined();
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(integrityOf(databasePath)).toEqual({ integrity_check: "ok" });
    expect(existsSync(`${databasePath}-journal`)).toBe(false);
    expect(replacedSet(root, result.previousKeptAs)).toEqual({ "": file, "-journal": journal });
  });

  // issue 677: "the database is in use" was the answer for any current file that could not be read (advisor §4.4).
  it.each(["middle", "first page", "header"] as const)(
    "restores over a current database damaged in its %s and keeps that file unchanged under the new name",
    (where) => {
      const { root, store, databasePath, snapshot } = fixture();
      closeStore(store);
      const checkpoint = new DatabaseSync(databasePath);
      checkpoint.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      checkpoint.close();
      rmSync(`${databasePath}-wal`, { force: true });
      rmSync(`${databasePath}-shm`, { force: true });
      const bytes = readFileSync(databasePath);
      const noise = (length: number) => Buffer.from(Array.from({ length }, (_, index) => (index * 151 + 7) % 256));
      if (where === "middle") for (let at = 8192; at < bytes.length; at += 4096) noise(4096).copy(bytes, at);
      if (where === "first page") noise(3000).copy(bytes, 1000);
      if (where === "header") noise(100).copy(bytes, 0);
      writeFileSync(databasePath, bytes);

      const result = restoreDatabase({
        source: snapshot,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging,
      });

      expect(result.safetyBackup).toBeUndefined();
      expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
      expect(replacedSet(root, result.previousKeptAs)[""]?.equals(bytes)).toBe(true);
    },
  );

  // A file damaged past its first pages reads its revisions; one that opens it while the staging copy is made is seen by
  // the one look for another user, under the swap's X, and must not have the file renamed from under it.
  it("looks again for another user before keeping a damaged database under the new name", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    // Damage only the pages of a table added last: the schema and the revisions still read, the backup does not.
    const filler = new DatabaseSync(databasePath);
    filler.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const start = statSync(databasePath).size;
    filler.exec(
      "CREATE TABLE filler (v BLOB); WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 500) INSERT INTO filler SELECT randomblob(3000) FROM c; PRAGMA wal_checkpoint(TRUNCATE)",
    );
    filler.close();
    const bytes = readFileSync(databasePath);
    const noise = Buffer.from(Array.from({ length: 4096 }, (_, index) => (index * 151 + 7) % 256));
    for (let at = start + 8 * 4096; at < bytes.length - 8 * 4096; at += 4096) noise.copy(bytes, at);
    writeFileSync(databasePath, bytes);
    rmSync(`${databasePath}-wal`, { force: true });
    rmSync(`${databasePath}-shm`, { force: true });
    let holder: DatabaseSync | undefined;
    let atName: string[] = [];
    try {
      expect(
        codeOf(() =>
          restoreDatabase({
            source: snapshot,
            databasePath,
            upgradeAllowedAt: databaseName(databasePath),
            initializeStaging: (database) => {
              holder = new DatabaseSync(databasePath);
              holder.exec("BEGIN IMMEDIATE");
              atName = filesAtName(databasePath);
              initializeStaging(database);
            },
          }),
        ),
      ).toBe("RESTORE_DATABASE_IN_USE");
      expect(filesAtName(databasePath)).toEqual(atName);
    } finally {
      holder?.exec("ROLLBACK");
      holder?.close();
    }
    expect(readFileSync(databasePath).equals(bytes)).toBe(true);
    expect(readdirSync(dirname(databasePath)).some((name) => name.includes(".replaced-"))).toBe(false);
  });

  it("still answers in use when another connection holds the current database's lock", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    const holder = new DatabaseSync(databasePath);
    holder.exec("BEGIN IMMEDIATE");
    const atName = filesAtName(databasePath);
    try {
      expect(
        codeOf(() =>
          restoreDatabase({
            source: snapshot,
            databasePath,
            upgradeAllowedAt: databaseName(databasePath),
            initializeStaging,
          }),
        ),
      ).toBe("RESTORE_DATABASE_IN_USE");
      expect(filesAtName(databasePath)).toEqual(atName);
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    expect(readdirSync(dirname(databasePath)).some((name) => name.includes(".replaced-"))).toBe(false);
  });
});

/*
 * Decision D3-B (L-M1-1, red team p1d): one look for a program outside the name lock, under the swap's X and before
 * `takeAside`; the early X before the copy is built only asks whether a product connection holds the name.
 */
describe("the look for a program outside the name lock", () => {
  it("runs once per restore, after the swap's X is taken and before anything moves", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    const steps: string[] = [];
    const exec = DatabaseSync.prototype.exec;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql: string) {
      const at = this.location() ?? "";
      if (sql === "BEGIN EXCLUSIVE" && at.endsWith(".name-lock")) steps.push("X");
      // SQLite reports the resolved path (macOS: /private/var for /var), so the database is told by its name; the kept
      // set's lock is taken under its own name and the staging copy is never locked this way.
      if (sql.includes("locking_mode = EXCLUSIVE") && basename(at) === basename(databasePath) && !staging.isCopy(at))
        steps.push("look");
      exec.call(this, sql);
    });
    try {
      restoreDatabase({
        source: snapshot,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging,
      });
    } finally {
      vi.restoreAllMocks();
    }
    expect(steps).toEqual(["X", "X", "look"]);
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });
});

/*
 * L-M1-6 (red team p1d): a refused claim of the database file keeps `RESTORE_FILES_LOCKED`, and its words follow the
 * rename's errno (`claimFailureMessage`): not permitted for EPERM and EACCES, held open by another program for EBUSY.
 */
describe("a claim of the database file that the file system refuses", () => {
  it.each([
    ["EPERM", /may not rename/],
    ["EACCES", /may not rename/],
    ["EBUSY", /open in another program/],
  ] as const)("%s: RESTORE_FILES_LOCKED in words that match the cause, nothing moved", (code, words) => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const before = Object.fromEntries(
      filesAtName(databasePath).map((suffix) => [suffix, readFileSync(`${databasePath}${suffix}`).toString("base64")]),
    );
    failures.claim = code;

    let thrown: unknown;
    try {
      restoreDatabase({
        source: snapshot,
        databasePath,
        upgradeAllowedAt: databaseName(databasePath),
        initializeStaging,
      });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(RestoreDatabaseError);
    expect(thrown).toMatchObject({ code: "RESTORE_FILES_LOCKED", cause: { code } });
    const { message, previousKeptAs } = thrown as RestoreDatabaseError;
    expect(message).toMatch(words);
    expect(message).toMatch(/nothing was changed/i);
    if (code !== "EBUSY") expect(message).not.toMatch(/open in another program/);
    expect(previousKeptAs).toBeUndefined();
    failures.claim = undefined;
    expect(
      Object.fromEntries(
        filesAtName(databasePath).map((suffix) => [
          suffix,
          readFileSync(`${databasePath}${suffix}`).toString("base64"),
        ]),
      ),
    ).toEqual(before);
    expect(readdirSync(root).some((name) => name.includes(".replaced-"))).toBe(false);
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  it("on Windows, where a file another program holds also answers EPERM or EACCES, names both causes", () => {
    for (const code of ["EPERM", "EACCES"]) {
      const words = claimFailureMessage({ code }, "win32");
      expect(words).toMatch(/another program has it open/);
      expect(words).toMatch(/may not rename/);
    }
    expect(claimFailureMessage({ code: "EBUSY" }, "win32")).toMatch(/open in another program/);
    expect(claimFailureMessage({ code: "EBUSY" }, "win32")).not.toMatch(/may not rename/);
    expect(claimFailureMessage({ code: "EROFS" }, "linux")).toMatch(/may not rename/);
    expect(claimFailureMessage(new Error("no code"), "linux")).toMatch(/open in another program/);
  });
});
