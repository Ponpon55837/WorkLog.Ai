/**
 * The one definition of how two copies of a request merge, of what its own child rows prove about it and of which
 * requests of a file an import never carries. Nothing else defines a level.
 *
 *   level(r) = 0 (some local call moves the row on under its id) < {failed, cancelled} < completed
 *   key(r)   = (level, rank, the row's text without the derived columns)        rank = completed_at for a completed
 *              row, else max(requested_at, started_at, completed_at)
 *   merge    = the larger key: a max over a total order, so commutative, associative and idempotent
 *
 * An import carries no request of level 0 and nothing that would be deleted with one: that work goes on where it was
 * started. A review or candidate request that failed is started again under its own id, so it is of level 0. The rank of a
 * completed request is its completion alone: a later read cannot make a completion newer.
 */
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataCounts, ProjectDataRow, ProjectDataTable } from "@work-intelligence/core";
import { projectDataColumnValue, projectDataExportTableColumns } from "@work-intelligence/schema";
import { versionRank } from "./version-rank.js";

export type RequestTable =
  | "metadata_backfill_requests"
  | "agent_review_requests"
  | "outstanding_cleanup_requests"
  | "knowledge_candidate_requests"
  | "report_synthesis_requests";

/**
 * The statuses of level 0, the open ones. The partial indexes in database-schema.ts repeat them as literals, which a test
 * compares.
 */
export const OPEN_STATUSES: Record<RequestTable, readonly string[]> = {
  metadata_backfill_requests: ["pending", "processing"],
  agent_review_requests: ["pending", "processing", "failed"],
  outstanding_cleanup_requests: ["pending", "awaiting_review"],
  knowledge_candidate_requests: ["pending", "processing", "failed"],
  report_synthesis_requests: ["pending", "processing"],
};

/** A table's open statuses as the list of an `IN`. */
export const openStatusSql = (table: RequestTable): string =>
  `(${OPEN_STATUSES[table].map((status) => `'${status}'`).join(", ")})`;

/** Columns computed from child rows: they are not facts of the request, so neither compared nor part of its key. */
export const REQUEST_DERIVED_FIELDS = { knowledge_candidate_requests: ["candidate_count"] } as const;

export function isRequestTable(table: ProjectDataTable): table is RequestTable {
  return Object.hasOwn(OPEN_STATUSES, table);
}

function requestLevel(table: RequestTable, row: ProjectDataRow): 0 | 1 | 2 {
  const status = String(row.status);
  if (status === "completed") return 2;
  return OPEN_STATUSES[table].includes(status) ? 0 : 1;
}

function requestKey(table: RequestTable, row: ProjectDataRow): [number, number, string] {
  const level = requestLevel(table, row);
  const derived: readonly string[] = table === "knowledge_candidate_requests" ? REQUEST_DERIVED_FIELDS[table] : [];
  const rank =
    level === 2 ? Date.parse(String(row.completed_at)) || Number.NEGATIVE_INFINITY : versionRank(table, row)!;
  const text = JSON.stringify(
    projectDataExportTableColumns[table]
      .filter((column) => !derived.includes(column))
      .map((column) => projectDataColumnValue(table, row, column) ?? null),
  );
  return [level, rank, text];
}

/**
 * What the merge makes of a row already here (`local`) and a different copy of it (`theirs`), both as they are stored;
 * `theirs` is never of level 0, since an import carries no open request.
 */
export function mergeOutcome(table: RequestTable, local: ProjectDataRow, theirs: ProjectDataRow): "keep" | "newer" {
  const left = requestKey(table, local);
  const right = requestKey(table, theirs);
  const at = left.findIndex((part, index) => part !== right[index]);
  return at >= 0 && right[at]! > left[at]! ? "newer" : "keep";
}

/**
 * Takes out of a file's rows each request of level 0 and every row declared to be deleted with one (`ON DELETE
 * CASCADE`, read from the schema, through any number of parents). -> how many rows of each table: a function of the
 * file alone. `order` lists parents before their children, so one pass over the rows is enough.
 */
