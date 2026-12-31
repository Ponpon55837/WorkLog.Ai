import type {
  CancelReportSynthesisRequestResult,
  CreateReportSynthesisRequestResult,
  DeleteReportSummaryResult,
  WorkReportPeriod,
  ReportExportFormat,
  ReportExportResult,
  ReportListName,
  ReportListResult,
  ReportPageResult,
  ReportSynthesisScopeType,
  ReportSummaryQueryResult,
  ReportSynthesisRequestListQueryResult,
  ReportSynthesisRequestLookupResult,
  ReportSynthesisStateQueryResult,
  RetryReportSynthesisRequestResult,
} from "@work-intelligence/core";
import type { ReportRequest } from "./types";
import { appendQuery, type ApiTransport } from "./transport";
import { viewerTimeZone } from "../utils/time-zone";

export interface ReportsApi {
  getReport(options: ReportRequest, signal?: AbortSignal): Promise<ReportPageResult>;
  /** The first page of a list of a report, or the one after `cursor`. */
  getReportList<Name extends ReportListName>(
    list: Name,
    options: Omit<ReportRequest, "knowledgeCounts" | "locale"> & { cursor?: string },
    signal?: AbortSignal,
  ): Promise<ReportListResult<Name>>;
  listReportSynthesisRequests(
    options?: {
      period?: WorkReportPeriod;
      date?: string;
      from?: string;
      to?: string;
      projectId?: string;
      scopeType?: ReportSynthesisScopeType;
      limit?: number;
    },
    signal?: AbortSignal,
  ): Promise<ReportSynthesisRequestListQueryResult>;
  getReportSynthesisState(
    options: { period: WorkReportPeriod; date?: string; from?: string; to?: string; projectId?: string },
    signal?: AbortSignal,
  ): Promise<ReportSynthesisStateQueryResult>;
  listReportSummaries(
    options?: {
      period?: WorkReportPeriod;
      date?: string;
      from?: string;
      to?: string;
      projectId?: string;
      scopeType?: ReportSynthesisScopeType;
      currentOnly?: boolean;
      cursor?: string;
    },
    signal?: AbortSignal,
  ): Promise<ReportSummaryQueryResult>;
  createReportSynthesisRequest(
    input: {
      period: WorkReportPeriod;
      date?: string;
      from?: string;
      to?: string;
      projectId?: string;
      idempotencyKey?: string;
    },
    signal?: AbortSignal,
  ): Promise<CreateReportSynthesisRequestResult>;
  getReportSynthesisRequest(requestId: string, signal?: AbortSignal): Promise<ReportSynthesisRequestLookupResult>;
  retryReportSynthesisRequest(requestId: string, signal?: AbortSignal): Promise<RetryReportSynthesisRequestResult>;
  cancelReportSynthesisRequest(requestId: string, signal?: AbortSignal): Promise<CancelReportSynthesisRequestResult>;
  deleteReportSummary(summaryId: string, signal?: AbortSignal): Promise<DeleteReportSummaryResult>;
  exportReport(
    options: ReportRequest & { format: ReportExportFormat },
    signal?: AbortSignal,
  ): Promise<ReportExportResult>;
}

