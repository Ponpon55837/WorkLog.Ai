<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed, nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from "vue";
import {
  PhArrowsIn,
  PhArrowsOut,
  PhCaretDown,
  PhCaretLeft,
  PhCaretRight,
  PhCaretUp,
  PhChartBar,
  PhClipboardText,
  PhDownloadSimple,
  PhFolder,
  PhMagnifyingGlass,
  PhSparkle,
} from "@phosphor-icons/vue";
import PageHeader from "../components/layout/PageHeader.vue";
import Workbench from "../components/layout/Workbench.vue";
import ProjectFilterSelect from "../components/domain/ProjectFilterSelect.vue";
import ReportChapterNav from "../components/domain/ReportChapterNav.vue";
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
import UiIconButton from "../components/ui/UiIconButton.vue";
import UiSegmentedControl from "../components/ui/UiSegmentedControl.vue";
import UiSkeleton from "../components/ui/UiSkeleton.vue";
import UiTextInput from "../components/ui/UiTextInput.vue";
import { useMediaQuery } from "../composables/useMediaQuery";
import { useReportsView } from "../composables/useReportsView";
import { useReaderFull } from "../composables/useReaderDock";
import { useReportPresentationStore } from "../stores/report-presentation";
import { useReportsStore } from "../stores/reports";
import { useSessionsStore } from "../stores/sessions";
import type { ReportTab } from "../utils/labels";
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
  chapterOpen,
  closeChapter,
  nextPeriodBlocked,
  shiftPeriod,
  openDay,
  listScope,
  reportPage,
  reportEvidencePage,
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
const reportsStore = useReportsStore();
const {
  reportSynthesisSummary: summary,
  reportSynthesisIsActive: synthesisActive,
  reportSynthesisCanRetry: synthesisCanRetry,
  reportSynthesisLoading,
  reportSynthesisLoaded,
  reportSynthesisError,
  reportSynthesisCreating,
} = storeToRefs(reportsStore);
const { data: presentation, saving: presentationSaving } = storeToRefs(useReportPresentationStore());
const { selectedDetail } = storeToRefs(useSessionsStore());
const wide = useMediaQuery("(min-width: 768px)");
const full = useReaderFull();
const heading = useTemplateRef<HTMLElement>("heading");

const reading = computed(() => chapterOpen.value && Boolean(report.value));
const chapterIndex = computed(() => tabs.value.findIndex((item) => item.value === tab.value));
const chapterLabel = computed(() => tabs.value[chapterIndex.value]?.label ?? "");
const shownPresentation = computed(() =>
  tab.value === "overview" && presentation.value && presentation.value.summaryId === summary.value?.id
    ? presentation.value
    : null,
);
const canRegenerate = computed(
  () => tab.value === "overview" && summary.value && !synthesisActive.value && !synthesisCanRetry.value,
);

function selectChapter(value: ReportTab): void {
  tab.value = value;
}

function stepChapter(step: -1 | 1): void {
  const item = tabs.value[chapterIndex.value + step];
  if (item) selectChapter(item.value);
}

/** J and K move between chapters, F reads full page, Esc leaves a chapter on a narrow screen. An open Session keeps them. */
function onKeydown(event: KeyboardEvent): void {
  const target = event.target as HTMLElement | null;
  if (
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    selectedDetail.value ||
    document.body.classList.contains("modal-open") ||
    target?.closest("input, textarea, select, [contenteditable='true'], [role='menu']")
  )
    return;
  const key = event.key.toLowerCase();
  if (key === "j") stepChapter(1);
  else if (key === "k") stepChapter(-1);
  else if (key === "f" && wide.value) full.value = !full.value;
  else if (key === "escape" && !wide.value && reading.value) closeChapter();
}

async function removeEvidenceFilter(key?: string): Promise<void> {
  clearEvidenceFilter(key);
  await nextTick();
  // With the last chip the whole row goes, and UiFilterChips has nothing left to focus.
  if (!evidenceFilterChips.value.length) {
    (document.getElementById(`report-tab-${tab.value}`) ?? heading.value)?.focus();
  }
}