export function dropOpenRequests(
  db: DatabaseSync,
  order: readonly ProjectDataTable[],
  tables: Record<ProjectDataTable, ProjectDataRow[]>,
): ProjectDataCounts {
  const dropped = new Map<string, Set<string>>();
  const counts: ProjectDataCounts = {};
  for (const table of order) {
    const request = isRequestTable(table);
    const parents = request
      ? []
      : (db.prepare(`PRAGMA foreign_key_list(${table})`).all() as Array<Record<string, string>>).filter(
          (key) => key.on_delete === "CASCADE" && key.to === "id" && dropped.has(key.table!),
        );
    if (!request && parents.length === 0) continue;
    const goes = (row: ProjectDataRow) =>
      request
        ? requestLevel(table, row) === 0
        : parents.some((key) => dropped.get(key.table!)!.has(String(row[key.from!])));
    const ids = new Set<string>();
    const kept = tables[table].filter((row) => {
      if (!goes(row)) return true;
      ids.add(String(row.id));
      return false;
    });
    if (ids.size === 0) continue;
    counts[table] = tables[table].length - kept.length;
    dropped.set(table, ids);
    tables[table] = kept;
  }
  return counts;
}

/** A child row that says something about its request: a candidate, a summary, or an item and its conclusion time. */
interface ChildFact {
  concluded: boolean;
  at: string | null;
}

/**
 * `completion(r) = completed_at` the request's own rows prove, or undefined. A candidate or a summary is a result, so
 * one proves that some machine finished. An item of a review or cleanup is an input of the request, so only all of
 * them concluded proves it, and not for a cancelled one (its undecided items can be deleted away).
 *
 * The time is the last child's minus 1 ms: an inferred completion ranks before every real one, which is never earlier
 * than the rows it produced.
 */
function provenCompletion(table: RequestTable, status: unknown, children: readonly ChildFact[]): string | undefined {
  if (status === "completed" || children.length === 0) return undefined;
  if (table === "agent_review_requests" || table === "outstanding_cleanup_requests") {
    if (status === "cancelled" || !children.every((child) => child.concluded)) return undefined;
  }
  let latest = Number.NEGATIVE_INFINITY;
  for (const { at } of children) {
    const time = at === null ? Number.NaN : Date.parse(at);
    if (Number.isFinite(time) && time > latest) latest = time;
  }
  return Number.isFinite(latest) ? new Date(latest - 1).toISOString() : undefined;
}

const textOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** The completions a file's own rows prove, written onto its request rows before they are planned. */
export function completeFileRequests(tables: Record<ProjectDataTable, ProjectDataRow[]>): void {
  const childrenOf = (rows: readonly ProjectDataRow[], fact: (row: ProjectDataRow) => ChildFact) => {
    const map = new Map<string, ChildFact[]>();
    for (const row of rows) {
      const list = map.get(String(row.request_id));
      if (list) list.push(fact(row));
      else map.set(String(row.request_id), [fact(row)]);
    }
    return map;
  };
  const submitted = new Map(
    tables.outstanding_cleanup_submissions.map((row) => [String(row.id), textOrNull(row.created_at)]),
  );
  const product = (row: ProjectDataRow) => ({ concluded: true, at: textOrNull(row.created_at) });
  const children: Partial<Record<RequestTable, Map<string, ChildFact[]>>> = {
    knowledge_candidate_requests: childrenOf(tables.knowledge_candidates, product),
    report_synthesis_requests: childrenOf(tables.report_summaries, product),
    agent_review_requests: childrenOf(tables.agent_review_request_items, (row) => ({
      concluded: (row.outcome ?? null) !== null,
      at: textOrNull(row.decided_at),
    })),
    outstanding_cleanup_requests: childrenOf(tables.outstanding_cleanup_request_items, (row) => ({
      concluded: (row.examined_submission_id ?? null) !== null,
      at: submitted.get(String(row.examined_submission_id)) ?? null,
    })),
  };
  for (const [table, byRequest] of Object.entries(children) as Array<[RequestTable, Map<string, ChildFact[]>]>) {
    tables[table] = tables[table].map((row) => {
      const facts = byRequest.get(String(row.id)) ?? [];
      const completedAt = provenCompletion(table, row.status, facts);
      if (completedAt === undefined) return row;
      const completed: ProjectDataRow = { ...row, status: "completed", completed_at: completedAt };
      if (table !== "outstanding_cleanup_requests") completed.failure_reason = null;
      return completed;
    });
  }
}

