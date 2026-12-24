/*
 * The core of a projection (#659): tables derived from the fact tables that the change queue (`record_changes`) keeps
 * equal to a rebuild from the facts, however writes and slices are ordered or interrupted. One rule for every
 * projection, one short IMMEDIATE transaction per slice. The callers pass the projections they run; there is no
 * registry. Building, reset and the triggers of a sweep are not here.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { compareSqlText } from "../sql-text-order.js";
import { isDatabaseBusyError } from "../sqlite-errors.js";
import { runImmediateTransaction } from "../sqlite-transaction.js";

/** @internal test-only until a product projection is written. */
export interface EntityRef {
  readonly type: string;
  readonly id: string;
}

/** A row of a projection table: every column of the table, as SQLite would hand it back. */
export type ProjectionRow = Readonly<Record<string, SQLOutputValue>>;

/** @internal test-only until a product projection is written. */
export interface ProjectionDefinition {
  readonly name: string;
  readonly version: number;
  /** Every queue type that can change a row of this projection; a queue row of another type is passed with no work. */
  readonly entityTypes: readonly string[];
  /** The tables whose rows the rule compares. Key columns are BINARY text, integers or blobs. */
  readonly tables: readonly string[];
  /**
   * Per type of an owner: the columns, in every table, that hold the owner's id. Each is indexed, and a primary key
   * belongs to one owner of a type for good (key -> owner): a key that turned up under another owner fails the slice,
   * because the owner that loses it could not report the row to `onDifference`.
   */
  readonly sourceKeys: Readonly<Record<string, readonly string[]>>;
  /**
   * The rows that should exist now for one owner, per table, read from the facts: all of the rows the owner columns
   * would find, with no key twice. A source that is gone derives none. It is given no `op`, revision or stored row.
   */
  derive(db: DatabaseSync, owner: EntityRef): Readonly<Record<string, readonly ProjectionRow[]>>;
  /**
   * For an input group (a queue type that changes rows other entities own): at most `limit` owners after the position
   * `after` (null at the start), and the position after them, null when there are no more.
   */
  expand?(
    db: DatabaseSync,
    group: EntityRef,
    after: string | null,
    limit: number,
  ): { readonly owners: readonly EntityRef[]; readonly next: string | null };
  /** Rows that left and arrived in one table for one owner; a row whose value changed is in both. */
  onDifference?(
    db: DatabaseSync,
    table: string,
    removed: readonly ProjectionRow[],
    added: readonly ProjectionRow[],
  ): void;
}

interface QueueRow extends EntityRef {
  readonly revision: number;
  readonly op: "upsert" | "delete" | "input";
}

function typeRank(value: SQLOutputValue): number {
  if (value === null) return 0;
  if (typeof value === "number" || typeof value === "bigint") return 1;
  return typeof value === "string" ? 2 : 3;
}

