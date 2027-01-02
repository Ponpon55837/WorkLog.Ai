import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// A write refused because another process upgraded the file leaves no backup behind, and pushes none out of its kept
// count: the copy is judged by its own schema version, before it takes a name and before anything older is pruned.
const FUTURE_VERSION = LATEST_SCHEMA_VERSION + 1;
/** Above Linux's largest process id, so no real process answers to it. */
const GONE_PROCESS = 4_194_305;
const tempDirs: string[] = [];
const stores: WorkIntelligenceStore[] = [];
let killSpy: { mockRestore: () => void } | undefined;

interface Place {
  readonly root: string;
  readonly databasePath: string;
  readonly backupDirectory: string;
  readonly store: WorkIntelligenceStore;
  readonly projectId: string;
  readonly projectRoot: string;
}

/** A store whose every retention group keeps one copy, so a backup that took a name would push the older one out. */
function place(): Place {
  const root = makeTemporaryDirectory("work-intelligence-backup-schema-");
  tempDirs.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const backupDirectory = join(root, "backups");
  const store = new WorkIntelligenceStore(databasePath, {
    backup: { directory: backupDirectory, keep: 1, automaticKeep: 1 },
  });
  stores.push(store);
  const projectRoot = join(root, "apiary");
  mkdirSync(projectRoot);
  const project = store.addProject("Apiary", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  return { root, databasePath, backupDirectory, store, projectId: project.id, projectRoot };
}

function finalize(target: Place, key: string): string {
  const result = target.store.finalizeSession({
    projectRoot: target.projectRoot,
    idempotencyKey: key,
    title: `Hive check ${key}`,
    summary: "Synthetic.",
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  return result.session.id;
}

/** Another process's upgrade, as far as this store can tell: a newer applied migration in the same file. */
function upgradeInAnotherConnection(databasePath: string): void {
  const other = new DatabaseSync(databasePath);
  try {
    other
      .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'future', '2030-01-01')")
      .run(FUTURE_VERSION);
  } finally {
    other.close();
  }
}

/** Every file in the backup folder, by name, with a hash of its bytes. */
function backupFolder(directory: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(directory)
      .filter((name) => statSync(join(directory, name)).isFile())
      .map((name) => [
        name,
        createHash("sha256")
          .update(readFileSync(join(directory, name)))
          .digest("hex"),
      ]),
  );
}

/** An export holding one tracked project, `name`, whose folder is beside the target's database. */
function bundleWithProject(target: Place, name: string): ReturnType<WorkIntelligenceStore["exportProjectData"]> {
  const source = new WorkIntelligenceStore(":memory:");
  try {
    const projectRoot = join(target.root, name.toLowerCase());
    mkdirSync(projectRoot);
    const project = source.addProject(name, projectRoot);
    source.updateProject(project.id, { status: "tracked" });
    return source.exportProjectData(everyProject(source));
  } finally {
    source.close();
  }
}

/** Fills each retention group the refused writes would use, so pruning after a copy took a name would show. */
function fillRetentionGroups(target: Place): void {
  target.store.createBackup();
  target.store.importProjectData({ bundle: bundleWithProject(target, "Burrow"), remap: [] });
  target.store.backupIfDue(new Date("2020-01-01T00:00:00Z"));
  const voided = finalize(target, "voided-for-deletion");
  target.store.setSessionVoid({ sessionId: voided, voided: true, reason: "Recorded as a test." });
  target.store.deleteSession(voided);
}

function schemaChangedCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

afterEach(() => {
  killSpy?.mockRestore();
  killSpy = undefined;
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("a backup of a database another process upgraded", () => {
  it.each([
    ["a manual backup", (target: Place) => () => target.store.createBackup()],
    ["an automatic backup", (target: Place) => () => target.store.backupIfDue(new Date("2030-06-01T00:00:00Z"))],
    [
      "the backup before a project is deleted",
      (target: Place) => () => target.store.deleteProject(target.projectId, "Apiary"),
    ],
    [
      "the backup before a Session is deleted",
      (target: Place) => {
        const sessionId = finalize(target, "to-delete");
        target.store.setSessionVoid({ sessionId, voided: true, reason: "Recorded as a test." });
        return () => target.store.deleteSession(sessionId);
      },
    ],
    [
      "the backup before an import",
      (target: Place) => {
        const bundle = bundleWithProject(target, "Cellar");
        return () => target.store.importProjectData({ bundle, remap: [] });
      },
    ],
  ] as Array<[string, (target: Place) => () => unknown]>)(
    "is refused for %s, and the backup folder is left as it was",
    (_name, prepare) => {
      const target = place();
      fillRetentionGroups(target);
      const run = prepare(target);
      const before = backupFolder(target.backupDirectory);
      expect(
        Object.keys(before)
          .map((name) => /-(manual|automatic|pre-import|pre-session-delete)-/.exec(name)?.[1])
          .sort(),
      ).toEqual(["automatic", "manual", "pre-import", "pre-session-delete"]);

      upgradeInAnotherConnection(target.databasePath);

      expect(schemaChangedCode(run)).toBe("DATABASE_SCHEMA_CHANGED");
      expect(backupFolder(target.backupDirectory)).toEqual(before);
      expect(readdirSync(target.backupDirectory).filter((name) => name.startsWith(".wi-"))).toEqual([]);
    },
  );

  // The upgrade lands after anything the backup could ask of the live file and before the copy is taken: a check of the
  // live file there (the write gate run first) would pass, and only the copy's own version tells. The moment is made
  // exact through the one call in between, the backup's look for staging directories whose process is gone.
  it("is refused when the upgrade lands between the start of the backup and the copy", () => {
    const target = place();
    target.store.createBackup();
    const before = backupFolder(target.backupDirectory);
    mkdirSync(join(target.backupDirectory, `.wi-${GONE_PROCESS}-0a1b2c3d-0000-4000-8000-00000000000c.tmp`));
    const kill = process.kill.bind(process);
    killSpy = vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
      if (pid !== GONE_PROCESS) return kill(pid, signal);
      upgradeInAnotherConnection(target.databasePath);
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    });

    expect(schemaChangedCode(() => target.store.createBackup())).toBe("DATABASE_SCHEMA_CHANGED");
    expect(backupFolder(target.backupDirectory)).toEqual(before);
  });

  it("is still written for a store whose own version the file has", () => {
    const target = place();
    const created = target.store.createBackup();
    expect(created.outcome).toBe("database_backups");
    expect(Object.keys(backupFolder(target.backupDirectory))).toHaveLength(1);
  });
});
