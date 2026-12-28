import { useMutation, useQueryCache } from "@pinia/colada";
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
  ReportSynthesisState,
  SessionListResult,
  WorkReport,
  WorkReportPeriod,
  WorkSessionRecord,
  SessionDecisionListQueryResult,
  SessionDecisionRecord,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { confirmAction } from "../composables/useConfirm";
import { useToast } from "../composables/useToast";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { evidenceKindLabels, pageSizeToQuery, type ListPageSize } from "../utils/labels";
import { emptyPageInfo } from "./sessions";
import { trendBars, trendPeriods, trendRequests, type TrendBar } from "../utils/report-trend";
import { buildReportBuckets } from "../utils/report";
import { queryKeys } from "./query-keys";
import { useProjectsStore } from "./projects";
import { useTodayStore } from "./today";
import { locale, t } from "../i18n";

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
/** The most decision records one request returns. */
export const DECIDED_DECISION_LIMIT = 200;

export const useReportsStore = defineStore("reports", () => {
  const queryCache = useQueryCache();
  const reportsActive = ref(false);
  /** Only the trend chapter reads the earlier periods. */
  const reportTrendActive = ref(false);
  /** Only the risks chapter reads the decision records. */
  const reportDecisionsActive = ref(false);
  const reportPeriod = ref<ReportViewPeriod>("week");
  const todayStore = useTodayStore();
  const projectsStore = useProjectsStore();
  const reportDate = ref(todayStore.today);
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
  /** The version a link names: that one is shown, or none. */
  const linkedSummaryId = ref("");

  /** The one reading of the evidence filter: the list, the preview and both downloads send exactly this. */
  const appliedEvidenceFilter = computed(() => ({
    evidenceKind: reportEvidenceKind.value || undefined,
    evidenceQuery: appliedReportEvidenceQuery.value || undefined,
  }));
  const evidenceFilterChips = computed(() => {
    const { evidenceKind, evidenceQuery } = appliedEvidenceFilter.value;
    return [
      ...(evidenceQuery ? [{ key: "query", label: t("reports.evidenceQueryChip", { value: evidenceQuery }) }] : []),
      ...(evidenceKind
        ? [{ key: "kind", label: t("reports.evidenceKindChip", { value: evidenceKindLabels[evidenceKind] }) }]
        : []),
    ];
  });

  function reportScope(): { period: ReportPeriod; date?: string; from?: string; to?: string; projectId?: string } {
    const projectId = reportProjectId.value || undefined;
    if (reportPeriod.value === "custom") {
      // The server ignores period when from/to are given; it still needs a valid value.
      return { period: "week", from: reportRange.value.from, to: reportRange.value.to, projectId };
    }
    return { period: reportPeriod.value, date: reportDate.value || undefined, projectId };
  }

  /** The report holds text written in one language, so the language on screen is part of what is asked for and cached. */
  function reportRequest() {
    return { ...reportScope(), locale: locale.value };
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
      ...reportRequest(),
      evidencePage: reportEvidencePage.value,
      evidencePageSize: reportEvidencePageSize.value,
      ...appliedEvidenceFilter.value,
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

  /** What stays on screen while another page of evidence or another language of the same report loads. */
  function samePeriodReport(
    previousData: ReportQueryResult | undefined,
    previousEntry: { key: readonly unknown[] } | undefined,
  ): ReportQueryResult | undefined {
    const previousScope = previousEntry?.key.at(-1);
    if (!previousScope || typeof previousScope !== "object") return undefined;
    return sameReportScope(previousScope as Record<string, unknown>, reportScope()) ? previousData : undefined;
  }

  /** A list stays only while another page of it loads: rows of another filter would sit under this filter's name. */
  function sameEvidenceList(
    previousData: ReportQueryResult | undefined,
    previousEntry: { key: readonly unknown[] } | undefined,
  ): ReportQueryResult | undefined {
    const previous = previousEntry?.key.at(-1) as Record<string, unknown> | undefined;
    const { evidenceKind, evidenceQuery } = appliedEvidenceFilter.value;
    return previous?.evidenceKind === evidenceKind && previous?.evidenceQuery === evidenceQuery
      ? samePeriodReport(previousData, previousEntry)
      : undefined;
  }

  const reportQuery = useQuery<ReportQueryResult>({
    key: () => [...queryKeys.reports.report, reportRequest()],
    enabled: reportsActive,
    placeholderData: samePeriodReport,
    query: ({ signal }) => useApi().client.getReport({ ...reportRequest(), knowledgeCounts: true }, signal),
  });
  const baseReport = computed<WorkReport | null>(() => {
    if (reportBlocked.value) return null;
    const result = reportQuery.data.value;
    return result?.outcome === "report" ? result : null;
  });
  const evidenceQuery = useQuery<ReportQueryResult>({
    key: () => [...queryKeys.reports.evidence, evidenceScope()],
    enabled: computed(() => reportsActive.value && reportEvidenceActive.value && Boolean(baseReport.value)),
    placeholderData: sameEvidenceList,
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
  /** The stacks of `periods` from the timeline's day counts; a failed request leaves its periods unread. */
  async function readBars(
    periods: ReturnType<typeof trendPeriods>,
    today: string,
    projectId: string | undefined,
    signal: AbortSignal,
  ): Promise<TrendBar[]> {
    const requests = trendRequests(periods, today);
    const answers = await Promise.all(
      requests.map(async (request) => {
        try {
          const result = await useApi().client.getTimeline({ ...request, projectId, limit: 1 }, signal);
          return result.outcome === "timeline" ? (result.totals?.days ?? null) : null;
        } catch (error) {
          if (signal.aborted) throw error;
          return null;
        }
      }),
    );
    return trendBars(periods, requests, answers);
  }

  function trendScope() {
    const current = baseReport.value;
    return {
      period: current?.period,
      from: current?.range.from,
      to: current?.range.to,
      today: todayStore.today,
      projectId: reportProjectId.value || undefined,
    };
  }

  const trendQuery = useQuery<TrendBar[]>({
    // Under the graph prefix, so a change that refreshes the timeline refreshes these bars with it.
    key: () => [...queryKeys.views.timeline, "report-trend", trendScope()],
    enabled: computed(() => reportsActive.value && reportTrendActive.value && Boolean(baseReport.value)),
    query: async ({ signal }) => {
      const { period, from, to, today, projectId } = trendScope();
      if (!period || !from || !to) throw new Error("A report must be loaded before its earlier periods.");
      return readBars(trendPeriods(period, { from, to }), today, projectId, signal);
    },
  });
  const reportTrendBars = computed<TrendBar[] | null>(() => trendQuery.data.value ?? null);

  /** The overview's columns, read only for a period with more Sessions than the report carries. */
  const bucketQuery = useQuery({
    key: () => [...queryKeys.views.timeline, "report-buckets", trendScope()],
    enabled: computed(() => reportsActive.value && Boolean(baseReport.value?.sessionTruncation.currentPeriod)),
    query: async ({ signal }) => {
      if (!baseReport.value) throw new Error("A report must be loaded before its columns.");
      const ranges = buildReportBuckets(baseReport.value).map((bucket) => ({ from: bucket.date, to: bucket.to }));
      const { today, projectId } = trendScope();
      return readBars(ranges, today, projectId, signal);
    },
  });
  const reportBucketBars = computed<TrendBar[] | null>(() => bucketQuery.data.value ?? null);

  // The read holds the newest records only, so a chosen project asks for its own: other projects' would crowd them out.
  const decisionScope = computed(() => ({
    status: "all" as const,
    limit: DECIDED_DECISION_LIMIT,
    projectRoot: projectsStore.projects.find(({ id }) => id === reportProjectId.value)?.rootPath,
  }));
  const decisionsQuery = useQuery<SessionDecisionListQueryResult>({
    // Under the decision list prefix, so a review anywhere refreshes who proposed what.
    key: () => [...queryKeys.sessionDecisions.list, "report", decisionScope.value],
    enabled: computed(() => reportsActive.value && reportDecisionsActive.value),
    query: ({ signal }) => useApi().client.listSessionDecisions(decisionScope.value, signal),
  });
  const reportDecisionRecords = computed<SessionDecisionRecord[] | null>(() => {
    const result = decisionsQuery.data.value;
    return result?.outcome === "session_decisions" ? result.items : null;
  });

  const synthesisQuery = useQuery({
    key: () => [...queryKeys.reports.synthesis, synthesisScope()],
    enabled: computed(() => reportsActive.value && Boolean(baseReport.value)),
    query: async ({ signal }) => {
      const scope = synthesisScope();
      const [state, summaries] = await Promise.all([
        useApi().client.getReportSynthesisState(synthesisRequestScope(), signal),
        useApi().client.listReportSummaries({ ...scope, currentOnly: false }, signal),
      ]);
      return { state, summaries };
    },
  });

  // A failed reload is the report view's to show: rejecting here would report a saved write as failed.
  const createSynthesisMutation = useMutation({
    mutation: (input: ReportSynthesisInput) => useApi().client.createReportSynthesisRequest(input),
    onSuccess: async (result) => {
      if (result.outcome !== "report_synthesis_request") return;
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: queryKeys.reports.synthesis }),
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
      ]);
    },
  });
  const retrySynthesisMutation = useMutation({
    mutation: (requestId: string) => useApi().client.retryReportSynthesisRequest(requestId),
    onSuccess: async (result) => {
      if (result.outcome !== "report_synthesis_request_retried") return;
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: queryKeys.reports.synthesis }),
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
      ]);
    },
  });
  const cancelSynthesisMutation = useMutation({
    mutation: (requestId: string) => useApi().client.cancelReportSynthesisRequest(requestId),
    onSuccess: async (result) => {
      if (result.outcome !== "report_synthesis_request_cancelled") return;
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: queryKeys.reports.synthesis }),
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
      ]);
    },
  });
  const deleteSynthesisMutation = useMutation({
    mutation: (summaryId: string) => useApi().client.deleteReportSummary(summaryId),
    onSuccess: async (result) => {
      // Not found: another window removed it, and the list here still shows it.
      if (result.outcome === "skipped") return;
      await Promise.allSettled([queryCache.invalidateQueries({ key: queryKeys.reports.synthesis })]);
    },
  });

  /** A filter is applied and no list for it is here: the report's own list is unfiltered, so it cannot stand in. */
  const reportEvidenceUnavailable = computed(
    () => evidenceFilterChips.value.length > 0 && evidenceQuery.data.value?.outcome !== "report",
  );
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
    return reportEvidenceUnavailable.value ? { ...result, evidence: [], evidencePageInfo: emptyPageInfo } : result;
  });
  /**
   * What an export says before it is sent; empty without a filter. The count is only of the filtered list: a filtered
   * list is no subset of the unfiltered one (a Session's matching events can outnumber its one preview).
   */
  const evidenceExportNote = computed(() => {
    if (!evidenceFilterChips.value.length) return "";
    const filters = evidenceFilterChips.value.map((chip) => chip.label).join(t("reports.evidenceFilterSeparator"));
    const result = evidenceQuery.data.value;
    return result?.outcome === "report" && !evidenceQuery.isPlaceholderData.value
      ? t("reports.evidenceExportCounted", { count: result.evidencePageInfo.total, filters })
      : t("reports.evidenceExportFiltered", { filters });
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
  /** The server's reading for the viewer's group (its calendar over these dates); the Web compares no zone label. */
  const reportSynthesisState = computed<ReportSynthesisState | null>(() => {
    if (!report.value) return null;
    const result = synthesisQuery.data.value?.state;
    return result?.outcome === "report_synthesis_state" ? result : null;
  });
  const reportSynthesisRequest = computed<ReportSynthesisRequest | null>(
    () => reportSynthesisState.value?.request ?? null,
  );
  const reportSynthesisHistory = computed<ReportSummary[]>(() => {
    if (!report.value) return [];
    const result = synthesisQuery.data.value?.summaries;
    return result?.outcome === "report_summaries" ? result.summaries : [];
  });
  /** The key of the viewer's calendar over these dates: a version with this key is of the viewer's group. */
  const reportSynthesisCalendarKey = computed(() => reportSynthesisState.value?.calendarKey ?? "");
  /** A picked version, else the server's current version of the viewer's group (or of the not-recorded group). */
  const reportSynthesisSummary = computed<ReportSummary | null>(() => {
    const state = reportSynthesisState.value;
    const wanted = linkedSummaryId.value || selectedSummaryId.value;
    // The state holds the current version of every calendar group, the history only the newest versions of all.
    const known = [state?.summary, ...(state?.otherSummaries ?? []), ...reportSynthesisHistory.value];
    const found = wanted ? known.find((summary) => summary?.id === wanted) : undefined;
    return found ?? (linkedSummaryId.value ? null : (state?.summary ?? null));
  });
  /** The current version of another calendar's group, offered when the viewer's group has none. */
  const reportSynthesisOtherZoneSummary = computed<ReportSummary | null>(() =>
    reportSynthesisSummary.value ? null : (reportSynthesisState.value?.otherSummaries[0] ?? null),
  );
  /** The zone label of the shown version when it belongs to another calendar's group; empty otherwise. */
  const reportSynthesisForeignZone = computed(() => {
    const summary = reportSynthesisSummary.value;
    if (summary?.calendarKey === undefined || summary.calendarKey === reportSynthesisCalendarKey.value) return "";
    return summary.timeZone ?? "";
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
    const state = synthesisQuery.data.value?.state;
    if (state?.outcome === "skipped" || state?.outcome === "invalid_range") return state.reason;
    const summaries = synthesisQuery.data.value?.summaries;
    return summaries?.outcome === "skipped" ? summaries.reason : "";
  });
  /** The linked version was looked for in a finished reading and is not there; a failed reading says nothing. */
  const reportSynthesisLinkUnavailable = computed(
    () =>
      Boolean(linkedSummaryId.value) &&
      reportSynthesisLoaded.value &&
      !reportSynthesisLoading.value &&
      !reportSynthesisError.value &&
      !reportSynthesisSummary.value,
  );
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
        label: t("reports.recordedWork"),
        comparison: report.value.comparison.sessions,
        foot: "",
      },
      {
        key: "events",
        label: t("reports.recordedEvents"),
        comparison: report.value.comparison.events,
        foot: "",
      },
      {
        key: "changedFiles",
        label: t("reports.changedFiles"),
        comparison: report.value.comparison.changedFiles,
        foot: report.value.totals.changedFilesOversizedSessions
          ? t("common.notTheSameAsGitOversized", { count: report.value.totals.changedFilesOversizedSessions })
          : t("common.notTheSameAsGit"),
      },
    ];
  });

  // A picked version holds until the current one changes: a refetch that only repeats it must not take the reader back.
  watch(
    () => reportSynthesisState.value?.summary?.id,
    () => {
      selectedSummaryId.value = "";
    },
  );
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

  function setReportTrendActive(active: boolean): void {
    reportTrendActive.value = active;
  }

  function setReportDecisionsActive(active: boolean): void {
    reportDecisionsActive.value = active;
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
    // Applied even while another period loads, or the search box and the applied filter stay apart.
    reportEvidenceActive.value = true;
    appliedReportEvidenceQuery.value = reportEvidenceQuery.value.trim();
    if (!report.value) return;
    reportActionError.value = "";
  }

  /** Takes effect at once, without the search box's delay: an export started next must not carry the old filter. */
  function clearEvidenceFilter(key?: string): void {
    if (key !== "kind") {
      reportEvidenceQuery.value = "";
      appliedReportEvidenceQuery.value = "";
    }
    if (key !== "query") reportEvidenceKind.value = "";
    reportEvidencePage.value = 1;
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
    linkedSummaryId.value = "";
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
      // Removed by the reader, so there is nothing to explain.
      if (linkedSummaryId.value === summary.id) linkedSummaryId.value = "";
      useToast().showToast(t("reports.reportVersionRemoved"));
    } catch (error) {
      reportSynthesisActionError.value = errorMessage(error, t("reports.couldNotRemoveTheReport"));
    }
  }

  async function prepareMarkdown(signal?: AbortSignal) {
    if (!report.value) throw new Error(t("reports.loadAReportBeforeExporting"));
    const result = await useApi().client.exportReport(
      {
        ...reportRequest(),
        format: "markdown",
        ...appliedEvidenceFilter.value,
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
        ...reportRequest(),
        format,
        ...appliedEvidenceFilter.value,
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
    reportEvidenceUnavailable,
    reportEvidencePage,
    reportEvidencePageSize,
    reportEvidenceKind,
    reportEvidenceQuery,
    appliedEvidenceFilter,
    evidenceFilterChips,
    evidenceExportNote,
    reportSessionItems,
    reportSessionPage,
    reportSessionPageSize,
    reportSessionPageInfo,
    reportSessionLoading,
    reportSynthesisRequest,
    reportSynthesisSummary,
    linkedSummaryId,
    reportSynthesisLinkUnavailable,
    reportSynthesisOtherZoneSummary,
    reportSynthesisForeignZone,
    reportSynthesisCalendarKey,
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
    reportTrendBars,
    reportBucketBars,
    setReportTrendActive,
    reportDecisionRecords,
    setReportDecisionsActive,
    setReportsActive,
    loadReport,
    loadReportEvidence,
    clearEvidenceFilter,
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
