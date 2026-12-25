<script setup lang="ts">
import { computed, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhCaretDown, PhCaretLeft, PhCaretUp } from "@phosphor-icons/vue";
import type { OutstandingItem, OutstandingItemStatus } from "@work-intelligence/core";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useSourceSessionStore } from "../../stores/source-session";
import { formatDayTime, formatReadableSummary, weekdayLabel } from "../../utils/format";
import { outstandingItemStatusVisual } from "../../utils/status";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import UiButton from "../ui/UiButton.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import { t } from "../../i18n";

/** The open item chosen in the list, with what can be done about it. */
const props = defineProps<{
  item: OutstandingItem;
  /** Who closed it, when that was not the user. */
  closedBy?: string;
  /** Place among all matching items; `index` is within the page on screen. */
  position: { index: number; count: number; from: number; total: number };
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
const { session: source } = storeToRefs(sourceStore);

const summary = computed(() => (source.value ? formatReadableSummary(source.value.summary).split("\n")[0] : ""));
const place = computed(() =>
  t("outstanding.readerPosition", {
    index: props.position.from + props.position.index,
    total: props.position.total,
  }),
);

const status = computed(() => outstandingItemStatusVisual[props.item.status]);
// "December 19 Sat": the day the source Session left this behind.
const leftDay = computed(() => {
  const date = new Date(props.item.sourceSessionCompletedAt);
  return `${t("common.monthDay", { month: date.getMonth() + 1, day: date.getDate() })} ${weekdayLabel(date)}`;
});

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
      <UiButton v-else variant="invisible" :icon="PhCaretLeft" class="outstanding-reader__back" @click="emit('back')">{{
        t("session.backToList")
      }}</UiButton>
      <UiIconButton
        :icon="PhCaretUp"
        :label="t('outstanding.previousItem')"
        size="sm"
        :disabled="position.index <= 0"
        @click="emit('step', -1)"
      />
      <UiIconButton
        :icon="PhCaretDown"
        :label="t('outstanding.nextItem')"
        size="sm"
        :disabled="position.index >= position.count - 1"
        @click="emit('step', 1)"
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
      <span v-if="closedBy" class="outstanding-reader__muted">{{ closedBy }}</span>
      <h2 class="outstanding-reader__title">{{ item.text }}</h2>
      <p class="outstanding-reader__muted">
        {{ item.projectName }} ·
        <time :datetime="item.sourceSessionCompletedAt" :title="formatDayTime(item.sourceSessionCompletedAt)">{{
          t("outstanding.leftOn", { date: leftDay })
        }}</time>
      </p>
      <h3 class="outstanding-reader__heading">{{ t("outstanding.readerSource") }}</h3>
      <p v-if="summary" class="outstanding-reader__summary" data-testid="outstanding-source-summary">{{ summary }}</p>
      <UiButton variant="link" class="outstanding-reader__source" @click="emit('openSession', item.sourceSessionId)">{{
        t("outstanding.readWholeSession", { title: item.sourceSessionTitle })
      }}</UiButton>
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
  font-size: var(--text-2xl);
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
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
