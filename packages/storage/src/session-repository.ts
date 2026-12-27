import type { DatabaseSync } from "node:sqlite";
import type {
  AdjacentSessionsResult,
  AnswerBudget,
  PageInfo,
  SessionCursorListResult,
  SessionListFrame,
  SessionListResult,
  SessionVoidedFilter,
  WorkSessionRecord,
  SessionVerificationFilter,
} from "@work-intelligence/core";
import { REPORT_SOURCES_PAGE_LIMIT } from "@work-intelligence/schema";
import {
  combineCompleteness,
  KEYSET_CURSOR_SHAPES,
  type Completeness,
  type PolicyStatus,
  parseListSearchTerms,
  type CalendarRange,
  type ClosedCalendarRange,
} from "@work-intelligence/core";
import {
  listSearchOverBoundWarning,
  SESSION_SEARCH_ROW_BYTES,
  runListSearchScan,
  widestOverBoundWarning,
} from "./list-search-scan.js";
import { throughIndex } from "./database-schema.js";
import { parseJson } from "./session-record-codecs.js";
import { instantClauses, intersectInstants, rangeClauses, rangeFilterValue } from "./query/calendar-range.js";
import { readConnectionDatabaseId } from "./data-revision-cache.js";
import {
  keyBoundsSql,
  keysetFilterOf,
  runKeyset,
  runKeysetRows,
  type KeysetFilter,
  type KeysetPlan,
  type KeysetSpec,
} from "./query/keyset.js";
import { refusal } from "./policy-helper.js";
import type { SessionTextMatches } from "./session-text-matches.js";
import { withWords } from "./session-text-predicate.js";
import { sessionTextMatches } from "./session-text-search.js";
import { readFinalizeCell, type StoredCall } from "./finalize-log-entry.js";
import { sessionRevision } from "./session-text-writes.js";
import {
  byIdList,
  idListJson,
  perProject,
  perTrackedProject,
  PROJECT_COLUMN_SQL,
  PROJECT_NAME_SQL,
  SESSION_BY_KEY,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";
import { distinctAgentClients } from "./query/loose-index-scan.js";
import { SESSIONS_BY_COMPLETED, type SessionKeyRow } from "./query/keyset-specs.js";
import { windowHit } from "./query/scan-window.js";
import { SESSION_VERIFICATION_SQL } from "./query/validity.js";
import { storedCallerNames } from "./secret-redaction.js";

type RequestSourceRow = SessionRow & { position: number };

/**
 * A report synthesis request's saved sources, by position in the saved list: fixed at the request's creation, so a
 * source that stays eligible is listed exactly once. The largest page is the Agent's (L, `REPORT_SOURCES_PAGE_LIMIT`).
 */
const REPORT_REQUEST_SOURCES: KeysetSpec<RequestSourceRow> = {
  ...KEYSET_CURSOR_SHAPES.reportRequestSources,
  class: "walk",
  columns: [{ sql: "position", direction: "asc", kind: "integer", read: (row) => row.position }],
  defaultLimit: 24,
  maxLimit: REPORT_SOURCES_PAGE_LIMIT,
};

export type SessionRow = {
  id: string;
  /** The local write stamp (migration 67); present where the row was read with `s.*`. */
  change_seq?: number;
  project_id: string;
  project_name: string | null;
  external_session_id: string | null;
  idempotency_key: string;
  title: string;
  summary: string;
  work_summary_json: string | null;
  status: "finalized";
  execution_status: "completed";
  completed_at: string;
  created_at: string;
  commit_sha: string | null;
  git_branch: string | null;
  /** Where `commit_sha` and `git_branch` were observed (migration 68): NULL, `main` or `linked:<name>`. */
  checkout?: string | null;
  changed_files_json: string;
  changed_files_confirmed?: number;
  redaction_count?: number;
  changed_files_provenance_json: string;
  changed_file_changes_json: string | null;
  verification_json: string | null;
  voided_at: string | null;
  void_reason: string | null;
  started_at?: string | null;
  updated_at?: string | null;
  agent_client?: string | null;
  agent_model?: string | null;
};

/** The Session columns a row maps (`SessionRow`), named so that a column added later does not widen any read of a Session. */
const SESSION_COLUMNS = [
  "id",
  "project_id",
  "external_session_id",
  "idempotency_key",
  "title",
  "summary",
  "work_summary_json",
  "status",
  "execution_status",
  "completed_at",
  "created_at",
  "commit_sha",
  "git_branch",
  "checkout",
  "changed_files_json",
  "changed_files_provenance_json",
  "changed_file_changes_json",
  "verification_json",
  "voided_at",
  "void_reason",
  "started_at",
  "updated_at",
  "changed_files_confirmed",
  "redaction_count",
  "agent_client",
  "agent_model",
] as const satisfies readonly (keyof SessionRow)[];

/**
 * The select list of a Session read (`SessionRow` less the project's name): the columns the mapper uses, plus the
 * reader's own key where it pages by one (`sessionColumns("s", ["walk_seq"])`). Every read of Sessions names its
 * columns, so none of them carries a column it does not use.
 */
export function sessionColumns(alias: string, key: readonly string[] = []): string {
  return [...SESSION_COLUMNS, ...key].map((column) => `${alias}.${column}`).join(", ");
}

/** The columns of a list row by cursor: the mapper's and the unique tail of the list key. */
const SESSION_LIST_COLUMNS = sessionColumns("s", ["walk_seq"]);

export type SessionListOptions = {
  projectId?: string;
  agentClient?: string;
  query?: string;
  /** Completed within these days. */
  completedIn?: CalendarRange;
  limit?: number;
  page?: number;
  pageSize?: number;
  trackedOnly?: boolean;
  voided?: SessionVoidedFilter;
  commitSha?: string;
  /** Started within these days. */
  startedIn?: CalendarRange;
  /** Completed after the last day of this range. */
  completedAfter?: ClosedCalendarRange;
  /** Completed before the first day of this range. */
  completedBefore?: ClosedCalendarRange;
  /** Changed within these days, more than a minute after finalize. */
  updatedIn?: CalendarRange;
  inProgress?: "exclude" | "only";
  verification?: SessionVerificationFilter;
};

/** A Sessions list as a caller asks for it: calendar dates of one zone, resolved by the store into `completedIn`. */
export type SessionListQuery = Omit<
  SessionListOptions,
  "completedIn" | "startedIn" | "completedAfter" | "completedBefore" | "updatedIn"
> & {
  from?: string;
  to?: string;
  /** IANA zone of `from` and `to`; without it, the server's zone. */
  timeZone?: string;
};

/** The row is not in progress; `row` qualifies its column (`s.`, or nothing in an `UPDATE` of the table itself). */
export function sessionNotInProgressSql(row: string): string {
  return `COALESCE(CASE WHEN json_valid(${row}verification_json)
  THEN json_extract(${row}verification_json, '$.status') END, '') <> 'in_progress'`;
}

export const SESSION_NOT_IN_PROGRESS_SQL = sessionNotInProgressSql("s.");

/**
 * The Sessions of a commit prefix, as the driving table: a range read of `idx_sessions_commit_sha`, and a second one for
 * upper-case shas stored by an older build or an import, then each Session by its primary key. Each step names its
 * index and the loop order is fixed (`CROSS JOIN`): as a filter (`s.rowid IN (...)`) the planner chose between the
 * rowid list and the table's other indexes.
 * Its parameters come first in every statement that reads it (`buildFilter`).
 */
function commitSource(commitSha: string): { from: string; parameters: string[] } {
  const prefixes = [...new Set([commitSha, commitSha.toUpperCase()])];
  const range = `SELECT c.id FROM ${throughIndex("idx_sessions_commit_sha", "c")} WHERE c.commit_sha >= ? AND c.commit_sha < ?`;
  return {
    from: `(${prefixes.map(() => range).join(" UNION ALL ")}) hit CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = hit.id`,
    parameters: prefixes.flatMap((prefix) => [
      prefix,
      prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1),
    ]),
  };
}

