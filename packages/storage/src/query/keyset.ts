import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { COMPLETE, type Completeness } from "@work-intelligence/core";
import {
  decodeCursor,
  encodeCursor,
  hashDatabase,
  hashFilter,
  type CursorFilterValue,
  type CursorValue,
  type CursorValueKind,
} from "./cursor-codec.js";

type KeysetValue = CursorValue;

/** @internal test-only: the spec type of the keyset tests */
export interface KeysetColumn<Row> {
  readonly sql: string;
  readonly direction: "asc" | "desc";
  readonly kind: CursorValueKind;
  read(row: Row): KeysetValue;
}

/**
 * A walk list is for readers that must reach every row: its key is `walk_seq` alone, assigned at insert and never
 * changed, so a row that stays eligible is listed exactly once. A display list is ordered by a business time a write can
 * change, with `walk_seq` as its unique tail: each page is right for the data it reads, but a row whose time changes
 * during a walk is where its new time puts it. `keyset-callers.test.ts` keeps exhaustive readers on walk lists.
 */
type KeysetClass = "walk" | "display";

export interface KeysetSpec<Row> {
  readonly class: KeysetClass;
  readonly name: string;
  readonly version: number;
  readonly columns: readonly [KeysetColumn<Row>, ...KeysetColumn<Row>[]];
  readonly defaultLimit: number;
  readonly maxLimit: number;
  /**
   * The list's order on two keys, negative when `left` comes first, for a list whose order is not one direction per
   * column (the graph walk: the direction of its last two columns depends on the stage). Without it, the columns' own
   * directions in order.
   */
  readonly compare?: (left: readonly CursorValue[], right: readonly CursorValue[]) => number;
}

export type KeysetFilter = Readonly<Record<string, CursorFilterValue>>;

export interface KeysetRequest {
  readonly cursor?: string;
  readonly limit?: number;
  readonly filter: KeysetFilter;
}

export interface KeysetPlan {
  /** The key the request's cursor named; undefined for a first page. The next cursor must lie strictly after it. */
  readonly from?: readonly CursorValue[];
  readonly whereSql: string;
  readonly whereParameters: readonly SQLInputValue[];
  readonly orderBySql: string;
  readonly limit: number;
  readonly fetchLimit: number;
}

export type KeysetRefusal = {
  readonly outcome: "invalid_cursor";
  readonly reason: "malformed" | "other_query" | "other_version" | "other_database";
};

export interface KeysetScope {
  readonly databaseId: string;
}

export interface KeysetPage<Row> {
  readonly items: Row[];
  readonly completeness: Completeness;
}

function kindsOf<Row>(spec: KeysetSpec<Row>): CursorValueKind[] {
  return spec.columns.map((column) => column.kind);
}

/** A requested page size within the list's bounds, its default when absent. */
export function clampLimit<Row>(spec: KeysetSpec<Row>, requested: number | undefined): number {
  const value = requested === undefined || !Number.isFinite(requested) ? spec.defaultLimit : Math.trunc(requested);
  return Math.min(Math.max(value, 1), spec.maxLimit);
}

function orderBy<Row>(spec: KeysetSpec<Row>): string {
  return `ORDER BY ${spec.columns.map((column) => `${column.sql} ${column.direction.toUpperCase()}`).join(", ")}`;
}

function operator(direction: "asc" | "desc"): "<" | ">" {
  return direction === "desc" ? "<" : ">";
}

function afterSql<Row>(
  spec: KeysetSpec<Row>,
  values: readonly CursorValue[],
): { sql: string; parameters: CursorValue[] } {
  const columns = spec.columns;
  const first = columns[0].direction;
  if (columns.every((column) => column.direction === first)) {
    const names = columns.map((column) => column.sql).join(", ");
    const marks = columns.map(() => "?").join(", ");
    return { sql: `AND (${names}) ${operator(first)} (${marks})`, parameters: [...values] };
  }
  const terms: string[] = [];
  const parameters: CursorValue[] = [];
  columns.forEach((column, index) => {
    const parts = columns.slice(0, index).map((earlier) => `${earlier.sql} = ?`);
    parts.push(`${column.sql} ${operator(column.direction)} ?`);
    terms.push(`(${parts.join(" AND ")})`);
    parameters.push(...values.slice(0, index + 1));
  });
  return { sql: `AND (${terms.join(" OR ")})`, parameters };
}

function encodeFor<Row>(spec: KeysetSpec<Row>, row: Row, filter: KeysetFilter, scope: KeysetScope): string {
  return encodeCursor(
    {
      name: spec.name,
      version: spec.version,
      databaseHash: hashDatabase(scope.databaseId),
      filterHash: hashFilter(scope.databaseId, spec.name, filter),
      values: spec.columns.map((column) => column.read(row)),
    },
    kindsOf(spec),
  );
}

