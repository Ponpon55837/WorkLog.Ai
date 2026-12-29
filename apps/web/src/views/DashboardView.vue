<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { ArrowRight, ChartColumn, CircleCheckBig, FolderGit2, Inbox, ListChecks, ShieldCheck } from "lucide-vue-next";
import type { WorkSessionRecord } from "@work-intelligence/core";
import PageHeader from "../components/layout/PageHeader.vue";
import AttentionBox from "../components/domain/AttentionBox.vue";
import ActivityHeatmap from "../components/domain/ActivityHeatmap.vue";
import DashboardCycle from "../components/domain/DashboardCycle.vue";
import DashboardInsights from "../components/domain/DashboardInsights.vue";
import FirstRunChecklist from "../components/domain/FirstRunChecklist.vue";
import SessionRow from "../components/domain/SessionRow.vue";
import StatusLabel from "../components/domain/StatusLabel.vue";
import VerificationBreakdown from "../components/domain/VerificationBreakdown.vue";
import UiBox from "../components/ui/UiBox.vue";
import UiBoxRow from "../components/ui/UiBoxRow.vue";
import UiBoxTitle from "../components/ui/UiBoxTitle.vue";
import UiButton from "../components/ui/UiButton.vue";
import UiEmptyState from "../components/ui/UiEmptyState.vue";
import UiFlash from "../components/ui/UiFlash.vue";
import UiSkeleton from "../components/ui/UiSkeleton.vue";
import UiSparkline from "../components/ui/UiSparkline.vue";
import UiSplitLayout from "../components/ui/UiSplitLayout.vue";
import UiStatCard from "../components/ui/UiStatCard.vue";
import UiStatGrid from "../components/ui/UiStatGrid.vue";
import VirtualList from "../components/VirtualList.vue";
import { router } from "../router";
import { useActivityStore } from "../stores/activity";
import { useDashboardStore } from "../stores/dashboard";
import { useProjectsStore } from "../stores/projects";
import { useSessionsStore } from "../stores/sessions";
import { useSystemStatusStore } from "../stores/system-status";
import { useTodayStore } from "../stores/today";
import { formatRelative, localDate } from "../utils/format";
import { trackingStatus } from "../utils/status";
import { weeklySessionTotals } from "../utils/week-trend";
import { intlLocale, t } from "../i18n";

const projectsStore = useProjectsStore();
const { dashboard, dashboardLoaded, projects, projectsLoaded, recentSessions, initialDataReady } =
  storeToRefs(projectsStore);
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
const { days: activityDays, activityLoaded, activityError } = storeToRefs(activityStore);
const sessionsStore = useSessionsStore();
const { openSessionDetail } = sessionsStore;
const systemStatusStore = useSystemStatusStore();
const { today } = storeToRefs(useTodayStore());
const { systemStatus, systemStatusLoading, systemStatusError } = storeToRefs(systemStatusStore);

const attentionBox = ref<InstanceType<typeof AttentionBox> | null>(null);

// Where the box sits is decided once, when the first count arrives, so it is never remounted afterwards.
const attentionPlaced = ref(false);
const attentionFirst = ref(false);

const pausedCount = computed(() => projects.value.filter((project) => project.status === "paused").length);
const visibleProjects = computed(() =>
  [...projects.value].sort((a, b) => Number(b.status === "tracked") - Number(a.status === "tracked")).slice(0, 6),
);
const todayText = computed(() =>
  new Intl.DateTimeFormat(intlLocale(), { dateStyle: "full" }).format(localDate(today.value)),
);
const TREND_WEEKS = 8;
const weekTrend = computed(() => weeklySessionTotals(activityDays.value, localDate(today.value), TREND_WEEKS));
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
const showFirstRunChecklist = computed(
  () => initialDataReady.value && (dashboard.value.trackedProjects === 0 || dashboard.value.finalizedSessions === 0),
);

function openSession(session: WorkSessionRecord): void {
  void openSessionDetail(session.id, {
    origin: { kind: "list", ids: recentSessions.value.map((item) => item.id) },
  });
}

async function openDayReport(date: string): Promise<void> {
  await router.push({ name: "reports", query: { period: "day", date } });
}

watch(
  [attentionLoaded, attentionFailed],
  ([loaded, failed]) => {
    if (attentionPlaced.value || !(loaded || failed)) return;
    attentionPlaced.value = true;
    attentionFirst.value = (attentionCount.value ?? 0) > 0;
  },
  { immediate: true },
);
watch(showFirstRunChecklist, (visible) => systemStatusStore.setSystemStatusActive(visible), { immediate: true });

onMounted(() => activityStore.setActive(true));
onBeforeUnmount(() => {
  activityStore.setActive(false);
  systemStatusStore.setSystemStatusActive(false);
});
</script>

