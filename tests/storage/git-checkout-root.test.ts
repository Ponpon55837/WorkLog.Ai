import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { DATABASE_SCHEMA } from "../../packages/storage/src/database-schema.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { applySchemaMigrations, restoreStoredTimeTriggers } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { requestCellLast, undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { counterOf, seedSessionStampWorld } from "../helpers/session-stamp-world.js";
import { appendToRootSql, setProjectRoot } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Migration 70 adds `projects.git_checkout_root`, the checkout a user lets Git be read in for a project inside it
// (#706 A4). A grant belongs to a (project, root) pair, and the grant to follow worktrees to a (project, root,
// checkout) triple: two triggers hold that for every writer. The column is this machine's: no export carries it and no
// import writes it. The migration tests start from a database that really is at schema 69 and holds rows.

const databases: DatabaseSync[] = [];
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const rowsOf = (db: DatabaseSync, sql: string) => db.prepare(sql).all() as Array<Record<string, unknown>>;

function world69(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(DATABASE_SCHEMA);
  db.exec(`CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL
  ); INSERT INTO schema_migrations VALUES (70, 'held back', ''),
    -- Migration 71 adds a column to \`sessions\`, which this file does not test.
    (71, 'session-request-fingerprint', 'fixture'), (72, 'knowledge-page-review-basis', 'fixture'), (73, 'outstanding-item-membership', 'fixture'), (74, 'one-open-request-per-scope', 'fixture'),
    -- Migration 76 renames the counting triggers this file compares with 69's, which it does not test.
    (76, 'record-changes', 'fixture'),
    -- Migration 77 makes the tables of a projection, which an older schema has not, and 78 changes them.
    (77, 'session-paths', 'fixture'), (78, 'graph-files', 'fixture'),
    -- Migration 79 makes another and drops the related-work marks an older schema has.
    (79, 'session-text', 'fixture'),
    -- Migration 80 makes a table of the path projection, which an older schema has not.
    (80, 'knowledge-applies', 'fixture'),
    -- Migration 81 adds a column to knowledge_pages, which this file does not test.
    (81, 'attention-seen-records', 'fixture'),
    -- Migrations 82 and 83 only change indexes of \`sessions\`, which this file does not test.
    (82, 'session-time-indexes', 'fixture'), (83, 'session-list-keys', 'fixture'),
    -- Migration 84 makes another one, and an index over a table of 77.
    (84, 'knowledge-waiting', 'fixture'),
    -- Migration 85 makes the queue triggers again, which an older schema has not.
    (85, 'knowledge-page-state', 'fixture'),
    -- Migration 86 makes the triggers of \`sessions\` again, over a column an older schema has not.
    (86, 'attention-streams', 'fixture'),
    -- Migration 87 adds indexes, which an older schema has not.
    (87, 'foreign-key-child-indexes', 'fixture'),
    -- Migration 88 adds a column to \`change_revisions\`, which an older schema has not.
    (88, 'file-rewrite-debt', 'fixture'),
    -- Migration 89 reads and indexes the links, which this fixture has not.
    (89, 'one-link-per-pair', 'fixture'),
    -- Migration 90 widens a CHECK that an older schema has not.
    (90, 'request-status-elsewhere', 'fixture'),
    -- Migration 91 puts triggers on tables and columns an older schema has not.
    (91, 'deletion-record', 'fixture'),
    -- Migration 92 adds indexes, which an older schema has not.
    (92, 'answer-row-indexes', 'fixture'),
    -- Migration 93 makes the triggers of \`sessions\` again, over the stamps an older schema has not.
    (93, 'first-idempotency-key', 'fixture'),
    -- Migration 94 makes a table of the update requests an older schema keeps in knowledge_pages.
    (94, 'knowledge-page-update-requests', 'fixture'),
    -- Migration 95 adds a column to \`knowledge\`, which this file does not test.
    (95, 'knowledge-own-status', 'fixture'), (96, 'row-versions', 'fixture'),
    -- Migration 97 adds a column to \`session_decisions\`, whose triggers it makes over the ones of 96.
    (97, 'decision-left', 'fixture'),
    -- Migration 98 makes the triggers of 96 again.
    (98, 'unreadable-versions', 'fixture'),
    -- Migration 99 adds a column to \`outstanding_cleanup_proposals\`, which this file does not test.
    (99, 'cleanup-evidence-count', 'fixture')`);
  applySchemaMigrations(db, { timeHashes: null });
  restoreStoredTimeTriggers(db, { timeHashes: null });
  db.exec("DELETE FROM schema_migrations WHERE name = 'held back'");
  seedSessionStampWorld(db);
  return db;
}

