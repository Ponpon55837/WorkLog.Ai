/*
 * The core of a projection (#659): tables derived from the fact tables that the change queue (`record_changes`) keeps
 * equal to a rebuild from the facts, however writes and slices are ordered or interrupted. One rule for every
 * projection, one short IMMEDIATE transaction per slice. A projection with no state row is to be built: its first slice
 * clears it and starts a walk over all owners, and that walk is the build. The callers pass the projections they run.
 *
 * At rest, with no `derive_failed` skip the projection equals a rebuild from the facts. With one, its rows are a subset
 * of that rebuild (a row two owners share is there or not by which was derived last), and the owner's project reads as
 * incomplete, or every project where the projection cannot tell it (`projectOf`).
 * `sweep.ts` decides when a slice runs.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { oweFileRewrite } from "../file-rewrite.js";
import { prepared, preparedOnce, rebound, type PrepareOnce } from "../prepared-statements.js";
import { PROJECT_COLUMN_SQL } from "../query/single-candidate.js";
import { compareSqlText } from "../sql-text-order.js";
import { hasSqliteBusyCode, hasSqliteResultCode } from "../sqlite-errors.js";
import {
  emptyDerivedTables,
  fullTextTable,
  mergeFtsStep,
  tombstonedSegments,
  withoutAutomerge,
} from "../sqlite-fts.js";
import { runImmediateTransaction, withoutBusyWait } from "../sqlite-transaction.js";
import { CELLS } from "../stored-cells.js";
import { KeptCountError, projectionValue, SpoiledProjectionError } from "./row-difference.js";

/** @internal test-only until a product projection is written. */
export interface EntityRef {
  readonly type: string;
  readonly id: string;
}

/**
 * A row of a projection table: every column of the table, as SQLite would hand it back. A value SQLite would convert
 * (a number for a TEXT column) differs from the stored one every time, and is rewritten every time.
 *
 * @internal test-only until a product projection is written.
 */
export type ProjectionRow = Readonly<Record<string, SQLOutputValue>>;

/**
 * A column holding the owner's id, or the pair of a column holding its type and one holding its id.
 *
 * @internal test-only until a product projection is written.
 */
export type OwnerColumn = string | { readonly type: string; readonly id: string };

/** @internal test-only until a product projection is written. */
export interface OwnerBatch {
  readonly owners: readonly EntityRef[];
  /** The position after these owners; null when there are no more. */
  readonly next: string | null;
}

/** Why a column that is there has no value for a projection: nobody can read it, or it says null where none may. */
export const skipReasonOf = (text: string | null): SkipReason =>
  text?.trim() === "null" ? "json_null" : "invalid_json";

/**
 * Why `derive` could not read something of an owner; `derive_failed` is the framework's, for a `derive` that threw.
 *
 * @internal test-only until a product projection is written.
 */
export type SkipReason =
  "invalid_json" | "json_null" | "oversized" | "invalid_instant" | "invalid_path" | "derive_failed";

/** @internal test-only until a product projection is written. */
export interface Derived {
  readonly rows: Readonly<Record<string, readonly ProjectionRow[]>>;
  readonly skips?: ReadonlyArray<{ readonly reason: SkipReason; readonly projectId: string | null }>;
  /** The owner has no rows by its own facts, so its skips leave none out of an answer: they stand under `rowlessName`. */
  readonly isRowless?: boolean;
  /**
   * It read one bounded part of what the owner needs, holds it in memory, and is to be asked again, now or in a later
   * slice; the rows count for nothing. Asked again and again it must end, also when every slice finds newer facts.
   */
  readonly unfinished?: true;
}

/** Owners of an input group taken at once by a permanent deletion. */
const GROUP_BATCH = 100;