/**
 * Sessions of every project in display order are read through the completion index, named so that the planner cannot
 * take the project-first index and sort, which reads every Session before the LIMIT applies. One project's live
 * Sessions are read through its live-Session index: a date range also fits the project's completion index, and the
 * name leaves one of the two (docs/architecture.md, "資料庫沒有規劃器統計"). A commit prefix
 * names its rows by rowid, which drive.
 */
function displaySource(options: Pick<SessionListOptions, "projectId" | "commitSha" | "voided">): string {
  if (options.commitSha) return commitSource(options.commitSha).from;
  if (!options.projectId) return throughIndex("idx_sessions_completed", "s");
  return (options.voided ?? "exclude") === "exclude"
    ? throughIndex("idx_sessions_project_voided_completed", "s")
    : throughIndex("idx_sessions_project_completed_walk", "s");
}

/**
 * What a count or a distinct read walks, and how it checks the project is tracked. A commit prefix names a few rows,
 * which drive; one project is a seek of its index (the project was checked once, `buildFilter`); across projects
 * (tracked or all), the project ids come first and each one's Sessions are a seek (`perTrackedProject`, `perProject`):
 * a seek skips each project's voided Sessions and reaches a date range by its completion key, where walking the
 * Sessions scanned every index entry. Sessions are read through the (project, voided, completed) index, and by Agent
 * through the (agent, project, voided) index: several indexes start with the project, and the name leaves one of
 * them, where the planner chose among them or a scan (docs/architecture.md, "資料庫沒有規劃器統計").
 */
function countSource(
  options: Pick<SessionListOptions, "projectId" | "commitSha" | "voided" | "agentClient" | "trackedOnly">,
): {
  from: string;
  tracked: TrackedCheck;
} {
  if (options.commitSha) return { from: commitSource(options.commitSha).from, tracked: "row" };
  const index = options.agentClient ? "idx_sessions_agent_client_project" : "idx_sessions_project_voided_completed";
  if (options.projectId) return { from: throughIndex(index, "s"), tracked: "row" };
  if (!options.trackedOnly) return { from: perProject(index, "s"), tracked: "row" };
  return { from: perTrackedProject(index, "s"), tracked: "projects-driven" };
}

/**
 * How a statement checks that a Session's project is tracked: `row` against the tracked projects read once
 * (`TRACKED_PROJECT_SQL`), in a statement with no project join; `projects-driven` by a walk that starts from the
 * tracked projects (`perTrackedProject`), which needs no check of its own.
 */
type TrackedCheck = "row" | "projects-driven";

function whereOf(clauses: readonly string[]): string {
  return clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
}

