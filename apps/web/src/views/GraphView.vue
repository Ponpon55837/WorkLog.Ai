<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, watch } from "vue";
import { useRoute } from "vue-router";
import { storeToRefs } from "pinia";
import GraphNodePanel from "../components/domain/GraphNodePanel.vue";
import HotspotsBoard from "../components/domain/HotspotsBoard.vue";
import ThreadsBoard from "../components/domain/ThreadsBoard.vue";
import TimelineBoard from "../components/domain/TimelineBoard.vue";
import { stringQuery, useRouteQuery } from "../composables/useRouteQuery";
import { router } from "../router";
import { useGraphStore } from "../stores/graph";
import { GRAPH_TABS, type GraphTab } from "../utils/graph-tabs";

const route = useRoute();
const graphStore = useGraphStore();
const { graphProjectParam, graphLastChoice, graphSearch, pathFinderOpen } = storeToRefs(graphStore);

useRouteQuery("project", graphProjectParam, stringQuery());
useRouteQuery("q", graphSearch, stringQuery());

const tab = computed<GraphTab>({
  get: () => GRAPH_TABS.find((value) => value === route.params.tab) ?? "graph",
  set: (value) => void openTab(value),
});

/** Each tab draws its own list column, tabs included: the focused tab is found again in the new one. */
async function openTab(value: GraphTab): Promise<void> {
  const fromTab = document.activeElement?.getAttribute("role") === "tab";
  const params = { tab: value === "graph" ? undefined : value };
  await router.replace({ name: "graph", params, query: route.query });
  await nextTick();
  if (fromTab) document.getElementById(`graph-tab-${value}`)?.focus();
}

// The page opens on every project; coming back to an address that names none returns to the project chosen last.
watch(
  () => route.query.project,
  (project) => {
    if (route.name !== "graph" || project !== undefined || graphLastChoice.value === undefined) return;
    void router.replace({ query: { ...route.query, project: graphLastChoice.value || "all" } });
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
  <section :id="`graph-panel-${tab}`" class="graph-page" role="tabpanel" :aria-labelledby="`graph-tab-${tab}`">
    <TimelineBoard v-if="tab === 'timeline'" v-model:tab="tab" />
    <HotspotsBoard v-else-if="tab === 'hotspots'" v-model:tab="tab" />
    <ThreadsBoard v-else v-model:tab="tab" />
  </section>
  <GraphNodePanel />
</template>

<style scoped>
.graph-page {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
</style>
