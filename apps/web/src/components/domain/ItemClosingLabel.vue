<script setup lang="ts">
import { computed } from "vue";
import type { OutstandingItem } from "@work-intelligence/core";
import { closingLabel } from "../../utils/item-closing";
import UiLabel from "../ui/UiLabel.vue";

/** The one label of a closed item in a list; nothing for one that is pending. */
const props = defineProps<{ item: OutstandingItem }>();

const mark = computed(() => closingLabel(props.item));
</script>

<template>
  <UiLabel v-if="mark" :tone="mark.tone" data-testid="outstanding-item-closed-by">{{ mark.label }}</UiLabel>
</template>
