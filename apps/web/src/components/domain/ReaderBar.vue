<script setup lang="ts">
import { PhArrowsIn, PhArrowsOut, PhCaretDown, PhCaretLeft, PhCaretUp } from "@phosphor-icons/vue";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useReaderFull } from "../../composables/useReaderDock";
import UiButton from "../ui/UiButton.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import { t } from "../../i18n";

/** The reader's actions. It stays at the top, so the buttons are where they were however long the content is. */
defineProps<{
  position: string;
  canPrevious: boolean;
  canNext: boolean;
}>();
const emit = defineEmits<{ back: []; step: [by: number] }>();

const wide = useMediaQuery("(min-width: 768px)");
const full = useReaderFull();
</script>

<template>
  <div class="reader-bar" data-testid="reader-toolbar">
    <UiButton v-if="!wide" size="sm" variant="invisible" :icon="PhCaretLeft" @click="emit('back')">{{
      t("threads.backToList")
    }}</UiButton>
    <span class="reader-bar__position">{{ position }}</span>
    <slot />
    <UiIconButton :icon="PhCaretUp" :label="t('threads.previous')" :disabled="!canPrevious" @click="emit('step', -1)" />
    <UiIconButton :icon="PhCaretDown" :label="t('threads.next')" :disabled="!canNext" @click="emit('step', 1)" />
    <UiIconButton
      v-if="wide"
      :icon="full ? PhArrowsIn : PhArrowsOut"
      :label="full ? t('session.exitFullPage') : t('session.fullPage')"
      :aria-pressed="full"
      @click="full = !full"
    />
  </div>
</template>

<style scoped>
.reader-bar {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  margin: calc(-1 * var(--space-4)) 0 var(--space-3);
  padding: var(--space-2) 0;
  background: var(--bg-surface);
}

.reader-bar__position {
  margin-right: auto;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