export function readDatabaseId(db: DatabaseSync): string {
  const row = db.prepare("SELECT database_id AS databaseId FROM change_revisions LIMIT 1").get() as
    { databaseId?: string } | undefined;
  if (!row?.databaseId) throw new Error("The database has no identity.");
  return row.databaseId;
}

/** The SQL of one page: the cursor's key condition, the order and the limit with its look-ahead row. @internal test-only: exported for the keyset tests; readers go through `runKeyset` and `runKeysetMerged`. */
export function planKeyset<Row>(
  spec: KeysetSpec<Row>,
  request: KeysetRequest,
  scope: KeysetScope,
): KeysetPlan | KeysetRefusal {
  const limit = clampLimit(spec, request.limit);
  const base = { orderBySql: orderBy(spec), limit, fetchLimit: limit + 1 };
  if (request.cursor === undefined) return { whereSql: "", whereParameters: [], ...base };
  const values = readKeysetCursor(spec, request.cursor, request.filter, scope);
  if ("outcome" in values) return values;
  const after = afterSql(spec, values);
  return { from: values, whereSql: after.sql, whereParameters: after.parameters, ...base };
}

/**
 * The key values a cursor holds, once it is shown to belong to this list (name and version), this database and this
 * filter; otherwise the refusal. For a reader that builds its own statement from the position.
 */
export function readKeysetCursor<Row>(
  spec: KeysetSpec<Row>,
  cursor: string,
  filter: KeysetFilter,
  scope: KeysetScope,
): readonly CursorValue[] | KeysetRefusal {
  const decoded = decodeCursor(cursor, { name: spec.name, version: spec.version, kinds: kindsOf(spec) });
  if (typeof decoded === "string") return { outcome: "invalid_cursor", reason: decoded };
  if (decoded.databaseHash !== hashDatabase(scope.databaseId))
    return { outcome: "invalid_cursor", reason: "other_database" };
  if (decoded.filterHash !== hashFilter(scope.databaseId, spec.name, filter)) {
    return { outcome: "invalid_cursor", reason: "other_query" };
  }
  return decoded.values;
}

/**
 * Cuts the fetched rows to one page and writes the cursor of its last row when the look-ahead row exists, through
 * `resumeCursor`: a page that did not move past the position it was asked for throws instead of handing out a loop.
 * @internal test-only: exported for the keyset tests; readers go through `runKeyset` and `runKeysetMerged`.
 */
export function finishKeyset<Row>(
  spec: KeysetSpec<Row>,
  plan: KeysetPlan,
  rows: readonly Row[],
  request: KeysetRequest,
  scope: KeysetScope,
): KeysetPage<Row> {
  const items = rows.slice(0, plan.limit);
  const last = items[items.length - 1];
  if (rows.length <= plan.limit || last === undefined) return { items, completeness: COMPLETE };
  return {
    items,
    completeness: {
      state: "partial",
      reason: "page_limit",
      nextCursor: resumeCursor(spec, last, plan.from, request.filter, scope),
    },
  };
}

/** @internal test-only until the first Phase 1 call site */
export function runKeyset<Row>(
  db: DatabaseSync,
  spec: KeysetSpec<Row>,
  request: KeysetRequest,
  build: (plan: KeysetPlan) => { sql: string; parameters: readonly SQLInputValue[] },
  /** A caller that already holds the database identity passes it, so it is not read on every page. */
  knownScope?: KeysetScope,
): KeysetPage<Row> | KeysetRefusal {
  const scope = knownScope ?? { databaseId: readDatabaseId(db) };
  const plan = planKeyset(spec, request, scope);
  if ("outcome" in plan) return plan;
  const { sql, parameters } = build(plan);
  const rows = db.prepare(sql).all(...parameters, plan.fetchLimit) as Row[];
  return finishKeyset(spec, plan, rows, request, scope);
}

/** Orders two key tuples of `spec` as its ORDER BY does: negative when `left` comes first. */
function compareValues<Row>(
  spec: KeysetSpec<Row>,
  left: readonly CursorValue[],
  right: readonly CursorValue[],
): number {
  for (const [index, column] of spec.columns.entries()) {
    const a = left[index]!;
    const b = right[index]!;
    if (a === b) continue;
    const order = a < b ? -1 : 1;
    return column.direction === "desc" ? -order : order;
  }
  return 0;
}

function keyOf<Row>(spec: KeysetSpec<Row>, row: Row): CursorValue[] {
  return spec.columns.map((column) => column.read(row));
}

function compareKeys<Row>(spec: KeysetSpec<Row>): (a: Row, b: Row) => number {
  return (a, b) => compareValues(spec, keyOf(spec, a), keyOf(spec, b));
}

/**
 * Merges partitions that each yield rows in key order, one row at a time: it keeps one head row per partition and yields
 * the smallest, and pulls a partition's next row only when the consumer asks for the row after the one it was given. So
 * a consumer that stops has pulled the rows it took and at most one head per partition, and never a sort. Every
 * iterator is closed when the consumer stops or the rows end, which resets its statement.
 */
