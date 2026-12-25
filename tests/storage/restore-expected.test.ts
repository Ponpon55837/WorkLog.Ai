import { cpSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROJECT_DATA_TABLES } from "../../packages/core/src/index.js";
import { compareBackup } from "../../packages/storage/src/backup-compare.js";
import { restoreDatabase, RestoreDatabaseError } from "../../packages/storage/src/backup.js";
import type { RestoreExpectation } from "../../packages/storage/src/restore-keys.js";
import { stagingDirectoryOwner } from "../../packages/shared/src/database-path.js";
import { CompareWorld, dropRevisionTable, issueWorld, olderBackup, raw } from "../helpers/compare-world.js";
import { initializeStaging } from "../helpers/restore-world.js";

const faults = vi.hoisted(() => ({ beforeCopy: undefined as (() => void) | undefined }));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    // The staging directory is made between the check of the source file and the copy of it.
    mkdirSync: vi.fn((path: string, options?: unknown) => {
      const made = actual.mkdirSync(path, options as never);
      if (/[\\/]\.wi-\d+-[^\\/]+\.tmp$/.test(String(path))) faults.beforeCopy?.();
      return made;
    }),
  };
});

const roots: string[] = [];
const FIXTURE = fileURLToPath(new URL("../fixtures/upgrade/schema-46.sqlite", import.meta.url));

