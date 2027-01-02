import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import {
  KEYSET_CURSOR_SHAPES,
  REPORT_SECTION_KEYS,
  WORK_REPORT_PROMPT_VERSION,
  calendarRangeIssue,
  continuationKeys,
  isCalendarRangeIssue,
  readingZone,
  reportCalendarInstants,
  serializeReportCalendar,
  workReportProblems,
  type CalendarRangeIssue,
  type ClosedCalendarRange,
  isWorkableStatus,
  type ReportSynthesisContextCoverage,
} from "@work-intelligence/core";
import type {
  CancelReportSynthesisRequestResult,
  CountedSources,
  SkippedReportResult,
  CreateReportSynthesisRequestInput,
  CreateReportSynthesisRequestResult,
  DeleteReportSummaryResult,
  PolicyDecision,
  ProjectRecord,
  ReportPeriod,
  ReportQueryResult,
  ReportSummary,
  ReportSummaryBlock,
  ReportSummaryQuery,
  ReportSummaryQueryResult,
  ReportSynthesisContextQuery,
  ReportSynthesisContextQueryResult,
  ReportSynthesisContextResult,
  ReportSynthesisRequest,
  ReportSynthesisRequestNotFoundResult,
  ReportSynthesisRequestNotReadyResult,
  ReportSynthesisRequestDetailResult,
  ReportSynthesisRequestCursorQuery,
  ReportSynthesisRequestCursorResult,
  ReportSynthesisRequestListQueryResult,
  ReportSynthesisRequestLookupResult,
  ReportSynthesisRequestQuery,
  ReportSynthesisStateQuery,
  ReportSynthesisStateQueryResult,
  ReportSummaryBlocksInvalidResult,
  ReportSummaryIncompleteSource,
  ReportSummarySourceProblem,
  ReportSummarySourcesIncompleteResult,
  RetryReportSynthesisRequestResult,
  SaveReportSummaryInput,
  SaveReportSummaryResult,
  WorkReportPeriod,
  ReportSource,
  ReportSynthesisContextFrame,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { nowIso, sliceWholeCharacters } from "@work-intelligence/shared";
import { OPEN_STATUSES, openStatusSql } from "./request-statuses.js";
import { advancedAtSql } from "./version-rank.js";
import {
  reportPeriods,
  reportPeriodsFromCalendar,
  storedCalendar,
  type StoredReportCalendar,
} from "./report-service.js";
import { REASON_ZH } from "./result-reason-text.js";
import { reportSources, type ReportEvidenceRows } from "./report-source-evidence.js";
import { getReportRange } from "./report-utils.js";
import {
  type AsMarked,
  asMarkedAt,
  failStalledRequests,
  readContext,
  SYNTHESIS_REQUESTS,
  TOLD_STATUS_SQL,
} from "./stalled-requests.js";
import { anyContinuation, continuationsAmong } from "./query/link-candidates.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { refuseOversizedRow } from "./stored-value-limits.js";
import { redactFields } from "./secret-redaction.js";
import { reportBlockShapes } from "./stored-json-shapes.js";
import { SESSION_NOT_IN_PROGRESS_SQL, type SessionRepository } from "./session-repository.js";
import {
  byIdList,
  idListJson,
  PROJECT_NAME_SQL,
  SESSION_TITLE_SQL,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";
import {
  readAgentRequestPage,
  readRequestPage,
  type RequestListScope,
  storedSourceCount,
  unreadableSourcesNotice,
} from "./request-lists.js";
import type { CursorValue } from "./query/cursor-codec.js";
import { firstPageTotal, keysetFilterOf, runKeysetRows, type KeysetSpec } from "./query/keyset.js";
import { byRowid, throughIndex } from "./database-schema.js";
import {
  REPORT_GROUP_COLUMNS,
  reportCalendarKey,
  reportGroupParameters,
  reportGroupParametersSql,
  reportGroupUnreplaced,
  type ReportGroup,
} from "./report-versions.js";
import { replacesManualText } from "./report-manual-text.js";
import { refusal, type Refusal } from "./policy-helper.js";
import {
  admitting,
  EVERY_PROJECT,
  forProject,
  UNDER_LOCK,
  writeAdmitted,
  writeFor,
  type WriteScope,
} from "./observation-stamp.js";
import { readFields } from "./stored-fields.js";

type ReportReaderOptions = {
  period: ReportPeriod;
  date?: string;
  from?: string;
  to?: string;
  timeZone?: string;
  calendar?: StoredReportCalendar;
  projectId?: string;
  language: DisplayLanguage;
};

interface ReportSynthesisStoreReader {
  getProjectById(projectId: string): ProjectRecord | undefined;
  checkProjectById(projectId: string): PolicyDecision;
  /** In the caller's transaction, after it tried to catch the path index up. */
  readReport(options: ReportReaderOptions): { report: ReportQueryResult; evidenceRows?: ReportEvidenceRows };
  listReportIds(options: { completedIn: ClosedCalendarRange; projectId?: string }): string[];
  walkReportSources: SessionRepository["walkReportSources"];
  countReportSources: SessionRepository["countReportSources"];
}

type ReportSynthesisRequestRow = {
  id: string;
  walk_seq: number;
  idempotency_key: string;
  scope_type: "all" | "project";
  project_id: string | null;
  project_name: string | null;
  period: WorkReportPeriod;
  range_from: string;
  range_to: string;
  /** The zone label of the calendar; null when not recorded. */
  time_zone: string | null;
  /** The stored calendar (`serializeReportCalendar`); null for a request from before stored calendars. */
  calendar_json: string | null;
  calendar_key: string | null;
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  requested_at: string;
  started_at: string | null;
  completed_at: string | null;
  failure_reason: string | null;
  source_session_ids_json: string;
};

type ReportSourceScope = { projectId?: string; requestedAt: string };

type ReportSynthesisRequestKeyFields = Omit<ReportSynthesisRequestRow, "calendar_json" | "source_session_ids_json">;

/** The Agent's read of a request (`REQUEST_LISTS` counted columns): the count of its source Sessions, no calendar. */
type CountedReportSynthesisRequestRow = ReportSynthesisRequestKeyFields & { source_session_count: number | null };

type ReportSummaryRow = {
  id: string;
  request_id: string;
  period: WorkReportPeriod;
  range_from: string;
  range_to: string;
  project_id: string | null;
  project_name: string | null;
  title: string;
  executive_summary: string;
  themes_json: string;
  highlights_json: string;
  verification_json: string;
  comparison_json: string;
  risks_json: string;
  decisions_json: string;
  next_steps_json: string;
  source_session_ids_json: string;
  generated_by_agent: string;
  generated_by_model: string | null;
  prompt_version: string;
  created_at: string;
  calendar_key: string | null;
  /** The zone label of the request's calendar; null when not recorded. */
  time_zone: string | null;
};

type SynthesisSnapshotRow = {
  id: string;
  session_id: string;
  project_id: string;
  kind: "handoff";
  source_path: string | null;
  content: string;
  captured_at: string;
};

/**
 * The summaries `walk` reads (alias `s`), each with its request (`r`, for the zone label of its calendar) and its
 * project (`p`, none for an all-projects report), both by their keys. Joined without names, the statistics chose
 * which table drove: with one report, a scan of both tables.
 */
function summaryJoin(walk: string): string {
  return `${walk}
  CROSS JOIN ${throughIndex("sqlite_autoindex_report_synthesis_requests_1", "r")} ON r.id = s.request_id
  LEFT JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = s.project_id`;
}

/** The summary columns a row maps (`ReportSummaryRow` less its project's name and its calendar's zone), named so that a column added later does not widen a read. */
const SUMMARY_COLUMNS = [
  "id",
  "request_id",
  "period",
  "range_from",
  "range_to",
  "project_id",
  "title",
  "executive_summary",
  "themes_json",
  "highlights_json",
  "verification_json",
  "comparison_json",
  "risks_json",
  "decisions_json",
  "next_steps_json",
  "source_session_ids_json",
  "generated_by_agent",
  "generated_by_model",
  "prompt_version",
  "created_at",
  "calendar_key",
] as const satisfies readonly (keyof ReportSummaryRow)[];

/** Every summary read: the summary, its project's name and the zone label of its request's calendar. */
function summarySelect(walk: string): string {
  const columns = SUMMARY_COLUMNS.map((column) => `s.${column}`).join(", ");
  return `SELECT ${columns}, p.name AS project_name, r.time_zone AS time_zone FROM ${summaryJoin(walk)}`;
}

/** One summary by its key. */
const SUMMARY_BY_ID = `${summarySelect(throughIndex("sqlite_autoindex_report_summaries_1", "s"))} WHERE s.id = ?`;

/**
 * The summaries of a list newest first, through the index its narrowest filter leads: one request's, one project's,
 * or every summary's. The walk stops at the page; the other filters are checked on the rows it reads.
 */
function summaryListWalk(options: { projectId?: string; requestId?: string }): string {
  return throughIndex(
    options.requestId
      ? "idx_report_summaries_request_created"
      : options.projectId
        ? "idx_report_summaries_project_created"
        : "idx_report_summaries_created",
    "s",
  );
}

/** The rows a list of versions is made of: its source, its conditions and what they bind. */
interface SummaryListScope {
  from: string;
  where: string;
  parameters: Array<string | number>;
}

function summaryListScope(options: ReportSummaryQuery): SummaryListScope {
  const clauses = ["(s.project_id IS NULL OR p.status = 'tracked')"];
  const parameters: Array<string | number> = [];
  if (options.projectId) {
    clauses.push("s.project_id = ?");
    parameters.push(options.projectId);
  }
  if (options.scopeType) {
    clauses.push("r.scope_type = ?");
    parameters.push(options.scopeType);
  }
  addSynthesisRangeFilter(options, "s", clauses, parameters);
  if (options.requestId) {
    clauses.push("s.request_id = ?");
    parameters.push(options.requestId);
  }
  return { from: summaryJoin(summaryListWalk(options)), where: clauses.join(" AND "), parameters };
}

/** A version on the walk of a list; `place`: how many versions of the same instant the list has before it. */
type SummaryVersion = ReportGroup & { id: string; created_at: string; place: number };

/** Versions newest first. No ID is part of a cursor, so versions of one instant are told apart by their place. */
const SUMMARIES_BY_CREATED: KeysetSpec<SummaryVersion> = {
  ...KEYSET_CURSOR_SHAPES.reportSummaries,
  class: "display",
  columns: [
    { sql: "s.created_at", direction: "desc", kind: "timestamp", read: (row) => row.created_at },
    { sql: "place", direction: "asc", kind: "integer", read: (row) => row.place },
  ],
  defaultLimit: 20,
  maxLimit: 100,
};

type ResolvedSynthesisRange = { period: WorkReportPeriod; range: ClosedCalendarRange; instants: number[] };

/**
 * The period a synthesis request covers: a custom one needs both ends; otherwise the named period around `date`. The days
 * come from the same resolver as the report (`reportPeriods`), so a request and its report read the same range.
 */
function resolveSynthesisRange(
  input: { period: WorkReportPeriod; date?: string; from?: string; to?: string },
  timeZone: string,
): ResolvedSynthesisRange | CalendarRangeIssue {
  if ((input.from === undefined) !== (input.to === undefined) || (input.period === "custom" && !input.from)) {
    return calendarRangeIssue(
      "missing",
      input.from === undefined ? "from" : "to",
      "A custom report synthesis request needs both from and to dates.",
    );
  }
  const periods = reportPeriods({ ...input, period: input.period === "custom" ? "day" : input.period, timeZone });
  if (isCalendarRangeIssue(periods)) return periods;
  return { period: periods.period, range: periods.range, instants: periods.instants };
}

/** The idempotency key of the one retry of a request: a function of the retried request alone. */
function retryIdempotencyKey(requestId: string): string {
  return `retry:${requestId}`;
}

/** The id of that retry, by the same rule: two machines that each retried a request hold one retry once they merge. */
function retryRequestId(requestId: string): string {
  const hex = createHash("sha256").update(`report-retry:${requestId}`).digest("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join("-");
}

/** The group a request or a summary row belongs to. */
function groupOf(row: Record<(typeof REPORT_GROUP_COLUMNS)[number], string | null>): ReportGroup {
  return Object.fromEntries(REPORT_GROUP_COLUMNS.map((column) => [column, row[column]])) as ReportGroup;
}

function addSynthesisRangeFilter(
  options: { period?: WorkReportPeriod; date?: string; from?: string; to?: string },
  columnPrefix: "r" | "s",
  clauses: string[],
  parameters: Array<string | number>,
): void {
  if ((options.from === undefined) !== (options.to === undefined)) {
    throw new Error("Custom report synthesis queries need both from and to dates.");
  }
  if (options.from && options.to) {
    clauses.push(`${columnPrefix}.period = ?`, `${columnPrefix}.range_from = ?`, `${columnPrefix}.range_to = ?`);
    parameters.push("custom", options.from, options.to);
    return;
  }
  if (!options.period) {
    return;
  }
  clauses.push(`${columnPrefix}.period = ?`);
  parameters.push(options.period);
  if (options.date && options.period !== "custom") {
    const range = getReportRange(options.period, options.date);
    clauses.push(`${columnPrefix}.range_from = ?`, `${columnPrefix}.range_to = ?`);
    parameters.push(range.from, range.to);
  }
}

/** The list's order, `created_at DESC, id DESC`, as SQL compares text (UTF-8 bytes). */
function compareNewestFirst(left: ReportSummaryRow, right: ReportSummaryRow): number {
  return (
    Buffer.compare(Buffer.from(right.created_at), Buffer.from(left.created_at)) ||
    Buffer.compare(Buffer.from(right.id), Buffer.from(left.id))
  );
}

/** The fields both reads of a request map: every column but its source Sessions. */
function reportSynthesisRequestFields(
  row: ReportSynthesisRequestKeyFields,
): Omit<ReportSynthesisRequest, "sourceSessionIds"> {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    scopeType: row.scope_type,
    ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.project_name ? { projectName: row.project_name } : {}),
    period: row.period,
    range: { from: row.range_from, to: row.range_to },
    ...(row.time_zone ? { timeZone: row.time_zone } : {}),
    ...(row.calendar_key ? { calendarKey: row.calendar_key } : {}),
    status: row.status,
    requestedAt: row.requested_at,
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    ...(row.failure_reason ? { failureReason: row.failure_reason } : {}),
  };
}

function toReportSynthesisRequest(row: ReportSynthesisRequestRow): ReportSynthesisRequest {
  const { values, marks } = readFields("report_synthesis_requests", row, ["sourceSessionIds"]);
  return { ...reportSynthesisRequestFields(row), sourceSessionIds: values.sourceSessionIds ?? [], ...marks };
}

function toCountedReportSynthesisRequest(
  row: CountedReportSynthesisRequestRow,
): CountedSources<ReportSynthesisRequest> {
  return { ...reportSynthesisRequestFields(row), ...storedSourceCount(row) };
}

function toReportSummary(row: ReportSummaryRow, isCurrent: boolean): ReportSummary {
  const { values, marks } = readFields("report_summaries", row, [...REPORT_SECTION_KEYS, "sourceSessionIds"]);
  return {
    id: row.id,
    requestId: row.request_id,
    period: row.period,
    range: { from: row.range_from, to: row.range_to },
    ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.project_name ? { projectName: row.project_name } : {}),
    title: row.title,
    executiveSummary: row.executive_summary,
    themes: values.themes ?? [],
    highlights: values.highlights ?? [],
    verification: values.verification ?? [],
    comparison: values.comparison ?? [],
    risks: values.risks ?? [],
    decisions: values.decisions ?? [],
    nextSteps: values.nextSteps ?? [],
    sourceSessionIds: values.sourceSessionIds ?? [],
    generatedByAgent: row.generated_by_agent,
    ...(row.generated_by_model ? { generatedByModel: row.generated_by_model } : {}),
    promptVersion: row.prompt_version,
    createdAt: row.created_at,
    ...(row.time_zone ? { timeZone: row.time_zone } : {}),
    ...(row.calendar_key ? { calendarKey: row.calendar_key } : {}),
    isCurrent,
    ...marks,
  };
}

