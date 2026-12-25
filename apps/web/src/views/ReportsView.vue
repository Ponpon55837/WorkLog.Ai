<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import {
  PhCaretDown,
  PhCaretLeft,
  PhCaretRight,
  PhCaretUp,
  PhChartBar,
  PhDownloadSimple,
  PhFolder,
  PhMagnifyingGlass,
} from "@phosphor-icons/vue";
import PageHeader from "../components/layout/PageHeader.vue";
import ReaderFullButton from "../components/layout/ReaderFullButton.vue";
import Workbench from "../components/layout/Workbench.vue";
import ProjectFilterSelect from "../components/domain/ProjectFilterSelect.vue";
import ReportTruncationNotice from "../components/domain/ReportTruncationNotice.vue";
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
import { watchKeyHints } from "../composables/useShellKeys";
import { useReportPresentationStore } from "../stores/report-presentation";
import { useReportsStore } from "../stores/reports";
import { useSessionsStore } from "../stores/sessions";
import type { ReportTab } from "../utils/labels";
import { t } from "../i18n";

const {
  kicker,
  rangeText,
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
  openPeriod,
  openRange,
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
const { reportSynthesisSummary: summary } = storeToRefs(reportsStore);
const { data: presentation, saving: presentationSaving } = storeToRefs(useReportPresentationStore());
const { selectedDetail } = storeToRefs(useSessionsStore());
const wide = useMediaQuery("(min-width: 768px)");
const article = useTemplateRef<HTMLElement>("article");
/** Held here, so changing chapters keeps the version the reader picked. */
const reportVersion = ref<"agent" | "raw">("agent");

const reading = computed(() => chapterOpen.value && Boolean(report.value));
const chapterIndex = computed(() => tabs.value.findIndex((item) => item.value === tab.value));
const chapterTitle = computed(
  () =>
    ({
      overview: "",
      work: t("reports.headWork"),
      trend: t("reports.headTrend"),
      risks:
        report.value?.risks.length || report.value?.agentAutonomousDecisions.pending
          ? t("reports.headRisks")
          : t("reports.headNoRisks"),
      raw: t("reports.headRaw"),
      evidence: t("reports.headEvidence"),
    })[tab.value],
);
const shownPresentation = computed(() =>
  tab.value === "overview" && presentation.value && presentation.value.summaryId === summary.value?.id
    ? presentation.value
    : null,
);
function selectChapter(value: ReportTab): void {
  tab.value = value;
}

function stepChapter(step: -1 | 1): void {
  const item = tabs.value[chapterIndex.value + step];
  if (item) selectChapter(item.value);
}

/** J and K move between chapters, Esc leaves a chapter on a narrow screen. An open Session keeps them. */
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
  else if (key === "escape" && !wide.value && reading.value) closeChapter();
}

function reportTitle(): HTMLElement | null {
  return article.value?.querySelector<HTMLElement>("[data-report-title]") ?? null;
}

async function removeEvidenceFilter(key?: string): Promise<void> {
  clearEvidenceFilter(key);
  await nextTick();
  // With the last chip the whole row goes, and UiFilterChips has nothing left to focus.
  if (!evidenceFilterChips.value.length) {
    (document.getElementById(`report-tab-${tab.value}`) ?? reportTitle())?.focus();
  }
}

watch(tab, async () => {
  await nextTick();
  article.value?.closest(".workbench__reader")?.scrollTo({ top: 0 });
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
    if (open) reportTitle()?.focus();
    else document.getElementById(`report-tab-${openChapter}`)?.focus();
  },
  { flush: "post" },
);

watchKeyHints(() => ["step"]);

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <Workbench :reading="reading" :fullable="Boolean(report)">
    <template #head>
      <PageHeader class="reports__header" :title="t('nav.reports')">
        <template #actions>
          <ProjectFilterSelect
            v-model="reportProjectId"
            :all-label="t('reports.allProjects')"
            :icon="PhFolder"
            size="md"
          />
        </template>
      </PageHeader>
      <UiSegmentedControl
        v-model="reportPeriod"
        class="reports__periods"
        :options="periodOptions"
        :label="t('reports.chooseReportPeriod')"
      />
      <div class="reports__period">
        <p class="reports__range">{{ rangeText }}</p>
        <UiIconButton
          :icon="PhCaretLeft"
          :label="t('reports.previousPeriod')"
          :disabled="reportPeriod === 'custom'"
          @click="shiftPeriod(-1)"
        />
        <UiIconButton
          :icon="PhCaretRight"
          :label="t('reports.nextPeriod')"
          :disabled="nextPeriodBlocked"
          @click="shiftPeriod(1)"
        />
      </div>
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
          <span class="reports__toolbar-gap"></span>
          <!-- Only the overview has it: at the start of the group it moves no other action. -->
          <ReportCopyButton
            v-if="shownPresentation"
            menu
            :summary-id="shownPresentation.summaryId"
            :revision="shownPresentation.revision"
            :disabled="presentationSaving"
          />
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
          <ReaderFullButton />
        </div>
        <div ref="article" class="reports__article">
          <p class="reports__kicker">{{ kicker }}</p>
          <template v-if="tab !== 'overview'">
            <h2 class="reports__chapter" data-report-title tabindex="-1">{{ chapterTitle }}</h2>
            <ReportTruncationNotice :report="report" />
          </template>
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
            v-model:version="reportVersion"
            :report-comparisons="reportComparisons"
            @open="openSession"
            @show-all="selectChapter('raw')"
            @open-bucket="(period, date) => openPeriod({ period, date })"
            ><template #notices><ReportTruncationNotice :report="report" /></template
          ></ReportOverviewPanel>
          <ReportWorkPanel
            v-else-if="tab === 'work'"
            :report="report"
            @open="openSession"
            @open-report-session="openReportSession"
          />
          <ReportTrendPanel v-else-if="tab === 'trend'" :report="report" @open-day="openDay" @open-period="openRange" />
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
        </div>
      </template>
    </template>
  </Workbench>
</template>

<style scoped>
.reports__periods {
  display: flex;
}

.reports__periods :deep(button) {
  flex: 1;
}

.reports__period {
  display: flex;
  align-items: center;
  gap: var(--space-1);
  margin-top: var(--space-2);
}

.reports__range {
  flex: 1;
  min-width: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.reports__period-control {
  margin-top: var(--space-1);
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

.reports__article {
  display: grid;
  gap: var(--space-4);
  min-width: 0;
  max-width: 640px;
}

/* The agreed reading column: 48px in from the pane's edge, the pane's own padding included. */
@media (min-width: 640px) {
  .reports__article {
    box-sizing: content-box;
    padding-inline: var(--space-6);
  }
}

.reports__chapter {
  margin: 0;
  font-size: var(--text-2xl);
  font-weight: 600;
}

.reports__chapter:focus {
  outline: none;
}

/* The filter stands beside the short title; the header's copy otherwise asks for 360px and sends it below. */
.reports__header :deep(.page-header__copy) {
  flex-basis: 0;
}
</style>
