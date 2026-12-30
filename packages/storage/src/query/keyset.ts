import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { COMPLETE, type Completeness } from "@work-intelligence/core";
import { readConnectionDatabaseId } from "../data-revision-cache.js";
import { rowsOf } from "../prepared-statements.js";
import {
  assertKeyValue,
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
 * A walk list is for readers that must reach every row: its key is one column, unique in the list and never changed
 * once the row is written, so a row that stays eligible is listed exactly once. It is `walk_seq` (assigned at insert),
 * or a frozen snapshot's `position` (written once at 0..n-1 with the snapshot, never rewritten). A display list is
 * ordered by a business time a write can change, with `walk_seq` as its unique tail: each page is right for the data it
 * reads, but a row whose time changes during a walk is where its new time puts it. `keyset-callers.test.ts` keeps exhaustive readers on walk lists.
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

/**
 * What a cursor belongs to besides its list and database: the filter and the range of the first key column. Both are
 * hashed into every cursor written for the query and checked on every cursor read for it, so a cursor of another
 * filter or another range is refused; a reader states its range here once and does not repeat it in the filter.
 */
export interface KeysetQuery {
  readonly filter: KeysetFilter;
  /** The list's range on its first key column; `planKeyset` writes it into the same bound as the cursor. */
  readonly range?: KeyRange;
}

/**
 * The response budget of one page: `capacity` is what the answer may hold besides its fixed part, `weigh` a row's size
 * in that answer (its serialized length, not an estimate). The page is the longest prefix of the list whose weights sum
 * to at most `capacity`, never fewer than one row: `k = max{ j <= limit : w1 + ... + wj <= capacity }`, `k >= 1`.
 * So a page is within `capacity` only while every single row is (I2: `W(row) <= capacity`), which this file neither
 * checks nor enforces: each reader's row form does (`fitRow`), and `agent-answer-widest-row.test.ts` holds every
 * budgeted read to it with the widest row its write schema allows.
 */
export interface KeysetBudget<Row> {
  readonly capacity: number;
  /** A row's size; with `exact`, a lower bound of it (the row without what `exact` reads for the whole page). */
  weigh(row: Row): number;
  /**
   * The exact sizes of a page's rows, for an answer whose items carry what is read once per page (a Session digest's
   * open items, a Knowledge record's trust). Filter and refine: no row weighs less than its lower bound, so the longest
   * prefix by exact sizes lies inside the longest prefix by lower bounds, and is cut from it.
   */
  exact?(rows: readonly Row[]): readonly number[];
}

export interface KeysetRequest<Row = unknown> extends KeysetQuery {
  readonly cursor?: string;
  readonly limit?: number;
  readonly budget?: KeysetBudget<Row>;
}

/**
 * The values `[from, before)` of a list's first key column (either end open), of that column's kind. A reader states it
 * here instead of writing its own clauses, so the range and the cursor become one bound on each side of the index range.
 */
export interface KeyRange {
  readonly from?: CursorValue;
  readonly before?: CursorValue;
}

/**
 * A key column of one SQL source: a column or expression, or a value every row of the source shares (the timeline's
 * source rank). A shared value is no index column; `keyBoundsSql` folds it into the bound when it reads the cursor.
 */
export type KeyColumnSql =
  | { readonly sql: string; readonly direction: "asc" | "desc"; readonly kind: CursorValueKind }
  | { readonly constant: CursorValue; readonly direction: "asc" | "desc"; readonly kind: CursorValueKind };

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

/** What a list says once, beside its first page and in that page's snapshot: read off a page that is the whole list. */
export function countedOnFirstPage<Count>(
  cursor: string | undefined,
  page: { readonly completeness: Completeness },
  ofPage: () => Count,
  count: () => Count,
): Count | undefined {
  if (cursor !== undefined) return undefined;
  return page.completeness.state === "complete" ? ofPage() : count();
}

/**
 * The exact number of items a list's pages hold in all, on its first page only:
 *
 *   total = |items| when the first page is the whole list, else count()
 */
export function firstPageTotal(
  cursor: string | undefined,
  page: { readonly items: readonly unknown[]; readonly completeness: Completeness },
  count: () => number,
): { total?: number } {
  const total = countedOnFirstPage(cursor, page, () => page.items.length, count);
  return total === undefined ? {} : { total };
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

/**
 * Orders two values of one key column as the list does: negative when `left` comes first. `<` is SQLite's order only for
 * values of the column's kind; `keyBoundsSql` checks every bound it compares (`assertKeyValue`).
 */
function compareValue(left: CursorValue, right: CursorValue, direction: "asc" | "desc"): number {
  if (left === right) return 0;
  const order = left < right ? -1 : 1;
  return direction === "desc" ? -order : order;
}

/**
 * A place between the rows of a list, on its key columns: just before the rows whose key starts with `values`
 * (`past` false) or just after all of them (`past` true). The values cover a prefix of the source's index columns.
 */
type Cut = { readonly values: readonly CursorValue[]; readonly past: boolean };

/** Orders two cuts as places in the list: negative when `left` comes first. */
function compareCuts(directions: readonly ("asc" | "desc")[], left: Cut, right: Cut): number {
  const shared = Math.min(left.values.length, right.values.length);
  for (let index = 0; index < shared; index += 1) {
    const order = compareValue(left.values[index]!, right.values[index]!, directions[index]!);
    if (order !== 0) return order;
  }
  if (left.values.length === right.values.length) return Number(left.past) - Number(right.past);
  // The shorter prefix holds every key that extends the longer one: its cut is before or after all of them.
  if (left.values.length < right.values.length) return left.past ? 1 : -1;
  return right.past ? -1 : 1;
}

/** The cut just after the cursor's key, on the source's index columns: each shared value is compared here, not in SQL. */
function cursorCut(columns: readonly KeyColumnSql[], after: readonly CursorValue[]): Cut {
  const values: CursorValue[] = [];
  for (const [index, column] of columns.entries()) {
    const value = after[index]!;
    if ("sql" in column) {
      values.push(value);
      continue;
    }
    const order = compareValue(column.constant, value, column.direction);
    // Every row of the source has this value: they all sort before the cursor's key or all after it.
    if (order !== 0) return { values, past: order < 0 };
  }
  return { values, past: true };
}

/**
 * The SQL of the rows after `cut` (`side` "after") or before it (`side` "before"): one row value when the columns share
 * a direction, so SQLite bounds the index range with it; otherwise the expanded OR form. One column is written as a
 * scalar (`c < ?`): SQLite reads a one-value row `(c) < (?)` as the same scalar comparison, with the same plan
 * (`key-range-bounds.test.ts` holds it for the walk lists, whose cursor was written that way before).
 */
function cutSql(
  columns: readonly { sql: string; direction: "asc" | "desc"; kind: CursorValueKind }[],
  cut: Cut,
  side: "after" | "before",
): { sql: string; parameters: CursorValue[] } {
  const used = columns.slice(0, cut.values.length);
  const operator = (direction: "asc" | "desc", last: boolean) => {
    const later = (direction === "desc") === (side === "after") ? "<" : ">";
    // The last column takes its group in when the cut is on that group's near side.
    const inclusive = last && cut.past === (side === "before");
    return inclusive ? `${later}=` : later;
  };
  const first = used[0]!.direction;
  if (used.every((column) => column.direction === first)) {
    const names = used.map((column) => column.sql).join(", ");
    const marks = used.map(() => "?").join(", ");
    const op = operator(first, true);
    return used.length === 1
      ? { sql: `AND ${names} ${op} ?`, parameters: [...cut.values] }
      : { sql: `AND (${names}) ${op} (${marks})`, parameters: [...cut.values] };
  }
  const terms: string[] = [];
  const parameters: CursorValue[] = [];
  used.forEach((column, index) => {
    const parts = used.slice(0, index).map((earlier) => `${earlier.sql} = ?`);
    parts.push(`${column.sql} ${operator(column.direction, index === used.length - 1)} ?`);
    terms.push(`(${parts.join(" AND ")})`);
    parameters.push(...cut.values.slice(0, index + 1));
  });
  return { sql: `AND (${terms.join(" OR ")})`, parameters };
}

/**
 * The key bounds of one page as SQL: the range on the first column and the rows after the cursor, written as one bound
 * on each side of the index range. The cursor and the range end on the list's near side are both "rows after a place";
 * their intersection is the rows after the later place, so only that one is written (the other is implied). Two
 * conditions on one side would let SQLite bound the index by one of them and test the other on every row it passes.
 */
export function keyBoundsSql(
  columns: readonly [KeyColumnSql, ...KeyColumnSql[]],
  range: KeyRange | undefined,
  after: readonly CursorValue[] | undefined,
): { sql: string; parameters: CursorValue[] } {
  const leading = columns[0];
  if (!("sql" in leading)) throw new Error("A keyset's first column must be a column.");
  // Every value compared below is of its column's kind, where the order in Node.js is SQLite's.
  for (const end of [range?.from, range?.before]) if (end !== undefined) assertKeyValue(end, leading.kind);
  if (after !== undefined && after.length !== columns.length)
    throw new Error("A cursor does not match the key columns.");
  columns.forEach((column, index) => {
    if ("constant" in column) assertKeyValue(column.constant, column.kind);
    if (after !== undefined) assertKeyValue(after[index], column.kind);
  });
  const indexColumns = columns.filter(
    (column): column is { sql: string; direction: "asc" | "desc"; kind: CursorValueKind } => "sql" in column,
  );
  const directions = indexColumns.map((column) => column.direction);
  const descending = leading.direction === "desc";
  const fromCut = range?.from === undefined ? undefined : { values: [range.from], past: false };
  const beforeCut = range?.before === undefined ? undefined : { values: [range.before], past: false };
  // In a newest-first list `before` is where the list starts and `from` where it ends; ascending, the other way round.
  const rangeStart = descending ? beforeCut && { ...beforeCut, past: true } : fromCut;
  const rangeEnd = descending ? fromCut && { ...fromCut, past: true } : beforeCut;
  const resume = after === undefined ? undefined : cursorCut(columns, after);
  const start =
    resume === undefined || rangeStart === undefined
      ? (resume ?? rangeStart)
      : compareCuts(directions, resume, rangeStart) >= 0
        ? resume
        : rangeStart;
  const parts = [
    ...(rangeEnd ? [cutSql(indexColumns, rangeEnd, "before")] : []),
    ...(start ? [cutSql(indexColumns, start, "after")] : []),
  ];
  // The lower value's condition first, as a reader writes a range.
  if (!descending) parts.reverse();
  return { sql: parts.map((part) => part.sql).join(" "), parameters: parts.flatMap((part) => part.parameters) };
}

/** The hash of the query a cursor belongs to: its filter and its range, so neither can be left out of it. */
function queryHash<Row>(spec: KeysetSpec<Row>, query: KeysetQuery, scope: KeysetScope): string {
  return hashFilter(scope.databaseId, spec.name, query.filter, query.range);
}

function encodeFor<Row>(spec: KeysetSpec<Row>, row: Row, query: KeysetQuery, scope: KeysetScope): string {
  return encodeCursor(
    {
      name: spec.name,
      version: spec.version,
      databaseHash: hashDatabase(scope.databaseId),
      filterHash: queryHash(spec, query, scope),
      values: spec.columns.map((column) => column.read(row)),
    },
    kindsOf(spec),
  );
}

/**
 * The scope of `db`'s lists, the database identity read by need. A cursor binds the identity, so it is read when a
 * cursor is first checked (a request that sent one) or written (a page that ended before its list), and a first page
 * that ends the list reads it never. The getter keeps nothing: `readConnectionDatabaseId` reads it at most once per
 * connection (I_id), so a second look in the same call, or in the next one, costs a lookup.
 */
export function keysetScope(db: DatabaseSync): KeysetScope {
  return {
    get databaseId() {
      return readConnectionDatabaseId(db);
    },
  };
}

/** The SQL of one page: the cursor's key condition, the order and the limit with its look-ahead row. @internal test-only: exported for the keyset tests; readers go through `runKeyset` and `runKeysetMerged`. */
export function planKeyset<Row>(
  spec: KeysetSpec<Row>,
  request: KeysetRequest,
  scope: KeysetScope,
): KeysetPlan | KeysetRefusal {
  const limit = clampLimit(spec, request.limit);
  const base = { orderBySql: orderBy(spec), limit, fetchLimit: limit + 1 };
  if (request.cursor === undefined) {
    const bounds = keyBoundsSql(spec.columns, request.range, undefined);
    return { whereSql: bounds.sql, whereParameters: bounds.parameters, ...base };
  }
  const values = readKeysetCursor(spec, request.cursor, request, scope);
  if ("outcome" in values) return values;
  const bounds = keyBoundsSql(spec.columns, request.range, values);
  return { from: values, whereSql: bounds.sql, whereParameters: bounds.parameters, ...base };
}

/**
 * The key values a cursor holds, once it is shown to belong to this list (name and version), this database and this
 * query (filter and range); otherwise the refusal. For a reader that builds its own statement from the position.
 */
export function readKeysetCursor<Row>(
  spec: KeysetSpec<Row>,
  cursor: string,
  query: KeysetQuery,
  scope: KeysetScope,
): readonly CursorValue[] | KeysetRefusal {
  const decoded = decodeCursor(cursor, { name: spec.name, version: spec.version, kinds: kindsOf(spec) });
  if (typeof decoded === "string") return { outcome: "invalid_cursor", reason: decoded };
  if (decoded.databaseHash !== hashDatabase(scope.databaseId))
    return { outcome: "invalid_cursor", reason: "other_database" };
  if (decoded.filterHash !== queryHash(spec, query, scope)) {
    return { outcome: "invalid_cursor", reason: "other_query" };
  }
  return decoded.values;
}

/** One page taken from a list in key order: its rows, and why it ended before the list did (none when the list ended). */
interface TakenPage<Row> {
  readonly items: Row[];
  readonly cut?: "page_limit" | "response_budget";
}

/**
 * Next-fit on a prefix: pulls rows in key order while the page holds fewer than `limit` and, with a budget, while their
 * weights sum to at most its capacity (the first row always goes in, so a page always moves). The row that does not go
 * in is the look-ahead row: it shows that the list goes on. A source that ends leaves no look-ahead row, and the page is
 * the list's last. One pass, O(k) space; the source is closed before it returns, which resets its statement.
 *
 * The rows weighed are W = r_1..r_m, m = min(k_L + 1, L, N): k_L the page by the weights (`weigh`), L the limit, N the
 * rows left. A page the budget cut weighs its look-ahead row (k_L <= L - 1); a page the limit cut reads its look-ahead
 * row and does not weigh it; a list that ends has none. With `exact`, the page by the lower bounds is weighed once more,
 * after the source is closed, and cut to its longest prefix by exact sizes; the rows cut off are the next page's first.
 * The page returned is then a prefix of the k_L, so it can be far shorter than W: what a reader does for each weighed
 * row costs |W| <= L, not the page's k.
 */
function takePage<Row>(source: Iterator<Row>, limit: number, budget?: KeysetBudget<Row>): TakenPage<Row> {
  const page = takeByWeight(source, limit, budget?.capacity ?? Infinity, (row) => budget?.weigh(row) ?? 0);
  if (!budget?.exact || page.items.length === 0) return page;
  const weights = budget.exact(page.items);
  const fits = longestPrefix(weights, budget.capacity);
  return fits < page.items.length ? { items: page.items.slice(0, fits), cut: "response_budget" } : page;
}

function takeByWeight<Row>(
  source: Iterator<Row>,
  limit: number,
  capacity: number,
  weigh: (row: Row) => number,
): TakenPage<Row> {
  const items: Row[] = [];
  let used = 0;
  try {
    for (;;) {
      const next = source.next();
      if (next.done) return { items };
      if (items.length >= limit) return { items, cut: "page_limit" };
      used += weigh(next.value);
      if (used > capacity && items.length > 0) return { items, cut: "response_budget" };
      items.push(next.value);
    }
  } finally {
    source.return?.();
  }
}

/** `max{ j : w1 + ... + wj <= capacity }`, at least 1: the first row always goes in. */
function longestPrefix(weights: readonly number[], capacity: number): number {
  let used = 0;
  for (const [index, weight] of weights.entries()) {
    used += weight;
    if (used > capacity) return Math.max(index, 1);
  }
  return weights.length;
}

/**
 * The page and its completeness: when the page ended before the list did, the cursor of its last row, through
 * `resumeCursor`, so a page that did not move past the position it was asked for throws instead of handing out a loop.
 * @internal test-only: exported for the keyset tests; readers go through `runKeyset` and `runKeysetMerged`.
 */
export function finishKeyset<Row>(
  spec: KeysetSpec<Row>,
  plan: KeysetPlan,
  page: TakenPage<Row>,
  request: KeysetQuery,
  scope: KeysetScope,
): KeysetPage<Row> {
  const { items, cut } = page;
  if (cut === undefined) return { items, completeness: COMPLETE };
  const last = items[items.length - 1];
  if (last === undefined) throw new Error(`A page of ${spec.name} ended before its first row.`);
  return {
    items,
    completeness: { state: "partial", reason: cut, nextCursor: resumeCursor(spec, last, plan.from, request, scope) },
  };
}

/**
 * One page of a list read through one statement, pulled row by row (`takePage`): a page cut by its budget reads the
 * rows it weighed, never `limit` rows to trim afterwards. When the statement reads in key order it returns
 * m + [k_L = L < N] rows (m, k_L, L and N as `takePage` defines them: the rows weighed, and one more when the limit cut
 * the page); a statement that sorts its matches first (the Sessions list by commit) reads the matches left after the
 * cursor, N_i for page i, whatever the page's size: a walk of M matches at k a page sums Σ N_i ≈ M²/(2k).
 */
export function runKeyset<Row>(
  db: DatabaseSync,
  spec: KeysetSpec<Row>,
  request: KeysetRequest<Row>,
  build: (plan: KeysetPlan) => { sql: string; parameters: readonly SQLInputValue[] },
  /** A caller that already holds the scope (`keysetScope`) passes it, so the identity is read at most once per call. */
  knownScope?: KeysetScope,
): KeysetPage<Row> | KeysetRefusal {
  return runKeysetRows(
    db,
    spec,
    request,
    (plan) => {
      const { sql, parameters } = build(plan);
      return db.prepare(sql).iterate(...parameters, plan.fetchLimit) as Iterator<Row>;
    },
    knownScope,
  );
}

/**
 * One page of a list whose rows `rows` yields in key order from the plan's position, for a list no index orders (a
 * frozen list read by its position): the same plan, next-fit page and cursor as `runKeyset`, which reads through it.
 */
export function runKeysetRows<Row>(
  db: DatabaseSync,
  spec: KeysetSpec<Row>,
  request: KeysetRequest<Row>,
  rows: (plan: KeysetPlan) => Iterator<Row>,
  knownScope?: KeysetScope,
  /**
   * For `rows` that test a bounded number of rows: asked when they end before the page is full, the last row examined
   * when the list goes on after it, or undefined. The page then ends as `work_budget` and continues after that row, so
   * it can be short, even empty.
   */
  lastExamined?: () => Row | undefined,
): KeysetPage<Row> | KeysetRefusal {
  const scope = knownScope ?? keysetScope(db);
  const plan = planKeyset(spec, request, scope);
  if ("outcome" in plan) return plan;
  const page = finishKeyset(spec, plan, takePage(rows(plan), plan.limit, request.budget), request, scope);
  if (page.completeness.state !== "complete") return page;
  const last = lastExamined?.();
  if (last === undefined) return page;
  const nextCursor = resumeCursor(spec, last, plan.from, request, scope);
  return { items: page.items, completeness: { state: "partial", reason: "work_budget", nextCursor } };
}

/** Orders two key tuples of `spec` as its ORDER BY does: negative when `left` comes first. */
function compareValues<Row>(
  spec: KeysetSpec<Row>,
  left: readonly CursorValue[],
  right: readonly CursorValue[],
): number {
  for (const [index, column] of spec.columns.entries()) {
    const order = compareValue(left[index]!, right[index]!, column.direction);
    if (order !== 0) return order;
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
 * order and its own statement. The partitions are merged lazily (`mergedInKeyOrder`) and the page is taken from the
 * merge row by row (`takePage`), so a page reads the rows `takePage` takes from the merge (m + [k_L = L < N], as
 * `runKeyset`) and one head row per partition, not the history and not a page per partition.
 */
export function runKeysetMerged<Row, Partition>(
  db: DatabaseSync,
  spec: KeysetSpec<Row>,
  request: KeysetRequest<Row>,
  partitions: readonly Partition[],
  build: (plan: KeysetPlan, partition: Partition) => { sql: string; parameters: readonly SQLInputValue[] },
  knownScope?: KeysetScope,
): KeysetPage<Row> | KeysetRefusal {
  const scope = knownScope ?? keysetScope(db);
  const plan = planKeyset(spec, request, scope);
  if ("outcome" in plan) return plan;
  const sources = partitions.map((partition) => {
    const { sql, parameters } = build(plan, partition);
    return rowsOf<Row>(db, sql, [...parameters, plan.fetchLimit]);
  });
  const merged = mergedInKeyOrder(sources, compareKeys(spec));
  return finishKeyset(spec, plan, takePage(merged, plan.limit, request.budget), request, scope);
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
  query: KeysetQuery,
  scope: KeysetScope,
): string {
  if (from !== undefined && (spec.compare ?? ((a, b) => compareValues(spec, a, b)))(keyOf(spec, row), from) <= 0)
    throw new Error(`A page of ${spec.name} did not move past the position it was asked to resume from.`);
  return encodeFor(spec, row, query, scope);
}

/** @internal test-only: the cursor of the position just after `row`, unchecked */
export function cursorForRow<Row>(spec: KeysetSpec<Row>, row: Row, query: KeysetQuery, scope: KeysetScope): string {
  return encodeFor(spec, row, query, scope);
}
