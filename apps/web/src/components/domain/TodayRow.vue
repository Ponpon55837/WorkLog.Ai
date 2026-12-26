<script setup lang="ts">
import type { IconComponent } from "../ui/types";

/**
 * One row of a Today list: an icon that says what it is, a title, one line of why, and when. The title is the button;
 * its hit area covers the row, so controls in `actions` stay reachable above it.
 */
withDefaults(
  defineProps<{
    icon: IconComponent;
    iconLabel: string;
    iconTone?: string;
    title: string;
    sub: string;
    side?: string;
    selected?: boolean;
    /** For a row whose title folds more rows open and shut. */
    expanded?: boolean;
  }>(),
  { iconTone: undefined, side: undefined, expanded: undefined },
);

const emit = defineEmits<{ select: [] }>();
</script>

<template>
  <div :class="['today-row', { 'is-selected': selected }]">
    <!-- Named and sized here: a filled icon is a wrapper that passes on neither its size nor its name. -->
    <span :class="['today-row__icon', iconTone && `tone-${iconTone}`]" role="img" :aria-label="iconLabel">
      <component :is="icon" aria-hidden="true" />
    </span>
    <div class="today-row__main">
      <button
        type="button"
        class="today-row__title"
        :aria-current="selected || undefined"
        :aria-expanded="expanded"
        @click="emit('select')"
      >
        {{ title }}
      </button>
      <div class="today-row__sub">{{ sub }}</div>
    </div>
    <span v-if="side" class="today-row__side">{{ side }}</span>
    <div v-if="$slots.actions" class="today-row__actions"><slot name="actions" /></div>
  </div>
</template>

<style scoped>
.today-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--space-3);
  min-height: 64px;
  padding: var(--space-2);
  border-radius: var(--radius);
}

.today-row:hover,
.today-row.is-selected {
  background: var(--bg-muted);
}

.today-row.is-selected {
  background: var(--accent-soft);
}

.today-row__icon {
  display: flex;
  flex: none;
  font-size: 18px;
  color: var(--fg-muted);
}

.today-row__main {
  flex: 1;
  min-width: 0;
}

.today-row__title {
  display: block;
  width: 100%;
  padding: 0;
  overflow: hidden;
  border: 0;
  background: none;
  color: var(--fg);
  font: inherit;
  font-weight: 500;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.today-row.is-selected .today-row__title {
  font-weight: 600;
}

.today-row__title::after {
  content: "";
  position: absolute;
  inset: 0;
}

.today-row__title:focus-visible {
  outline: none;
}

.today-row:has(.today-row__title:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.today-row__sub {
  overflow: hidden;
  color: var(--fg-muted);
  font-size: var(--text-sm);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.today-row__side {
  flex: none;
  align-self: flex-start;
  padding-top: 2px;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.today-row__actions {
  position: relative;
  display: flex;
  flex: none;
  gap: var(--space-1);
}

.tone-text {
  color: var(--fg);
}
.tone-success {
  color: var(--success);
}
.tone-danger {
  color: var(--danger);
}
.tone-attention {
  color: var(--attention);
}
.tone-accent {
  color: var(--accent);
}
</style>
