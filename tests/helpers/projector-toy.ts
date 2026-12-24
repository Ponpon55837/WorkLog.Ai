// The toy projections of the projector tests, on tables of their own beside the product schema. F records who cites
// whom (one row per edge) and keeps a counter per cited item through `onDifference`; S copies each item's group label,
// with a walk for a group whose label changes. P keeps, for each link between an item and an "other" (two types that may
// share an id), a row in two tables that both ends own. Their queue triggers come from the same generator as the
// product's.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  OwnerBatch,
  ProjectionDefinition,
  ProjectionRow,
} from "../../packages/storage/src/projector/projector.js";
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
  CREATE TABLE toy_copies (id TEXT PRIMARY KEY, note TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE toy_links (
    id TEXT PRIMARY KEY, item TEXT NOT NULL, other TEXT NOT NULL, weight INTEGER NOT NULL, label TEXT NOT NULL);
  CREATE INDEX toy_links_item ON toy_links(item);
  CREATE INDEX toy_links_other ON toy_links(other);
  CREATE TABLE toy_ends (
    node_kind TEXT NOT NULL, node TEXT NOT NULL, peer_kind TEXT NOT NULL, peer TEXT NOT NULL, link BLOB NOT NULL,
    label TEXT NOT NULL, PRIMARY KEY (node_kind, node, peer_kind, peer, link)) WITHOUT ROWID;
  CREATE INDEX toy_ends_peer ON toy_ends(peer_kind, peer);
  CREATE TABLE toy_tallies (
    node_kind TEXT NOT NULL, node TEXT NOT NULL, peer_kind TEXT NOT NULL, peer TEXT NOT NULL, weight INTEGER NOT NULL,
    links INTEGER NOT NULL, PRIMARY KEY (node_kind, node, peer_kind, peer, weight)) WITHOUT ROWID;
  CREATE INDEX toy_tallies_peer ON toy_tallies(peer_kind, peer);`;

const CHANGES = {
  toy_groups: [{ type: "toy_group_label", id: "id", columns: ["label"] }],
  toy_items: [{ type: "toy_item", id: "id" }],
  toy_refs: [{ type: "toy_item", id: "src" }],
  toy_others: [{ type: "toy_other", id: "id" }],
  toy_links: [
    { type: "toy_item", id: "item" },
    { type: "toy_other", id: "other" },
  ],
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
export const addLink = (db: DatabaseSync, id: string, item: string, other: string, weight = 1, label = "l"): void =>
  run(
    db,
    "INSERT OR IGNORE INTO toy_links (id, item, other, weight, label) VALUES (?, ?, ?, ?, ?)",
    id,
    item,
    other,
    weight,
    label,
  );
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

/** A batch of the ids `sql` lists after a position, ascending: all of one type. */
function batch(db: DatabaseSync, type: string, sql: string, after: string | null, limit: number): OwnerBatch {
  const ids = all<{ id: string }>(db, sql, after ?? "", limit);
  return { owners: ids.map(({ id }) => ({ type, id })), next: ids.length === limit ? ids.at(-1)!.id : null };
}
const itemsAfter = (db: DatabaseSync, after: string | null, limit: number): OwnerBatch =>
  batch(db, "toy_item", "SELECT id FROM toy_items WHERE id > ? ORDER BY id LIMIT ?", after, limit);

export const F: ProjectionDefinition = {
  name: "f",
  version: 1,
  entityTypes: ["toy_item"],
  tables: ["toy_cites"],
  aggregates: ["toy_cited"],
  sourceKeys: { toy_item: ["src"] },
  derive: (db, { id }) => ({
    rows: { toy_cites: all(db, "SELECT src, dst, SUM(weight) AS weight FROM toy_refs WHERE src = ? GROUP BY dst", id) },
  }),
  enumerate: itemsAfter,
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
  aggregates: [],
  sourceKeys: { toy_item: ["item"] },
  derive: (db, { id }) => ({
    rows: {
      toy_labels: all(
        db,
        "SELECT i.id AS item, g.label FROM toy_items i JOIN toy_groups g ON g.id = i.group_id WHERE i.id = ?",
        id,
      ),
    },
  }),
  enumerate: itemsAfter,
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

// An end is named by its kind and id: a row is (item end, other end) and each of the two owns it.
const ENDS = "'toy_item' AS node_kind, item AS node, 'toy_other' AS peer_kind, other AS peer";
const linksOf = (type: string): string => (type === "toy_item" ? "item" : "other");
const SIDES = [
  { type: "node_kind", id: "node" },
  { type: "peer_kind", id: "peer" },
] as const;

export const P: ProjectionDefinition = {
  name: "p",
  version: 1,
  entityTypes: ["toy_item", "toy_other"],
  tables: ["toy_ends", "toy_tallies"],
  aggregates: [],
  sourceKeys: { toy_item: SIDES, toy_other: SIDES },
  // Newest id first: the rule sorts what `derive` gives, so the order here is not the key order.
  derive: (db, { type, id }) => ({
    rows: {
      toy_ends: all(
        db,
        `SELECT ${ENDS}, CAST(id AS BLOB) AS link, label FROM toy_links WHERE ${linksOf(type)} = ? ORDER BY id DESC`,
        id,
      ),
      toy_tallies: all(
        db,
        `SELECT ${ENDS}, weight, COUNT(*) AS links FROM toy_links WHERE ${linksOf(type)} = ?
         GROUP BY item, other, weight ORDER BY other DESC, weight DESC`,
        id,
      ),
    },
  }),
  // Two types with ids of their own, so a position is the type and the id: items (0) before others (1).
  enumerate: (db, after, limit) => {
    const at = after ?? "0:";
    const ids = all<{ side: number; id: string }>(
      db,
      `SELECT side, id FROM (SELECT 0 AS side, item AS id FROM toy_links UNION SELECT 1, other FROM toy_links)
       WHERE (side, id) > (?, ?) ORDER BY side, id LIMIT ?`,
      Number(at[0]),
      at.slice(2),
      limit,
    );
    const last = ids.at(-1);
    return {
      owners: ids.map(({ side, id }) => ({ type: side === 0 ? "toy_item" : "toy_other", id })),
      next: ids.length === limit ? `${last!.side}:${last!.id}` : null,
    };
  },
};

/** What P's tables hold and what a rebuild from the links gives, in one order. */
export const linked = (db: DatabaseSync) => ({
  ends: all(
    db,
    "SELECT node, peer, CAST(link AS TEXT) AS link, label FROM toy_ends ORDER BY node, peer, CAST(link AS TEXT)",
  ),
  tallies: all(db, "SELECT node, peer, weight, links FROM toy_tallies ORDER BY node, peer, weight"),
});
export const relinked = (db: DatabaseSync) => ({
  ends: all(db, "SELECT item AS node, other AS peer, id AS link, label FROM toy_links ORDER BY item, other, id"),
  tallies: all(
    db,
    `SELECT item AS node, other AS peer, weight, COUNT(*) AS links FROM toy_links
     GROUP BY item, other, weight ORDER BY item, other, weight`,
  ),
});

/** A projection of one type that copies its rows: the foreign type of the reclaim and fairness cases. */
function mirror(name: string, type: string, table: string, source: string): ProjectionDefinition {
  return {
    name,
    version: 1,
    entityTypes: [type],
    tables: [table],
    aggregates: [],
    sourceKeys: { [type]: ["id"] },
    derive: (db, { id }) => ({ rows: { [table]: all(db, `SELECT id, note FROM ${source} WHERE id = ?`, id) } }),
    enumerate: (db, after, limit) =>
      batch(db, type, `SELECT id FROM ${source} WHERE id > ? ORDER BY id LIMIT ?`, after, limit),
  };
}

export const OTHERS = mirror("others", "toy_other", "toy_copies", "toy_others");

export const revisionOf = (db: DatabaseSync): number =>
  (db.prepare("SELECT data_revision AS r FROM change_revisions").get() as { r: number }).r;

/** A state row at the present revision, over tables that are up to date (empty at the start). */
export function seed(db: DatabaseSync, projection: ProjectionDefinition, checkpoint = revisionOf(db)): void {
  run(
    db,
    "INSERT INTO projection_state (name, version, last_revision) VALUES (?, ?, ?)",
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
