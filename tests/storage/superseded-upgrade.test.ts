// Migration 75: an item that an active item replaces, directly or through earlier versions, leaves the active ones.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { supersession } from "../../packages/storage/src/knowledge-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const VERSION = 75;
const undo: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => {
  vi.useRealTimers();
  for (const step of undo.splice(0).reverse()) step();
});

function directory(): string {
  const path = makeTemporaryDirectory("wi-superseded-upgrade-");
  undo.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

function open(path: string): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory(), "backups") } });
  const db = (store as unknown as { db: DatabaseSync }).db;
  undo.push(() => db.isOpen && store.close());
  return { store, db };
}

/** A database with one tracked project and one recorded item, the template of the rows a test adds. */
function world() {
  const parent = directory();
  const root = join(parent, "root");
  mkdirSync(root);
  const path = join(parent, "work.sqlite");
  const { store, db } = open(path);
  const projectId = store.addProject("Chains", root).id;
  store.updateProject(projectId, { status: "tracked" });
  const recorded = store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: "template",
      kind: "gotcha",
      title: "Template",
      body: "Template body.",
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  const template = db.prepare("SELECT * FROM knowledge").get() as Record<string, unknown>;
  db.exec("DELETE FROM knowledge");
  const insert = (id: string, change: Record<string, unknown> = {}) =>
    copyRows(db, "knowledge", template)({ id, idempotency_key: id, ...change });
  const point = (id: string, previous: string) =>
    db.prepare("UPDATE knowledge SET supersedes_id = ? WHERE id = ?").run(previous, id);
  return { path, root, projectId, store, db, insert, point };
}

/** Marks the migration as not applied and closes; the next open applies it. */
function holdBack({ store, db }: { store: WorkIntelligenceStore; db: DatabaseSync }): void {
  db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(VERSION);
  store.close();
}

const activeIds = (db: DatabaseSync) =>
  (db.prepare("SELECT id FROM knowledge WHERE status = 'active' ORDER BY id").all() as Array<{ id: string }>).map(
    (row) => row.id,
  );

const revision = (db: DatabaseSync) =>
  (db.prepare("SELECT data_revision AS n FROM change_revisions").get() as { n: number }).n;

describe("migration 75", () => {
  it("archives behind an active item that is off the ring, the ring included", () => {
    const w = world();
    for (const id of ["a", "b", "c", "out", "x", "y"]) w.insert(id);
    // a -> c, b -> a, c -> b is a ring that `out` replaces c of; x and y replace each other and nothing else.
    for (const [id, previous] of [
      ["out", "c"],
      ["a", "c"],
      ["b", "a"],
      ["c", "b"],
      ["x", "y"],
      ["y", "x"],
    ] as const)
      w.point(id, previous);
    const before = revision(w.db);
    holdBack(w);

    const after = open(w.path).db;

    expect(activeIds(after)).toEqual(["out", "x", "y"]);
    expect(revision(after)).toBeGreaterThan(before);
  });

  it("dates the archive, its audit row and the withdrawn convention by the item's own row", () => {
    const w = world();
    w.insert("old", {
      updated_at: "2031-05-01T00:00:00.000Z",
      convention_confirmed_at: "2029-04-01T00:00:00.000Z",
    });
    w.insert("new");
    w.point("new", "old");
    holdBack(w);

    const after = open(w.path).db;

    const at = "2031-05-01T00:00:00.001Z";
    const row = after.prepare("SELECT * FROM knowledge WHERE id = 'old'").get() as Record<string, string>;
    expect([row.status, row.updated_at, row.convention_confirmed_at]).toEqual(["archived", at, null]);
    expect(JSON.parse(row.convention_withdrawal_json!)).toEqual({ at, by: "system", reason: "superseded" });
    expect(after.prepare("SELECT action, occurred_at FROM knowledge_audit WHERE knowledge_id = 'old'").all()).toEqual([
      { action: "archived", occurred_at: at },
    ]);
  });

  it("archives what supersession names, over random graphs", () => {
    const w = world();
    let state = 7;
    const random = (below: number) => (state = (state * 48271) % 2147483647) % below;
    const ids: string[] = [];
    const other = join(directory(), "other");
    mkdirSync(other);
    const projects = [w.projectId, w.store.addProject("Other chains", other).id];
    // Many small graphs over two projects: forks, cycles, tails into cycles and links across projects.
    for (let graph = 0; graph < 60; graph += 1) {
      const members = Array.from({ length: 2 + random(9) }, (_, index) => `g${graph}-${index}`);
      for (const id of members)
        w.insert(id, { project_id: projects[random(8) === 0 ? 1 : 0], status: random(3) ? "active" : "archived" });
      for (const id of members) {
        const previous = members[random(members.length)]!;
        if (previous !== id && random(5)) w.point(id, previous);
      }
      ids.push(...members);
    }
    const expected = supersession(w.db, ids).superseded;
    const wanted = activeIds(w.db).filter((id) => !expected.includes(id));
    expect(expected.length).toBeGreaterThan(20);
    holdBack(w);

    expect(activeIds(open(w.path).db)).toEqual(wanted);
  });
});

