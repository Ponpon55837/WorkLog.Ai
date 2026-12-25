<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed, onBeforeUnmount, onMounted } from "vue";
import { PhChartBar, PhFolder } from "@phosphor-icons/vue";
import type { WorkReport } from "@work-intelligence/core";
import ActivityHeatmap from "./ActivityHeatmap.vue";
import ReportStackBars from "./ReportStackBars.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiBarChart from "../ui/UiBarChart.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiMeter from "../ui/UiMeter.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiStack from "../ui/UiStack.vue";
import UiStatCard from "../ui/UiStatCard.vue";
import UiStatGrid from "../ui/UiStatGrid.vue";
import type { Tone } from "../ui/types";
import { useActivityStore } from "../../stores/activity";
import { useReportsStore } from "../../stores/reports";
import { formatPeriodRange, formatReportTrendLabel, localDate } from "../../utils/format";
import { verifyMarks } from "../../utils/verify-marks";
import type { TrendBar } from "../../utils/report-trend";
import ReportSection from "./ReportSection.vue";
import { intlLocale, t } from "../../i18n";

const { report } = defineProps<{ report: WorkReport }>();
const emit = defineEmits<{ "open-day": [date: string]; "open-period": [range: { from: string; to: string }] }>();
const reportsStore = useReportsStore();
const { reportTrendBars } = storeToRefs(reportsStore);
const activity = useActivityStore();
const { days, activityLoaded, activityError } = storeToRefs(activity);

const trend = computed(() => ({
  labels: report.trends.map((point) => formatReportTrendLabel(point.date, report.trendGranularity)),
  series: [
    {
      name: t("reports.seriesSessions"),
      tone: "accent" as const,
      values: report.trends.map((point) => point.sessions),
    },
    { name: t("reports.seriesEvents"), tone: "done" as const, values: report.trends.map((point) => point.events) },
  ],
}));

const marks = computed(verifyMarks);
const periods = computed(() =>
  (reportTrendBars.value ?? []).map((bar) => ({
    key: bar.from,
    short:
      report.period === "year"
        ? bar.from.slice(0, 4)
        : `${Number(bar.from.slice(5, 7))}/${Number(bar.from.slice(8, 10))}`,
    name: periodName(bar),
    counts: bar.counts,
    current: bar.from === report.range.from,
  })),
);

const dailySessionBuckets = computed(() =>
  report.timeSlots.map((slot) => {
    const end = String(slot.startHour + 3).padStart(2, "0");
    return {
      label: `${String(slot.startHour).padStart(2, "0")}:00–${end}:59`,
      count: slot.sessions,
      events: slot.events,
    };
  }),
);
const dailySessionPeak = computed(() => Math.max(1, ...dailySessionBuckets.value.map((bucket) => bucket.count)));

function periodName(bar: TrendBar): string {
  if (report.period !== "month" && report.period !== "year") return formatPeriodRange(bar);
  const parts = report.period === "year" ? {} : { month: "long" as const };
  return new Intl.DateTimeFormat(intlLocale(), { year: "numeric", ...parts }).format(localDate(bar.from));
}

function total(bar: TrendBar["counts"]): number {
  return bar ? bar.passed + bar.partial + bar.failed + bar.none : 0;
}

function openPeriod(index: number): void {
  const bar = reportTrendBars.value?.[index];
  if (bar) emit("open-period", { from: bar.from, to: bar.to });
}

function bucketSegments(bucket: { label: string; count: number }): { value: number; tone: Tone; label: string }[] {
  return [{ value: bucket.count, tone: "accent", label: bucket.label }];
}

onMounted(() => {
  activity.setActive(true);
  reportsStore.setReportTrendActive(true);
});
onBeforeUnmount(() => {
  activity.setActive(false);
  reportsStore.setReportTrendActive(false);
});
</script>