/** What an import's new candidates and summaries make of their requests, beyond the planned rows. */
export interface RequestEffect {
  table: "knowledge_candidate_requests" | "report_synthesis_requests";
  id: string;
  /** Set when the request is not completed as planned. */
  completedAt?: string;
  /** The number of candidates the request holds once the plan is written; only for a candidate request. */
  count?: number;
  /** The request's row here, undefined when the plan adds it. */
  stored: ProjectDataRow | undefined;
}

const PRODUCT_TABLES = [
  { table: "knowledge_candidate_requests", children: "knowledge_candidates" },
  { table: "report_synthesis_requests", children: "report_summaries" },
] as const;

/**
 * The requests that gain a result, or are written, by this plan: `rows(t)` are the rows the plan adds or updates.
 * Algorithm: one indexed read of the stored requests and their children, so O(children of the touched requests).
 */
export function planRequestEffects(
  db: DatabaseSync,
  rows: (table: ProjectDataTable) => readonly ProjectDataRow[],
): RequestEffect[] {
  const effects: RequestEffect[] = [];
  for (const { table, children } of PRODUCT_TABLES) {
    const planned = new Map(rows(table).map((row) => [String(row.id), row]));
    const childRows = rows(children);
    const ids = JSON.stringify([...new Set([...childRows.map((row) => String(row.request_id)), ...planned.keys()])]);
    const stored = new Map(
      (
        db
          .prepare(
            `SELECT ${projectDataExportTableColumns[table].join(", ")} FROM ${table}
             WHERE id IN (SELECT value FROM json_each(?))`,
          )
          .all(ids) as ProjectDataRow[]
      ).map((row) => [String(row.id), row]),
    );
    const times = new Map<string, Map<string, string | null>>();
    const hold = (requestId: unknown, id: unknown, at: unknown) => {
      const list = times.get(String(requestId)) ?? new Map<string, string | null>();
      times.set(String(requestId), list.set(String(id), textOrNull(at)));
    };
    for (const child of db
      .prepare(
        `SELECT id, request_id, created_at FROM ${children}
         WHERE request_id IN (SELECT value FROM json_each(?))`,
      )
      .all(ids) as ProjectDataRow[]) {
      hold(child.request_id, child.id, child.created_at);
    }
    for (const child of childRows) hold(child.request_id, child.id, child.created_at);
    for (const id of JSON.parse(ids) as string[]) {
      const row = planned.get(id) ?? stored.get(id);
      if (!row) continue;
      const facts = [...(times.get(id)?.values() ?? [])].map((at) => ({ concluded: true, at }));
      const completedAt = provenCompletion(table, row.status, facts);
      // An update never writes a derived column, so what stays is the count stored here; an add writes the file's.
      const current = stored.get(id) ?? row;
      const count =
        table === "knowledge_candidate_requests" && current.candidate_count !== facts.length ? facts.length : undefined;
      if (completedAt === undefined && count === undefined) continue;
      effects.push({
        table,
        id,
        ...(completedAt === undefined ? {} : { completedAt }),
        ...(count === undefined ? {} : { count }),
        stored: stored.get(id),
      });
    }
  }
  // By code units, not by locale: the order is part of the plan digest.
  return effects.sort((left, right) => {
    const [a, b] = [`${left.table} ${left.id}`, `${right.table} ${right.id}`];
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/** Written after every planned row, in the import's transaction. */
export function applyRequestEffects(db: DatabaseSync, effects: readonly RequestEffect[]): void {
  for (const { table, id, completedAt, count } of effects) {
    if (completedAt !== undefined) {
      db.prepare(`UPDATE ${table} SET status = 'completed', completed_at = ?, failure_reason = NULL WHERE id = ?`).run(
        completedAt,
        id,
      );
    }
    if (count !== undefined) db.prepare(`UPDATE ${table} SET candidate_count = ? WHERE id = ?`).run(count, id);
  }
}
