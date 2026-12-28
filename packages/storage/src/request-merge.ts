/**
 * The one definition of how two copies of a request, or of a row it owns, merge, of what a file's request is on this
 * computer and of what the child rows of a request prove about it. Nothing else defines a level.
 *
 *   level(r)  = its status's in `REQUEST_STATUS_LEVELS`: -1 (elsewhere) < 0 (workable here) < 1 (ended) < 2 (completed)
 *   pi(r)     = the file's r as this computer holds it: workable becomes elsewhere, and its key becomes its own id
 *   key(r)    = (level, rank, text)                    rank = completed_at for a completed one, else its version rank
 *   key(c)    = (rank, level of its request, text)     c = a review item, cleanup item or cleanup proposal
 *   merge     = max(local, pi(file)) by key: a total order, so commutative, associative and idempotent
 *
 * `text` leaves out what each computer has for itself. The level in key(c) keeps a hash as the computer the request is
 * workable on spells it. The rank of a completed request is its completion alone: a later read cannot make it newer.
 */
import type { DatabaseSync } from "node:sqlite";
import {
  isWorkableStatus,
  requestStatuses,
  requestStatusLevel,
  type ProjectDataRow,
  type ProjectDataTable,
  type RequestStatusLevel,
  type RequestTable,
} from "@work-intelligence/core";
import { projectDataColumnValue, projectDataExportTableColumns } from "@work-intelligence/schema";
import { importedForm } from "./project-data-stored-lists.js";
import { OPEN_STATUSES } from "./request-statuses.js";
import { versionRank } from "./version-rank.js";

/** Columns each computer has for itself, a count of child rows or the key a request was made under: never compared. */
export const REQUEST_DERIVED_FIELDS = {
  knowledge_candidate_requests: ["candidate_count"],
  agent_review_requests: ["idempotency_key"],
  outstanding_cleanup_requests: ["idempotency_key"],
} as const;

/** The rows of a request that change after they are made, with the request table and the columns an import assigns. */
export const MERGED_CHILDREN = {
  agent_review_request_items: { requests: "agent_review_requests", reassigned: ["decision_sequence"] },
  outstanding_cleanup_request_items: { requests: "outstanding_cleanup_requests", reassigned: [] },
  outstanding_cleanup_proposals: { requests: "outstanding_cleanup_requests", reassigned: [] },
} as const satisfies Partial<Record<ProjectDataTable, { requests: RequestTable; reassigned: readonly string[] }>>;

export function isRequestTable(table: ProjectDataTable): table is RequestTable {
  return Object.hasOwn(OPEN_STATUSES, table);
}

/** A stored or parsed row holds only statuses of its table (CHECK, schema). */
function requestLevel(table: RequestTable, row: ProjectDataRow): RequestStatusLevel {
  return requestStatusLevel(table, String(row.status))!;
}

const byId = (rows: readonly ProjectDataRow[]) => new Map(rows.map((row) => [String(row.id), row]));

type MergeKey = [number, number, string];

const isMergedChild = (table: ProjectDataTable): table is keyof typeof MERGED_CHILDREN =>
  Object.hasOwn(MERGED_CHILDREN, table);

const localColumns = (table: RequestTable): readonly string[] =>
  Object.hasOwn(REQUEST_DERIVED_FIELDS, table)
    ? REQUEST_DERIVED_FIELDS[table as keyof typeof REQUEST_DERIVED_FIELDS]
    : [];

function rowText(table: ProjectDataTable, row: ProjectDataRow, without: readonly string[]): string {
  return JSON.stringify(
    projectDataExportTableColumns[table]
      .filter((column) => !without.includes(column))
      .map((column) => projectDataColumnValue(table, row, column) ?? null),
  );
}

function requestKey(table: RequestTable, row: ProjectDataRow): MergeKey {
  const level = requestLevel(table, row);
  const rank =
    level === 2 ? Date.parse(String(row.completed_at)) || Number.NEGATIVE_INFINITY : versionRank(table, row)!;
  return [level, rank, rowText(table, row, localColumns(table))];
}

export type RequestMerge = (
  table: ProjectDataTable,
  current: ProjectDataRow,
  theirs: ProjectDataRow,
) => "keep" | "newer" | undefined;

/** Whether the file's copy has the larger key. */
function largerCopy(local: MergeKey, theirs: MergeKey): "keep" | "newer" {
  const at = local.findIndex((part, index) => part !== theirs[index]);
  return at >= 0 && theirs[at]! > local[at]! ? "newer" : "keep";
}

/**
 * What an import makes of a row already here (`current`) and the file's different copy of it (`theirs`, projected);
 * undefined for a table that is not merged by key. A child row reads the level of its request on each side: `stored`
 * are the requests here, `file` those of the file. O(columns) per row after one pass of the file's.
 */
