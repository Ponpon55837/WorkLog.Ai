<script setup lang="ts" generic="T extends string | number">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { SelectOption } from "./types";
import UiCounter from "./UiCounter.vue";

/**
 * One choice among a few, side by side. With `idPrefix` the choices are the tabs of the panels named
 * `<idPrefix>-panel-<value>` and take the width given; without it they are a radio group as wide as its labels.
 */
const props = withDefaults(
  defineProps<{ options: readonly SelectOption<T>[]; label: string; size?: "md" | "sm"; idPrefix?: string }>(),
  { size: "md", idPrefix: undefined },
);
const model = defineModel<T>({ required: true });

const track = ref<HTMLElement | null>(null);
const fade = ref({ start: false, end: false });
let resizeObserver: ResizeObserver | undefined;

const tabbed = computed(() => props.idPrefix !== undefined);

/** The chosen button takes the keyboard; with a value none of them offers, the first one does. */
const tabStop = computed(() =>
  props.options.some((option) => option.value === model.value) ? model.value : props.options[0]?.value,
);

function updateFade(): void {
  const element = track.value;
  if (!element) return;
  fade.value = {
    start: element.scrollLeft > 1,
    end: element.scrollLeft + element.clientWidth < element.scrollWidth - 1,
  };
}

function observe(): void {
  resizeObserver?.disconnect();
  updateFade();
  if (typeof ResizeObserver === "undefined" || !track.value) return;
  resizeObserver = new ResizeObserver(updateFade);
  resizeObserver.observe(track.value);
  for (const button of track.value.children) resizeObserver.observe(button);
}

function onKeydown(event: KeyboardEvent, options: readonly SelectOption<T>[]): void {
  const index = options.findIndex((option) => option.value === model.value);
  const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
  if (!step) {
    return;
  }
  event.preventDefault();
  const next = options[(index + step + options.length) % options.length];
  if (next) {
    model.value = next.value;
    (event.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-value="${String(next.value)}"]`)?.focus();
  }
}

watch(
  () => props.options.map((option) => `${option.value}:${option.count ?? ""}`).join("|"),
  () => void nextTick(observe),
);

onMounted(observe);
onBeforeUnmount(() => resizeObserver?.disconnect());
</script>

<template>
  <div
    :class="['ui-segmented', `ui-segmented--${size}`, { 'ui-segmented--tabs': tabbed }]"
    :data-fade-start="fade.start"
    :data-fade-end="fade.end"
  >
    <div
      ref="track"
      class="ui-segmented__track"
      :role="tabbed ? 'tablist' : 'radiogroup'"
      :aria-label="label"
      @keydown="onKeydown($event, options)"
      @scroll.passive="updateFade"
    >
      <button
        v-for="option in options"
        :id="tabbed ? `${idPrefix}-tab-${option.value}` : undefined"
        :key="String(option.value)"
        type="button"
        :role="tabbed ? 'tab' : 'radio'"
        :data-value="String(option.value)"
        :aria-selected="tabbed ? model === option.value : undefined"
        :aria-checked="tabbed ? undefined : model === option.value"
        :aria-controls="tabbed ? `${idPrefix}-panel-${option.value}` : undefined"
        :tabindex="option.value === tabStop ? 0 : -1"
        :class="{ 'is-selected': model === option.value }"
        @click="model = option.value"
      >
        <component :is="option.icon" v-if="option.icon" :size="18" aria-hidden="true" />
        <span>{{ option.label }}</span>
        <UiCounter v-if="option.count !== undefined" :count="option.count" />
      </button>
    </div>
  </div>
</template>

<style scoped>
.ui-segmented {
  position: relative;
  display: inline-flex;
  /* Longer translations must not push the page wider; the track scrolls instead. */
  max-width: 100%;
  min-width: 0;
}

.ui-segmented--tabs {
  display: flex;
  container-type: inline-size;
}

/* The edge fades only while more choices lie that way. */
.ui-segmented::before,
.ui-segmented::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  z-index: 1;
  width: var(--space-8);
  opacity: 0;
  pointer-events: none;
  transition: opacity var(--duration-fast) var(--ease-out);
}

.ui-segmented::before {
  left: 0;
  background: linear-gradient(to right, var(--bg-canvas), transparent);
}

.ui-segmented::after {
  right: 0;
  background: linear-gradient(to left, var(--bg-canvas), transparent);
}

.ui-segmented[data-fade-start="true"]::before,
.ui-segmented[data-fade-end="true"]::after {
  opacity: 1;
}

.ui-segmented__track {
  display: flex;
  flex: 1;
  gap: 2px;
  min-width: 0;
  padding: 2px;
  border-radius: var(--radius);
  background: var(--bg-muted);
  overflow-x: auto;
  scroll-padding-inline: var(--space-8);
  scrollbar-width: none;
}

.ui-segmented button {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  height: 32px;
  padding: 0 var(--space-2);
  border: 0;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--fg-muted);
  font-size: var(--text-md);
  white-space: nowrap;
  transition:
    background-color var(--duration-instant) ease-out,
    color var(--duration-instant) ease-out;
}

/* Tabs have no frame of their own: only the chosen one carries a fill. A segmented choice keeps its track. */
.ui-segmented--tabs .ui-segmented__track {
  gap: var(--space-1);
  padding: 0;
  background: none;
}

.ui-segmented--tabs button {
  flex: 1 0 0;
  min-width: max-content;
  height: 32px;
  padding: 0;
}

/* A chosen tab's fill never touches its words. The room is the words', so an even share stays centred on them. */
.ui-segmented--tabs button > :first-child {
  margin-inline-start: var(--space-1);
}

.ui-segmented--tabs button > :last-child {
  margin-inline-end: var(--space-1);
}

/*
 * Three tabs with counts need about 353px in English. A narrower row draws its words closer rather than
 * push the last count out of sight.
 */
@container (max-width: 359.98px) {
  .ui-segmented--tabs .ui-segmented__track {
    gap: 2px;
  }

  .ui-segmented--tabs button {
    gap: var(--space-1);
  }

  .ui-segmented--tabs button > :first-child {
    margin-inline-start: 2px;
  }

  .ui-segmented--tabs button > :last-child {
    margin-inline-end: 2px;
  }
}

.ui-segmented--sm button {
  height: 22px;
  padding: 0 var(--space-2);
  font-size: var(--text-sm);
}

.ui-segmented button:hover {
  color: var(--fg);
}

.ui-segmented button.is-selected {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 500;
}

.ui-segmented button.is-selected .ui-counter {
  color: inherit;
}

.ui-segmented button:focus-visible {
  outline-offset: -2px;
}
</style>