type SessionMapper = (row: SessionRow) => WorkSessionRecord;
type PageInfoBuilder = (
  pageValue: number | undefined,
  pageSizeValue: number | undefined,
  total: number,
  maxPageSize?: number,
) => PageInfo;

const RANGE_FILTERS = ["completedIn", "startedIn", "completedAfter", "completedBefore", "updatedIn"] as const;

/** The zone the date filters were read in, echoed only when the list had one. */
function zoneEcho(options: SessionListOptions): { timeZone?: string } {
  const range = RANGE_FILTERS.map((key) => options[key]).find((value) => value !== undefined);
  return range ? { timeZone: range.timeZone } : {};
}

/** A row of the list by cursor: the record's columns and its key. */
type ListedSessionRow = SessionRow & SessionKeyRow;

/** The window of a text search's per-record size cap, which a page by cursor names when it skipped a record. */
const SESSION_SEARCH_ROW_BYTES_ID = "sessions.searchRowBytes";

/** The completion filters, which a list by cursor states as its keyset range (`KeysetQuery.range`), not in its filter. */
const COMPLETION_FILTERS = ["completedIn", "completedAfter", "completedBefore"] as const;

/** The cursor filter of a list: its options, each range as the instants it reads, without the options in `omit`. */
export function sessionListFilter(options: object, omit: readonly string[] = []): KeysetFilter {
  const ranges = options as Partial<Record<(typeof RANGE_FILTERS)[number], CalendarRange>>;
  return keysetFilterOf(
    {
      ...options,
      ...Object.fromEntries(RANGE_FILTERS.map((key) => [key, rangeFilterValue(ranges[key])])),
    },
    omit,
  );
}

/** What a list's options say about a Session's row, and the words left to find in its text. */
interface SessionRowFilter {
  readonly clauses: readonly string[];
  readonly parameters: ReadonlyArray<string | number | null>;
  readonly terms: readonly string[];
  readonly warnings: string[];
  readonly completed: { readonly from?: string; readonly before?: string };
  /** The project names the filter had to read (`readProjectNames` adds to it). */
  readonly names: Map<string, string | null>;
}

/** The options `session_texts` has the columns for, with the ones that filter nothing. */
const SESSION_TEXT_FILTERS: ReadonlySet<string> = new Set([
  "projectId",
  "voided",
  "trackedOnly",
  "completedIn",
  "completedAfter",
  "completedBefore",
  "query",
  "page",
  "pageSize",
  "limit",
] satisfies Array<keyof SessionListOptions>);

function usesOnly(options: SessionListOptions, known: ReadonlySet<string>): boolean {
  return Object.entries(options).every(([key, value]) => value === undefined || known.has(key));
}

