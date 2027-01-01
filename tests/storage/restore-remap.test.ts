import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { restoreDatabase, type RestorePathRemap } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { projectRootMoves } from "../../packages/storage/src/project-path-remap.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

function directory(): string {
  const made = makeTemporaryDirectory("work-intelligence-restore-remap-");
  directories.push(made);
  return made;
}

function open(file: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(file);
  stores.push(store);
  return store;
}

function backupOf(base: string, roots: readonly string[]): string {
  const file = join(base, "backup.sqlite");
  const store = new WorkIntelligenceStore(file);
  for (const root of roots) store.updateProject(store.addProject("Orchard", root).id, { status: "tracked" });
  store.close();
  return file;
}

function restore(source: string, target: string, remap: readonly RestorePathRemap[]) {
  return restoreDatabase({
    source,
    databasePath: target,
    upgradeAllowedAt: databaseName(target),
    remap,
    initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
  });
}

function save(store: WorkIntelligenceStore, projectRoot: string): string {
  return store.finalizeSession({
    projectRoot,
    idempotencyKey: "after-restore",
    title: "Pruned the orchard",
    summary: "Pruned the orchard.",
    changedFiles: [],
    verification: { status: "passed" },
  }).outcome;
}

const storedRoots = (store: WorkIntelligenceStore): string[] =>
  store
    .listProjects()
    .map((project) => project.rootPath)
    .sort();

function projectsByRoot(file: string): Record<string, string> {
  const store = new WorkIntelligenceStore(file);
  const projects = store.listProjects();
  store.close();
  return Object.fromEntries(projects.map((project) => [project.rootPath, project.id]));
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const made of directories.splice(0)) rmSync(made, { recursive: true, force: true });
});

describe("restoring with moved project roots", () => {
  it.each([
    ["as the folder is", (base: string) => join(base, "new")],
    ["with a doubled separator", (base: string) => `${base}//new`],
    ["through a parent folder", (base: string) => `${base}/x/../new`],
    ["with a trailing separator", (base: string) => `${base}/new/`],
  ])("saves work in the moved project when the new place is written %s", (_name, written) => {
    const base = directory();
    const target = join(base, "restored.sqlite");
    const source = backupOf(base, [join(base, "old", "orchard")]);

    const result = restore(source, target, [{ from: join(base, "old"), to: written(base) }]);

    const moved = join(base, "new", "orchard");
    const store = open(target);
    expect(result.remapped.projects).toBe(1);
    expect(storedRoots(store)).toEqual([canonicalizeProjectRoot(moved)]);
    expect(save(store, moved)).toBe("finalized");
  });

  it.each([
    ["as the earlier one wrote it", (base: string) => `${base}//middle`],
    ["as the folder is", (base: string) => join(base, "middle")],
  ])("applies a later mapping to what an earlier one produced, written %s", (_name, written) => {
    const base = directory();
    const target = join(base, "restored.sqlite");
    const source = backupOf(base, [join(base, "old", "orchard"), join(base, "elsewhere")]);

    const result = restore(source, target, [
      { from: join(base, "old"), to: `${base}//middle` },
      { from: written(base), to: join(base, "new") },
    ]);

    expect(result.remapped.projects).toBe(1);
    expect(storedRoots(open(target))).toEqual(
      [join(base, "elsewhere"), join(base, "new", "orchard")].map((root) => canonicalizeProjectRoot(root)).sort(),
    );
  });

  it("lets two projects trade folders", () => {
    const base = directory();
    const target = join(base, "restored.sqlite");
    const [left, right, middle] = [join(base, "left"), join(base, "right"), join(base, "middle")];
    const source = backupOf(base, [left, right]);
    const before = projectsByRoot(source);

    const result = restore(source, target, [
      { from: left, to: middle },
      { from: right, to: left },
      { from: middle, to: right },
    ]);

    expect(result.remapped.projects).toBe(2);
    expect(projectsByRoot(target)).toEqual({
      [canonicalizeProjectRoot(left)]: before[canonicalizeProjectRoot(right)],
      [canonicalizeProjectRoot(right)]: before[canonicalizeProjectRoot(left)],
    });
  });

  it("stops with both paths named and the current database untouched when two projects would share a folder", () => {
    const base = directory();
    const target = join(base, "restored.sqlite");
    const [left, right] = [join(base, "left", "orchard"), join(base, "right", "orchard")];
    const source = backupOf(directory(), [left, right]);
    open(target).close();
    stores.pop();
    const before = readFileSync(target);
    const files = readdirSync(base).sort();

    const attempt = () =>
      restore(source, target, [
        { from: join(base, "left"), to: join(base, "new") },
        { from: join(base, "right"), to: `${base}//new` },
      ]);

    const stop = { code: "RESTORE_PROJECT_ROOTS_COLLIDE" };
    expect(attempt).toThrow(expect.objectContaining(stop));
    expect(attempt).toThrow(canonicalizeProjectRoot(left));
    expect(attempt).toThrow(canonicalizeProjectRoot(right));
    expect(readFileSync(target)).toEqual(before);
    expect(readdirSync(base).sort()).toEqual(files);
  });

  it("moves each handoff path once, also into a folder another one is moving from", () => {
    const base = directory();
    const target = join(base, "restored.sqlite");
    const root = join(base, "old", "orchard");
    const source = backupOf(base, [root]);
    const store = new WorkIntelligenceStore(source);
    save(store, root);
    store.close();
    const db = new DatabaseSync(source);
    const insert = db.prepare(
      `INSERT INTO raw_snapshots (id, session_id, project_id, kind, source_path, content, captured_at)
       SELECT ?, id, project_id, 'handoff', ?, 'Synthetic handoff', '2026-09-24T00:00:00.000Z' FROM sessions`,
    );
    insert.run("a", "/old/note.md");
    insert.run("b", "/old/code/note.md");
    insert.run("c", null);
    db.close();

    const result = restore(source, target, [{ from: "/old", to: "/old/code" }]);

    const restored = new DatabaseSync(target, { readOnly: true });
    const paths = restored.prepare("SELECT id, source_path AS path FROM raw_snapshots ORDER BY id").all();
    restored.close();
    expect(result.remapped).toEqual({ projects: 0, handoffSnapshots: 2 });
    expect(paths).toEqual([
      { id: "a", path: "/old/code/note.md" },
      { id: "b", path: "/old/code/code/note.md" },
      { id: "c", path: null },
    ]);
  });
});