function upgrade(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  applySchemaMigrations(db, { timeHashes: null });
  db.exec("COMMIT");
}

const schemaOf = (db: DatabaseSync) =>
  new Map(
    rowsOf(db, "SELECT type, name, sql FROM sqlite_master WHERE name <> 'schema_migrations' AND sql IS NOT NULL").map(
      ({ type, name, sql }) => [`${type} ${name}`, requestCellLast(String(sql).replace(/\s+/g, " ").trim())],
    ),
  );

describe("migration 70 on a database with rows", () => {
  it("keeps every value of every project, a grant to follow included, and no project has a checkout", () => {
    const db = world69();
    db.exec("UPDATE projects SET follow_worktrees = 1 WHERE id = 'p1'");
    const projects = rowsOf(db, "SELECT * FROM projects ORDER BY id");
    const sessions = rowsOf(db, "SELECT * FROM sessions ORDER BY id");
    const counter = counterOf(db);
    expect(projects.map((row) => row.follow_worktrees)).toContain(1);
    upgrade(db);
    expect(rowsOf(db, "SELECT * FROM projects ORDER BY id")).toEqual(
      projects.map((row) => ({ ...row, git_checkout_root: null })),
    );
    expect(rowsOf(db, "SELECT * FROM sessions ORDER BY id")).toEqual(sessions);
    expect(counterOf(db)).toBe(counter);
  });

  it("undone, gives the schema of a real 69, its root trigger word for word, and keeps the rows", () => {
    const real = world69();
    const undone = new DatabaseSync(":memory:");
    databases.push(undone);
    initializeWorkIntelligenceDatabase(undone, ":memory:");
    seedSessionStampWorld(undone);
    undoMigrationsAfter(undone, 69);
    const wanted = schemaOf(real);
    expect(wanted.has("trigger trg_projects_follow_root")).toBe(true);
    expect([...schemaOf(undone)].sort()).toEqual([...wanted].sort());
    expect(rowsOf(undone, "SELECT * FROM projects ORDER BY id")).toEqual(
      rowsOf(real, "SELECT * FROM projects ORDER BY id"),
    );
  });
});

describe("the grants of a project end with what they were given for (M10)", () => {
  const latest = () => {
    const db = world69();
    upgrade(db);
    return db;
  };
  const grants = (db: DatabaseSync) => ({
    ...rowsOf(db, "SELECT follow_worktrees AS follow, git_checkout_root AS root FROM projects WHERE id = 'p1'")[0],
  });

  it("a changed root ends both, by any statement; the same root written again, or another column, ends none", () => {
    const db = latest();
    db.exec("UPDATE projects SET git_checkout_root = '/fictional' WHERE id = 'p1'");
    db.exec("UPDATE projects SET follow_worktrees = 1 WHERE id = 'p1'");
    expect(grants(db)).toEqual({ follow: 1, root: "/fictional" });
    db.exec(`${appendToRootSql("")}, name = 'Renamed' WHERE id = 'p1'`);
    expect(grants(db)).toEqual({ follow: 1, root: "/fictional" });
    setProjectRoot(db, "/fictional/moved", { id: "p1", form: "as-written" });
    expect(grants(db)).toEqual({ follow: 0, root: null });
    // The statement that moves the project cannot also grant.
    const also = { git_checkout_root: "/fictional", follow_worktrees: 1 };
    setProjectRoot(db, "/fictional/again", { id: "p1", also, form: "as-written" });
    expect(grants(db)).toEqual({ follow: 0, root: null });
  });

  it("a changed checkout ends the grant to follow, whether it is given, replaced or ended", () => {
    const db = latest();
    for (const next of ["'/fictional'", "'/other'", "NULL"]) {
      db.exec("UPDATE projects SET follow_worktrees = 1 WHERE id = 'p1'");
      db.exec(`UPDATE projects SET git_checkout_root = ${next} WHERE id = 'p1'`);
      expect(grants(db), next).toMatchObject({ follow: 0 });
    }
  });

  it("holds with recursive triggers on, and an empty path is not a grant", () => {
    const db = latest();
    db.exec("PRAGMA recursive_triggers = ON");
    db.exec("UPDATE projects SET git_checkout_root = '/fictional' WHERE id = 'p1'");
    db.exec("UPDATE projects SET follow_worktrees = 1 WHERE id = 'p1'");
    setProjectRoot(db, "/fictional/moved", { id: "p1", form: "as-written" });
    expect(grants(db)).toEqual({ follow: 0, root: null });
    expect(() => db.exec("UPDATE projects SET git_checkout_root = '' WHERE id = 'p1'")).toThrow(
      /CHECK constraint failed/,
    );
  });
});

