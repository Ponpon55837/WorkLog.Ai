import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { buildSync, stop } from "esbuild";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { stagingDirectoryNameFor } from "../../packages/shared/src/database-path.js";
import { BackupExportStore } from "../../packages/storage/src/backup-export-store.js";
import {
  removeDatabaseFiles,
  restoreDatabase,
  SnapshotTargetRefusedError,
  writeDatabaseCopy,
} from "../../packages/storage/src/backup.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { createDatabaseFile } from "../../packages/storage/src/database-file-permissions.js";
import { databaseName, holdDatabaseName, openAttached } from "../../packages/storage/src/database-open.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox, REPOSITORY_ROOT } from "../helpers/old-writer-barrier.js";
import {
  advanceRevisions,
  cutOffWrite,
  initializeStaging,
  keptNames,
  pause,
  projectNames,
  revisionsOf,
} from "../helpers/restore-world.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// esbuild keeps a process running for the next build.
afterAll(() => stop());

/*
 * #659 p1x6 M-1 (advice-p1x6 §2, §6 A1–A5, A7–A16, A18; red team p1c p2, p7, p1): one readers-writer lock per database
 * name. Every product connection holds S from before it touches the file until its main connection closes, in every
 * journal mode; X(n) ⇒ S_count(n) = 0, so X is the one answer to "in use" for product connections. The other product
 * connections run in processes of their own (`name-lock-opener.ts`, `name-lock-actor.ts`), as they would in use.
 */
const fsHooks = vi.hoisted(() => ({
  beforeRename: undefined as ((from: string, to: string) => void) | undefined,
  beforeLink: undefined as ((from: string, to: string) => void) | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync: vi.fn((from: string, to: string) => {
      fsHooks.beforeRename?.(String(from), String(to));
      actual.renameSync(from, to);
    }),
    linkSync: vi.fn((from: string, to: string) => {
      fsHooks.beforeLink?.(String(from), String(to));
      actual.linkSync(from, to);
    }),
  };
});

const OPENER = join(import.meta.dirname, "../helpers/name-lock-opener.ts");
const ACTOR = join(import.meta.dirname, "../helpers/name-lock-actor.ts");
const sandboxes: BarrierSandbox[] = [];
const children: ChildProcess[] = [];

interface Opened {
  opened: boolean;
  names?: string[];
  errcode?: number;
  code?: string;
}

/** A product connection in another process (`name-lock-opener.ts`), waited for synchronously through files. */
class Opener {
  public readonly dir: string;
  public readonly child: ChildProcess;

  public constructor(sandbox: BarrierSandbox, path: string, kind: "writable" | "read-only", wait: number | "default") {
    this.dir = makeTemporaryDirectory("opener-", sandbox.root);
    this.child = spawn(process.execPath, ["--import", sandbox.loaderUrl, OPENER, path, kind, String(wait), this.dir], {
      env: sandbox.environment(),
      stdio: ["ignore", "ignore", "inherit"],
    });
    children.push(this.child);
  }

  public has(name: string): boolean {
    return existsSync(join(this.dir, name));
  }

  /** Waits on this thread (a restore's synchronous step may be waiting) for `name` and answers its JSON. */
  public read<T = Opened>(name: string): T {
    const started = Date.now();
    while (!this.has(name)) {
      if (Date.now() - started > 60_000) throw new Error(`The opener wrote no ${name}.`);
      pause(5);
    }
    return JSON.parse(readFileSync(join(this.dir, name), "utf8")) as T;
  }

  public go(): { wrote: string; names: string[] } {
    writeFileSync(join(this.dir, "go"), "");
    return this.read("done");
  }

  public exited(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => this.child.once("exit", () => resolve()));
  }
}

function actor(sandbox: BarrierSandbox, args: string[]): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["--import", sandbox.loaderUrl, ACTOR, ...args], {
    env: sandbox.environment(),
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    let out = "";
    child.stdout!.on("data", (chunk) => {
      out += chunk;
      if (out.includes("\n")) resolve(child);
    });
    child.once("exit", (code) => {
      if (!out.includes("\n")) reject(new Error(`The actor exited with ${code} before answering.`));
    });
  });
}