/** What the Agent sent, masked, as it is stored; a section it left out is empty. */
function maskedSummary(input: SaveReportSummaryInput) {
  return redactFields(
    {
      title: input.title.trim(),
      executiveSummary: input.executiveSummary.trim(),
      themes: input.themes ?? [],
      highlights: input.highlights,
      verification: input.verification ?? [],
      comparison: input.comparison ?? [],
      risks: input.risks,
      decisions: input.decisions,
      nextSteps: input.nextSteps,
      generatedByAgent: input.generatedByAgent.trim(),
      generatedByModel: input.generatedByModel?.trim(),
      promptVersion: input.promptVersion.trim(),
    },
    reportBlockShapes(),
  );
}

type MaskedSummary = ReturnType<typeof maskedSummary>["value"];

/** The Sessions more than one of the blocks cites. */
function citedByTwoBlocks(blocks: readonly ReportSummaryBlock[]): string[] {
  const owners = new Map<string, number>();
  for (const block of blocks)
    for (const id of new Set(block.sourceSessionIds)) owners.set(id, (owners.get(id) ?? 0) + 1);
  return [...owners].filter(([, count]) => count > 1).map(([sessionId]) => sessionId);
}

/** The blocks citing a Session the top-level list lacks. */
function blocksOutsideSources(input: SaveReportSummaryInput): ReportSummaryIncompleteSource[] {
  const listed = new Set(input.sourceSessionIds);
  return REPORT_SECTION_KEYS.flatMap((section) =>
    (input[section] ?? []).flatMap((block, blockIndex) => {
      const missingSessionIds = [...new Set(block.sourceSessionIds)].filter((id) => !listed.has(id));
      return missingSessionIds.length > 0 ? [{ section, blockIndex, missingSessionIds }] : [];
    }),
  );
}

