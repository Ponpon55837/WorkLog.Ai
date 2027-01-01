import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { listDatabaseBackups } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { projectRootRepairs } from "../../packages/storage/src/project-path-remap.js";
import { ProjectRepository } from "../../packages/storage/src/project-repository.js";
import { insertProject as insertRawProject } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// A root saved before canonicalization: mixed case on Windows, a trailing separator elsewhere.
const legacyRoot = process.platform === "win32" ? "C:\\Fictional\\Legacy-Project" : "/fictional/legacy-project/";
const canonicalRoot = canonicalizeProjectRoot(legacyRoot);

// What `db:restore --remap-root` stored as typed.
const respelledRoots =
  process.platform === "win32"
    ? ["C:/Fictional/Legacy-Project", "C:\\Fictional\\\\Legacy-Project", "C:\\Fictional\\x\\..\\Legacy-Project"]
    : ["/fictional//legacy-project", "/fictional/x/../legacy-project", "//fictional/./legacy-project/"];

const roots: string[] = [];

function openDatabase(): { databasePath: string; db: DatabaseSync } {
  const root = makeTemporaryDirectory("work-intelligence-project-root-");
  roots.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const db = new DatabaseSync(databasePath);
  initializeWorkIntelligenceDatabase(db, databasePath);
  return { databasePath, db };
}

function insertProject(db: DatabaseSync, id: string, rootPath: string): void {
  const at = "2026-09-24T00:00:00.000Z";
  const project = { id, name: id, root_path: rootPath, status: "tracked", created_at: at, updated_at: at };
  insertRawProject(db, project, "as-written");
}

function rootPaths(db: DatabaseSync): Record<string, string> {
  const rows = db.prepare("SELECT id, root_path AS rootPath FROM projects ORDER BY id").all() as Array<{
    id: string;
    rootPath: string;
  }>;
  return Object.fromEntries(rows.map((row) => [row.id, row.rootPath]));
}

const changesOf = (db: DatabaseSync): unknown => db.prepare("SELECT total_changes() AS changes").get()?.changes;

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("legacy project root canonicalization", () => {
  it("canonicalizes an old root on startup so a tracked project is found again, after a backup", () => {
    const { databasePath, db } = openDatabase();
    try {
      insertProject(db, "legacy", legacyRoot);
      expect(new ProjectRepository(db).getByRootPath(legacyRoot)).toBeUndefined();

      initializeWorkIntelligenceDatabase(db, databasePath);

      expect(rootPaths(db)).toEqual({ legacy: canonicalRoot });
      expect(new ProjectRepository(db).getByRootPath(legacyRoot)).toMatchObject({ id: "legacy", status: "tracked" });
      expect(listDatabaseBackups(databasePath)).toHaveLength(1);

      initializeWorkIntelligenceDatabase(db, databasePath);
      expect(listDatabaseBackups(databasePath)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it.each(respelledRoots)("repairs %s, backed up first, and writes nothing the next time", (written) => {
    const { databasePath, db } = openDatabase();
    try {
      insertProject(db, "legacy", written);

      initializeWorkIntelligenceDatabase(db, databasePath);

      expect(rootPaths(db)).toEqual({ legacy: canonicalRoot });
      const [backup, ...others] = listDatabaseBackups(databasePath);
      expect(others).toEqual([]);
      const before = new DatabaseSync(join(dirname(databasePath), "backups", backup?.fileName ?? ""), {
        readOnly: true,
      });
      expect(rootPaths(before)).toEqual({ legacy: written });
      before.close();

      const afterRepair = changesOf(db);
      initializeWorkIntelligenceDatabase(db, databasePath);
      expect(changesOf(db)).toBe(afterRepair);
      expect(listDatabaseBackups(databasePath)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("leaves a root from another platform for the location service instead of resolving it here", () => {
    const { databasePath, db } = openDatabase();
    const foreignRoot = process.platform === "win32" ? "/Users/fictional/mac-project" : "C:\\Fictional\\Win-Project";
    try {
      insertProject(db, "foreign", foreignRoot);

      initializeWorkIntelligenceDatabase(db, databasePath);

      expect(rootPaths(db)).toEqual({ foreign: foreignRoot });
      expect(listDatabaseBackups(databasePath)).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("leaves an old root unchanged when another project already owns its canonical root", () => {
    const { databasePath, db } = openDatabase();
    try {
      insertProject(db, "canonical", canonicalRoot);
      insertProject(db, "legacy", legacyRoot);

      initializeWorkIntelligenceDatabase(db, databasePath);

      expect(rootPaths(db)).toEqual({ canonical: canonicalRoot, legacy: legacyRoot });
      expect(new ProjectRepository(db).getByRootPath(legacyRoot)).toMatchObject({ id: "canonical" });
      expect(listDatabaseBackups(databasePath)).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});

describe("a folder whose name starts or ends with a space", () => {
  it.skipIf(process.platform === "win32")("stays the root it was registered as when the database opens again", () => {
    const { databasePath, db } = openDatabase();
    try {
      initializeWorkIntelligenceDatabase(db, databasePath);
      const roots = ["/fictional/orchard /", "/fictional/ orchard", "/fictional/orchard \u3000/"];
      const stored = Object.fromEntries(roots.map((root, index) => [`p${index}`, canonicalizeProjectRoot(root)]));
      for (const [id, root] of Object.entries(stored)) insertProject(db, id, root);
      const before = changesOf(db);
      initializeWorkIntelligenceDatabase(db, databasePath);
      expect(rootPaths(db)).toEqual(stored);
      expect(changesOf(db)).toBe(before);
    } finally {
      db.close();
    }
  });

  it.each(["linux", "win32"] as const)("has one stored form, which is that of itself on %s", (platform) => {
    const top = platform === "win32" ? "C:\\Work" : "/work";
    for (const name of [
      "orchard",
      "orchard ",
      " orchard",
      "orchard /",
      "orchard \t/",
      "a/../orchard /",
      "orchard\\\\",
      "..\t/",
      "",
      " /",
      "/ /",
    ]) {
      const stored = canonicalizeProjectRoot(`${top}/${name}`, platform);
      expect(canonicalizeProjectRoot(stored, platform), name).toBe(stored);
    }
  });
});

describe("project root repairs on Windows", () => {
  const repairs = (written: readonly string[]) =>
    projectRootRepairs(
      written.map((rootPath, index) => ({ id: String(index), rootPath })),
      "win32",
    );

  it.each(["C:/Users/Me/Apiary", "c:\\users\\me\\apiary\\", "C:\\Users\\Me\\x\\..\\Apiary", "C:/Users/Me\\Apiary"])(
    "repairs %s",
    (written) => {
      expect(repairs([written])).toEqual([{ id: "0", rootPath: "c:\\users\\me\\apiary" }]);
    },
  );

  it("leaves stored roots, roots of another platform and roots that would meet as they are", () => {
    expect(repairs([])).toEqual([]);
    expect(repairs(["c:\\users\\me\\apiary", "/Users/me//apiary", "/Volumes/New/work/"])).toEqual([]);
    expect(repairs(["c:\\work", "C:/Work"])).toEqual([]);
    expect(repairs(["C:/Work", "C:\\WORK"])).toEqual([{ id: "0", rootPath: "c:\\work" }]);
  });
});
