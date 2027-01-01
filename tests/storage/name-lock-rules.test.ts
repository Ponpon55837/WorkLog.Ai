import { type ChildProcess, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stagingDirectoryNameFor } from "../../packages/shared/src/database-path.js";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { createDatabaseFile } from "../../packages/storage/src/database-file-permissions.js";
import { databaseName, holdDatabaseName, openAttached } from "../../packages/storage/src/database-open.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox } from "../helpers/old-writer-barrier.js";
import { initializeStaging, insertProject, projectNames } from "../helpers/restore-world.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * #659 M-r2, the name lock's own rules (advice-p1x4 X8, X10; advice-p1x5 Y3, Y4, Y8; decisions D1 and D2; the stable
 * sources E1, E2, E4). The other holders run in processes of their own (`name-lock-actor.ts`), as they would in use.
 */
const fsHooks = vi.hoisted(() => ({
  readOnlyFileSystem: undefined as string | undefined,
  noHardLinkTo: undefined as string | undefined,
  beforeLink: undefined as ((from: string, to: string) => void) | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    accessSync: vi.fn((path: string, mode?: number) => {
      if (fsHooks.readOnlyFileSystem === String(path))
        throw Object.assign(new Error("EROFS: read-only file system, access"), { code: "EROFS" });
      actual.accessSync(path, mode);
    }),
    linkSync: vi.fn((from: string, to: string) => {
      fsHooks.beforeLink?.(String(from), String(to));
      if (fsHooks.noHardLinkTo === String(to))
        throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM" });
      actual.linkSync(from, to);
    }),
  };
});

const ACTOR = join(import.meta.dirname, "../helpers/name-lock-actor.ts");
const sandboxes: BarrierSandbox[] = [];
const children: ChildProcess[] = [];

function place(): BarrierSandbox {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  return sandbox;
}