/** @internal test-only until a product projection is written. */
export interface ProjectionDefinition {
  readonly name: string;
  readonly version: number;
  /** Every queue type that can change a row of this projection; a queue row of another type is passed with no work. */
  readonly entityTypes: readonly string[];
  /** The tables whose rows the rule compares. Key columns are BINARY text, integers or blobs. */
  readonly tables: readonly string[];
  /** Per type of an owner: the tables that hold its rows, where that is not all of them. */
  readonly ownedTables?: Readonly<Record<string, readonly string[]>>;
  /**
   * The tables `onDifference` writes; at most one is a full-text table, named `*_fts`. A reset empties them and `tables`,
   * so none has a DELETE trigger or is referenced.
   */
  readonly aggregates: readonly string[];
  /** Per table of `tables`: the columns `onDifference` writes. `derive` leaves them out; a new row starts with NULL. */
  readonly maintained?: Readonly<Record<string, readonly string[]>>;
  /**
   * Per type of an owner: the columns, in every table, that name the owner; where owners of two types may share an id in
   * a table, the type column too. The owner columns are all part of the primary key, so the owners of a key are fixed,
   * and a row is found by a key prefix or an index. A key another owner still holds fails the slice, because the owner
   * that loses it could not report the row to `onDifference`. A row that copies text of an entity has that entity as an
   * owner: a permanent deletion takes out the rows of what it deletes and no others.
   */
  readonly sourceKeys: Readonly<Record<string, readonly OwnerColumn[]>>;
  /**
   * The rows that should exist now for one owner, per table, read from the facts: all of the rows the owner columns
   * would find, with no key twice, and an entry for every table of its type. A source that is gone derives none. It is given no
   * `op`, revision or stored row, and writes nothing. A throw that is not SQLite's leaves the owner with no rows and a
   * `derive_failed` skip; SQLite's fails the slice. So JSON is parsed in JS, or guarded with `json_valid` first: SQLite
   * fails a statement on a bad value, and that would stop the whole projection.
   */
  derive(db: DatabaseSync, owner: EntityRef): Derived;
  /**
   * The other owners whose `derive` reads this entity, found in the facts: the rule runs for them right after it. A
   * change of what this finds must queue the owner itself, so an owner it no longer finds has its own row to come.
   */
  dependents?(db: DatabaseSync, entity: EntityRef): readonly EntityRef[];
  /**
   * Per type of an owner whose rows count for one project only: the statement that reads this project by the owner's id.
   * It parses nothing, so it also answers for an owner `derive` throws for. A type left out reads as of every project.
   */
  readonly projectOf?: Readonly<Record<string, string>>;
  /** Where the skips of an owner without rows stand (`Derived.isRowless`): only `unsettledIds` asks for them. */
  readonly rowlessName?: string;
  /**
   * All owners, for the build: at most `limit` after the position `after` (null at the start), in a keyset order of the
   * projection's own, so that every owner that exists past a position is in a later batch. A position is made of ids,
   * integers and stored times only: it is stored, and a deletion does not look into it.
   */
  enumerate(db: DatabaseSync, after: string | null, limit: number): OwnerBatch;
  /** The same for the owners of an input group (a queue type that changes rows other entities own). */
  expand?(db: DatabaseSync, group: EntityRef, after: string | null, limit: number): OwnerBatch;
  /**
   * Rows that left and arrived in one table for one owner; a row whose value changed is in both. Returns what is left to
   * `finish`, by keys of the projection's own.
   */
  onDifference?(
    db: DatabaseSync,
    table: string,
    removed: readonly ProjectionRow[],
    added: readonly ProjectionRow[],
    prepare: PrepareOnce,
  ): readonly string[] | void;
  /** Every key `onDifference` returned in a transaction, once before it commits: work that many owners can share. */
  finish?(db: DatabaseSync, keys: ReadonlySet<string>): void;
  /**
   * Of an entity type whose id rows of other owners hold: where they hold it, and the input group that finds those
   * owners. A permanent deletion derives them again before it commits, so no row names what it deleted.
   */
  readonly namedIn?: Readonly<
    Record<string, { readonly table: string; readonly column: string; readonly group: string }>
  >;
  /**
   * Takes out at once, by set, everything a deleted project (its `walk_seq`) has in the tables and aggregates: what the
   * rule would take out owner by owner. Its Sessions, Knowledge and pages are deleted in the same transaction (`deletedIds`)
   * and no record ever changes its project, so a row of the project has no other owner. A projection without it is left
   * to the rule.
   */
  forgetProject?(db: DatabaseSync, project: number): void;
}

/** The ids of the deleted records of a type that the queue still holds, as a subquery. */
export function deletedIds(type: "session" | "knowledge"): string {
  return `(SELECT entity_id FROM record_changes WHERE op <> 'upsert' AND op = 'delete' AND entity_type = '${type}')`;
}

/** `projectOf` of a projection owned by the Sessions and the Knowledge. */
export const PROJECT_OF_RECORD = {
  session: "SELECT project_id FROM sessions WHERE id = ?",
  knowledge: "SELECT project_id FROM knowledge WHERE id = ?",
} as const;

