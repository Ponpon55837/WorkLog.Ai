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

export interface KeysetSpec<Row> {
  readonly name: string;
  readonly version: number;
  readonly columns: readonly [KeysetColumn<Row>, ...KeysetColumn<Row>[]];
  readonly defaultLimit: number;
  readonly maxLimit: number;
}

export type KeysetFilter = Readonly<Record<string, CursorFilterValue>>;

export interface KeysetRequest {
  readonly cursor?: string;
  readonly limit?: number;
  readonly filter: KeysetFilter;
}

export interface KeysetPlan {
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

function clampLimit<Row>(spec: KeysetSpec<Row>, requested: number | undefined): number {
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

/** The SQL of one page: the cursor's key condition, the order and the limit with its look-ahead row. */
export function planKeyset<Row>(
  spec: KeysetSpec<Row>,
  request: KeysetRequest,
  scope: KeysetScope,
): KeysetPlan | KeysetRefusal {
  const limit = clampLimit(spec, request.limit);
  const base = { orderBySql: orderBy(spec), limit, fetchLimit: limit + 1 };
  if (request.cursor === undefined) return { whereSql: "", whereParameters: [], ...base };
  const decoded = decodeCursor(request.cursor, { name: spec.name, version: spec.version, kinds: kindsOf(spec) });
  if (typeof decoded === "string") return { outcome: "invalid_cursor", reason: decoded };
  if (decoded.databaseHash !== hashDatabase(scope.databaseId))
    return { outcome: "invalid_cursor", reason: "other_database" };
  if (decoded.filterHash !== hashFilter(scope.databaseId, spec.name, request.filter)) {
    return { outcome: "invalid_cursor", reason: "other_query" };
  }
  const after = afterSql(spec, decoded.values);
  return { whereSql: after.sql, whereParameters: after.parameters, ...base };
}

/** Cuts the fetched rows to one page and writes the cursor of its last row when the look-ahead row exists. */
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
    completeness: { state: "partial", reason: "page_limit", nextCursor: encodeFor(spec, last, request.filter, scope) },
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

function compareKeys<Row>(spec: KeysetSpec<Row>): (a: Row, b: Row) => number {
  return (a, b) => {
    for (const column of spec.columns) {
      const left = column.read(a);
      const right = column.read(b);
      if (left === right) continue;
      const order = left < right ? -1 : 1;
      return column.direction === "desc" ? -order : order;
    }
    return 0;
  };
}

/**
 * One keyset list read from several partitions (for example one per tracked project), each through its own index in key
 * order. Every partition gives at most a page and its look-ahead row; the merged rows are cut to one page, so the cost
 * follows the page size times the partition count, not the history.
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
  const rows: Row[] = [];
  for (const partition of partitions) {
    const { sql, parameters } = build(plan, partition);
    rows.push(...(db.prepare(sql).all(...parameters, plan.fetchLimit) as Row[]));
  }
  rows.sort(compareKeys(spec));
  return finishKeyset(spec, plan, rows.slice(0, plan.fetchLimit), request, scope);
}

/** The defined option values only, so a filter hashes the same however a caller spelled the absent ones. */
export function keysetFilterOf(options: object, omit: readonly string[] = []): KeysetFilter {
  const filter: Record<string, CursorFilterValue> = {};
  for (const [key, value] of Object.entries(options)) {
    if (value !== undefined && !omit.includes(key)) filter[key] = value as CursorFilterValue;
  }
  return filter;
}

/** @internal test-only until the first Phase 1 call site */
export function cursorForRow<Row>(spec: KeysetSpec<Row>, row: Row, filter: KeysetFilter, scope: KeysetScope): string {
  return encodeFor(spec, row, filter, scope);
}