<template>
  <PageHeader
    :description="t('dashboard.projectsTracked', { today: todayText, trackedProjects: dashboard.trackedProjects })"
  >
    <template #actions>
      <UiButton :icon="ChartColumn" :to="{ name: 'reports' }">{{ t("dashboard.thisWeekSReport") }}</UiButton>
      <UiButton :icon="ListChecks" :to="{ name: 'sessions' }">{{ t("dashboard.allSessions") }}</UiButton>
    </template>
  </PageHeader>

  <FirstRunChecklist
    v-if="showFirstRunChecklist"
    class="dashboard__first-run"
    :has-project="projects.length > 0"
    :has-tracked-project="dashboard.trackedProjects > 0"
    :has-session="dashboard.finalizedSessions > 0"
    :agent-connections="systemStatus?.agents ?? null"
    :agent-status-loading="systemStatusLoading"
    :agent-status-error="systemStatusError"
    :desktop-managed="systemStatus?.desktop?.managed === true"
  />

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
    <ActivityHeatmap v-else :days="activityDays" @select="openDayReport" />
  </UiBox>

  <AttentionBox v-if="attentionPlaced && attentionFirst" ref="attentionBox" class="dashboard__attention" />

  <DashboardCycle class="dashboard__cycle" />

  <UiStatGrid class="dashboard__stats">
    <UiStatCard
      featured
      :label="t('dashboard.sessionsCompletedThisWeek')"
      :icon="CircleCheckBig"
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
      :icon="ShieldCheck"
      :value="
        weekReportFailed
          ? t('attention.unavailable')
          : weekReportLoaded
            ? weekVerification.passed
            : t('attention.loadingShort')
      "
      :suffix="weekReportLoaded ? t('dashboard.passed', { total: weekVerification.total }) : undefined"
    >
      <VerificationBreakdown v-if="weekReportLoaded" :counts="weekVerification" />
    </UiStatCard>
    <UiStatCard
      :label="t('common.trackedProjects')"
      :icon="FolderGit2"
      :value="dashboard.trackedProjects"
      :foot="`${t('dashboard.explicitOptIn')}${pausedCount ? t('dashboard.paused', { pausedCount }) : ''}`"
    />
    <UiStatCard
      :label="t('common.pending')"
      :icon="Inbox"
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
      @select="attentionBox?.reveal()"
    />
  </UiStatGrid>

  <DashboardInsights class="dashboard__insights" />

  <UiSplitLayout>
    <template #main>
      <AttentionBox v-if="attentionPlaced && !attentionFirst" ref="attentionBox" />

      <UiBox>
        <template #header>
          <UiBoxTitle :title="t('dashboard.recentlyCompletedWork')" />
          <UiButton size="sm" variant="invisible" :trailing-icon="ArrowRight" :to="{ name: 'sessions' }">{{
            t("dashboard.viewAll")
          }}</UiButton>
        </template>
        <UiEmptyState
          v-if="dashboardLoaded && recentSessions.length === 0"
          compact
          :icon="ListChecks"
          :title="t('common.noWorkRecordsYet')"
          :description="t('dashboard.addAProjectOnThe')"
        >
          <template #action
            ><UiButton :to="{ name: 'projects' }">{{ t("dashboard.goToProjects") }}</UiButton></template
          >
        </UiEmptyState>
        <VirtualList
          v-else-if="recentSessions.length > 0"
          :items="recentSessions"
          :item-key="(item) => item.id"
          :enabled="recentSessions.length > 5"
          :estimate-item-height="112"
          max-height="min(40vh, 360px)"
          grow-to-viewport
          :label="t('dashboard.recentlyCompletedWorkList')"
        >
          <template #default="{ item: session }">
            <SessionRow :session="session" @open="openSession" />
          </template>
        </VirtualList>
      </UiBox>
    </template>

    <template #aside>
      <UiBox>
        <template #header>
          <UiBoxTitle :title="t('dashboard.projectStatus')" />
          <UiButton size="sm" variant="invisible" :to="{ name: 'projects' }">{{ t("dashboard.manage") }}</UiButton>
        </template>
        <UiEmptyState
          v-if="projectsLoaded && projects.length === 0"
          compact
          :icon="FolderGit2"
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
                ><component
                  :is="trackingStatus[project.status].icon"
                  :size="16"
                  :stroke-width="1.75"
                  aria-hidden="true"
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
    </template>
  </UiSplitLayout>
</template>

<style scoped>
.dashboard__activity,
.dashboard__attention,
.dashboard__cycle,
.dashboard__insights {
  margin-bottom: var(--space-4);
}
.dashboard__stats {
  margin-bottom: var(--space-4);
}

/* One large chart card and three small ones; the large card takes a full row once the grid drops to two columns. */
.dashboard__stats.ui-stat-grid {
  grid-template-columns: minmax(0, 2fr) repeat(3, minmax(0, 1fr));
}

@media (max-width: 959px) {
  .dashboard__stats.ui-stat-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .dashboard__stats > :first-child {
    grid-column: 1 / -1;
  }
}

.dashboard__first-run {
  margin-bottom: var(--space-4);
}

.dashboard__path {
  color: var(--fg-muted);
}

.dashboard__project-meta {
  margin-top: 2px;
  color: var(--fg-muted);
  font-size: var(--text-xs);
}
</style>
