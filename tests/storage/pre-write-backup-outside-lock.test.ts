import * as fs from "node:fs";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// The copy a deletion or an import is backed up with is made before its write lock and only compared and named under
// it. `chmodSync` on the staged file is called once per copy, right after VACUUM INTO has read the database: there
// another connection does what another process would.
let duringCopy: ((copy: number) => void) | undefined;
let copies = 0;
vi.mock("node:fs", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs")>();
  return {
    ...original,
    chmodSync: (...args: Parameters<typeof original.chmodSync>) => {
      if (String(args[0]).endsWith("snapshot.sqlite")) {
        copies += 1;
        duringCopy?.(copies);
      }
      return original.chmodSync(...args);
    },
  };
});

const { LATEST_SCHEMA_VERSION } = await import("../../packages/storage/src/schema-migrations.js");
const { WorkIntelligenceStore } = await import("../../packages/storage/src/store.js");
type Store = InstanceType<typeof WorkIntelligenceStore>;

const tempDirs: string[] = [];
const stores: Store[] = [];

function place() {
  const root = makeTemporaryDirectory("work-intelligence-outside-lock-");
  tempDirs.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const backupDirectory = join(root, "backups");
  const store = new WorkIntelligenceStore(databasePath, { backup: { directory: backupDirectory } });
  stores.push(store);
  const projectRoot = join(root, "apiary");
  fs.mkdirSync(projectRoot);
  const project = store.addProject("Apiary", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  return { root, databasePath, backupDirectory, store, projectId: project.id };
}
type Place = ReturnType<typeof place>;

/** Another process: true when it could write, false when the write lock was held. */
function writeFrom(databasePath: string, sql: string, ...values: Array<string | number>): boolean {
  const other = new DatabaseSync(databasePath, { timeout: 0 });
  try {
    other.prepare(sql).run(...values);
    return true;
  } catch (error) {
    if (!/database is locked/.test(String(error))) throw error;
    return false;
  } finally {
    other.close();
  }
}

const markOf = (year: number) => `${2000 + year}-01-01T00:00:00.000Z`;
const leaveMark = (target: Place, mark: string) =>
  writeFrom(target.databasePath, "UPDATE projects SET last_ingested_at = ? WHERE id = ?", mark, target.projectId);

function entries(directory: string): string[] {
  return fs.existsSync(directory) ? fs.readdirSync(directory) : [];
}

function markIn(backup: string): unknown {
  const copy = new DatabaseSync(backup, { readOnly: true });
  try {
    return copy.prepare("SELECT last_ingested_at AS mark FROM projects").get()?.mark;
  } finally {
    copy.close();
  }
}

function deleteAndReadBackup(target: Place): unknown {
  const { backupFileName } = target.store.deleteProject(target.projectId, "Apiary");
  expect(entries(target.backupDirectory)).toEqual([backupFileName]);
  return markIn(join(target.backupDirectory, backupFileName));
}

afterEach(() => {
  duringCopy = undefined;
  copies = 0;
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe("the copy made before the write lock", () => {
  it("is the backup when nothing was written meanwhile", () => {
    const target = place();
    leaveMark(target, markOf(9));
    copies = 0;
    expect(deleteAndReadBackup(target)).toBe(markOf(9));
    expect(copies).toBe(1);
  });

  it("is made again when another process wrote during it", () => {
    const target = place();
    const wrote: boolean[] = [];
    duringCopy = (copy) => {
      if (copy <= 2) wrote.push(leaveMark(target, markOf(copy)));
    };
    expect(deleteAndReadBackup(target)).toBe(markOf(2));
    expect(wrote).toEqual([true, true]);
    expect(copies).toBe(3);
  });

  it("is the backup when an Agent only read meanwhile, and may miss that reading's record", () => {
    const target = place();
    const reader = new WorkIntelligenceStore(target.databasePath);
    stores.push(reader);
    duringCopy = () => reader.recordAgentRead({ tool: "work_search", agentClient: "synthetic", connectionId: "one" });
    const { backupFileName } = target.store.deleteProject(target.projectId, "Apiary");
    expect(copies).toBe(1);
    const readings = (path: string) => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return db.prepare("SELECT audit_revision AS revision FROM change_revisions").get()?.revision;
      } finally {
        db.close();
      }
    };
    expect(readings(join(target.backupDirectory, backupFileName))).toBe(0);
    expect(readings(target.databasePath)).toBe(1);
  });

  it("is made again when the file became another database at the same revision", () => {
    const target = place();
    duringCopy = (copy) => {
      if (copy > 1) return;
      writeFrom(target.databasePath, "UPDATE change_revisions SET database_id = ?", "another-database");
    };
    const { backupFileName } = target.store.deleteProject(target.projectId, "Apiary");
    expect(copies).toBe(2);
    const copy = new DatabaseSync(join(target.backupDirectory, backupFileName), { readOnly: true });
    expect(copy.prepare("SELECT database_id AS id FROM change_revisions").get()?.id).toBe("another-database");
    copy.close();
  });

  it("is made under the lock after others wrote during each of three", () => {
    const target = place();
    const wrote: boolean[] = [];
    duringCopy = (copy) => {
      wrote.push(leaveMark(target, markOf(copy)));
      expect(entries(target.backupDirectory).filter((name) => name.startsWith(".wi-"))).toHaveLength(1);
    };
    expect(deleteAndReadBackup(target)).toBe(markOf(3));
    expect(wrote).toEqual([true, true, true, false]);
  });

  it("is not made for a write the gate refuses", () => {
    const target = place();
    writeFrom(
      target.databasePath,
      "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'future', '2030-01-01')",
      LATEST_SCHEMA_VERSION + 1,
    );
    expect(() => target.store.deleteProject(target.projectId, "Apiary")).toThrow(
      expect.objectContaining({ code: "DATABASE_SCHEMA_CHANGED" }),
    );
    expect(copies).toBe(0);
    expect(fs.existsSync(target.backupDirectory)).toBe(false);
  });

  it.each([
    ["and reads well", false],
    ["and cannot be finished", true],
  ])("leaves nothing when the file is upgraded during it %s", (_name, fails) => {
    const target = place();
    duringCopy = () => {
      writeFrom(
        target.databasePath,
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'future', '2030-01-01')",
        LATEST_SCHEMA_VERSION + 1,
      );
      if (fails) throw new Error("no such column");
    };
    expect(() => target.store.deleteProject(target.projectId, "Apiary")).toThrow(
      expect.objectContaining({ code: "DATABASE_SCHEMA_CHANGED" }),
    );
    expect(copies).toBe(1);
    expect(entries(target.backupDirectory)).toEqual([]);
    expect(target.store.getProjectById(target.projectId)).toBeDefined();
  });

  it("leaves the project and the folder as they were when the disk fills up", () => {
    const target = place();
    duringCopy = () => {
      throw Object.assign(new Error("database or disk is full"), { code: "ERR_SQLITE_ERROR", errcode: 13 });
    };
    expect(() => target.store.deleteProject(target.projectId, "Apiary")).toThrow("disk is full");
    expect(entries(target.backupDirectory)).toEqual([]);
    expect(target.store.getProjectById(target.projectId)).toBeDefined();
  });

  it("is not made for an import that changes nothing", () => {
    const target = place();
    const bundle = target.store.exportProjectData(everyProject(target.store));
    target.store.importProjectData({ bundle, remap: [] });
    expect(copies).toBe(0);
    expect(entries(target.backupDirectory).map((name) => basename(name))).toEqual([]);
  });
});