<template>
  <UiStack
    id="report-panel-trend"
    tag="section"
    class="report-chapter"
    role="tabpanel"
    aria-labelledby="report-tab-trend"
  >
    <ReportSection :title="t('reports.lastEightPeriods')">
      <UiSkeleton v-if="!reportTrendBars" variant="text" :count="3" :label="t('reports.loadingTheWorkReport')" />
      <template v-else>
        <ReportStackBars :bars="periods" @select="openPeriod" />
        <UiDisclosure plain :title="t('reports.asTable')">
          <div class="reports__trend-table" role="region" :aria-label="t('reports.lastEightPeriods')" tabindex="0">
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ t("reports.period") }}</th>
                  <th scope="col">{{ t("reports.pieces") }}</th>
                  <th v-for="mark in marks" :key="mark.key" scope="col">{{ mark.label }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="bar in periods" :key="bar.key">
                  <th scope="row">{{ bar.name }}</th>
                  <td v-if="!bar.counts" :colspan="marks.length + 1">{{ t("reports.periodUnread") }}</td>
                  <template v-else>
                    <td>{{ total(bar.counts) }}</td>
                    <td v-for="mark in marks" :key="mark.key">{{ bar.counts[mark.key] }}</td>
                  </template>
                </tr>
              </tbody>
            </table>
          </div>
        </UiDisclosure>
      </template>
    </ReportSection>
    <ReportSection :title="t('reports.workRhythm')">
      <div v-if="report.period === 'day'" class="reports__day-trend">
        <UiStatGrid :columns="2">
          <UiStatCard :label="t('reports.sessionsCompletedThatDay')" :value="report.totals.sessions" />
          <UiStatCard :label="t('reports.eventsThatDay')" :value="report.totals.events" value-tone="success" />
        </UiStatGrid>
        <p class="reports__note">{{ t("reports.bySessionCompletionTimeTime", { timezone: report.timezone }) }}</p>
        <UiStatGrid v-if="report.totals.sessions > 0" :columns="3">
          <UiStatCard
            v-for="bucket in dailySessionBuckets"
            :key="bucket.label"
            compact
            :label="bucket.label"
            :value="t('reports.sessionsEvents', { sessionCount: bucket.count, eventCount: bucket.events })"
          >
            <UiMeter size="sm" :max="dailySessionPeak" :segments="bucketSegments(bucket)" />
          </UiStatCard>
        </UiStatGrid>
        <UiEmptyState
          v-else
          compact
          :icon="PhChartBar"
          :title="t('reports.noSessionsCompletedThatDay')"
          :description="t('reports.theDaySTotalEvents')"
        />
      </div>
      <UiBarChart
        v-else
        :labels="trend.labels"
        :series="trend.series"
        :label="t('reports.completedSessionsAndEventsPer')"
        :table-label="t('reports.asTable')"
      />
    </ReportSection>
    <ReportSection :title="t('reports.projectDistribution')">
      <p v-if="report.projects.length === 0" class="reports__note">{{ t("reports.noProjectData") }}</p>
      <div v-else role="list" :aria-label="t('reports.reportProjectDistributionList')">
        <div v-for="project in report.projects" :key="project.projectName" role="listitem">
          <UiBoxRow
            :title="project.projectName"
            :meta="
              t('reports.sessionsEvents', {
                sessionCount: project.sessionCount,
                eventCount: project.eventCount,
              })
            "
          >
            <template #leading><PhFolder :size="18" aria-hidden="true" /></template>
          </UiBoxRow>
        </div>
      </div>
    </ReportSection>
    <ReportSection :title="t('reports.lastYear')">
      <UiFlash v-if="activityError" tone="danger">{{ activityError }}</UiFlash>
      <UiSkeleton v-else-if="!activityLoaded" variant="text" :count="3" :label="t('dashboard.activityLoading')" />
      <ActivityHeatmap v-else plain :days="days" @select="emit('open-day', $event)" />
    </ReportSection>
  </UiStack>
</template>

<style scoped>
.report-chapter {
  gap: var(--space-8);
}

/* The chart and its table belong to the article: no card padding, and no scroll of their own. */
.report-chapter :deep(.ui-bar-chart) {
  padding: 0;
}

.report-chapter :deep(.ui-bar-chart__data) {
  max-height: none;
}

.reports__trend-table {
  overflow-x: auto;
}

.reports__trend-table table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.reports__trend-table th,
.reports__trend-table td {
  padding: var(--space-2) var(--space-3) var(--space-2) 0;
  border-bottom: 1px solid var(--border-muted);
  text-align: left;
  font-weight: 400;
  white-space: nowrap;
}

.reports__day-trend {
  display: grid;
  gap: var(--space-3);
}

.reports__note {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
