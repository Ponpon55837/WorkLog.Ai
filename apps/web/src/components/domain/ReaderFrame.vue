<script setup lang="ts">
import { useTemplateRef } from "vue";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import ReaderBackButton from "../layout/ReaderBackButton.vue";
import ReaderTools from "./ReaderTools.vue";
import UiStepButtons from "../ui/UiStepButtons.vue";
import { listPosition } from "../../utils/list-position";
import { t } from "../../i18n";

/** The reading column of one record: what can be done to it above, the record below. */
defineProps<{
  recordId: string;
  toolbarLabel: string;
  /** Where the record stands in the list, from 1; 0 when the list does not hold it. */
  position: number;
  /** Every record of the list; undefined while it is not known. */
  total: number | undefined;
  hasPrevious: boolean;
  hasNext: boolean;
  /** Shows the way back to the list, for a screen that holds one column. */
  backable?: boolean;
}>();
const emit = defineEmits<{ previous: []; next: []; back: [] }>();

const toolbar = useTemplateRef<HTMLElement>("toolbar");

/** Focus moves to the record's main action, so the next record can be answered from the keyboard. */
function focusPrimary(): void {
  toolbar.value?.querySelector<HTMLElement>("[data-primary]:not(:disabled)")?.focus();
}

defineExpose({ focusPrimary });
</script>

<template>
  <article class="reader-frame" :data-subject="recordId">
    <div ref="toolbar" class="reader-frame__toolbar" data-reader-bar role="toolbar" :aria-label="toolbarLabel">
      <ReaderBackButton v-if="backable" :label="t('knowledge.backToList')" @click="emit('back')" />
      <slot name="actions" />
      <ReaderTools>
        <span class="reader-position">
          {{ listPosition(position, total) }}
        </span>
        <slot name="tools" />
        <UiStepButtons
          :previous-label="t('knowledge.previousRecord')"
          :next-label="t('knowledge.nextRecord')"
          :has-previous="hasPrevious"
          :has-next="hasNext"
          @previous="emit('previous')"
          @next="emit('next')"
        />
        <ReaderFullButton />
      </ReaderTools>
    </div>
    <slot />
  </article>
</template>

<style scoped>
.reader-frame {
  display: grid;
  align-content: start;
  gap: var(--space-3);
}

.reader-frame__toolbar {
  position: sticky;
  top: calc(-1 * var(--space-4));
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin: calc(-1 * var(--space-4)) 0 0;
  background: var(--bg-surface);
}

@media (max-width: 767px) {
  .reader-frame__toolbar {
    gap: var(--space-1);
  }
}
</style>