/** Two databases holding the same rows: a chain first <- second <- third whose earlier versions are active again. */
function twins() {
  const w = world();
  for (const id of ["first", "second", "third"]) w.insert(id);
  w.point("second", "first");
  w.point("third", "second");
  holdBack(w);
  const other = join(directory(), "work.sqlite");
  copyFileSync(w.path, other);
  return { projectId: w.projectId, one: w.path, other };
}

/** Opens without applying the migration: the machine that has not upgraded yet. */
function notUpgraded(path: string) {
  const db = new DatabaseSync(path);
  db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'held back', '')").run(VERSION);
  db.close();
  return open(path);
}

const rows = (db: DatabaseSync) => db.prepare("SELECT id, status, updated_at, body FROM knowledge ORDER BY id").all();

function send(
  to: { store: WorkIntelligenceStore },
  from: { store: WorkIntelligenceStore },
  projectId: string,
  path: ImportPath,
) {
  vi.setSystemTime(Date.now() + 60_000);
  const bundle = from.store.exportProjectData({ projectIds: [projectId] });
  return importThrough(path, to.store, bundle, { strategy: "newer-wins" });
}

describe.each(IMPORT_PATHS)("two machines around migration 75 (%s)", (path) => {
  it("holds the same rows when both upgrade, on different days", () => {
    const { projectId, one, other } = twins();
    const a = open(one);
    vi.setSystemTime(Date.now() + 86_400_000);
    const b = open(other);
    expect(rows(a.db)).toEqual(rows(b.db));

    send(a, b, projectId, path);
    send(b, a, projectId, path);

    expect(rows(a.db)).toEqual(rows(b.db));
    expect(activeIds(a.db)).toEqual(["third"]);
  });

  it("carries the archive to a machine that has not upgraded, and does not take the old state back", () => {
    const { projectId, one, other } = twins();
    const a = open(one);
    const b = notUpgraded(other);
    const upgraded = rows(a.db);

    send(a, b, projectId, path);
    expect(rows(a.db)).toEqual(upgraded);
    send(b, a, projectId, path);

    expect(rows(b.db)).toEqual(upgraded);
  });

  it("keeps an edit made after the upgrade", () => {
    const { projectId, one, other } = twins();
    const a = open(one);
    const b = open(other);
    vi.setSystemTime(Date.now() + 60_000);
    const root = (b.db.prepare("SELECT root_path FROM projects").get() as { root_path: string }).root_path;
    // The successor is archived by hand, after which the first version may be restored.
    for (const [knowledgeId, status] of [
      ["third", "archived"],
      ["first", "active"],
    ] as const) {
      vi.setSystemTime(Date.now() + 60_000);
      const edited = b.store.updateKnowledge({ projectRoot: root, knowledgeId, status }, "agent");
      expect(edited.outcome).toBe("knowledge_updated");
    }
    expect(activeIds(b.db)).toEqual(["first"]);

    send(a, b, projectId, path);
    send(b, a, projectId, path);

    expect(rows(a.db)).toEqual(rows(b.db));
    expect(activeIds(a.db)).toEqual(["first"]);
  });
});
