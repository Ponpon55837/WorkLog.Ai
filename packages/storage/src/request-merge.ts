/**
 * The one definition of how two copies of a request merge, of what its own child rows prove about it and of which
 * requests of a file an import never carries. Nothing else defines a level.
 *
 *   level(r) = its status's in `REQUEST_STATUS_LEVELS`: 0 (some local call moves the row on under its id) < 1 < 2
 *   key(r)   = (level, rank, the row's text without the derived columns)        rank = completed_at for a completed
 *              row, else max(requested_at, started_at, completed_at)
 *   merge    = the larger key: a max over a total order, so commutative, associative and idempotent
 *
 * An import carries no request of level 0 and nothing that would be deleted with one: that work goes on where it was
 * started. A review or candidate request that failed is started again under its own id, so it is of level 0. The rank of a
 * completed request is its completion alone: a later read cannot make a completion newer.
 */
import type { DatabaseSync } from "node:sqlite";
import {
  requestStatusLevel,
  type ProjectDataCounts,
  type ProjectDataRow,
  type ProjectDataTable,
  type RequestStatusLevel,
  type RequestTable,
} from "@work-intelligence/core";
import { projectDataColumnValue, projectDataExportTableColumns } from "@work-intelligence/schema";
import { OPEN_STATUSES } from "./request-statuses.js";
import { versionRank } from "./version-rank.js";

/** Columns computed from child rows: they are not facts of the request, so neither compared nor part of its key. */
export const REQUEST_DERIVED_FIELDS = { knowledge_candidate_requests: ["candidate_count"] } as const;

export function isRequestTable(table: ProjectDataTable): table is RequestTable {
  return Object.hasOwn(OPEN_STATUSES, table);
}