export function* mergedInKeyOrder<Row>(
  partitions: ReadonlyArray<Iterator<Row>>,
  compare: (a: Row, b: Row) => number,
): Generator<Row, void, undefined> {
  const heads: Array<{ row: Row; source: Iterator<Row> }> = [];
  const up = (index: number) => {
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (compare(heads[index]!.row, heads[parent]!.row) >= 0) break;
      [heads[index], heads[parent]] = [heads[parent]!, heads[index]!];
      index = parent;
    }
  };
  const down = (index: number) => {
    for (;;) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      if (left < heads.length && compare(heads[left]!.row, heads[smallest]!.row) < 0) smallest = left;
      if (right < heads.length && compare(heads[right]!.row, heads[smallest]!.row) < 0) smallest = right;
      if (smallest === index) return;
      [heads[index], heads[smallest]] = [heads[smallest]!, heads[index]!];
      index = smallest;
    }
  };
  try {
    for (const source of partitions) {
      const first = source.next();
      if (!first.done) {
        heads.push({ row: first.value, source });
        up(heads.length - 1);
      }
    }
    while (heads.length > 0) {
      const top = heads[0]!;
      yield top.row;
      const next = top.source.next();
      if (next.done) {
        const last = heads.pop()!;
        if (heads.length > 0) {
          heads[0] = last;
          down(0);
        }
      } else {
        top.row = next.value;
        down(0);
      }
    }
  } finally {
    for (const source of partitions) source.return?.();
  }
}

/**
 * The first `limit` rows of `mergedInKeyOrder`: it pulls at most `limit` rows plus one head per partition, and closes
 * every iterator before it returns.
 */
export function mergeInKeyOrder<Row>(
  partitions: ReadonlyArray<Iterator<Row>>,
  compare: (a: Row, b: Row) => number,
  limit: number,
): Row[] {
  const rows: Row[] = [];
  if (limit <= 0) {
    // A generator that never started runs no `finally`.
    for (const source of partitions) source.return?.();
    return rows;
  }
  for (const row of mergedInKeyOrder(partitions, compare)) {
    rows.push(row);
    // Leaves the generator at its `yield`, before it pulls the row after the last one taken.
    if (rows.length >= limit) break;
  }
  return rows;
}

/**
 * One keyset list read from several partitions (for example one per tracked project), each through its own index in key
 * order and its own statement. The partitions are merged lazily (`mergeInKeyOrder`), so a page reads the page, its
 * look-ahead row and one head row per partition, not the history and not a page per partition.
 */
export function runKeysetMerged<Row, Partition>(
  db: DatabaseSync,
  spec: KeysetSpec<Row>,
  request: KeysetRequest,
  partitions: readonly Partition[],
  build: (plan: KeysetPlan, partition: Partition) => { sql: string; parameters: readonly SQLInputValue[] },
  knownScope?: KeysetScope,
): KeysetPage<Row> | KeysetRefusal {
  const scope = knownScope ?? { databaseId: readDatabaseId(db) };
  const plan = planKeyset(spec, request, scope);
  if ("outcome" in plan) return plan;
  const sources = partitions.map((partition) => {
    const { sql, parameters } = build(plan, partition);
    return db.prepare(sql).iterate(...parameters, plan.fetchLimit) as Iterator<Row>;
  });
  return finishKeyset(spec, plan, mergeInKeyOrder(sources, compareKeys(spec), plan.fetchLimit), request, scope);
}

/** The defined option values only, so a filter hashes the same however a caller spelled the absent ones. */
export function keysetFilterOf(options: object, omit: readonly string[] = []): KeysetFilter {
  const filter: Record<string, CursorFilterValue> = {};
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined && !omit.includes(key)) filter[key] = value as CursorFilterValue;
  }
  return filter;
}

/**
 * The cursor that resumes a list after `row`, for a request that started after `from` (the decoded cursor it was sent;
 * undefined for a first page). A resumed page must move: a position not strictly after `from` in the list's order is a
 * broken reader, and handing it out would make a client ask for the same page without end, so it throws instead.
 */
export function resumeCursor<Row>(
  spec: KeysetSpec<Row>,
  row: Row,
  from: readonly CursorValue[] | undefined,
  filter: KeysetFilter,
  scope: KeysetScope,
): string {
  if (from !== undefined && (spec.compare ?? ((a, b) => compareValues(spec, a, b)))(keyOf(spec, row), from) <= 0)
    throw new Error(`A page of ${spec.name} did not move past the position it was asked to resume from.`);
  return encodeFor(spec, row, filter, scope);
}

/** @internal test-only: the cursor of the position just after `row`, unchecked */
export function cursorForRow<Row>(spec: KeysetSpec<Row>, row: Row, filter: KeysetFilter, scope: KeysetScope): string {
  return encodeFor(spec, row, filter, scope);
}
