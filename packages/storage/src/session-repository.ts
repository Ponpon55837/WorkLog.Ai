import { DatabaseSync } from "node:sqlite";
import type {
  PageInfo,
  SessionCursorListResult,
  SessionListResult,
  SessionVoidedFilter,
  WorkSessionRecord,
} from "@work-intelligence/core";
import {
  combineCompleteness,
  parseListSearchTerms,
  type CalendarRange,
  type ClosedCalendarRange,
} from "@work-intelligence/core";
import {
  listSearchMoreGuard,
  listSearchOverBoundWarning,
  listSearchRowCap,
  listSearchRowGuard,
  SESSION_SEARCH_ROW_BYTES,
  runListSearchScan,
} from "./list-search-scan.js";
import { instantClauses, rangeClauses, rangeFilterValue } from "./query/calendar-range.js";
import { keysetFilterOf, runKeyset, type KeysetFilter } from "./query/keyset.js";
import { ID_LIST, ID_PROJECT_MATCH, idProjectListJson } from "./query/id-list.js";
import { distinctAgentClients } from "./query/loose-index-scan.js";
import { TRACKED_PROJECT_SQL } from "./query/project-scope.js";
import { SESSIONS_BY_COMPLETED } from "./query/keyset-specs.js";
import { windowHit } from "./query/scan-window.js";

export type SessionRow = {
  id: string;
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

/** The Session columns a list row maps (named, so a column added later does not widen every page). */
const SESSION_LIST_COLUMNS = [
  "s.id",
  "s.project_id",
  "s.external_session_id",
  "s.idempotency_key",
  "s.title",
  "s.summary",
  "s.work_summary_json",
  "s.status",
  "s.execution_status",
  "s.completed_at",
  "s.created_at",
  "s.commit_sha",
  "s.git_branch",
  "s.changed_files_json",
  "s.changed_files_provenance_json",
  "s.changed_file_changes_json",
  "s.verification_json",
  "s.voided_at",
  "s.void_reason",
  "s.started_at",
  "s.updated_at",
  "s.changed_files_confirmed",
  "s.redaction_count",
  "s.agent_client",
  "s.agent_model",
  // The unique tail of the list key.
  "s.walk_seq",
].join(", ");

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

export const SESSION_NOT_IN_PROGRESS_SQL = `COALESCE(CASE WHEN json_valid(s.verification_json)
  THEN json_extract(s.verification_json, '$.status') END, '') <> 'in_progress'`;

/**
 * The Sessions of a commit prefix, as the driving table: a rowid range read of `idx_sessions_commit_sha`, and a second
 * one for upper-case shas stored by an older build or an import, then each Session by its rowid. As a filter
 * (`s.rowid IN (...)`) the planner scanned the whole table instead once statistics said it was small. Its parameters
 * come first in every statement that reads it (`buildFilter`).
 */
function commitSource(commitSha: string): { from: string; parameters: string[] } {
  const prefixes = [...new Set([commitSha, commitSha.toUpperCase()])];
  const range = "SELECT rowid FROM sessions WHERE commit_sha >= ? AND commit_sha < ?";
  return {
    from: `(${prefixes.map(() => range).join(" UNION ALL ")}) hit CROSS JOIN sessions s ON s.rowid = hit.rowid`,
    parameters: prefixes.flatMap((prefix) => [
      prefix,
      prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1),
    ]),
  };
}

/**
 * Sessions of every project in display order are read through the completion index. After ANALYZE the planner would
 * otherwise skip-scan the project-first index and sort, which reads every Session before the LIMIT applies. One
 * project's live Sessions are read through its live-Session index: a date range also fits the project's completion
 * index, and the planner statistics chose between the two (docs/architecture.md, "查詢計畫不依賴統計"). A commit prefix
 * names its rows by rowid, which drive.
 */
function displaySource(options: Pick<SessionListOptions, "projectId" | "commitSha" | "voided">): string {
  if (options.commitSha) return commitSource(options.commitSha).from;
  if (!options.projectId) return "sessions s INDEXED BY idx_sessions_completed";
  return (options.voided ?? "exclude") === "exclude"
    ? "sessions s INDEXED BY idx_sessions_project_voided_completed"
    : "sessions s";
}

