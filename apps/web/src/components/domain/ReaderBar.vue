<script setup lang="ts">
import { PhCaretDown, PhCaretLeft, PhCaretUp } from "@phosphor-icons/vue";
import { useMediaQuery } from "../../composables/useMediaQuery";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import UiButton from "../ui/UiButton.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import GraphMoreMenu from "./GraphMoreMenu.vue";
import { t } from "../../i18n";

/** The reader's actions. It stays at the top, so the buttons are where they were however long the content is. */
defineProps<{
  position: string;
  canPrevious: boolean;
  canNext: boolean;
}>();
const emit = defineEmits<{ back: []; step: [by: number] }>();

const wide = useMediaQuery("(min-width: 768px)");
</script>

<template>
  <div class="reader-bar" data-reader-bar data-testid="reader-toolbar">
    <UiButton
      v-if="!wide"
      class="reader-bar__back"
      size="sm"
      variant="invisible"
      :icon="PhCaretLeft"
      @click="emit('back')"
      >{{ t("threads.backToList") }}</UiButton
    >
    <span class="reader-bar__position">{{ position }}</span>
    <slot />
    <GraphMoreMenu />
    <UiIconButton :icon="PhCaretUp" :label="t('threads.previous')" :disabled="!canPrevious" @click="emit('step', -1)" />
    <UiIconButton :icon="PhCaretDown" :label="t('threads.next')" :disabled="!canNext" @click="emit('step', 1)" />
    <ReaderFullButton />
  </div>
</template>

<style scoped>
.reader-bar {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-1);
  margin: calc(-1 * var(--space-4)) 0 var(--space-3);
  padding: var(--space-2) 0;
  background: var(--bg-surface);
}

.reader-bar__back {
  margin-right: auto;
}

.reader-bar__position {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
