<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhBookOpen, PhCalendarBlank } from "@phosphor-icons/vue";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useReaderBoard } from "../../composables/useReaderBoard";
import { useProjectsStore } from "../../stores/projects";
import { useGraphStore } from "../../stores/graph";
import { useTimelineStore, type TimelineRange } from "../../stores/timeline";
import { useTodayStore } from "../../stores/today";
import { formatDate, formatTimeOfDay, localDate } from "../../utils/format";
import type { GraphTab } from "../../utils/graph-tabs";
import { verificationStatus } from "../../utils/status";
import {
  knowledgeEventLabels,
  timelineDayGroups,
  type TimelineEntry,
  type TimelineView,
} from "../../utils/timeline-entries";
import Workbench from "../layout/Workbench.vue";
import UiButton from "../ui/UiButton.vue";
import UiCounter from "../ui/UiCounter.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiGroupLabel from "../ui/UiGroupLabel.vue";
import UiSegmentedControl from "../ui/UiSegmentedControl.vue";
import UiSelect from "../ui/UiSelect.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import GraphListHead from "./GraphListHead.vue";
import GraphRow from "./GraphRow.vue";
import GraphTimelineBox from "./GraphTimelineBox.vue";
import ReaderBar from "./ReaderBar.vue";
import TimelineDay from "./TimelineDay.vue";
import { t } from "../../i18n";

const tab = defineModel<GraphTab>("tab", { required: true });

const rangeOptions: { value: TimelineRange; label: string }[] = [
  { value: "7", label: t("graph.last7Days") },
  { value: "30", label: t("graph.last30Days") },
  { value: "90", label: t("graph.last90Days") },
  { value: "365", label: t("graph.lastYear") },
];
const viewOptions: { value: TimelineView; label: string }[] = [
  { value: "chart", label: t("graph.chartView") },
  { value: "list", label: t("graph.tableView") },
];

const { graphProjectId } = storeToRefs(useGraphStore());
const { projects } = storeToRefs(useProjectsStore());
const timelineStore = useTimelineStore();
const {
  range,
  timeline,
  timelineSessionTotal,
  timelineHasMore,
  timelineCheckedNothing,
  timelineLoadingMore,
  timelineMoreError,
  timelineLoading,
  timelineError,
} = storeToRefs(timelineStore);
const { today } = storeToRefs(useTodayStore());
/** A phone has no room for the chart: the list column is the timeline there. */
const narrow = useMediaQuery("(max-width: 639px)");

const list = useTemplateRef<HTMLElement>("list");
const content = useTemplateRef<HTMLElement>("content");
const { reading, back, toTop, enter, openSession } = useReaderBoard({
  content,
  list,
  step,
  readable: () => Boolean(timeline.value?.sessions.length || timeline.value?.knowledgeEvents.length),
});
const chosenView = ref<TimelineView>("chart");
const chosenKey = ref("");

const groups = computed(() => timelineDayGroups(timeline.value, localDate(today.value)));
const entries = computed(() => groups.value.flatMap((group) => group.entries));
const selected = computed(() => entries.value.find((entry) => entry.key === chosenKey.value) ?? entries.value[0]);
const selectedGroup = computed(() =>
  groups.value.find((group) => group.entries.some((entry) => entry.key === selected.value?.key)),
);
const position = computed(() => entries.value.findIndex((entry) => entry.key === selected.value?.key));
const positionText = computed(() => {
  if (position.value < 0) return "";
  const counted = { index: position.value + 1, total: entries.value.length };
  return timelineHasMore.value ? t("threads.positionAtLeast", counted) : t("threads.position", counted);
});
const scopeName = computed(
  () => projects.value.find((project) => project.id === graphProjectId.value)?.name ?? t("common.allProjects"),
);
const rangeLabel = computed(() => rangeOptions.find((option) => option.value === range.value)?.label ?? "");
const isEmpty = computed(() => Boolean(timeline.value) && entries.value.length === 0);

function select(entry: TimelineEntry, event: MouseEvent): void {
  chosenKey.value = entry.key;
  reading.value = true;
  toTop();
  void enter(event);
}

function step(by: number): void {
  const next = entries.value[position.value + by];
  if (!next) return;
  chosenKey.value = next.key;
  toTop();
}

function readSession(sessionId: string): void {
  openSession(sessionId, t("graph.couldNotLoadTheSessionOnTheTimeline"));
}

// The graph page keeps the project filter in the URL; the store follows it.
watch(graphProjectId, (value) => (timelineStore.projectId = value), { immediate: true });
// What is chosen stays chosen when a write elsewhere puts newer records above it.
watch(
  () => selected.value?.key,
  (key) => {
    if (key) chosenKey.value = key;
  },
);

onMounted(() => timelineStore.setActive(true));
onBeforeUnmount(() => timelineStore.setActive(false));
</script>

