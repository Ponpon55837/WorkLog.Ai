import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
 * #659 M-r2, advice-p1x4 X5-X7: the name lock X held over a restore's swap and over a creation's check and publish,
 * against real product calls in other processes.
 */
const steps = vi.hoisted(() => ({
  beforeRename: undefined as ((from: string, to: string) => void) | undefined,
  afterRename: undefined as ((from: string, to: string) => void) | undefined,
  beforeLink: undefined as ((from: string, to: string) => void) | undefined,
  beforeRm: undefined as ((path: string) => void) | undefined,
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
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
    rmSync: vi.fn((path: string, options?: unknown) => {
      steps.beforeRm?.(String(path));
      actual.rmSync(path, options as never);
    }),
  };
});

const sandboxes: BarrierSandbox[] = [];
const others: OtherProcess[] = [];
const HOLD = join(import.meta.dirname, "../helpers/name-lock-hold.ts");
const CREATE = `
  import { createDatabaseFile } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, "../../packages/storage/src/database-file-permissions.ts")).href)};
  const started = Date.now();
  try { console.log(JSON.stringify({ published: createDatabaseFile(process.argv.at(-1)), waited: Date.now() - started >= 1000 })); }
  catch (error) { console.log(JSON.stringify({ code: error.code, waited: Date.now() - started >= 4000 })); }
`;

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
const names = (root: string) =>
  readdirSync(root)
    .filter((name) => name.startsWith("work-intelligence.sqlite"))
    .map((name) => name.replace(/\d{8}T\d{6}Z-[0-9a-f]{8}/, "<tau>"))
    .sort();
function hooksOff(): void {
  steps.beforeRename = undefined;
  steps.afterRename = undefined;
  steps.beforeLink = undefined;
  steps.beforeRm = undefined;
}
function creatorElsewhere(world: Place) {
  const run = spawnSync(
    process.execPath,
    ["--import", world.sandbox.loaderUrl, "--input-type=module", "-e", CREATE, world.databasePath],
    {
      env: world.sandbox.environment(),
      encoding: "utf8",
    },
  );
  return run.stdout.trim() || run.stderr.trim().split("\n").slice(-3).join(" | ");
}

