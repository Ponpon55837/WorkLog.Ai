<script setup lang="ts">
import { PhCaretRight } from "@phosphor-icons/vue";
import type { IconComponent } from "./types";
import UiCounter from "./UiCounter.vue";

/** `flat` drops the box around the section; `plain` does so for a reading column, where the title reads as a heading. */
withDefaults(
  defineProps<{
    title: string;
    icon?: IconComponent;
    count?: number;
    hint?: string;
    open?: boolean;
    flat?: boolean;
    plain?: boolean;
  }>(),
  { icon: undefined, count: undefined, hint: undefined, open: false, flat: false, plain: false },
);
</script>

<template>
  <details :class="['ui-disclosure', { 'ui-disclosure--flat': flat, 'ui-disclosure--plain': plain }]" :open="open">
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
  padding-inline: 0;
  border: 0;
  border-radius: var(--radius);
  background: none;
}

.ui-disclosure--flat > .ui-disclosure__body {
  padding-bottom: var(--space-4);
}

.ui-disclosure--plain {
  border: 0;
  border-radius: 0;
  overflow: visible;
}

.ui-disclosure--plain + .ui-disclosure--plain {
  margin-top: var(--space-1);
}

.ui-disclosure--plain > summary {
  padding: var(--space-2) 0;
  border-bottom: 0;
  background: none;
}

/* Without a box the title is all that names the section, so it reads as a heading. */
.ui-disclosure--plain > summary > .ui-disclosure__title {
  font-size: var(--text-lg);
}

.ui-disclosure--plain > .ui-disclosure__body {
  padding: 0 0 var(--space-4) var(--space-6);
}
</style>
