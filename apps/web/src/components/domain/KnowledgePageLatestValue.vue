<script setup lang="ts">
import { nextTick, useTemplateRef } from "vue";
import UiButton from "../ui/UiButton.vue";
import { t } from "../../i18n";

/** The latest saved text of a field both sides changed, with the two ways to settle it. */
defineProps<{ title: string; value?: string; keepLabel: string; useLabel: string; mono?: boolean }>();
const emit = defineEmits<{ keep: []; use: [] }>();
const box = useTemplateRef<HTMLElement>("box");

/**
 * The pressed button goes away with this box, so the focus moves to the field it settled: the one above, or the first
 * below when the choice was about a whole section.
 */
async function settle(choice: () => void): Promise<void> {
  const { previousElementSibling: above, nextElementSibling: below } = box.value!;
  const control = "input, textarea, select";
  const field = above?.querySelector<HTMLElement>(control) ?? below?.querySelector<HTMLElement>(control);
  choice();
  await nextTick();
  field?.focus();
}
</script>

<template>
  <div ref="box" class="latest-value" role="group" :aria-label="title">
    <strong class="latest-value__title">{{ title }}</strong>
    <pre v-if="value !== undefined" :class="['latest-value__text', { mono }]">{{
      value || t("knowledge.latestValueEmpty")
    }}</pre>
    <div class="latest-value__actions">
      <UiButton size="sm" @click="settle(() => emit('keep'))">{{ keepLabel }}</UiButton>
      <UiButton size="sm" @click="settle(() => emit('use'))">{{ useLabel }}</UiButton>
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
