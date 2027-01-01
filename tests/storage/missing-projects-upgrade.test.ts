// Rows of a project that is gone from a very old database (#736): the upgrade adds a placeholder and keeps them.
import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { DATABASE_SCHEMA } from "../../packages/storage/src/database-schema.js";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { addMissingProjects, describeMissingParents } from "../../packages/storage/src/missing-parents.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { applyMigrationsThrough } from "../helpers/schema-migration-fixture.js";
import { setProjectRoot } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const GONE = "0a1b2c3d-gone-project";
const AT = "2025-03-04T05:06:07.000Z";
const fixtureDirectory = resolve(import.meta.dirname, "../fixtures/upgrade");
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporary(): string {
  const directory = makeTemporaryDirectory("wi-missing-projects-");
  directories.push(directory);
  return directory;
}

/** Runs `edit` with foreign keys off, as whatever removed the project did. */
function damage(path: string, edit: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  try {
    edit(db);
  } finally {
    db.close();
  }
}

function read<T>(path: string, query: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return query(db);
  } finally {
    db.close();
  }
}

function addSession(db: DatabaseSync, id: string, projectId: string): void {
  db.prepare(
    `INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at)
     VALUES (?, ?, ?, 'Orphan work', 'Kept', 'finalized', ?, ?)`,
  ).run(id, projectId, `key-${id}`, AT, AT);
  db.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run('{"nextSteps":["Prune"]}', id);
}

/** A database whose migrations stop at `version`. */
function databaseAt(version: number): string {
  const path = join(temporary(), "work.sqlite");
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  db.exec(DATABASE_SCHEMA);
  applyMigrationsThrough(db, version);
  db.close();
  return path;
}

function upgrade(path: string): void {
  new WorkIntelligenceStore(path, { backup: { directory: join(path, "..", "backups") } }).close();
}

const violations = (path: string) => read(path, (db) => db.prepare("PRAGMA foreign_key_check").all());
const projects = (path: string) =>
  read(path, (db) =>
    db.prepare("SELECT id, name, root_path, status, created_at, updated_at FROM projects ORDER BY id").all(),
  );
const placeholder = {
  id: GONE,
  name: "找不到的專案 Missing project (0a1b2c3d)",
  root_path: `/dev/null/missing-project:${GONE}`,
  status: "paused",
  created_at: AT,
  updated_at: AT,
};

/** Every row of the tables that hold facts, over the columns the database had before the upgrade. */
function facts(path: string, columns?: Map<string, string[]>): Map<string, string[]> {
  return read(path, (db) => {
    const result = new Map<string, string[]>();
    for (const [table, names] of columns ?? factColumns(db)) {
      const rows = db.prepare(`SELECT ${names.map((name) => `"${name}"`).join(", ")} FROM "${table}"`).all();
      result.set(table, rows.map((row) => JSON.stringify(row)).sort());
    }
    return result;
  });
}

/** Columns a later migration fills, renumbers or rewrites in every row, orphan or not (see upgrade-samples). */
const UPGRADE_WRITES = new Set(["content_updated_at", "state_changed_at", "walk_seq", "sequence", "is_current"]);

function factColumns(db: DatabaseSync): Map<string, string[]> {
  const tables = ["projects", "sessions", "work_events", "evidence", "knowledge", "session_links", "session_diagrams"];
  return new Map(
    tables.map((table) => [
      table,
      (db.prepare("SELECT name FROM pragma_table_info(?)").all(table) as Array<{ name: string }>)
        .map(({ name }) => name)
        .filter((name) => !UPGRADE_WRITES.has(name)),
    ]),
  );
}

