<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import type { NextStepStatus } from "@work-intelligence/core";
import { closingMarks, closingSentence, laterCloser } from "../../utils/item-closing";
import UiLabel from "../ui/UiLabel.vue";

/** Who closed one next step; a later Session opens in the same panel. */
const props = defineProps<{ status: NextStepStatus }>();

const route = useRoute();
const closer = computed(() => laterCloser(props.status));
const sentence = computed(() => closingSentence(props.status));
const marks = computed(() => closingMarks(props.status));
</script>

<template>
  <RouterLink v-if="closer" class="item-closing__link" :to="{ query: { ...route.query, session: closer.id } }">{{
    sentence
  }}</RouterLink>
  <span v-else class="item-closing__text">{{ sentence }}</span>
  <UiLabel v-for="mark in marks" :key="mark.label" :tone="mark.tone">{{ mark.label }}</UiLabel>
</template>

<style scoped>
.item-closing__link,
.item-closing__text {
  font-size: var(--text-sm);
  overflow-wrap: anywhere;
}

.item-closing__link {
  text-decoration: underline;
  text-underline-offset: var(--space-1);
}

.item-closing__text {
  color: var(--fg-muted);
}
</style>
