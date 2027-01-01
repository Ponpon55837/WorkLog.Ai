<script setup lang="ts">
import { storeToRefs } from "pinia";
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import { PhChartBar } from "@phosphor-icons/vue";
import type { ReportPage } from "@work-intelligence/core";
import ActivityHeatmap from "./ActivityHeatmap.vue";
import ReportStackBars from "./ReportStackBars.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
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
import { trendBars, type TrendBar } from "../../utils/report-trend";
import ReportSection from "./ReportSection.vue";
import { intlLocale, t } from "../../i18n";

const { report } = defineProps<{ report: ReportPage }>();
const emit = defineEmits<{ "open-day": [date: string]; "open-period": [range: { from: string; to: string }] }>();
const reportsStore = useReportsStore();
const { reportTrendBars, reportProjectId } = storeToRefs(reportsStore);
const activity = useActivityStore();
const { finishedDays, activityLoaded, activityError } = storeToRefs(activity);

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

/** The shown period point by point. */
const points = computed(() => {
  const ranges = report.trends.map(({ date }) => ({
    from: date,
    to: report.trendGranularity === "month" ? monthEnd(date) : date,
  }));
  const bars = trendBars(ranges, [], [report.days]);
  return report.trends.map((point, index) => ({
    ...point,
    name: formatReportTrendLabel(point.date, report.trendGranularity),
    counts: bars[index]?.counts ?? null,
  }));
});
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

function monthEnd(date: string): string {
  const [year, month] = date.split("-").map(Number);
  return new Date(Date.UTC(year!, month!, 0)).toISOString().slice(0, 10);
}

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

watch(reportProjectId, (project) => activity.setActive(true, project));

onMounted(() => {
  activity.setActive(true, reportProjectId.value);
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
        <ReportStackBars legend :label="t('reports.lastEightPeriods')" :bars="periods" @select="openPeriod" />
        <UiDisclosure flat :title="t('reports.asTable')">
          <div class="reports__trend-table" role="region" :aria-label="t('reports.lastEightPeriods')" tabindex="0">
            <table>
              <thead>
                <tr>
                  <th scope="col">{{ t("reports.period") }}</th>
                  <th scope="col">{{ t("reports.pieces") }}</th>
                  <th scope="col">{{ t("reports.seriesEvents") }}</th>
                  <th v-for="mark in marks" :key="mark.key" scope="col">{{ mark.label }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="bar in periods" :key="bar.key">
                  <th scope="row">{{ bar.name }}</th>
                  <td v-if="!bar.counts" :colspan="marks.length + 2">{{ t("reports.periodUnread") }}</td>
                  <template v-else>
                    <td>{{ total(bar.counts) }}</td>
                    <td>{{ bar.current ? report.totals.events : "—" }}</td>
                    <td v-for="mark in marks" :key="mark.key">{{ bar.counts[mark.key] }}</td>
                  </template>
                </tr>
              </tbody>
              <tbody v-if="points.length > 1">
                <tr>
                  <th scope="rowgroup" :colspan="marks.length + 3">{{ t("reports.workRhythm") }}</th>
                </tr>
                <tr v-for="point in points" :key="point.date">
                  <th scope="row">{{ point.name }}</th>
                  <td>{{ point.sessions }}</td>
                  <td>{{ point.events }}</td>
                  <td v-for="mark in marks" :key="mark.key">{{ point.counts ? point.counts[mark.key] : "—" }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </UiDisclosure>
      </template>
    </ReportSection>
    <ReportSection :title="t('reports.lastYear')">
      <UiFlash v-if="activityError" tone="danger">{{ activityError }}</UiFlash>
      <UiSkeleton v-else-if="!activityLoaded" variant="text" :count="3" :label="t('dashboard.activityLoading')" />
      <ActivityHeatmap v-else plain :days="finishedDays" @select="emit('open-day', $event)" />
    </ReportSection>
    <ReportSection v-if="report.period === 'day'" :title="t('reports.workRhythm')">
      <div class="reports__day-trend">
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
    </ReportSection>
  </UiStack>
</template>

<style scoped>
.report-chapter {
  gap: var(--space-8);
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