function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGKILL");
  return exited;
}

/** A database holding `Live` at the sandbox's name, in `mode`, and a backup holding `Apiary` and `Beehive`. */
function world(mode: "WAL" | "DELETE" = "WAL") {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  const { root, databasePath } = sandbox;
  const source = join(root, "source.sqlite");
  const sourceStore = new WorkIntelligenceStore(join(root, "source-live.sqlite"));
  for (const name of ["Apiary", "Beehive"]) sourceStore.addProject(name, `/synthetic/${name}`);
  sourceStore.exportTo(source);
  sourceStore.close();
  for (const suffix of ["", "-wal", "-shm"]) rmSync(join(root, `source-live.sqlite${suffix}`), { force: true });
  const store = new WorkIntelligenceStore(databasePath);
  store.addProject("Live", "/synthetic/Live");
  store.close();
  if (mode === "DELETE") {
    const plain = new DatabaseSync(databasePath);
    plain.exec("PRAGMA journal_mode = DELETE");
    plain.close();
  }
  const backupDirectory = join(root, "backups");
  const restore = () =>
    restoreDatabase({
      source,
      databasePath,
      upgradeAllowedAt: databaseName(databasePath),
      backup: { directory: backupDirectory },
      initializeStaging,
    });
  return { sandbox, root, databasePath, source, backupDirectory, restore };
}

