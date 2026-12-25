<script setup lang="ts">
import { PhCaretDown, PhCaretUp } from "@phosphor-icons/vue";
import UiIconButton from "./UiIconButton.vue";

/** Previous and next among the records of a list: every reader's toolbar holds this pair. */
withDefaults(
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
</script>

<template>
  <UiIconButton
    :icon="PhCaretUp"
    :label="previousLabel"
    :size="size"
    :disabled="!hasPrevious"
    @click="emit('previous')"
  />
  <UiIconButton :icon="PhCaretDown" :label="nextLabel" :size="size" :disabled="!hasNext" @click="emit('next')" />
</template>