/**
 * What a count or a distinct read walks, and how it checks the project is tracked. A commit prefix names a few rows,
 * which drive; one project is a seek of its index (the project was checked once, `buildFilter`); across projects, the
 * projects come first and each one's Sessions are a seek, where walking the Sessions scanned every index entry. Each
 * shape is one plan whatever the planner statistics say (docs/architecture.md, "查詢計畫不依賴統計").
 */
function countSource(options: Pick<SessionListOptions, "projectId" | "commitSha">): {
  from: string;
  tracked: TrackedCheck;
} {
  if (options.commitSha) return { from: commitSource(options.commitSha).from, tracked: "row" };
  if (options.projectId) return { from: "sessions s", tracked: "row" };
  return { from: "projects p CROSS JOIN sessions s ON s.project_id = p.id", tracked: "projects-join" };
}

/**
 * How a statement checks that a Session's project is tracked: `row` against the tracked projects read once
 * (`TRACKED_PROJECT_SQL`), in a statement with no project join; `projects-join` on the `projects p` its walk starts from.
 */
type TrackedCheck = "row" | "projects-join";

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

/** The event bytes are summed only when a word was not found in the columns, at most once per row. */
const SEARCHED_COLUMN_BYTES = `COALESCE(octet_length(s.title), 0) + COALESCE(octet_length(s.summary), 0)
  + COALESCE(octet_length(s.work_summary_json), 0) + COALESCE(octet_length(s.changed_files_json), 0)`;
const SEARCHED_EVENT_BYTES = `(SELECT COALESCE(SUM(octet_length(charged_events.summary)), 0) FROM work_events charged_events
     WHERE charged_events.session_id = s.id)`;

const RANGE_FILTERS = ["completedIn", "startedIn", "completedAfter", "completedBefore", "updatedIn"] as const;

/** The zone the date filters were read in, echoed only when the list had one. */
function zoneEcho(options: SessionListOptions): { timeZone?: string } {
  const range = RANGE_FILTERS.map((key) => options[key]).find((value) => value !== undefined);
  return range ? { timeZone: range.timeZone } : {};
}

/** The cursor filter of a list: its options, each range as the instants it reads. */
export function sessionListFilter(options: object): KeysetFilter {
  const ranges = options as Partial<Record<(typeof RANGE_FILTERS)[number], CalendarRange>>;
  return keysetFilterOf({
    ...options,
    ...Object.fromEntries(RANGE_FILTERS.map((key) => [key, rangeFilterValue(ranges[key])])),
  });
}

