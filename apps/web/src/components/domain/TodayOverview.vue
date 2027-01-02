<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { PhCheckCircle, PhFolder, PhShieldCheck, PhTray, PhX } from "@phosphor-icons/vue";
import ActivityHeatmap from "./ActivityHeatmap.vue";
import DashboardCycle from "./DashboardCycle.vue";
import DashboardInsights from "./DashboardInsights.vue";
import StatusLabel from "./StatusLabel.vue";
import VerificationBreakdown from "./VerificationBreakdown.vue";
import UiBox from "../ui/UiBox.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiBoxTitle from "../ui/UiBoxTitle.vue";
import UiButton from "../ui/UiButton.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiSparkline from "../ui/UiSparkline.vue";
import UiStatCard from "../ui/UiStatCard.vue";
import UiStatGrid from "../ui/UiStatGrid.vue";
import VirtualList from "../VirtualList.vue";
import { router } from "../../router";
import { useActivityStore } from "../../stores/activity";
import { useDashboardStore } from "../../stores/dashboard";
import { useProjectsStore } from "../../stores/projects";
import { useTodayStore } from "../../stores/today";
import { formatRelative, localDate } from "../../utils/format";
import { partiallyVerifiedSessions } from "../../utils/session-list-links";
import { trackingStatus } from "../../utils/status";
import { weeklySessionTotals } from "../../utils/week-trend";
import { nothingListed } from "../../utils/nothing-listed";
import { t } from "../../i18n";

/** The week's numbers, a year of activity and the projects' state, read in place of one record. */
const emit = defineEmits<{ close: []; attention: [] }>();

const { dashboard, projects, projectsLoaded, projectsFailed } = storeToRefs(useProjectsStore());
const dashboardStore = useDashboardStore();
const {
  weekReport,
  weekReportLoaded,
  weekReportFailed,
  weekVerification,
  attentionCount,
  attentionPutAway,
  attentionComplete,
  attentionFailed,
  attentionLoaded,
} = storeToRefs(dashboardStore);
const activityStore = useActivityStore();
const { finishedDays, activityLoaded, activityError } = storeToRefs(activityStore);
const { today } = storeToRefs(useTodayStore());

const TREND_WEEKS = 8;
const pausedCount = computed(() => projects.value.filter((project) => project.status === "paused").length);
const visibleProjects = computed(() =>
  [...projects.value].sort((a, b) => Number(b.status === "tracked") - Number(a.status === "tracked")).slice(0, 6),
);
const weekTrend = computed(() => weeklySessionTotals(finishedDays.value, localDate(today.value), TREND_WEEKS));
const weekTrendLabel = computed(() =>
  t("dashboard.sessionsCompletedPerWeek", { values: weekTrend.value.join(t("session.comma")) }),
);
const weekDelta = computed(() => {
  const comparison = weekReport.value?.comparison.sessions;
  if (!comparison) {
    return undefined;
  }
  const text =
    comparison.direction === "flat"
      ? t("dashboard.sameAsLastWeek")
      : t("dashboard.vsLastWeek", { value: Math.abs(comparison.delta) });
  return { direction: comparison.direction, text };
});

const attentionFoot = computed(() => {
  const count = attentionCount.value;
  if (count === undefined) return undefined;
  if (!attentionComplete.value) return t("attention.waitingForYouIncomplete", { count });
  return count === 0 && attentionPutAway.value > 0
    ? t("attention.allSuppressed", { count: attentionPutAway.value })
    : t("attention.waitingForYou", { count });
});

async function openDayReport(date: string): Promise<void> {
  await router.push({ name: "reports", query: { period: "day", date } });
}
</script>

