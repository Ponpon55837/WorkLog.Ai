<script setup lang="ts">
import UiButton from "../ui/UiButton.vue";
import { t } from "../../i18n";

/** The latest saved text of a field both sides changed, with the two ways to settle it. */
defineProps<{ title: string; value?: string; keepLabel: string; useLabel: string; mono?: boolean }>();
const emit = defineEmits<{ keep: []; use: [] }>();
</script>

<template>
  <div class="latest-value" role="group" :aria-label="title">
    <strong class="latest-value__title">{{ title }}</strong>
    <pre v-if="value !== undefined" :class="['latest-value__text', { mono }]">{{
      value || t("knowledge.latestValueEmpty")
    }}</pre>
    <div class="latest-value__actions">
      <UiButton size="sm" @click="emit('keep')">{{ keepLabel }}</UiButton>
      <UiButton size="sm" @click="emit('use')">{{ useLabel }}</UiButton>
    </div>
  </div>
</template>

<style scoped>
.latest-value {
  display: grid;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--attention-border);
  border-radius: var(--radius);
  background: var(--attention-soft);
}

.latest-value__title {
  font-size: var(--text-sm);
}

.latest-value__text {
  margin: 0;
  max-height: 12rem;
  overflow: auto;
  font-family: inherit;
  font-size: var(--text-sm);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.latest-value__text.mono {
  font-family: var(--font-mono);
}

.latest-value__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
</style>
