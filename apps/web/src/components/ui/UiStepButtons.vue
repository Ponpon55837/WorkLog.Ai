<script setup lang="ts">
import { nextTick, useTemplateRef, watch } from "vue";
import { PhCaretDown, PhCaretUp } from "@phosphor-icons/vue";
import UiIconButton from "./UiIconButton.vue";

/** Previous and next among the records of a list: every reader's toolbar holds this pair. */
const props = withDefaults(
  defineProps<{
    previousLabel: string;
    nextLabel: string;
    hasPrevious: boolean;
    hasNext: boolean;
    size?: "sm" | "md";
  }>(),
  { size: "md" },
);
const emit = defineEmits<{ previous: []; next: [] }>();

const previousButton = useTemplateRef<{ $el: HTMLElement }>("previousButton");
const nextButton = useTemplateRef<{ $el: HTMLElement }>("nextButton");

// A button that turns itself off at the end of the list would drop the keyboard: the other one takes it.
watch([() => props.hasPrevious, () => props.hasNext], async ([hasPrevious, hasNext]) => {
  const held = document.activeElement;
  const other =
    held === nextButton.value?.$el && !hasNext
      ? hasPrevious && previousButton.value
      : held === previousButton.value?.$el && !hasPrevious && hasNext && nextButton.value;
  if (!other) return;
  await nextTick();
  other.$el.focus();
});
</script>

<template>
  <UiIconButton
    ref="previousButton"
    data-repeat="previous"
    :icon="PhCaretUp"
    :label="previousLabel"
    :size="size"
    :disabled="!hasPrevious"
    @click="emit('previous')"
  />
  <UiIconButton
    ref="nextButton"
    data-repeat="next"
    :icon="PhCaretDown"
    :label="nextLabel"
    :size="size"
    :disabled="!hasNext"
    @click="emit('next')"
  />
</template>