/** After everything answered: a connection writes at the name and stays open; a new connection must see its commits. */
function noSplit(label: string, world: Place): void {
  const other = new OtherProcess(world.root);
  others.push(other);
  other.open(world.databasePath);
  other.ask(`db.exec(${JSON.stringify(insertProject("AfterSwap"))}); 0`);
  const held = other.ask<string[]>(`db.prepare("SELECT name FROM projects ORDER BY name").all().map((r) => r.name)`);
  const fresh = projectNames(world.databasePath);
  expect(fresh).toEqual(held);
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

describe("#659 M-r2: the name lock between restores and creations (advice-p1x4 X5-X7)", () => {
  it("P1' (X5): restore B (another process) arrives at each point of A's hold: refused, nothing moved", () => {
    for (const point of ["<before claim>", ".leaving", "-wal", "-shm", "<close>", "<safety backup>", "<removal>"]) {
      const world = place(true);
      let b: unknown;
      const arrive = (): void => {
        hooksOff();
        const before = names(world.root);
        b = elsewhere(world, world.b);
        expect(names(world.root)).toEqual(before);
      };
      steps.beforeRename = (from, to) => {
        if (from !== world.databasePath || !to.endsWith(".leaving")) return;
        if (point === "<before claim>") return arrive();
        steps.beforeRename = undefined;
        commitOnlyToWal(world.databasePath, "OnlyInWal");
      };
      steps.afterRename = (from, to) => {
        const here =
          point === "<close>"
            ? from.endsWith(".leaving")
            : point === ".leaving"
              ? to.endsWith(".leaving")
              : from.endsWith(point);
        if (here) arrive();
      };
      steps.beforeLink = (_from, to) => {
        if (point === "<safety backup>" && to === world.databasePath) arrive();
      };
      steps.beforeRm = (path) => {
        if (point === "<removal>" && /\.replaced-[^.]+$/.test(path)) arrive();
      };
      const a = outcome(() => restore(world, world.a));
      expect(b).toEqual({ code: "RESTORE_DATABASE_IN_USE" });
      expect(a).toMatchObject({ projects: 2, safetyBackup: true });
      expect(projectNames(world.databasePath)).toEqual(["Apiary", "Beehive"]);
      noSplit(`P1' after A's ${point}:`, world);
    }
  });

  // X7 (a). The name is empty under A's hold only with nothing of a set beside it when A restores into a missing
  // database: with a set beside it, the creation's early look refuses it (DATABASE_NEEDS_RECOVERY) before it takes any
  // lock, as X11 and advice-p1x5 table 2.3 keep (a refused creation leaves the folder as it was).
  it("P2': a creation (another process) arrives while A holds the empty name: it waits for the whole 5 s budget at most, then opens A's", async () => {
    const world = place(false);
    let creator: ReturnType<typeof spawn> | undefined;
    let creatorOut = "";
    steps.beforeLink = (_from, to) => {
      if (to !== world.databasePath) return;
      hooksOff();
      creator = spawn(
        process.execPath,
        ["--import", world.sandbox.loaderUrl, "--input-type=module", "-e", CREATE, world.databasePath],
        {
          env: world.sandbox.environment(),
          stdio: ["ignore", "pipe", "inherit"],
        },
      );
      creator.stdout!.on("data", (chunk) => (creatorOut += chunk));
      // Long enough for the creator to build its file and reach the lock while this restore still holds it.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);
      expect(existsSync(world.databasePath)).toBe(false);
    };
    const a = outcome(() => restore(world, world.a));
    await new Promise((resolve) => creator!.once("exit", resolve));
    expect(a).toMatchObject({ projects: 2 });
    expect(JSON.parse(creatorOut)).toEqual({ published: false, waited: true });
    expect(projectNames(world.databasePath)).toEqual(["Apiary", "Beehive"]);
    noSplit("P2'", world);
  });

  it("P2'': a creation arrives while a kept set is beside the empty name and nobody holds the name: refused as before", () => {
    const world = place(true);
    // A restore that stopped with its set kept (previousKeptAs): the set beside the empty name, nobody holding it.
    for (const suffix of ["", "-wal", "-shm"])
      if (existsSync(`${world.databasePath}${suffix}`))
        renameSync(
          `${world.databasePath}${suffix}`,
          `${world.databasePath}.replaced-20261210T000000Z-0badc0de${suffix}`,
        );
    hooksOff();
    const created = creatorElsewhere(world);
    expect(JSON.parse(created)).toMatchObject({ code: "DATABASE_NEEDS_RECOVERY" });
    expect(existsSync(world.databasePath)).toBe(false);
  });

  it("P3': only stray side files; restore B (another process) arrives before A moves them: refused", () => {
    const world = place(false);
    const fs = require("node:fs") as typeof import("node:fs");
    fs.writeFileSync(`${world.databasePath}-shm`, "stray");
    fs.writeFileSync(`${world.databasePath}-wal`, "");
    let b: unknown;
    steps.beforeRename = (from) => {
      if (from !== `${world.databasePath}-wal`) return;
      hooksOff();
      b = elsewhere(world, world.b);
    };
    const a = outcome(() => restore(world, world.a));
    expect(b).toEqual({ code: "RESTORE_DATABASE_IN_USE" });
    expect(a).toMatchObject({ projects: 2 });
    noSplit("P3'", world);
  });

  it("K: the holder is killed right after its claim: the next restore takes the name, finishes the set and backs it up", async () => {
    const world = place(true);
    commitOnlyToWal(world.databasePath, "OnlyInWal");
    const holder = spawn(process.execPath, ["--import", world.sandbox.loaderUrl, HOLD, world.databasePath, "stay"], {
      env: world.sandbox.environment(),
      stdio: ["ignore", "pipe", "inherit"],
    });
    await new Promise((resolve) => holder.stdout!.once("data", resolve));
    const refused = outcome(() => restore(world, world.a));
    expect(refused).toEqual({ code: "RESTORE_DATABASE_IN_USE", previousKeptAs: undefined });
    holder.kill("SIGKILL");
    await new Promise((resolve) => holder.once("exit", resolve));
    const next = outcome(() => restore(world, world.a));
    expect(next).toMatchObject({ projects: 2, safetyBackup: true });
    const backup = readdirSync(world.backupDirectory)[0]!;
    expect(projectNames(join(world.backupDirectory, backup))).toEqual(["Live", "OnlyInWal"]);
    noSplit("K", world);
  });

  it("C: two creations at once (two processes): one publishes, the other opens it", async () => {
    const world = place(false);
    const run = () =>
      new Promise<string>((resolve) => {
        let out = "";
        const child = spawn(
          process.execPath,
          ["--import", world.sandbox.loaderUrl, "--input-type=module", "-e", CREATE, world.databasePath],
          {
            env: world.sandbox.environment(),
            stdio: ["ignore", "pipe", "inherit"],
          },
        );
        child.stdout!.on("data", (chunk) => (out += chunk));
        child.once("exit", () => resolve(out.trim()));
      });
    const answers = (await Promise.all([run(), run(), run()])).map((line) => JSON.parse(line).published);
    expect(answers.filter(Boolean)).toHaveLength(1);
    expect(createDatabaseFile(world.databasePath)).toBe(false);
    expect(integrity(world.databasePath)).toBe("ok");
  });
});
