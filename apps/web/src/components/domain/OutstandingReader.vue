<script setup lang="ts">
import { computed } from "vue";
import { PhCaretDown, PhCaretUp } from "@phosphor-icons/vue";
import type { OutstandingItem, OutstandingItemStatus } from "@work-intelligence/core";
import { formatDate, formatRelative } from "../../utils/format";
import { outstandingItemStatusVisual } from "../../utils/status";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import UiButton from "../ui/UiButton.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import StatusLabel from "./StatusLabel.vue";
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
}>();

const place = computed(() =>
  t("outstanding.readerPosition", {
    index: props.position.from + props.position.index,
    total: props.position.total,
  }),
);
</script>

<template>
  <div class="outstanding-reader" data-testid="outstanding-reader">
    <div class="outstanding-reader__bar">
      <template v-if="item.status === 'pending'">
        <UiButton variant="primary" :disabled="changing" @click="emit('update', 'completed')">{{
          t("outstanding.markDoneAction")
        }}</UiButton>
        <UiButton :disabled="changing" @click="emit('update', 'not_needed')">{{
          t("outstanding.markNotNeededAction")
        }}</UiButton>
      </template>
      <UiButton v-else :disabled="changing" @click="emit('update', 'pending')">{{ t("outstanding.reopen") }}</UiButton>
      <span class="outstanding-reader__place">{{ place }}</span>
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
      <ReaderFullButton />
    </div>
    <div class="outstanding-reader__body">
      <StatusLabel :status="outstandingItemStatusVisual[item.status]" />
      <span v-if="closedBy" class="outstanding-reader__muted">{{ closedBy }}</span>
      <h2 class="outstanding-reader__title">{{ item.text }}</h2>
      <p class="outstanding-reader__muted">
        {{ item.projectName }} ·
        <time :datetime="item.sourceSessionCompletedAt" :title="formatDate(item.sourceSessionCompletedAt)">{{
          formatRelative(item.sourceSessionCompletedAt)
        }}</time>
      </p>
      <h3 class="outstanding-reader__heading">{{ t("outstanding.readerSource") }}</h3>
      <UiButton variant="link" class="outstanding-reader__source" @click="emit('openSession', item.sourceSessionId)">{{
        item.sourceSessionTitle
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
}

.outstanding-reader__place {
  margin-left: auto;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.outstanding-reader__body {
  max-width: 800px;
}

.outstanding-reader__title {
  margin: var(--space-2) 0;
  font-size: var(--text-xl);
  font-weight: 600;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.outstanding-reader__muted {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.outstanding-reader__heading {
  margin: var(--space-6) 0 var(--space-1);
  font-size: var(--text-md);
  font-weight: 600;
}

.outstanding-reader__source {
  text-align: left;
  overflow-wrap: anywhere;
}
</style>