watch(tab, async () => {
  await nextTick();
  heading.value?.closest(".workbench__reader")?.scrollTo({ top: 0 });
});

// Leaving a chapter also resets `tab`, so the one that was open is kept for the focus to return to.
let openChapter = tab.value;
watch(
  [reading, tab],
  ([open, value]) => {
    if (open) openChapter = value;
  },
  { immediate: true },
);

// One column at a time: the focus follows to the column that appears.
watch(
  reading,
  async (open) => {
    if (wide.value) return;
    await nextTick();
    if (open) heading.value?.focus();
    else document.getElementById(`report-tab-${openChapter}`)?.focus();
  },
  { flush: "post" },
);

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  full.value = false;
});
</script>

<template>
  <Workbench :reading="reading">
    <template #head>
      <PageHeader class="reports__header">
        <template #actions>
          <ProjectFilterSelect v-model="reportProjectId" :icon="PhFolder" size="md" />
        </template>
      </PageHeader>
      <UiSegmentedControl v-model="reportPeriod" :options="periodOptions" :label="t('reports.chooseReportPeriod')" />
      <div class="reports__period">
        <UiIconButton
          :icon="PhCaretLeft"
          :label="t('reports.previousPeriod')"
          :disabled="reportPeriod === 'custom'"
          @click="shiftPeriod(-1)"
        />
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
        <UiIconButton
          :icon="PhCaretRight"
          :label="t('reports.nextPeriod')"
          :disabled="nextPeriodBlocked"
          @click="shiftPeriod(1)"
        />
      </div>
    </template>

    <UiFlash v-if="reportError" tone="danger">{{ reportError }}</UiFlash>
    <UiSkeleton v-if="reportLoading && !report" variant="card" :count="4" :label="t('reports.loadingTheWorkReport')" />
    <UiEmptyState
      v-else-if="!report && !reportError"
      :icon="PhChartBar"
      :title="t('reports.noReportYet')"
      :description="t('reports.afterYouChooseAPeriod')"
    />
    <ReportChapterNav
      v-else-if="report"
      :items="tabs"
      :current="tab"
      :label="t('reports.workReportTabs')"
      :manual="!wide"
      @select="selectChapter"
    />

    <template #reader>
      <template v-if="report">
        <div class="reports__toolbar" role="toolbar" :aria-label="t('reports.reportActions')">
          <UiIconButton v-if="!wide" :icon="PhCaretLeft" :label="t('reports.backToChapters')" @click="closeChapter" />
          <!-- What only the overview has stands before the gap, so the others never move. -->
          <ReportCopyButton
            v-if="shownPresentation"
            :icon="PhClipboardText"
            :summary-id="shownPresentation.summaryId"
            :revision="shownPresentation.revision"
            :disabled="presentationSaving"
          />
          <UiIconButton
            v-if="canRegenerate"
            :icon="PhSparkle"
            :label="t('reports.regenerateSynthesis')"
            :loading="reportSynthesisCreating"
            :disabled="reportSynthesisLoading || !reportSynthesisLoaded || !!reportSynthesisError"
            @click="reportsStore.createReportSynthesisRequest()"
          />
          <span class="reports__toolbar-gap"></span>
          <ReportCopyButton />
          <UiActionMenu
            :label="t('common.export')"
            :icon="PhDownloadSimple"
            icon-only
            align="end"
            :items="exportItems"
            :header="evidenceExportNote || undefined"
            :loading="Boolean(reportExportLoading)"
            @select="exportReport"
          />
          <UiIconButton
            :icon="PhCaretUp"
            :label="t('reports.previousChapter')"
            :disabled="chapterIndex <= 0"
            @click="stepChapter(-1)"
          />
          <UiIconButton
            :icon="PhCaretDown"
            :label="t('reports.nextChapter')"
            :disabled="chapterIndex >= tabs.length - 1"
            @click="stepChapter(1)"
          />
          <UiIconButton
            v-if="wide"
            :icon="full ? PhArrowsIn : PhArrowsOut"
            :label="full ? t('session.exitFullPage') : t('session.fullPage')"
            @click="full = !full"
          />
        </div>
        <UiFlash
          v-if="report.sessionTruncation?.currentPeriod || report.sessionTruncation?.previousPeriod"
          tone="attention"
          :title="t('reports.theReportCoversOnlyPart')"
          data-testid="report-session-truncation"
        >
          <span v-if="report.sessionTruncation?.currentPeriod">{{ t("reports.thisPeriodExceedsTheReport") }}</span>
          <span v-if="report.sessionTruncation?.previousPeriod">{{ t("reports.theComparisonPeriodExceedsThe") }}</span>
          <span v-if="report.sessionTruncation?.currentPeriod">
            {{
              t("reports.sessionDetailsShownOfTotal", { shown: report.sessions.length, total: report.totals.sessions })
            }}
          </span>
          {{ t("reports.summariesTrendsProjectSharesAnd") }}
        </UiFlash>
        <p class="reports__kicker">{{ description }}</p>
        <h2 ref="heading" class="reports__chapter" tabindex="-1">{{ chapterLabel }}</h2>
        <UiTextInput
          v-if="tab === 'evidence'"
          v-model="reportEvidenceQuery"
          class="reports__evidence-search"
          type="search"
          :icon="PhMagnifyingGlass"
          :label="t('reports.searchSourceEvidence')"
          :placeholder="t('reports.searchSessionsSourcesOrEvidence')"
        />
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
          @show-all="selectChapter('raw')"
        />
        <ReportWorkPanel
          v-else-if="tab === 'work'"
          :report="report"
          :scope="listScope"
          @open="openSession"
          @open-report-session="openReportSession"
        />
        <ReportTrendPanel v-else-if="tab === 'trend'" :report="report" :scope="listScope" @open-day="openDay" />
        <ReportRisksPanel
          v-else-if="tab === 'risks'"
          :report="report"
          :scope="listScope"
          @open-report-session="openReportSession"
        />
        <ReportRawRecordsPanel
          v-else-if="tab === 'raw'"
          v-model:page-size="reportSessionPageSize"
          :items="reportSessionItems"
          :loading="reportSessionLoading"
          :page-info="reportSessionPageInfo"
          :scope="`${listScope} ${reportPage} ${reportSessionPageSize}`"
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
          :scope="`${listScope} ${reportEvidencePage} ${reportEvidencePageSize} ${reportEvidenceKind} ${appliedEvidenceFilter.evidenceQuery}`"
          @page="changeEvidencePage"
          @open="openReportEvidence"
        />
      </template>
    </template>
  </Workbench>
