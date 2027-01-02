<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhCalendarBlank } from "@phosphor-icons/vue";
import type { TimelineSession } from "@work-intelligence/core";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useReaderBoard } from "../../composables/useReaderBoard";
import { useProjectsStore } from "../../stores/projects";
import { useGraphStore } from "../../stores/graph";
import { useTimelineStore, type TimelineRange } from "../../stores/timeline";
import { useTodayStore } from "../../stores/today";
import { formatClock, formatDate, localDate } from "../../utils/format";
import type { GraphTab } from "../../utils/graph-tabs";
import { listPosition } from "../../utils/list-position";
import { rowVerificationVisual } from "../../utils/status";
import {
  knowledgeEventIcons,
  knowledgeEventLabels,
  timelineDayGroups,
  timelineEntryTotal,
  type TimelineEntry,
  type TimelineView,
} from "../../utils/timeline-entries";
import { timelineDate } from "../../utils/timeline-days";
import Workbench from "../layout/Workbench.vue";
import UiButton from "../ui/UiButton.vue";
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
import { nothingListed } from "../../utils/nothing-listed";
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
/** A day taken from the chart whose records are on a page not read yet. */
const unreadDate = ref("");

const groups = computed(() => timelineDayGroups(timeline.value, localDate(today.value)));
const entries = computed(() => groups.value.flatMap((group) => group.entries));
const selected = computed(() => entries.value.find((entry) => entry.key === chosenKey.value) ?? entries.value[0]);
const selectedDate = computed(() => unreadDate.value || (selected.value ? timelineDate(selected.value.at) : ""));
const selectedGroup = computed(() => groups.value.find((group) => group.date === selectedDate.value));
const position = computed(() => entries.value.findIndex((entry) => entry.key === selected.value?.key));
const positionText = computed(() =>
  listPosition(position.value + 1, timeline.value ? timelineEntryTotal(timeline.value.totals) : undefined),
);
const scopeName = computed(
  () => projects.value.find((project) => project.id === graphProjectId.value)?.name ?? t("common.allProjects"),
);
const rangeLabel = computed(() => rangeOptions.find((option) => option.value === range.value)?.label ?? "");
const noneFound = computed(() =>
  nothingListed({
    rows: entries.value.length,
    read: Boolean(timeline.value) && !timelineHasMore.value,
    error: timelineError.value || timelineMoreError.value,
  }),
);

function shownStatus(session: TimelineSession) {
  return rowVerificationVisual(session);
}

function select(entry: TimelineEntry, event: MouseEvent): void {
  chosenKey.value = entry.key;
  unreadDate.value = "";
  reading.value = true;
  toTop();
  void enter(event);
}

function step(by: number): void {
  const next = entries.value[position.value + by];
  if (!next) return;
  chosenKey.value = next.key;
  unreadDate.value = "";
  toTop();
}

function selectDay(date: string): void {
  const first = groups.value.find((group) => group.date === date)?.entries[0];
  unreadDate.value = first ? "" : date;
  if (first) chosenKey.value = first.key;
}

function readSession(sessionId: string): void {
  openSession(sessionId, t("graph.couldNotLoadTheSessionOnTheTimeline"));
}

// A page read later, or another period, settles what the chart's day holds.
watch([graphProjectId, range], () => (unreadDate.value = ""));
watch(groups, () => {
  if (unreadDate.value && groups.value.some((group) => group.date === unreadDate.value)) selectDay(unreadDate.value);
});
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
    side-column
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
        v-else-if="noneFound"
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
              :is="shownStatus(entry.session).icon"
              v-if="entry.session"
              :size="18"
              :class="`tone-${shownStatus(entry.session).tone}`"
              role="img"
              :aria-label="shownStatus(entry.session).label"
            />
            <component :is="knowledgeEventIcons[entry.event!.kind]" v-else :size="18" aria-hidden="true" />
          </template>
          <template #title>{{ entry.session?.title ?? entry.event!.title }}</template>
          <template #meta>
            {{ entry.projectName }}
            <template v-if="entry.event"> · {{ knowledgeEventLabels[entry.event.kind] }}</template>
          </template>
          <template #side>
            <time :datetime="entry.at" :title="formatDate(entry.at)">{{ formatClock(entry.at) }}</time>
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
        <div class="timeline-board__doc">
          <header v-if="timeline" class="timeline-board__heading">
            <p>{{ scopeName }}</p>
            <h2>{{ rangeLabel }}</h2>
          </header>
          <GraphTimelineBox
            v-if="!narrow && timeline && entries.length > 0"
            :view="chosenView"
            :groups="groups"
            :selected-date="selectedDate"
            @open-session="readSession"
            @select-day="selectDay"
          />
          <TimelineDay
            v-if="selectedGroup && selected"
            class="timeline-board__day"
            :group="selectedGroup"
            :selected-key="selected.key"
            @open-session="readSession"
          />
          <p v-else-if="unreadDate" class="timeline-board__unread" data-testid="timeline-unread">
            {{ t("graph.dayNotLoaded") }}
          </p>
        </div>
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

/* The reading column starts at the reader's left edge and is no wider than the agreed measure. */
.timeline-board__doc {
  max-width: 640px;
}

.timeline-board__unread {
  margin-top: var(--space-4);
  color: var(--fg-muted);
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
  margin-top: var(--space-8);
}

[data-testid="timeline-rows"] :deep(.ui-group-label) {
  padding: var(--space-3) var(--space-2) var(--space-1);
  border: 0;
  background: none;
  color: var(--fg-muted);
  font-weight: 500;
  font-size: var(--text-sm);
}

.tone-success {
  color: var(--fg);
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
