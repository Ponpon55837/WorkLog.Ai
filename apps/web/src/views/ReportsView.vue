<script setup lang="ts">
import { nextTick } from "vue";
import { PhChartBar, PhDownloadSimple, PhFolder, PhMagnifyingGlass } from "@phosphor-icons/vue";
import PageHeader from "../components/layout/PageHeader.vue";
import PageToolbar from "../components/layout/PageToolbar.vue";
import ProjectFilterSelect from "../components/domain/ProjectFilterSelect.vue";
import ReportCopyButton from "../components/domain/ReportCopyButton.vue";
import ReportEvidencePanel from "../components/domain/ReportEvidencePanel.vue";
import ReportOverviewPanel from "../components/domain/ReportOverviewPanel.vue";
import ReportRawRecordsPanel from "../components/domain/ReportRawRecordsPanel.vue";
import ReportRisksPanel from "../components/domain/ReportRisksPanel.vue";
import ReportTrendPanel from "../components/domain/ReportTrendPanel.vue";
import ReportWorkPanel from "../components/domain/ReportWorkPanel.vue";
import UiActionMenu from "../components/ui/UiActionMenu.vue";
import UiDateRangeMenu from "../components/ui/UiDateRangeMenu.vue";
import UiEmptyState from "../components/ui/UiEmptyState.vue";
import UiFilterChips from "../components/ui/UiFilterChips.vue";
import UiFlash from "../components/ui/UiFlash.vue";
import UiSegmentedControl from "../components/ui/UiSegmentedControl.vue";
import UiSkeleton from "../components/ui/UiSkeleton.vue";
import UiTextInput from "../components/ui/UiTextInput.vue";
import UiUnderlineNav from "../components/ui/UiUnderlineNav.vue";
import { useReportsView } from "../composables/useReportsView";
import { t } from "../i18n";

const {
  description,
  reportPeriod,
  periodOptions,
  reportRange,
  reportDatePickerRange,
  reportProjectId,
  exportItems,
  reportLoading,
  reportExportLoading,
  exportReport,
  reportError,
  report,
  tab,
  tabs,
  reportEvidenceQuery,
  reportComparisons,
  reportSessionLoading,
  reportSessionItems,
  reportSessionPageInfo,
  reportSessionPageSize,
  reportEvidenceLoading,
  reportEvidenceUnavailable,
  reportEvidencePageSize,
  reportEvidenceKind,
  openSession,
  openReportSession,
  openReportEvidence,
  changeRawPage,
  changeEvidencePage,
  appliedEvidenceFilter,
  evidenceFilterChips,
  evidenceExportNote,
  clearEvidenceFilter,
} = useReportsView();

async function removeEvidenceFilter(key?: string): Promise<void> {
  clearEvidenceFilter(key);
  await nextTick();
  // With the last chip the whole row goes, and UiFilterChips has nothing left to focus.
  if (!evidenceFilterChips.value.length) document.getElementById(`report-tab-${tab.value}`)?.focus();
}
</script>