</template>

<style scoped>
.reports__header :deep(.page-header__copy) {
  flex-basis: 100%;
}

.reports__header :deep(.page-header__actions) {
  flex: 1 1 100%;
}

.reports__period {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-top: var(--space-2);
}

.reports__period-control {
  flex: 1;
  min-width: 0;
}

.reports__period-control :deep(.ui-date-range__trigger),
.reports__period-control :deep(.ui-text-input) {
  width: 100%;
}

.reports__period-control :deep(.ui-date-range__trigger) {
  justify-content: space-between;
}

/* A list that fills the reader stops this far above its bottom edge. */
:deep(.workbench__main) {
  padding-top: 0;
  padding-bottom: var(--space-6);
}

/* Actions on the whole report stay where they are, however long the chapter is. */
.reports__toolbar {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin: 0 calc(-1 * var(--space-6)) var(--space-3);
  padding: var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--border-muted);
  background: var(--bg-surface);
}

.reports__toolbar-gap {
  flex: 1;
}

.reports__kicker {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.reports__chapter {
  margin: var(--space-1) 0 var(--space-4);
  font-size: var(--text-xl);
  font-weight: 600;
}

.reports__chapter:focus {
  outline: none;
}

.reports__evidence-search {
  margin-bottom: var(--space-3);
}
</style>
