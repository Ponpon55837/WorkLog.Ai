<script setup lang="ts">
import { computed, watch } from "vue";
import { storeToRefs } from "pinia";
import type { OutstandingItem, OutstandingItemStatus } from "@work-intelligence/core";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useSourceSessionStore } from "../../stores/source-session";
import { formatDayTime, formatReadableSummary, weekdayLabel } from "../../utils/format";
import { closingMarks, closingSentence, laterCloser } from "../../utils/item-closing";
import { listPosition } from "../../utils/list-position";
import { outstandingItemStatusVisual } from "../../utils/status";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import ReaderBackButton from "../layout/ReaderBackButton.vue";
import UiButton from "../ui/UiButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiStepButtons from "../ui/UiStepButtons.vue";
import { useProjectsStore } from "../../stores/projects";
import { t } from "../../i18n";

/** The open item chosen in the list, with what can be done about it. */
const props = defineProps<{
  item: OutstandingItem;
  /** Place among all matching items, from 0; the total is unset while it is being counted. */
  position: { index: number; total?: number; hasNext: boolean };
  changing: boolean;
}>();

const emit = defineEmits<{
  update: [status: OutstandingItemStatus];
  openSession: [sessionId: string];
  step: [offset: number];
  back: [];
}>();

const sourceStore = useSourceSessionStore();
const wide = useMediaQuery("(min-width: 768px)");
const projectsStore = useProjectsStore();
const { session: source } = storeToRefs(sourceStore);

const summary = computed(() => (source.value ? formatReadableSummary(source.value.summary).split("\n")[0] : ""));
const place = computed(() => listPosition(props.position.index + 1, props.position.total));

const status = computed(() => outstandingItemStatusVisual[props.item.status]);
const closer = computed(() => laterCloser(props.item));
const closing = computed(() => closingSentence(props.item));
const marks = computed(() => closingMarks(props.item));

/** "December 19 Sat". */
function dayOf(time: string): string {
  const date = new Date(time);
  return `${t("common.monthDay", { month: date.getMonth() + 1, day: date.getDate() })} ${weekdayLabel(date)}`;
}

watch(
  () => props.item.sourceSessionId,
  (id) => sourceStore.setSource(id),
  { immediate: true },
);
</script>

<template>
  <div class="outstanding-reader" data-testid="outstanding-reader">
    <div class="outstanding-reader__bar">
      <template v-if="wide">
        <template v-if="item.status === 'pending'">
          <UiButton variant="primary" :disabled="changing" @click="emit('update', 'completed')">{{
            t("outstanding.markDoneAction")
          }}</UiButton>
          <UiButton :disabled="changing" @click="emit('update', 'not_needed')">{{
            t("outstanding.notNeededShort")
          }}</UiButton>
        </template>
        <UiButton v-else :disabled="changing" @click="emit('update', 'pending')">{{
          t("outstanding.reopen")
        }}</UiButton>
        <span class="outstanding-reader__place">{{ place }}</span>
      </template>
      <ReaderBackButton
        v-else
        class="outstanding-reader__back"
        :label="t('session.backToList')"
        @click="emit('back')"
      />
      <UiStepButtons
        :previous-label="t('outstanding.previousItem')"
        :next-label="t('outstanding.nextItem')"
        :has-previous="position.index > 0"
        :has-next="position.hasNext"
        size="sm"
        @previous="emit('step', -1)"
        @next="emit('step', 1)"
      />
      <ReaderFullButton v-if="wide" />
    </div>
    <div v-if="!wide" class="outstanding-reader__bar">
      <template v-if="item.status === 'pending'">
        <UiButton variant="primary" :disabled="changing" @click="emit('update', 'completed')">{{
          t("outstanding.markDoneAction")
        }}</UiButton>
        <UiButton :disabled="changing" @click="emit('update', 'not_needed')">{{
          t("outstanding.notNeededShort")
        }}</UiButton>
      </template>
      <UiButton v-else :disabled="changing" @click="emit('update', 'pending')">{{ t("outstanding.reopen") }}</UiButton>
    </div>
    <div class="outstanding-reader__body">
      <p class="outstanding-reader__muted">{{ status.label }}</p>
      <h2 class="reader-title outstanding-reader__title">{{ item.text }}</h2>
      <p class="outstanding-reader__muted">
        {{ projectsStore.displayName(item.projectId, item.projectName) }} ·
        <time :datetime="item.sourceSessionCompletedAt" :title="formatDayTime(item.sourceSessionCompletedAt)">{{
          t("outstanding.leftOn", { date: dayOf(item.sourceSessionCompletedAt) })
        }}</time>
      </p>
      <h3 class="outstanding-reader__heading">{{ t("outstanding.readerSource") }}</h3>
      <p v-if="summary" class="reader-text outstanding-reader__summary" data-testid="outstanding-source-summary">
        {{ summary }}
      </p>
      <UiButton variant="link" class="outstanding-reader__source" @click="emit('openSession', item.sourceSessionId)">{{
        t("outstanding.readWholeSession", { title: item.sourceSessionTitle })
      }}</UiButton>
      <template v-if="closing">
        <h3 class="outstanding-reader__heading">{{ t("outstanding.readerCloser") }}</h3>
        <p class="outstanding-reader__muted outstanding-reader__closing" data-testid="outstanding-closing">
          <time v-if="closer" :datetime="closer.completedAt" :title="formatDayTime(closer.completedAt)">{{
            t("outstanding.closedOn", { date: dayOf(closer.completedAt) })
          }}</time>
          <template v-else>{{ closing }}</template>
          <UiLabel v-for="mark in marks" :key="mark.label" :tone="mark.tone">{{ mark.label }}</UiLabel>
        </p>
        <UiButton
          v-if="closer"
          variant="link"
          class="outstanding-reader__source"
          @click="emit('openSession', closer.id)"
          >{{ t("outstanding.readWholeSession", { title: closer.title }) }}</UiButton
        >
      </template>
    </div>
  </div>
</template>

<style scoped>
.outstanding-reader__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
  /* The toolbar spans the reading area, past the text's gutter, and starts where every reading toolbar does. */
  width: 100cqi;
  margin-left: calc(50% - 50cqi);
  padding: 0 var(--space-4) 0 var(--space-12);
}

.outstanding-reader__place {
  margin-left: auto;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.outstanding-reader__back {
  margin-right: auto;
}

.outstanding-reader__body {
  max-width: 640px;
}

.outstanding-reader__title {
  margin: var(--space-2) 0;
}

.outstanding-reader__muted {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.outstanding-reader__heading {
  margin: var(--space-6) 0 var(--space-2);
  font-size: var(--text-lg);
  font-weight: 600;
}

.outstanding-reader__summary {
  display: -webkit-box;
  margin: 0 0 var(--space-2);
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 4;
  line-clamp: 4;
  overflow-wrap: anywhere;
}

.outstanding-reader__closing {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-1) var(--space-2);
  margin: 0 0 var(--space-2);
}

.outstanding-reader__source {
  height: auto;
  white-space: normal;
  text-align: left;
  overflow-wrap: anywhere;
}

@media (max-width: 767px) {
  .outstanding-reader__bar {
    padding-inline: var(--space-1);
  }
}
</style>
