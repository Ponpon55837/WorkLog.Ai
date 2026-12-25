<script setup lang="ts">
import { useTemplateRef } from "vue";
import { PhArrowLeft, PhCaretDown, PhCaretUp } from "@phosphor-icons/vue";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import ReaderTools from "./ReaderTools.vue";
import { t } from "../../i18n";

/** The reading column of one record: what can be done to it above, the record below. */
defineProps<{
  toolbarLabel: string;
  /** Where the record stands in the list, from 1; 0 when the list does not hold it. */
  position: number;
  total: number;
  hasPrevious: boolean;
  hasNext: boolean;
  /** Shows the way back to the list, for a screen that holds one column. */
  backable?: boolean;
  /** The place in the side column for the right end of the toolbar. */
  toolsTarget?: HTMLElement | null;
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
  <article class="reader-frame">
    <div ref="toolbar" class="reader-frame__toolbar" data-reader-bar role="toolbar" :aria-label="toolbarLabel">
      <UiIconButton v-if="backable" :icon="PhArrowLeft" :label="t('knowledge.backToList')" @click="emit('back')" />
      <slot name="actions" />
      <ReaderTools :target="toolsTarget" :label="toolbarLabel">
        <span class="reader-frame__position">
          <template v-if="position > 0">{{ t("knowledge.recordPosition", { position, total }) }}</template>
        </span>
        <slot name="tools" />
        <UiIconButton
          :icon="PhCaretUp"
          :label="t('knowledge.previousRecord')"
          :disabled="!hasPrevious"
          @click="emit('previous')"
        />
        <UiIconButton
          :icon="PhCaretDown"
          :label="t('knowledge.nextRecord')"
          :disabled="!hasNext"
          @click="emit('next')"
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
  min-height: calc(var(--space-8) + 2 * var(--space-2));
  margin: calc(-1 * var(--space-4)) 0 0;
  padding: var(--space-2) 0;
  background: var(--bg-surface);
}

.reader-frame__position {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
