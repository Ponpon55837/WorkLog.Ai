<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhFire, PhFolder } from "@phosphor-icons/vue";
import type { Hotspot, HotspotGroup } from "@work-intelligence/core";
import { useHotspotsStore, type HotspotPeriod } from "../../stores/hotspots";
import { useHotspotSessionsStore } from "../../stores/hotspot-sessions";
import { useSessionsStore } from "../../stores/sessions";
import UiBox from "../ui/UiBox.vue";
import UiBoxTitle from "../ui/UiBoxTitle.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSegmentedControl from "../ui/UiSegmentedControl.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import HotspotList from "./HotspotList.vue";
import HotspotSessionsPanel from "./HotspotSessionsPanel.vue";
import PendingNotice from "./PendingNotice.vue";
import ProjectFilterMenu from "./ProjectFilterMenu.vue";
import { t } from "../../i18n";

const projectId = defineModel<string>("projectId", { required: true });

const groupOptions: { value: HotspotGroup; label: string }[] = [
  { value: "file", label: t("graph.filesColumn") },
  { value: "directory", label: t("graph.folder") },
];
const periodOptions: { value: HotspotPeriod; label: string }[] = [
  { value: "30", label: t("graph.last30Days") },
  { value: "90", label: t("graph.last90Days") },
  { value: "365", label: t("graph.lastYear") },
  { value: "all", label: t("graph.allTime") },
];

const hotspotsStore = useHotspotsStore();
const { groupBy, period, hotspots, hotspotsPeriod, hotspotsPending, hotspotsLoading, hotspotsError } =
  storeToRefs(hotspotsStore);
const hotspotSessionsStore = useHotspotSessionsStore();
const sessionsStore = useSessionsStore();
// With nothing listed, only an index that has read what it can may say there are none.
const unsettled = computed(() => hotspotsPending.value !== undefined && hotspotsPending.value !== "skipped");

function openSession(sessionId: string): void {
  void sessionsStore.openSessionDetail(sessionId, { failureMessage: t("graph.couldNotLoadTheSessionThatChangedThis") });
}

function showSessions(item: Hotspot): void {
  const { projectId: project, projectName, path, sessionCount } = item;
  const { from, to, timeZone } = hotspotsPeriod.value!;
  hotspotSessionsStore.open({ projectId: project, projectName, path, sessionCount, from, to, timeZone });
}

watch(
  projectId,
  (value) => {
    hotspotsStore.projectId = value;
  },
  { immediate: true },
);

onMounted(() => hotspotsStore.setActive(true));
onBeforeUnmount(() => {
  hotspotsStore.setActive(false);
  hotspotSessionsStore.close();
});
</script>

<template>
  <UiBox class="graph-hotspots" sticky-header data-testid="graph-hotspots">
    <template #header>
      <UiBoxTitle
        :icon="PhFire"
        :title="t('graph.hotspotFiles')"
        :count="unsettled && hotspots.length === 0 ? undefined : hotspots.length"
      />
      <div class="graph-hotspots__tools">
        <ProjectFilterMenu
          v-model="projectId"
          :icon="PhFolder"
          variant="button"
          size="sm"
          :header="t('graph.chooseHotspotProjectScope')"
          :aria-label="t('graph.chooseHotspotProjectScope')"
        />
        <UiSelect v-model="period" :options="periodOptions" size="sm" :label="t('graph.chooseHotspotPeriod')" />
        <UiSegmentedControl v-model="groupBy" size="sm" :options="groupOptions" :label="t('graph.hotspotGrouping')" />
      </div>
    </template>
    <UiFlash v-if="hotspotsError" tone="danger">{{ hotspotsError }}</UiFlash>
    <PendingNotice v-if="hotspotsPending" :reason="hotspotsPending" />
    <UiSkeleton v-if="hotspotsLoading && hotspots.length === 0" :count="4" :label="t('graph.loadingHotspotFiles')" />
    <UiEmptyState
      v-else-if="hotspots.length === 0 && !unsettled"
      :icon="PhFire"
      :title="t('graph.noHotspotsInThisPeriod')"
      :description="t('graph.onceSessionsRecordChangedFiles')"
    />
    <HotspotList
      v-else-if="hotspots.length > 0"
      :items="hotspots"
      :show-project="!projectId"
      :show-all-sessions="hotspotsPeriod?.groupBy === 'file'"
      :label="t('graph.hotspotFileList')"
      @open-session="openSession"
      @all-sessions="showSessions"
    />
  </UiBox>
  <HotspotSessionsPanel @open-session="openSession" />
</template>

<style scoped>
.graph-hotspots :deep([data-testid="pending-notice"]) {
  margin: var(--space-3) var(--space-4);
}

.graph-hotspots__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}
</style>