/** The version a publish stores, by the parameters of its INSERT. */
function versionToStore(requestId: string, summary: MaskedSummary, sourceSessionIds: readonly string[]) {
  return {
    id: randomUUID(),
    requestId,
    title: summary.title,
    executiveSummary: summary.executiveSummary,
    themes: JSON.stringify(summary.themes),
    highlights: JSON.stringify(summary.highlights),
    verification: JSON.stringify(summary.verification),
    comparison: JSON.stringify(summary.comparison),
    risks: JSON.stringify(summary.risks),
    decisions: JSON.stringify(summary.decisions),
    nextSteps: JSON.stringify(summary.nextSteps),
    sourceSessionIds: JSON.stringify(sourceSessionIds),
    generatedByAgent: summary.generatedByAgent,
    generatedByModel: summary.generatedByModel ?? null,
    promptVersion: summary.promptVersion,
    createdAt: nowIso(),
  };
}

type VersionToStore = ReturnType<typeof versionToStore>;

function refuseOversizedVersion(version: VersionToStore): void {
  refuseOversizedRow(
    "report_summaries",
    {
      title: version.title,
      executive_summary: version.executiveSummary,
      themes_json: version.themes,
      highlights_json: version.highlights,
      verification_json: version.verification,
      comparison_json: version.comparison,
      risks_json: version.risks,
      decisions_json: version.decisions,
      next_steps_json: version.nextSteps,
      source_session_ids_json: version.sourceSessionIds,
    },
    (column) => column?.replace(/_json$/, "").replace(/_(.)/g, (_, letter: string) => letter.toUpperCase()) ?? "report",
    "report_summary",
  );
}

/** The ids one refusal names. */
const INVALID_SOURCE_LINES = 50;

