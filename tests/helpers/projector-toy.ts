// The toy projections of the projector tests, on tables of their own beside the product schema. F records who cites
// whom (one row per edge) and keeps a counter per cited item through `onDifference`; S copies each item's group label,
// with a walk for a group whose label changes. Their queue triggers come from the same generator as the product's.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { ProjectionDefinition, ProjectionRow } from "../../packages/storage/src/projector/projector.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { stampedTableSql } from "../../packages/storage/src/schema-migrations.js";

const TOY_TABLES = `
  CREATE TABLE toy_groups (id TEXT PRIMARY KEY, label TEXT NOT NULL, note TEXT NOT NULL DEFAULT '');
  CREATE TABLE toy_items (
    id TEXT PRIMARY KEY, group_id TEXT REFERENCES toy_groups(id) ON DELETE CASCADE, note TEXT NOT NULL DEFAULT '');
  CREATE TABLE toy_refs (
    id TEXT PRIMARY KEY, src TEXT NOT NULL REFERENCES toy_items(id) ON DELETE CASCADE, dst TEXT NOT NULL,
    weight INTEGER NOT NULL);
  CREATE INDEX toy_refs_src ON toy_refs(src);
  CREATE INDEX toy_items_group ON toy_items(group_id, id);
  CREATE TABLE toy_others (id TEXT PRIMARY KEY, note TEXT NOT NULL DEFAULT '');
  CREATE TABLE toy_cites (src TEXT NOT NULL, dst TEXT NOT NULL, weight INTEGER NOT NULL, PRIMARY KEY (src, dst))
    WITHOUT ROWID;
  CREATE TABLE toy_cited (dst TEXT PRIMARY KEY, refs INTEGER NOT NULL, total INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE toy_labels (item TEXT PRIMARY KEY, label TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE toy_copies (id TEXT PRIMARY KEY, note TEXT NOT NULL) WITHOUT ROWID;`;

const CHANGES = {
  toy_groups: [{ type: "toy_group_label", id: "id", columns: ["label"] }],
  toy_items: [{ type: "toy_item", id: "id" }],
  toy_refs: [{ type: "toy_item", id: "src" }],
  toy_others: [{ type: "toy_other", id: "id" }],
} as const;

export function openToy(path = ":memory:"): DatabaseSync {
  const db = new DatabaseSync(path);
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  initializeWorkIntelligenceDatabase(db, path);
  db.exec(TOY_TABLES);
  for (const [table, changes] of Object.entries(CHANGES)) {
    db.exec(stampedTableSql(db, { table, stamps: [], previous: [], changes }));
  }
  return db;
}

export function all<T = Record<string, string | number | null>>(
  db: DatabaseSync,
  sql: string,
  ...values: SQLInputValue[]
): T[] {
  return db
    .prepare(sql)
    .all(...values)
    .map((row) => ({ ...row }) as T);
}

export function run(db: DatabaseSync, sql: string, ...values: SQLInputValue[]): void {
  db.prepare(sql).run(...values);
}

export const addItem = (db: DatabaseSync, id: string, group: string | null = null): void =>
  run(db, "INSERT OR IGNORE INTO toy_items (id, group_id) VALUES (?, ?)", id, group);
export const addGroup = (db: DatabaseSync, id: string, label: string): void =>
  run(db, "INSERT OR IGNORE INTO toy_groups (id, label) VALUES (?, ?)", id, label);
export const addRef = (db: DatabaseSync, id: string, src: string, dst: string, weight = 1): void =>
  run(db, "INSERT OR IGNORE INTO toy_refs (id, src, dst, weight) VALUES (?, ?, ?, ?)", id, src, dst, weight);

function addCited(db: DatabaseSync, rows: readonly ProjectionRow[], sign: 1 | -1): void {
  for (const { dst, weight } of rows) {
    run(
      db,
      `INSERT INTO toy_cited (dst, refs, total) VALUES (?, ?, ?)
       ON CONFLICT (dst) DO UPDATE SET refs = refs + excluded.refs, total = total + excluded.total`,
      dst!,
      sign,
      sign * Number(weight),
    );
    run(db, "DELETE FROM toy_cited WHERE dst = ? AND refs = 0", dst!);
  }
}

