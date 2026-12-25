<script setup lang="ts">
import { computed, onBeforeUnmount, watch } from "vue";
import { useRoute } from "vue-router";
import { PhCalendarBlank, PhFire, PhTreeStructure } from "@phosphor-icons/vue";
import { storeToRefs } from "pinia";
import PageHeader from "../components/layout/PageHeader.vue";
import PageToolbar from "../components/layout/PageToolbar.vue";
import GraphHotspotsBox from "../components/domain/GraphHotspotsBox.vue";
import GraphTimelineBox from "../components/domain/GraphTimelineBox.vue";
import GraphNodePanel from "../components/domain/GraphNodePanel.vue";
import ThreadsBoard from "../components/domain/ThreadsBoard.vue";
import UiButton from "../components/ui/UiButton.vue";
import UiFlash from "../components/ui/UiFlash.vue";
import UiUnderlineNav from "../components/ui/UiUnderlineNav.vue";
import { stringQuery, useRouteQuery } from "../composables/useRouteQuery";
import { router } from "../router";
import { useGraphStore } from "../stores/graph";
import { useProjectsStore } from "../stores/projects";
import { latestTrackedProjectId } from "../utils/graph-default-project";
import { t } from "../i18n";

type GraphTab = "graph" | "timeline" | "hotspots";
const graphTabs: readonly GraphTab[] = ["graph", "timeline", "hotspots"];

const route = useRoute();
const graphStore = useGraphStore();
const { graphProjectId, graphProjectResolved, graphProjectParam, graphSearch, pathFinderOpen } =
  storeToRefs(graphStore);
const projectsStore = useProjectsStore();
const { dashboard, dashboardLoaded, projectsLoaded, initialDataFailed, trackedProjects } = storeToRefs(projectsStore);

useRouteQuery("project", graphProjectParam, stringQuery());
useRouteQuery("q", graphSearch, stringQuery());

const tab = computed<GraphTab>({
  get: () => {
    const value = String(route.params.tab ?? "");
    return (graphTabs as readonly string[]).includes(value) ? (value as GraphTab) : "graph";
  },
  set: (value) =>
    void router.replace({ name: "graph", params: { tab: value === "graph" ? undefined : value }, query: route.query }),
});
const tabItems = [
  { value: "graph" as const, label: t("threads.tab"), icon: PhTreeStructure },
  { value: "timeline" as const, label: t("graph.timeline"), icon: PhCalendarBlank },
  { value: "hotspots" as const, label: t("threads.hotspotsTab"), icon: PhFire },
];

const latestProjectId = computed(() => latestTrackedProjectId(dashboard.value.recentSessions, trackedProjects.value));

function chooseProject(projectId: string | undefined): void {
  graphStore.chooseGraphProject(projectId ?? "");
}

function retryProjectData(): void {
  void Promise.allSettled([projectsStore.loadDashboard(), projectsStore.loadProjects()]);
}

watch(
  [dashboardLoaded, projectsLoaded, initialDataFailed, graphProjectResolved, latestProjectId],
  () => {
    if (graphProjectResolved.value) return;
    if (initialDataFailed.value) graphStore.resolveDefaultGraphProject(undefined);
    else if (dashboardLoaded.value && projectsLoaded.value)
      graphStore.resolveDefaultGraphProject(latestProjectId.value);
  },
  { immediate: true },
);
watch(pathFinderOpen, (open) => graphStore.setGraphActive(open), { immediate: true });

onBeforeUnmount(() => {
  pathFinderOpen.value = false;
  graphStore.setGraphActive(false);
  graphStore.selectGraphNode(null);
  // The panel goes with the page, so its own watcher no longer clears the path.
  graphStore.clearGraphPath();
});
</script>

<template>
  <PageHeader :description="t('graph.usesOnlySavedStructuredData')" />

  <PageToolbar>
    <UiUnderlineNav v-model="tab" :items="tabItems" :label="t('graph.workGraphTabs')" id-prefix="graph" />
  </PageToolbar>

  <section v-if="tab === 'timeline'" id="graph-panel-timeline" role="tabpanel" aria-labelledby="graph-tab-timeline">
    <GraphTimelineBox :project-id="graphProjectId" @update:project-id="chooseProject" />
  </section>
  <section
    v-else-if="tab === 'hotspots'"
    id="graph-panel-hotspots"
    role="tabpanel"
    aria-labelledby="graph-tab-hotspots"
  >
    <GraphHotspotsBox :project-id="graphProjectId" @update:project-id="chooseProject" />
  </section>

  <section v-else id="graph-panel-graph" class="graph-threads" role="tabpanel" aria-labelledby="graph-tab-graph">
    <UiFlash v-if="initialDataFailed" tone="danger" data-testid="graph-project-data-error">
      {{ t("graph.couldNotLoadProjectData") }}
      <template #actions
        ><UiButton size="sm" @click="retryProjectData">{{ t("common.retry") }}</UiButton></template
      >
    </UiFlash>
    <ThreadsBoard />
  </section>
  <GraphNodePanel />
</template>

<style scoped>
.graph-threads {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
</style>
