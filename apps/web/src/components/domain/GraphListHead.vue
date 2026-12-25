<script setup lang="ts">
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { PhCalendarBlank, PhFire, PhFolder, PhPath, PhTreeStructure } from "@phosphor-icons/vue";
import { useGraphStore } from "../../stores/graph";
import { useProjectsStore } from "../../stores/projects";
import type { GraphTab } from "../../utils/graph-tabs";
import PageHeader from "../layout/PageHeader.vue";
import PageToolbar from "../layout/PageToolbar.vue";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiUnderlineNav from "../ui/UiUnderlineNav.vue";
import ProjectFilterSelect from "./ProjectFilterSelect.vue";
import { t } from "../../i18n";

/** The top of the list column on all three tabs: the page's name, its project, the tabs, then the tab's controls. */
defineProps<{ projectLabel: string }>();
const tab = defineModel<GraphTab>("tab", { required: true });

const graphStore = useGraphStore();
const { graphProjectId, pathFinderOpen } = storeToRefs(graphStore);
const projectsStore = useProjectsStore();
const { initialDataFailed } = storeToRefs(projectsStore);

const tabItems = [
  { value: "graph" as const, label: t("threads.tab"), icon: PhTreeStructure },
  { value: "timeline" as const, label: t("graph.timeline"), icon: PhCalendarBlank },
  { value: "hotspots" as const, label: t("threads.hotspotsTab"), icon: PhFire },
];
const projectChoice = computed({
  get: () => graphProjectId.value,
  set: (value: string) => graphStore.chooseGraphProject(value),
});

function retryProjectData(): void {
  void Promise.allSettled([projectsStore.loadDashboard(), projectsStore.loadProjects()]);
}
</script>

<template>
  <div class="graph-head">
    <PageHeader>
      <template #actions>
        <ProjectFilterSelect v-model="projectChoice" :label="projectLabel" :icon="PhFolder" />
        <UiIconButton :icon="PhPath" :label="t('threads.findConnection')" @click="pathFinderOpen = true" />
      </template>
    </PageHeader>
    <PageToolbar>
      <UiUnderlineNav v-model="tab" :items="tabItems" :label="t('graph.workGraphTabs')" id-prefix="graph" />
    </PageToolbar>
    <UiFlash v-if="initialDataFailed" tone="danger" data-testid="graph-project-data-error">
      {{ t("graph.couldNotLoadProjectData") }}
      <template #actions
        ><UiButton size="sm" @click="retryProjectData">{{ t("common.retry") }}</UiButton></template
      >
    </UiFlash>
    <slot />
  </div>
</template>

<style scoped>
.graph-head {
  display: grid;
  /* A grid column is as wide as its longest line unless told otherwise: the tabs scroll instead. */
  grid-template-columns: minmax(0, 1fr);
  gap: var(--space-2);
}

/* The column's own gap spaces these; the page-level margins would add to it. */
.graph-head > :deep(.page-header),
.graph-head > :deep(.page-toolbar) {
  margin-bottom: 0;
}
</style>
