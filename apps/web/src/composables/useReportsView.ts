import { storeToRefs } from "pinia";
import { computed, onBeforeUnmount, watch } from "vue";
import { useRoute } from "vue-router";
import {
  PhClockCounterClockwise,
  PhDownloadSimple,
  PhListBullets,
  PhChartBar,
  PhClipboardText,
  PhChartLineUp,
  PhWarning,
} from "@phosphor-icons/vue";
import type { ReportEvidence, ReportExportFormat, WorkSessionRecord } from "@work-intelligence/core";
import { useProjectOptions } from "../composables/useProjectOptions";
import { enumQuery, stringQuery, useRouteQuery } from "../composables/useRouteQuery";
import { router } from "../router";
import { useReportsStore, type ReportViewPeriod } from "../stores/reports";
import { useSessionsStore } from "../stores/sessions";
import { useTodayStore } from "../stores/today";
import { reportEvidenceTarget } from "../utils/evidence-focus";
import { shiftReportDate } from "../utils/report-period";
import { formatPeriodRange, localDate, toDateInputValue } from "../utils/format";
import { reportPeriodNames, reportTabOptions, type ReportTab } from "../utils/labels";
import { t } from "../i18n";

function createReportsViewModel() {
  const route = useRoute();

  const reportsStore = useReportsStore();
  const todayStore = useTodayStore();

  const {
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
    reportSessionItems,
    reportSessionPage,
    reportSessionPageSize,
    reportSessionPageInfo,
    reportSessionLoading,
    reportComparisons,
    appliedEvidenceFilter,
    evidenceFilterChips,
    evidenceExportNote,
  } = storeToRefs(reportsStore);

  const { loadReport, loadReportEvidence, clearEvidenceFilter, exportReport } = reportsStore;

  const sessionsStore = useSessionsStore();
  const { openSessionDetail } = sessionsStore;

  const periods: ReportViewPeriod[] = ["day", "week", "month", "quarter", "year", "custom"];

  const reportFrom = computed({
    get: () => reportRange.value.from,
    set: (from: string) => (reportRange.value = { ...reportRange.value, from }),
  });

  const reportTo = computed({
    get: () => reportRange.value.to,
    set: (to: string) => (reportRange.value = { ...reportRange.value, to }),
  });

  const reportDatePickerRange = computed({
    get: () => ({ from: reportDate.value, to: reportDate.value }),
    set: (range: { from: string; to: string }) => (reportDate.value = range.from || range.to),
  });

  useRouteQuery("period", reportPeriod, enumQuery(periods, "week"));

  // Read on every use: a date that stops being today has to show up in the address.
  useRouteQuery("date", reportDate, {
    ...stringQuery(),
    get defaultValue() {
      return todayStore.today;
    },
  });

  useRouteQuery("from", reportFrom, stringQuery());

  useRouteQuery("to", reportTo, stringQuery());

  useRouteQuery("project", reportProjectId, stringQuery());

  function setDefaultCustomRange(): void {
    const today = todayStore.refresh();
    const start = localDate(today);
    start.setDate(start.getDate() - 13);
    reportRange.value = { from: toDateInputValue(start), to: today };
  }

  function hasIncompleteCustomRange(): boolean {
    return !reportRange.value.from || !reportRange.value.to;
  }

  if (reportPeriod.value === "custom" && hasIncompleteCustomRange()) {
    setDefaultCustomRange();
  }

  watch([reportPeriod, reportDate, reportRange, reportProjectId], ([period]) => {
    if (period === "custom" && hasIncompleteCustomRange()) {
      setDefaultCustomRange();
      return;
    }
    void loadReport(true);
  });

  void loadReport(true);

  const tabIds = reportTabOptions.map((option) => option.id);

  const tab = computed<ReportTab>({
    get: () => (tabIds.includes(route.params.tab as ReportTab) ? (route.params.tab as ReportTab) : "overview"),
    set: (value) => void router.replace({ name: "reports", params: { tab: value }, query: route.query }),
  });

  /** A chapter named in the address: on a narrow screen it shows instead of the list. */
  const chapterOpen = computed(() => Boolean(route.params.tab));

  function closeChapter(): void {
    void router.replace({ name: "reports", params: { tab: undefined }, query: route.query });
  }

  const nextPeriodBlocked = computed(
    () => reportPeriod.value === "custom" || (report.value?.range.to ?? "") >= todayStore.today,
  );

  function shiftPeriod(step: -1 | 1): void {
    reportDate.value = shiftReportDate(reportPeriod.value, reportDate.value, step);
  }

  /** One navigation: writing the period and date as state would race the change of chapter. */
  function openPeriod(
    query: { period: ReportViewPeriod; date?: string; from?: string; to?: string },
    chapter: ReportTab = tab.value,
  ): void {
    void router.replace({
      name: "reports",
      params: { tab: chapter },
      query: { ...route.query, date: undefined, from: undefined, to: undefined, ...query },
    });
  }

  function openDay(date: string): void {
    openPeriod({ period: "day", date }, "overview");
  }

  /** Another stretch of the same kind of period, as a bar of the trend names it. */
  function openRange(range: { from: string; to: string }): void {
    const period = reportPeriod.value;
    openPeriod(period === "custom" ? { period, ...range } : { period, date: range.from });
  }

  /** What a list shows: a refetch under the same scope keeps the reading position. */
  const listScope = computed(() =>
    JSON.stringify([reportPeriod.value, reportDate.value, reportRange.value, reportProjectId.value]),
  );

  const tabIcons = {
    overview: PhChartBar,
    work: PhClockCounterClockwise,
    trend: PhChartLineUp,
    risks: PhWarning,
    raw: PhListBullets,
    evidence: PhClipboardText,
  } as const;

  const chapterHints: Record<ReportTab, string> = {
    overview: t("reports.chapterOverview"),
    work: t("reports.chapterWork"),
    trend: t("reports.chapterTrend"),
    risks: t("reports.chapterRisks"),
    raw: t("reports.chapterRaw"),
    evidence: t("reports.chapterEvidence"),
  };

  const tabs = computed(() =>
    reportTabOptions.map((option) => ({
      value: option.id,
      label: option.shortLabel,
      hint: chapterHints[option.id],
      icon: tabIcons[option.id],
      count: tabCount(option.id),
    })),
  );

  function tabCount(id: ReportTab): number | undefined {
    const current = report.value;
    if (!current) {
      return undefined;
    }
    const counts: Record<ReportTab, number | undefined> = {
      overview: undefined,
      work: current.totals.sessions,
      trend: undefined,
      risks: current.risks.length + current.decisions.length,
      raw: reportSessionPageInfo.value.total,
      evidence: reportEvidenceUnavailable.value ? undefined : current.evidencePageInfo.total,
    };
    return counts[id];
  }

  const periodShortLabels: Record<ReportViewPeriod, string> = {
    day: t("common.day"),
    week: t("common.week"),
    month: t("common.month"),
    quarter: t("reports.quarter"),
    year: t("reports.year"),
    custom: t("reports.custom"),
  };

  const periodOptions = periods.map((period) => ({ value: period, label: periodShortLabels[period] }));

  const projectItems = useProjectOptions({ allLabel: () => t("reports.allProjects") });

  const projectLabel = computed(
    () => projectItems.value.find((item) => item.value === reportProjectId.value)?.label ?? t("reports.allProjects"),
  );

  const exportItems = [
    { value: "markdown" as ReportExportFormat, label: t("reports.downloadMarkdown"), icon: PhDownloadSimple },
    { value: "json" as ReportExportFormat, label: t("common.exportJson"), icon: PhDownloadSimple },
  ];

  const rangeText = computed(() => (report.value ? formatPeriodRange(report.value.range) : ""));

  /** The line over every chapter: which report this is. */
  const kicker = computed(() => {
    const current = report.value;
    if (!current) return "";
    const parts = [reportPeriodNames[current.period], rangeText.value];
    if (reportProjectId.value) parts.push(projectLabel.value);
    return parts.join(" · ");
  });

  function openSession(session: WorkSessionRecord, list: readonly WorkSessionRecord[]): void {
    void openSessionDetail(session.id, { origin: { kind: "list", ids: list.map((item) => item.id) } });
  }

  async function openReportSession(sessionId: string | undefined): Promise<void> {
    await openSessionDetail(sessionId, { failureMessage: t("reports.couldNotLoadTheSource") });
  }

  /** An attachment opens its Session at that attachment, named by its stable id; other evidence opens the Session. */
  async function openReportEvidence(evidence: ReportEvidence): Promise<void> {
    const { sessionId, evidenceId } = reportEvidenceTarget(evidence);
    await openSessionDetail(sessionId, {
      failureMessage: t("reports.couldNotLoadTheSource"),
      ...(evidenceId ? { evidenceId } : {}),
    });
  }

  function changeRawPage(page: number): void {
    reportSessionPage.value = page;
  }

  function changeEvidencePage(page: number): void {
    reportEvidencePage.value = page;
    void loadReportEvidence();
  }

  function reloadEvidenceFromFirstPage(): void {
    reportEvidencePage.value = 1;
    void loadReportEvidence();
  }

  watch(reportSessionPageSize, () => {
    reportSessionPage.value = 1;
  });

  watch([reportEvidencePageSize, reportEvidenceKind], reloadEvidenceFromFirstPage);

  let evidenceTimer: number | undefined;

  watch(reportEvidenceQuery, () => {
    window.clearTimeout(evidenceTimer);
    evidenceTimer = window.setTimeout(reloadEvidenceFromFirstPage, 300);
  });

  onBeforeUnmount(() => {
    window.clearTimeout(evidenceTimer);
    reportsStore.setReportsActive(false);
  });

  return {
    kicker,
    rangeText,
    report,
    reportPeriod,
    periodOptions,
    reportRange,
    reportDatePickerRange,
    reportProjectId,
    exportItems,
    reportLoading,
    reportExportLoading,
    loadReport,
    exportReport,
    reportError,
    tab,
    tabs,
    chapterOpen,
    closeChapter,
    nextPeriodBlocked,
    shiftPeriod,
    openDay,
    openPeriod,
    openRange,
    listScope,
    reportPage: reportSessionPage,
    reportEvidencePage,
    reportEvidenceQuery,
    reportEvidenceLoading,
    reportEvidenceUnavailable,
    reportEvidencePageSize,
    reportEvidenceKind,
    reportSessionLoading,
    reportSessionItems,
    reportSessionPageInfo,
    reportSessionPageSize,
    reportComparisons,
    openSession,
    openReportSession,
    openReportEvidence,
    changeRawPage,
    changeEvidencePage,
    appliedEvidenceFilter,
    evidenceFilterChips,
    evidenceExportNote,
    clearEvidenceFilter,
  };
}

export function useReportsView(): ReturnType<typeof createReportsViewModel> {
  return createReportsViewModel();
}
