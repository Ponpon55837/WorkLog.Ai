<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { PhBookOpen, PhFolder, PhPath, PhClockCounterClockwise } from "@phosphor-icons/vue";
import { storeToRefs } from "pinia";
import UiButton from "../ui/UiButton.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSidePanel from "../ui/UiSidePanel.vue";
import UiSidePanelHeader from "../ui/UiSidePanelHeader.vue";
import { useGraph } from "../../composables/useGraph";
import { useGraphStore } from "../../stores/graph";
import { graphNodeKindLabels } from "../../utils/labels";
import { t } from "../../i18n";

const graphStore = useGraphStore();
const {
  graph,
  selectedGraphNode: node,
  graphPanelWidth,
  pathFinderOpen,
  graphPathEnds,
  graphPath,
  graphPathLoading,
  graphPathError,
} = storeToRefs(graphStore);
const { graphNodeProjectName, graphNodeDisplayLabel, openGraphSession, openGraphKnowledge, openGraphProject } =
  useGraph();

const pathTarget = ref("");

const nodeOptions = computed(() =>
  (graph.value?.nodes ?? [])
    .map((item) => ({
      value: item.id,
      label: t("graph.nodeKindAndLabel", {
        value: graphNodeKindLabels[item.kind],
        value2: graphNodeDisplayLabel(item, 40),
      }),
    }))
    .sort((left, right) => left.label.localeCompare(right.label)),
);
const sourceOptions = computed(() => [{ value: "", label: t("graph.chooseANodeToFind") }, ...nodeOptions.value]);
const targetOptions = computed(() => [
  { value: "", label: t("graph.chooseANodeToCompare") },
  ...nodeOptions.value.filter((item) => item.value !== node.value?.id),
]);
const sourceId = computed({
  get: () => node.value?.id ?? "",
  set: (id: string) => graphStore.selectGraphNode(graph.value?.nodes.find((item) => item.id === id) ?? null),
});
/** The path answers the two ends chosen now, not ones chosen before. */
const pathAsked = computed(
  () => graphPathEnds.value?.from === node.value?.id && graphPathEnds.value?.to === pathTarget.value,
);

function explainPath(): void {
  if (node.value && pathTarget.value) {
    graphStore.findGraphPath(node.value.id, pathTarget.value);
  }
}

function close(): void {
  pathFinderOpen.value = false;
  graphStore.selectGraphNode(null);
}

// A new start begins without a path; the previous one no longer applies.
watch(
  () => node.value?.id,
  () => {
    pathTarget.value = "";
    graphStore.clearGraphPath();
  },
);
</script>

<template>
  <UiSidePanel
    :open="Boolean(pathFinderOpen || node)"
    :modal="false"
    :width="460"
    storage-key="graph-node"
    :label="t('threads.findConnection')"
    @close="close"
    @resize="graphPanelWidth = $event"
  >
    <template #header>
      <UiSidePanelHeader
        :title="t('threads.findConnection')"
        :close-label="t('threads.closeFindConnection')"
        @close="close"
      />
    </template>

    <div class="node-panel">
      <section class="node-panel__path" data-testid="graph-path">
        <form class="node-panel__path-form" @submit.prevent="explainPath">
          <UiSelect v-model="sourceId" :options="sourceOptions" size="sm" :label="t('threads.pathFrom')" />
          <UiSelect v-model="pathTarget" :options="targetOptions" size="sm" :label="t('threads.pathTo')" />
          <UiButton
            type="submit"
            size="sm"
            :icon="PhPath"
            :disabled="!node || !pathTarget"
            :loading="pathAsked && graphPathLoading"
            >{{ t("graph.findPath") }}</UiButton
          >
        </form>
        <UiButton
          v-if="graph?.nextCursor"
          size="sm"
          variant="invisible"
          :disabled="graphStore.graphLoading"
          @click="graphStore.loadMoreGraph"
          >{{ t("graph.loadMoreData") }}</UiButton
        >
        <UiFlash v-if="graphStore.graphError" tone="danger">{{ graphStore.graphError }}</UiFlash>
        <UiFlash v-if="pathAsked && graphPathError" tone="danger">{{ graphPathError }}</UiFlash>
        <template v-else-if="pathAsked && graphPath">
          <p v-if="!graphPath.found" class="node-panel__empty">{{ graphPath.reason }}</p>
          <ol v-else class="node-panel__steps" :aria-label="t('graph.connectionPath')">
            <li v-for="(step, index) in graphPath.steps" :key="step.edge.id">
              <span class="node-panel__step-number">{{ index + 1 }}</span>
              <span>
                {{ step.reason }}
                <UiLabel v-if="step.edge.provenance === 'derived'" tone="attention">{{ t("graph.derived") }}</UiLabel>
              </span>
            </li>
          </ol>
          <p v-if="graphPath.found && graphPath.reason" class="node-panel__empty">{{ graphPath.reason }}</p>
        </template>
      </section>

      <section v-if="node" class="node-panel__chosen">
        <p class="node-panel__empty">{{ node.label }} · {{ graphNodeProjectName(node) }}</p>
        <div class="node-panel__actions">
          <UiButton v-if="node.sessionId" size="sm" :icon="PhClockCounterClockwise" @click="openGraphSession(node)">{{
            t("graph.viewSessionDetails")
          }}</UiButton>
          <UiButton v-if="node.kind === 'knowledge'" size="sm" :icon="PhBookOpen" @click="openGraphKnowledge(node)">{{
            t("graph.maintainKnowledge")
          }}</UiButton>
          <UiButton v-if="node.kind === 'project'" size="sm" :icon="PhFolder" @click="openGraphProject">{{
            t("graph.manageProjects")
          }}</UiButton>
        </div>
      </section>
    </div>
  </UiSidePanel>
</template>

<style scoped>
.node-panel {
  display: grid;
  gap: var(--space-4);
}

.node-panel__path-form {
  display: grid;
  justify-items: start;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
}

.node-panel__steps {
  display: grid;
  gap: var(--space-2);
  margin: 0;
  padding: 0;
  list-style: none;
  font-size: var(--text-sm);
}

.node-panel__steps li {
  display: flex;
  gap: var(--space-2);
  line-height: 1.6;
}

.node-panel__step-number {
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--attention-soft);
  color: var(--attention);
  font-size: var(--text-sm);
  line-height: 22px;
  text-align: center;
}

.node-panel__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.node-panel__empty {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