/** An actor in another process; resolves once it printed its first line ("held", or its answer). */
function actor(sandbox: BarrierSandbox, args: string[]): Promise<{ child: ChildProcess; line: string }> {
  const child = spawn(process.execPath, ["--import", sandbox.loaderUrl, ACTOR, ...args], {
    env: sandbox.environment(),
    stdio: ["ignore", "pipe", "inherit"],
  });
  children.push(child);
  return new Promise((resolve, reject) => {
    let out = "";
    child.stdout!.on("data", (chunk) => {
      out += chunk;
      if (out.includes("\n")) resolve({ child, line: out.trim().split("\n")[0]! });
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

/** A database in rollback-journal mode at `path` holding one project, as backups and exports are. */
let made = 0;
function rollbackDatabase(path: string, project = "Kept"): string {
  const workshop = makeTemporaryDirectory("work-intelligence-name-lock-");
  try {
    const store = new WorkIntelligenceStore(join(workshop, "source.sqlite"));
    try {
      store.addProject(project, `/synthetic/${project}`);
      store.exportTo(join(workshop, `copy-${++made}.sqlite`));
    } finally {
      store.close();
    }
    copyFileSync(join(workshop, `copy-${made}.sqlite`), path);
  } finally {
    rmSync(workshop, { recursive: true, force: true });
  }
  return path;
}

/** The same database in WAL mode, as a live database is (advice-p1x6 A13: the stable sources hold in every mode). */
function inMode(path: string, mode: "DELETE" | "WAL"): string {
  if (mode === "WAL") {
    const db = new DatabaseSync(path);
    db.exec("PRAGMA journal_mode = WAL");
    db.close();
  }
  return path;
}

const lockFiles = (folder: string) => readdirSync(folder).filter((name) => name.endsWith(".name-lock"));
const held = (path: string) => holdDatabaseName(databaseName(path), 0, () => true) === undefined;

afterEach(async () => {
  fsHooks.readOnlyFileSystem = undefined;
  fsHooks.noHardLinkTo = undefined;
  fsHooks.beforeLink = undefined;
  for (const child of children.splice(0)) await kill(child);
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

describe("the readers-writer lock on lock(p)", () => {
  it("Y3: processes taking X at once on a lock file nobody made yet: every increment counted, the lock file empty, no journal", async () => {
    const sandbox = place();
    const counter = join(sandbox.root, "counter");
    writeFileSync(counter, "0");
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => actor(sandbox, ["count", sandbox.databasePath, counter, "25"])),
    );
    expect(answers.map((answer) => JSON.parse(answer.line))).toEqual(Array(4).fill({ missed: 0 }));
    expect(readFileSync(counter, "utf8")).toBe("100");
    expect(readFileSync(`${sandbox.databasePath}.name-lock`).length).toBe(0);
    expect(readdirSync(sandbox.root).filter((name) => name.includes("name-lock-"))).toEqual([]);
  }, 60_000);

  it("Y4: S and S share; X cannot be had while S is held, at once or after 300 ms; the holder killed, X at once; S cannot be had under X", async () => {
    const sandbox = place();
    const path = rollbackDatabase(sandbox.databasePath);
    const reader = await actor(sandbox, ["s", path]);
    const second = openAttached(path, { readOnly: true });
    try {
      expect(second.prepare("SELECT name FROM projects").all()).toEqual([{ name: "Kept" }]);
    } finally {
      second.close();
    }
    expect(holdDatabaseName(databaseName(path), 0, () => true)).toBeUndefined();
    const started = performance.now();
    expect(holdDatabaseName(databaseName(path), 300, () => true)).toBeUndefined();
    expect(performance.now() - started).toBeGreaterThanOrEqual(250);
    await kill(reader.child);
    expect(holdDatabaseName(databaseName(path), 0, () => true)).toEqual({ done: true });

    await actor(sandbox, ["x", path]);
    expect(() => openAttached(path, { readOnly: true, busyTimeoutMs: 0 })).toThrow(/locked|busy/i);
  }, 30_000);

  it("X8: the lock file stays, empty, beside the database after a creation and a restore; alone in the folder it is no leftover", () => {
    const sandbox = place();
    const path = sandbox.databasePath;
    expect(createDatabaseFile(path)).toBe(true);
    expect(readFileSync(`${path}.name-lock`).length).toBe(0);
    const source = rollbackDatabase(join(sandbox.root, "source.sqlite"), "Apiary");
    restoreDatabase({
      source,
      databasePath: path,
      upgradeAllowedAt: databaseName(path),
      backup: { directory: join(sandbox.root, "backups") },
      initializeStaging,
    });
    expect(readFileSync(`${path}.name-lock`).length).toBe(0);
    expect(readdirSync(sandbox.root).filter((name) => name.startsWith("work-intelligence.sqlite.name-lock-"))).toEqual(
      [],
    );

    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
    expect(createDatabaseFile(path)).toBe(true);
  });
});

describe("Y8: one deadline for a creation's whole lock acquisition", () => {
  it("returns DATABASE_BUSY after 5 s (± scheduling) while the name is held, with nothing at the name", async () => {
    const sandbox = place();
    await actor(sandbox, ["x", sandbox.databasePath]);
    const started = performance.now();
    let code: unknown;
    try {
      createDatabaseFile(sandbox.databasePath);
    } catch (error) {
      code = (error as { code?: unknown }).code;
    }
    const waited = performance.now() - started;
    expect(code).toBe("DATABASE_BUSY");
    expect(waited).toBeGreaterThanOrEqual(4_900);
    expect(waited).toBeLessThan(6_500);
    expect(existsSync(sandbox.databasePath)).toBe(false);
  }, 30_000);

  it("one deadline across the steps: X held 2 s, then S by a reader: the wait ends at 5 s in all, not 2 s plus another 5 s", async () => {
    const sandbox = place();
    const path = rollbackDatabase(sandbox.databasePath);
    await actor(sandbox, ["x-then-s", path, "2000"]);
    const started = performance.now();
    const got = holdDatabaseName(databaseName(path), 5_000, () => true);
    const waited = performance.now() - started;
    expect(waited).toBeLessThan(6_000);
    if (got === undefined) expect(waited).toBeGreaterThanOrEqual(4_900);
  }, 30_000);

  it("keeps the meaning of an error opening the lock file (here a folder where it would be): not DATABASE_BUSY, no wait", () => {
    const sandbox = place();
    mkdirSync(`${sandbox.databasePath}.name-lock`);
    const started = performance.now();
    let error: { code?: unknown; message?: string } | undefined;
    try {
      createDatabaseFile(sandbox.databasePath);
    } catch (caught) {
      error = caught as { code?: unknown; message?: string };
    }
    expect(error).toBeDefined();
    expect(error!.code).not.toBe("DATABASE_BUSY");
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(existsSync(sandbox.databasePath)).toBe(false);
  });
});

describe("X10: a file put at the name from outside before the publish", () => {
  it("the restore answers in use, the file stays byte for byte, the replaced data is in the safety backup", () => {
    const sandbox = place();
    const path = sandbox.databasePath;
    const live = new WorkIntelligenceStore(path);
    live.addProject("Live", "/synthetic/live");
    live.close();
    const source = rollbackDatabase(join(sandbox.root, "source.sqlite"), "Apiary");
    const outside = Buffer.from("written by another program");
    fsHooks.beforeLink = (_from, to) => {
      if (to !== path) return;
      fsHooks.beforeLink = undefined;
      writeFileSync(path, outside);
    };
    const backupDirectory = join(sandbox.root, "backups");
    let code: unknown;
    try {
      restoreDatabase({
        source,
        databasePath: path,
        upgradeAllowedAt: databaseName(path),
        backup: { directory: backupDirectory },
        initializeStaging,
      });
    } catch (error) {
      code = (error as { code?: unknown }).code;
    }
    expect(code).toBe("RESTORE_DATABASE_IN_USE");
    expect(readFileSync(path).equals(outside)).toBe(true);
    const backups = readdirSync(backupDirectory).filter((name) => name.endsWith(".sqlite"));
    expect(backups.map((name) => projectNames(join(backupDirectory, name)))).toContainEqual(["Live"]);
  });
});

describe("D1: the CLI's SQLite export publishes under the same name lock", () => {
  function exportTo(databasePath: string, target: string): unknown {
    const store = new WorkIntelligenceStore(databasePath);
    try {
      store.exportTo(target);
      return "published";
    } catch (error) {
      return (error as Error).name;
    } finally {
      store.close();
    }
  }

  it.each([
    ["with hard links", false],
    ["without hard links", true],
  ])(
    "%s: a restore holds the name, empty, in another process: the export does not take it or overwrite anything",
    async (_label, noHardLinks) => {
      const sandbox = place();
      const target = join(sandbox.root, "target.sqlite");
      const own = join(sandbox.root, "own.sqlite");
      new WorkIntelligenceStore(own).close();
      if (noHardLinks) fsHooks.noHardLinkTo = target;
      await actor(sandbox, ["x", target]);
      const before = readdirSync(sandbox.root).sort();

      expect(exportTo(own, target)).toBe("SnapshotTargetRefusedError");
      expect(existsSync(target)).toBe(false);
      expect(readdirSync(sandbox.root).sort()).toEqual(before);
    },
    30_000,
  );

  it.each([
    ["a set leaving the name", ".replaced-20261210T000000Z-0badc0de.leaving"],
    ["side files at the name", "-wal"],
  ])("refuses a name with %s, writing nothing there", (_label, suffix) => {
    const sandbox = place();
    const target = join(sandbox.root, "target.sqlite");
    const own = join(sandbox.root, "own.sqlite");
    new WorkIntelligenceStore(own).close();
    writeFileSync(`${target}${suffix}`, "left by an unfinished restore");

    expect(exportTo(own, target)).toBe("SnapshotTargetRefusedError");
    expect(existsSync(target)).toBe(false);
    expect(readFileSync(`${target}${suffix}`, "utf8")).toBe("left by an unfinished restore");
  });

  it("publishes a new name whole, with its lock file beside it, and refuses a name already taken", () => {
    const sandbox = place();
    const target = join(sandbox.root, "target.sqlite");
    const own = join(sandbox.root, "own.sqlite");
    const store = new WorkIntelligenceStore(own);
    store.addProject("Apiary", "/synthetic/apiary");
    store.close();
    expect(exportTo(own, target)).toBe("published");
    expect(projectNames(target)).toEqual(["Apiary"]);
    expect(lockFiles(sandbox.root)).toContain("target.sqlite.name-lock");
    expect(exportTo(own, target)).toBe("SnapshotTargetExistsError");
  });
});

describe("D2 and rule R2: a connection in any journal mode holds S; the stable sources E1–E4", () => {
  it("(a) holds S while idle after hand-over: a restore from another process is refused, the reader keeps the old database", async () => {
    const sandbox = place();
    const path = rollbackDatabase(sandbox.databasePath, "Live");
    const reader = openAttached(path, { readOnly: true });
    try {
      expect(reader.prepare("SELECT name FROM projects").all()).toEqual([{ name: "Live" }]);
      const source = rollbackDatabase(join(sandbox.root, "source.sqlite"), "Apiary");
      const worker = join(import.meta.dirname, "../helpers/restore-worker.ts");
      const run = await new Promise<string>((resolve) => {
        const child = spawn(
          process.execPath,
          ["--import", sandbox.loaderUrl, worker, source, path, join(sandbox.root, "backups")],
          { env: sandbox.environment(), stdio: ["ignore", "pipe", "inherit"] },
        );
        let out = "";
        child.stdout!.on("data", (chunk) => (out += chunk));
        child.once("exit", () => resolve(out.trim().split("\n").pop() ?? ""));
      });
      expect(JSON.parse(run)).toMatchObject({ code: "RESTORE_DATABASE_IN_USE" });
      expect(reader.prepare("SELECT name FROM projects").all()).toEqual([{ name: "Live" }]);
    } finally {
      reader.close();
    }
    expect(held(path)).toBe(false);
  }, 30_000);

  it("fails plainly, never silently unlocked, when its lock cannot be had on an ordinary path", () => {
    const sandbox = place();
    const path = rollbackDatabase(sandbox.databasePath);
    mkdirSync(`${path}.name-lock`);
    expect(() => openAttached(path, { readOnly: true })).toThrow();
  });

  it.each(["DELETE", "WAL"] as const)(
    "(b, E1) %s: on a read-only file system with no lock file: inspected, and no lock file appears beside it",
    (mode) => {
      const sandbox = place();
      const media = join(sandbox.root, "media");
      mkdirSync(media);
      const path = inMode(rollbackDatabase(join(media, "work-intelligence.sqlite")), mode);
      fsHooks.readOnlyFileSystem = media;
      const reader = openAttached(path, { readOnly: true });
      try {
        expect(reader.prepare("SELECT name FROM projects").all()).toEqual([{ name: "Kept" }]);
      } finally {
        reader.close();
      }
      expect(lockFiles(media)).toEqual([]);
    },
  );

  it.each(["DELETE", "WAL"] as const)(
    "E4 %s: a backup file is a sealed snapshot: read without S, no lock file beside it",
    (mode) => {
      const sandbox = place();
      const backups = join(sandbox.root, "backups");
      mkdirSync(backups);
      const path = inMode(rollbackDatabase(join(backups, "work-intelligence-manual-20261210T000000Z.sqlite")), mode);
      const reader = openAttached(path, { readOnly: true });
      try {
        expect(reader.prepare("SELECT name FROM projects").all()).toEqual([{ name: "Kept" }]);
        expect(lockFiles(backups)).toEqual([]);
      } finally {
        reader.close();
      }
      expect(lockFiles(backups)).toEqual([]);
    },
  );

  it.each(["DELETE", "WAL"] as const)(
    "E2/E3 %s: a file in this process's own staging folder, or a name it holds X on, is read without S",
    (mode) => {
      const sandbox = place();
      const staging = join(sandbox.root, stagingDirectoryNameFor("0".repeat(32)));
      mkdirSync(staging);
      const staged = inMode(rollbackDatabase(join(staging, "work-intelligence.sqlite")), mode);
      openAttached(staged, { readOnly: true }).close();
      expect(lockFiles(staging)).toEqual([]);

      const path = inMode(rollbackDatabase(sandbox.databasePath), mode);
      const read = holdDatabaseName(databaseName(path), 0, () => {
        const db = openAttached(path, { readOnly: true });
        try {
          return db.prepare("SELECT name FROM projects").all();
        } finally {
          db.close();
        }
      });
      expect(read).toEqual({ done: [{ name: "Kept" }] });
    },
  );

  it.each(["DELETE", "WAL"] as const)(
    "rule R2 %s: a connection holds S from its open until it closes, writable or read-only",
    (mode) => {
      const sandbox = place();
      const path = inMode(rollbackDatabase(sandbox.databasePath), mode);
      for (const options of [{}, { readOnly: true }]) {
        const db = openAttached(path, options);
        try {
          expect(held(path)).toBe(true);
          if (!("readOnly" in options)) db.exec(insertProject("Written"));
          expect(held(path)).toBe(true);
        } finally {
          db.close();
        }
        expect(held(path)).toBe(false);
      }
    },
  );
});