describe("a grant is this machine's: export and import (M17)", () => {
  const GRANTED = "/fictional/parent-of-many";
  const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

  function machine(name: string) {
    const directory = makeTemporaryDirectory(`work-intelligence-grant-${name}-`);
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const root = join(directory, "orchard");
    mkdirSync(root);
    const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
    cleanups.push(() => store.close());
    return { root, store };
  }
  const grant = (store: WorkIntelligenceStore) =>
    handle(store).exec(
      `UPDATE projects SET git_checkout_root = '${GRANTED}'; UPDATE projects SET follow_worktrees = 1;`,
    );
  const stored = (store: WorkIntelligenceStore) =>
    handle(store).prepare("SELECT status, git_checkout_root AS root, follow_worktrees AS follow FROM projects").all();

  function exported() {
    const source = machine("source");
    const project = source.store.addProject("Orchard", source.root);
    source.store.updateProject(project.id, { status: "tracked" });
    grant(source.store);
    expect(stored(source.store)).toEqual([{ status: "tracked", root: GRANTED, follow: 1 }]);
    return { source, project, bundle: source.store.exportProjectData({ projectIds: [project.id] }) };
  }

  it("(a) an export names neither grant", () => {
    const { bundle } = exported();
    expect(bundle.tables.projects).toHaveLength(1);
    expect(JSON.stringify(bundle)).not.toMatch(/git_checkout_root|follow_worktrees|parent-of-many/);
  });

  it("(b), (c) an imported project is paused with no grant, also from a file someone wrote the grants into", () => {
    const { source, bundle } = exported();
    for (const forged of [{}, { git_checkout_root: GRANTED, follow_worktrees: 1 }]) {
      const target = machine("target");
      const tables = { ...bundle.tables, projects: bundle.tables.projects.map((row) => ({ ...row, ...forged })) };
      const run = () =>
        target.store.importProjectData({
          bundle: { ...bundle, tables },
          remap: [{ from: source.root, to: target.root }],
          strategy: "newer-wins",
        } as never);
      if ("git_checkout_root" in forged) {
        // The file is either refused or read without the two keys; in both cases no grant is stored.
        try {
          run();
        } catch {
          expect(stored(target.store)).toEqual([]);
          continue;
        }
      } else run();
      expect(stored(target.store)).toEqual([{ status: "paused", root: null, follow: 0 }]);
    }
  });

  it("(d) an import into a database that has the project leaves its grants as they were", () => {
    const { source, bundle } = exported();
    bundle.tables.projects = bundle.tables.projects.map((row) => ({
      ...row,
      name: "Orchard renamed",
      updated_at: "2999-01-01T00:00:00.000Z",
    }));
    source.store.importProjectData({ bundle, remap: [], strategy: "newer-wins" } as never);
    expect(stored(source.store)).toEqual([{ status: "tracked", root: GRANTED, follow: 1 }]);
  });
});