/** What a reader reads of a projection. */
export interface ProjectionRead {
  readonly projection: ProjectionDefinition;
  /**
   * The queue types that can change a row of the tables read; every type of the projection when absent. A change of
   * another type, or a skip of one, takes nothing from the answer.
   */
  readonly types?: readonly string[];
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

/** The connection of one slice with what it prepares once: the schema does not change inside its transaction. */
interface Slice {
  readonly db: DatabaseSync;
  /** What `onDifference` left to `finish`. */
  readonly unfinished: Set<string>;
  readonly statement: PrepareOnce;
  table(name: string): { readonly columns: readonly string[]; readonly key: readonly string[] };
}

function sliceOf(db: DatabaseSync): Slice {
  const tables = new Map<string, ReturnType<Slice["table"]>>();
  return {
    db,
    unfinished: new Set(),
    statement: preparedOnce(db),
    table(name) {
      let found = tables.get(name);
      if (!found) {
        const info = prepared(db, `PRAGMA table_info(${name})`).all() as Array<{ name: string; pk: number }>;
        found = {
          columns: info.map((column) => column.name),
          key: info
            .filter(({ pk }) => pk > 0)
            .sort((a, b) => a.pk - b.pk)
            .map((column) => column.name),
        };
        tables.set(name, found);
      }
      return found;
    },
  };
}

/** The condition that finds one owner's rows, and its values. */
function ownedBy(columns: readonly OwnerColumn[], owner: EntityRef): { where: string; values: string[] } {
  const terms = columns.map((column) =>
    typeof column === "string"
      ? { sql: `${column} = ${rebound()}`, values: [owner.id] }
      : { sql: `(${column.type} = ${rebound()} AND ${column.id} = ${rebound()})`, values: [owner.type, owner.id] },
  );
  return { where: terms.map((term) => term.sql).join(" OR "), values: terms.flatMap((term) => term.values) };
}

/**
 * The difference of one table for one owner, its `maintained` columns apart: the stored rows the owner columns find and
 * the wanted ones, both in primary-key order, compared by a two-pointer merge: delete keys(O) − keys(D), write keys(D) − keys(O) and the keys in
 * both whose values differ, and leave equal rows alone. O(|O| + |D|) comparisons after D's sort; SQL writes are one per
 * differing key.
 */
function replaceRows(
  slice: Slice,
  table: string,
  owned: { readonly where: string; readonly values: readonly string[] },
  rows: readonly ProjectionRow[],
  maintained: readonly string[] = [],
): { removed: ProjectionRow[]; added: ProjectionRow[] } {
  const { columns: all, key } = slice.table(table);
  const columns = all.filter((column) => !maintained.includes(column));
  const stored = slice
    .statement(`SELECT ${columns.join(", ")} FROM ${table} WHERE ${owned.where} ORDER BY ${key.join(", ")}`)
    .all(...owned.values) as ProjectionRow[];
  const wanted = [...rows].sort((a, b) => compareColumns(a, b, key));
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
  const at = key.map((column) => `${column} = ?`).join(" AND ");
  const rest = columns.filter((column) => !key.includes(column));
  const write = (sql: string, order: readonly string[], written: readonly ProjectionRow[]): void => {
    if (written.length === 0) return;
    const statement = slice.statement(sql);
    for (const row of written) statement.run(...order.map((column) => row[column]!));
  };
  write(`DELETE FROM ${table} WHERE ${at}`, key, gone);
  write(
    `UPDATE ${table} SET ${rest.map((column) => `${column} = ?`).join(", ")} WHERE ${at}`,
    [...rest, ...key],
    changed.map(({ next }) => next),
  );
  // No conflict clause: a key another owner still holds is a broken `sourceKeys`, not a row to take over.
  write(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, columns, fresh);
  return {
    removed: [...gone, ...changed.map(({ old }) => old)],
    added: [...fresh, ...changed.map(({ next }) => next)],
  };
}

/** The project of an owner; null when the projection names none for its type or the owner is gone. One seek. */
function ownerProject(db: DatabaseSync, { projectOf }: ProjectionDefinition, { type, id }: EntityRef): string | null {
  const sql = projectOf?.[type];
  const row = sql ? (db.prepare(sql).get(id) as { project_id: string } | undefined) : undefined;
  return row?.project_id ?? null;
}

/**
 * `derive`, or for a throw that is not SQLite's: no rows and a `derive_failed` skip of the owner's project. It only
 * reads, so there is nothing to undo; a SQLite error (busy, full, damaged) would meet the next owner too and fails the
 * slice.
 */
function deriveOrSkip(db: DatabaseSync, projection: ProjectionDefinition, owner: EntityRef): Derived {
  try {
    return projection.derive(db, owner);
  } catch (error) {
    if (hasSqliteResultCode(error)) throw error;
    return {
      rows: Object.fromEntries(projection.tables.map((table) => [table, []])),
      skips: [{ reason: "derive_failed", projectId: ownerProject(db, projection, owner) }],
    };
  }
}

const skipNames = ({ name, rowlessName }: ProjectionDefinition): string[] =>
  rowlessName ? [name, rowlessName] : [name];
/** `name` of a skip, as SQL; its values are `skipNames`. */
const skipNameSql = (projection: ProjectionDefinition): string =>
  `name IN (${skipNames(projection)
    .map(() => rebound())
    .join(", ")})`;

/**
 * The one rule, for one owner: each table's rows of the owner, and its skips, become what `derive` gives, in the
 * caller's transaction. False, with nothing written, when `derive` is to be asked again.
 */
function applyRule(slice: Slice, projection: ProjectionDefinition, owner: EntityRef): boolean {
  const derived = deriveOrSkip(slice.db, projection, owner);
  if (derived.unfinished) return false;
  const owned = ownedBy(projection.sourceKeys[owner.type]!, owner);
  for (const table of projection.ownedTables?.[owner.type] ?? projection.tables) {
    const wanted = derived.rows[table];
    // A table left out is a fault of the projection, never "no rows": that would delete the owner's rows.
    if (!wanted) throw new Error(`Projection ${projection.name} derived nothing for its table ${table}.`);
    const { removed, added } = replaceRows(slice, table, owned, wanted, projection.maintained?.[table]);
    if (removed.length + added.length === 0) continue;
    const left = projection.onDifference?.(slice.db, table, removed, added, slice.statement);
    for (const key of left ?? []) slice.unfinished.add(key);
  }
  // The skips of an owner are a set of reasons, kept like one more table of its rows.
  const skips = new Map(derived.skips?.map((skip) => [skip.reason, skip]));
  replaceRows(
    slice,
    "projection_skips",
    {
      where: `${skipNameSql(projection)} AND entity_type = ${rebound()} AND entity_id = ${rebound()}`,
      values: [...skipNames(projection), owner.type, owner.id],
    },
    [...skips.values()].map(({ reason, projectId }) => ({
      name: (derived.isRowless ? projection.rowlessName : undefined) ?? projection.name,
      entity_type: owner.type,
      entity_id: owner.id,
      reason,
      project_id: projectId,
    })),
  );
  return true;
}

/** After the last rule of a projection in the transaction. */
function finish({ db, unfinished }: Slice, projection: ProjectionDefinition): void {
  if (unfinished.size === 0) return;
  projection.finish!(db, unfinished);
  unfinished.clear();
}

/**
 * Covers one queue row: passed for its type, recorded as a walk to start over, or the rule run for its entity, as often
 * as `goOn` lets it be asked again. Whether the row is covered.
 */
function cover(slice: Slice, projection: ProjectionDefinition, row: QueueRow, goOn = () => true): boolean {
  if (!projection.entityTypes.includes(row.type)) return true;
  if (row.op === "input") {
    slice
      .statement(
        `INSERT INTO projection_walks (name, entity_type, entity_id, position) VALUES (?, ?, ?, NULL)
         ON CONFLICT (name, entity_type, entity_id) DO UPDATE SET position = NULL`,
      )
      .run(projection.name, row.type, row.id);
    return true;
  }
  const settled = (owner: EntityRef): boolean => {
    let covered: boolean;
    do covered = applyRule(slice, projection, owner);
    while (!covered && goOn());
    return covered;
  };
  const entity = { type: row.type, id: row.id };
  return settled(entity) && (projection.dependents?.(slice.db, entity) ?? []).every(settled);
}

/**
 * The queue rows above the checkpoint in revision order, `maxEntities` of them extended to the end of the last revision
 * (the rows one row event queued, such as both owners of a moved row, share a revision and are applied together). The new checkpoint is the last revision whose
 * rows were all covered here; a budget stops between revisions, after at least one, or where `derive` is to be asked again:
 * that revision is then covered from its start by a later slice. Returns the rows covered.
 */
function applyChanges(
  slice: Slice,
  projection: ProjectionDefinition,
  checkpoint: number,
  { maxEntities, budgetMs = Infinity, now = Date.now }: SliceOptions,
): number {
  const { db } = slice;
  // The unary `+` keeps the walk on the revision index rather than the primary key.
  const rows = prepared(
    db,
    `SELECT entity_type AS type, entity_id AS id, revision, op FROM record_changes
       WHERE revision > $after AND revision <= (
         SELECT MAX(revision) FROM (
           SELECT revision FROM record_changes WHERE revision > $after ORDER BY revision LIMIT ${rebound("$limit")}))
       ORDER BY revision, entity_type, entity_id`,
  ).all({ $after: checkpoint, $limit: maxEntities }) as unknown as QueueRow[];
  const started = now();
  let applied = checkpoint;
  let units = 0;
  const inBudget = () => now() - started < budgetMs;
  while (units < rows.length && (units === 0 || inBudget())) {
    const { revision } = rows[units]!;
    let end = units;
    while (rows[end]?.revision === revision) end += 1;
    if (!rows.slice(units, end).every((row) => cover(slice, projection, row, inBudget))) break;
    units = end;
    applied = revision;
  }
  if (applied !== checkpoint) {
    prepared(db, "UPDATE projection_state SET last_revision = ? WHERE name = ?").run(applied, projection.name);
  }
  return units;
}

/**
 * Part of one unfinished walk, from its stored position. The walk over all owners has the empty type, which no queue
 * type has, so it comes before the walks of input groups. Owners are taken one at a time, so the budget holds the lock
 * for at most itself and one owner, whatever the owners cost. Returns the owners the rule ran for.
 */
function applyWalk(
  slice: Slice,
  projection: ProjectionDefinition,
  { maxEntities, budgetMs = Infinity, now = Date.now }: SliceOptions,
): number {
  const { db } = slice;
  const walk = db
    .prepare(
      `SELECT entity_type AS type, entity_id AS id, position FROM projection_walks
       WHERE name = ${rebound()} ORDER BY entity_type, entity_id LIMIT 1`,
    )
    .get(projection.name) as (EntityRef & { position: string | null }) | undefined;
  if (!walk) return 0;
  const started = now();
  let position = walk.position;
  let units = 0;
  let ended = false;
  do {
    const { owners, next } =
      walk.type === ""
        ? projection.enumerate(db, position, 1)
        : projection.expand!(db, { type: walk.type, id: walk.id }, position, 1);
    // Batches of one: an owner to be asked again is found again from the same position.
    if (!owners.every((owner) => applyRule(slice, projection, owner))) continue;
    units += owners.length;
    position = next;
    ended = next === null;
  } while (!ended && units < maxEntities && now() - started < budgetMs);
  const step = ended
    ? db.prepare("DELETE FROM projection_walks WHERE name = ? AND entity_type = ? AND entity_id = ?")
    : db.prepare("UPDATE projection_walks SET position = ? WHERE name = ? AND entity_type = ? AND entity_id = ?");
  step.run(...(ended ? [] : [position]), projection.name, walk.type, walk.id);
  return units;
}

/** Records the full-text segments that may still hold words of permanently deleted rows; none is NULL. */
function owe(db: DatabaseSync, projection: ProjectionDefinition, segments: readonly number[]): void {
  db.prepare("UPDATE projection_state SET owed_segments = ? WHERE name = ?").run(
    segments.length > 0 ? JSON.stringify(segments) : null,
    projection.name,
  );
}

/**
 * Part of what a permanent deletion owes (`tombstonedSegments`): owed ← owed ∩ the segments with tombstones now, after
 * each merge step, until none is left or the budget is used. Returns the steps.
 */
function applyPurge(
  db: DatabaseSync,
  projection: ProjectionDefinition,
  owed: readonly number[],
  { budgetMs = Infinity, now = Date.now }: SliceOptions,
): number {
  const table = fullTextTable(projection.aggregates)!;
  const started = now();
  let left = owed;
  let steps = 0;
  while (left.length > 0 && (steps === 0 || now() - started < budgetMs)) {
    const moved = mergeFtsStep(db, table);
    const tombstoned = new Set(tombstonedSegments(db, table));
    left = left.filter((segment) => tombstoned.has(segment));
    if (left.length > 0 && !moved) throw new Error(`The full-text table ${table} cannot be merged further.`);
    steps += 1;
  }
  if (steps > 0) owe(db, projection, left);
  return steps;
}

/**
 * The deleted and input-group rows that every projection has passed. The bound is one query over the stored states,
 * whatever this build runs: the lowest checkpoint, or the counter when there is none. Rows are found through the partial
 * index on `op <> 'upsert'`, lowest revision first.
 */
const RECLAIMABLE_SQL = `SELECT entity_type, entity_id FROM record_changes
  WHERE op <> 'upsert' AND revision <= (
    SELECT COALESCE(MIN(last_revision), (SELECT data_revision FROM change_revisions WHERE singleton = 1))
    FROM projection_state)
  ORDER BY revision LIMIT ${rebound()}`;

export function hasReclaimableRows(db: DatabaseSync): boolean {
  return db.prepare(RECLAIMABLE_SQL).get(1) !== undefined;
}

/** Drops at most `maxEntities` reclaimable rows. */
function reclaim(db: DatabaseSync, maxEntities: number): void {
  prepared(db, `DELETE FROM record_changes WHERE (entity_type, entity_id) IN (${RECLAIMABLE_SQL})`).run(maxEntities);
}

interface State {
  readonly version: number;
  readonly last_revision: number;
  /** JSON: the full-text segments that may hold words of permanently deleted rows; null when none does. */
  readonly owed_segments: string | null;
}

function stateOf(db: DatabaseSync, name: string): State | undefined {
  return prepared(db, "SELECT version, last_revision, owed_segments FROM projection_state WHERE name = ?").get(name) as
    State | undefined;
}

/** Whether words of permanently deleted rows may still be in the projection's full-text table. */
export function owesPurge(db: DatabaseSync, projection: ProjectionDefinition): boolean {
  return (stateOf(db, projection.name)?.owed_segments ?? null) !== null;
}

/**
 * Forgets what a projection holds, in the caller's transaction: its tables, aggregates, walks, skips and state row are
 * emptied, so its next slice builds it from the facts. A projection stored at a higher version is left as it is.
 * `zeroed` (`emptyDerivedTables`): the caller deletes facts in this transaction, or keeps every other process out; so is
 * a projection that still owes a purge.
 *
 * @internal test-only until the rebuild command and the writers that need a reset use it.
 */
export function resetProjection(
  db: DatabaseSync,
  projection: ProjectionDefinition,
  { zeroed = false }: { zeroed?: boolean } = {},
): void {
  const state = stateOf(db, projection.name);
  if (state && state.version > projection.version) return;
  emptyDerivedTables(db, [...projection.tables, ...projection.aggregates], {
    zeroed: zeroed || (state?.owed_segments ?? null) !== null,
  });
  for (const table of ["projection_walks", "projection_state"]) {
    db.prepare(`DELETE FROM ${table} WHERE name = ?`).run(projection.name);
  }
  db.prepare(`DELETE FROM projection_skips WHERE ${skipNameSql(projection)}`).run(...skipNames(projection));
}

/**
 * The start of a build, in the caller's IMMEDIATE transaction: reset, a checkpoint at the present revision (whatever is
 * written from now on is queued above it) and a walk over all owners.
 */
function begin(db: DatabaseSync, projection: ProjectionDefinition): State {
  resetProjection(db, projection);
  db.prepare(
    `INSERT INTO projection_state (name, version, last_revision)
     VALUES (?, ?, (SELECT data_revision FROM change_revisions WHERE singleton = 1))`,
  ).run(projection.name, projection.version);
  db.prepare("INSERT INTO projection_walks (name, entity_type, entity_id, position) VALUES (?, '', '', NULL)").run(
    projection.name,
  );
  return stateOf(db, projection.name)!;
}

export interface SliceOptions {
  readonly maxEntities: number;
  /** Checked between revisions of a changes slice and between owners of a walk. */
  readonly budgetMs?: number;
  readonly now?: () => number;
  /** False leaves a projection that is not readable as it is: its build is not begun and nothing is written. */
  readonly mayBuild?: boolean;
}

/** What a slice may do for a projection, in the order a sweep offers it. */
export const PROJECTION_WORK = ["changes", "walk", "purge"] as const;
export type ProjectionWork = (typeof PROJECTION_WORK)[number];

export type SliceResult = { readonly busy: true } | { readonly busy: false; readonly units: number };

/**
 * One slice: one IMMEDIATE transaction, one projection, one kind of work, then one bounded reclaim (also when the
 * projection did not move or may not be written). It never waits for the write lock: another writer makes it `busy`.
 * A projection with no state row, or stored at a lower version, begins its build first (unless `mayBuild` is false); one
 * stored at a higher version is not written at all. One whose kept counts prove wrong, or that holds a value nobody can
 * read, is reset in place of the slice's work, so readers are told it is built again. A wrong count found during a build
 * is a defect, which another build would meet too; an unreadable value goes with the reset.
 */
export function runProjectionSlice(
  db: DatabaseSync,
  projection: ProjectionDefinition,
  work: ProjectionWork,
  options: SliceOptions,
): SliceResult {
  return sliceTransaction(db, () => {
    // Asked under the write lock: another process may have cleared the state since the caller looked.
    if (options.mayBuild === false && unreadableReason(projectionStanding(db, { projection }), projection)) return 0;
    let state = stateOf(db, projection.name);
    if (!state || state.version < projection.version) state = begin(db, projection);
    let done = 0;
    if (state.version === projection.version) {
      try {
        done = doWork(sliceOf(db), projection, work, state, options);
      } catch (error) {
        if (!(error instanceof SpoiledProjectionError)) throw error;
        if (error instanceof KeptCountError && projectionStanding(db, { projection })?.building) throw error;
        resetProjection(db, projection);
      }
    }
    reclaim(db, options.maxEntities);
    return done;
  });
}

function doWork(
  slice: Slice,
  projection: ProjectionDefinition,
  work: ProjectionWork,
  { last_revision: checkpoint, owed_segments: owed }: State,
  options: SliceOptions,
): number {
  if (work === "purge") {
    const { owed_segments: segments } = CELLS.projection_state;
    const left = owed === null ? [] : projectionValue("projection_state.owed_segments", segments, owed);
    return applyPurge(slice.db, projection, left, options);
  }
  const units =
    work === "changes" ? applyChanges(slice, projection, checkpoint, options) : applyWalk(slice, projection, options);
  finish(slice, projection);
  return units;
}

/** A slice that only reclaims: what a sweep runs when no projection has work but deleted rows are left. */
export function runReclaimSlice(db: DatabaseSync, maxEntities: number): SliceResult {
  return sliceTransaction(db, () => {
    reclaim(db, maxEntities);
    return 0;
  });
}

/** The connections whose transaction is a slice's own. */
const sliceConnections = new WeakSet<DatabaseSync>();

/**
 * Whether `derive` runs in a slice's own transaction, which writes no fact: every fact it reads is committed, so the
 * data revision names what it read for good. In any other transaction (a permanent deletion's) facts may still be rolled
 * back, and the same revision is then given to other facts.
 */
export function readsCommittedFacts(db: DatabaseSync): boolean {
  return sliceConnections.has(db);
}

/** The IMMEDIATE transaction of one slice; it never waits for the write lock. */
function sliceTransaction(db: DatabaseSync, operation: () => number): SliceResult {
  // One a caller had open already may hold facts it has written and can still take back.
  const own = !db.isTransaction;
  try {
    if (own) sliceConnections.add(db);
    return { busy: false, units: withoutBusyWait(db, () => runImmediateTransaction(db, operation)) };
  } catch (error) {
    if (hasSqliteBusyCode(error)) return { busy: true };
    throw error;
  } finally {
    if (own) sliceConnections.delete(db);
  }
}

/** Every owner of an input group, now. Cost: the owners, each derived whole. */
function coverGroup(slice: Slice, projection: ProjectionDefinition, group: EntityRef): void {
  let after: string | null = null;
  do {
    const batch: OwnerBatch = projection.expand!(slice.db, group, after, GROUP_BATCH);
    for (const owner of batch.owners) while (!applyRule(slice, projection, owner));
    after = batch.next;
  } while (after !== null);
}

/** Whether a projection holds a row or a skip of the entity of queue row `c`, as SQL; its values are `skipNames`. */
function holdsRowsSql(projection: ProjectionDefinition): string {
  const ofType = Object.entries(projection.sourceKeys).map(([type, columns]) => {
    const owner = columns
      .map((column) =>
        typeof column === "string"
          ? `${column} = c.entity_id`
          : `(${column.type} = '${type}' AND ${column.id} = c.entity_id)`,
      )
      .join(" OR ");
    const tables = projection.ownedTables?.[type] ?? projection.tables;
    const held = tables.map((table) => `EXISTS (SELECT 1 FROM ${table} WHERE ${owner})`);
    return `c.entity_type = '${type}' AND (${held.join(" OR ")})`;
  });
  return `(${ofType.join(" OR ")} OR EXISTS (SELECT 1 FROM projection_skips AS k
    WHERE k.${skipNameSql(projection)} AND k.entity_type = c.entity_type AND k.entity_id = c.entity_id))`;
}

/**
 * One projection's part of `applyDeletions`, for one stored at this build's version. A deleted fact derives no rows, so
 * the rule changes nothing for an owner the projection holds nothing of: it runs for the others only.
 */
function takeDeletionsOut(
  db: DatabaseSync,
  slice: Slice,
  projection: ProjectionDefinition,
  checkpoint: number,
  project: number | undefined,
): void {
  // `op <> 'upsert'` lets the partial index of reclaimable rows serve the range.
  const deleted = `FROM record_changes AS c WHERE c.op <> 'upsert' AND c.op = 'delete' AND c.revision > ?`;
  const deletedThat = (condition: string, ...values: readonly string[]) =>
    db
      .prepare(
        `SELECT c.entity_type AS type, c.entity_id AS id, c.revision, c.op ${deleted}
           AND ${condition} ORDER BY c.revision`,
      )
      .all(checkpoint, ...values) as unknown as QueueRow[];
  const apply = () => {
    if (project !== undefined) projection.forgetProject?.(db, project);
    for (const row of deletedThat(holdsRowsSql(projection), ...skipNames(projection))) cover(slice, projection, row);
    for (const [type, { table, column, group }] of Object.entries(projection.namedIn ?? {})) {
      const named = `c.entity_type = '${type}' AND EXISTS (SELECT 1 FROM ${table} WHERE ${column} = c.entity_id)`;
      for (const { id } of deletedThat(named)) coverGroup(slice, projection, { type: group, id });
    }
    finish(slice, projection);
  };
  // By the rows' types, not by what differed: an earlier slice may have taken the entity's rows out already.
  const types = db.prepare(`SELECT DISTINCT c.entity_type AS type ${deleted}`).all(checkpoint) as Array<{
    type: string;
  }>;
  const table = types.some(({ type }) => projection.entityTypes.includes(type))
    ? fullTextTable(projection.aggregates)
    : undefined;
  if (!table) return apply();
  withoutAutomerge(db, table, apply);
  owe(db, projection, tombstonedSegments(db, table));
}

/**
 * Takes deleted facts out of every projection at once, in the transaction of a permanent deletion, before it commits:
 * the rows to apply = the queue's deletions above the projection's checkpoint, those of this transaction and any that
 * were still waiting. Deleted facts derive no rows, so the rule takes the entity's rows, skips and aggregate shares away.
 * No checkpoint moves; a slice meets the same rows again and finds nothing to change. The words stay in the segments of
 * a full-text table that this records as owed, and in the file, owed too; `finishDeletion` pays both, the sweep the
 * first. A projection with no state row holds nothing; one stored at a lower version, or that proves spoiled, is reset; one stored higher cannot be corrected by this build, so the deletion fails whole.
 *
 * `project`: the `walk_seq` of a project deleted with all it had; its rows leave by set (`forgetProject`). With n rows of
 * it among N, that is O(n log N) in a fixed number of statements, not a number per owner and per path.
 */
export function applyDeletions(db: DatabaseSync, projections: readonly ProjectionDefinition[], project?: number): void {
  oweFileRewrite(db);
  const slice = sliceOf(db);
  for (const projection of projections) {
    const state = stateOf(db, projection.name);
    if (!state) continue;
    if (state.version > projection.version) {
      throw new Error(`Projection ${projection.name} is stored at a newer version; nothing was deleted.`);
    }
    if (state.version < projection.version) {
      resetProjection(db, projection, { zeroed: true });
      continue;
    }
    try {
      takeDeletionsOut(db, slice, projection, state.last_revision, project);
    } catch (error) {
      if (!(error instanceof SpoiledProjectionError)) throw error;
      slice.unfinished.clear();
      resetProjection(db, projection, { zeroed: true });
    }
  }
}

/** The condition on `record_changes` for the rows of `types` above a checkpoint, then one `?` per type. */
export function queuedAbove(types: readonly string[], checkpoint: string): string {
  return `revision > ${checkpoint} AND +entity_type IN (${types.map(() => "?").join(", ")})`;
}

/**
 * What one snapshot holds about the stored copy of a projection.
 *
 * @internal test-only until a reader uses the read gate.
 */
export interface ProjectionStanding {
  readonly version: number;
  /** The walk over all owners stands: the rows are only partly there. */
  readonly building: boolean;
  /** A walk of an input group, or a queue row above the checkpoint, of the types read. */
  readonly behind: boolean;
  /**
   * A skip of one of the projects asked about, or of no known project, of an owner of the types read; false when no
   * project is asked about.
   */
  readonly skipped: boolean;
}

/** The projects an answer is about: these, or every tracked one, found from the skips so that no list of them is read. */
export type ProjectsAsked = readonly string[] | "tracked";

/** True for a skip `k` of one of these projects; a list of them is one `?`. */
const askedSql = (projects: ProjectsAsked): string =>
  projects === "tracked"
    ? `${PROJECT_COLUMN_SQL("k", "status")} = 'tracked'`
    : "k.project_id IN (SELECT value FROM json_each(?))";

/**
 * How the stored rows stand for one reader (`ProjectionRead`): it is behind only by what can change the rows it reads.
 *
 * Undefined with no state row. One statement: O(log n + the queue rows above the checkpoint before the first of its
 * types), and with projects O(the projection's skips before the first of theirs).
 *
 * @internal test-only until a reader uses the read gate.
 */
export function projectionStanding(
  db: DatabaseSync,
  { projection, types = projection.entityTypes }: ProjectionRead,
  projects?: ProjectsAsked,
): ProjectionStanding | undefined {
  const ofTypes = types === projection.entityTypes ? undefined : types;
  const among = (alias: string) =>
    ofTypes ? ` AND ${alias}.entity_type IN (${ofTypes.map(() => "?").join(", ")})` : "";
  const skipped = projects
    ? `EXISTS (SELECT 1 FROM projection_skips AS k
         WHERE k.name = s.name${among("k")} AND (k.project_id IS NULL OR ${askedSql(projects)}))`
    : "0";
  const skipParameters = [
    ...(projects && ofTypes ? ofTypes : []),
    ...(projects && projects !== "tracked" ? [JSON.stringify(projects)] : []),
  ];
  const row = prepared(
    db,
    `SELECT s.version,
         EXISTS (SELECT 1 FROM projection_walks AS w WHERE w.name = s.name AND w.entity_type = '') AS building,
         EXISTS (SELECT 1 FROM projection_walks AS w WHERE w.name = s.name AND w.entity_type <> ''${among("w")})
           OR EXISTS (SELECT 1 FROM record_changes WHERE ${queuedAbove(types, "s.last_revision")}) AS behind,
         ${skipped} AS skipped
       FROM projection_state AS s WHERE s.name = ?`,
  ).get(...(ofTypes ?? []), ...types, ...skipParameters, projection.name) as
    { version: number; building: number; behind: number; skipped: number } | undefined;
  return (
    row && {
      version: row.version,
      building: row.building === 1,
      behind: row.behind === 1,
      skipped: row.skipped === 1,
    }
  );
}

/** How many records of these projects a projection passed over, whole or a part of them. O(the projection's skips). */
export function skippedRecordCount(db: DatabaseSync, { name }: ProjectionDefinition, projects: ProjectsAsked): number {
  const row = prepared(
    db,
    `SELECT COUNT(*) AS records FROM (
       SELECT DISTINCT k.entity_type, k.entity_id FROM projection_skips AS k
       WHERE k.name = ? AND (k.project_id IS NULL OR ${askedSql(projects)}))`,
  ).get(name, ...(projects === "tracked" ? [] : [JSON.stringify(projects)])) as { records: number };
  return row.records;
}

/**
 * Why this build may not answer from the stored rows at all, or undefined: it may from a state row at its version, past
 * the first build.
 *
 * @internal test-only until a reader uses the read gate.
 */
export function unreadableReason(
  standing: ProjectionStanding | undefined,
  projection: ProjectionDefinition,
): "newer_version" | "rebuilding" | undefined {
  if (standing && standing.version > projection.version) return "newer_version";
  return standing?.version === projection.version && !standing.building ? undefined : "rebuilding";
}

/**
 * The owners of `type` whose stored rows may be wrong or not there: those queued above the checkpoint and those the
 * projection passed over, whole or in part. What it stores of any other is what the facts say. Undefined where the rows
 * cannot be read, or no snapshot holds them and their state together.
 */
export function unsettledIds(db: DatabaseSync, projection: ProjectionDefinition, type: string): string[] | undefined {
  if (!db.isTransaction || unreadableReason(projectionStanding(db, { projection }), projection)) return undefined;
  const rows = prepared(
    db,
    `SELECT entity_id AS id FROM record_changes
       WHERE ${queuedAbove([type], "(SELECT last_revision FROM projection_state WHERE name = ?)")}
       UNION SELECT entity_id FROM projection_skips WHERE ${skipNameSql(projection)} AND entity_type = ?`,
  ).all(projection.name, type, ...skipNames(projection), type) as Array<{ id: string }>;
  return rows.map(({ id }) => id);
}

/**
 * Whether the projection's rows are those of the facts, as far as the caller's snapshot shows: readable, no unfinished
 * walk, and no queue row of its types above its checkpoint.
 *
 * @internal test-only: the product reads it through the rebuild and status commands.
 */
export function isProjectionCurrent(db: DatabaseSync, projection: ProjectionDefinition): boolean {
  const standing = projectionStanding(db, { projection });
  return !unreadableReason(standing, projection) && standing?.behind === false;
}