<template>
  <PageHeader class="reports__header" :description="description">
    <template #actions>
      <UiSegmentedControl v-model="reportPeriod" :options="periodOptions" :label="t('reports.chooseReportPeriod')" />
      <div class="reports__period-control" data-testid="report-period-date-control">
        <!-- The report API requires both bounds and has no unbounded custom-range mode. -->
        <UiDateRangeMenu
          v-if="reportPeriod === 'custom'"
          v-model="reportRange"
          variant="button"
          :label="t('common.customRange')"
          :allow-all-dates="false"
        />
        <UiDateRangeMenu
          v-else
          v-model="reportDatePickerRange"
          selection-mode="single"
          variant="button"
          :label="t('reports.chooseReportDate')"
        />
      </div>
      <ProjectFilterSelect v-model="reportProjectId" :icon="PhFolder" size="md" />
      <ReportCopyButton />
      <UiActionMenu
        :label="t('common.export')"
        :icon="PhDownloadSimple"
        variant="button"
        align="end"
        :items="exportItems"
        :header="evidenceExportNote || undefined"
        :loading="Boolean(reportExportLoading)"
        @select="exportReport"
      />
    </template>
  </PageHeader>

  <UiFlash v-if="reportError" tone="danger">{{ reportError }}</UiFlash>
  <UiSkeleton v-if="reportLoading && !report" variant="card" :count="4" :label="t('reports.loadingTheWorkReport')" />
  <UiEmptyState
    v-else-if="!report && !reportError"
    :icon="PhChartBar"
    :title="t('reports.noReportYet')"
    :description="t('reports.afterYouChooseAPeriod')"
  />

  <template v-else-if="report">
    <UiFlash
      v-if="report.sessionTruncation?.currentPeriod || report.sessionTruncation?.previousPeriod"
      tone="attention"
      :title="t('reports.theReportCoversOnlyPart')"
      data-testid="report-session-truncation"
    >
      <span v-if="report.sessionTruncation?.currentPeriod">{{ t("reports.thisPeriodExceedsTheReport") }}</span>
      <span v-if="report.sessionTruncation?.previousPeriod">{{ t("reports.theComparisonPeriodExceedsThe") }}</span>
      <span v-if="report.sessionTruncation?.currentPeriod">
        {{ t("reports.sessionDetailsShownOfTotal", { shown: report.sessions.length, total: report.totals.sessions }) }}
      </span>
      {{ t("reports.summariesTrendsProjectSharesAnd") }}
    </UiFlash>

    <PageToolbar>
      <UiUnderlineNav v-model="tab" :items="tabs" :label="t('reports.workReportTabs')" id-prefix="report" />
      <div v-if="tab === 'evidence'" class="reports__evidence-search">
        <UiTextInput
          v-model="reportEvidenceQuery"
          type="search"
          :icon="PhMagnifyingGlass"
          :label="t('reports.searchSourceEvidence')"
          :placeholder="t('reports.searchSessionsSourcesOrEvidence')"
        />
      </div>
    </PageToolbar>
    <UiFilterChips
      :chips="evidenceFilterChips"
      clearable
      @remove="removeEvidenceFilter"
      @clear="removeEvidenceFilter()"
    />

    <ReportOverviewPanel
      v-if="tab === 'overview'"
      :report="report"
      :report-comparisons="reportComparisons"
      @open="openSession"
      @show-all="tab = 'raw'"
    />
    <ReportWorkPanel
      v-else-if="tab === 'work'"
      :report="report"
      @open="openSession"
      @open-report-session="openReportSession"
    />
    <ReportTrendPanel v-else-if="tab === 'trend'" :report="report" />
    <ReportRisksPanel v-else-if="tab === 'risks'" :report="report" @open-report-session="openReportSession" />
    <ReportRawRecordsPanel
      v-else-if="tab === 'raw'"
      v-model:page-size="reportSessionPageSize"
      :items="reportSessionItems"
      :loading="reportSessionLoading"
      :page-info="reportSessionPageInfo"
      @page="changeRawPage"
      @open="openSession"
    />
    <ReportEvidencePanel
      v-else
      v-model:page-size="reportEvidencePageSize"
      v-model:kind="reportEvidenceKind"
      :report="report"
      :loading="reportEvidenceLoading"
      :unavailable="reportEvidenceUnavailable"
      :query="appliedEvidenceFilter.evidenceQuery"
      @page="changeEvidencePage"
      @open="openReportEvidence"
    />
  </template>
</template>

<style scoped>
/* The period, range and scope line is long: the controls go under it before it is cut. */
.reports__header :deep(.page-header__copy) {
  flex-basis: 460px;
}

.reports__period-control {
  flex: 0 0 236px;
  width: 236px;
  min-width: 0;
}

.reports__period-control :deep(.ui-date-range__trigger),
.reports__period-control :deep(.ui-text-input) {
  width: 100%;
}

.reports__period-control :deep(.ui-date-range__trigger) {
  justify-content: space-between;
}

.reports__evidence-search {
  flex: 1 1 100%;
  padding: var(--space-2) 0;
}

@media (max-width: 639px) {
  .reports__period-control {
    flex: 1 1 100%;
    width: 100%;
  }
}
</style>