export function createReportsApi(client: ApiTransport): ReportsApi {
  return {
    getReport(options: ReportRequest, signal?: AbortSignal): Promise<ReportPageResult> {
      return client.request<ReportPageResult>(
        appendQuery("/api/reports", {
          period: options.period,
          date: options.date,
          from: options.from,
          to: options.to,
          timeZone: viewerTimeZone(),
          projectId: options.projectId,
          evidenceKind: options.evidenceKind,
          evidenceQuery: options.evidenceQuery,
          knowledgeCounts: options.knowledgeCounts,
          locale: options.locale,
        }),
        { signal },
      );
    },

    getReportList<Name extends ReportListName>(
      list: Name,
      options: Omit<ReportRequest, "knowledgeCounts" | "locale"> & { cursor?: string },
      signal?: AbortSignal,
    ): Promise<ReportListResult<Name>> {
      return client.request<ReportListResult<Name>>(
        appendQuery(`/api/reports/lists/${list}`, {
          period: options.period,
          date: options.date,
          from: options.from,
          to: options.to,
          timeZone: viewerTimeZone(),
          projectId: options.projectId,
          evidenceKind: options.evidenceKind,
          evidenceQuery: options.evidenceQuery,
          cursor: options.cursor,
        }),
        { signal },
      );
    },

    listReportSynthesisRequests(
      options: {
        period?: WorkReportPeriod;
        date?: string;
        from?: string;
        to?: string;
        projectId?: string;
        scopeType?: ReportSynthesisScopeType;
        limit?: number;
      } = {},
      signal?: AbortSignal,
    ): Promise<ReportSynthesisRequestListQueryResult> {
      return client.request<ReportSynthesisRequestListQueryResult>(
        appendQuery("/api/reports/synthesis-requests", {
          period: options.period,
          date: options.date,
          from: options.from,
          to: options.to,
          projectId: options.projectId,
          scopeType: options.scopeType,
          limit: options.limit,
        }),
        { signal },
      );
    },

    getReportSynthesisState(
      options: { period: WorkReportPeriod; date?: string; from?: string; to?: string; projectId?: string },
      signal?: AbortSignal,
    ): Promise<ReportSynthesisStateQueryResult> {
      return client.request<ReportSynthesisStateQueryResult>(
        appendQuery("/api/reports/synthesis-state", {
          period: options.period,
          date: options.date,
          from: options.from,
          to: options.to,
          timeZone: viewerTimeZone(),
          projectId: options.projectId,
        }),
        { signal },
      );
    },

    listReportSummaries(
      options: {
        period?: WorkReportPeriod;
        date?: string;
        from?: string;
        to?: string;
        projectId?: string;
        scopeType?: ReportSynthesisScopeType;
        currentOnly?: boolean;
        cursor?: string;
      } = {},
      signal?: AbortSignal,
    ): Promise<ReportSummaryQueryResult> {
      return client.request<ReportSummaryQueryResult>(
        appendQuery("/api/reports/summaries", {
          period: options.period,
          date: options.date,
          from: options.from,
          to: options.to,
          projectId: options.projectId,
          scopeType: options.scopeType,
          currentOnly: options.currentOnly,
          cursor: options.cursor,
        }),
        { signal },
      );
    },

    createReportSynthesisRequest(
      input: {
        period: WorkReportPeriod;
        date?: string;
        from?: string;
        to?: string;
        projectId?: string;
        idempotencyKey?: string;
      },
      signal?: AbortSignal,
    ): Promise<CreateReportSynthesisRequestResult> {
      return client.write<CreateReportSynthesisRequestResult>(
        "/api/reports/synthesis-requests",
        "POST",
        { ...input, timeZone: viewerTimeZone() },
        signal,
      );
    },

    getReportSynthesisRequest(requestId: string, signal?: AbortSignal): Promise<ReportSynthesisRequestLookupResult> {
      return client.request<ReportSynthesisRequestLookupResult>(
        `/api/reports/synthesis-requests/${encodeURIComponent(requestId)}`,
        { signal },
      );
    },

    retryReportSynthesisRequest(requestId: string, signal?: AbortSignal): Promise<RetryReportSynthesisRequestResult> {
      return client.write<RetryReportSynthesisRequestResult>(
        `/api/reports/synthesis-requests/${encodeURIComponent(requestId)}/retry`,
        "POST",
        { timeZone: viewerTimeZone() },
        signal,
      );
    },

    cancelReportSynthesisRequest(requestId: string, signal?: AbortSignal): Promise<CancelReportSynthesisRequestResult> {
      return client.write<CancelReportSynthesisRequestResult>(
        `/api/reports/synthesis-requests/${encodeURIComponent(requestId)}/cancel`,
        "POST",
        {},
        signal,
      );
    },

    deleteReportSummary(summaryId: string, signal?: AbortSignal): Promise<DeleteReportSummaryResult> {
      return client.write<DeleteReportSummaryResult>(
        `/api/reports/summaries/${encodeURIComponent(summaryId)}`,
        "DELETE",
        {},
        signal,
      );
    },

    exportReport(
      options: ReportRequest & { format: ReportExportFormat },
      signal?: AbortSignal,
    ): Promise<ReportExportResult> {
      return client.request<ReportExportResult>(
        appendQuery("/api/reports/export", {
          period: options.period,
          date: options.date,
          from: options.from,
          to: options.to,
          timeZone: viewerTimeZone(),
          projectId: options.projectId,
          format: options.format,
          evidenceKind: options.evidenceKind,
          evidenceQuery: options.evidenceQuery,
          locale: options.locale,
        }),
        { signal },
      );
    },
  };
}
