<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhFire } from "@phosphor-icons/vue";
import type { Hotspot, HotspotGroup } from "@work-intelligence/core";
import { useReaderBoard } from "../../composables/useReaderBoard";
import { useGraphStore } from "../../stores/graph";
import { useHotspotsStore, type HotspotPeriod } from "../../stores/hotspots";
import { useHotspotSessionsStore } from "../../stores/hotspot-sessions";
import type { GraphTab } from "../../utils/graph-tabs";
import { hotspotKey } from "../../utils/hotspots";
import { listCount } from "../../utils/list-count";
import { listPosition } from "../../utils/list-position";
import Workbench from "../layout/Workbench.vue";
import UiCounter from "../ui/UiCounter.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSegmentedControl from "../ui/UiSegmentedControl.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import UiButton from "../ui/UiButton.vue";
import GraphListHead from "./GraphListHead.vue";
import HotspotDetail from "./HotspotDetail.vue";
import HotspotList from "./HotspotList.vue";
import HotspotRecent from "./HotspotRecent.vue";
import HotspotSessionsPanel from "./HotspotSessionsPanel.vue";
import PendingNotice from "./PendingNotice.vue";
import ReaderBar from "./ReaderBar.vue";
import { nothingListed } from "../../utils/nothing-listed";
import { t } from "../../i18n";

const tab = defineModel<GraphTab>("tab", { required: true });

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

const { graphProjectId } = storeToRefs(useGraphStore());
const hotspotsStore = useHotspotsStore();
const {
  groupBy,
  period,
  searchText,
  search,
  hotspots,
  hotspotsTotal,
  hotspotsPeriod,
  hotspotsPending,
  hotspotsLoading,
  hotspotsLoaded,
  hotspotsError,
} = storeToRefs(hotspotsStore);
const hotspotSessionsStore = useHotspotSessionsStore();

const list = useTemplateRef<HTMLElement>("list");
const content = useTemplateRef<HTMLElement>("content");
const { reading, back, toTop, enter, openSession } = useReaderBoard({
  content,
  list,
  step,
  readable: () => hotspots.value.length > 0,
});
const chosenKey = ref("");
/** The "all Sessions" button, where the focus returns after a Session opened from that list. */
let allSessionsOpener: HTMLElement | null = null;

// With nothing listed, only an index that has read what it can may say there are none.
const unsettled = computed(() => hotspotsPending.value !== undefined && hotspotsPending.value !== "skipped");
const noneFound = computed(() =>
  nothingListed({
    rows: hotspots.value.length,
    read: hotspotsLoaded.value && !unsettled.value,
    error: hotspotsError.value,
  }),
);
const selected = computed(
  () => hotspots.value.find((item) => hotspotKey(item) === chosenKey.value) ?? hotspots.value[0],
);
const selectedKey = computed(() => (selected.value ? hotspotKey(selected.value) : ""));
const position = computed(() => hotspots.value.findIndex((item) => hotspotKey(item) === selectedKey.value));
const listed = computed(() =>
  listCount(
    { listed: hotspots.value.length, total: hotspotsTotal.value, complete: false },
    { part: "graph.hotspotsListed" },
  ),
);
const positionText = computed(() => listPosition(position.value + 1, listed.value.count));
const periodLabel = computed(() => periodOptions.find((option) => option.value === period.value)?.label ?? "");
const showAllSessions = computed(() => hotspotsPeriod.value?.groupBy === "file");

function select(item: Hotspot, event: MouseEvent): void {
  chosenKey.value = hotspotKey(item);
  reading.value = true;
  toTop();
  void enter(event);
}

function step(by: number): void {
  const next = hotspots.value[position.value + by];
  if (!next) return;
  chosenKey.value = hotspotKey(next);
  toTop();
}

function readSession(sessionId: string, returnTo?: HTMLElement | null): void {
  openSession(sessionId, t("graph.couldNotLoadTheSessionThatChangedThis"), returnTo);
}

function showSessions(item: Hotspot): void {
  allSessionsOpener = document.activeElement as HTMLElement | null;
  const { projectId, projectName, path, sessionCount } = item;
  const { from, to, timeZone } = hotspotsPeriod.value!;
  hotspotSessionsStore.open({ projectId, projectName, path, sessionCount, from, to, timeZone });
}

