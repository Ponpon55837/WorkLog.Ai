import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  inspectDatabaseBackup,
  listDatabaseBackups,
  restoreDatabase,
  RestoreDatabaseError,
} from "../../packages/storage/src/backup.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { createDatabaseFile } from "../../packages/storage/src/database-file-permissions.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/** A restore's own staging directory (`stagingDirectoryName`) and the copy it builds inside it. */
const staging = vi.hoisted(() => ({
  isDirectory: (path: string) => /^\.wi-\d+-[0-9a-f-]+\.tmp$/.test(path.split(/[/\\]/).pop() ?? ""),
  isCopy: (path: string) => /[/\\]\.wi-\d+-[0-9a-f-]+\.tmp[/\\]work-intelligence\.sqlite$/.test(path),
}));

const failures = vi.hoisted(() => ({
  rename: undefined as { code: string; message: string; times: number } | undefined,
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
      // Only the replacement of the database by the restore's own copy is refused.
      if (failure && staging.isCopy(String(args[0]))) {
        failure.times -= 1;
        if (failure.times <= 0) failures.rename = undefined;
        failures.renameError = Object.assign(new Error(failure.message), { code: failure.code });
        throw failures.renameError;
      }
      const [from, to] = [String(args[0]), String(args[1])];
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

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];
let killSpy: { mockRestore: () => void } | undefined;

afterEach(() => {
  failures.rename = undefined;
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
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-restore-safety-"));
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

describe("looking at a backup read-only", () => {
  it("reads the schema version and counts of a Work Intelligence database", () => {
    const { snapshot } = fixture();
    expect(inspectDatabaseBackup(snapshot)).toEqual({
      status: "ok",
      schemaVersion: LATEST_SCHEMA_VERSION,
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
    const code = codeOf(() => restoreDatabase({ source: snapshot, databasePath, initializeStaging }));
    expect(code).toBe("RESTORE_DATABASE_IN_USE");
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  /*
   * #672 N1: the connection settings read the schema, so they meet another process's exclusive lock (maintenance,
   * redaction, an exclusive upgrade) before the probe's own lock does. The probe asks for no wait, so the answer is
   * "in use" at once; with the 5 s default it would be a raw "database is locked" after the wait. The bound is a fifth of
   * that default, so a wait of any configured length fails it.
   */
  it("answers in use at once while another connection holds an exclusive lock", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    const holder = new DatabaseSync(databasePath);
    try {
      holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
      const started = performance.now();
      const code = codeOf(() => restoreDatabase({ source: snapshot, databasePath, initializeStaging }));
      const elapsed = performance.now() - started;
      expect(code).toBe("RESTORE_DATABASE_IN_USE");
      expect(elapsed).toBeLessThan(1_000);
    } finally {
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
    try {
      const code = codeOf(() =>
        restoreDatabase({
          source: snapshot,
          databasePath,
          initializeStaging: (database) => {
            initializeStaging(database);
            holder = new DatabaseSync(databasePath);
            holder.exec("BEGIN IMMEDIATE");
          },
        }),
      );
      expect(code).toBe("RESTORE_DATABASE_IN_USE");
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

    expect(codeOf(() => restoreDatabase({ source: newer, databasePath, initializeStaging }))).toBe(
      "RESTORE_SCHEMA_TOO_NEW",
    );
    expect(codeOf(() => restoreDatabase({ source: foreign, databasePath, initializeStaging }))).toBe(
      "RESTORE_NOT_DATABASE",
    );
    expect(projectNames(databasePath)).toEqual(before);
    expect(listDatabaseBackups(databasePath)).toEqual([]);
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  it.each(["EBUSY", "EPERM"])(
    "keeps the original database and its safety backup when a file lock (%s) refuses the replacement",
    (code) => {
      const { root, store, databasePath, snapshot } = fixture();
      closeStore(store);
      const original = new DatabaseSync(databasePath);
      original.prepare("DELETE FROM projects WHERE name = 'Beehive'").run();
      original.close();
      expect(projectNames(databasePath)).toEqual(["Apiary"]);

      failures.rename = { code, message: `${code}: resource busy or locked`, times: Infinity };
      expect(codeOf(() => restoreDatabase({ source: snapshot, databasePath, initializeStaging }))).toBe(code);

      expect(projectNames(databasePath)).toEqual(["Apiary"]);
      expect(inspectDatabaseBackup(databasePath).status).toBe("ok");
      const backups = listDatabaseBackups(databasePath);
      expect(backups).toHaveLength(1);
      expect(projectNames(join(root, "backups", backups[0]?.fileName ?? ""))).toEqual(["Apiary"]);
      expect(stagingLeft(databasePath)).toEqual([]);
    },
  );

  it("does not touch the current database's WAL and shared-memory files when the replacement is refused", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    failures.rename = { code: "EBUSY", message: "EBUSY: resource busy or locked", times: Infinity };
    expect(codeOf(() => restoreDatabase({ source: snapshot, databasePath, initializeStaging }))).toBe("EBUSY");
    expect(failures.removed).not.toContain(`${databasePath}-wal`);
    expect(failures.removed).not.toContain(`${databasePath}-shm`);
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  it("retries a replacement that a file lock refuses only briefly", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    failures.rename = { code: "EBUSY", message: "EBUSY: resource busy or locked", times: 2 };
    restoreDatabase({ source: snapshot, databasePath, initializeStaging });
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  it("does not retry an error that is not a file lock", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    failures.rename = { code: "ENOSPC", message: "ENOSPC: no space left on device", times: 1 };
    expect(codeOf(() => restoreDatabase({ source: snapshot, databasePath, initializeStaging }))).toBe("ENOSPC");
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  it("refuses before replacing anything when the old WAL can be neither removed nor emptied", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    failures.locked = [`${databasePath}-wal`];
    expect(codeOf(() => restoreDatabase({ source: snapshot, databasePath, initializeStaging }))).toBe(
      "RESTORE_FILES_LOCKED",
    );
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  it("removes the replaced database's side files once the new file is in place", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    writeFileSync(`${databasePath}-wal`, "");
    writeFileSync(`${databasePath}-shm`, "");
    restoreDatabase({ source: snapshot, databasePath, initializeStaging });
    expect(failures.removed).toEqual(expect.arrayContaining([`${databasePath}-wal`, `${databasePath}-shm`]));
    expect(existsSync(`${databasePath}-wal`)).toBe(false);
    expect(existsSync(`${databasePath}-shm`)).toBe(false);
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  it("leaves an emptied, not a stale, side file when it cannot be removed", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    failures.stale = [`${databasePath}-wal`];
    failures.unremovable = [`${databasePath}-wal`];
    restoreDatabase({ source: snapshot, databasePath, initializeStaging });
    expect(existsSync(`${databasePath}-wal`)).toBe(true);
    expect(statSync(`${databasePath}-wal`).size).toBe(0);
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  it("restores when nothing is wrong, and the safety backup holds what was replaced", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const original = new DatabaseSync(databasePath);
    original.prepare("DELETE FROM projects WHERE name = 'Beehive'").run();
    original.close();

    const result = restoreDatabase({ source: snapshot, databasePath, initializeStaging });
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
    const result = restoreDatabase({ source: snapshot, databasePath, initializeStaging });
    expect(result.safetyBackup).toBeUndefined();
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  it("publishes a restore into a missing database whole, under one name, with no staging name left", () => {
    const { store, databasePath, snapshot } = fixture();
    closeStore(store);
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${databasePath}${suffix}`, { force: true });
    restoreDatabase({ source: snapshot, databasePath, initializeStaging });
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

    const result = restoreDatabase({ source: snapshot, databasePath, initializeStaging });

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

    const result = restoreDatabase({ source: snapshot, databasePath, initializeStaging });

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
  it("puts the whole set back under its own names when the replacement is refused after it moved", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const journal = cutOffWrite(databasePath);
    const file = readFileSync(databasePath);
    failures.rename = { code: "EIO", message: "EIO: i/o error", times: Infinity };

    expect(codeOf(() => restoreDatabase({ source: snapshot, databasePath, initializeStaging }))).toBe("EIO");

    expect(readFileSync(databasePath).equals(file)).toBe(true);
    expect(readFileSync(`${databasePath}-journal`).equals(journal)).toBe(true);
    expect(readdirSync(root).filter((name) => name.includes(".replaced-"))).toEqual([]);
    expect(stagingLeft(databasePath)).toEqual([]);
  });

  it("names where the set is when it can neither replace the database nor go back", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const journal = cutOffWrite(databasePath);
    const file = readFileSync(databasePath);
    failures.rename = { code: "EIO", message: "EIO: i/o error", times: Infinity };
    failures.renameBack = "EIO";

    let thrown: unknown;
    try {
      restoreDatabase({ source: snapshot, databasePath, initializeStaging });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(RestoreDatabaseError);
    const keptAs = (thrown as RestoreDatabaseError).previousKeptAs;
    expect((thrown as RestoreDatabaseError).code).toBe("RESTORE_FILES_LOCKED");
    expect((thrown as Error).message).toContain(keptAs);
    expect(replacedSet(root, keptAs)).toEqual({ "": file, "-journal": journal });
    expect(existsSync(databasePath)).toBe(false);
    expect(existsSync(`${databasePath}-journal`)).toBe(false);

    // The next restore, with the lock gone, keeps that set where it is and restores into the empty place.
    failures.rename = undefined;
    failures.renameBack = undefined;
    restoreDatabase({ source: snapshot, databasePath, initializeStaging });
    expect(replacedSet(root, keptAs)).toEqual({ "": file, "-journal": journal });
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  // The journal goes back but the database file stays locked under its kept name: the journal returns to it, so the
  // set is never split between the two names (a journal alone at the database's name would be deleted or applied by
  // the next writable open, and the kept file alone reads half-written).
  it("keeps the set whole under the kept name when only the database file will not go back", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const journal = cutOffWrite(databasePath);
    const file = readFileSync(databasePath);
    failures.rename = { code: "EBUSY", message: "EBUSY: locked", times: Infinity };
    failures.renameBack = "EBUSY";
    failures.renameBackMainOnly = true;

    let thrown: unknown;
    try {
      restoreDatabase({ source: snapshot, databasePath, initializeStaging });
    } catch (error) {
      thrown = error;
    }

    const keptAs = (thrown as RestoreDatabaseError).previousKeptAs;
    expect((thrown as RestoreDatabaseError).code).toBe("RESTORE_FILES_LOCKED");
    expect(failures.returned).toEqual([`${databasePath}-journal`]);
    expect(replacedSet(root, keptAs)).toEqual({ "": file, "-journal": journal });
    expect(existsSync(databasePath)).toBe(false);
    expect(existsSync(`${databasePath}-journal`)).toBe(false);
    expect((thrown as Error).message).toContain(`under names starting with "${keptAs}"`);
  });

  it("says the set is split, and where each part is, when the journal cannot follow its file either", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const journal = cutOffWrite(databasePath);
    const file = readFileSync(databasePath);
    failures.rename = { code: "EBUSY", message: "EBUSY: locked", times: Infinity };
    failures.renameBack = "EBUSY";
    failures.renameBackMainOnly = true;
    failures.moveAgainRefused = true;

    let thrown: unknown;
    try {
      restoreDatabase({ source: snapshot, databasePath, initializeStaging });
    } catch (error) {
      thrown = error;
    }

    const keptAs = (thrown as RestoreDatabaseError).previousKeptAs;
    expect((thrown as RestoreDatabaseError).code).toBe("RESTORE_FILES_LOCKED");
    expect(replacedSet(root, keptAs)).toEqual({ "": file });
    expect(readFileSync(`${databasePath}-journal`).equals(journal)).toBe(true);
    expect((thrown as Error).message).toContain("could not be put back together");
    expect((thrown as Error).message).toContain(`as "${keptAs}"`);
    expect((thrown as Error).message).toContain(`still under "${basename(databasePath)}"`);
  });

  /**
   * What the restore's second look for another user meets when it opens the file as it is now: the same open and lock,
   * so the error a restore reports can be told apart from a copy or a wrapper of it.
   */
  function secondLookError(databasePath: string): unknown {
    let probe: DatabaseSync | undefined;
    try {
      probe = openDatabaseConnection(databasePath, { busyTimeoutMs: 0 });
      probe.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
      return undefined;
    } catch (error) {
      return error;
    } finally {
      probe?.close();
    }
  }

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

  // 672g L1: the second look for another user fails for a reason that is not a lock. The staging copy is this restore's
  // own, so it goes with every side file, and the failure is the answer unchanged.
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
  ])(
    "takes its staging copy away whole when the database $change during the restore, and the next restore finishes",
    ({ inject, failure }) => {
      const { root, store, databasePath, snapshot } = fixture();
      closeStore(store);
      let injected: Record<string, string> = {};
      let thrown: unknown;
      try {
        restoreDatabase({
          source: snapshot,
          databasePath,
          initializeStaging: (database) => {
            initializeStaging(database);
            inject(databasePath);
            injected = filesBeside(root);
          },
        });
      } catch (error) {
        thrown = error;
      }

      expect(thrown).not.toBeInstanceOf(RestoreDatabaseError);
      // SQLite's primary result code: Windows answers a folder with the extended SQLITE_CANTOPEN_ISDIR (526).
      const { errcode, code } = thrown as { errcode?: number; code?: string };
      expect(errcode === undefined ? { code } : { primary: errcode % 256 }).toEqual(failure);
      expect(stagingLeft(databasePath)).toEqual([]);
      expect(filesBeside(root)).toEqual(injected);
      // Unchanged, not wrapped: the same kind of error with the same words and codes as the look meets on its own.
      const expected = secondLookError(databasePath) as Error & { errcode?: number; code?: string };
      expect(expected).toBeInstanceOf(Error);
      expect((thrown as Error).constructor).toBe(expected.constructor);
      expect((thrown as Error).message).toBe(expected.message);
      expect({ errcode, code }).toEqual({ errcode: expected.errcode, code: expected.code });

      const result = restoreDatabase({ source: snapshot, databasePath, initializeStaging });
      expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
      expect(result.previousKeptAs).toBeDefined();
      expect(stagingLeft(databasePath)).toEqual([]);
    },
  );
  // Red team rstage M1 (B1 before 672g L1): the swap is refused after the unreadable set moved aside, and the staging
  // directory can no longer be removed (a scanner holding the copy in it). The cleanup that fails must not hide the
  // swap's error or keep the set from going back: the answer is that error itself, the set is back under its own names,
  // and nothing is left under a kept name nobody is told about.
  it("answers the refused swap and puts the set back even when its staging directory cannot be removed", () => {
    const { root, store, databasePath, snapshot } = fixture();
    closeStore(store);
    const journal = cutOffWrite(databasePath);
    const file = readFileSync(databasePath);
    failures.rename = { code: "EIO", message: "EIO: i/o error", times: Infinity };

    let thrown: unknown;
    try {
      restoreDatabase({
        source: snapshot,
        databasePath,
        initializeStaging: (database) => {
          initializeStaging(database);
          failures.stagingUnremovable = true;
        },
      });
    } catch (error) {
      thrown = error;
    }

    expect(failures.renameError).toBeDefined();
    expect(thrown).toBe(failures.renameError);
    expect(readFileSync(databasePath).equals(file)).toBe(true);
    expect(readFileSync(`${databasePath}-journal`).equals(journal)).toBe(true);
    // The one name left beside the set is the staging directory that would not go; no kept set is left unnamed.
    const left = stagingLeft(databasePath);
    expect(left).toHaveLength(1);
    expect(
      readdirSync(root)
        .filter((name) => name !== "backups")
        .sort(),
    ).toEqual([basename(databasePath), `${basename(databasePath)}-journal`, left[0], "snapshot.sqlite"].sort());

    // Once its process is gone, the next restore removes that directory first, keeps the set under a name it reports
    // and finishes.
    failures.rename = undefined;
    failures.stagingUnremovable = false;
    processGone(process.pid);
    const result = restoreDatabase({ source: snapshot, databasePath, initializeStaging });
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    expect(replacedSet(root, result.previousKeptAs)).toEqual({ "": file, "-journal": journal });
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

    const result = restoreDatabase({ source: snapshot, databasePath, initializeStaging });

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

    const result = restoreDatabase({ source: snapshot, databasePath, initializeStaging });

    expect(result.projects).toBe(2);
    expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
    const left = stagingLeft(databasePath);
    expect(left).toHaveLength(1);
    expect(statSync(join(dirname(databasePath), left[0]!, basename(databasePath))).ino).toBe(
      statSync(databasePath).ino,
    );

    failures.stagingUnremovableWhile = undefined;
    processGone(process.pid);
    restoreDatabase({ source: snapshot, databasePath, initializeStaging });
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

    const result = restoreDatabase({ source: snapshot, databasePath, initializeStaging });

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

      const result = restoreDatabase({ source: snapshot, databasePath, initializeStaging });

      expect(result.safetyBackup).toBeUndefined();
      expect(projectNames(databasePath)).toEqual(["Apiary", "Beehive"]);
      expect(replacedSet(root, result.previousKeptAs)[""]?.equals(bytes)).toBe(true);
    },
  );

  // A file damaged past its first pages reads its revisions, so the first look for another user passed; one that opens
  // it while the staging copy is made must not have the file renamed from under it.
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
    try {
      expect(
        codeOf(() =>
          restoreDatabase({
            source: snapshot,
            databasePath,
            initializeStaging: (database) => {
              holder = new DatabaseSync(databasePath);
              holder.exec("BEGIN IMMEDIATE");
              initializeStaging(database);
            },
          }),
        ),
      ).toBe("RESTORE_DATABASE_IN_USE");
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
    try {
      expect(codeOf(() => restoreDatabase({ source: snapshot, databasePath, initializeStaging }))).toBe(
        "RESTORE_DATABASE_IN_USE",
      );
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    expect(readdirSync(dirname(databasePath)).some((name) => name.includes(".replaced-"))).toBe(false);
  });
});