export const F: ProjectionDefinition = {
  name: "f",
  version: 1,
  entityTypes: ["toy_item"],
  tables: ["toy_cites"],
  sourceKeys: { toy_item: ["src"] },
  derive: (db, { id }) => ({
    toy_cites: all(db, "SELECT src, dst, SUM(weight) AS weight FROM toy_refs WHERE src = ? GROUP BY dst", id),
  }),
  onDifference: (db, _table, removed, added) => {
    addCited(db, removed, -1);
    addCited(db, added, 1);
  },
};

export const S: ProjectionDefinition = {
  name: "s",
  version: 1,
  entityTypes: ["toy_item", "toy_group_label"],
  tables: ["toy_labels"],
  sourceKeys: { toy_item: ["item"] },
  derive: (db, { id }) => ({
    toy_labels: all(
      db,
      "SELECT i.id AS item, g.label FROM toy_items i JOIN toy_groups g ON g.id = i.group_id WHERE i.id = ?",
      id,
    ),
  }),
  expand: (db, { id }, after, limit) => {
    const ids = all<{ id: string }>(
      db,
      "SELECT id FROM toy_items WHERE group_id = ? AND id > ? ORDER BY id LIMIT ?",
      id,
      after ?? "",
      limit,
    );
    return {
      owners: ids.map((item) => ({ type: "toy_item", id: item.id })),
      next: ids.length === limit ? ids.at(-1)!.id : null,
    };
  },
};

/** A projection of one type that copies its rows: the foreign type of the reclaim and fairness cases. */
function mirror(name: string, type: string, table: string, source: string): ProjectionDefinition {
  return {
    name,
    version: 1,
    entityTypes: [type],
    tables: [table],
    sourceKeys: { [type]: ["id"] },
    derive: (db, { id }) => ({ [table]: all(db, `SELECT id, note FROM ${source} WHERE id = ?`, id) }),
  };
}

export const OTHERS = mirror("others", "toy_other", "toy_copies", "toy_others");

export const revisionOf = (db: DatabaseSync): number =>
  (db.prepare("SELECT data_revision AS r FROM change_revisions").get() as { r: number }).r;

/** Registers a projection as ready at the present revision, over tables that are up to date (empty at the start). */
export function seed(db: DatabaseSync, projection: ProjectionDefinition, checkpoint = revisionOf(db)): void {
  run(
    db,
    "INSERT INTO projection_state (name, version, state, last_revision) VALUES (?, ?, 'ready', ?)",
    projection.name,
    projection.version,
    checkpoint,
  );
}

export const checkpointOf = (db: DatabaseSync, projection: ProjectionDefinition): number =>
  (db.prepare("SELECT last_revision AS r FROM projection_state WHERE name = ?").get(projection.name) as { r: number })
    .r;

export const queue = (db: DatabaseSync): string[] =>
  all(db, "SELECT * FROM record_changes ORDER BY revision, entity_type, entity_id").map(
    (row) => `${row.entity_type}:${row.entity_id}@${row.revision} ${row.op}`,
  );

/** What a rebuild from the facts gives: written apart from the projections' own `derive`. */
export const rebuilt = (db: DatabaseSync) => ({
  cites: all(db, "SELECT src, dst, SUM(weight) AS weight FROM toy_refs GROUP BY src, dst ORDER BY src, dst"),
  cited: all(
    db,
    `SELECT dst, COUNT(*) AS refs, SUM(weight) AS total
     FROM (SELECT src, dst, SUM(weight) AS weight FROM toy_refs GROUP BY src, dst) GROUP BY dst ORDER BY dst`,
  ),
  labels: all(db, "SELECT i.id AS item, g.label FROM toy_items i JOIN toy_groups g ON g.id = i.group_id ORDER BY i.id"),
});

export const stored = (db: DatabaseSync) => ({
  cites: all(db, "SELECT src, dst, weight FROM toy_cites ORDER BY src, dst"),
  cited: all(db, "SELECT dst, refs, total FROM toy_cited ORDER BY dst"),
  labels: all(db, "SELECT item, label FROM toy_labels ORDER BY item"),
});
