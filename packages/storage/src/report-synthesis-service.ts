import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  REPORT_SECTION_KEYS,
  calendarRangeIssue,
  isCalendarRangeIssue,
  readingZone,
  type CalendarRangeIssue,
  type ClosedCalendarRange,
} from "@work-intelligence/core";
import type {
  CancelReportSynthesisRequestResult,
  CreateReportSynthesisRequestInput,
  CreateReportSynthesisRequestResult,
  DeleteReportSummaryResult,
  PolicyDecision,
  ProjectRecord,
  ReportPeriod,
  ReportQueryResult,
  ReportSummary,
  ReportSummaryBlock,
  ReportSummaryListResult,
  ReportSummaryQuery,
  ReportSummaryQueryResult,
  ReportSynthesisContextQuery,
  ReportSynthesisContextQueryResult,
  ReportSynthesisContextResult,
  ReportSynthesisRequest,
  ReportSynthesisRequestDetailResult,
  ReportSynthesisRequestListQueryResult,
  ReportSynthesisRequestLookupResult,
  ReportSynthesisRequestQuery,
  ReportSummaryIncompleteSource,
  ReportSummaryRequestNotReadyResult,
  RetryReportSynthesisRequestResult,
  SaveReportSummaryInput,
  SaveReportSummaryResult,
  WorkReport,
  WorkReportPeriod,
  SessionListResult,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { reportPeriods } from "./report-service.js";
import { getSourceReportEvidence } from "./report-source-evidence.js";
import { createPageInfo } from "./pagination.js";
import { getReportRange } from "./report-utils.js";
import { ReportSynthesisRequestRepository } from "./report-synthesis-request-repository.js";
import { runImmediateTransaction as runImmediateSqlTransaction } from "./sqlite-transaction.js";
import { redactValue } from "./secret-redaction.js";
import { SESSION_NOT_IN_PROGRESS_SQL } from "./session-repository.js";

type ReportReaderOptions = {
  period: ReportPeriod;
  date?: string;
  from?: string;
  to?: string;
  timeZone?: string;
  projectId?: string;
  evidencePage?: number;
  evidencePageSize?: number;
  includeAllEvidence?: boolean;
};

interface ReportSynthesisStoreReader {
  getProjectById(projectId: string): ProjectRecord | undefined;
  checkProjectById(projectId: string): PolicyDecision;
  getReport(options: ReportReaderOptions): ReportQueryResult;
  listReportIds(options: { completedIn: ClosedCalendarRange; projectId?: string }): string[];
  listReportSources(
    ids: readonly string[],
    options: { page?: number; pageSize?: number; projectId?: string; requestedAt?: string },
  ): SessionListResult;
}

type ReportSynthesisRequestRow = {
  id: string;
  idempotency_key: string;
  scope_type: "all" | "project";
  project_id: string | null;
  project_name: string | null;
  period: WorkReportPeriod;
  range_from: string;
  range_to: string;
  time_zone: string | null;
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  requested_at: string;
  started_at: string | null;
  completed_at: string | null;
  failure_reason: string | null;
  source_session_ids_json: string;
};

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
  is_current: number;
  /** The request's stored zone (null for a request imported from a format-1 file). */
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

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) {
    return fallback;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** Every summary read: the summary, its project's name and the zone its request was created for. */
const SUMMARY_SELECT = `SELECT s.*, p.name AS project_name, r.time_zone AS time_zone
  FROM report_summaries s
  JOIN report_synthesis_requests r ON r.id = s.request_id
  LEFT JOIN projects p ON p.id = s.project_id`;

/**
 * The zone a summary was written for, as SQL over the summary row `alias`: its request's stored zone, or the reading zone
 * (bound to `fallback`) for a request stored without one, as `readingZone` reads it. A summary is current per
 * (project, period, range, this zone): the same dates in two zones are two different sets of days.
 */
export function summaryZoneSql(alias: string, fallback = "?"): string {
  return `COALESCE((SELECT zr.time_zone FROM report_synthesis_requests zr WHERE zr.id = ${alias}.request_id), ${fallback})`;
}

/**
 * The period a synthesis request covers: a custom one needs both ends; otherwise the named period around `date`. The days
 * come from the same resolver as the report (`reportPeriods`), so a request and its report read the same range.
 */
function resolveSynthesisRange(
  input: { period: WorkReportPeriod; date?: string; from?: string; to?: string },
  timeZone: string,
): { period: WorkReportPeriod; range: ClosedCalendarRange } | CalendarRangeIssue {
  if ((input.from === undefined) !== (input.to === undefined) || (input.period === "custom" && !input.from)) {
    return calendarRangeIssue(
      "missing",
      input.from === undefined ? "from" : "to",
      "A custom report synthesis request needs both from and to dates.",
    );
  }
  const periods = reportPeriods({ ...input, period: input.period === "custom" ? "day" : input.period, timeZone });
  if (isCalendarRangeIssue(periods)) return periods;
  return { period: periods.period, range: periods.range };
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

function toReportSynthesisRequest(row: ReportSynthesisRequestRow): ReportSynthesisRequest {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    scopeType: row.scope_type,
    ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.project_name ? { projectName: row.project_name } : {}),
    period: row.period,
    range: { from: row.range_from, to: row.range_to },
    timeZone: readingZone(row.time_zone ?? undefined),
    status: row.status,
    requestedAt: row.requested_at,
    ...(row.started_at ? { startedAt: row.started_at } : {}),
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
    ...(row.failure_reason ? { failureReason: row.failure_reason } : {}),
    sourceSessionIds: parseJson<string[]>(row.source_session_ids_json, []),
  };
}

