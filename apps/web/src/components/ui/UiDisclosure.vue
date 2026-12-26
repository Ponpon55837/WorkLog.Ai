<script setup lang="ts">
import { PhCaretRight } from "@phosphor-icons/vue";
import type { IconComponent } from "./types";
import UiCounter from "./UiCounter.vue";

/** `flat` drops the box around the section; `heading` sizes its title as one of the reading column's headings. */
withDefaults(
  defineProps<{
    title: string;
    icon?: IconComponent;
    count?: number;
    hint?: string;
    open?: boolean;
    flat?: boolean;
    heading?: boolean;
  }>(),
  { icon: undefined, count: undefined, hint: undefined, open: false, flat: false, heading: false },
);
</script>

<template>
  <details :class="['ui-disclosure', { 'ui-disclosure--flat': flat, 'ui-disclosure--heading': heading }]" :open="open">
    <summary>
      <PhCaretRight :size="18" class="ui-disclosure__chevron" aria-hidden="true" />
      <component :is="icon" v-if="icon" :size="18" class="ui-disclosure__icon" aria-hidden="true" />
      <span class="ui-disclosure__title">{{ title }}</span>
      <UiCounter v-if="count !== undefined" :count="count" />
      <span v-if="hint" class="ui-disclosure__hint">{{ hint }}</span>
    </summary>
    <div class="ui-disclosure__body"><slot /></div>
  </details>
</template>

<style scoped>
.ui-disclosure {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
}

/* Opening a section fades its content in. */
.ui-disclosure[open] > .ui-disclosure__body {
  animation: wi-fade-in var(--duration-base) var(--ease-out);
}

.ui-disclosure + .ui-disclosure {
  margin-top: var(--space-3);
}

summary {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background: var(--bg-canvas);
  cursor: pointer;
  list-style: none;
}

summary::-webkit-details-marker {
  display: none;
}

.ui-disclosure[open] > summary {
  border-bottom: 1px solid var(--border-muted);
}

.ui-disclosure__chevron {
  color: var(--fg-muted);
  transition: transform var(--duration-fast) var(--ease-out);
}

.ui-disclosure[open] > summary > .ui-disclosure__chevron {
  transform: rotate(90deg);
}

.ui-disclosure__icon {
  color: var(--fg-muted);
}

.ui-disclosure__title {
  font-size: var(--text-lg);
  font-weight: 600;
}

.ui-disclosure__hint {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-disclosure--flat {
  border: 0;
  overflow: visible;
}

.ui-disclosure--flat + .ui-disclosure--flat {
  margin-top: var(--space-1);
}

.ui-disclosure--flat > summary,
.ui-disclosure--flat[open] > summary {
  min-height: 40px;
  margin-inline: calc(-1 * var(--space-2));
  padding: 0 var(--space-2);
  border: 0;
  border-radius: var(--radius);
  background: none;
}

.ui-disclosure--flat > .ui-disclosure__body {
  padding-bottom: var(--space-4);
}

.ui-disclosure--heading > summary > .ui-disclosure__title {
  font-size: var(--text-lg);
}

.ui-disclosure--heading > .ui-disclosure__body {
  padding-left: var(--space-6);
}
</style>
