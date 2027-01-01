import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// #659 M-r1: the backup before an import or a deletion is taken under that write's own lock, after the write gate. An
// upgrade by another process can then land only before the gate (the write is refused and nothing is backed up) or
// after COMMIT; never while the backup takes its name and prunes the older ones. The moment is made exact through
// `linkSync`, which only publishing a snapshot calls: there another connection tries to upgrade the file. Before the
// fix the backup came first, outside the lock, so that upgrade landed, the backup was named and the kept count pruned,
// and the write was then refused: the folder changed for a write that did not happen.
let onLink: (() => void) | undefined;
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  return {
    ...original,
    linkSync: (...args: Parameters<typeof original.linkSync>) => {
      const hook = onLink;
      onLink = undefined;
      hook?.();
      return original.linkSync(...args);
    },
  };
});

const { backupDatabase } = await import("../../packages/storage/src/backup.js");
const { LATEST_SCHEMA_VERSION } = await import("../../packages/storage/src/schema-migrations.js");
const { WorkIntelligenceStore } = await import("../../packages/storage/src/store.js");
type Store = InstanceType<typeof WorkIntelligenceStore>;

const tempDirs: string[] = [];
const stores: Store[] = [];

interface Place {
  readonly root: string;
  readonly databasePath: string;
  readonly backupDirectory: string;
  readonly store: Store;
  readonly projectId: string;
  readonly projectRoot: string;
}

function place(): Place {
  const root = makeTemporaryDirectory("work-intelligence-pre-write-lock-");
  tempDirs.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const backupDirectory = join(root, "backups");
  const store = new WorkIntelligenceStore(databasePath, {
    backup: { directory: backupDirectory, keep: 1, automaticKeep: 1 },
  });
  stores.push(store);
  const projectRoot = join(root, "apiary");
  fs.mkdirSync(projectRoot);
  const project = store.addProject("Apiary", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  return { root, databasePath, backupDirectory, store, projectId: project.id, projectRoot };
}

function voidedSession(target: Place, key: string): string {
  const result = target.store.finalizeSession({
    projectRoot: target.projectRoot,
    idempotencyKey: key,
    title: `Hive check ${key}`,
    summary: "Synthetic.",
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  target.store.setSessionVoid({ sessionId: result.session.id, voided: true, reason: "Recorded as a test." });
  return result.session.id;
}

function bundleWithProject(target: Place, name: string): ReturnType<Store["exportProjectData"]> {
  const source = new WorkIntelligenceStore(":memory:");
  try {
    const projectRoot = join(target.root, name.toLowerCase());
    fs.mkdirSync(projectRoot);
    const project = source.addProject(name, projectRoot);
    source.updateProject(project.id, { status: "tracked" });
    return source.exportProjectData(everyProject(source));
  } finally {
    source.close();
  }
}

function backupFolder(directory: string): Record<string, string> {
  return Object.fromEntries(
    fs
      .readdirSync(directory)
      .filter((name) => fs.statSync(join(directory, name)).isFile())
      .map((name) => [
        name,
        createHash("sha256")
          .update(fs.readFileSync(join(directory, name)))
          .digest("hex"),
      ]),
  );
}

/** Another process's upgrade at the moment the backup takes its name: "upgraded", or "busy" if the lock refused it. */
function upgradeAtPublication(databasePath: string): () => "upgraded" | "busy" | undefined {
  let attempt: "upgraded" | "busy" | undefined;
  onLink = () => {
    const other = new DatabaseSync(databasePath);
    try {
      other
        .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'future', '2030-01-01')")
        .run(LATEST_SCHEMA_VERSION + 1);
      attempt = "upgraded";
    } catch (error) {
      if (!/database is locked/.test(String(error))) throw error;
      attempt = "busy";
    } finally {
      other.close();
    }
  };
  return () => attempt;
}

function outcomeOf(run: () => unknown): { code?: string; result?: unknown } {
  try {
    return { result: run() };
  } catch (error) {
    return { code: (error as { code?: string }).code ?? String(error) };
  }
}

afterEach(() => {
  onLink = undefined;
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("a backup taken before a write, under that write's lock", () => {
  it.each([
    [
      "an import",
      (target: Place) => {
        target.store.importProjectData({ bundle: bundleWithProject(target, "Burrow"), remap: [] });
        const bundle = bundleWithProject(target, "Cellar");
        return () => target.store.importProjectData({ bundle, remap: [] });
      },
    ],
    [
      "a project deletion",
      (target: Place) => {
        // An older manual backup (a deletion's shares its group): a copy of the same second would tie with it.
        const raw = new DatabaseSync(target.databasePath);
        try {
          backupDatabase(raw, target.databasePath, { directory: target.backupDirectory, keep: 1, now: new Date(0) });
        } finally {
          raw.close();
        }
        return () => target.store.deleteProject(target.projectId, "Apiary");
      },
    ],
    [
      "a Session deletion",
      (target: Place) => {
        target.store.deleteSession(voidedSession(target, "earlier"));
        const sessionId = voidedSession(target, "to-delete");
        return () => target.store.deleteSession(sessionId);
      },
    ],
  ] as Array<[string, (target: Place) => () => unknown]>)(
    "keeps an upgrade out from the gate to COMMIT for %s: a refused write would leave the folder as it was",
    (_name, prepare) => {
      const target = place();
      const run = prepare(target);
      const before = backupFolder(target.backupDirectory);
      expect(Object.keys(before)).toHaveLength(1);
      const attempt = upgradeAtPublication(target.databasePath);

      const { code } = outcomeOf(run);
      const after = backupFolder(target.backupDirectory);

      // The rule itself: a refused write leaves no new backup and removes none.
      if (code === "DATABASE_SCHEMA_CHANGED") expect(after).toEqual(before);
      // And the reason it holds: while the backup takes its name, the write lock keeps the upgrade out.
      expect(attempt()).toBe("busy");
      expect(code).toBeUndefined();
      expect(Object.keys(after).filter((name) => !(name in before))).toHaveLength(1);
    },
  );
});