function codeOf(run: () => unknown): string {
  try {
    run();
    return "restored";
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
}

const held = (path: string) => holdDatabaseName(databaseName(path), 0, () => true) === undefined;
const primary = (errcode: unknown) => Number(errcode) & 0xff;

afterEach(async () => {
  fsHooks.beforeRename = undefined;
  fsHooks.beforeLink = undefined;
  vi.restoreAllMocks();
  for (const child of children.splice(0)) await kill(child);
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

describe("A1, A2 (red team p2): a product connection opened while a restore holds X, after its look, before takeAside", () => {
  it.each([
    ["WAL", "writable"],
    ["WAL", "read-only"],
    ["DELETE", "writable"],
    ["DELETE", "read-only"],
  ] as const)(
    "%s / %s with no wait: the open fails busy; the restore finishes with its safety backup and no kept set",
    (mode, kind) => {
      const w = world(mode);
      let opened: Opened | undefined;
      fsHooks.beforeRename = (from, to) => {
        if (from !== w.databasePath || !to.endsWith(".leaving")) return;
        fsHooks.beforeRename = undefined;
        opened = new Opener(w.sandbox, w.databasePath, kind, 0).read("opened");
      };

      const result = w.restore();

      expect(opened).toMatchObject({ opened: false });
      expect(primary(opened!.errcode)).toBe(5);
      expect(result.safetyBackup).toBeDefined();
      expect(result.previousKeptAs).toBeUndefined();
      expect(keptNames(w.root)).toEqual([]);
      expect(projectNames(w.databasePath)).toEqual(["Apiary", "Beehive"]);
      expect(projectNames(join(w.backupDirectory, result.safetyBackup!))).toEqual(["Live"]);
    },
    60_000,
  );

  it.each([
    ["WAL", "writable"],
    ["DELETE", "read-only"],
  ] as const)(
    "%s / %s waiting: the open waits out the restore and gets the new database only; its write stays at the name",
    async (mode, kind) => {
      const w = world(mode);
      let opener: Opener | undefined;
      let answeredDuringX = true;
      fsHooks.beforeRename = (from, to) => {
        if (from !== w.databasePath || !to.endsWith(".leaving")) return;
        fsHooks.beforeRename = undefined;
        opener = new Opener(w.sandbox, w.databasePath, kind, 30_000);
        opener.read("trying");
        pause(400);
        answeredDuringX = opener.has("opened");
      };

      const result = w.restore();

      expect(answeredDuringX).toBe(false);
      expect(result.safetyBackup).toBeDefined();
      expect(keptNames(w.root)).toEqual([]);
      expect(opener!.read("opened")).toEqual({ opened: true, names: ["Apiary", "Beehive"] });
      const done = opener!.go();
      await opener!.exited();
      const expected = kind === "writable" ? ["AMarker", "Apiary", "Beehive"] : ["Apiary", "Beehive"];
      expect(done.names).toEqual(expected);
      expect(projectNames(w.databasePath)).toEqual(expected);
    },
    60_000,
  );
});

describe("A3 (red team p7): rule V at the switch, with a product writer trying to open right before the publish", () => {
  it("the writer is refused; each revision is max(replaced, source) + 1, a new database id, the data where it belongs", () => {
    const w = world();
    advanceRevisions(w.databasePath, 10, 6);
    const old = revisionsOf(w.databasePath);
    const source = revisionsOf(w.source);
    let opened: Opened | undefined;
    fsHooks.beforeLink = (_from, to) => {
      if (to !== w.databasePath) return;
      fsHooks.beforeLink = undefined;
      opened = new Opener(w.sandbox, w.databasePath, "writable", 0).read("opened");
    };

    const result = w.restore();

    expect(opened).toMatchObject({ opened: false });
    expect(primary(opened!.errcode)).toBe(5);
    const now = revisionsOf(w.databasePath);
    expect(now.data).toBe(Math.max(old.data, source.data) + 1);
    expect(now.audit).toBe(Math.max(old.audit, source.audit) + 1);
    expect(now.databaseId).not.toBe(old.databaseId);
    expect(now.databaseId).not.toBe(source.databaseId);
    const reopened = new WorkIntelligenceStore(w.databasePath);
    try {
      expect(
        reopened
          .listProjects()
          .map((project) => project.name)
          .sort(),
      ).toEqual(["Apiary", "Beehive"]);
    } finally {
      reopened.close();
    }
    const backup = join(w.backupDirectory, result.safetyBackup!);
    expect(revisionsOf(backup)).toMatchObject({ data: old.data, audit: old.audit });
    expect(projectNames(backup)).toContain("Live");
  }, 60_000);
});

describe("A4 (red team p1, L-1) and A5: a delivered product connection is on the name", () => {
  it("A4: removeDatabaseFiles answers false while a WAL product connection is open; the files stay and its later write is at the name", async () => {
    const w = world();
    const opener = new Opener(w.sandbox, w.databasePath, "writable", "default");
    expect(opener.read("opened")).toMatchObject({ opened: true });
    const before = readdirSync(w.root)
      .filter((name) => name.startsWith("work-intelligence.sqlite"))
      .sort();

    expect(removeDatabaseFiles(w.databasePath, () => true)).toBe(false);

    expect(
      readdirSync(w.root)
        .filter((name) => name.startsWith("work-intelligence.sqlite"))
        .sort(),
    ).toEqual(before);
    expect(opener.go().wrote).toBe("ok");
    await opener.exited();
    expect(projectNames(w.databasePath)).toEqual(["AMarker", "Live"]);
  }, 60_000);

  it.each(["read-only", "writable"] as const)(
    "A5: an idle %s WAL connection: the restore answers in use with nothing moved, no kept set",
    async (kind) => {
      const w = world();
      const opener = new Opener(w.sandbox, w.databasePath, kind, "default");
      expect(opener.read("opened")).toEqual({ opened: true, names: ["Live"] });
      let error: { code?: string; previousKeptAs?: string } | undefined;
      try {
        w.restore();
      } catch (caught) {
        error = caught as typeof error;
      }
      expect(error?.code).toBe("RESTORE_DATABASE_IN_USE");
      expect(error?.previousKeptAs).toBeUndefined();
      expect(readdirSync(w.root).filter((name) => name.includes(".replaced-"))).toEqual([]);
      expect(opener.go().names).toEqual(kind === "writable" ? ["AMarker", "Live"] : ["Live"]);
      await opener.exited();
    },
    60_000,
  );
});

describe("A7, A8: connections of this process", () => {
  it("A7: two connections and an export store open at once; the restore is refused until the last one closes", () => {
    const w = world();
    const first = openDatabaseConnection(w.databasePath);
    const second = openDatabaseConnection(w.databasePath);
    const exporter = new BackupExportStore(w.databasePath, { expectedSchemaVersion: LATEST_SCHEMA_VERSION });
    expect(first.prepare("SELECT count(*) AS n FROM projects").get()).toEqual({ n: 1 });
    expect(second.prepare("SELECT count(*) AS n FROM projects").get()).toEqual({ n: 1 });
    for (const close of [() => first.close(), () => exporter.close()]) {
      expect(codeOf(w.restore)).toBe("RESTORE_DATABASE_IN_USE");
      close();
    }
    expect(codeOf(w.restore)).toBe("RESTORE_DATABASE_IN_USE");
    second.close();
    expect(codeOf(w.restore)).toBe("restored");
    expect(projectNames(w.databasePath)).toEqual(["Apiary", "Beehive"]);
  });

  it("A8: a restore or a removal of the name this process has open: in use or false, and nothing moves", () => {
    const w = world();
    const store = new WorkIntelligenceStore(w.databasePath);
    try {
      const before = readdirSync(w.root).sort();
      expect(codeOf(w.restore)).toBe("RESTORE_DATABASE_IN_USE");
      expect(removeDatabaseFiles(w.databasePath, () => true)).toBe(false);
      expect(readdirSync(w.root).sort()).toEqual(before);
      expect(store.listProjects().map((project) => project.name)).toEqual(["Live"]);
    } finally {
      store.close();
    }
  });
});

describe("A9: what a restore opens under its own X", () => {
  it("opens the name itself, a kept set of it and its staging copy without waiting on itself", () => {
    const w = world();
    const kept = `${w.databasePath}.replaced-20261210T000000Z-0badc0de`;
    const copy = new DatabaseSync(w.databasePath);
    copy.exec(`VACUUM INTO '${kept}'`);
    copy.close();
    const staging = join(w.root, stagingDirectoryNameFor("0".repeat(32)));
    mkdirSync(staging);
    const staged = join(staging, "work-intelligence.sqlite");
    const stager = new DatabaseSync(w.databasePath);
    stager.exec(`VACUUM INTO '${staged}'`);
    stager.close();
    const started = performance.now();
    const read = holdDatabaseName(databaseName(w.databasePath), 0, () =>
      [w.databasePath, kept, staged].map((path) => {
        const db = openDatabaseConnection(path, { busyTimeoutMs: 5_000 });
        try {
          return (db.prepare("SELECT name FROM projects").all() as Array<{ name: string }>)[0]?.name;
        } finally {
          db.close();
        }
      }),
    );
    expect(read).toEqual({ done: ["Live", "Live", "Live"] });
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(readdirSync(staging).filter((name) => name.endsWith(".name-lock"))).toEqual([]);
  });

  it("a worker thread of the same process, with its own module instance, is held off the name while X is held", async () => {
    const w = world();
    const bundle = join(w.root, "database-open.bundle.mjs");
    buildSync({
      entryPoints: [join(REPOSITORY_ROOT, "packages/storage/src/database-open.ts")],
      bundle: true,
      format: "esm",
      platform: "node",
      outfile: bundle,
      alias: {
        "@work-intelligence/shared/database-path": join(REPOSITORY_ROOT, "packages/shared/src/database-path.ts"),
      },
      logLevel: "silent",
    });
    const script = join(w.root, "worker.mjs");
    writeFileSync(
      script,
      `import { workerData, parentPort } from "node:worker_threads";
       const { openAttached } = await import(workerData.bundle);
       try { openAttached(workerData.path, { readOnly: true }).close(); parentPort.postMessage("opened"); }
       catch (error) { parentPort.postMessage("failed " + (error.errcode & 0xff)); }`,
    );
    const inWorker = () =>
      new Promise<string>((resolve, reject) => {
        const worker = new Worker(script, { workerData: { bundle: pathToFileURL(bundle).href, path: w.databasePath } });
        worker.once("message", (message) => {
          resolve(String(message));
          void worker.terminate();
        });
        worker.once("error", reject);
      });
    expect(await inWorker()).toBe("opened");
    const lock = new DatabaseSync(`${w.databasePath}.name-lock`);
    lock.exec("BEGIN EXCLUSIVE");
    try {
      expect(await inWorker()).toBe("failed 5");
    } finally {
      lock.exec("ROLLBACK");
      lock.close();
    }
    let answer: Promise<string> | undefined;
    holdDatabaseName(databaseName(w.databasePath), 0, () => {
      answer = inWorker();
      pause(1_000);
    });
    expect(await answer).toBe("failed 5");
  }, 60_000);
});

describe("A11: an unfinished change, under one S per open", () => {
  const sharesDuring = (run: () => void): number => {
    // S's own read, on a lock file.
    let count = 0;
    const prepare = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (
      this: DatabaseSync,
      sql: string,
    ) {
      if (sql === "SELECT count(*) FROM sqlite_master" && this.location()?.endsWith(".name-lock")) count += 1;
      return prepare.call(this, sql);
    });
    try {
      run();
    } catch {
      // counted either way
    }
    spy.mockRestore();
    return count;
  };

  it("a writable open takes S once, for its look and its open; read-only once", () => {
    const w = world();
    expect(sharesDuring(() => openDatabaseConnection(w.databasePath).close())).toBe(1);
    expect(sharesDuring(() => openDatabaseConnection(w.databasePath, { readOnly: true }).close())).toBe(1);
  });

  it("a hot journal: the writable open stops with DATABASE_NEEDS_RECOVERY, the read-only open with 776, under one S each, released after", () => {
    const w = world();
    cutOffWrite(w.databasePath);
    let code: unknown;
    expect(
      sharesDuring(() => {
        try {
          openDatabaseConnection(w.databasePath);
        } catch (error) {
          code = (error as { code?: unknown }).code;
          throw error;
        }
      }),
    ).toBe(1);
    expect(code).toBe("DATABASE_NEEDS_RECOVERY");
    expect(held(w.databasePath)).toBe(false);
    let errcode: unknown;
    try {
      openAttached(w.databasePath, { readOnly: true });
    } catch (error) {
      errcode = (error as { errcode?: unknown }).errcode;
    }
    expect(errcode).toBe(776);
    expect(held(w.databasePath)).toBe(false);
    expect(existsSync(`${w.databasePath}-journal`)).toBe(true);
  });
});

describe("A12: S waits for X against its own wait", () => {
  it("X held 2 s, then released: a writable open waits for it and opens", async () => {
    const w = world();
    await actor(w.sandbox, ["x-for", w.databasePath, "2000"]);
    const started = performance.now();
    const db = openDatabaseConnection(w.databasePath);
    const waited = performance.now() - started;
    try {
      expect(db.prepare("SELECT name FROM projects").all()).toEqual([{ name: "Live" }]);
    } finally {
      db.close();
    }
    expect(waited).toBeGreaterThanOrEqual(1_000);
    expect(waited).toBeLessThan(4_900);
  }, 30_000);

  it("X held past 5 s: the writable open fails busy at about 5 s, one deadline", async () => {
    const w = world();
    await actor(w.sandbox, ["x", w.databasePath]);
    const started = performance.now();
    let errcode: unknown;
    try {
      openDatabaseConnection(w.databasePath).close();
    } catch (error) {
      errcode = (error as { errcode?: unknown }).errcode;
    }
    const waited = performance.now() - started;
    expect(primary(errcode)).toBe(5);
    expect(waited).toBeGreaterThanOrEqual(4_900);
    expect(waited).toBeLessThan(6_500);
  }, 30_000);
});

describe("A14: rule V2, a kept set whose revisions cannot be read", () => {
  const failRevisionReadsOfKeptSets = (errcode: number, errstr: string) => {
    const prepare = DatabaseSync.prototype.prepare;
    vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql: string) {
      if (/change_revisions/.test(sql) && (this.location() ?? "").includes(".replaced-"))
        throw Object.assign(new Error(errstr), { code: "ERR_SQLITE_ERROR", errcode, errstr });
      return prepare.call(this, sql);
    });
  };

  it.each([
    [10, "disk I/O error", "RESTORE_FILES_LOCKED"],
    [5, "database is locked", "RESTORE_DATABASE_IN_USE"],
  ] as const)(
    "errcode %i on the read: the restore stops with previousKeptAs, the set byte for byte, the name empty",
    (errcode, errstr, expected) => {
      const w = world("DELETE");
      const bytes = readFileSync(w.databasePath);
      failRevisionReadsOfKeptSets(errcode, errstr);
      let error: { code?: string; previousKeptAs?: string } | undefined;
      try {
        w.restore();
      } catch (caught) {
        error = caught as typeof error;
      }
      vi.restoreAllMocks();
      expect(error?.code).toBe(expected);
      expect(error?.previousKeptAs).toMatch(/^work-intelligence\.sqlite\.replaced-/);
      expect(readFileSync(join(w.root, error!.previousKeptAs!)).equals(bytes)).toBe(true);
      expect(existsSync(w.databasePath)).toBe(false);
      const backups = existsSync(w.backupDirectory) ? readdirSync(w.backupDirectory) : [];
      expect(backups.filter((name) => name.endsWith(".sqlite"))).toEqual([]);
    },
  );
});