<template>
  <div class="today-overview" data-testid="today-overview">
    <div class="today-overview__bar">
      <h2 class="today-overview__title">{{ t("dashboard.overviewTitle") }}</h2>
      <span class="today-overview__tracked">{{
        t("dashboard.projectsTrackedCount", { trackedProjects: dashboard.trackedProjects })
      }}</span>
      <UiIconButton :icon="PhX" :label="t('common.close')" @click="emit('close')" />
    </div>
    <UiBox class="dashboard__activity" data-testid="dashboard-activity">
      <template #header>
        <UiBoxTitle :title="t('dashboard.activityTitle')" />
      </template>
      <UiFlash v-if="activityError" tone="danger">
        {{ activityError }}
        <template #actions
          ><UiButton size="sm" @click="activityStore.reloadActivity()">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <UiSkeleton v-else-if="!activityLoaded" variant="text" :count="3" :label="t('dashboard.activityLoading')" />
      <ActivityHeatmap v-else :days="finishedDays" @select="openDayReport" />
    </UiBox>

    <DashboardCycle class="dashboard__cycle" />

    <UiStatGrid class="dashboard__stats">
      <UiStatCard
        featured
        :label="t('dashboard.sessionsCompletedThisWeek')"
        :icon="PhCheckCircle"
        :value="
          weekReportFailed
            ? t('attention.unavailable')
            : weekReportLoaded
              ? (weekReport?.totals.sessions ?? 0)
              : t('attention.loadingShort')
        "
        :delta="weekDelta"
        :foot="t('dashboard.notTheSameAsGit', { finalizedSessions: dashboard.finalizedSessions })"
      >
        <UiSparkline v-if="activityLoaded && !activityError" size="lg" :values="weekTrend" :label="weekTrendLabel" />
      </UiStatCard>
      <UiStatCard
        :label="t('dashboard.verificationThisWeek')"
        :icon="PhShieldCheck"
        :value="
          weekReportFailed
            ? t('attention.unavailable')
            : weekReportLoaded
              ? weekVerification.passed
              : t('attention.loadingShort')
        "
        :suffix="weekReportLoaded ? t('dashboard.passed', { total: weekVerification.total }) : undefined"
      >
        <VerificationBreakdown
          v-if="weekReportLoaded"
          :counts="weekVerification"
          :partial-list="weekReport ? partiallyVerifiedSessions(weekReport) : undefined"
        />
      </UiStatCard>
      <UiStatCard
        :label="t('common.trackedProjects')"
        :icon="PhFolder"
        :value="dashboard.trackedProjects"
        :foot="`${t('dashboard.explicitOptIn')}${pausedCount ? t('dashboard.paused', { pausedCount }) : ''}`"
      />
      <UiStatCard
        :label="t('common.pending')"
        :icon="PhTray"
        :value="
          attentionFailed
            ? t('attention.unavailable')
            : attentionLoaded
              ? (attentionCount ?? t('attention.unavailable'))
              : t('attention.loadingShort')
        "
        :value-tone="attentionCount ? 'attention' : undefined"
        :foot="attentionFoot"
        :action-title="t('attention.jumpToNeedsAttention')"
        @select="emit('attention')"
      />
    </UiStatGrid>

    <DashboardInsights class="dashboard__insights" />

    <UiBox>
      <template #header>
        <UiBoxTitle :title="t('dashboard.projectStatus')" />
        <UiButton size="sm" variant="invisible" :to="{ name: 'projects' }">{{ t("dashboard.manage") }}</UiButton>
      </template>
      <UiFlash v-if="projectsFailed && projects.length === 0" tone="danger">{{
        t("projectExport.projectsFailed")
      }}</UiFlash>
      <UiEmptyState
        v-else-if="nothingListed({ rows: projects.length, read: projectsLoaded })"
        compact
        :icon="PhFolder"
        :title="t('dashboard.noProjectsYet')"
      />
      <VirtualList
        v-else-if="projects.length > 0"
        :items="visibleProjects"
        :item-key="(item) => item.id"
        :enabled="visibleProjects.length > 5"
        :estimate-item-height="96"
        max-height="min(48vh, 520px)"
        grow-to-viewport
        :label="t('dashboard.projectStatusList')"
      >
        <template #default="{ item: project }">
          <UiBoxRow :title="project.name">
            <template #leading
              ><component :is="trackingStatus[project.status].icon" :size="18" aria-hidden="true"
            /></template>
            <template #meta
              ><code class="dashboard__path">{{ project.rootPath }}</code></template
            >
            <div class="dashboard__project-meta">
              {{
                project.lastIngestedAt
                  ? t("dashboard.lastWritten", { value: formatRelative(project.lastIngestedAt) })
                  : t("common.updated", { value: formatRelative(project.updatedAt) })
              }}
            </div>
            <template #trailing><StatusLabel :status="trackingStatus[project.status]" :show-icon="false" /></template>
          </UiBoxRow>
        </template>
      </VirtualList>
    </UiBox>
  </div>
</template>

<style scoped>
.today-overview {
  display: grid;
  gap: var(--space-4);
  min-width: 0;
}

.today-overview__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

.today-overview__title {
  margin: 0;
  font-size: var(--text-xl);
}

.today-overview__tracked {
  flex: 1;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

/* The reader is narrower than the window, so the grid follows the reader's own width. */
.today-overview .ui-stat-grid {
  grid-template-columns: repeat(auto-fit, minmax(min(220px, 100%), 1fr));
}

.dashboard__path {
  color: var(--fg-muted);
}

.dashboard__project-meta {
  margin-top: 2px;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
