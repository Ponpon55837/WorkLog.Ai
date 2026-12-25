<script setup lang="ts">
import type { ReportTab } from "../../utils/labels";
import type { IconComponent } from "../ui/types";
import UiCounter from "../ui/UiCounter.vue";

const props = defineProps<{
  items: ReadonlyArray<{ value: ReportTab; label: string; hint: string; icon: IconComponent; count?: number }>;
  current: ReportTab;
  label: string;
  /** One column at a time: the arrow keys only move focus, so browsing the chapters does not leave the list. */
  manual?: boolean;
}>();
const emit = defineEmits<{ select: [value: ReportTab] }>();

function move(event: KeyboardEvent): void {
  const buttons = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("[role='tab']"));
  const index = buttons.indexOf(document.activeElement as HTMLElement);
  const last = buttons.length - 1;
  const next = {
    ArrowDown: index === last ? 0 : index + 1,
    ArrowUp: index === 0 ? last : index - 1,
    Home: 0,
    End: last,
  }[event.key];
  if (index < 0 || next === undefined) return;
  event.preventDefault();
  buttons[next]?.focus();
  const item = props.items[next];
  if (item && !props.manual) emit("select", item.value);
}
</script>

<template>
  <div class="report-chapters" role="tablist" aria-orientation="vertical" :aria-label="label" @keydown="move">
    <button
      v-for="item in items"
      :id="`report-tab-${item.value}`"
      :key="item.value"
      type="button"
      role="tab"
      :class="['report-chapters__item', { 'is-selected': item.value === current }]"
      :aria-selected="item.value === current"
      :aria-controls="item.value === current && !manual ? `report-panel-${item.value}` : undefined"
      :tabindex="item.value === current ? 0 : -1"
      @click="emit('select', item.value)"
    >
      <component :is="item.icon" :size="18" aria-hidden="true" />
      <span class="report-chapters__copy">
        <span class="report-chapters__name"
          >{{ item.label }} <UiCounter v-if="item.count !== undefined" :count="item.count"
        /></span>
        <span class="report-chapters__hint">{{ item.hint }}</span>
      </span>
    </button>
  </div>
</template>

<style scoped>
.report-chapters {
  display: grid;
}

.report-chapters__item {
  display: flex;
  gap: var(--space-3);
  width: 100%;
  padding: var(--space-3);
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--fg);
  text-align: left;
}

.report-chapters__item > svg {
  flex: none;
  margin-top: 2px;
  color: var(--fg-muted);
}

.report-chapters__item:hover {
  background: var(--bg-muted);
}

.report-chapters__item.is-selected {
  background: var(--accent-soft);
}

.report-chapters__item.is-selected > svg {
  color: var(--fg);
}

.report-chapters__copy {
  display: grid;
  min-width: 0;
}

.report-chapters__name {
  font-weight: 500;
}

.report-chapters__item.is-selected .report-chapters__name {
  font-weight: 600;
}

.report-chapters__hint {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
