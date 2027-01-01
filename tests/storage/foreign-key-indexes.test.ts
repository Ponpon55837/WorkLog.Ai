// Deleting a row makes SQLite look for its children by every foreign key that points at it. Every table here is a child
// or a parent in the cascade of a project, so every foreign key counts: a lookup is one seek by the key's own column,
// or the key is named below with the reason one read of the whole table is enough.
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { copySample } from "../helpers/sample-copy.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

interface ForeignKey {
  child: string;
  parent: string;
  /** The child's columns in the key's order; the first is the one that tells one parent from another. */
  columns: string[];
}

/**
 * One deletion removes one project, so its children are looked for once. The column looked for stands before the long
 * ones, so a read of the whole table follows no text into its overflow pages: 23 ms for 20,000 rows.
 */
const ONE_PROJECT_PER_DELETION = "one lookup per deletion, by a column that stands before the long ones";

const READ_WHOLE: Readonly<Record<string, string>> = {
  "agent_review_submissions(project_id)": ONE_PROJECT_PER_DELETION,
  "evidence(project_id)": ONE_PROJECT_PER_DELETION,
  "knowledge_audit(project_id)": ONE_PROJECT_PER_DELETION,
  "outstanding_cleanup_proposal_evidence(project_id)": ONE_PROJECT_PER_DELETION,
  "outstanding_cleanup_proposals(project_id)": ONE_PROJECT_PER_DELETION,
  "outstanding_cleanup_request_items(project_id)": ONE_PROJECT_PER_DELETION,
  "outstanding_cleanup_submissions(project_id)": ONE_PROJECT_PER_DELETION,
  "session_decisions(project_id)": ONE_PROJECT_PER_DELETION,
  "void_audit(project_id)": ONE_PROJECT_PER_DELETION,
};

const RELEASED_SAMPLE = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function foreignKeys(db: DatabaseSync): ForeignKey[] {
  const rows = db
    .prepare(
      `SELECT t.name AS child, f.id, f."table" AS parent, f."from" AS "column"
       FROM pragma_table_list t JOIN pragma_foreign_key_list(t.name) f
       WHERE t.schema = 'main' AND t.type = 'table' ORDER BY t.name, f.id, f.seq`,
    )
    .all() as Array<{ child: string; id: number; parent: string; column: string }>;
  const keys = new Map<string, ForeignKey>();
  for (const { child, id, parent, column } of rows) {
    const key = keys.get(`${child} ${id}`) ?? { child, parent, columns: [] };
    key.columns.push(column);
    keys.set(`${child} ${id}`, key);
  }
  return [...keys.values()];
}

/** Whether SQLite finds the children of one parent by a seek whose first column is the key's first. */
function seeksChildren(db: DatabaseSync, { child, columns }: ForeignKey): boolean {
  const where = columns.map((column) => `"${column}" = ?`).join(" AND ");
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT rowid FROM "${child}" WHERE ${where}`).all() as Array<{
    detail: string;
  }>;
  return plan.length === 1 && new RegExp(`^SEARCH .*\\(${columns[0]}=\\?`).test(plan[0]!.detail);
}

function label({ child, columns }: ForeignKey): string {
  return `${child}(${columns.join(", ")})`;
}

function readWhole(db: DatabaseSync): string[] {
  return foreignKeys(db)
    .filter((key) => !seeksChildren(db, key))
    .map(label)
    .sort();
}

function openedDatabase(path?: string): DatabaseSync {
  let databasePath = path;
  if (!databasePath) {
    const directory = makeTemporaryDirectory("work-intelligence-foreign-keys-");
    directories.push(directory);
    databasePath = join(directory, "fresh.sqlite");
  }
  new WorkIntelligenceStore(databasePath, { backup: { directory: join(databasePath, "..", "backups") } }).close();
  return new DatabaseSync(databasePath);
}

describe("foreign keys and the indexes their deletions read", () => {
  it.each([
    ["a fresh database", () => openedDatabase()],
    ["an upgraded one", () => openedDatabase(copySample(RELEASED_SAMPLE).databasePath)],
  ])("seeks the children of every deleted row in %s, or names why not", (_name, open) => {
    const db = open();
    try {
      expect(foreignKeys(db).length).toBeGreaterThan(60);
      expect(readWhole(db)).toEqual(Object.keys(READ_WHOLE).sort());
    } finally {
      db.close();
    }
  });

  it("names only keys to `projects`, the one parent a deletion removes a single row of", () => {
    const db = openedDatabase();
    try {
      const named = foreignKeys(db).filter((key) => label(key) in READ_WHOLE);
      expect(new Set(named.map((key) => key.parent))).toEqual(new Set(["projects"]));
    } finally {
      db.close();
    }
  });

  it("names only keys whose column stands before every column that can be long", () => {
    const db = openedDatabase();
    try {
      for (const { child, columns } of foreignKeys(db).filter((key) => label(key) in READ_WHOLE)) {
        const names = db.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").all(child) as Array<{
          name: string;
        }>;
        const before = names
          .slice(
            0,
            names.findIndex(({ name }) => name === columns[0]),
          )
          .map(({ name }) => name);
        expect(
          before.filter((name) => !/^(id|\w+_id|target_type)$/.test(name)),
          child,
        ).toEqual([]);
      }
    } finally {
      db.close();
    }
  });

  it("finds a key without an index, with one that starts with another column, and with one that leaves rows out", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const child = (name: string, index: string) => `CREATE TABLE ${name} (
          id INTEGER PRIMARY KEY, parent TEXT, scope TEXT, kind TEXT,
          FOREIGN KEY (parent, scope) REFERENCES parents(id, scope) ON DELETE CASCADE); ${index}`;
      db.exec(`CREATE TABLE parents (id TEXT PRIMARY KEY, scope TEXT, UNIQUE (id, scope));
        ${child("bare", "")}
        ${child("by_scope", "CREATE INDEX a ON by_scope(scope, parent);")}
        ${child("some", "CREATE INDEX b ON some(parent) WHERE kind = 'x';")}
        ${child("whole", "CREATE INDEX c ON whole(parent);")}
        ${child("present", "CREATE INDEX d ON present(parent) WHERE parent IS NOT NULL;")}`);
      expect(readWhole(db)).toEqual(["bare(parent, scope)", "by_scope(parent, scope)", "some(parent, scope)"]);
    } finally {
      db.close();
    }
  });
});
