import { useMutation, useQuery, useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import type {
  PageInfo,
  ReportEvidence,
  ReportExportFormat,
  ReportPeriod,
  ReportQueryResult,
  ReportSummary,
  ReportSynthesisRequest,
  SessionListResult,
  WorkReport,
  WorkReportPeriod,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { confirmAction } from "../composables/useConfirm";
import { useToast } from "../composables/useToast";
import { errorMessage, toDateInputValue } from "../utils/format";
import { pageSizeToQuery, type ListPageSize } from "../utils/labels";
import { viewerTimeZone } from "../utils/time-zone";
import { emptyPageInfo } from "./sessions";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export function reportSynthesisInstruction(): string {
  return t("common.pleaseProcessTheReportSynthesis");
}

export type ReportViewPeriod = ReportPeriod | "custom";

type ReportSynthesisInput = {
  period: WorkReportPeriod;
  date?: string;
  from?: string;
  to?: string;
  projectId?: string;
  idempotencyKey: string;
};

const MAX_CUSTOM_DAYS = 366;

export const useReportsStore = defineStore("reports", () => {
  const queryCache = useQueryCache();
  const reportsActive = ref(false);
  const reportPeriod = ref<ReportViewPeriod>("week");
  const reportDate = ref(toDateInputValue(new Date()));
  const reportRange = ref<{ from: string; to: string }>({ from: "", to: "" });
  const reportProjectId = ref("");
  const reportBlocked = ref(false);
  const reportActionError = ref("");
  const reportExportLoading = ref<ReportExportFormat | null>(null);
  const reportEvidencePage = ref(1);
  const reportEvidencePageSize = ref<ListPageSize>(10);
  const reportEvidenceKind = ref<ReportEvidence["kind"] | "">("");
  const reportEvidenceQuery = ref("");
  const appliedReportEvidenceQuery = ref("");
  const reportEvidenceActive = ref(false);
  const reportSessionPage = ref(1);
  const reportSessionPageSize = ref<ListPageSize>(10);
  const reportSynthesisLoadingState = ref(false);
  const reportSynthesisActionError = ref("");
  const selectedSummaryId = ref("");

  function reportScope(): { period: ReportPeriod; date?: string; from?: string; to?: string; projectId?: string } {
    const projectId = reportProjectId.value || undefined;
    if (reportPeriod.value === "custom") {
      // The server ignores period when from/to are given; it still needs a valid value.
      return { period: "week", from: reportRange.value.from, to: reportRange.value.to, projectId };
    }
    return { period: reportPeriod.value, date: reportDate.value || undefined, projectId };
  }

  function synthesisRequestScope(): Omit<ReturnType<typeof reportScope>, "period"> & { period: WorkReportPeriod } {
    const scope = reportScope();
    const period: WorkReportPeriod = reportPeriod.value === "custom" ? "custom" : scope.period;
    return { ...scope, period };
  }

  function synthesisScope(): ReturnType<typeof synthesisRequestScope> & { scopeType?: "all" } {
    const scope = synthesisRequestScope();
    return scope.projectId ? scope : { ...scope, scopeType: "all" };
  }

  function evidenceScope() {
    return {
      ...reportScope(),
      evidencePage: reportEvidencePage.value,
      evidencePageSize: reportEvidencePageSize.value,
      evidenceKind: reportEvidenceKind.value || undefined,
      evidenceQuery: appliedReportEvidenceQuery.value.trim() || undefined,
    };
  }

  function reportSessionScope(current: WorkReport | null) {
    return {
      from: current?.range.from,
      to: current?.range.to,
      projectId: reportProjectId.value || undefined,
      page: reportSessionPage.value,
      pageSize: reportSessionPageSize.value,
    };
  }

  function sameReportScope(left: Record<string, unknown>, right: ReturnType<typeof reportScope>): boolean {
    return (
      left.period === right.period &&
      left.date === right.date &&
      left.from === right.from &&
      left.to === right.to &&
      left.projectId === right.projectId
    );
  }

  const reportQuery = useQuery<ReportQueryResult>({
    key: () => [...queryKeys.reports.report, reportScope()],
    enabled: reportsActive,
    query: ({ signal }) => useApi().client.getReport(reportScope(), signal),
  });
  const baseReport = computed<WorkReport | null>(() => {
    if (reportBlocked.value) return null;
    const result = reportQuery.data.value;
    return result?.outcome === "report" ? result : null;
  });
  const evidenceQuery = useQuery<ReportQueryResult>({
    key: () => [...queryKeys.reports.evidence, evidenceScope()],
    enabled: computed(() => reportsActive.value && reportEvidenceActive.value && Boolean(baseReport.value)),
    placeholderData: (previousData, previousEntry) => {
      const previousScope = previousEntry?.key.at(-1);
      if (!previousScope || typeof previousScope !== "object") return undefined;
      return sameReportScope(previousScope as Record<string, unknown>, reportScope()) ? previousData : undefined;
    },
    query: ({ signal }) => useApi().client.getReport(evidenceScope(), signal),
  });
  const reportSessionsQuery = useQuery<SessionListResult>({
    key: () => [...queryKeys.reports.sessions, reportSessionScope(baseReport.value)],
    enabled: computed(() => reportsActive.value && Boolean(baseReport.value)),
    query: ({ signal }) => {
      const current = baseReport.value;
      if (!current) throw new Error("A report must be loaded before its source Sessions.");
      return useApi().client.listSessions(reportSessionScope(current), signal);
    },
    placeholderData: (previousData, previousEntry) => {
      const previousScope = previousEntry?.key.at(-1);
      if (!previousScope || typeof previousScope !== "object") return undefined;
      const previous = previousScope as Record<string, unknown>;
      const current = reportSessionScope(baseReport.value);
      return previous.from === current.from && previous.to === current.to && previous.projectId === current.projectId
        ? previousData
        : undefined;
    },
  });
  const synthesisQuery = useQuery({
    key: () => [...queryKeys.reports.synthesis, synthesisScope()],
    enabled: computed(() => reportsActive.value && Boolean(baseReport.value)),
    query: async ({ signal }) => {
      const scope = synthesisScope();
      const [requests, summaries] = await Promise.all([
        useApi().client.listReportSynthesisRequests({ ...scope, limit: 10 }, signal),
        useApi().client.listReportSummaries({ ...scope, currentOnly: false }, signal),
      ]);
      return { requests, summaries };
    },
  });

  const createSynthesisMutation = useMutation({
    mutation: (input: ReportSynthesisInput) => useApi().client.createReportSynthesisRequest(input),
    onSuccess: async (result) => {
      if (result.outcome !== "report_synthesis_request") return;
      await Promise.all([
        queryCache.invalidateQueries({ key: queryKeys.reports.synthesis }),
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
      ]);
    },
  });
  const retrySynthesisMutation = useMutation({
    mutation: (requestId: string) => useApi().client.retryReportSynthesisRequest(requestId),
    onSuccess: async (result) => {
      if (result.outcome !== "report_synthesis_request_retried") return;
      await Promise.all([
        queryCache.invalidateQueries({ key: queryKeys.reports.synthesis }),
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
      ]);
    },
  });
  const cancelSynthesisMutation = useMutation({
    mutation: (requestId: string) => useApi().client.cancelReportSynthesisRequest(requestId),
    onSuccess: async (result) => {
      if (result.outcome !== "report_synthesis_request_cancelled") return;
      await Promise.all([
        queryCache.invalidateQueries({ key: queryKeys.reports.synthesis }),
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
      ]);
    },
  });
  const deleteSynthesisMutation = useMutation({
    mutation: (summaryId: string) => useApi().client.deleteReportSummary(summaryId),
    onSuccess: async (result) => {
      if (result.outcome !== "report_summary_deleted") return;
      await queryCache.invalidateQueries({ key: queryKeys.reports.synthesis });
    },
  });

  const report = computed<WorkReport | null>(() => {
    const result = baseReport.value;
    if (!result) return null;
    const evidenceResult = evidenceQuery.data.value;
    if (evidenceResult?.outcome === "report") {
      return {
        ...result,
        evidence: evidenceResult.evidence,
        evidencePageInfo: evidenceResult.evidencePageInfo,
      };
    }
    return result;
  });
  const reportLoading = computed(() => reportQuery.isLoading.value);
  const reportError = computed(() => {
    if (reportActionError.value) return reportActionError.value;
    if (reportQuery.error.value) return errorMessage(reportQuery.error.value, t("reports.couldNotLoadTheWork"));
    const result = reportQuery.data.value;
    if (result?.outcome === "skipped") return result.reason;
    if (reportEvidenceActive.value && evidenceQuery.error.value) {
      return errorMessage(evidenceQuery.error.value, t("reports.couldNotUpdateSourceEvidence"));
    }
    const evidenceResult = evidenceQuery.data.value;
    return reportEvidenceActive.value && evidenceResult?.outcome === "skipped" ? evidenceResult.reason : "";
  });
  const reportEvidenceLoading = computed(
    () => reportEvidenceActive.value && (evidenceQuery.isLoading.value || evidenceQuery.isPlaceholderData.value),
  );
  const reportSessionItems = computed<WorkSessionRecord[]>(() => reportSessionsQuery.data.value?.items ?? []);
  const reportSessionPageInfo = computed<PageInfo>(
    () =>
      reportSessionsQuery.data.value?.pageInfo ?? {
        ...emptyPageInfo,
        pageSize: pageSizeToQuery(reportSessionPageSize.value),
      },
  );
  const reportSessionLoading = computed(
    () => reportSessionsQuery.isLoading.value || reportSessionsQuery.isPlaceholderData.value,
  );
  const reportSynthesisRequest = computed<ReportSynthesisRequest | null>(() => {
    if (!report.value) return null;
    const result = synthesisQuery.data.value?.requests;
    if (result?.outcome !== "report_synthesis_requests") return null;
    // The same dates in another zone are other days: only a request for the viewer's days is this report's. A request
    // whose zone was not recorded (made before calendars were stored) is offered after them, for a retry.
    const zone = viewerTimeZone();
    return (
      result.requests.find((request) => request.timeZone === zone) ??
      result.requests.find((request) => request.timeZone === undefined) ??
      null
    );
  });
  const reportSynthesisHistory = computed<ReportSummary[]>(() => {
    if (!report.value) return [];
    const result = synthesisQuery.data.value?.summaries;
    return result?.outcome === "report_summaries" ? result.summaries : [];
  });
  /**
   * Shown by default only when written for the viewer's days, or when its zone was not recorded (a version from before
   * calendars were stored); a version of another zone is shown when picked.
   */
  const reportSynthesisSummary = computed<ReportSummary | null>(() => {
    const summaries = reportSynthesisHistory.value;
    const zone = viewerTimeZone();
    const ofViewer = [
      ...summaries.filter((summary) => summary.timeZone === zone),
      ...summaries.filter((summary) => summary.timeZone === undefined),
    ];
    return (
      summaries.find((summary) => summary.id === selectedSummaryId.value) ??
      ofViewer.find((summary) => summary.isCurrent) ??
      ofViewer[0] ??
      null
    );
  });
  /** The current summary of these dates written for another zone, offered when none was written for the viewer's. */
  const reportSynthesisOtherZoneSummary = computed<ReportSummary | null>(() =>
    reportSynthesisSummary.value ? null : (reportSynthesisHistory.value.find((summary) => summary.isCurrent) ?? null),
  );
  /** The zone the shown summary was written for, when it is not the viewer's; empty otherwise. */
  const reportSynthesisForeignZone = computed(() => {
    const summary = reportSynthesisSummary.value;
    return summary?.timeZone !== undefined && summary.timeZone !== viewerTimeZone() ? summary.timeZone : "";
  });
  const reportSynthesisLoaded = computed(() => synthesisQuery.data.value !== undefined);
  const reportSynthesisLoading = computed(() => reportSynthesisLoadingState.value || synthesisQuery.isLoading.value);
  const reportSynthesisError = computed(() => {
    if (reportSynthesisActionError.value) return reportSynthesisActionError.value;
    if (reportSessionsQuery.error.value) {
      return errorMessage(reportSessionsQuery.error.value, t("reports.couldNotLoadTheReport"));
    }
    if (synthesisQuery.error.value)
      return errorMessage(synthesisQuery.error.value, t("reports.couldNotLoadTheReportSynthesisStatus"));
    const requests = synthesisQuery.data.value?.requests;
    if (requests?.outcome === "skipped") return requests.reason;
    const summaries = synthesisQuery.data.value?.summaries;
    return summaries?.outcome === "skipped" ? summaries.reason : "";
  });
  const reportSynthesisIsActive = computed(() => {
    const status = reportSynthesisRequest.value?.status;
    return status === "pending" || status === "processing";
  });
  const reportSynthesisCanRetry = computed(() => {
    const status = reportSynthesisRequest.value?.status;
    return status === "failed" || status === "cancelled";
  });
  const reportComparisons = computed(() => {
    if (!report.value) return [];
    return [
      {
        key: "sessions",
        label: t("common.completedSessions"),
        comparison: report.value.comparison.sessions,
        foot: t("reports.comparedWithThePreviousPeriod"),
      },
      {
        key: "events",
        label: "Recorded Events",
        comparison: report.value.comparison.events,
        foot: t("reports.traceableEvents"),
      },
      {
        key: "changedFiles",
        label: "Changed Files",
        comparison: report.value.comparison.changedFiles,
        foot: report.value.totals.changedFilesOversizedSessions
          ? t("common.notTheSameAsGitOversized", { count: report.value.totals.changedFilesOversizedSessions })
          : t("common.notTheSameAsGit"),
      },
    ];
  });

  watch(synthesisQuery.data, () => {
    selectedSummaryId.value = "";
  });
  watch(
    () => (reportSessionsQuery.isPlaceholderData.value ? undefined : reportSessionsQuery.data.value?.pageInfo.page),
    (loadedPage) => {
      if (loadedPage !== undefined && reportSessionPage.value !== loadedPage) {
        reportSessionPage.value = loadedPage;
      }
    },
  );

  function setReportsActive(active: boolean): void {
    reportsActive.value = active;
  }

  function customRangeProblem(): string {
    const { from, to } = reportRange.value;
    if (!from || !to) return t("reports.chooseTheStartAndEnd");
    const days = (Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000 + 1;
    return days > MAX_CUSTOM_DAYS ? t("reports.aCustomRangeCanSpan", { days: MAX_CUSTOM_DAYS }) : "";
  }

  function loadReport(resetPages = false): void {
    if (resetPages) {
      reportEvidencePage.value = 1;
      reportSessionPage.value = 1;
    }
    if (reportPeriod.value === "custom" && customRangeProblem()) {
      reportBlocked.value = true;
      reportActionError.value = customRangeProblem();
      return;
    }
    reportBlocked.value = false;
    reportActionError.value = "";
    reportsActive.value = true;
  }

  function loadReportEvidence(): void {
    if (!report.value) return;
    reportEvidenceActive.value = true;
    appliedReportEvidenceQuery.value = reportEvidenceQuery.value.trim();
    reportActionError.value = "";
  }

  async function loadReportSynthesis(): Promise<void> {
    if (!report.value) return;
    reportSynthesisLoadingState.value = true;
    reportSynthesisActionError.value = "";
    try {
      await synthesisQuery.refetch(true);
    } catch (error) {
      if (!useApi().isAbortError(error)) {
        reportSynthesisActionError.value = errorMessage(error, t("reports.couldNotLoadTheReportSynthesisStatus"));
      }
    } finally {
      reportSynthesisLoadingState.value = false;
    }
  }

  async function refreshReportSynthesis(): Promise<void> {
    if (!report.value) return;
    try {
      await synthesisQuery.refetch(true);
    } catch (error) {
      if (!useApi().isAbortError(error)) {
        reportSynthesisActionError.value = errorMessage(error, t("reports.couldNotLoadTheReportSynthesisStatus"));
      }
    }
  }

  function selectReportSynthesisVersion(summary: ReportSummary): void {
    selectedSummaryId.value = summary.id;
  }

  async function createReportSynthesisRequest(): Promise<void> {
    if (
      !report.value ||
      !reportSynthesisLoaded.value ||
      reportSynthesisLoading.value ||
      !!reportSynthesisError.value ||
      reportSynthesisIsActive.value ||
      createSynthesisMutation.isLoading.value ||
      (reportPeriod.value === "custom" && customRangeProblem().length > 0)
    )
      return;
    reportSynthesisActionError.value = "";
    try {
      const result = await createSynthesisMutation.mutateAsync({
        ...synthesisRequestScope(),
        idempotencyKey: crypto.randomUUID(),
      });
      if (result.outcome !== "report_synthesis_request") {
        reportSynthesisActionError.value = result.reason;
        return;
      }
      useToast().showToast(
        reportSynthesisSummary.value
          ? t("reports.reSynthesisRequestedThePrevious")
          : t("reports.theReportRequestWasCreated"),
      );
    } catch (error) {
      reportSynthesisActionError.value = errorMessage(error, t("reports.couldNotCreateTheReport"));
    }
  }

  async function retryReportSynthesisRequest(): Promise<void> {
    const requestToRetry = reportSynthesisRequest.value;
    if (!requestToRetry || !reportSynthesisCanRetry.value || retrySynthesisMutation.isLoading.value) return;
    reportSynthesisActionError.value = "";
    try {
      const result = await retrySynthesisMutation.mutateAsync(requestToRetry.id);
      if (result.outcome !== "report_synthesis_request_retried") {
        reportSynthesisActionError.value = "reason" in result ? result.reason : t("reports.thisReportCannotBeRetried");
        return;
      }
      useToast().showToast(t("reports.synthesisRequestedAgainHandleIt"));
    } catch (error) {
      reportSynthesisActionError.value = errorMessage(error, t("reports.couldNotCreateTheReportSynthesisRequestAgain"));
    }
  }

  async function cancelReportSynthesisRequest(): Promise<void> {
    const requestToCancel = reportSynthesisRequest.value;
    if (!requestToCancel || !reportSynthesisIsActive.value || cancelSynthesisMutation.isLoading.value) return;
    if (
      !(await confirmAction({
        title: t("reports.cancelThisReportSynthesis"),
        message: t("reports.existingReportsAndPastVersions"),
        confirmLabel: t("reports.cancelSynthesis"),
        cancelLabel: t("common.keepWaiting"),
        danger: true,
      }))
    )
      return;
    reportSynthesisActionError.value = "";
    try {
      const result = await cancelSynthesisMutation.mutateAsync(requestToCancel.id);
      if (result.outcome !== "report_synthesis_request_cancelled") {
        reportSynthesisActionError.value =
          "reason" in result ? result.reason : t("reports.thisReportCannotBeCancelled");
        return;
      }
      useToast().showToast(t("reports.reportSynthesisCancelledExistingReports"));
    } catch (error) {
      reportSynthesisActionError.value = errorMessage(error, t("reports.couldNotCancelTheReport"));
    }
  }

  async function deleteReportSynthesisVersion(summary: ReportSummary): Promise<void> {
    // Any version can be removed; removing the current one makes the latest version it did not replace current.
    if (
      !(await confirmAction({
        title: t("common.removeThisVersion"),
        message: t(summary.isCurrent ? "reports.removeCurrentVersionMessage" : "reports.willBeRemovedThisCannot", {
          title: summary.title,
        }),
        confirmLabel: t("reports.removeVersionConfirm"),
        danger: true,
      }))
    )
      return;
    reportSynthesisActionError.value = "";
    try {
      const result = await deleteSynthesisMutation.mutateAsync(summary.id);
      if (result.outcome !== "report_summary_deleted") {
        reportSynthesisActionError.value = "reason" in result ? result.reason : t("reports.thisReportVersionCannotBe");
        return;
      }
      useToast().showToast(t("reports.reportVersionRemoved"));
    } catch (error) {
      reportSynthesisActionError.value = errorMessage(error, t("reports.couldNotRemoveTheReport"));
    }
  }

  async function prepareMarkdown(signal?: AbortSignal) {
    if (!report.value) throw new Error(t("reports.loadAReportBeforeExporting"));
    const result = await useApi().client.exportReport(
      {
        ...reportScope(),
        format: "markdown",
        evidenceKind: reportEvidenceKind.value || undefined,
        evidenceQuery: reportEvidenceQuery.value.trim() || undefined,
      },
      signal,
    );
    if (result.outcome !== "report_export") throw new Error(result.reason);
    return { content: result.content, filename: result.filename };
  }

  async function exportReport(format: ReportExportFormat): Promise<void> {
    const { showToast } = useToast();
    if (!report.value) {
      showToast(t("reports.loadAReportBeforeExporting"));
      return;
    }
    reportExportLoading.value = format;
    try {
      const result = await useApi().client.exportReport({
        ...reportScope(),
        format,
        evidenceKind: reportEvidenceKind.value || undefined,
        evidenceQuery: reportEvidenceQuery.value.trim() || undefined,
      });
      if (result.outcome !== "report_export") {
        showToast(result.reason);
        return;
      }
      const blob = new Blob([result.content], { type: result.contentType });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = result.filename;
      anchor.style.display = "none";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      showToast(t("reports.downloadedTheReport", { format: format === "markdown" ? "Markdown" : "JSON" }));
    } catch (error) {
      showToast(errorMessage(error, t("reports.reportExportFailed")));
    } finally {
      reportExportLoading.value = null;
    }
  }

  return {
    report,
    reportPeriod,
    reportDate,
    reportRange,
    reportProjectId,
    reportLoading,
    reportError,
    reportExportLoading,
    reportEvidenceLoading,
    reportEvidencePage,
    reportEvidencePageSize,
    reportEvidenceKind,
    reportEvidenceQuery,
    reportSessionItems,
    reportSessionPage,
    reportSessionPageSize,
    reportSessionPageInfo,
    reportSessionLoading,
    reportSynthesisRequest,
    reportSynthesisSummary,
    reportSynthesisOtherZoneSummary,
    reportSynthesisForeignZone,
    reportSynthesisHistory,
    reportSynthesisLoaded,
    reportSynthesisLoading,
    reportSynthesisCreating: computed(() => createSynthesisMutation.isLoading.value),
    reportSynthesisRetrying: computed(() => retrySynthesisMutation.isLoading.value),
    reportSynthesisCancelling: computed(() => cancelSynthesisMutation.isLoading.value),
    reportSynthesisError,
    reportSynthesisIsActive,
    reportSynthesisCanRetry,
    reportComparisons,
    setReportsActive,
    loadReport,
    loadReportEvidence,
    loadReportSynthesis,
    refreshReportSynthesis,
    selectReportSynthesisVersion,
    createReportSynthesisRequest,
    retryReportSynthesisRequest,
    cancelReportSynthesisRequest,
    deleteReportSynthesisVersion,
    exportReport,
    prepareMarkdown,
  };
});
