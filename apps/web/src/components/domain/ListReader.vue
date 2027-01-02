<script setup lang="ts">
import { computed } from "vue";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { listPosition } from "../../utils/list-position";
import ReaderBackButton from "../layout/ReaderBackButton.vue";
import ReaderFullButton from "../layout/ReaderFullButton.vue";
import UiStepButtons from "../ui/UiStepButtons.vue";
import { t } from "../../i18n";

/** The record chosen in a list of the History page: what can be done, its place in the list, and the record below. */
const props = defineProps<{
  recordId: string;
  /** Place among all matching records, from 0; the total is unset while it is being counted. */
  position: { index: number; total?: number; hasNext: boolean };
  previousLabel: string;
  nextLabel: string;
}>();
const emit = defineEmits<{ step: [offset: 1 | -1]; back: [] }>();

const wide = useMediaQuery("(min-width: 768px)");

const place = computed(() => listPosition(props.position.index + 1, props.position.total));
</script>

<template>
  <div :data-subject="recordId">
    <div class="list-reader__bar">
      <slot v-if="wide" name="actions" />
      <ReaderBackButton v-else class="list-reader__back" :label="t('session.backToList')" @click="emit('back')" />
      <span v-if="wide || !$slots.actions" class="list-reader__place">{{ place }}</span>
      <UiStepButtons
        :previous-label="previousLabel"
        :next-label="nextLabel"
        :has-previous="position.index > 0"
        :has-next="position.hasNext"
        size="sm"
        @previous="emit('step', -1)"
        @next="emit('step', 1)"
      />
      <ReaderFullButton v-if="wide" />
    </div>
    <div v-if="!wide && $slots.actions" class="list-reader__bar"><slot name="actions" /></div>
    <div class="list-reader__body"><slot /></div>
  </div>
</template>

<style scoped>
.list-reader__bar {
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

.list-reader__place {
  margin-left: auto;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.list-reader__back {
  margin-right: auto;
}

.list-reader__body {
  max-width: 640px;
}

:slotted(.list-reader__title) {
  margin: var(--space-2) 0;
}

:slotted(.list-reader__muted) {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

:slotted(.list-reader__heading) {
  margin: var(--space-6) 0 var(--space-2);
  font-size: var(--text-lg);
  font-weight: 600;
}

:slotted(.list-reader__source) {
  height: auto;
  white-space: normal;
  text-align: left;
  overflow-wrap: anywhere;
}

@media (max-width: 767px) {
  .list-reader__bar {
    padding-inline: var(--space-1);
  }
}
</style>