function toReportSummary(row: ReportSummaryRow): ReportSummary {
  return {
    id: row.id,
    requestId: row.request_id,
    period: row.period,
    range: { from: row.range_from, to: row.range_to },
    ...(row.project_id ? { projectId: row.project_id } : {}),
    ...(row.project_name ? { projectName: row.project_name } : {}),
    title: row.title,
    executiveSummary: row.executive_summary,
    themes: parseJson<ReportSummaryBlock[]>(row.themes_json, []),
    highlights: parseJson<ReportSummaryBlock[]>(row.highlights_json, []),
    verification: parseJson<ReportSummaryBlock[]>(row.verification_json, []),
    comparison: parseJson<ReportSummaryBlock[]>(row.comparison_json, []),
    risks: parseJson<ReportSummaryBlock[]>(row.risks_json, []),
    decisions: parseJson<ReportSummaryBlock[]>(row.decisions_json, []),
    nextSteps: parseJson<ReportSummaryBlock[]>(row.next_steps_json, []),
    sourceSessionIds: parseJson<string[]>(row.source_session_ids_json, []),
    generatedByAgent: row.generated_by_agent,
    ...(row.generated_by_model ? { generatedByModel: row.generated_by_model } : {}),
    promptVersion: row.prompt_version,
    createdAt: row.created_at,
    timeZone: readingZone(row.time_zone ?? undefined),
    isCurrent: row.is_current === 1,
  };
}