afterEach(() => {
  faults.beforeCopy = undefined;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Everything a person wrote in a database, as text: two equal answers mean the same data. */
function contentOf(path: string): string | null {
  if (!existsSync(path)) return null;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return JSON.stringify(
      PROJECT_DATA_TABLES.map((table) => [
        table,
        db
          .prepare(`SELECT * FROM ${table}`)
          .all()
          .map((row) => JSON.stringify(row))
          .sort(),
      ]),
    );
  } finally {
    db.close();
  }
}

/** The names a restore could leave beside the database, its safety backups included. */
function besideOf(world: CompareWorld): string[] {
  const safety = join(world.root, "safety");
  return [
    ...readdirSync(world.root).filter((name) => !/-(wal|shm)$|\.name-lock$/.test(name)),
    ...(existsSync(safety) ? readdirSync(safety).map((name) => `safety/${name}`) : []),
  ].sort();
}

interface Attempt {
  readonly error: unknown;
  readonly restored: boolean;
}

function attempt(
  world: CompareWorld,
  source: string,
  expected: RestoreExpectation | undefined,
  duringCopy: () => void = () => undefined,
): Attempt {
  world.stop();
  try {
    restoreDatabase({
      source,
      databasePath: world.path,
      upgradeAllowedAt: world.path,
      backup: { directory: join(world.root, "safety") },
      initializeStaging: (database) => {
        initializeStaging(database);
        duringCopy();
      },
      ...(expected ? { expected } : {}),
    });
    return { error: undefined, restored: true };
  } catch (error) {
    return { error, restored: false };
  }
}

/**
 * The refusal that must change nothing: `others` runs while the dialog is open (before the restore), `duringCopy` and
 * `beforeCopy` inside it. The state compared is the one the restore found.
 */
function expectRefusal(
  world: CompareWorld,
  source: string,
  others: { confirming?: () => void; beforeCopy?: () => void; duringCopy?: () => void },
): void {
  const { expected } = compareBackup(source, world.path);
  others.confirming?.();
  world.stop();
  let found: { beside: string[]; content: string | null } | undefined;
  const look = (): void => {
    found = {
      beside: besideOf(world).filter((name) => stagingDirectoryOwner(name) === undefined),
      content: contentOf(world.path),
    };
  };
  faults.beforeCopy = () => {
    others.beforeCopy?.();
    if (!others.duringCopy) look();
  };
  const run = attempt(world, source, expected, () => {
    if (!others.duringCopy) return;
    others.duringCopy();
    look();
  });
  expect(run.restored).toBe(false);
  expect(run.error).toBeInstanceOf(RestoreDatabaseError);
  expect((run.error as RestoreDatabaseError).code).toBe("RESTORE_PREVIEW_CHANGED");
  expect({ beside: besideOf(world), content: contentOf(world.path) }).toEqual(found);
}

/** `made` runs after the source was read: a read may leave an empty WAL beside it. */
function expectRestored(
  world: CompareWorld,
  source: string,
  confirming: () => void = () => undefined,
  made: () => void = () => undefined,
): void {
  const wanted = contentOf(source);
  made();
  const { expected } = compareBackup(source, world.path);
  confirming();
  const run = attempt(world, source, expected);
  expect(run.error).toBeUndefined();
  expect(contentOf(world.path)).toBe(wanted);
}

describe("restoreDatabase with what the preview compared", () => {
  it("restores when nobody wrote and the service stopped in between", () => {
    const { world, source } = issueWorld(roots);
    world.start();
    expectRestored(world, source);
  });

  it("restores after an Agent only read", () => {
    const { world, source } = issueWorld(roots);
    expectRestored(world, source, () =>
      world.write((store) => store.recordAgentRead({ tool: "work_recall", result: { outcome: "recall" } })),
    );
  });

  it("refuses a Session recorded while the dialog is open", () => {
    const { world, source } = issueWorld(roots);
    expectRefusal(world, source, { confirming: () => world.add() });
  });

  it("refuses a Session recorded while the copy is built", () => {
    const { world, source } = issueWorld(roots);
    expectRefusal(world, source, { duringCopy: () => world.add() });
  });

  it("refuses a changed text even though the three counts stay zero", () => {
    const world = CompareWorld.create(roots);
    const a = world.add();
    const source = world.backup("chosen");
    world.retitle(a, "Another title");
    expect(compareBackup(source, world.path)).toMatchObject({ onlyCurrent: 0, onlyBackup: 0, stateChanged: 0 });
    expectRefusal(world, source, { confirming: () => world.retitle(a, "A third title") });
  });

  it("refuses a backup replaced by another with as many Sessions", () => {
    const { world, source, a } = issueWorld(roots);
    world.retitle(a, "Another title");
    const other = world.backup("other");
    expectRefusal(world, source, { confirming: () => cpSync(other, source) });
  });

  it("refuses a backup replaced between the hash and the copy", () => {
    const { world, source } = issueWorld(roots);
    const other = world.backup("other");
    expectRefusal(world, source, { beforeCopy: () => cpSync(other, source) });
  });

  it("refuses a backup replaced while it is copied", () => {
    const { world, source } = issueWorld(roots);
    const other = world.backup("other");
    expectRefusal(world, source, { duringCopy: () => cpSync(other, source) });
  });

  it("refuses a backup whose WAL changed", () => {
    const { world, source } = issueWorld(roots);
    const db = new DatabaseSync(source);
    try {
      db.exec("PRAGMA journal_mode = WAL; UPDATE sessions SET title = 'in the WAL'");
      expectRefusal(world, source, { confirming: () => db.exec("UPDATE sessions SET title = 'later'") });
    } finally {
      db.close();
    }
  });

  it("restores a WAL-mode backup that another program opens, which leaves an empty WAL", () => {
    const { world, source } = issueWorld(roots);
    let reading: DatabaseSync | undefined;
    try {
      expectRestored(
        world,
        source,
        () => {
          reading = new DatabaseSync(source, { readOnly: true });
          reading.prepare("SELECT count(*) FROM sessions").get();
        },
        () => raw(source, (db) => db.exec("PRAGMA journal_mode = WAL")),
      );
    } finally {
      reading?.close();
    }
  });

  it("refuses the current database replaced by another at the same revision", () => {
    const { world, source } = issueWorld(roots);
    const revision = raw(world.path, (db) => db.prepare("SELECT data_revision AS r FROM change_revisions").get())!;
    const other = CompareWorld.create(roots);
    other.add();
    raw(other.path, (db) =>
      db.prepare("UPDATE change_revisions SET data_revision = ?").run((revision as { r: number }).r),
    );
    expectRefusal(world, source, {
      confirming: () => {
        world.stop();
        for (const suffix of ["", "-wal", "-shm"]) rmSync(`${world.path}${suffix}`, { force: true });
        cpSync(other.path, world.path);
      },
    });
  });

  it("refuses when a missing database appears", () => {
    const { world, source } = issueWorld(roots);
    const aside = join(world.root, "aside");
    cpSync(world.path, aside);
    rmSync(world.path);
    expectRefusal(world, source, { confirming: () => cpSync(aside, world.path) });
  });

  it("restores over a missing database", () => {
    const { world, source } = issueWorld(roots);
    rmSync(world.path);
    expectRestored(world, source);
  });

  it("restores over a damaged database and keeps it", () => {
    const { world, source } = issueWorld(roots);
    writeFileSync(world.path, "not a database at all, only text".repeat(200));
    expectRestored(world, source);
    expect(readdirSync(world.root).some((name) => name.includes(".replaced-"))).toBe(true);
  });

  it("refuses when a damaged database was replaced by a readable one", () => {
    const { world, source } = issueWorld(roots);
    const aside = join(world.root, "aside");
    cpSync(world.path, aside);
    writeFileSync(world.path, "not a database at all, only text".repeat(200));
    expectRefusal(world, source, { confirming: () => cpSync(aside, world.path) });
  });

  it("restores a backup of an older schema, still bound to the keys", () => {
    const { world } = issueWorld(roots);
    const source = olderBackup(world, FIXTURE);
    const { expected } = compareBackup(source, world.path);
    expect(attempt(world, source, expected).error).toBeUndefined();
    expect(readFileSync(world.path).length).toBeGreaterThan(0);
  });

  it("does not check anything without `expected`", () => {
    const { world, source } = issueWorld(roots);
    const wanted = contentOf(source);
    world.add();
    expect(attempt(world, source, undefined).error).toBeUndefined();
    expect(contentOf(world.path)).toBe(wanted);
  });
});

describe("a current database that does not count its writes", () => {
  it("is restored over after a later write, and the backup's bytes are still checked", () => {
    const written = issueWorld(roots);
    dropRevisionTable(written.world.path);
    expectRestored(written.world, written.source, () =>
      raw(written.world.path, (db) => db.exec("UPDATE sessions SET title = 'written after the comparison'")),
    );

    const swapped = issueWorld(roots);
    dropRevisionTable(swapped.world.path);
    expectRefusal(swapped.world, swapped.source, {
      confirming: () => raw(swapped.source, (db) => db.exec("UPDATE sessions SET title = 'another backup'")),
    });
  });
});
