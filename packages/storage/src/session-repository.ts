import type { DatabaseSync } from "node:sqlite";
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
import { throughIndex } from "./database-schema.js";
import { instantClauses, intersectInstants, rangeClauses, rangeFilterValue } from "./query/calendar-range.js";
import { keysetFilterOf, runKeyset, type KeysetFilter } from "./query/keyset.js";
import { distinctAgentClients } from "./query/loose-index-scan.js";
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
 * Sessions of every project in display order are read through the completion index. After ANALYZE the planner would
 * otherwise skip-scan the project-first index and sort, which reads every Session before the LIMIT applies.
 */
function displaySource(options: Pick<SessionListOptions, "projectId" | "commitSha">): string {
  return options.projectId || options.commitSha ? "sessions s" : throughIndex("idx_sessions_completed", "s");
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
    // CROSS JOIN keeps sessions as the outer loop so a newest-first list stops at the limit (a plain JOIN sorted all
    // Sessions). ORDER BY ends with the unique id, so the order is the same under any plan.
    const { value: rows } = runListSearchScan(
      this.db,
      1,
      () =>
        this.db
          .prepare(
            `SELECT s.*, p.name AS project_name
             FROM ${displaySource(options)}
             CROSS JOIN projects p ON p.id = s.project_id
             ${where}
             ORDER BY s.completed_at DESC, s.walk_seq DESC
             LIMIT ?`,
          )
          .all(...parameters, limit) as SessionRow[],
      SESSION_SEARCH_ROW_BYTES,
    );
    return rows.map(this.mapSession);
  }

  /** The WHERE clauses and parameters of a list, for the keyset readers that page the same rows another way. */
  public filterFor(options: SessionListOptions): { clauses: string[]; parameters: Array<string | number | null> } {
    const { clauses, parameters } = this.buildFilter(options);
    return { clauses, parameters };
  }

  /**
   * The same rows and order as `listPage`, read by keyset: `completeness.nextCursor` continues after the last row, so the
   * cost of a page does not grow with its depth. It is for display order; a walk that must reach every row uses `session-walk`.
   */
  public listByCursor(
    options: Omit<SessionListOptions, "page" | "pageSize" | "limit"> = {},
    request: { cursor?: string; limit?: number } = {},
  ): SessionCursorListResult | { outcome: "invalid_cursor"; reason: string } {
    // The completion bounds go to the keyset plan, which writes them and the cursor as one bound per side and binds
    // them to the cursor as its range.
    const { clauses, parameters, terms, warnings, completed } = this.buildFilter(options, "range");
    const where = clauses.length > 0 ? clauses.join(" AND ") : "1 = 1";
    const filter = sessionListFilter(options, COMPLETION_FILTERS);
    const read = () =>
      runKeyset(this.db, SESSIONS_BY_COMPLETED, { ...request, filter, range: completed }, (plan) => ({
        // CROSS JOIN keeps sessions as the outer loop, so the index order serves the ORDER BY and LIMIT stops the scan.
        sql: `SELECT ${SESSION_LIST_COLUMNS}, p.name AS project_name
                FROM ${displaySource(options)} CROSS JOIN projects p ON p.id = s.project_id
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
      items: (page.items as unknown as SessionRow[]).map(this.mapSession),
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
    const totalRow = this.db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM sessions s
         JOIN projects p ON p.id = s.project_id
         ${where}`,
      )
      .get(...parameters) as { count: number };
    const pageInfo = this.buildPageInfo(options.page, options.pageSize, totalRow.count, 100);
    // CROSS JOIN keeps sessions as the outer loop, so the index order serves the ORDER BY and LIMIT stops the scan.
    const rows = this.db
      .prepare(
        `SELECT s.*, p.name AS project_name
         FROM ${displaySource(options)}
         CROSS JOIN projects p ON p.id = s.project_id
         ${where}
         ORDER BY s.completed_at DESC, s.walk_seq DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...parameters, pageInfo.pageSize, (pageInfo.page - 1) * pageInfo.pageSize) as SessionRow[];
    return {
      outcome: "sessions",
      items: rows.map(this.mapSession),
      pageInfo,
    };
  }

  public listReportIds(options: { completedIn: ClosedCalendarRange; projectId?: string }): string[] {
    const { clauses, parameters } = this.buildFilter({ ...options, trackedOnly: true, inProgress: "exclude" });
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
    const { clauses, parameters } = this.buildFilter(options);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const { value: rows } = runListSearchScan(
      this.db,
      1,
      () =>
        this.db
          .prepare(
            `SELECT DISTINCT lower(s.commit_sha) AS commit_sha
             FROM sessions s
             JOIN projects p ON p.id = s.project_id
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
    const ids = (
      this.db
        .prepare(
          `SELECT s.id
           FROM sessions s
           JOIN projects p ON p.id = s.project_id
           ${where}
           ORDER BY s.completed_at DESC, s.walk_seq DESC`,
        )
        .all(...parameters) as Array<{ id: string }>
    ).map((row) => row.id);
    const pageInfo = this.buildPageInfo(options.page, options.pageSize, ids.length, 100);
    const pageIds = ids.slice((pageInfo.page - 1) * pageInfo.pageSize, pageInfo.page * pageInfo.pageSize);
    const rows =
      pageIds.length === 0
        ? []
        : (this.db
            .prepare(
              `SELECT s.*, p.name AS project_name
               FROM json_each(?) page
               CROSS JOIN sessions s ON s.id = page.value
               JOIN projects p ON p.id = s.project_id
               ORDER BY page.key`,
            )
            .all(JSON.stringify(pageIds)) as SessionRow[]);
    return { outcome: "sessions", items: rows.map(this.mapSession), pageInfo };
  }

  /**
   * The WHERE of a list. Every completion bound (`completedIn`, `completedAfter`, `completedBefore`) folds into one
   * range on `s.completed_at`, written as clauses, or with `completedAs` "range" returned for a keyset plan to write.
   */
  private buildFilter(
    options: SessionListOptions,
    completedAs: "clauses" | "range" = "clauses",
  ): {
    clauses: string[];
    parameters: Array<string | number | null>;
    terms: string[];
    warnings: string[];
    completed: { from?: string; before?: string };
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

    if (options.trackedOnly) {
      clauses.push("p.status = 'tracked'");
    }

    // A prefix range rather than LIKE, so idx_sessions_commit_sha seeks it; upper-case shas stored by an older build or
    // an import get a second seek of their own range.
    if (options.commitSha) {
      const ranges = [...new Set([options.commitSha, options.commitSha.toUpperCase()])];
      const range = "SELECT rowid FROM sessions WHERE commit_sha >= ? AND commit_sha < ?";
      clauses.push(`s.rowid IN (${ranges.map(() => range).join(" UNION ALL ")})`);
      for (const prefix of ranges) {
        parameters.push(prefix, prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1));
      }
    }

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
      clauses.push("(julianday(s.updated_at) - julianday(s.created_at)) * 86400 > 60");
    }
    for (const bound of bounds) {
      clauses.push(...bound.clauses);
      parameters.push(...bound.parameters);
    }

    return { clauses, parameters, terms, warnings, completed };
  }
}