export class ReportSynthesisService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly store: ReportSynthesisStoreReader,
    private readonly repository: ReportSynthesisRequestRepository,
  ) {}

  private recoverStaleReportSynthesisRequests(): void {
    this.repository.recoverStale();
  }

  public createReportSynthesisRequest(input: CreateReportSynthesisRequestInput): CreateReportSynthesisRequestResult {
    this.recoverStaleReportSynthesisRequests();
    let project: ProjectRecord | undefined;
    if (input.projectId) {
      project = this.store.getProjectById(input.projectId);
      if (!project) {
        return {
          outcome: "skipped",
          projectId: input.projectId,
          projectStatus: "unregistered",
          reason: "Project is not registered.",
        };
      }
      const decision = this.store.checkProjectById(project.id);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectId: project.id,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project reporting is not enabled for this tracking state.",
        };
      }
    }

    // The zone is fixed here and stored, so the Agent's context and the saved summary read the same days later.
    const timeZone = readingZone(input.timeZone);
    const resolved = resolveSynthesisRange(input, timeZone);
    if (isCalendarRangeIssue(resolved)) return resolved;
    const { period, range } = resolved;
    const idempotencyKey = input.idempotencyKey?.trim() || randomUUID();

    const requestedAt = nowIso();
    const id = randomUUID();
    return runImmediateSqlTransaction(this.db, () => {
      const existingRow = this.db
        .prepare(
          `SELECT r.*, p.name AS project_name
           FROM report_synthesis_requests r
           LEFT JOIN projects p ON p.id = r.project_id
           WHERE r.idempotency_key = ?`,
        )
        .get(idempotencyKey) as ReportSynthesisRequestRow | undefined;
      if (existingRow) {
        // A key names a request of one scope; another scope's request is neither returned nor treated as a duplicate.
        if (existingRow.project_id !== (project?.id ?? null)) {
          return {
            outcome: "idempotency_conflict",
            idempotencyKey,
            reason: "這個 idempotencyKey 已被其他範圍的請求使用，這次沒有建立請求；請改用新的 idempotencyKey。",
          };
        }
        return {
          outcome: "report_synthesis_request",
          duplicate: true,
          request: toReportSynthesisRequest(existingRow),
        };
      }

      this.db
        .prepare(
          `INSERT INTO report_synthesis_requests (
             id, idempotency_key, scope_type, project_id, period, range_from, range_to, time_zone,
             status, requested_at, source_session_ids_json
           ) VALUES (@id, @idempotencyKey, @scopeType, @projectId, @period, @rangeFrom, @rangeTo, @timeZone,
                     'pending', @requestedAt, @sourceSessionIds)`,
        )
        .run({
          id,
          idempotencyKey,
          scopeType: project ? "project" : "all",
          projectId: project?.id ?? null,
          period,
          rangeFrom: range.from,
          rangeTo: range.to,
          timeZone,
          requestedAt,
          sourceSessionIds: JSON.stringify(this.store.listReportIds({ completedIn: range, projectId: project?.id })),
        });

      const row = this.db
        .prepare(
          `SELECT r.*, p.name AS project_name
           FROM report_synthesis_requests r
           LEFT JOIN projects p ON p.id = r.project_id
           WHERE r.id = ?`,
        )
        .get(id) as ReportSynthesisRequestRow | undefined;
      if (!row) {
        throw new Error("Report synthesis request was inserted but could not be loaded.");
      }
      return {
        outcome: "report_synthesis_request",
        duplicate: false,
        request: toReportSynthesisRequest(row),
      };
    });
  }

  public listReportSynthesisRequests(options: ReportSynthesisRequestQuery = {}): ReportSynthesisRequestListQueryResult {
    this.recoverStaleReportSynthesisRequests();
    if (options.projectId) {
      const project = this.store.getProjectById(options.projectId);
      if (!project) {
        return {
          outcome: "skipped",
          projectId: options.projectId,
          projectStatus: "unregistered",
          reason: "Project is not registered.",
        };
      }
      const decision = this.store.checkProjectById(project.id);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectId: project.id,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project reporting is not enabled for this tracking state.",
        };
      }
    }

    const clauses = ["(r.project_id IS NULL OR p.status = 'tracked')"];
    const parameters: Array<string | number> = [];
    if (options.projectId) {
      clauses.push("r.project_id = ?");
      parameters.push(options.projectId);
    }
    if (options.scopeType) {
      clauses.push("r.scope_type = ?");
      parameters.push(options.scopeType);
    }
    if (options.requestId) {
      clauses.push("r.id = ?");
      parameters.push(options.requestId);
    }
    if (options.status) {
      clauses.push("r.status = ?");
      parameters.push(options.status);
    }
    addSynthesisRangeFilter(options, "r", clauses, parameters);
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 100);
    const rows = this.db
      .prepare(
        `SELECT r.*, p.name AS project_name
         FROM report_synthesis_requests r
         LEFT JOIN projects p ON p.id = r.project_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY r.requested_at DESC, r.id DESC
         LIMIT ?`,
      )
      .all(...parameters, limit) as ReportSynthesisRequestRow[];
    return {
      outcome: "report_synthesis_requests",
      requests: rows.map(toReportSynthesisRequest),
    };
  }

  public getReportSynthesisRequest(requestId: string): ReportSynthesisRequestLookupResult {
    this.recoverStaleReportSynthesisRequests();
    const row = this.db
      .prepare(
        `SELECT r.*, p.name AS project_name
         FROM report_synthesis_requests r
         LEFT JOIN projects p ON p.id = r.project_id
         WHERE r.id = ?`,
      )
      .get(requestId) as ReportSynthesisRequestRow | undefined;
    if (!row) {
      return { outcome: "not_found", requestId };
    }
    if (row.project_id) {
      const decision = this.store.checkProjectById(row.project_id);
      if (!decision?.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectId: row.project_id,
          projectStatus: decision?.projectStatus ?? "unregistered",
          reason: decision?.reason ?? "Project reporting is not enabled for this tracking state.",
        };
      }
    }
    const summaryRow = this.db
      .prepare(
        `${SUMMARY_SELECT}
         WHERE s.request_id = ? AND s.is_current = 1
         ORDER BY s.created_at DESC, s.id DESC
         LIMIT 1`,
      )
      .get(requestId) as ReportSummaryRow | undefined;
    const result: ReportSynthesisRequestDetailResult = {
      outcome: "report_synthesis_request_detail",
      request: toReportSynthesisRequest(row),
    };
    if (summaryRow) {
      result.summary = toReportSummary(summaryRow);
    }
    return result;
  }

  public retryReportSynthesisRequest(requestId: string): RetryReportSynthesisRequestResult {
    this.recoverStaleReportSynthesisRequests();
    const row = this.db
      .prepare(
        `SELECT r.*, p.name AS project_name
         FROM report_synthesis_requests r
         LEFT JOIN projects p ON p.id = r.project_id
         WHERE r.id = ?`,
      )
      .get(requestId) as ReportSynthesisRequestRow | undefined;
    if (!row) {
      return { outcome: "not_found", requestId };
    }

    if (row.project_id) {
      const decision = this.store.checkProjectById(row.project_id);
      if (!decision?.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectId: row.project_id,
          projectStatus: decision?.projectStatus ?? "unregistered",
          reason: decision?.reason ?? "Project reporting is not enabled for this tracking state.",
        };
      }
    }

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

    const nextRequestId = randomUUID();
    const nextIdempotencyKey = `${request.idempotencyKey}:retry:${nextRequestId}`;
    const requestedAt = nowIso();
    return runImmediateSqlTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE report_synthesis_requests
           SET status = 'cancelled', failure_reason = ?
           WHERE id = ? AND status IN ('failed', 'cancelled')`,
        )
        .run(`Superseded by retry request ${nextRequestId}.`, request.id);
      this.db
        .prepare(
          `INSERT INTO report_synthesis_requests (
             id, idempotency_key, scope_type, project_id, period, range_from, range_to, time_zone,
             status, requested_at, source_session_ids_json
           ) VALUES (@id, @idempotencyKey, @scopeType, @projectId, @period, @rangeFrom, @rangeTo, @timeZone,
                     'pending', @requestedAt, @sourceSessionIds)`,
        )
        .run({
          id: nextRequestId,
          idempotencyKey: nextIdempotencyKey,
          scopeType: request.scopeType,
          projectId: request.projectId ?? null,
          period: request.period,
          rangeFrom: request.range.from,
          rangeTo: request.range.to,
          timeZone: request.timeZone,
          requestedAt,
          sourceSessionIds: JSON.stringify(request.sourceSessionIds),
        });
      const nextRow = this.db
        .prepare(
          `SELECT r.*, p.name AS project_name
           FROM report_synthesis_requests r
           LEFT JOIN projects p ON p.id = r.project_id
           WHERE r.id = ?`,
        )
        .get(nextRequestId) as ReportSynthesisRequestRow | undefined;
      if (!nextRow) {
        throw new Error("Report synthesis retry request was inserted but could not be loaded.");
      }
      return {
        outcome: "report_synthesis_request_retried",
        previousRequestId: request.id,
        request: toReportSynthesisRequest(nextRow),
      };
    });
  }

  public cancelReportSynthesisRequest(requestId: string): CancelReportSynthesisRequestResult {
    this.recoverStaleReportSynthesisRequests();
    const row = this.db
      .prepare(
        `SELECT r.*, p.name AS project_name
         FROM report_synthesis_requests r
         LEFT JOIN projects p ON p.id = r.project_id
         WHERE r.id = ?`,
      )
      .get(requestId) as ReportSynthesisRequestRow | undefined;
    if (!row) {
      return { outcome: "not_found", requestId };
    }

    if (row.project_id) {
      const decision = this.store.checkProjectById(row.project_id);
      if (!decision?.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectId: row.project_id,
          projectStatus: decision?.projectStatus ?? "unregistered",
          reason: decision?.reason ?? "Project reporting is not enabled for this tracking state.",
        };
      }
    }

    const request = toReportSynthesisRequest(row);
    if (request.status === "cancelled") {
      return { outcome: "report_synthesis_request_cancelled", duplicate: true, request };
    }
    if (request.status !== "pending" && request.status !== "processing") {
      return {
        outcome: "report_synthesis_cancel_rejected",
        requestId,
        status: request.status,
        reason: "只有等待 Agent 處理或 Agent 處理中的報告提煉可以取消。",
      };
    }

    runImmediateSqlTransaction(this.db, () =>
      this.db
        .prepare(
          `UPDATE report_synthesis_requests
         SET status = 'cancelled', failure_reason = ?, completed_at = NULL
         WHERE id = ? AND status IN ('pending', 'processing')`,
        )
        .run("使用者取消這次報告提煉；既有摘要與歷史版本保留。", requestId),
    );
    const nextRow = this.db
      .prepare(
        `SELECT r.*, p.name AS project_name
         FROM report_synthesis_requests r
         LEFT JOIN projects p ON p.id = r.project_id
         WHERE r.id = ?`,
      )
      .get(requestId) as ReportSynthesisRequestRow | undefined;
    if (!nextRow) {
      return { outcome: "not_found", requestId };
    }
    const nextRequest = toReportSynthesisRequest(nextRow);
    if (nextRequest.status !== "cancelled") {
      return {
        outcome: "report_synthesis_cancel_rejected",
        requestId,
        status: nextRequest.status,
        reason: "這次報告提煉已在取消前被其他流程更新，請重新整理狀態。",
      };
    }
    return { outcome: "report_synthesis_request_cancelled", duplicate: false, request: nextRequest };
  }

  public getReportSynthesisContext(options: ReportSynthesisContextQuery): ReportSynthesisContextQueryResult {
    return runImmediateSqlTransaction(this.db, () => {
      this.recoverStaleReportSynthesisRequests();
      const row = this.db
        .prepare(
          `SELECT r.*, p.name AS project_name
         FROM report_synthesis_requests r
         LEFT JOIN projects p ON p.id = r.project_id
         WHERE r.id = ?`,
        )
        .get(options.requestId) as ReportSynthesisRequestRow | undefined;
      if (!row) {
        return { outcome: "not_found", requestId: options.requestId };
      }

      if (row.project_id) {
        const decision = this.store.checkProjectById(row.project_id);
        if (!decision?.allowed || !decision.project) {
          return {
            outcome: "skipped",
            projectId: row.project_id,
            projectStatus: decision?.projectStatus ?? "unregistered",
            reason: decision?.reason ?? "Project reporting is not enabled for this tracking state.",
          };
        }
      }

      const request = toReportSynthesisRequest(row);
      if (request.status === "cancelled") {
        return {
          outcome: "report_synthesis_request_not_ready",
          request,
          reason: "這次報告提煉已取消；請建立新的提煉請求後再取得報告 Context。",
        };
      }
      if (request.status === "pending") {
        const startedAt = nowIso();
        this.db
          .prepare(
            "UPDATE report_synthesis_requests SET status = 'processing', started_at = ? WHERE id = ? AND status = 'pending'",
          )
          .run(startedAt, request.id);
        request.status = "processing";
        request.startedAt = startedAt;
      }

      const maxEvidence = Math.min(Math.max(Math.trunc(options.maxEvidence ?? 40), 1), 100);
      const reportResult = this.store.getReport({
        period: request.period === "custom" ? "week" : request.period,
        ...(request.period === "custom"
          ? { from: request.range.from, to: request.range.to }
          : { date: request.range.from }),
        timeZone: request.timeZone,
        projectId: request.projectId,
        evidencePage: 1,
        evidencePageSize: maxEvidence,
      });
      if (reportResult.outcome !== "report") {
        return reportResult;
      }

      const maxSessions = Math.min(Math.max(Math.trunc(options.maxSessions ?? 24), 1), 100);
      const sourcePage = this.store.listReportSources(request.sourceSessionIds, {
        page: options.sessionPage,
        pageSize: maxSessions,
        projectId: request.projectId,
        requestedAt: request.requestedAt,
      });
      const sessions = sourcePage.items;
      const selectedSessionIds = new Set(sessions.map((session) => session.id));
      const handoffRows = selectedSessionIds.size
        ? (this.db
            .prepare(
              `SELECT rs.*, s.title AS session_title, p.name AS project_name
             FROM raw_snapshots rs
             CROSS JOIN sessions s ON s.id = rs.session_id
             CROSS JOIN projects p ON p.id = rs.project_id
             WHERE p.status = 'tracked'
               AND rs.session_id IN (${[...selectedSessionIds].map(() => "?").join(", ")})
             ORDER BY rs.captured_at ASC, rs.id ASC`,
            )
            .all(...selectedSessionIds) as Array<
            SynthesisSnapshotRow & { session_title: string; project_name: string }
          >)
        : [];
      const maxHandoffCharacters = Math.min(
        Math.max(Math.trunc(options.maxHandoffCharacters ?? 40_000), 1_000),
        200_000,
      );
      let remainingCharacters = maxHandoffCharacters;
      const handoffSummaries = handoffRows.flatMap((snapshot) => {
        if (remainingCharacters <= 0) {
          return [];
        }
        const content = snapshot.content.slice(0, remainingCharacters);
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
      const totalHandoffCharacters = selectedSessionIds.size
        ? Number(
            (
              this.db
                .prepare(
                  `SELECT COALESCE(SUM(LENGTH(rs.content)), 0) AS total
               FROM raw_snapshots rs
               CROSS JOIN projects p ON p.id = rs.project_id
               WHERE p.status = 'tracked'
                 AND rs.session_id IN (${[...selectedSessionIds].map(() => "?").join(", ")})`,
                )
                .get(...selectedSessionIds) as { total: number }
            ).total,
          )
        : 0;
      const sourceEvidence = getSourceReportEvidence(this.db, sessions);
      const evidencePageInfo = createPageInfo(options.evidencePage, maxEvidence, sourceEvidence.length, 100);
      const contextEvidence = sourceEvidence.slice(
        (evidencePageInfo.page - 1) * evidencePageInfo.pageSize,
        evidencePageInfo.page * evidencePageInfo.pageSize,
      );
      const contextSourceSessionIds = request.sourceSessionIds.filter((sessionId) => selectedSessionIds.has(sessionId));
      const contextReport: WorkReport = {
        ...reportResult,
        sourceSessionIds: contextSourceSessionIds,
        sessions,
        completedWork: sessions.slice(0, 10),
        evidence: contextEvidence,
        evidencePageInfo,
      };
      const context: ReportSynthesisContextResult = {
        outcome: "report_context",
        request,
        report: contextReport,
        sessions,
        handoffSummaries,
        sourceSessionIds: contextSourceSessionIds,
        coverage: {
          requestSnapshotAt: request.requestedAt,
          requestedSessions: new Set(request.sourceSessionIds).size,
          eligibleSessions: sourcePage.pageInfo.total,
          unavailableSessions: new Set(request.sourceSessionIds).size - sourcePage.pageInfo.total,
          selectedSessions: sessions.length,
          currentPeriodAsOf: nowIso(),
          currentPeriodSessions: reportResult.totals.sessions,
          sessionPageInfo: sourcePage.pageInfo,
          evidence: { scope: "selected_sessions", total: sourceEvidence.length, returned: contextEvidence.length },
        },
        truncation: {
          sessions:
            sourcePage.pageInfo.total > sessions.length ||
            new Set(request.sourceSessionIds).size > sourcePage.pageInfo.total,
          evidence: sourceEvidence.length > contextEvidence.length,
          handoffCharacters: totalHandoffCharacters > maxHandoffCharacters,
        },
      };
      return context;
    });
  }

  public saveReportSummary(input: SaveReportSummaryInput): SaveReportSummaryResult {
    this.recoverStaleReportSynthesisRequests();
    const row = this.db
      .prepare(
        `SELECT r.*, p.name AS project_name
         FROM report_synthesis_requests r
         LEFT JOIN projects p ON p.id = r.project_id
         WHERE r.id = ?`,
      )
      .get(input.requestId) as ReportSynthesisRequestRow | undefined;
    if (!row) {
      return { outcome: "not_found", requestId: input.requestId };
    }

    if (row.project_id) {
      const decision = this.store.checkProjectById(row.project_id);
      if (!decision?.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectId: row.project_id,
          projectStatus: decision?.projectStatus ?? "unregistered",
          reason: decision?.reason ?? "Project reporting is not enabled for this tracking state.",
        };
      }
    }

    const sanitizedInput = redactValue({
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
    });

    const existingRow = this.db
      .prepare(
        `${SUMMARY_SELECT}
         WHERE s.request_id = ? AND s.is_current = 1
         ORDER BY s.created_at DESC, s.id DESC
         LIMIT 1`,
      )
      .get(input.requestId) as ReportSummaryRow | undefined;
    if (existingRow && row.status === "completed") {
      return {
        outcome: "report_summary_saved",
        duplicate: true,
        summary: toReportSummary(existingRow),
        redactions: sanitizedInput.redactions,
      };
    }

    if (row.status === "failed" || row.status === "cancelled") {
      const result: ReportSummaryRequestNotReadyResult = {
        outcome: "report_summary_request_not_ready",
        requestId: row.id,
        status: row.status,
        reason:
          row.status === "failed"
            ? "The report synthesis request failed or timed out. Retry the request before saving a summary."
            : "The report synthesis request was superseded by a retry and can no longer accept a summary.",
      };
      return result;
    }

    const request = toReportSynthesisRequest(row);
    const allowedSourceIds = new Set(request.sourceSessionIds);
    const sourceSessionIds = [...new Set(input.sourceSessionIds)];
    const invalidSourceId = sourceSessionIds.find((sessionId) => !allowedSourceIds.has(sessionId));
    if (invalidSourceId) {
      throw new Error(`Summary sourceSessionIds must belong to the synthesis request: ${invalidSourceId}`);
    }
    if (sourceSessionIds.length > 0) {
      const trackedCount = this.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM sessions s
           CROSS JOIN projects p ON p.id = s.project_id
           WHERE p.status = 'tracked' AND s.voided_at IS NULL
             AND ${SESSION_NOT_IN_PROGRESS_SQL} AND (s.completed_at <= ? OR s.updated_at <= ?)
             AND s.id IN (SELECT value FROM json_each(?))`,
        )
        .get(request.requestedAt, request.requestedAt, JSON.stringify(sourceSessionIds)) as { count: number };
      if (trackedCount.count !== sourceSessionIds.length) {
        throw new Error(
          "Summary sourceSessionIds must reference nonvoided Sessions of tracked projects only, not Sessions still in progress or completed after the request was made.",
        );
      }
    }

    const topLevelSourceIds = new Set(sourceSessionIds);
    const incompleteBlocks: ReportSummaryIncompleteSource[] = [];
    for (const section of REPORT_SECTION_KEYS) {
      (input[section] ?? []).forEach((block, blockIndex) => {
        const missingSessionIds = [...new Set(block.sourceSessionIds)].filter((id) => !topLevelSourceIds.has(id));
        if (missingSessionIds.length > 0) incompleteBlocks.push({ section, blockIndex, missingSessionIds });
      });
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

    const summary: ReportSummary = {
      id: randomUUID(),
      requestId: request.id,
      period: request.period,
      range: request.range,
      ...(request.projectId ? { projectId: request.projectId } : {}),
      ...(request.projectName ? { projectName: request.projectName } : {}),
      title: sanitizedInput.value.title,
      executiveSummary: sanitizedInput.value.executiveSummary,
      themes: sanitizedInput.value.themes,
      highlights: sanitizedInput.value.highlights,
      verification: sanitizedInput.value.verification,
      comparison: sanitizedInput.value.comparison,
      risks: sanitizedInput.value.risks,
      decisions: sanitizedInput.value.decisions,
      nextSteps: sanitizedInput.value.nextSteps,
      sourceSessionIds,
      generatedByAgent: sanitizedInput.value.generatedByAgent,
      ...(sanitizedInput.value.generatedByModel ? { generatedByModel: sanitizedInput.value.generatedByModel } : {}),
      promptVersion: sanitizedInput.value.promptVersion,
      createdAt: nowIso(),
      timeZone: request.timeZone,
      isCurrent: true,
    };

    runImmediateSqlTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE report_summaries
           SET is_current = 0
           WHERE is_current = 1 AND project_id IS ? AND period = ? AND range_from = ? AND range_to = ?
             AND ${summaryZoneSql("report_summaries")} = ?`,
        )
        .run(
          request.projectId ?? null,
          request.period,
          request.range.from,
          request.range.to,
          readingZone(undefined),
          request.timeZone,
        );
      this.db
        .prepare(
          `INSERT INTO report_summaries (
             id, request_id, period, range_from, range_to, project_id, title, executive_summary,
             themes_json, highlights_json, verification_json, comparison_json, risks_json, decisions_json,
             next_steps_json, source_session_ids_json,
             generated_by_agent, generated_by_model, prompt_version, created_at, is_current
           ) VALUES (
             @id, @requestId, @period, @rangeFrom, @rangeTo, @projectId, @title, @executiveSummary,
             @themes, @highlights, @verification, @comparison, @risks, @decisions, @nextSteps, @sourceSessionIds,
             @generatedByAgent, @generatedByModel, @promptVersion, @createdAt, 1
           )`,
        )
        .run({
          id: summary.id,
          requestId: summary.requestId,
          period: summary.period,
          rangeFrom: summary.range.from,
          rangeTo: summary.range.to,
          projectId: summary.projectId ?? null,
          title: summary.title,
          executiveSummary: summary.executiveSummary,
          themes: JSON.stringify(summary.themes),
          highlights: JSON.stringify(summary.highlights),
          verification: JSON.stringify(summary.verification),
          comparison: JSON.stringify(summary.comparison),
          risks: JSON.stringify(summary.risks),
          decisions: JSON.stringify(summary.decisions),
          nextSteps: JSON.stringify(summary.nextSteps),
          sourceSessionIds: JSON.stringify(summary.sourceSessionIds),
          generatedByAgent: summary.generatedByAgent,
          generatedByModel: summary.generatedByModel ?? null,
          promptVersion: summary.promptVersion,
          createdAt: summary.createdAt,
        });
      this.db
        .prepare(
          "UPDATE report_synthesis_requests SET status = 'completed', completed_at = ?, failure_reason = NULL WHERE id = ?",
        )
        .run(summary.createdAt, request.id);
    });

    return { outcome: "report_summary_saved", duplicate: false, summary, redactions: sanitizedInput.redactions };
  }

  public getReportSummaryById(summaryId: string): ReportSummary | undefined {
    const row = this.db
      .prepare(`${SUMMARY_SELECT} WHERE s.id = ? AND (s.project_id IS NULL OR p.status = 'tracked')`)
      .get(summaryId) as ReportSummaryRow | undefined;
    return row ? toReportSummary(row) : undefined;
  }

  public listReportSummaries(options: ReportSummaryQuery = {}): ReportSummaryQueryResult {
    if (options.projectId) {
      const project = this.store.getProjectById(options.projectId);
      if (!project) {
        return {
          outcome: "skipped",
          projectId: options.projectId,
          projectStatus: "unregistered",
          reason: "Project is not registered.",
        };
      }
      const decision = this.store.checkProjectById(project.id);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectId: project.id,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project reporting is not enabled for this tracking state.",
        };
      }
    }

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
    if (options.currentOnly !== false) {
      clauses.push("s.is_current = 1");
    }
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 100);
    const rows = this.db
      .prepare(
        `${SUMMARY_SELECT}
         WHERE ${clauses.join(" AND ")}
         ORDER BY s.created_at DESC, s.is_current DESC, s.id DESC
         LIMIT ?`,
      )
      .all(...parameters, limit) as ReportSummaryRow[];
    const result: ReportSummaryListResult = { outcome: "report_summaries", summaries: rows.map(toReportSummary) };
    return result;
  }

  public deleteReportSummary(summaryId: string): DeleteReportSummaryResult {
    const row = this.db.prepare(`${SUMMARY_SELECT} WHERE s.id = ?`).get(summaryId) as ReportSummaryRow | undefined;
    if (!row) {
      return { outcome: "not_found", summaryId };
    }

    if (row.project_id) {
      const decision = this.store.checkProjectById(row.project_id);
      if (!decision?.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectId: row.project_id,
          projectStatus: decision?.projectStatus ?? "unregistered",
          reason: decision?.reason ?? "Project reporting is not enabled for this tracking state.",
        };
      }
    }

    if (row.is_current === 1) {
      return {
        outcome: "report_summary_delete_rejected",
        summaryId,
        reason: "目前使用中的報告版本不能移除；請保留至少一個目前版本。",
      };
    }

    runImmediateSqlTransaction(this.db, () =>
      this.db.prepare("DELETE FROM report_summaries WHERE id = ? AND is_current = 0").run(summaryId),
    );
    return { outcome: "report_summary_deleted", summaryId, deleted: true };
  }
}