watch(graphProjectId, (value) => (hotspotsStore.projectId = value), { immediate: true });
// What is chosen stays chosen when a write elsewhere reorders the list.
watch(selectedKey, (key) => {
  if (key) chosenKey.value = key;
});

onMounted(() => hotspotsStore.setActive(true));
onBeforeUnmount(() => {
  hotspotsStore.setActive(false);
  hotspotSessionsStore.close();
});
</script>

<template>
  <Workbench
    side-column
    :reading="reading"
    :reader-label="t('graph.hotspotReader')"
    :fullable="Boolean(selected)"
    data-testid="graph-hotspots"
  >
    <template #head>
      <GraphListHead v-model:tab="tab" :project-label="t('graph.chooseHotspotProjectScope')">
        <div class="hotspots-board__tools">
          <UiTextInput
            :model-value="searchText"
            class="hotspots-board__search"
            type="search"
            size="sm"
            :placeholder="t('graph.findFileName')"
            :label="t('graph.findFileName')"
            :disabled="period === 'all'"
            @update:model-value="hotspotsStore.setSearch"
          />
          <UiSelect v-model="period" :options="periodOptions" size="sm" :label="t('graph.chooseHotspotPeriod')" />
          <UiSegmentedControl v-model="groupBy" size="sm" :options="groupOptions" :label="t('graph.hotspotGrouping')" />
        </div>
        <p v-if="period === 'all'" class="hotspots-board__count">{{ t("graph.findNeedsAPeriod") }}</p>
        <p class="hotspots-board__count">
          {{ t("graph.mostChanged") }}
          <UiCounter v-if="listed.count !== undefined" :count="listed.count" />
        </p>
        <p v-if="listed.note" class="hotspots-board__count" data-testid="hotspots-listed">{{ listed.note }}</p>
        <UiFlash v-if="hotspotsError" tone="danger">{{ hotspotsError }}</UiFlash>
        <PendingNotice v-if="hotspotsPending" :reason="hotspotsPending" />
      </GraphListHead>
    </template>

    <div ref="list">
      <UiSkeleton v-if="hotspotsLoading && hotspots.length === 0" :count="4" :label="t('graph.loadingHotspotFiles')" />
      <div v-else-if="noneFound && search" class="hotspots-board__none">
        <p>{{ t("graph.noFileMatches", { text: search }) }}</p>
        <UiButton size="sm" @click="hotspotsStore.setSearch('')">{{ t("graph.clearSearch") }}</UiButton>
      </div>
      <UiEmptyState
        v-else-if="noneFound"
        compact
        :icon="PhFire"
        :title="t('graph.noHotspotsInThisPeriod')"
        :description="t('graph.onceSessionsRecordChangedFiles')"
      />
      <HotspotList
        v-else-if="hotspots.length > 0"
        :items="hotspots"
        :selected-key="selectedKey"
        :label="t('graph.hotspotFileList')"
        @select="select"
      />
    </div>

    <template #reader>
      <div ref="content">
        <ReaderBar
          :position="positionText"
          :can-previous="position > 0"
          :can-next="position >= 0 && position < hotspots.length - 1"
          @back="back"
          @step="step"
        />
        <template v-if="selected">
          <HotspotDetail :item="selected" :period="periodLabel" />
          <HotspotRecent
            class="hotspots-board__recent"
            :item="selected"
            :show-all-sessions="showAllSessions"
            @open-session="readSession"
            @all-sessions="showSessions"
          />
        </template>
      </div>
    </template>
  </Workbench>
  <HotspotSessionsPanel @open-session="(sessionId) => readSession(sessionId, allSessionsOpener)" />
</template>

<style scoped>
.hotspots-board__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

/* The choice of view takes what the period select leaves of the line. */
.hotspots-board__tools > :deep(.ui-segmented) {
  display: flex;
  flex: 1;
}

.hotspots-board__tools > :deep(.ui-segmented button) {
  flex: 1;
}

.hotspots-board__search {
  flex: 1 1 100%;
}

.hotspots-board__none {
  display: grid;
  justify-items: start;
  gap: var(--space-2);
  padding: var(--space-3);
  overflow-wrap: anywhere;
}

.hotspots-board__count {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.hotspots-board__recent {
  margin-top: var(--space-4);
}
</style>
