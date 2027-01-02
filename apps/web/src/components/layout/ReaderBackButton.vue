<script setup lang="ts">
import { PhArrowLeft } from "@phosphor-icons/vue";
import UiIconButton from "../ui/UiIconButton.vue";

/** A phone shows the record alone: the one way back every reader draws, named by where it goes. */
defineProps<{ label: string }>();
</script>

<template>
  <UiIconButton data-repeat="back" :icon="PhArrowLeft" :label="label" />
</template>