<template>
  <Workbench
    :reading="reading"
    :reader-label="t('graph.timelineReader')"
    :fullable="Boolean(timeline)"
    data-testid="graph-timeline"
  >
    <template #head>
      <GraphListHead v-model:tab="tab" :project-label="t('graph.chooseTimelineProjectScope')">
        <div class="timeline-board__tools">
          <UiSelect v-model="range" :options="rangeOptions" size="sm" :label="t('graph.chooseTimelinePeriod')" />
          <UiSegmentedControl
            v-if="!narrow"
            v-model="chosenView"
            size="sm"
            :options="viewOptions"
            :label="t('graph.timelineView')"
          />
        </div>
        <p class="timeline-board__count">
          {{ t("graph.work") }}
          <UiCounter :count="timeline ? timelineSessionTotal : 0" />
        </p>
        <UiFlash v-if="timelineError" tone="danger">{{ timelineError }}</UiFlash>
        <UiFlash v-else-if="timelineMoreError" tone="danger">{{ timelineMoreError }}</UiFlash>
        <UiFlash v-else-if="timelineHasMore" tone="attention" data-testid="timeline-more">
          {{ timelineCheckedNothing ? t("common.checkedRowsHeldNothing") : t("graph.thisPeriodHasMoreThan") }}
          <UiButton
            size="sm"
            variant="invisible"
            :disabled="timelineLoadingMore"
            @click="timelineStore.loadMoreTimeline()"
            >{{ t("graph.loadOlderTimeline") }}</UiButton
          >
        </UiFlash>
      </GraphListHead>
    </template>

    <div ref="list" data-testid="timeline-rows" :aria-label="t('graph.timelineEntries')" role="group">
      <UiSkeleton v-if="timelineLoading && !timeline" :count="4" :label="t('graph.loadingTheTimeline')" />
      <UiEmptyState
        v-else-if="isEmpty"
        compact
        :icon="PhCalendarBlank"
        :title="t('graph.noRecordsInThisPeriod')"
        :description="t('graph.tryAnotherPeriodOrProject')"
      />
      <template v-for="group in groups" :key="group.day">
        <UiGroupLabel>{{ group.day }}</UiGroupLabel>
        <GraphRow
          v-for="entry in group.entries"
          :key="entry.key"
          :selected="entry.key === selected?.key"
          data-testid="timeline-row"
          @select="select(entry, $event)"
        >
          <template #icon>
            <component
              :is="verificationStatus[entry.session.verificationStatus].icon"
              v-if="entry.session"
              :size="18"
              :class="`tone-${verificationStatus[entry.session.verificationStatus].tone}`"
              role="img"
              :aria-label="verificationStatus[entry.session.verificationStatus].label"
            />
            <PhBookOpen v-else :size="18" aria-hidden="true" />
          </template>
          <template #title>{{ entry.session?.title ?? entry.event!.title }}</template>
          <template #meta>
            {{ entry.projectName }}
            <template v-if="entry.event"> · {{ knowledgeEventLabels[entry.event.kind] }}</template>
          </template>
          <template #side>
            <time :datetime="entry.at" :title="formatDate(entry.at)">{{ formatTimeOfDay(entry.at) }}</time>
          </template>
        </GraphRow>
      </template>
    </div>

    <template #reader>
      <div ref="content">
        <ReaderBar
          :position="positionText"
          :can-previous="position > 0"
          :can-next="position >= 0 && position < entries.length - 1"
          @back="back"
          @step="step"
        />
        <header v-if="timeline" class="timeline-board__heading">
          <p>{{ scopeName }}</p>
          <h2>{{ rangeLabel }}</h2>
        </header>
        <GraphTimelineBox
          v-if="!narrow && timeline && !isEmpty"
          :view="chosenView"
          :groups="groups"
          @open-session="readSession"
        />
        <TimelineDay
          v-if="selectedGroup && selected"
          class="timeline-board__day"
          :group="selectedGroup"
          :selected-key="selected.key"
          @open-session="readSession"
        />
      </div>
    </template>
  </Workbench>
</template>

<style scoped>
.timeline-board__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
}

/* The choice of view takes what the period select leaves of the line. */
.timeline-board__tools > :deep(.ui-segmented) {
  display: flex;
  flex: 1;
}

.timeline-board__tools > :deep(.ui-segmented button) {
  flex: 1;
}

.timeline-board__count {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.timeline-board__heading {
  margin-bottom: var(--space-3);
}

.timeline-board__heading p {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.timeline-board__heading h2 {
  font-size: var(--text-2xl);
}

.timeline-board__day {
  margin-top: var(--space-4);
}

[data-testid="timeline-rows"] :deep(.ui-group-label) {
  border: 0;
  background: none;
}

.tone-success {
  color: var(--success);
}
.tone-danger {
  color: var(--danger);
}
.tone-attention {
  color: var(--attention);
}
.tone-neutral {
  color: var(--fg-muted);
}
</style>