export function requestMerge(
  stored: Record<RequestTable, ReadonlyMap<string, ProjectDataRow>>,
  file: Record<RequestTable, readonly ProjectDataRow[]>,
): RequestMerge {
  const inFile = new Map<RequestTable, Map<string, ProjectDataRow>>();
  const fileRequest = (requests: RequestTable, id: string) => {
    if (!inFile.has(requests)) inFile.set(requests, byId(file[requests]));
    return inFile.get(requests)!.get(id);
  };
  return (table, current, theirs) => {
    if (!isRequestTable(table) && !isMergedChild(table)) return undefined;
    const local = importedForm(table, current).row;
    if (isRequestTable(table)) return largerCopy(requestKey(table, local), requestKey(table, theirs));
    const { requests, reassigned } = MERGED_CHILDREN[table];
    const key = (row: ProjectDataRow, request: ProjectDataRow | undefined): MergeKey => [
      versionRank(table, row)!,
      request ? requestLevel(requests, request) : -1,
      rowText(table, row, reassigned),
    ];
    const id = String(local.request_id);
    return largerCopy(key(local, stored[requests].get(id)), key(theirs, fileRequest(requests, id)));
  };
}

/** `pi`: undefined for an open request of a table that has no status for work elsewhere. */
function requestFromFile(table: RequestTable, row: ProjectDataRow): ProjectDataRow | undefined {
  const own = localColumns(table).includes("idempotency_key") ? { ...row, idempotency_key: row.id! } : row;
  if (!isWorkableStatus(table, String(row.status))) return own;
  const [elsewhere] = requestStatuses(table, (level) => level === -1);
  return elsewhere === undefined ? undefined : { ...own, status: elsewhere };
}

/**
 * Applies `pi` to every request of a file. A report or backfill request still open is left out: a project's file never
 * holds one, no other row of a file is deleted with it, and what cites it is planned without the citation.
 */
export function projectFileRequests(tables: Record<RequestTable, ProjectDataRow[]>): void {
  for (const table of Object.keys(OPEN_STATUSES) as RequestTable[]) {
    tables[table] = tables[table].map((row) => requestFromFile(table, row)).filter((row) => row !== undefined);
  }
}

/** A child row that says something about its request: a candidate, a summary, or an item and its conclusion time. */
interface ChildFact {
  concluded: boolean;
  at: string | null;
}

/**
 * `completion(r) = completed_at` the request's own rows prove, or undefined. A candidate or a summary is a result, so
 * one proves that some machine finished. An item of a review or cleanup is an input of the request, so only all of
 * them concluded proves it, and only for a workable one: an ended one may have lost its undecided items to a deletion,
 * and one elsewhere is completed there.
 *
 * The time is the last child's minus 1 ms: an inferred completion ranks before every real one, which is never earlier
 * than the rows it produced.
 */
function provenCompletion(table: RequestTable, status: unknown, children: readonly ChildFact[]): string | undefined {
  if (status === "completed" || children.length === 0) return undefined;
  if (table === "agent_review_requests" || table === "outstanding_cleanup_requests") {
    if (!isWorkableStatus(table, String(status)) || !children.every((child) => child.concluded)) return undefined;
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
/** The tables whose requests an import can settle. */
export const FACT_TABLES = Object.keys(FACT_ROWS) as FactTable[];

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
  for (const table of FACT_TABLES) {
    const facts = factsByRequest(table, tables[FACT_ROWS[table].children], submittedAt);
    tables[table] = tables[table].map((row) => {
      const completedAt = provenCompletion(table, row.status, facts.get(String(row.id)) ?? []);
      return completedAt === undefined ? row : { ...row, ...completedColumns(table, completedAt) };
    });
  }
}

/** What an import's new child rows make of their requests, beyond the planned rows. */
export interface RequestEffect {
  table: FactTable;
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
  table: FactTable,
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
function tableEffects(db: DatabaseSync, table: FactTable, rows: PlannedRows): RequestEffect[] {
  const { children, columns } = FACT_ROWS[table];
  const planned = byId(rows(table));
  const plannedChildren = rows(children);
  const ids = [...new Set([...plannedChildren.map((row) => String(row.request_id)), ...planned.keys()])];
  const stored = byId(storedRows(db, table, projectDataExportTableColumns[table], "id", ids));
  // The planned copy of a child row stands over the stored one.
  const childRows = byId([...storedRows(db, children, columns, "request_id", ids), ...plannedChildren]);
  const submittedAt =
    table === "outstanding_cleanup_requests"
      ? submissionTimes([
          ...storedRows(db, "outstanding_cleanup_submissions", ["id", "created_at"], "request_id", ids),
          ...rows("outstanding_cleanup_submissions"),
        ])
      : new Map<string, string | null>();
  const facts = factsByRequest(table, childRows.values(), submittedAt);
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
  return FACT_TABLES.flatMap((table) => tableEffects(db, table, rows)).sort((left, right) => {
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