export class ReportSynthesisService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly store: ReportSynthesisStoreReader,
  ) {}

  /** A list's project scope refused (unregistered, or not tracked for reports), or undefined when it may be read. */
  private skippedScope(projectId: string | undefined): SkippedReportResult | undefined {
    const scope = this.writeScope(projectId);
    return "outcome" in scope ? scope : undefined;
  }

  /** What a write of a report is for: its project or every one, or the answer that refuses the project. */
  private writeScope(
    projectId: string | null | undefined,
  ): WriteScope<{ projectId: string }> | Refusal<{ projectId: string }> {
    if (!projectId) return EVERY_PROJECT;
    const decision = this.store.checkProjectById(projectId);
    return decision.allowed ? forProject(decision) : refusal(decision, { projectId });
  }

  /** The one way a stored request is written: under the lock, its project asked again and stale requests recovered. */
  private writeRequest<Answer>(
    requestId: string,
    write: (row: ReportSynthesisRequestRow) => Answer,
  ): Answer | Refusal<{ projectId: string }> | ReportSynthesisRequestNotFoundResult {
    const scope = this.requestScope(requestId);
    if ("outcome" in scope) return scope;
    return writeFor(this.db, scope, UNDER_LOCK, () => {
      failStalledRequests(this.db, SYNTHESIS_REQUESTS);
      const row = this.readRequest(requestId);
      return row ? write(row) : { outcome: "not_found" as const, requestId };
    });
  }

  /** The partitions and checks of a request list: the project and status seek, the scope and report dates checked. */
  private requestListScope(options: ReportSynthesisRequestQuery): RequestListScope {
    const checks: string[] = [];
    const checkParameters: Array<string | number> = [];
    if (options.scopeType) {
      checks.push("r.scope_type = ?");
      checkParameters.push(options.scopeType);
    }
    addSynthesisRangeFilter(options, "r", checks, checkParameters);
    return {
      projectId: options.projectId,
      status: options.status,
      requestId: options.requestId,
      checks,
      checkParameters,
      checkFilter: keysetFilterOf({
        scopeType: options.scopeType,
        period: options.period,
        date: options.date,
        from: options.from,
        to: options.to,
      }),
    };
  }

  private readRequest(requestId: string): ReportSynthesisRequestRow | undefined {
    return this.db
      .prepare(
        `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_report_synthesis_requests_1", "r")}
         WHERE r.id = ?`,
      )
      .get(requestId) as ReportSynthesisRequestRow | undefined;
  }

  /** The scope of a stored request. Its project alone is read: its row holds every source id. */
  private requestScope(
    requestId: string,
  ): WriteScope<{ projectId: string }> | Refusal<{ projectId: string }> | ReportSynthesisRequestNotFoundResult {
    const row = this.db
      .prepare(
        `SELECT r.project_id FROM ${throughIndex("sqlite_autoindex_report_synthesis_requests_1", "r")} WHERE r.id = ?`,
      )
      .get(requestId) as { project_id: string | null } | undefined;
    return row ? this.writeScope(row.project_id) : { outcome: "not_found", requestId };
  }

  private readRequestByKey(idempotencyKey: string): ReportSynthesisRequestRow | undefined {
    return this.db
      .prepare(
        `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_report_synthesis_requests_2", "r")}
         WHERE r.idempotency_key = ?`,
      )
      .get(idempotencyKey) as ReportSynthesisRequestRow | undefined;
  }

  /**
   * The one create path (a new request and a retry): stores the calendar and its key, and the Sessions completed inside
   * the calendar's range. Runs inside the caller's write transaction.
   */
  private insertRequest(input: {
    id: string;
    idempotencyKey: string;
    projectId: string | null;
    period: WorkReportPeriod;
    range: { from: string; to: string };
    timeZone: string;
    instants: number[];
  }): ReportSynthesisRequestRow {
    const { id } = input;
    const calendarJson = serializeReportCalendar(input.instants);
    const periods = reportPeriodsFromCalendar({
      timeZone: input.timeZone,
      period: input.period,
      range: input.range,
      instants: input.instants,
    });
    const sourceSessionIds = JSON.stringify(
      this.store.listReportIds({ completedIn: periods.range, projectId: input.projectId ?? undefined }),
    );
    refuseOversizedRow(
      "report_synthesis_requests",
      { source_session_ids_json: sourceSessionIds },
      () => "sourceSessionIds",
      "report_request",
    );
    this.db
      .prepare(
        `INSERT INTO report_synthesis_requests (
           id, idempotency_key, scope_type, project_id, period, range_from, range_to, time_zone, calendar_json,
           calendar_key, status, requested_at, source_session_ids_json
         ) VALUES (@id, @idempotencyKey, @scopeType, @projectId, @period, @rangeFrom, @rangeTo, @timeZone, @calendarJson,
                   @calendarKey, 'pending', @requestedAt, @sourceSessionIds)`,
      )
      .run({
        id,
        idempotencyKey: input.idempotencyKey,
        scopeType: input.projectId ? "project" : "all",
        projectId: input.projectId,
        period: input.period,
        rangeFrom: input.range.from,
        rangeTo: input.range.to,
        timeZone: input.timeZone,
        calendarJson,
        calendarKey: reportCalendarKey(calendarJson),
        requestedAt: nowIso(),
        sourceSessionIds,
      });
    const row = this.readRequest(id);
    if (!row) throw new Error("Report synthesis request was inserted but could not be loaded.");
    return row;
  }

  /**
   * Whether a request with this key already answers `input`: everything the input resolves to without the clock or the
   * host is compared — the period, a stated date or range, and a stated zone as the key of its calendar over the stored
   * range. An omitted date, an omitted zone, and a zone against a request with no calendar are not compared.
   */
  private sameStatedRequest(
    existing: ReportSynthesisRequestRow,
    input: CreateReportSynthesisRequestInput,
    resolved: ResolvedSynthesisRange,
  ): boolean {
    if (existing.period !== resolved.period) return false;
    const statedDates = input.date !== undefined || input.from !== undefined || input.to !== undefined;
    if (statedDates && (existing.range_from !== resolved.range.from || existing.range_to !== resolved.range.to)) {
      return false;
    }
    if (input.timeZone === undefined || existing.calendar_key === null) return true;
    const instants = reportCalendarInstants(readingZone(input.timeZone), existing.period, {
      from: existing.range_from,
      to: existing.range_to,
    });
    return instants !== undefined && reportCalendarKey(serializeReportCalendar(instants)) === existing.calendar_key;
  }

  private readSummary(summaryId: string): ReportSummaryRow | undefined {
    return this.db.prepare(SUMMARY_BY_ID).get(summaryId) as ReportSummaryRow | undefined;
  }

  /** A group's open request (pending or processing), else its latest, by (requested_at, id), in the caller's snapshot. */
  private latestRequestOf(group: ReportGroup, marked: AsMarked): ReportSynthesisRequestRow | undefined {
    // Both read the group from its newest request on, in the order of the index; an empty group ends with the outer one.
    const newestOfGroup = (chosen: string, condition = "") => `(SELECT ${chosen}
        FROM ${throughIndex("idx_report_synthesis_requests_scope", "r")}
        WHERE ${reportGroupParametersSql("r")} ${condition} ORDER BY r.requested_at DESC, r.id DESC LIMIT 1)`;
    const open = `AND ${TOLD_STATUS_SQL} IN ${openStatusSql("report_synthesis_requests")}`;
    const parameters = reportGroupParameters(group);
    const latest = this.db
      .prepare(
        `SELECT t.*, ${PROJECT_NAME_SQL("t")} AS project_name
         FROM ${byRowid("report_synthesis_requests", "t")}
         WHERE t.rowid = ${newestOfGroup(`COALESCE(${newestOfGroup("r.rowid", open)}, r.rowid)`)}`,
      )
      .get(...parameters, idListJson(marked.stalled), ...parameters) as ReportSynthesisRequestRow | undefined;
    return latest && marked.row(latest);
  }

  /** The versions of a list newest first, from the place after `from` (a key of `SUMMARIES_BY_CREATED`) on. */
  private *summaryVersions(
    { from: source, where, parameters }: SummaryListScope,
    from: readonly CursorValue[] | undefined,
  ): Generator<SummaryVersion> {
    const [createdAt, passed] = from ?? [];
    const rows = this.db
      .prepare(
        `SELECT s.id, s.created_at, ${REPORT_GROUP_COLUMNS.map((column) => `s.${column}`).join(", ")}
         FROM ${source}
         WHERE ${where}${createdAt === undefined ? "" : " AND s.created_at <= ?"}
         ORDER BY s.created_at DESC, s.id DESC`,
      )
      .iterate(...parameters, ...(createdAt === undefined ? [] : [createdAt])) as IterableIterator<
      Omit<SummaryVersion, "place">
    >;
    let place = 0;
    let instant: string | undefined;
    for (const row of rows) {
      place = row.created_at === instant ? place + 1 : 0;
      instant = row.created_at;
      if (instant !== createdAt || place > Number(passed)) yield { ...row, place };
    }
  }

  /** The versions that are the current one of their group; a group's head is read once. */
  private *headsOf(versions: Iterable<SummaryVersion>): Generator<SummaryVersion> {
    const heads = new Map<string, string | undefined>();
    for (const version of versions) {
      const group = groupOf(version);
      const key = JSON.stringify(REPORT_GROUP_COLUMNS.map((column) => group[column]));
      if (!heads.has(key)) heads.set(key, reportGroupUnreplaced(this.db, group)[0]);
      if (heads.get(key) === version.id) yield version;
    }
  }

  /** The current version of each group, keyed by the group's columns. */
  private currentOfGroups(rows: readonly ReportSummaryRow[]): Set<string> {
    const current = new Set<string>();
    const seen = new Set<string>();
    for (const row of rows) {
      const group = groupOf(row);
      const key = JSON.stringify(REPORT_GROUP_COLUMNS.map((column) => group[column]));
      if (seen.has(key)) continue;
      seen.add(key);
      const head = reportGroupUnreplaced(this.db, group)[0];
      if (head !== undefined) current.add(head);
    }
    return current;
  }

  /** A request's versions: the first by the group's order (unreplaced first, then newest) and how many exist. */
  private requestVersions(request: ReportSynthesisRequestRow): { first?: ReportSummary; count: number } {
    const rows = this.db
      .prepare(
        `${summarySelect(throughIndex("idx_report_summaries_request_created", "s"))}
         WHERE s.request_id = ? ORDER BY s.created_at DESC, s.id DESC`,
      )
      .all(request.id) as ReportSummaryRow[];
    if (rows.length === 0) return { count: 0 };
    const unreplacedIds = reportGroupUnreplaced(this.db, groupOf(rows[0]!));
    const byId = new Map(rows.map((row) => [row.id, row] as const));
    const firstId = unreplacedIds.find((id) => byId.has(id)) ?? rows[0]!.id;
    return { first: toReportSummary(byId.get(firstId)!, firstId === unreplacedIds[0]), count: rows.length };
  }

  /** The answer to a publish for a request that is no longer open. */
  private publishedAnswer(
    row: ReportSynthesisRequestRow,
    redactions: Extract<SaveReportSummaryResult, { outcome: "report_summary_saved" }>["redactions"],
  ): SaveReportSummaryResult {
    if (row.status === "completed") {
      const { first } = this.requestVersions(row);
      if (first)
        return {
          outcome: "report_summary_saved",
          duplicate: true,
          summary: first,
          ...this.replacedIn(first.id),
          redactions,
        };
      return {
        outcome: "report_summary_request_not_ready",
        requestId: row.id,
        status: row.status,
        reason: REASON_ZH.summaryVersionGone,
      };
    }
    return {
      outcome: "report_summary_request_not_ready",
      requestId: row.id,
      status: row.status,
      reason:
        row.status === "failed"
          ? "The report synthesis request failed or timed out. Retry the request before saving a summary."
          : "The report synthesis request was superseded by a retry and can no longer accept a summary.",
    };
  }

  /** The request this key opened before, or a conflict when it names another one; undefined for a new key. */
  private requestOfKey(
    idempotencyKey: string,
    projectId: string | null,
    input: CreateReportSynthesisRequestInput,
    resolved: ResolvedSynthesisRange,
  ): CreateReportSynthesisRequestResult | undefined {
    const existingRow = this.readRequestByKey(idempotencyKey);
    if (!existingRow) return undefined;
    // A key names one request; another scope, period, date or calendar is neither returned nor a duplicate.
    if (existingRow.project_id !== projectId || !this.sameStatedRequest(existingRow, input, resolved)) {
      return {
        outcome: "idempotency_conflict",
        idempotencyKey,
        reason: REASON_ZH.synthesisKeyTaken,
      };
    }
    return {
      outcome: "report_synthesis_request",
      duplicate: true,
      request: toReportSynthesisRequest(asMarkedAt(this.db, SYNTHESIS_REQUESTS).row(existingRow)),
    };
  }

  public createReportSynthesisRequest(input: CreateReportSynthesisRequestInput): CreateReportSynthesisRequestResult {
    const scope = this.writeScope(input.projectId);
    if ("outcome" in scope) return scope;
    return this.createRequestFor(scope, input);
  }

  /** A request for a scope the caller has decided, which `projectId` names. */
  public createRequestFor<Identity extends object>(
    scope: WriteScope<Identity>,
    input: CreateReportSynthesisRequestInput,
  ): CreateReportSynthesisRequestResult | Refusal<Identity> {
    // Before the replay, which writes nothing and so tells a request as it is stored.
    failStalledRequests(this.db, SYNTHESIS_REQUESTS);
    const projectId = input.projectId || null;
    const timeZone = readingZone(input.timeZone);
    const idempotencyKey = input.idempotencyKey?.trim() || randomUUID();
    // The calendar is computed here, once, and stored: the Agent's context, the Session list and the saved summary read
    // the same instants later, whatever zone rules the reading process has.
    const admit = () => admitting(this.db, scope, () => resolveSynthesisRange(input, timeZone));
    const replay = ({ read: resolved }: { read: ReturnType<typeof resolveSynthesisRange> }) =>
      isCalendarRangeIssue(resolved) ? undefined : this.requestOfKey(idempotencyKey, projectId, input, resolved);
    return writeAdmitted(this.db, admit, replay, ({ read: resolved }): CreateReportSynthesisRequestResult => {
      if (isCalendarRangeIssue(resolved)) return resolved;
      const { period, range, instants } = resolved;
      const row = this.insertRequest({
        id: randomUUID(),
        idempotencyKey,
        projectId,
        period,
        range: { from: range.from, to: range.to },
        timeZone: range.timeZone,
        instants,
      });
      return { outcome: "report_synthesis_request", duplicate: false, request: toReportSynthesisRequest(row) };
    });
  }

  /** The newest requests with their source Session IDs (a first page of the list, without a budget), for the Web. */
  public listReportSynthesisRequests(options: ReportSynthesisRequestQuery = {}): ReportSynthesisRequestListQueryResult {
    failStalledRequests(this.db, SYNTHESIS_REQUESTS, { projectId: options.projectId });
    const skipped = this.skippedScope(options.projectId);
    if (skipped) return skipped;
    const page = readRequestPage<ReportSynthesisRequestRow>(
      this.db,
      "report_synthesis_requests",
      this.requestListScope(options),
      { limit: options.limit ?? 20 },
    );
    if ("outcome" in page) throw new Error("A first page has no cursor to refuse.");
    return { outcome: "report_synthesis_requests", requests: page.items.map(toReportSynthesisRequest) };
  }

  /**
   * The newest open (pending or processing) requests a context block shows: those of the project (which the context checked) and of no project, or
   * every tracked project's and no project's when none is given. Two partitions per project (`readRequestPage`), not
   * one per status, and `limit` rows.
   */
  public listOpenReportSynthesisRequests(projectId: string | undefined, limit: number): ReportSynthesisRequest[] {
    failStalledRequests(this.db, SYNTHESIS_REQUESTS);
    const page = readRequestPage<ReportSynthesisRequestRow>(
      this.db,
      "report_synthesis_requests",
      {
        projectId,
        withNoProject: true,
        statuses: OPEN_STATUSES.report_synthesis_requests,
        checks: [],
        checkParameters: [],
        checkFilter: {},
      },
      { limit },
    );
    if ("outcome" in page) throw new Error("A first page has no cursor to refuse.");
    return page.items.map(toReportSynthesisRequest);
  }

  /**
   * The requests newest first, by cursor (`readAgentRequestPage`): each page cut by its answer's budget when one is
   * given, the exact total beside the first. A project is checked first; the report filters are checks on each request
   * the walk finds. A request carries the count of its source Sessions (`json_array_length`), not their IDs: no column
   * it reads grows with the request's period, so a page's read is bounded by the read budget `synthesis.requests`
   * (read-budget.ts).
   */
  public listReportSynthesisRequestsByCursor(
    options: ReportSynthesisRequestCursorQuery = {},
  ): ReportSynthesisRequestCursorResult {
    failStalledRequests(this.db, SYNTHESIS_REQUESTS, { projectId: options.projectId });
    const skipped = this.skippedScope(options.projectId);
    if (skipped) return skipped;
    const page = readAgentRequestPage(this.db, "report_synthesis_requests", this.requestListScope(options), {
      ...options,
      toRequest: toCountedReportSynthesisRequest,
    });
    return "outcome" in page ? page : { outcome: "report_synthesis_requests", ...page };
  }

  /**
   * What the report shows for one scope and dates: the viewer's group is the one whose calendar the viewer's zone gives
   * these dates (the key create stores), and every read below seeks a group by its columns, so no list limit or zone
   * label decides it. Not-recorded (calendar-less) versions and requests stand in when the viewer's group has none.
   */
  public getReportSynthesisState(query: ReportSynthesisStateQuery): ReportSynthesisStateQueryResult {
    failStalledRequests(this.db, SYNTHESIS_REQUESTS, { projectId: query.projectId });
    if (query.projectId) {
      const decision = this.store.checkProjectById(query.projectId);
      if (!decision.allowed || !decision.project) {
        return refusal(
          decision,
          { projectId: query.projectId },
          "Project reporting is not enabled for this tracking state.",
        );
      }
    }
    const resolved = resolveSynthesisRange(query, readingZone(query.timeZone));
    if (isCalendarRangeIssue(resolved)) return resolved;
    const calendarKey = reportCalendarKey(serializeReportCalendar(resolved.instants));
    const dates: Omit<ReportGroup, "calendar_key"> = {
      project_id: query.projectId ?? null,
      period: resolved.period,
      range_from: resolved.range.from,
      range_to: resolved.range.to,
    };
    const viewer: ReportGroup = { ...dates, calendar_key: calendarKey };
    const legacy: ReportGroup = { ...dates, calendar_key: null };
    const keys = (
      this.db
        .prepare(
          `SELECT DISTINCT s.calendar_key FROM report_summaries s
           WHERE s.project_id IS ? AND s.period = ? AND s.range_from = ? AND s.range_to = ?`,
        )
        .all(dates.project_id, dates.period, dates.range_from, dates.range_to) as Array<{ calendar_key: string | null }>
    ).map((row) => row.calendar_key);
    const heads = new Map<string | null, ReportSummaryRow>();
    for (const key of keys) {
      const head = reportGroupUnreplaced(this.db, { ...dates, calendar_key: key })[0];
      const row = head === undefined ? undefined : this.readSummary(head);
      if (row) heads.set(key, row);
    }
    const shownKey = heads.has(calendarKey) ? calendarKey : heads.has(null) ? null : undefined;
    const shown = shownKey === undefined ? undefined : heads.get(shownKey);
    const request = runReadTransaction(this.db, () => {
      const marked = asMarkedAt(this.db, SYNTHESIS_REQUESTS, { projectId: query.projectId });
      return this.latestRequestOf(viewer, marked) ?? this.latestRequestOf(legacy, marked);
    });
    return {
      outcome: "report_synthesis_state",
      calendarKey,
      ...(shown ? { summary: toReportSummary(shown, true) } : {}),
      ...(request ? { request: toReportSynthesisRequest(request) } : {}),
      otherSummaries: [...heads.entries()]
        .filter(([key]) => key !== shownKey)
        .map(([, row]) => row)
        .sort((left, right) => compareNewestFirst(left, right))
        .map((row) => toReportSummary(row, true)),
    };
  }

  public getReportSynthesisRequest(requestId: string): ReportSynthesisRequestLookupResult {
    failStalledRequests(this.db, SYNTHESIS_REQUESTS);
    const row = runReadTransaction(this.db, () => {
      const stored = this.readRequest(requestId);
      return stored && asMarkedAt(this.db, SYNTHESIS_REQUESTS).row(stored);
    });
    if (!row) return { outcome: "not_found", requestId };
    const skipped = this.skippedScope(row.project_id ?? undefined);
    if (skipped) return skipped;
    const { first, count } = this.requestVersions(row);
    const result: ReportSynthesisRequestDetailResult = {
      outcome: "report_synthesis_request_detail",
      request: toReportSynthesisRequest(row),
      summaryCount: count,
    };
    if (first) {
      result.summary = first;
    }
    return result;
  }

  /**
   * A new attempt for a failed or cancelled request, through the one create path: the same project, period and dates,
   * the stored calendar (or, for a request with none, one computed as for a new request: the stated zone, else the
   * server's), and the Session list computed again.
   */
  public retryReportSynthesisRequest(
    requestId: string,
    options: { timeZone?: string } = {},
  ): RetryReportSynthesisRequestResult {
    return this.writeRequest(requestId, (row): RetryReportSynthesisRequestResult => {
      const request = toReportSynthesisRequest(row);
      if (request.status !== "failed" && request.status !== "cancelled") {
        return {
          outcome: "report_synthesis_retry_rejected",
          requestId,
          status: request.status,
          reason:
            request.status === "processing"
              ? "The report synthesis request is still processing. Wait for the timeout recovery or let the Agent finish before retrying."
              : "Only failed or cancelled report synthesis requests can be retried.",
        };
      }

      const range = { from: row.range_from, to: row.range_to };
      const stored = storedCalendar(row);
      // The zone still says which calendar it was, where nobody can read its instants.
      const kept = stored.kind === "absent" ? null : row.time_zone;
      const timeZone = kept ?? readingZone(options.timeZone);
      const instants =
        stored.kind === "value" ? [...stored.value.instants] : reportCalendarInstants(timeZone, row.period, range);
      if (!instants) {
        return {
          outcome: "report_synthesis_retry_rejected",
          requestId,
          status: request.status,
          reason: "The request's period is too early to have a calendar.",
        };
      }
      const nextId = retryRequestId(row.id);
      const retryKey = retryIdempotencyKey(row.id);
      // A request is retried once: the retry's key is a function of the retried request, so the transition below
      // changes a row only while no retry of it exists, and the key's UNIQUE constraint backs that up.
      const superseded = this.db
        .prepare(
          `UPDATE report_synthesis_requests
           SET status = 'cancelled', failure_reason = ?,
             completed_at = ${advancedAtSql("report_synthesis_requests", "@now")}
           WHERE id = ? AND status IN ('failed', 'cancelled')
             AND NOT EXISTS (SELECT 1 FROM report_synthesis_requests WHERE idempotency_key = ?)`,
        )
        .run({ now: nowIso() }, `Superseded by retry request ${nextId}.`, row.id, retryKey);
      if (Number(superseded.changes) === 0) {
        const earlier = this.readRequestByKey(retryKey);
        if (
          earlier &&
          REPORT_GROUP_COLUMNS.every((column) => column === "calendar_key" || earlier[column] === row[column])
        ) {
          return {
            outcome: "report_synthesis_request_retried",
            duplicate: true,
            previousRequestId: row.id,
            request: toReportSynthesisRequest(earlier),
          };
        }
        const now = this.readRequest(row.id);
        return {
          outcome: "report_synthesis_retry_rejected",
          requestId,
          status: now?.status ?? row.status,
          reason: REASON_ZH.synthesisRetryRejected,
        };
      }
      const nextRow = this.insertRequest({
        id: nextId,
        idempotencyKey: retryKey,
        projectId: row.project_id,
        period: row.period,
        range,
        timeZone,
        instants,
      });
      return {
        outcome: "report_synthesis_request_retried",
        duplicate: false,
        previousRequestId: row.id,
        request: toReportSynthesisRequest(nextRow),
      };
    });
  }

  public cancelReportSynthesisRequest(requestId: string): CancelReportSynthesisRequestResult {
    return this.writeRequest(requestId, (row): CancelReportSynthesisRequestResult => {
      const request = toReportSynthesisRequest(row);
      if (request.status === "cancelled") {
        return { outcome: "report_synthesis_request_cancelled", duplicate: true, request };
      }
      if (!isWorkableStatus("report_synthesis_requests", request.status)) {
        return {
          outcome: "report_synthesis_cancel_rejected",
          requestId,
          status: request.status,
          reason: REASON_ZH.synthesisNotCancellable,
        };
      }

      this.db
        .prepare(
          `UPDATE report_synthesis_requests
         SET status = 'cancelled', failure_reason = ?,
           completed_at = ${advancedAtSql("report_synthesis_requests", "@now")}
         WHERE id = ? AND status IN ${openStatusSql("report_synthesis_requests")}`,
        )
        .run({ now: nowIso() }, "使用者取消這次報告提煉；既有摘要與歷史版本保留。", requestId);
      const nextRow = this.db
        .prepare(
          `SELECT r.*, ${PROJECT_NAME_SQL("r")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_report_synthesis_requests_1", "r")}
         WHERE r.id = ?`,
        )
        .get(requestId) as ReportSynthesisRequestRow;
      return {
        outcome: "report_synthesis_request_cancelled",
        duplicate: false,
        request: toReportSynthesisRequest(nextRow),
      };
    });
  }

  public getReportSynthesisContext(options: ReportSynthesisContextQuery): ReportSynthesisContextQueryResult {
    const { requestId } = options;
    const scope = this.requestScope(requestId);
    if ("outcome" in scope) return scope;
    return readContext(
      this.db,
      SYNTHESIS_REQUESTS,
      scope,
      requestId,
      (now) => this.claim(requestId, now),
      () => this.contextOf(options),
    );
  }

  public saveReportSummary(input: SaveReportSummaryInput): SaveReportSummaryResult {
    return this.writeRequest(input.requestId, (row): SaveReportSummaryResult => {
      const masked = maskedSummary(input);
      if (!isWorkableStatus("report_synthesis_requests", row.status)) {
        return this.publishedAnswer(row, masked.redactions);
      }
      const request = toReportSynthesisRequest(row);
      const refused = this.refusedSummary(input, masked.value, request);
      if (refused) return refused;
      const version = versionToStore(request.id, masked.value, [...new Set(input.sourceSessionIds)]);
      this.publishVersion(version);
      const summaryRow = this.db.prepare(SUMMARY_BY_ID).get(version.id) as ReportSummaryRow;
      return {
        outcome: "report_summary_saved",
        duplicate: false,
        summary: toReportSummary(summaryRow, true),
        ...this.replacedIn(version.id),
        redactions: masked.redactions,
      };
    });
  }

  private replacedIn(summaryId: string): { replacesManualText?: true } {
    return replacesManualText(this.db, summaryId) ? { replacesManualText: true } : {};
  }

  /** Everything wrong with a summary for `request`, answered at once, so one corrected resend is enough. */
  private refusedSummary(
    input: SaveReportSummaryInput,
    masked: MaskedSummary,
    request: ReportSynthesisRequest,
  ): ReportSummaryBlocksInvalidResult | ReportSummarySourcesIncompleteResult | undefined {
    const byWork = masked.promptVersion === WORK_REPORT_PROMPT_VERSION;
    const cited = new Set([
      ...input.sourceSessionIds,
      ...REPORT_SECTION_KEYS.flatMap((section) => (input[section] ?? []).flatMap((block) => block.sourceSessionIds)),
    ]);
    const invalidSources = this.invalidSources(cited, request);
    if (byWork) {
      for (const sessionId of citedByTwoBlocks(masked.highlights))
        invalidSources.push({ sessionId, problem: "in_two_blocks" });
    }
    const problems = byWork ? workReportProblems(masked) : [];
    const incompleteBlocks = blocksOutsideSources(input);
    if (problems.length > 0 || invalidSources.length > 0) {
      return {
        outcome: "report_summary_blocks_invalid",
        requestId: request.id,
        problems,
        invalidSources: invalidSources.slice(0, INVALID_SOURCE_LINES),
        invalidSourcesOmitted: Math.max(0, invalidSources.length - INVALID_SOURCE_LINES),
        incompleteBlocks,
        reason:
          "Nothing was saved and the request is still open; fix all of this and resend with the same requestId. Take every invalidSources id (not_in_request, not_available, voided, in_progress or after_request) out of every block and out of sourceSessionIds; leave an in_two_blocks id in one highlights block only; then drop a highlights block left without a source. A report written by work keeps themes, verification, comparison and nextSteps empty, every highlights block cites at least one source, and no source appears in two highlights blocks (blockIndex is 0-based). Every id a block cites must also be in sourceSessionIds (incompleteBlocks).",
      };
    }
    if (incompleteBlocks.length > 0) {
      return {
        outcome: "report_summary_sources_incomplete",
        requestId: request.id,
        incompleteBlocks,
        reason:
          "Every block's sourceSessionIds must also appear in the top-level sourceSessionIds. Nothing was saved and the request is still open: add the listed missingSessionIds to the top-level sourceSessionIds (or remove them from that block; blockIndex is 0-based) and resend with the same requestId.",
      };
    }
    return undefined;
  }

  /** Completes the request, which the caller's transaction read as open, and stores its version. */
  private publishVersion(version: VersionToStore): void {
    this.db
      .prepare(
        `UPDATE report_synthesis_requests SET status = 'completed', completed_at = ?, failure_reason = NULL
           WHERE id = ? AND status IN ${openStatusSql("report_synthesis_requests")}`,
      )
      .run(version.createdAt, version.requestId);
    const group = groupOf(
      this.db
        .prepare(`SELECT ${REPORT_GROUP_COLUMNS.join(", ")} FROM report_synthesis_requests WHERE id = ?`)
        .get(version.requestId) as ReportGroup,
    );
    const replaced = reportGroupUnreplaced(this.db, group);
    refuseOversizedVersion(version);
    // The version's scope is its request's, copied by SQL from the request row.
    this.db
      .prepare(
        `INSERT INTO report_summaries (
             id, request_id, period, range_from, range_to, project_id, calendar_key, title, executive_summary,
             themes_json, highlights_json, verification_json, comparison_json, risks_json, decisions_json,
             next_steps_json, source_session_ids_json,
             generated_by_agent, generated_by_model, prompt_version, created_at
           ) SELECT
             @id, r.id, r.period, r.range_from, r.range_to, r.project_id, r.calendar_key, @title, @executiveSummary,
             @themes, @highlights, @verification, @comparison, @risks, @decisions, @nextSteps, @sourceSessionIds,
             @generatedByAgent, @generatedByModel, @promptVersion, @createdAt
           FROM report_synthesis_requests r WHERE r.id = @requestId`,
      )
      .run(version);
    // One record per version this publish saw as unreplaced: the new version replaces each of them.
    const record = this.db.prepare(
      `INSERT INTO report_summary_replacements
           (id, replaced_id, replaced_by_id, project_id, period, range_from, range_to, calendar_key)
         SELECT json_array(?1, s.id), ?1, s.id, s.project_id, s.period, s.range_from, s.range_to, s.calendar_key
         FROM report_summaries s WHERE s.id = ?2`,
    );
    for (const replacedId of replaced) record.run(replacedId, version.id);
  }

  /** The cited Sessions that cannot be sources of a summary of `request`, each with why. */
  private invalidSources(
    cited: ReadonlySet<string>,
    request: ReportSynthesisRequest,
  ): ReportSummaryBlocksInvalidResult["invalidSources"] {
    // Where nobody can read the list, each Session of the request's scope may be on it.
    const requested = request.unreadable ? cited : new Set(request.sourceSessionIds);
    const rows = this.db
      .prepare(
        `SELECT ids.value AS id, s.id IS NOT NULL AND ${TRACKED_PROJECT_SQL("s")}
             AND (?3 IS NULL OR s.project_id = ?3) AS available,
           s.voided_at IS NOT NULL AS voided, ${SESSION_NOT_IN_PROGRESS_SQL} AS finished,
           s.completed_at <= ?2 OR s.updated_at <= ?2 AS before
         FROM json_each(?1) ids LEFT JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
      )
      .all(
        idListJson([...cited].filter((id) => requested.has(id))),
        request.requestedAt,
        request.unreadable ? (request.projectId ?? null) : null,
      ) as Array<{
      id: string;
      available: number | null;
      voided: number;
      finished: number;
      before: number;
    }>;
    const why = new Map<string, ReportSummarySourceProblem>(
      rows.flatMap((row) => {
        const problem: ReportSummarySourceProblem | undefined = !row.available
          ? "not_available"
          : row.voided
            ? "voided"
            : !row.finished
              ? "in_progress"
              : row.before
                ? undefined
                : "after_request";
        return problem ? [[row.id, problem] as const] : [];
      }),
    );
    return [...cited].flatMap((sessionId) => {
      const problem = requested.has(sessionId) ? why.get(sessionId) : "not_in_request";
      return problem ? [{ sessionId, problem }] : [];
    });
  }

  /** `current` holds the current version of the report's group, from a caller whose snapshot has read it. */
  public getReportSummaryById(summaryId: string, current?: ReadonlySet<string>): ReportSummary | undefined {
    const row = this.db
      .prepare(`${SUMMARY_BY_ID} AND (s.project_id IS NULL OR p.status = 'tracked')`)
      .get(summaryId) as ReportSummaryRow | undefined;
    return row ? toReportSummary(row, (current ?? this.currentOfGroups([row])).has(row.id)) : undefined;
  }

  public listReportSummaries(options: ReportSummaryQuery = {}): ReportSummaryQueryResult {
    if (options.projectId) {
      const project = this.store.getProjectById(options.projectId);
      if (!project) {
        return refusal(undefined, { projectId: options.projectId }, "Project is not registered.");
      }
      const decision = this.store.checkProjectById(project.id);
      if (!decision.allowed || !decision.project) {
        return refusal(
          decision,
          { projectId: project.id },
          "Project reporting is not enabled for this tracking state.",
        );
      }
    }

    return runReadTransaction(this.db, () => {
      const currentOnly = options.currentOnly !== false;
      const scope = summaryListScope(options);
      const { projectId, requestId, scopeType, period, date, from, to } = options;
      const page = runKeysetRows(
        this.db,
        SUMMARIES_BY_CREATED,
        {
          cursor: options.cursor,
          limit: options.limit,
          filter: keysetFilterOf({ projectId, requestId, scopeType, period, date, from, to, currentOnly }),
        },
        (plan) => {
          const versions = this.summaryVersions(scope, plan.from);
          return currentOnly ? this.headsOf(versions) : versions;
        },
      );
      if ("outcome" in page) return page;
      const rows = this.db
        .prepare(
          `${summarySelect(`${byIdList("sqlite_autoindex_report_summaries_1", "s")} ON s.id = ids.value`)}
           ORDER BY s.created_at DESC, s.id DESC`,
        )
        .all(idListJson(page.items.map(({ id }) => id))) as ReportSummaryRow[];
      const current = currentOnly ? undefined : this.currentOfGroups(rows);
      const count = () =>
        (
          this.db
            .prepare(`SELECT COUNT(*) AS total FROM ${scope.from} WHERE ${scope.where}`)
            .get(...scope.parameters) as { total: number }
        ).total;
      return {
        outcome: "report_summaries",
        summaries: rows.map((row) => toReportSummary(row, current?.has(row.id) ?? true)),
        completeness: page.completeness,
        // How many groups there are is known only by reading every version: a list of the current ones gives no total.
        ...(currentOnly ? {} : firstPageTotal(options.cursor, page, count)),
      };
    });
  }

  public deleteReportSummary(summaryId: string): DeleteReportSummaryResult {
    const row = this.db.prepare(SUMMARY_BY_ID).get(summaryId) as ReportSummaryRow | undefined;
    if (!row) {
      return { outcome: "not_found", summaryId };
    }

    const scope = this.writeScope(row.project_id);
    if ("outcome" in scope) return scope;

    // Any version can be removed. Its records stay: a missing version is passed through, so what replaced it still
    // replaces what it replaced.
    return writeFor(this.db, scope, UNDER_LOCK, (): DeleteReportSummaryResult => {
      const deleted = this.db.prepare("DELETE FROM report_summaries WHERE id = ? RETURNING id").get(summaryId);
      return deleted
        ? { outcome: "report_summary_deleted", summaryId, deleted: true }
        : { outcome: "not_found", summaryId };
    });
  }

  /** Undefined while the request is pending. */
  private contextOf(options: ReportSynthesisContextQuery): ReportSynthesisContextQueryResult | undefined {
    const found = this.requestForContext(options.requestId);
    if ("outcome" in found) return found;
    const { request, calendar } = found;
    if (request.status === "pending") return undefined;

    const scope = { projectId: request.projectId, requestedAt: request.requestedAt };
    if (options.cursor !== undefined)
      return this.sourcePage({ request, ...unreadableSourcesNotice(request) }, scope, options);
    const first = this.firstPageFrame(request, calendar, scope);
    return "outcome" in first ? first : this.sourcePage(first.frame, scope, options, first.evidenceRows);
  }

  /** The request a context read names and its stored calendar, when its sources may be read. */
  private requestForContext(
    requestId: string,
  ):
    | { request: ReportSynthesisRequest; calendar: StoredReportCalendar }
    | ReportSynthesisRequestNotFoundResult
    | ReportSynthesisRequestNotReadyResult {
    const row = this.readRequest(requestId);
    if (!row) return { outcome: "not_found", requestId };
    const request = toReportSynthesisRequest(row);
    if (request.status === "cancelled") {
      return {
        outcome: "report_synthesis_request_not_ready",
        request,
        reason: REASON_ZH.synthesisCancelled,
      };
    }
    const calendar = storedCalendar(row);
    if (calendar.kind !== "value") {
      return {
        outcome: "report_synthesis_request_not_ready",
        request,
        reason:
          calendar.kind === "unreadable" ? REASON_ZH.synthesisCalendarUnreadable : REASON_ZH.synthesisWithoutCalendar,
      };
    }
    if (request.status === "failed") {
      return {
        outcome: "report_synthesis_request_not_ready",
        request,
        reason: request.failureReason ?? SYNTHESIS_REQUESTS.failureReason,
      };
    }
    return { request, calendar: calendar.value };
  }

  private claim(requestId: string, now: string): void {
    this.db
      .prepare(
        // `read_revision` is the counter before this write, so a source changed later has a greater `content_seq`.
        `UPDATE report_synthesis_requests SET status = 'processing', started_at = ?,
           read_revision = (SELECT data_revision FROM change_revisions WHERE singleton = 1)
         WHERE id = ? AND status = 'pending'`,
      )
      .run(now, requestId);
  }

  /** The first page frames its sources with the period's block and the coverage; a cursor page reads neither. */
  private firstPageFrame(
    request: ReportSynthesisRequest,
    calendar: StoredReportCalendar,
    scope: ReportSourceScope,
  ):
    | { frame: ReportSynthesisContextFrame; evidenceRows?: ReportEvidenceRows }
    | Exclude<ReportQueryResult, { outcome: "report" }> {
    const { report: reportResult, evidenceRows } = this.store.readReport({
      period: request.period === "custom" ? "week" : request.period,
      ...(request.period === "custom"
        ? { from: request.range.from, to: request.range.to }
        : { date: request.range.from }),
      calendar,
      projectId: request.projectId,
      // Agent context that a saved summary is written from, not a screen: its language does not follow the reader.
      language: "zh-TW",
    });
    if (reportResult.outcome !== "report") {
      return reportResult;
    }
    const {
      sourceSessionIds: _ids,
      sessions: _sessions,
      completedWork: _completed,
      evidence: _evidence,
      ...report
    } = reportResult;
    const frame = {
      request,
      ...unreadableSourcesNotice(request),
      report,
      coverage: {
        requestSnapshotAt: request.requestedAt,
        ...this.sourceCoverage(request, scope),
        currentPeriodAsOf: nowIso(),
        currentPeriodSessions: reportResult.totals.sessions,
      },
    };
    return { frame, evidenceRows };
  }

  /** How many sources the request saved and how many still count; nothing where nobody can read its list. */
  private sourceCoverage(
    request: ReportSynthesisRequest,
    scope: ReportSourceScope,
  ): Pick<ReportSynthesisContextCoverage, "requestedSessions" | "eligibleSessions" | "unavailableSessions"> {
    if (request.unreadable) return {};
    const requestedSessions = new Set(request.sourceSessionIds).size;
    const eligibleSessions = this.store.countReportSources(request.sourceSessionIds, scope);
    return { requestedSessions, eligibleSessions, unavailableSessions: requestedSessions - eligibleSessions };
  }

  /** One page of the request's sources from the cursor, with their evidence and handoffs, inside its frame. */
  private sourcePage(
    frame: ReportSynthesisContextFrame,
    scope: ReportSourceScope,
    options: ReportSynthesisContextQuery,
    evidenceRows?: ReportEvidenceRows,
  ): ReportSynthesisContextQueryResult {
    const { request } = frame;
    const numbersOf = this.continuationNumbers(request);
    // Each Session's sources are read once, whether a weight or the page reads them first.
    const sources = new Map<string, ReportSource>();
    const sourcesOf = (sessions: readonly WorkSessionRecord[]): ReportSource[] => {
      const missing = sessions.filter((session) => !sources.has(session.id));
      const numbers = numbersOf(missing);
      for (const { session, evidence } of reportSources(this.db, missing, evidenceRows)) {
        const continuation = numbers?.get(session.id);
        const numbered = continuation === undefined ? session : { ...session, continuation };
        sources.set(session.id, { session: numbered, evidence });
      }
      return sessions.map((session) => sources.get(session.id)!);
    };
    const { budget } = options;
    const page = this.store.walkReportSources(request.id, request.sourceSessionIds, scope, {
      cursor: options.cursor,
      limit: options.limit,
      ...(budget
        ? {
            budget: {
              capacity: budget.capacity - budget.frame(frame),
              // A Session's own size is a lower bound of its source's: its evidence is read for the page only.
              weigh: (session: WorkSessionRecord) => budget.weigh({ session, evidence: [] }),
              exact: (sessions: readonly WorkSessionRecord[]) =>
                sourcesOf(sessions).map((source) => budget.weigh(source)),
            },
          }
        : {}),
    });
    if (page.outcome !== "sessions") return page;
    const paged = sourcesOf(page.items);
    const sessions = paged.map((source) => source.session);
    const selectedSessionIds = new Set(sessions.map((session) => session.id));
    const { handoffSummaries, handoffCharactersTruncated } = this.handoffsOf(
      selectedSessionIds,
      options.maxHandoffCharacters,
    );
    return {
      outcome: "report_context",
      ...frame,
      sessions,
      evidence: paged.flatMap((source) => source.evidence),
      handoffSummaries,
      handoffCharactersTruncated,
      completeness: page.completeness,
    } satisfies ReportSynthesisContextResult;
  }

  /**
   * The numbers of the lines of continued work the given Sessions may be in, made over the request's whole list: every
   * page says the same. The list is read once, and only for a Session with a link.
   */
  private continuationNumbers(
    request: ReportSynthesisRequest,
  ): (sessions: readonly WorkSessionRecord[]) => ReadonlyMap<string, number> | undefined {
    let numbers: ReadonlyMap<string, number> | undefined;
    return (sessions) => {
      if (numbers || !sessions.length || !anyContinuation(this.db, idListJson(sessions.map(({ id }) => id))))
        return numbers;
      numbers = continuationKeys(
        request.sourceSessionIds,
        continuationsAmong(this.db, idListJson(request.sourceSessionIds)).map(({ later, earlier }) => ({
          sessionId: later,
          relatedSessionId: earlier,
        })),
      );
      return numbers;
    };
  }

  /** The page's raw handoffs, oldest first, up to the caller's number of characters. */
  private handoffsOf(
    sessionIds: ReadonlySet<string>,
    maxCharacters: number | undefined,
  ): Pick<ReportSynthesisContextResult, "handoffSummaries" | "handoffCharactersTruncated"> {
    const handoffRows = sessionIds.size
      ? (this.db
          .prepare(
            `SELECT rs.*, ${SESSION_TITLE_SQL("rs")} AS session_title, ${PROJECT_NAME_SQL("rs")} AS project_name
           FROM ${byIdList("idx_snapshots_session_captured", "rs")} ON rs.session_id = ids.value
           WHERE ${TRACKED_PROJECT_SQL("rs")}
           ORDER BY rs.captured_at ASC, rs.id ASC`,
          )
          .all(idListJson(sessionIds)) as Array<SynthesisSnapshotRow & { session_title: string; project_name: string }>)
      : [];
    const maxHandoffCharacters = Math.min(Math.max(Math.trunc(maxCharacters ?? 40_000), 1_000), 200_000);
    let remainingCharacters = maxHandoffCharacters;
    let totalHandoffCharacters = 0;
    const handoffSummaries = handoffRows.flatMap((snapshot) => {
      totalHandoffCharacters += snapshot.content.length;
      if (remainingCharacters <= 0) {
        return [];
      }
      const content = sliceWholeCharacters(snapshot.content, 0, remainingCharacters);
      remainingCharacters -= content.length;
      return [
        {
          sessionId: snapshot.session_id,
          sessionTitle: snapshot.session_title,
          projectName: snapshot.project_name,
          ...(snapshot.source_path ? { sourcePath: snapshot.source_path } : {}),
          content,
        },
      ];
    });
    return { handoffSummaries, handoffCharactersTruncated: totalHandoffCharacters > maxHandoffCharacters };
  }
}