describe("an upgrade of a database that holds rows of a project that is gone", () => {
  it.each([1, 8, 28, 42, 46, 72])("adds one paused placeholder from schema %i", (version) => {
    const path = databaseAt(version);
    damage(path, (db) => addSession(db, "orphan-session", GONE));

    upgrade(path);

    expect(violations(path)).toEqual([]);
    expect(projects(path)).toEqual([placeholder]);
    expect(read(path, (db) => db.prepare("SELECT id, project_id FROM sessions").all())).toEqual([
      { id: "orphan-session", project_id: GONE },
    ]);
    upgrade(path);
    expect(projects(path)).toEqual([placeholder]);
  });

  const samples = [31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43];
  it.each(samples)("keeps every other row of the schema %i sample, upgraded and restored", (version) => {
    const directory = temporary();
    const path = join(directory, "work.sqlite");
    copyFileSync(join(fixtureDirectory, `schema-${version}.sqlite`), path);
    damage(path, (db) => addSession(db, "orphan-session", GONE));
    const columns = read(path, factColumns);
    const before = facts(path, columns);
    const snapshot = join(directory, "snapshot.sqlite");
    copyFileSync(path, snapshot);
    const restored = join(directory, "restored.sqlite");

    upgrade(path);
    restoreDatabase({
      source: snapshot,
      databasePath: restored,
      upgradeAllowedAt: restored,
      initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"),
    });

    for (const upgraded of [path, restored]) {
      expect(violations(upgraded)).toEqual([]);
      const after = facts(upgraded, columns);
      const added = after.get("projects")!.filter((row) => !before.get("projects")!.includes(row));
      expect(added.map((row) => (JSON.parse(row) as { id: string }).id)).toEqual([GONE]);
      after.set(
        "projects",
        after.get("projects")!.filter((row) => !added.includes(row)),
      );
      expect(after).toEqual(before);
    }
  });

  it("keeps a placeholder a placeholder when a restore moves a folder above its root", () => {
    const directory = temporary();
    const snapshot = join(directory, "snapshot.sqlite");
    copyFileSync(join(fixtureDirectory, "schema-42.sqlite"), snapshot);
    damage(snapshot, (db) => {
      addSession(db, "orphan-session", GONE);
      const { id } = db.prepare("SELECT min(id) AS id FROM projects").get() as { id: string };
      setProjectRoot(db, "/dev/old", { id, form: "as-written" });
    });
    const restored = join(directory, "restored.sqlite");

    const { remapped } = restoreDatabase({
      source: snapshot,
      databasePath: restored,
      upgradeAllowedAt: restored,
      initializeStaging: (db) => initializeWorkIntelligenceDatabase(db, ":memory:"),
      remap: [{ from: "/dev", to: "/moved" }],
    });

    expect(remapped.projects).toBe(1);
    const roots = projects(restored).map((project) => project.root_path);
    expect(roots).toContain("/moved/old");
    expect(roots).toContain(placeholder.root_path);
  });

  it("dates a placeholder by the oldest time its rows hold, whatever else a time column holds", () => {
    const path = join(temporary(), "work.sqlite");
    copyFileSync(join(fixtureDirectory, "schema-42.sqlite"), path);
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    const page = (id: string, project: string, covered: string | Uint8Array | null, at: string | Uint8Array) =>
      db
        .prepare(
          `INSERT INTO knowledge_pages (id, project_id, slug, title, question, covered_through_completed_at, created_at,
             updated_at) VALUES (?, ?, ?, 'Page', 'What?', ?, ?, ?)`,
        )
        .run(id, project, id, covered, at, at);
    try {
      page("empty", "gone-empty", "", AT);
      page("later", "gone-two", null, "2025-05-05T00:00:00.000Z");
      page("earlier", "gone-two", null, AT);
      page("blob", "gone-blob", new Uint8Array([1]), new Uint8Array([1]));
      // The oldest row is in one table for the one and in the other table for the other.
      addSession(db, "session-first", "gone-session-first");
      page("page-later", "gone-session-first", null, "2025-05-05T00:00:00.000Z");
      addSession(db, "session-later", "gone-page-first");
      page("page-first", "gone-page-first", null, "2024-01-01T00:00:00.000Z");

      const before = new Date().toISOString();
      addMissingProjects(db);

      const times = new Map(
        (db.prepare("SELECT id, created_at, updated_at FROM projects").all() as Array<Record<string, string>>).map(
          (project) => [project.id, [project.created_at, project.updated_at]],
        ),
      );
      expect(times.get("gone-empty")).toEqual([AT, AT]);
      expect(times.get("gone-two")).toEqual([AT, AT]);
      expect(times.get("gone-session-first")).toEqual([AT, AT]);
      expect(times.get("gone-page-first")![0]).toBe("2024-01-01T00:00:00.000Z");
      // No text at all: the time it was added.
      expect(times.get("gone-blob")![0]! >= before).toBe(true);
    } finally {
      db.close();
    }
  });

  it("only reads a database with nothing missing", () => {
    const path = join(temporary(), "work.sqlite");
    copyFileSync(join(fixtureDirectory, "schema-42.sqlite"), path);
    const db = new DatabaseSync(path);
    try {
      const changes = () => db.prepare("SELECT total_changes() AS n").get();
      const before = changes();
      addMissingProjects(db);
      expect(changes()).toEqual(before);
    } finally {
      db.close();
    }
  });

  it("makes up no project for a report over every project, which names none", () => {
    const path = join(temporary(), "work.sqlite");
    copyFileSync(join(fixtureDirectory, "schema-42.sqlite"), path);
    damage(path, (db) =>
      db
        .prepare(
          `INSERT INTO report_synthesis_requests (id, idempotency_key, scope_type, project_id, period, range_from,
             range_to, status, requested_at) VALUES ('every', 'every', 'all', NULL, 'year', ?, ?, 'pending', ?)`,
        )
        .run("2025-01-01", "2025-12-31", AT),
    );
    const before = projects(path);

    upgrade(path);

    expect(projects(path)).toEqual(before);
    const request = "SELECT project_id FROM report_synthesis_requests WHERE id = 'every'";
    expect(read(path, (db) => db.prepare(request).get())).toEqual({ project_id: null });
  });

  it("finds a missing project from every table that refers to projects", () => {
    const path = join(temporary(), "work.sqlite");
    upgrade(path);
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    try {
      // The rows only have to refer: what else a row must satisfy is not what is read here.
      db.exec("PRAGMA ignore_check_constraints = ON");
      const triggers = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger'").all();
      for (const { name } of triggers as Array<{ name: string }>) db.exec(`DROP TRIGGER "${name}"`);
      const references = db
        .prepare(
          `SELECT m.name AS "table", f."from" AS "column" FROM sqlite_schema m, pragma_foreign_key_list(m.name) f
           WHERE m.type = 'table' AND m.sql NOT LIKE 'CREATE VIRTUAL%' AND f."table" = 'projects'`,
        )
        .all() as Array<{ table: string; column: string }>;
      const expected: string[] = [];
      for (const { table, column } of references) {
        // The queue of a session that is gone is dropped instead: its own test below.
        if (table === "related_work_dirty") continue;
        const columns = db.prepare("SELECT name, type FROM pragma_table_info(?)").all(table) as Array<{
          name: string;
          type: string;
        }>;
        const values = columns.map(({ name, type }) =>
          name === column ? `gone-${table}` : type === "INTEGER" ? 1 : `${table}-${name}`,
        );
        db.prepare(`INSERT INTO "${table}" VALUES (${values.map(() => "?").join(", ")})`).run(...values);
        expected.push(`gone-${table}`);
      }

      addMissingProjects(db);

      expect(expected.length).toBeGreaterThan(10);
      expect(db.prepare("SELECT id FROM projects ORDER BY id").all()).toEqual(expected.sort().map((id) => ({ id })));
    } finally {
      db.close();
    }
  });

  it("leaves a database already at the current version as it is", () => {
    const path = join(temporary(), "work.sqlite");
    upgrade(path);
    damage(path, (db) => addSession(db, "orphan-session", GONE));

    upgrade(path);

    expect(projects(path)).toEqual([]);
  });

  it("adds no placeholder when only an index of the current version is put back", () => {
    const path = join(temporary(), "work.sqlite");
    upgrade(path);
    damage(path, (db) => {
      addSession(db, "orphan-session", GONE);
      db.exec("DROP INDEX idx_projects_status_updated");
    });

    upgrade(path);

    expect(projects(path)).toEqual([]);
    const index = "SELECT count(*) AS n FROM sqlite_schema WHERE name = 'idx_projects_status_updated'";
    expect(read(path, (db) => db.prepare(index).get())).toEqual({ n: 1 });
  });

  it("drops the related-work queue of a session that is gone and makes up no project for it", () => {
    const path = databaseAt(42);
    damage(path, (db) =>
      db.exec("INSERT INTO related_work_dirty (session_id, project_id) VALUES ('gone', 'gone-too')"),
    );

    upgrade(path);

    expect(violations(path)).toEqual([]);
    expect(projects(path)).toEqual([]);
  });

  it("still stops, unchanged, over a missing parent that is not a project, and names it", () => {
    const path = databaseAt(26);
    damage(path, (db) => {
      addSession(db, "orphan-session", GONE);
      db.prepare(
        `INSERT INTO session_diagrams (id, session_id, project_id, idempotency_key, title, kind, source, created_at)
         VALUES ('diagram-1', 'no-such-session', ?, 'd', 'Map', 'mermaid', 'graph TD', ?)`,
      ).run(GONE, AT);
    });
    const before = readFileSync(path);

    expect(() => upgrade(path)).toThrow("session_diagrams 1 筆（第一筆 ID diagram-1）。原本使用的版本仍可開啟");

    expect(readFileSync(path)).toEqual(before);
  });

  it("counts the rows of a table without rowids", () => {
    const path = join(temporary(), "work.sqlite");
    copyFileSync(join(fixtureDirectory, "schema-42.sqlite"), path);
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    try {
      const insert = db.prepare(
        "INSERT INTO related_work_paths (doc_id, project_id, path, doc_date) VALUES (?, ?, ?, ?)",
      );
      const { id } = db.prepare("SELECT id FROM projects LIMIT 1").get() as { id: string };
      for (let row = 0; row < 7; row += 1) insert.run(`gone-${row}`, id, `path-${row}`, AT);
      // A row whose project alone is missing is not one of them: the upgrade fills that parent in.
      const session = db.prepare("SELECT id FROM sessions LIMIT 1").get() as { id: string };
      insert.run(session.id, "gone-project", "path-of-a-project", AT);

      expect(describeMissingParents(db)?.["zh-TW"]).toBe("related_work_paths 7 筆（第一筆 ID 無法取得）");
    } finally {
      db.close();
    }
  });

  it("names a row by at most 64 units of its id, without control characters", () => {
    const path = join(temporary(), "work.sqlite");
    copyFileSync(join(fixtureDirectory, "schema-42.sqlite"), path);
    const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
    try {
      db.prepare(
        `INSERT INTO session_diagrams (id, session_id, project_id, idempotency_key, title, kind, source, created_at)
         VALUES (?, 'no-such-session', (SELECT id FROM projects LIMIT 1), 'd', 'Map', 'mermaid', 'graph TD', ?)`,
      ).run(`a\n${"b".repeat(8000)}`, AT);

      expect(describeMissingParents(db)?.["zh-TW"]).toBe(
        `session_diagrams 1 筆（第一筆 ID a\uFFFD${"b".repeat(62)}…）`,
      );
    } finally {
      db.close();
    }
  });
});