/** A stored or parsed row holds only statuses of its table (CHECK, schema). */
function requestLevel(table: RequestTable, row: ProjectDataRow): RequestStatusLevel {
  return requestStatusLevel(table, String(row.status))!;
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

const productFact = (row: ProjectDataRow): ChildFact => ({ concluded: true, at: textOrNull(row.created_at) });

/** The child rows that say something about a request: where they are, the columns that say it and what they say. */
const FACT_ROWS = {
  knowledge_candidate_requests: {
    children: "knowledge_candidates",
    columns: ["id", "request_id", "created_at"],
    fact: productFact,
  },
  report_synthesis_requests: {
    children: "report_summaries",
    columns: ["id", "request_id", "created_at"],
    fact: productFact,
  },
  agent_review_requests: {
    children: "agent_review_request_items",
    columns: ["id", "request_id", "outcome", "decided_at"],
    fact: (row) => ({ concluded: (row.outcome ?? null) !== null, at: textOrNull(row.decided_at) }),
  },
  outstanding_cleanup_requests: {
    children: "outstanding_cleanup_request_items",
    columns: ["id", "request_id", "examined_submission_id"],
    // An item names the submission that concluded it, whose time is the conclusion's.
    fact: (row, submittedAt) => ({
      concluded: (row.examined_submission_id ?? null) !== null,
      at: submittedAt.get(String(row.examined_submission_id)) ?? null,
    }),
  },
} as const satisfies Partial<
  Record<
    RequestTable,
    {
      children: ProjectDataTable;
      columns: readonly string[];
      fact: (row: ProjectDataRow, submittedAt: ReadonlyMap<string, string | null>) => ChildFact;
    }
  >
>;
type FactTable = keyof typeof FACT_ROWS;

const byId = (rows: readonly ProjectDataRow[]) => new Map(rows.map((row) => [String(row.id), row]));

const submissionTimes = (submissions: readonly ProjectDataRow[]) =>
  new Map(submissions.map((row) => [String(row.id), textOrNull(row.created_at)]));

function factsByRequest(
  table: FactTable,
  children: Iterable<ProjectDataRow>,
  submittedAt: ReadonlyMap<string, string | null>,
): Map<string, ChildFact[]> {
  const facts = new Map<string, ChildFact[]>();
  for (const row of children) {
    const requestId = String(row.request_id);
    const fact = FACT_ROWS[table].fact(row, submittedAt);
    const list = facts.get(requestId);
    if (list) list.push(fact);
    else facts.set(requestId, [fact]);
  }
  return facts;
}

/** What a completion writes. */
function completedColumns(table: FactTable, completedAt: string): Record<string, string | null> {
  const columns: readonly string[] = projectDataExportTableColumns[table];
  return {
    status: "completed",
    completed_at: completedAt,
    ...(columns.includes("failure_reason") ? { failure_reason: null } : {}),
  };
}

/** The completions a file's own rows prove, written onto its request rows before they are planned. */
export function completeFileRequests(tables: Record<ProjectDataTable, ProjectDataRow[]>): void {
  const submittedAt = submissionTimes(tables.outstanding_cleanup_submissions);
  for (const table of Object.keys(FACT_ROWS) as FactTable[]) {
    const facts = factsByRequest(table, tables[FACT_ROWS[table].children], submittedAt);
    tables[table] = tables[table].map((row) => {
      const completedAt = provenCompletion(table, row.status, facts.get(String(row.id)) ?? []);
      return completedAt === undefined ? row : { ...row, ...completedColumns(table, completedAt) };
    });
  }
}

/** The tables whose requests an import can settle. */
export const SETTLED_TABLES = ["knowledge_candidate_requests", "report_synthesis_requests"] as const;

/** What an import's new child rows make of their requests, beyond the planned rows. */
export interface RequestEffect {
  table: (typeof SETTLED_TABLES)[number];
  id: string;
  /** Set when the request is not completed as planned. */
  completedAt?: string;
  /** The number of candidates the request holds once the plan is written; only for a candidate request. */
  count?: number;
  /** The request's row here, undefined when the plan adds it. */
  stored: ProjectDataRow | undefined;
}

type PlannedRows = (table: ProjectDataTable) => readonly ProjectDataRow[];

/** The columns read are named in this module or by the schema, never by a file. */
function storedRows(
  db: DatabaseSync,
  table: ProjectDataTable,
  columns: readonly string[],
  key: "id" | "request_id",
  ids: readonly string[],
): ProjectDataRow[] {
  return db
    .prepare(`SELECT ${columns.join(", ")} FROM ${table} WHERE ${key} IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(ids)) as ProjectDataRow[];
}

function requestEffect(
  table: RequestEffect["table"],
  row: ProjectDataRow,
  stored: ProjectDataRow | undefined,
  facts: readonly ChildFact[],
): RequestEffect[] {
  const completedAt = provenCompletion(table, row.status, facts);
  // An update never writes a derived column, so what stays is the count stored here; an add writes the file's.
  const counted = table === "knowledge_candidate_requests" && (stored ?? row).candidate_count !== facts.length;
  if (completedAt === undefined && !counted) return [];
  return [
    {
      table,
      id: String(row.id),
      ...(completedAt === undefined ? {} : { completedAt }),
      ...(counted ? { count: facts.length } : {}),
      stored,
    },
  ];
}

/** The effects on one table's requests: those the plan writes and those it writes a child row of. */
function tableEffects(db: DatabaseSync, table: RequestEffect["table"], rows: PlannedRows): RequestEffect[] {
  const { children, columns } = FACT_ROWS[table];
  const planned = byId(rows(table));
  const plannedChildren = rows(children);
  const ids = [...new Set([...plannedChildren.map((row) => String(row.request_id)), ...planned.keys()])];
  const stored = byId(storedRows(db, table, projectDataExportTableColumns[table], "id", ids));
  // The planned copy of a child row stands over the stored one.
  const childRows = byId([...storedRows(db, children, columns, "request_id", ids), ...plannedChildren]);
  const facts = factsByRequest(table, childRows.values(), new Map());
  return ids.flatMap((id) => {
    const row = planned.get(id) ?? stored.get(id);
    return row ? requestEffect(table, row, stored.get(id), facts.get(id) ?? []) : [];
  });
}

/**
 * The requests that gain a result, or are written, by this plan: `rows(t)` are the rows the plan adds or updates.
 * Algorithm: one indexed read of the stored requests and their children, so O(children of the touched requests).
 */
export function planRequestEffects(db: DatabaseSync, rows: PlannedRows): RequestEffect[] {
  // By code units, not by locale: the order is part of the plan digest.
  return SETTLED_TABLES.flatMap((table) => tableEffects(db, table, rows)).sort((left, right) => {
    const [a, b] = [`${left.table} ${left.id}`, `${right.table} ${right.id}`];
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/** Written after every planned row, in the import's transaction. */
export function applyRequestEffects(db: DatabaseSync, effects: readonly RequestEffect[]): void {
  for (const { table, id, completedAt, count } of effects) {
    const written = {
      ...(completedAt === undefined ? {} : completedColumns(table, completedAt)),
      ...(count === undefined ? {} : { candidate_count: count }),
    };
    const sets = Object.keys(written).map((column) => `${column} = ?`);
    db.prepare(`UPDATE ${table} SET ${sets.join(", ")} WHERE id = ?`).run(...Object.values(written), id);
  }
}