export class SessionRepository {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly mapSession: SessionMapper,
    private readonly buildPageInfo: PageInfoBuilder,
  ) {}

  public list(options: SessionListOptions = {}): WorkSessionRecord[] {
    const filter = this.buildFilter(options);
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    if (filter.terms.length > 0) {
      const { value: found } = runListSearchScan(
        this.db,
        1,
        () => [...this.readByIds<SessionRow>(sessionColumns("s"), this.textMatches(options, filter).first(limit))],
        SESSION_SEARCH_ROW_BYTES,
      );
      return this.withProjectNames(found, filter.names).map(this.mapSession);
    }
    // No project join: the Sessions index order serves the ORDER BY, so a newest-first list stops at the limit
    // (`withProjectNames`). ORDER BY ends with the unique walk key.
    const rows = this.db
      .prepare(
        `SELECT ${sessionColumns("s")}
         FROM ${displaySource(options)}
         ${whereOf(filter.clauses)}
         ORDER BY s.completed_at DESC, s.walk_seq DESC
         LIMIT ?`,
      )
      .all(...filter.parameters, limit) as SessionRow[];
    return this.withProjectNames(rows, filter.names).map(this.mapSession);
  }

  /** The WHERE clauses and parameters of a list, for the keyset readers that page the same rows another way. */
  public filterFor(options: SessionListOptions): {
    from: string;
    clauses: readonly string[];
    parameters: ReadonlyArray<string | number | null>;
  } {
    const filter = this.buildFilter(options);
    const { clauses, parameters } = withWords(filter, filter.terms);
    return { from: options.commitSha ? commitSource(options.commitSha).from : "sessions s", clauses, parameters };
  }

  /**
   * The same rows and order as `listPage`, read by keyset: `completeness.nextCursor` continues after the last row, so the
   * cost of a page does not grow with its depth. It is for display order; a walk that must reach every row uses `session-walk`.
   */
  public listByCursor(
    options: Omit<SessionListOptions, "page" | "pageSize" | "limit"> = {},
    request: {
      cursor?: string;
      limit?: number;
      /**
       * The Agent's answer budget: the page is the longest prefix that fits it (`takePage`). `weigh` takes the Session as
       * the list statement read it, without its project's name, and `projectName` to ask for the name: a weight that
       * holds the name calls it, and the project is read then.
       */
      budget?: Omit<AnswerBudget<WorkSessionRecord, Omit<SessionListFrame, "project">>, "weigh"> & {
        weigh(session: Omit<WorkSessionRecord, "projectName">, projectName: () => string | undefined): number;
      };
    } = {},
  ): SessionCursorListResult | { outcome: "invalid_cursor"; reason: string } {
    // The completion bounds go to the keyset plan, which writes them and the cursor as one bound per side and binds
    // them to the cursor as its range.
    const rowFilter = this.buildFilter(options, { completedAs: "range" });
    const { terms, warnings, completed, names } = rowFilter;
    const filter = sessionListFilter(options, COMPLETION_FILTERS);
    // Each row is mapped once, without its project's name: the list statement does not read it. A name is read by need.
    // `weigh` takes the row's record and `projectName` to ask for the name. A weight that holds the name asks
    // (work_list_sessions: a digest has it), and the project is read then, once per project and call (call by need, kept
    // in `names`): d' = |proj(W)| statements a page, W the rows `takePage` weighed (|W| <= L), about 19 VM steps each. The
    // names and the rows of an answer are one snapshot because the caller reads the answer in one read transaction
    // (`Store.listSessionsForAgent`, `getReportSources`, `listSessionsByCursor`, `listSessions`, `listSessionsPage`), not
    // because of the order of the statements. The user chose this for that list over
    // filter and refine (2026-12-17; #659 U1, docs/releases/1.8.0-notes.md). A weight that holds no name does not ask
    // (work_get_report: a source's preview): the names of the page by the lower bounds are read in one statement before
    // `exact` takes its records, 11 + 8d VM steps; with no `exact`, once for the page returned.
    const unnamed = new WeakMap<ListedSessionRow, WorkSessionRecord>();
    const toUnnamed = (row: ListedSessionRow): WorkSessionRecord => {
      const known = unnamed.get(row);
      if (known) return known;
      const record = this.mapSession(row);
      unnamed.set(row, record);
      return record;
    };
    const nameOf = (row: ListedSessionRow): string | undefined => {
      this.readProjectNames([row], names);
      return names.get(row.project_id) ?? undefined;
    };
    /** The records of `rows` with their names: one statement for the names the call does not hold yet. */
    const toRecords = (rows: readonly ListedSessionRow[]): WorkSessionRecord[] => {
      this.readProjectNames(rows, names);
      return rows.map((row) => ({ ...toUnnamed(row), projectName: names.get(row.project_id) ?? undefined }));
    };
    const { budget } = request;
    // F before the rows are read: a search may still add its skipped-records warning and window, so both are reserved.
    const keysetBudget = budget && {
      capacity:
        budget.capacity -
        budget.frame({
          warnings: [...warnings, ...(terms.length > 0 ? [widestOverBoundWarning(SESSION_SEARCH_ROW_BYTES)] : [])],
          windows: terms.length > 0 ? [SESSION_SEARCH_ROW_BYTES_ID] : [],
        }),
      weigh: (row: ListedSessionRow) => budget.weigh(toUnnamed(row), () => nameOf(row)),
      ...(budget.exact ? { exact: (rows: readonly ListedSessionRow[]) => budget.exact!(toRecords(rows)) } : {}),
    };
    const keysetRequest = {
      cursor: request.cursor,
      limit: request.limit,
      filter,
      range: completed,
      ...(keysetBudget ? { budget: keysetBudget } : {}),
    };
    const read = () =>
      runKeysetRows<ListedSessionRow>(this.db, SESSIONS_BY_COMPLETED, keysetRequest, (plan) =>
        this.rowsByCursor(options, rowFilter, plan),
      );
    const { value: page, scan } =
      terms.length > 0
        ? runListSearchScan(this.db, 1, read, SESSION_SEARCH_ROW_BYTES)
        : { value: read(), scan: undefined };
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    const truncated = scan ? listSearchOverBoundWarning(scan) : undefined;
    const allWarnings = [...warnings, ...(truncated ? [truncated] : [])];
    return {
      outcome: "sessions",
      items: toRecords(page.items),
      // A record skipped by the text search's row cap is a match the page cannot show; the cursor still continues.
      completeness:
        scan && scan.overBound > 0
          ? combineCompleteness(page.completeness, [
              windowHit(SESSION_SEARCH_ROW_BYTES_ID, scan.overBound, scan.maxRowBytes, "work_budget"),
            ])
          : page.completeness,
      ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
      ...(scan && scan.overBound > 0 ? { searchSkippedRecords: scan.overBound } : {}),
      ...zoneEcho(options),
    };
  }

  /** The rows of a list by cursor from the plan's position, in key order, up to its look-ahead row. */
  private rowsByCursor(
    options: SessionListOptions,
    filter: SessionRowFilter,
    plan: KeysetPlan,
  ): Iterator<ListedSessionRow> {
    if (filter.terms.length > 0) {
      const ids = this.textMatches(options, filter).first(plan.fetchLimit, {
        sql: plan.whereSql,
        parameters: plan.whereParameters,
        ...(plan.from ? { notAfter: String(plan.from[0]) } : {}),
      });
      return this.readByIds<ListedSessionRow>(SESSION_LIST_COLUMNS, ids);
    }
    // No project join, so the index order serves the ORDER BY and LIMIT stops the scan.
    return this.db
      .prepare(
        `SELECT ${SESSION_LIST_COLUMNS}
                FROM ${displaySource(options)}
                WHERE ${filter.clauses.join(" AND ") || "1 = 1"} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
      )
      .iterate(...filter.parameters, ...plan.whereParameters, plan.fetchLimit) as Iterator<ListedSessionRow>;
  }

  public listPage(options: SessionListOptions = {}): SessionListResult {
    return { ...this.listPageRows(options), ...zoneEcho(options) };
  }

  private listPageRows(options: SessionListOptions): SessionListResult {
    const filter = this.buildFilter(options);
    const { clauses, parameters, terms, warnings, names } = filter;
    if (terms.length > 0) {
      const { value, scan } = runListSearchScan(
        this.db,
        1,
        () => this.listTextQueryPage(options, filter),
        SESSION_SEARCH_ROW_BYTES,
      );
      const truncated = listSearchOverBoundWarning(scan);
      const allWarnings = [...warnings, ...(truncated ? [truncated] : [])];
      return {
        ...value,
        ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
        ...(scan.overBound > 0 ? { searchSkippedRecords: scan.overBound } : {}),
      };
    }
    const count = countSource(options);
    // The list's own filter checks the project the same way unless the count reads the projects first.
    const counted = count.tracked === "row" ? filter : this.buildFilter(options, { tracked: count.tracked });
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM ${count.from} ${whereOf(counted.clauses)}`)
      .get(...counted.parameters) as { count: number };
    const pageInfo = this.buildPageInfo(options.page, options.pageSize, totalRow.count, 100);
    // No project join, so the index order serves the ORDER BY and LIMIT stops the scan.
    const rows = this.db
      .prepare(
        `SELECT ${sessionColumns("s")}
         FROM ${displaySource(options)}
         ${whereOf(clauses)}
         ORDER BY s.completed_at DESC, s.walk_seq DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...parameters, pageInfo.pageSize, (pageInfo.page - 1) * pageInfo.pageSize) as SessionRow[];
    return {
      outcome: "sessions",
      items: this.withProjectNames(rows, names).map(this.mapSession),
      pageInfo,
    };
  }

  /**
   * The neighbors and the place of one Session in the filtered list, whichever page it is on. The list's order is the
   * total order K = (completed_at, walk_seq), both descending, over the filtered set F (`buildFilter`, as the list):
   *
   *   next = max{ r in F : K(r) < K(s) }      previous = min{ r in F : K(r) > K(s) }
   *   position = |{ r in F : K(r) > K(s) }| + 1      total = |F|
   *
   * Without a text search the two neighbors are a keyset seek with LIMIT 1 each (O(log N) plus the rows the filter
   * passes over on the way), and one COUNT reads position, total and whether s is in F (O(|F|), as the list's total):
   * at most four rows reach Node.js. A text search is the list's own bounded scan, once, with window functions that
   * take all four from it (O(M log M) at most for M matches). The caller holds one read transaction.
   */
  public adjacent(sessionId: string, options: SessionListOptions): AdjacentSessionsResult {
    const current = this.db
      .prepare(
        `SELECT s.completed_at, s.walk_seq, s.project_id, ${PROJECT_COLUMN_SQL("s", "status")} AS project_status
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
         WHERE s.id = ?`,
      )
      .get(sessionId) as (SessionKeyRow & { project_id: string; project_status: PolicyStatus }) | undefined;
    if (!current) return { outcome: "not_found" };
    if (options.trackedOnly && current.project_status !== "tracked")
      return refusal({ projectStatus: current.project_status, reason: undefined }, { projectId: current.project_id });
    if (options.projectId && options.projectId !== current.project_id) return { outcome: "not_found" };
    // The one project of the filter is the Session's, checked above, so the filter need not read it again.
    const scope = options.projectId ? { ...options, trackedOnly: false } : options;
    return parseListSearchTerms(scope.query ?? "").terms.length > 0
      ? this.adjacentInSearch(current, scope)
      : this.adjacentByKey(current, scope);
  }

  private adjacentInSearch(current: SessionKeyRow, options: SessionListOptions): AdjacentSessionsResult {
    const filter = this.buildFilter(options);
    const { warnings } = filter;
    const { value: row, scan } = runListSearchScan(
      this.db,
      1,
      () => this.textMatches(options, filter).place(current),
      SESSION_SEARCH_ROW_BYTES,
    );
    if (!row) return { outcome: "not_found" };
    const truncated = listSearchOverBoundWarning(scan);
    const allWarnings = [...warnings, ...(truncated ? [truncated] : [])];
    return {
      outcome: "adjacent",
      previousId: row.previous_id,
      nextId: row.next_id,
      position: row.position,
      total: row.total,
      ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
      ...(scan.overBound > 0 ? { searchSkippedRecords: scan.overBound } : {}),
    };
  }

  private adjacentByKey(current: SessionKeyRow, options: SessionListOptions): AdjacentSessionsResult {
    const count = countSource(options);
    const counted = this.buildFilter(options, { tracked: count.tracked });
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM((s.completed_at, s.walk_seq) > (?, ?)), 0) AS newer,
                COALESCE(SUM(s.walk_seq = ?), 0) AS member
         FROM ${count.from} ${whereOf(counted.clauses)}`,
      )
      .get(current.completed_at, current.walk_seq, current.walk_seq, ...counted.parameters) as {
      total: number;
      newer: number;
      member: number;
    };
    if (totals.member === 0) return { outcome: "not_found" };
    // The completion bounds and the Session's key become one bound per side of the index range (`keyBoundsSql`).
    const { clauses, parameters, completed, warnings } = this.buildFilter(options, { completedAs: "range" });
    const [completedAt, walkSeq] = SESSIONS_BY_COMPLETED.columns;
    const neighbor = (direction: "asc" | "desc"): string | null => {
      const bounds = keyBoundsSql(
        [
          { ...completedAt!, direction },
          { ...walkSeq!, direction },
        ],
        completed,
        [current.completed_at, current.walk_seq],
      );
      const row = this.db
        .prepare(
          `SELECT s.id
           FROM ${displaySource(options)}
           WHERE ${clauses.join(" AND ") || "1 = 1"} ${bounds.sql}
           ORDER BY s.completed_at ${direction.toUpperCase()}, s.walk_seq ${direction.toUpperCase()}
           LIMIT 1`,
        )
        .get(...parameters, ...bounds.parameters) as { id: string } | undefined;
      return row?.id ?? null;
    };
    return {
      outcome: "adjacent",
      previousId: neighbor("asc"),
      nextId: neighbor("desc"),
      position: totals.newer + 1,
      total: totals.total,
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  }

  public listReportIds(options: { completedIn: ClosedCalendarRange; projectId?: string }): string[] {
    const { clauses, parameters } = this.buildFilter(
      { ...options, trackedOnly: true, inProgress: "exclude" },
      { tracked: "projects-driven" },
    );
    const index = "idx_sessions_project_voided_completed";
    const rows = this.db
      .prepare(
        `SELECT s.id FROM ${options.projectId ? throughIndex(index, "s") : perTrackedProject(index, "s")}
       WHERE ${clauses.join(" AND ")} ORDER BY s.completed_at DESC, s.walk_seq DESC`,
      )
      .all(...parameters) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  /**
   * One page of a report synthesis request's saved sources that are still eligible (live, finished, tracked, of the
   * request's scope, completed or updated by its snapshot time), in the order the request saved them. The key is the
   * position in that fixed list (mathematical: a snapshot list's key is its position); keyset, so a page reads the IDs
   * after the cursor's position, its rows and one more, and its cost does not grow with its depth. The IDs before the
   * position are cut off in JavaScript, not skipped in SQL: `json_each` has no index on its key, so `ids.key > ?` would
   * still step over every earlier element.
   */
  public walkReportSources(
    requestId: string,
    ids: readonly string[],
    options: { projectId?: string; requestedAt?: string },
    request: {
      cursor?: string;
      limit?: number;
      budget?: {
        capacity: number;
        weigh(session: WorkSessionRecord): number;
        exact?(sessions: readonly WorkSessionRecord[]): readonly number[];
      };
    },
  ):
    | { outcome: "sessions"; items: WorkSessionRecord[]; completeness: Completeness }
    | { outcome: "invalid_cursor"; reason: string } {
    const sources = [...new Set(ids)];
    const scope = options.projectId ?? null;
    const requestedAt = options.requestedAt ?? null;
    const records = new WeakMap<RequestSourceRow, WorkSessionRecord>();
    const toRecord = (row: RequestSourceRow): WorkSessionRecord => {
      const known = records.get(row);
      if (known) return known;
      const record = this.mapSession(row);
      records.set(row, record);
      return record;
    };
    const { budget } = request;
    const page = runKeyset<RequestSourceRow>(
      this.db,
      REPORT_REQUEST_SOURCES,
      {
        cursor: request.cursor,
        limit: request.limit,
        filter: { requestId },
        ...(budget
          ? {
              budget: {
                capacity: budget.capacity,
                weigh: (row: RequestSourceRow) => budget.weigh(toRecord(row)),
                ...(budget.exact
                  ? { exact: (rows: readonly RequestSourceRow[]) => budget.exact!(rows.map(toRecord)) }
                  : {}),
              },
            }
          : {}),
      },
      (plan) => {
        const start = plan.from === undefined ? 0 : Number(plan.from[0]) + 1;
        // No ORDER BY: the loop runs over json_each first (CROSS JOIN), which yields the list in order; sorting by the
        // position would read every remaining source before the first row comes out.
        return {
          sql: `SELECT ${sessionColumns("s")}, ${PROJECT_NAME_SQL("s")} AS project_name, ids.key + ? AS position
            FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
            WHERE s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("s")} AND (? IS NULL OR s.project_id = ?)
              AND ${SESSION_NOT_IN_PROGRESS_SQL} AND (? IS NULL OR s.completed_at <= ? OR s.updated_at <= ?)
              ${plan.whereSql} LIMIT ?`,
          parameters: [
            start,
            JSON.stringify(sources.slice(start)),
            scope,
            scope,
            requestedAt,
            requestedAt,
            requestedAt,
            ...plan.whereParameters,
          ],
        };
      },
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    return { outcome: "sessions", items: page.items.map(toRecord), completeness: page.completeness };
  }

  /** How many of a request's saved sources are still eligible: the first page's coverage, O(saved sources). */
  public countReportSources(ids: readonly string[], options: { projectId?: string; requestedAt?: string }): number {
    const scope = options.projectId ?? null;
    const requestedAt = options.requestedAt ?? null;
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
         WHERE s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("s")} AND (? IS NULL OR s.project_id = ?)
           AND ${SESSION_NOT_IN_PROGRESS_SQL} AND (? IS NULL OR s.completed_at <= ? OR s.updated_at <= ?)`,
      )
      .get(idListJson(ids), scope, scope, requestedAt, requestedAt, requestedAt) as { count: number };
    return row.count;
  }

  public distinctCommitShas(options: SessionListOptions, limit: number): string[] {
    const source = countSource(options);
    const filter = this.buildFilter(options, { tracked: source.tracked });
    const { clauses, parameters } = withWords(filter, filter.terms);
    const where = whereOf(clauses);
    const { value: rows } = runListSearchScan(
      this.db,
      1,
      () =>
        this.db
          .prepare(
            `SELECT DISTINCT lower(s.commit_sha) AS commit_sha
             FROM ${source.from}
             ${where}
             LIMIT ?`,
          )
          .all(...parameters, limit) as Array<{ commit_sha: string }>,
      SESSION_SEARCH_ROW_BYTES,
    );
    return rows.map((row) => row.commit_sha);
  }

  /** The Agent filter's options: clients with a live Session of a tracked project, by a loose index scan. */
  public listAgentClients(): string[] {
    return distinctAgentClients(this.db, "sessions");
  }

  /** One Session read by id or key carries its write revision: what a save or a private selection is made against. */
  private withRevision(row: SessionRow): WorkSessionRecord {
    const record = this.mapSession(row);
    return row.change_seq === undefined
      ? record
      : { ...record, writeRevision: sessionRevision(readConnectionDatabaseId(this.db), row.change_seq) };
  }

  /** A key names a Session of one project; the column is still unique across projects (see keyHeldByOtherProject). */
  public getByIdempotencyKey(idempotencyKey: string, projectId?: string): WorkSessionRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT ${sessionColumns("s", ["change_seq"])}, ${PROJECT_NAME_SQL("s")} AS project_name
         FROM ${SESSION_BY_KEY}
         WHERE s.idempotency_key = ?${projectId === undefined ? "" : " AND s.project_id = ?"}`,
      )
      .get(...(projectId === undefined ? [idempotencyKey] : [idempotencyKey, projectId])) as SessionRow | undefined;
    return row ? this.withRevision(row) : undefined;
  }

  /**
   * The record under a key with the call it was last written from (`StoredCall`), which is not part of the record and so
   * reaches no reader of Sessions. One read.
   */
  public getByIdempotencyKeyWithCall(
    idempotencyKey: string,
    projectId: string,
  ): (StoredCall & { record: WorkSessionRecord }) | undefined {
    const row = this.db
      .prepare(
        `SELECT ${sessionColumns("s", ["change_seq", "request_fingerprint"])}, ${PROJECT_NAME_SQL("s")} AS project_name
         FROM ${SESSION_BY_KEY}
         WHERE s.idempotency_key = ? AND s.project_id = ?`,
      )
      .get(idempotencyKey, projectId) as (SessionRow & { request_fingerprint: string | null }) | undefined;
    if (!row) return undefined;
    const { request_fingerprint: cell, ...session } = row;
    return { record: this.withRevision(session), ...readFinalizeCell(cell) };
  }

  /**
   * What a call already made left under a key, as much as telling a repeat from a new write needs: the print of its
   * request and its verification status. One read; the whole record is not built.
   */
  public storedCallOf(
    idempotencyKey: string,
    projectId: string,
  ): { fingerprint: string | null; verification?: { status?: unknown } } | undefined {
    const row = this.db
      .prepare(
        `SELECT s.request_fingerprint, s.verification_json FROM ${SESSION_BY_KEY}
         WHERE s.idempotency_key = ? AND s.project_id = ?`,
      )
      .get(idempotencyKey, projectId) as
      { request_fingerprint: string | null; verification_json: string | null } | undefined;
    if (!row) return undefined;
    const verification = parseJson<{ status?: unknown } | undefined>(row.verification_json, undefined);
    const { fingerprint } = readFinalizeCell(row.request_fingerprint);
    return { fingerprint, ...(verification ? { verification } : {}) };
  }

  /** True when another project's Session holds the key; only the fact is read, never the record. */
  public keyHeldByOtherProject(idempotencyKey: string, projectId: string): boolean {
    return (
      this.db
        .prepare(`SELECT 1 AS held FROM ${SESSION_BY_KEY} WHERE s.idempotency_key = ? AND s.project_id <> ? LIMIT 1`)
        .get(idempotencyKey, projectId) !== undefined
    );
  }

  public getById(sessionId: string): WorkSessionRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT ${sessionColumns("s", ["change_seq"])}, ${PROJECT_NAME_SQL("s")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
         WHERE s.id = ?`,
      )
      .get(sessionId) as SessionRow | undefined;
    return row ? this.withRevision(row) : undefined;
  }

  private listTextQueryPage(options: SessionListOptions, filter: SessionRowFilter): SessionListResult {
    const { pageInfo, ids } = this.textMatches(options, filter).page((total) =>
      this.buildPageInfo(options.page, options.pageSize, total, 100),
    );
    const rows = [...this.readByIds<SessionRow>(sessionColumns("s"), ids)];
    return { outcome: "sessions", items: this.withProjectNames(rows, filter.names).map(this.mapSession), pageInfo };
  }

  private textMatches(options: SessionListOptions, filter: SessionRowFilter): SessionTextMatches {
    return sessionTextMatches(this.db, {
      words: filter.terms,
      source: displaySource(options),
      sourceIsNarrow: options.commitSha !== undefined,
      indexHoldsFilter: usesOnly(options, SESSION_TEXT_FILTERS),
      completed: filter.completed,
      filter,
    });
  }

  /**
   * The rows of `ids`, each by its key and read as it is asked for, in the order of the list: the loop runs over
   * `json_each` first.
   */
  private readByIds<Row extends SessionRow>(columns: string, ids: readonly string[]): IterableIterator<Row> {
    return this.db
      .prepare(
        `SELECT ${columns}
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
      )
      .iterate(idListJson(ids)) as IterableIterator<Row>;
  }

  /**
   * The names of the projects `rows` belong to that `names` does not hold yet, in one statement that drives the
   * projects' primary key from those ids (d projects: one execution, d rows), and kept in `names`, so a project is read
   * once for the whole call whichever of its rows asks first. `names` is the call's: the filter's one tracked project,
   * then what each page or row asked for. A page reads them in one statement (the page returned, or with `exact` the page by
   * the lower bounds); a weight that asks for a name reads that project then (`listByCursor`). A `projects` join in a
   * list statement is a loop whose place and index the planner chooses (docs/architecture.md, "資料庫沒有規劃器統計").
   * A project that is gone has no name (null).
   */
  private readProjectNames(rows: readonly SessionRow[], names: Map<string, string | null>): void {
    const unknown = [...new Set(rows.map((row) => row.project_id))].filter((id) => !names.has(id));
    if (unknown.length === 0) return;
    const found = this.db
      .prepare(`SELECT p.id, p.name FROM ${byIdList("sqlite_autoindex_projects_1", "p")} ON p.id = ids.value`)
      .all(idListJson(unknown)) as Array<{ id: string; name: string }>;
    for (const id of unknown) names.set(id, null);
    for (const project of found) names.set(project.id, project.name);
  }

  /** `rows` with their project names: the one function every list across projects reads them through. */
  private withProjectNames(rows: SessionRow[], names: Map<string, string | null>): SessionRow[] {
    this.readProjectNames(rows, names);
    return rows.map((row) => ({ ...row, project_name: names.get(row.project_id) ?? null }));
  }

  /**
   * The WHERE of a list besides its words (`terms`), which `withWords` or `textMatches` adds. Every completion bound
   * (`completedIn`, `completedAfter`, `completedBefore`) folds into one range on `s.completed_at`, written as clauses, or
   * with `completedAs` "range" returned for a keyset plan to write.
   * `tracked` says how the statement checks the project is tracked (`TrackedCheck`).
   */
  private buildFilter(
    options: SessionListOptions,
    shape: { tracked?: TrackedCheck; completedAs?: "clauses" | "range" } = {},
  ): SessionRowFilter {
    const { tracked = "row", completedAs = "clauses" } = shape;
    const clauses: string[] = [];
    const parameters: Array<string | number | null> = [];

    if (options.projectId) {
      clauses.push("s.project_id = ?");
      parameters.push(options.projectId);
    }

    if (options.agentClient) {
      const names = storedCallerNames(options.agentClient);
      clauses.push(`s.agent_client IN (${names.map(() => "?").join(", ")})`);
      parameters.push(...names);
    }

    // A list of tracked projects reads its one project here, once: the check is a clause (`0` when the project is not
    // tracked), and the name is a constant of the list. Any other list reads no project here: a name is read by need,
    // when a row or a weight asks for it (`readProjectNames`), so a walk of ids or an empty page reads none.
    const names = new Map<string, string | null>();
    if (options.projectId && options.trackedOnly) {
      const project = this.db.prepare("SELECT name, status FROM projects WHERE id = ?").get(options.projectId) as
        { name: string; status: string } | undefined;
      names.set(options.projectId, project?.name ?? null);
      if (project?.status !== "tracked") clauses.push("0");
    }

    // A prefix range rather than LIKE, so idx_sessions_commit_sha seeks it: the statement reads from `commitSource`.

    const voided = options.voided ?? "exclude";
    if (voided === "exclude") {
      clauses.push("s.voided_at IS NULL");
    } else if (voided === "only") {
      clauses.push("s.voided_at IS NOT NULL");
    }

    if (options.inProgress === "exclude") {
      clauses.push(SESSION_NOT_IN_PROGRESS_SQL);
    } else if (options.inProgress === "only") {
      clauses.push(`NOT (${SESSION_NOT_IN_PROGRESS_SQL})`);
    }

    if (options.verification) {
      clauses.push(`${SESSION_VERIFICATION_SQL("s")} = ?`);
      parameters.push(options.verification);
    }

    const { terms, warnings } = parseListSearchTerms(options.query ?? "");
    const completed = intersectInstants(
      { from: options.completedIn?.start, before: options.completedIn?.end },
      // After the last day: from the range's end. Before the first day: up to its start.
      { from: options.completedAfter?.end },
      { before: options.completedBefore?.start },
    );
    const bounds = [
      ...(completedAs === "clauses" ? [instantClauses("s.completed_at", completed)] : []),
      rangeClauses("s.started_at", options.startedIn),
      rangeClauses("s.updated_at", options.updatedIn),
    ];
    if (options.updatedIn) {
      // Matches the Web's "更新於" rule: a change more than a minute after finalize.
      clauses.push("s.updated_at > strftime('%Y-%m-%dT%H:%M:%fZ', s.created_at, '+60 seconds')");
    }
    for (const bound of bounds) {
      clauses.push(...bound.clauses);
      parameters.push(...bound.parameters);
    }

    // Last, so a row the Session's own filters reject is never checked against the tracked projects.
    if (options.trackedOnly && !options.projectId && tracked === "row") clauses.push(TRACKED_PROJECT_SQL("s"));
    const sourceParameters = options.commitSha ? commitSource(options.commitSha).parameters : [];
    return { clauses, parameters: [...sourceParameters, ...parameters], terms, warnings, completed, names };
  }
}