describe("A15, A16: rule V at the switch, whatever the replaced set holds", () => {
  /** Overwrites the root page of `change_revisions` with bytes that are not a b-tree page. */
  const damageRevisionsPage = (path: string): void => {
    const db = new DatabaseSync(path);
    const { page_size: size } = db.prepare("PRAGMA page_size").get() as { page_size: number };
    const { rootpage } = db.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'change_revisions'").get() as {
      rootpage: number;
    };
    db.close();
    const bytes = readFileSync(path);
    bytes.fill(0x5a, (rootpage - 1) * size, rootpage * size);
    writeFileSync(path, bytes);
  };

  it.each([
    ["is not a database", (path: string): void => writeFileSync(path, "not a database, only some text of its own")],
    ["has its revisions page damaged", damageRevisionsPage],
    ["has a hot journal", (path: string): void => void cutOffWrite(path)],
  ] as const)(
    "A15: the set %s: restored past the source alone with a new id, the set kept under previousKeptAs as it was",
    (_label, damage) => {
      const w = world("DELETE");
      for (const suffix of ["-wal", "-shm"]) rmSync(`${w.databasePath}${suffix}`, { force: true });
      damage(w.databasePath);
      const bytes = readFileSync(w.databasePath);
      const source = revisionsOf(w.source);

      const result = w.restore();

      expect(result.safetyBackup).toBeUndefined();
      expect(readFileSync(join(w.root, result.previousKeptAs!)).equals(bytes)).toBe(true);
      const now = revisionsOf(w.databasePath);
      expect([now.data, now.audit]).toEqual([source.data + 1, source.audit + 1]);
      expect(now.databaseId).not.toBe(source.databaseId);
    },
  );

  /*
   * Rule V2's cell for a name that holds side files and no database file (L-M1-4): counted as 0. A WAL without its
   * database file may hold pages of `change_revisions`, but SQLite reads a WAL only beside its database file, so the
   * set leaves whole under previousKeptAs, unread, and the restored file's new `database_id` keeps any reader keyed by
   * `(database_id, revision)` from taking it for the set's revisions.
   */
  it("A15: only a WAL at the name, holding revisions past the source: counted as 0, kept as it was, a new id", () => {
    const w = world();
    const writer = new DatabaseSync(w.databasePath);
    writer.exec("PRAGMA wal_autocheckpoint = 0");
    writer.exec("UPDATE change_revisions SET data_revision = 500, audit_revision = 500");
    const wal = readFileSync(`${w.databasePath}-wal`);
    writer.close();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${w.databasePath}${suffix}`, { force: true });
    writeFileSync(`${w.databasePath}-wal`, wal);
    const source = revisionsOf(w.source);

    const result = w.restore();

    expect(result.safetyBackup).toBeUndefined();
    expect(result.previousKeptAs).toMatch(/^work-intelligence\.sqlite\.replaced-.*-wal$/);
    expect(readFileSync(join(w.root, result.previousKeptAs!)).equals(wal)).toBe(true);
    const now = revisionsOf(w.databasePath);
    expect([now.data, now.audit]).toEqual([source.data + 1, source.audit + 1]);
    expect(now.databaseId).not.toBe(source.databaseId);
  });

  it.each(["safety backup", "previousKeptAs"] as const)(
    "A16: through the %s path, each revision is max(replaced, source) + 1 and the id is new",
    (path) => {
      const w = world();
      advanceRevisions(w.source, 40, 10);
      advanceRevisions(w.databasePath, 16, 42);
      const replaced = revisionsOf(w.databasePath);
      if (path === "previousKeptAs") writeFileSync(w.backupDirectory, "not a folder");

      const result = w.restore();

      expect(result.safetyBackup === undefined).toBe(path === "previousKeptAs");
      expect(result.previousKeptAs === undefined).toBe(path === "safety backup");
      const now = revisionsOf(w.databasePath);
      expect([now.data, now.audit]).toEqual([41, 43]);
      expect(now.databaseId).not.toBe(replaced.databaseId);
      expect(now.databaseId).not.toBe(revisionsOf(w.source).databaseId);
    },
  );
});

describe("A13, A18: what the lock and the outside look each answer for", () => {
  it("A13: a connection opened through a link to the file or a linked folder holds S on the name it stands for, T(p)", () => {
    // Rollback mode: an idle connection holds no lock on the database file, so only S can refuse the restore.
    const w = world("DELETE");
    const link = join(w.root, "alias.sqlite");
    symlinkSync(w.databasePath, link);
    symlinkSync(w.root, join(w.root, "linked"));
    for (const alias of [link, join(w.root, "linked", "work-intelligence.sqlite")]) {
      for (const readOnly of [false, true]) {
        const db = openDatabaseConnection(alias, { readOnly });
        db.prepare("SELECT count(*) FROM projects").get();
        expect(codeOf(w.restore)).toBe("RESTORE_DATABASE_IN_USE");
        db.close();
      }
    }
    expect(codeOf(w.restore)).toBe("restored");
  });

  it("A18: an outside connection that takes its exclusive lock just after the swap's X is taken: in use, nothing moved", () => {
    const w = world();
    const atName = () => readdirSync(w.root).filter((name) => name.startsWith("work-intelligence.sqlite"));
    const before = atName();
    const exec = DatabaseSync.prototype.exec;
    let exclusive = 0;
    let outside: DatabaseSync | undefined;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql: string) {
      exec.call(this, sql);
      // The first X is the early check for a product connection, the second the swap's.
      if (sql === "BEGIN EXCLUSIVE" && (this.location() ?? "").endsWith(".name-lock") && ++exclusive === 2) {
        outside = new DatabaseSync(w.databasePath);
        outside.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
      }
    });
    let error: { code?: string; previousKeptAs?: string } | undefined;
    try {
      w.restore();
    } catch (caught) {
      error = caught as typeof error;
    } finally {
      vi.restoreAllMocks();
      outside?.close();
    }
    expect(exclusive).toBe(2);
    expect(error?.code).toBe("RESTORE_DATABASE_IN_USE");
    expect(error?.previousKeptAs).toBeUndefined();
    expect(atName()).toEqual(before);
    expect(projectNames(w.databasePath)).toEqual(["Live"]);
  });
});

/*
 * L-M1-2, L-M1-3 (red team p1d): T is made in one place. Every caller of X turns its path into a name once
 * (`databaseName`, the only maker of a `DatabaseName`), `holdDatabaseName` takes that name as it is, and inside X files
 * are opened by the name it hands to `run`. Each case below goes through a link at the path while a product connection
 * holds S on the name the link stands for, so a caller that took X on the path as written would not meet that S.
 */
describe("one T: every X is taken on the name the path stands for, and opens inside it use that name", () => {
  const throughLink = (w: ReturnType<typeof world>, target = w.databasePath): string => {
    const link = join(w.root, "alias.sqlite");
    symlinkSync(target, link);
    return link;
  };

  it("removeDatabaseFiles through a link to the file meets the product's S: false, nothing removed", () => {
    const w = world("DELETE");
    const link = throughLink(w);
    const db = openDatabaseConnection(w.databasePath);
    try {
      const before = readdirSync(w.root).sort();
      expect(removeDatabaseFiles(link, () => true)).toBe(false);
      expect(readdirSync(w.root).sort()).toEqual(before);
    } finally {
      db.close();
    }
  });

  it("a restore through a link to the file meets the product's S: in use, nothing moved", () => {
    const w = world("DELETE");
    const link = throughLink(w);
    const db = openDatabaseConnection(w.databasePath, { readOnly: true });
    try {
      const before = readdirSync(w.root).sort();
      expect(
        codeOf(() =>
          restoreDatabase({
            source: w.source,
            databasePath: link,
            upgradeAllowedAt: databaseName(link),
            backup: { directory: w.backupDirectory },
            initializeStaging,
          }),
        ),
      ).toBe("RESTORE_DATABASE_IN_USE");
      expect(readdirSync(w.root).sort()).toEqual(before);
    } finally {
      db.close();
    }
  });

  it("an export to a link to nothing meets X on the name it points to: refused in use, nothing written", () => {
    const w = world();
    const target = join(w.root, "copy.sqlite");
    const link = throughLink(w, target);
    const source = openDatabaseConnection(w.source, { readOnly: true });
    try {
      const refused = holdDatabaseName(databaseName(target), 0, () => {
        try {
          writeDatabaseCopy(source, link);
          return "written";
        } catch (error) {
          return error instanceof SnapshotTargetRefusedError && /in use/.test(error.message) ? "in use" : String(error);
        }
      });
      expect(refused).toEqual({ done: "in use" });
    } finally {
      source.close();
    }
    expect(existsSync(target)).toBe(false);
  });

  it("a creation through a link to nothing meets X on the name it points to: DATABASE_BUSY, nothing made", () => {
    const w = world();
    const target = join(w.root, "made.sqlite");
    const link = throughLink(w, target);
    const created = holdDatabaseName(databaseName(target), 0, () => codeOf(() => createDatabaseFile(link)));
    expect(created).toEqual({ done: "DATABASE_BUSY" });
    expect(existsSync(target)).toBe(false);
  }, 30_000);

  it("X taken through a linked folder: opens by the name it hands over do not wait on it; another spelling is refused", () => {
    const w = world();
    const linked = join(w.root, "linked");
    symlinkSync(w.root, linked);
    const real = w.databasePath;
    const started = performance.now();
    const read = holdDatabaseName(databaseName(join(linked, "work-intelligence.sqlite")), 0, (name) => {
      const db = openDatabaseConnection(name, { busyTimeoutMs: 5_000 });
      let names: string[];
      try {
        names = (db.prepare("SELECT name FROM projects").all() as Array<{ name: string }>).map((row) => row.name);
      } finally {
        db.close();
      }
      // The same file by its real path is another string: it takes S, and this X refuses it at once.
      let other: unknown;
      try {
        openDatabaseConnection(real, { readOnly: true }).close();
      } catch (error) {
        other = primary((error as { errcode?: unknown }).errcode);
      }
      return { names, other };
    });
    expect(read).toEqual({ done: { names: ["Live"], other: 5 } });
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