describe("moved project roots on Windows", () => {
  const move = (roots: readonly string[], mappings: readonly RestorePathRemap[]) =>
    projectRootMoves(
      roots.map((rootPath, index) => ({ id: String(index), rootPath })),
      mappings,
      "win32",
    );

  it.each(["C:\\Users\\Me", "C:/Users/Me", "c:\\users\\me\\", "C:\\Users\\Other\\..\\Me"])(
    "stores a root moved to %s as a save looks it up",
    (to) => {
      const { moves } = move(["/Users/me/Code/apiary"], [{ from: "/Users/me", to }]);
      expect(moves).toEqual([{ id: "0", rootPath: canonicalizeProjectRoot("C:\\Users\\Me\\Code\\apiary", "win32") }]);
    },
  );

  it("applies a later mapping to an earlier one's result, whatever its case and separators", () => {
    const mappings = [
      { from: "/Users/me", to: "C:/Users/Me" },
      { from: "C:\\USERS\\me/Code", to: "D:/Work" },
    ];
    expect(move(["/Users/me/Code/apiary"], mappings).moves).toEqual([{ id: "0", rootPath: "d:\\work\\apiary" }]);
  });

  it("finds a stored root that was never put in the stored form", () => {
    const { moves } = move(["C:/Users/Me/x/../Code"], [{ from: "C:/Users/Me/Code", to: "D:/Work" }]);
    expect(moves).toEqual([{ id: "0", rootPath: "d:\\work" }]);
  });

  it("finds a collision that only the stored form shows, with an unmoved project too", () => {
    const roots = ["C:\\Work\\Apiary", "/Users/me/apiary"];
    expect(move(roots, [{ from: "/Users/me", to: "c:/work" }])).toEqual({
      moves: [],
      collision: { roots: roots, target: "c:\\work\\apiary" },
    });
  });

  it("leaves a root no mapping matches as it is", () => {
    expect(move(["/Users/me/apiary", "C:\\Work\\Apiary"], [{ from: "/Users/you", to: "D:\\x" }]).moves).toEqual([]);
    expect(move([], [{ from: "/a", to: "/b" }]).moves).toEqual([]);
  });
});
