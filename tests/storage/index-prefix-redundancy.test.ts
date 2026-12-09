import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

/** Indexes migration 63 dropped, each a left prefix of another index on `sessions`. */
const DROPPED = ["idx_sessions_live_project", "idx_sessions_project_completed"];

const RELEASED_SAMPLE = new URL("../fixtures/upgrade/schema-46.sqlite", import.meta.url);

interface IndexShape {
  name: string;
  table: string;
  unique: boolean;
  /** The key columns in order, each as `column direction collation`; an expression key has no column name. */
  keys: Array<{ column: string | null; form: string }>;
  /** The partial index's predicate as written, or null. */
  predicate: string | null;
  /** The columns the predicate fixes to one value (`c IS NULL`, `c = literal`), or null when it states anything else. */
  fixed: Set<string> | null;
  sql: string;
}

const directories: string[] = [];

function scratch(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-index-prefix-"));
  directories.push(directory);
  return directory;
}

function fixedColumns(predicate: string | null): Set<string> | null {
  if (predicate === null) return new Set();
  const columns = new Set<string>();
  for (const term of predicate.split(/\s+AND\s+/i)) {
    const match = /^\(?\s*(\w+)\s+(?:IS\s+NULL|=\s*(?:'[^']*'|-?\d+))\s*\)?$/i.exec(term.trim());
    if (!match) return null;
    columns.add(match[1]!);
  }
  return columns;
}

function indexShapes(db: DatabaseSync): IndexShape[] {
  const indexes = db
    .prepare(
      `SELECT i.name, i.tbl_name AS "table", i.sql, l."unique" AS isUnique FROM sqlite_schema i
       JOIN pragma_index_list(i.tbl_name) l ON l.name = i.name
       WHERE i.type = 'index' ORDER BY i.name`,
    )
    .all() as Array<{ name: string; table: string; sql: string | null; isUnique: number }>;
  return indexes.map((index) => {
    const keys = (
      db
        .prepare("SELECT name, desc, coll FROM pragma_index_xinfo(?) WHERE key = 1 ORDER BY seqno")
        .all(index.name) as Array<{ name: string | null; desc: number; coll: string }>
    ).map((key) => ({ column: key.name, form: `${key.name} ${key.desc ? "DESC" : "ASC"} ${key.coll}` }));
    const predicate =
      /\bWHERE\b([\s\S]*)$/i
        .exec(index.sql ?? "")?.[1]
        ?.replace(/\s+/g, " ")
        .trim() ?? null;
    return {
      name: index.name,
      table: index.table,
      unique: index.isUnique === 1,
      keys,
      predicate,
      fixed: fixedColumns(predicate),
      sql: (index.sql ?? "").replace(/\s+/g, " "),
    };
  });
}

/**
 * Whether `longer` answers every read `shorter` answers, in the same order, over no other rows: its key starts with
 * `shorter`'s key, column by column with the same direction and collation, where a column `shorter`'s predicate fixes
 * to one value may stand between them (one value is ordered whatever its place), and every such column is in that
 * prefix. `longer` is total or has the same predicate. A UNIQUE index is a constraint, never redundant.
 */
function dominates(longer: IndexShape, shorter: IndexShape): boolean {
  if (longer === shorter || longer.table !== shorter.table || shorter.unique || shorter.fixed === null) return false;
  if (longer.predicate !== null && longer.predicate !== shorter.predicate) return false;
  const fixedSeen = new Set<string>();
  let matched = 0;
  for (const key of longer.keys) {
    const done = matched === shorter.keys.length && fixedSeen.size === shorter.fixed.size;
    if (done) break;
    const next = shorter.keys[matched];
    if (next && next.column !== null && key.form === next.form) matched += 1;
    else if (key.column !== null && shorter.fixed.has(key.column)) fixedSeen.add(key.column);
    else return false;
  }
  // A total `longer` reads the rows `shorter`'s predicate leaves out unless the predicate's columns are in its prefix.
  const predicateCovered = longer.predicate !== null || fixedSeen.size === shorter.fixed.size;
  return matched === shorter.keys.length && predicateCovered;
}

function dominated(indexes: IndexShape[], inScope: (index: IndexShape) => boolean): string[] {
  return indexes
    .filter(inScope)
    .flatMap((shorter) =>
      indexes.filter((longer) => dominates(longer, shorter)).map((longer) => `${shorter.name} <= ${longer.name}`),
    );
}

function openTwice(databasePath: string): IndexShape[] {
  const backup = { directory: join(databasePath, "..", "backups") };
  for (let open = 0; open < 2; open += 1) new WorkIntelligenceStore(databasePath, { backup }).close();
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    return indexShapes(db);
  } finally {
    db.close();
  }
}

function releasedIndexes(): Map<string, string> {
  const path = join(scratch(), "schema-46.sqlite");
  copyFileSync(RELEASED_SAMPLE, path);
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return new Map(indexShapes(db).map((index) => [index.name, index.sql]));
  } finally {
    db.close();
  }
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("index prefix redundancy", () => {
  it("finds the rule on the indexes migration 63 dropped", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT, voided_at TEXT, completed_at TEXT,
          walk_seq INTEGER);
        CREATE INDEX idx_sessions_project_completed ON sessions(project_id, completed_at DESC);
        CREATE INDEX idx_sessions_project_completed_walk ON sessions(project_id, completed_at DESC, walk_seq DESC);
        CREATE INDEX idx_sessions_live_project ON sessions(project_id) WHERE voided_at IS NULL;
        CREATE INDEX idx_sessions_project_voided_completed
          ON sessions(project_id, voided_at, completed_at DESC, walk_seq DESC);
        CREATE INDEX idx_sessions_voided ON sessions(project_id) WHERE voided_at IS NOT NULL;
        CREATE INDEX idx_sessions_completed_asc ON sessions(project_id, completed_at);
        CREATE UNIQUE INDEX ux_sessions_project ON sessions(project_id, walk_seq);`);
      expect(dominated(indexShapes(db), () => true).sort()).toEqual([
        "idx_sessions_live_project <= idx_sessions_project_voided_completed",
        "idx_sessions_project_completed <= idx_sessions_project_completed_walk",
      ]);
    } finally {
      db.close();
    }
  });

  it("leaves no sessions index and no index added since the release that another index's prefix answers", () => {
    const released = releasedIndexes();
    const indexes = openTwice(join(scratch(), "fresh.sqlite"));
    const added = (index: IndexShape) => released.get(index.name) !== index.sql;
    expect(dominated(indexes, (index) => index.table === "sessions" || added(index))).toEqual([]);
  });

  it("keeps the dropped indexes out of a fresh database and an upgraded one, opened twice", () => {
    const fresh = openTwice(join(scratch(), "fresh.sqlite")).map((index) => index.name);
    const upgradedPath = join(scratch(), "upgraded.sqlite");
    copyFileSync(RELEASED_SAMPLE, upgradedPath);
    const upgraded = openTwice(upgradedPath).map((index) => index.name);
    expect(releasedIndexes()).toSatisfy((names: Map<string, string>) => DROPPED.every((name) => names.has(name)));
    expect(DROPPED.filter((name) => fresh.includes(name))).toEqual([]);
    expect(DROPPED.filter((name) => upgraded.includes(name))).toEqual([]);
  });
});