/** SQLite's order of two values under BINARY collation. */
function compareValues(left: SQLOutputValue, right: SQLOutputValue): number {
  if (typeof left === "string" && typeof right === "string") return compareSqlText(left, right);
  if (left instanceof Uint8Array && right instanceof Uint8Array) return Buffer.compare(left, right);
  const rank = typeRank(left) - typeRank(right);
  if (rank !== 0 || left === null || right === null) return rank;
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareColumns(left: ProjectionRow, right: ProjectionRow, columns: readonly string[]): number {
  for (const column of columns) {
    const order = compareValues(left[column] ?? null, right[column] ?? null);
    if (order !== 0) return order;
  }
  return 0;
}

/**
 * The one rule, for one owner. D is what `derive` gives, O the stored rows whose owner column names it; both in
 * primary-key order, compared by a two-pointer merge: delete keys(O) − keys(D), write keys(D) − keys(O) and the keys in
 * both whose values differ, and leave equal rows alone. O(|O| + |D|) comparisons after D's sort; SQL writes are one per
 * differing key.
 */
function applyRule(db: DatabaseSync, projection: ProjectionDefinition, owner: EntityRef): void {
  const derived = projection.derive(db, owner);
  const ownerColumns = projection.sourceKeys[owner.type]!;
  for (const table of projection.tables) {
    const info = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; pk: number }>;
    const columns = info.map(({ name }) => name);
    const key = info
      .filter(({ pk }) => pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map(({ name }) => name);
    const stored = db
      .prepare(
        `SELECT ${columns.join(", ")} FROM ${table}
         WHERE ${ownerColumns.map((column) => `${column} = ?`).join(" OR ")} ORDER BY ${key.join(", ")}`,
      )
      .all(...ownerColumns.map(() => owner.id)) as ProjectionRow[];
    const wanted = [...(derived[table] ?? [])].sort((a, b) => compareColumns(a, b, key));
    const gone: ProjectionRow[] = [];
    const fresh: ProjectionRow[] = [];
    const changed: Array<{ old: ProjectionRow; next: ProjectionRow }> = [];
    for (let i = 0, j = 0; i < stored.length || j < wanted.length;) {
      const old = stored[i];
      const next = wanted[j];
      const order = !old ? 1 : !next ? -1 : compareColumns(old, next, key);
      if (order < 0) {
        gone.push(old!);
        i += 1;
      } else if (order > 0) {
        fresh.push(next!);
        j += 1;
      } else {
        if (compareColumns(old!, next!, columns) !== 0) changed.push({ old: old!, next: next! });
        i += 1;
        j += 1;
      }
    }
    if (gone.length + fresh.length + changed.length === 0) continue;
    const at = key.map((column) => `${column} = ?`).join(" AND ");
    const rest = columns.filter((column) => !key.includes(column));
    const write = (sql: string, order: readonly string[], rows: readonly ProjectionRow[]): void => {
      if (rows.length === 0) return;
      const statement = db.prepare(sql);
      for (const row of rows) statement.run(...order.map((column) => row[column]!));
    };
    write(`DELETE FROM ${table} WHERE ${at}`, key, gone);
    write(
      `UPDATE ${table} SET ${rest.map((column) => `${column} = ?`).join(", ")} WHERE ${at}`,
      [...rest, ...key],
      changed.map(({ next }) => next),
    );
    // No conflict clause: a key another owner still holds is a broken `sourceKeys`, not a row to take over.
    write(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, columns, fresh);
    const removed = [...gone, ...changed.map(({ old }) => old)];
    const added = [...fresh, ...changed.map(({ next }) => next)];
    projection.onDifference?.(db, table, removed, added);
  }
}

/** Covers one queue row: passed for its type, recorded as a walk to start over, or the rule run for its entity. */
function cover(db: DatabaseSync, projection: ProjectionDefinition, row: QueueRow): void {
  if (!projection.entityTypes.includes(row.type)) return;
  if (row.op === "input") {
    db.prepare(
      `INSERT INTO projection_walks (name, entity_type, entity_id, position) VALUES (?, ?, ?, NULL)
       ON CONFLICT (name, entity_type, entity_id) DO UPDATE SET position = NULL`,
    ).run(projection.name, row.type, row.id);
  } else {
    applyRule(db, projection, { type: row.type, id: row.id });
  }
}

/**
 * The queue rows above the checkpoint in revision order, `maxEntities` of them extended to the end of the last revision
 * (the rows one row event queued, such as both owners of a moved row, share a revision and are applied together). The new checkpoint is the last revision whose
 * rows were all covered here; a budget stops only between revisions, after at least one. Returns the rows covered.
 */
function applyChanges(
  db: DatabaseSync,
  projection: ProjectionDefinition,
  checkpoint: number,
  { maxEntities, budgetMs = Infinity, now = Date.now }: SliceOptions,
): number {
  // The unary `+` keeps the walk on the revision index rather than the primary key.
  const rows = db
    .prepare(
      `SELECT entity_type AS type, entity_id AS id, revision, op FROM record_changes
       WHERE revision > $after AND revision <= (
         SELECT MAX(revision) FROM (
           SELECT revision FROM record_changes WHERE revision > $after ORDER BY revision LIMIT $limit))
       ORDER BY revision, entity_type, entity_id`,
    )
    .all({ $after: checkpoint, $limit: maxEntities }) as unknown as QueueRow[];
  const started = now();
  let applied = checkpoint;
  let units = 0;
  while (units < rows.length && (units === 0 || now() - started < budgetMs)) {
    const { revision } = rows[units]!;
    for (; rows[units]?.revision === revision; units += 1) cover(db, projection, rows[units]!);
    applied = revision;
  }
  if (applied !== checkpoint) {
    db.prepare("UPDATE projection_state SET last_revision = ? WHERE name = ?").run(applied, projection.name);
  }
  return units;
}

/** One batch of one unfinished walk, from its stored position. Returns the owners the rule ran for. */
function applyWalk(db: DatabaseSync, projection: ProjectionDefinition, maxEntities: number): number {
  const walk = db
    .prepare(
      `SELECT entity_type AS type, entity_id AS id, position FROM projection_walks
       WHERE name = ? ORDER BY entity_type, entity_id LIMIT 1`,
    )
    .get(projection.name) as (EntityRef & { position: string | null }) | undefined;
  if (!walk) return 0;
  const { owners, next } = projection.expand!(db, { type: walk.type, id: walk.id }, walk.position, maxEntities);
  for (const owner of owners) applyRule(db, projection, owner);
  const step =
    next === null
      ? db.prepare("DELETE FROM projection_walks WHERE name = ? AND entity_type = ? AND entity_id = ?")
      : db.prepare("UPDATE projection_walks SET position = ? WHERE name = ? AND entity_type = ? AND entity_id = ?");
  step.run(...(next === null ? [] : [next]), projection.name, walk.type, walk.id);
  return owners.length;
}

/**
 * Drops deleted and input-group rows that every projection has passed. The bound is one query over the stored states,
 * whatever this build runs: the lowest position of the projections that are not disabled (a building one counts from
 * the revision its build started at), or the counter when there is none. Rows are found through the partial index on
 * `op <> 'upsert'`, at most `maxEntities` of them, lowest revision first.
 */
function reclaim(db: DatabaseSync, maxEntities: number): void {
  db.prepare(
    `DELETE FROM record_changes WHERE (entity_type, entity_id) IN (
       SELECT entity_type, entity_id FROM record_changes
       WHERE op <> 'upsert' AND revision <= (
         SELECT COALESCE(
           MIN(CASE state WHEN 'building' THEN COALESCE(build_from, last_revision) ELSE last_revision END),
           (SELECT data_revision FROM change_revisions WHERE singleton = 1))
         FROM projection_state WHERE state <> 'disabled')
       ORDER BY revision LIMIT ?)`,
  ).run(maxEntities);
}

/** @internal test-only until the sweep is written. */
export interface SliceOptions {
  readonly maxEntities: number;
  /** Checked between revisions of a changes slice. */
  readonly budgetMs?: number;
  readonly now?: () => number;
}

/** @internal test-only until the sweep is written. */
export type SliceResult = { readonly busy: true } | { readonly busy: false; readonly units: number };

/**
 * One slice: one IMMEDIATE transaction, one projection, one kind of work, then one bounded reclaim (also when the
 * projection did not move or may not be written). It never waits for the write lock: another writer makes it `busy`.
 * Only a `ready` projection stored at this definition's version is written.
 *
 * @internal test-only until the sweep is written.
 */
export function runProjectionSlice(
  db: DatabaseSync,
  projection: ProjectionDefinition,
  work: "changes" | "walk",
  options: SliceOptions,
): SliceResult {
  const { timeout } = db.prepare("PRAGMA busy_timeout").get() as { timeout: number };
  db.exec("PRAGMA busy_timeout = 0");
  try {
    const units = runImmediateTransaction(db, () => {
      const state = db
        .prepare("SELECT last_revision FROM projection_state WHERE name = ? AND state = 'ready' AND version = ?")
        .get(projection.name, projection.version) as { last_revision: number } | undefined;
      let done = 0;
      if (state) {
        done =
          work === "changes"
            ? applyChanges(db, projection, state.last_revision, options)
            : applyWalk(db, projection, options.maxEntities);
      }
      reclaim(db, options.maxEntities);
      return done;
    });
    return { busy: false, units };
  } catch (error) {
    if (isDatabaseBusyError(error)) return { busy: true };
    throw error;
  } finally {
    db.exec(`PRAGMA busy_timeout = ${timeout}`);
  }
}

/**
 * Whether the projection's rows are those of the facts, as far as the caller's snapshot shows: `ready` at this version,
 * no unfinished walk, and no queue row of its types above its checkpoint. No state row, another version or another
 * state is not current. One statement: O(log n + the queue rows above the checkpoint before the first of its types).
 *
 * @internal test-only until a reader uses it.
 */
export function isProjectionCurrent(db: DatabaseSync, projection: ProjectionDefinition): boolean {
  return (
    db
      .prepare(
        `SELECT 1 FROM projection_state AS s
         WHERE s.name = ? AND s.state = 'ready' AND s.version = ?
           AND NOT EXISTS (SELECT 1 FROM projection_walks AS w WHERE w.name = s.name)
           AND NOT EXISTS (
             SELECT 1 FROM record_changes AS c
             WHERE c.revision > s.last_revision AND +c.entity_type IN (${projection.entityTypes.map(() => "?").join(", ")}))`,
      )
      .get(projection.name, projection.version, ...projection.entityTypes) !== undefined
  );
}
