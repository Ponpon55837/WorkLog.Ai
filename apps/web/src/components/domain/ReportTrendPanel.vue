<script setup lang="ts">
import { computed } from "vue";
import { ChartColumn, FolderGit2 } from "lucide-vue-next";
import type { WorkReport } from "@work-intelligence/core";
import UiBarChart from "../ui/UiBarChart.vue";
import UiBox from "../ui/UiBox.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiBoxTitle from "../ui/UiBoxTitle.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiMeter from "../ui/UiMeter.vue";
import UiSplitLayout from "../ui/UiSplitLayout.vue";
import UiStatCard from "../ui/UiStatCard.vue";
import UiStatGrid from "../ui/UiStatGrid.vue";
import type { Tone } from "../ui/types";
import VirtualList from "../VirtualList.vue";
import { formatReportTrendLabel } from "../../utils/format";
import { reportScopeId } from "../../utils/report";
import { t } from "../../i18n";

const { report } = defineProps<{ report: WorkReport }>();

const trend = computed(() => ({
  labels: report.trends.map((point) => formatReportTrendLabel(point.date, report.trendGranularity)),
  series: [
    { name: "Sessions", tone: "accent" as const, values: report.trends.map((point) => point.sessions) },
    { name: "Events", tone: "done" as const, values: report.trends.map((point) => point.events) },
  ],
}));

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

function bucketSegments(bucket: { label: string; count: number }): { value: number; tone: Tone; label: string }[] {
  return [{ value: bucket.count, tone: "accent", label: bucket.label }];
}
</script>

<template>
  <UiSplitLayout id="report-panel-trend" role="tabpanel" aria-labelledby="report-tab-trend">
    <template #main>
      <UiBox>
        <template #header><UiBoxTitle :title="t('reports.workRhythm')" /></template>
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
            :icon="ChartColumn"
            :title="t('reports.noSessionsCompletedThatDay')"
            :description="t('reports.theDaySTotalEvents')"
          />
        </div>
        <UiBarChart
          v-else
          :labels="trend.labels"
          :series="trend.series"
          :label="t('reports.completedSessionsAndEventsPer')"
        />
      </UiBox>
    </template>
    <template #aside>
      <UiBox>
        <template #header
          ><UiBoxTitle :title="t('reports.projectDistribution')" :count="report.projects.length"
        /></template>
        <UiEmptyState
          v-if="report.projects.length === 0"
          compact
          :icon="FolderGit2"
          :title="t('reports.noProjectData')"
        />
        <VirtualList
          v-else
          :items="report.projects"
          :list-id="reportScopeId(report)"
          :enabled="true"
          fit-viewport
          fit-viewport-to-panel
          :estimate-item-height="72"
          :label="t('reports.reportProjectDistributionList')"
        >
          <template #default="{ item: project }">
            <UiBoxRow
              :title="project.projectName"
              :meta="
                t('reports.sessionsEvents', {
                  sessionCount: project.sessionCount,
                  eventCount: project.eventCount,
                })
              "
            >
              <template #leading><FolderGit2 :size="16" :stroke-width="1.75" aria-hidden="true" /></template>
              <template #trailing
                ><UiLabel>{{ t("reports.sources", { length: project.sourceSessionIds.length }) }}</UiLabel></template
              >
            </UiBoxRow>
          </template>
        </VirtualList>
      </UiBox>
    </template>
  </UiSplitLayout>
</template>

<style scoped>
.reports__day-trend {
  padding: var(--space-4);
}

.reports__note {
  margin-top: var(--space-3);
  color: var(--fg-muted);
  font-size: var(--text-xs);
}
</style>