export class SessionRepository {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly mapSession: SessionMapper,
    private readonly buildPageInfo: PageInfoBuilder,
  ) {}

  public list(options: SessionListOptions = {}): WorkSessionRecord[] {
    const { clauses, parameters } = this.buildFilter(options);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    // No project join: the Sessions index order serves the ORDER BY, so a newest-first list stops at the limit
    // (`withProjectNames`). ORDER BY ends with the unique walk key.
    const { value: rows } = runListSearchScan(
      this.db,
      1,
      () =>
        this.db
          .prepare(
            `SELECT s.*
             FROM ${displaySource(options)}
             ${where}
             ORDER BY s.completed_at DESC, s.walk_seq DESC
             LIMIT ?`,
          )
          .all(...parameters, limit) as SessionRow[],
      SESSION_SEARCH_ROW_BYTES,
    );
    return this.withProjectNames(rows).map(this.mapSession);
  }

  /** The WHERE clauses and parameters of a list, for the keyset readers that page the same rows another way. */
  public filterFor(options: SessionListOptions): {
    from: string;
    clauses: string[];
    parameters: Array<string | number | null>;
  } {
    const { clauses, parameters } = this.buildFilter(options);
    return { from: options.commitSha ? commitSource(options.commitSha).from : "sessions s", clauses, parameters };
  }

  /**
   * The same rows and order as `listPage`, read by keyset: `completeness.nextCursor` continues after the last row, so the
   * cost of a page does not grow with its depth. It is for display order; a walk that must reach every row uses `session-walk`.
   */
  public listByCursor(
    options: Omit<SessionListOptions, "page" | "pageSize" | "limit"> = {},
    request: { cursor?: string; limit?: number } = {},
  ): SessionCursorListResult | { outcome: "invalid_cursor"; reason: string } {
    const { clauses, parameters, terms, warnings } = this.buildFilter(options);
    const where = clauses.length > 0 ? clauses.join(" AND ") : "1 = 1";
    const filter = sessionListFilter(options);
    const read = () =>
      runKeyset(this.db, SESSIONS_BY_COMPLETED, { ...request, filter }, (plan) => ({
        // No project join, so the index order serves the ORDER BY and LIMIT stops the scan.
        sql: `SELECT ${SESSION_LIST_COLUMNS}
                FROM ${displaySource(options)}
                WHERE ${where} ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
        parameters: [...parameters, ...plan.whereParameters],
      }));
    const { value: page, scan } =
      terms.length > 0
        ? runListSearchScan(this.db, 1, read, SESSION_SEARCH_ROW_BYTES)
        : { value: read(), scan: undefined };
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    const truncated = scan ? listSearchOverBoundWarning(scan) : undefined;
    const allWarnings = [...warnings, ...(truncated ? [truncated] : [])];
    return {
      outcome: "sessions",
      items: this.withProjectNames(page.items as unknown as SessionRow[]).map(this.mapSession),
      // A record skipped by the text search's row cap is a match the page cannot show; the cursor still continues.
      completeness:
        scan && scan.overBound > 0
          ? combineCompleteness(page.completeness, [
              windowHit("sessions.searchRowBytes", scan.overBound, scan.maxRowBytes, "work_budget"),
            ])
          : page.completeness,
      ...(allWarnings.length > 0 ? { warnings: allWarnings } : {}),
      ...(scan && scan.overBound > 0 ? { searchSkippedRecords: scan.overBound } : {}),
      ...zoneEcho(options),
    };
  }

  public listPage(options: SessionListOptions = {}): SessionListResult {
    return { ...this.listPageRows(options), ...zoneEcho(options) };
  }

  private listPageRows(options: SessionListOptions): SessionListResult {
    const { clauses, parameters, terms, warnings } = this.buildFilter(options);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    if (terms.length > 0) {
      const { value, scan } = runListSearchScan(
        this.db,
        1,
        () => this.listTextQueryPage(where, parameters, options),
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
    const counted = this.buildFilter(options, count.tracked);
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM ${count.from} ${whereOf(counted.clauses)}`)
      .get(...counted.parameters) as { count: number };
    const pageInfo = this.buildPageInfo(options.page, options.pageSize, totalRow.count, 100);
    // No project join, so the index order serves the ORDER BY and LIMIT stops the scan.
    const rows = this.db
      .prepare(
        `SELECT s.*
         FROM ${displaySource(options)}
         ${where}
         ORDER BY s.completed_at DESC, s.walk_seq DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...parameters, pageInfo.pageSize, (pageInfo.page - 1) * pageInfo.pageSize) as SessionRow[];
    return {
      outcome: "sessions",
      items: this.withProjectNames(rows).map(this.mapSession),
      pageInfo,
    };
  }

  public listReportIds(options: { completedIn: ClosedCalendarRange; projectId?: string }): string[] {
    const { clauses, parameters } = this.buildFilter(
      { ...options, trackedOnly: true, inProgress: "exclude" },
      "projects-join",
    );
    const rows = this.db
      .prepare(
        `SELECT s.id FROM sessions s JOIN projects p ON p.id = s.project_id
       WHERE ${clauses.join(" AND ")} ORDER BY s.completed_at DESC, s.walk_seq DESC`,
      )
      .all(...parameters) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  public listReportSources(
    ids: readonly string[],
    options: { page?: number; pageSize?: number; projectId?: string; requestedAt?: string },
  ): SessionListResult {
    const sourceJson = JSON.stringify([...new Set(ids)]);
    const scope = options.projectId ?? null;
    const requestedAt = options.requestedAt ?? null;
    const from = `FROM json_each(?) source
      CROSS JOIN sessions s ON s.id = source.value
      CROSS JOIN projects p ON p.id = s.project_id
      WHERE p.status = 'tracked' AND s.voided_at IS NULL AND (? IS NULL OR s.project_id = ?)
        AND ${SESSION_NOT_IN_PROGRESS_SQL} AND (? IS NULL OR s.completed_at <= ? OR s.updated_at <= ?)`;
    const total = this.db
      .prepare(`SELECT COUNT(*) AS count ${from}`)
      .get(sourceJson, scope, scope, requestedAt, requestedAt, requestedAt) as {
      count: number;
    };
    const pageInfo = this.buildPageInfo(options.page, options.pageSize, total.count, 100);
    const rows = this.db
      .prepare(`SELECT s.*, p.name AS project_name ${from} ORDER BY CAST(source.key AS INTEGER) LIMIT ? OFFSET ?`)
      .all(
        sourceJson,
        scope,
        scope,
        requestedAt,
        requestedAt,
        requestedAt,
        pageInfo.pageSize,
        (pageInfo.page - 1) * pageInfo.pageSize,
      ) as SessionRow[];
    return { outcome: "sessions", items: rows.map(this.mapSession), pageInfo };
  }

  public distinctCommitShas(options: SessionListOptions, limit: number): string[] {
    const source = countSource(options);
    const { clauses, parameters } = this.buildFilter(options, source.tracked);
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

  /** A key names a Session of one project; the column is still unique across projects (see keyHeldByOtherProject). */
  public getByIdempotencyKey(idempotencyKey: string, projectId?: string): WorkSessionRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT s.*, p.name AS project_name
         FROM sessions s
         JOIN projects p ON p.id = s.project_id
         WHERE s.idempotency_key = ?${projectId === undefined ? "" : " AND s.project_id = ?"}`,
      )
      .get(...(projectId === undefined ? [idempotencyKey] : [idempotencyKey, projectId])) as SessionRow | undefined;
    return row ? this.mapSession(row) : undefined;
  }

  /** True when another project's Session holds the key; only the fact is read, never the record. */
  public keyHeldByOtherProject(idempotencyKey: string, projectId: string): boolean {
    return (
      this.db
        .prepare("SELECT 1 AS held FROM sessions WHERE idempotency_key = ? AND project_id <> ? LIMIT 1")
        .get(idempotencyKey, projectId) !== undefined
    );
  }

  public getById(sessionId: string): WorkSessionRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT s.*, p.name AS project_name
         FROM sessions s
         JOIN projects p ON p.id = s.project_id
         WHERE s.id = ?`,
      )
      .get(sessionId) as SessionRow | undefined;
    return row ? this.mapSession(row) : undefined;
  }

  private listTextQueryPage(
    where: string,
    parameters: Array<string | number | null>,
    options: SessionListOptions,
  ): SessionListResult {
    const keys = (
      this.db
        .prepare(
          `SELECT s.id, s.project_id
           FROM ${displaySource(options)}
           ${where}
           ORDER BY s.completed_at DESC, s.walk_seq DESC`,
        )
        .all(...parameters) as Array<{ id: string; project_id: string }>
    ).map((row) => [row.id, row.project_id] as const);
    const pageInfo = this.buildPageInfo(options.page, options.pageSize, keys.length, 100);
    const pageKeys = keys.slice((pageInfo.page - 1) * pageInfo.pageSize, pageInfo.page * pageInfo.pageSize);
    // The page is read by the full (id, project_id) key of each row, in the order the list found them.
    const rows =
      pageKeys.length === 0
        ? []
        : (this.db
            .prepare(
              `SELECT s.*
               FROM ${ID_LIST} CROSS JOIN sessions s INDEXED BY idx_sessions_id_project ON ${ID_PROJECT_MATCH("s")}
               ORDER BY ids.key`,
            )
            .all(idProjectListJson(pageKeys)) as SessionRow[]);
    return { outcome: "sessions", items: this.withProjectNames(rows).map(this.mapSession), pageInfo };
  }

  /**
   * The project names of a page, each project read once by its key in a statement of its own. A `projects` join in a
   * list statement was a seek per row without statistics and a scan of `projects` per row with them; a join from an id
   * list scanned `projects` too once statistics called it small (docs/architecture.md, "查詢計畫不依賴統計").
   */
  private withProjectNames(rows: SessionRow[]): SessionRow[] {
    if (rows.length === 0) return rows;
    const nameOf = this.db.prepare("SELECT name FROM projects WHERE id = ?");
    const names = new Map(
      [...new Set(rows.map((row) => row.project_id))].map((id) => [
        id,
        (nameOf.get(id) as { name: string } | undefined)?.name ?? null,
      ]),
    );
    return rows.map((row) => ({ ...row, project_name: names.get(row.project_id) ?? null }));
  }

  private buildFilter(
    options: SessionListOptions,
    tracked: TrackedCheck = "row",
  ): {
    clauses: string[];
    parameters: Array<string | number | null>;
    terms: string[];
    warnings: string[];
  } {
    const clauses: string[] = [];
    const parameters: Array<string | number | null> = [];

    if (options.projectId) {
      clauses.push("s.project_id = ?");
      parameters.push(options.projectId);
    }

    if (options.agentClient) {
      clauses.push("s.agent_client = ?");
      parameters.push(options.agentClient);
    }

    // One project is checked once, so its rows need no project join to be read in its index order.
    if (options.trackedOnly && options.projectId) {
      if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ? AND status = 'tracked'").get(options.projectId)) {
        clauses.push("0");
      }
    } else if (options.trackedOnly && tracked === "projects-join") {
      clauses.push("p.status = 'tracked'");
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

    const { terms, warnings } = parseListSearchTerms(options.query ?? "");
    if (terms.length > 0) {
      // The check sits in a CASE WHEN condition, which SQLite evaluates left to right and short-circuits; in a THEN branch
      // every field was searched for every word.
      const cap = listSearchRowCap(SESSION_SEARCH_ROW_BYTES);
      const termClauses = terms.map(
        (_, index) =>
          `CASE WHEN ${listSearchRowGuard("s.rowid", SEARCHED_COLUMN_BYTES, index, cap)} AND (instr(LOWER(s.title), ?) > 0 OR instr(LOWER(s.summary), ?) > 0
          -- Match the values only, so section names like "decisions" do not match every Session.
          OR EXISTS (
            SELECT 1
            FROM json_each(CASE WHEN json_valid(s.work_summary_json) THEN s.work_summary_json ELSE '{}' END) section,
              json_each(CASE WHEN section.type = 'array' THEN section.value ELSE '[]' END) line
            WHERE instr(LOWER(line.value), ?) > 0
          )
          OR EXISTS (
            SELECT 1
            FROM json_each(CASE WHEN json_valid(s.changed_files_json) AND json_type(s.changed_files_json) = 'array' THEN s.changed_files_json ELSE '[]' END) file
            WHERE instr(LOWER(file.value), ?) > 0
          )
          OR ${listSearchMoreGuard("s.rowid", SEARCHED_EVENT_BYTES)} AND EXISTS (
            SELECT 1 FROM work_events search_events
            WHERE search_events.session_id = s.id AND instr(LOWER(search_events.summary), ?) > 0
          )) THEN 1 ELSE 0 END`,
      );
      clauses.push(`(${termClauses.join(" AND ")})`);
      for (const term of terms) parameters.push(term, term, term, term, term);
    }

    const bounds = [
      rangeClauses("s.completed_at", options.completedIn),
      rangeClauses("s.started_at", options.startedIn),
      // After the last day: from the range's end. Before the first day: up to its start.
      instantClauses("s.completed_at", { from: options.completedAfter?.end }),
      instantClauses("s.completed_at", { before: options.completedBefore?.start }),
      rangeClauses("s.updated_at", options.updatedIn),
    ];
    if (options.updatedIn) {
      // Matches the Web's "更新於" rule: a change more than a minute after finalize.
      clauses.push("(julianday(s.updated_at) - julianday(s.created_at)) * 86400 > 60");
    }
    for (const bound of bounds) {
      clauses.push(...bound.clauses);
      parameters.push(...bound.parameters);
    }

    // Last, so a row the Session's own filters reject is never checked against the tracked projects.
    if (options.trackedOnly && !options.projectId && tracked === "row") clauses.push(TRACKED_PROJECT_SQL("s"));
    const sourceParameters = options.commitSha ? commitSource(options.commitSha).parameters : [];
    return { clauses, parameters: [...sourceParameters, ...parameters], terms, warnings };
  }
}
