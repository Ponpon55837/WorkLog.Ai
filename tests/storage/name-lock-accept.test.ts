import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { restoreDatabase, type RestoreDatabaseResult } from "../../packages/storage/src/backup.js";
import { createDatabaseFile } from "../../packages/storage/src/database-file-permissions.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox } from "../helpers/old-writer-barrier.js";
import {
  commitOnlyToWal,
  initializeStaging,
  insertProject,
  integrity,
  OtherProcess,
  projectNames,
  restoreInAnotherProcess,
} from "../helpers/restore-world.js";
import { databaseName } from "../../packages/shared/src/database-path.js";

/*
 * #659 M-r2, advice-p1x4 section 3.5, cases X1 to X4: the hooks key on "the database file left its name", not on a kept
 * set's spelling, so the same file also runs on the base (9ef358bc), where every case is red.
 */
const steps = vi.hoisted(() => ({
  beforeRename: undefined as ((from: string, to: string) => void) | undefined,
  afterRename: undefined as ((from: string, to: string) => void) | undefined,
  beforeLink: undefined as ((from: string, to: string) => void) | undefined,
  afterMkdir: undefined as ((path: string) => void) | undefined,
  real: undefined as typeof import("node:fs") | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  steps.real = actual;
  return {
    ...actual,
    renameSync: vi.fn((from: string, to: string) => {
      steps.beforeRename?.(String(from), String(to));
      actual.renameSync(from, to);
      steps.afterRename?.(String(from), String(to));
    }),
    linkSync: vi.fn((from: string, to: string) => {
      steps.beforeLink?.(String(from), String(to));
      actual.linkSync(from, to);
    }),
    mkdirSync: vi.fn((path: string, options?: unknown) => {
      const made = actual.mkdirSync(path, options as never);
      steps.afterMkdir?.(String(path));
      return made;
    }),
  };
});

const sandboxes: BarrierSandbox[] = [];
const others: OtherProcess[] = [];

function backupOf(root: string, name: string, projects: readonly string[]): string {
  const store = new WorkIntelligenceStore(join(root, `${name}-source.sqlite`));
  try {
    for (const project of projects) store.addProject(project, join(root, project.toLowerCase()));
    const backup = join(root, `${name}.sqlite`);
    store.exportTo(backup);
    return backup;
  } finally {
    store.close();
  }
}

function place(withDatabase: boolean) {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  const { root, databasePath } = sandbox;
  const a = backupOf(root, "a", ["Apiary", "Beehive"]);
  const b = backupOf(root, "b", ["Cellar", "Dovecote", "Eyrie"]);
  if (withDatabase) {
    const store = new WorkIntelligenceStore(databasePath);
    try {
      store.addProject("Live", join(root, "live"));
    } finally {
      store.close();
    }
  }
  return { sandbox, root, databasePath, backupDirectory: join(root, "backups"), a, b };
}
type Place = ReturnType<typeof place>;

function outcome(run: () => RestoreDatabaseResult) {
  try {
    const { safetyBackup, previousKeptAs, projects } = run();
    return { projects, safetyBackup: safetyBackup !== undefined, previousKeptAs };
  } catch (error) {
    const { code, previousKeptAs } = error as { code?: string; previousKeptAs?: string };
    return { code: code ?? String(error), previousKeptAs };
  }
}
const restore = (world: Place, source: string) =>
  restoreDatabase({
    source,
    databasePath: world.databasePath,
    upgradeAllowedAt: databaseName(world.databasePath),
    backup: { directory: world.backupDirectory },
    initializeStaging,
  });
const elsewhere = (world: Place, source: string) =>
  restoreInAnotherProcess(world.sandbox, {
    root: world.root,
    databasePath: world.databasePath,
    backupDirectory: world.backupDirectory,
    source,
  });
function hooksOff(): void {
  steps.beforeRename = undefined;
  steps.afterRename = undefined;
  steps.beforeLink = undefined;
  steps.afterMkdir = undefined;
}

/** If a database is at the name now, a connection of another process writes there in WAL mode and stays open. */
function writerIfThere(world: Place): OtherProcess | undefined {
  if (!existsSync(world.databasePath)) return undefined;
  const other = new OtherProcess(world.root);
  others.push(other);
  other.open(world.databasePath);
  other.ask(`db.exec(${JSON.stringify(insertProject("FirstWrite"))}); 0`);
  return other;
}

/** Every commit of the connection that stayed open is seen by a new connection; no kept set made only of side files. */
function expectOneDatabase(label: string, world: Place, other: OtherProcess | undefined): void {
  if (other) {
    other.ask(`db.exec(${JSON.stringify(insertProject("AfterSwap"))}); 0`);
    const held = other.ask<string[]>(`db.prepare("SELECT name FROM projects ORDER BY name").all().map((r) => r.name)`);
    const fresh = projectNames(world.databasePath);
    expect(fresh).toEqual(held);
  }
  expect(integrity(world.databasePath)).toBe("ok");
}

afterEach(async () => {
  hooksOff();
  for (const other of others.splice(0)) await other.kill();
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

describe("#659 M-r2: split brain and leftovers (advice-p1x4 X1-X4)", () => {
  it("X1: a second restore arrives after the first took the database file from its name: refused, and one database", () => {
    const world = place(true);
    let b: unknown;
    let other: OtherProcess | undefined;
    const arrive = (): void => {
      hooksOff();
      b = elsewhere(world, world.b);
      other = writerIfThere(world);
    };
    steps.afterRename = (from) => {
      if (from === world.databasePath) arrive();
    };
    // The base never takes a readable file from its name: it renames its copy over it. That rename is its swap.
    steps.beforeRename = (_from, to) => {
      if (to === world.databasePath) arrive();
    };
    const a = outcome(() => restore(world, world.a));
    expectOneDatabase("X1", world, other);
    expect(b).toEqual({ code: "RESTORE_DATABASE_IN_USE" });
    expect(a).toMatchObject({ projects: 2, safetyBackup: true });
  });

  it("X2: only stray side files at the name; a second restore arrives before the first moves them: refused, and one database", () => {
    const world = place(false);
    steps.real!.writeFileSync(`${world.databasePath}-shm`, "stray");
    steps.real!.writeFileSync(`${world.databasePath}-wal`, "");
    let b: unknown;
    let other: OtherProcess | undefined;
    steps.beforeRename = (from) => {
      if (from !== `${world.databasePath}-wal` && from !== `${world.databasePath}-shm`) return;
      hooksOff();
      b = elsewhere(world, world.b);
      other = writerIfThere(world);
    };
    const a = outcome(() => restore(world, world.a));
    expectOneDatabase("X2", world, other);
    expect(b).toEqual({ code: "RESTORE_DATABASE_IN_USE" });
    expect(a).toMatchObject({ projects: 2 });
  });

  it("X3: a creation about to publish; a restore publishes and another claims that file: the creation's file never lands in the claim", () => {
    const world = place(false);
    let other: OtherProcess | undefined;
    let d: unknown;
    let a: unknown;
    let once = true;
    steps.beforeLink = (from, to) => {
      if (!once || to !== world.databasePath) return;
      once = false;
      steps.beforeLink = undefined;
      const fileOfCreation = from;
      d = elsewhere(world, world.b);
      steps.afterRename = (moved) => {
        if (moved !== world.databasePath) return;
        hooksOff();
        // The creation's one remaining step, made here because nothing stops it from landing here.
        steps.real!.linkSync(fileOfCreation, world.databasePath);
        other = writerIfThere(world);
      };
      a = outcome(() => restore(world, world.a));
    };
    let created: unknown;
    try {
      created = createDatabaseFile(world.databasePath);
    } catch (error) {
      created = { code: (error as { code?: string }).code ?? String(error) };
    }
    expectOneDatabase("X3", world, other);
    expect(d).toEqual({ code: "RESTORE_DATABASE_IN_USE" });
    expect(a).toMatchObject({ code: "RESTORE_DATABASE_IN_USE" });
    expect(created).toBe(true);
    expect(projectNames(world.databasePath)).toEqual([]);
  });

  it("X4: a set appears beside the empty name while a creation builds its file: the creation does not publish", () => {
    const world = place(false);
    let planted = false;
    let walBefore: Buffer | undefined;
    steps.afterMkdir = (path) => {
      if (planted || !/\.wi-\d+-.*\.tmp$/.test(path)) return;
      planted = true;
      hooksOff();
      // A restore that was cut off right after it took the database file: the file under a kept name, its WAL at the name.
      const store = new WorkIntelligenceStore(world.databasePath);
      store.addProject("Old", join(world.root, "old"));
      store.close();
      commitOnlyToWal(world.databasePath, "OnlyInWal");
      steps.real!.renameSync(world.databasePath, `${world.databasePath}.replaced-20261210T000000Z-0badc0de.leaving`);
      walBefore = readFileSync(`${world.databasePath}-wal`);
    };
    let created: unknown;
    try {
      created = createDatabaseFile(world.databasePath);
    } catch (error) {
      created = { code: (error as { code?: string }).code ?? String(error) };
    }
    expect(planted).toBe(true);
    expect(created).toEqual({ code: "DATABASE_NEEDS_RECOVERY" });
    expect(existsSync(world.databasePath)).toBe(false);
    expect(readFileSync(`${world.databasePath}-wal`).equals(walBefore!)).toBe(true);
  });
});
