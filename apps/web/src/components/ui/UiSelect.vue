<script setup lang="ts" generic="T extends string | number">
import { computed } from "vue";
import { PhCaretDown } from "@phosphor-icons/vue";
import type { IconComponent, SelectOption } from "./types";
import { useFieldDescription } from "./field";

const props = withDefaults(
  defineProps<{
    options: readonly SelectOption<T>[];
    label?: string;
    icon?: IconComponent;
    size?: "md" | "sm";
    disabled?: boolean;
    /** A filter marks itself while it holds anything but this value. */
    defaultValue?: T;
  }>(),
  { size: "md" },
);

const model = defineModel<T>({ required: true });
const describedBy = useFieldDescription();
const applied = computed(() => props.defaultValue !== undefined && model.value !== props.defaultValue);
/* Bound, not the browser's <selectedcontent>, which keeps the old words when the language changes. */
const chosen = computed(() => props.options.find((option) => option.value === model.value)?.label);
</script>

<template>
  <!-- A narrow toolbar cuts long words short: the tooltip holds them whole. -->
  <span
    :title="chosen"
    :class="[
      'ui-select',
      `ui-select--${size}`,
      { 'ui-select--with-icon': icon, 'ui-select--filter': defaultValue !== undefined, 'is-applied': applied },
    ]"
  >
    <component :is="icon" v-if="icon" :size="18" class="ui-select__icon" aria-hidden="true" />
    <select v-model="model" :aria-label="label" :aria-describedby="describedBy" :disabled="disabled">
      <!--
        A customizable select draws its first button as its box: a place of our own, where an ellipsis can be drawn.
        Written through <component> because Vue's compiler does not yet allow a button inside a select.
      -->
      <component :is="'button'" type="button">
        <span class="ui-select__value">{{ chosen }}</span>
      </component>
      <option v-for="option in options" :key="String(option.value)" :value="option.value">{{ option.label }}</option>
    </select>
    <PhCaretDown :size="16" class="ui-select__chevron" aria-hidden="true" />
  </span>
</template>

<style scoped>
.ui-select {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
}

.ui-select select {
  width: 100%;
  height: var(--control-height);
  padding: 0 var(--space-6) 0 var(--space-2);
  /* Filled, not outlined; the clear border is what forced colours draw. */
  border: 1px solid transparent;
  border-radius: var(--radius);
  background: var(--bg-muted);
  color: var(--fg);
  font-size: var(--text-md);
  appearance: none;
  color-scheme: dark;
  cursor: pointer;
  text-overflow: ellipsis;
}

.ui-select--sm select {
  height: var(--control-height-sm);
  font-size: var(--text-sm);
}

.ui-select--with-icon select {
  padding-left: 32px;
}

.ui-select select:hover:not(:disabled) {
  background: color-mix(in srgb, var(--fg) 8%, var(--bg-muted));
}

.ui-select select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.ui-select select:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

/* A list toolbar holds several: a long project name must not push the others off the line. */
.ui-select--filter {
  max-width: min(240px, 100%);
}

.ui-select.is-applied select {
  background: var(--accent-soft);
  color: var(--accent);
}

.ui-select option {
  background: var(--bg-surface);
  color: var(--fg);
}

.ui-select__icon {
  position: absolute;
  left: 10px;
  color: var(--fg-muted);
  pointer-events: none;
}

.ui-select__chevron {
  position: absolute;
  right: var(--space-1);
  color: var(--fg-muted);
  pointer-events: none;
}

/* Browsers without it keep the system list. */
@supports (appearance: base-select) {
  .ui-select select,
  .ui-select select::picker(select) {
    appearance: base-select;
  }

  .ui-select select {
    display: inline-flex;
    align-items: center;
  }

  .ui-select select > button {
    display: contents;
  }

  .ui-select__value {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    /* Here, not on the select: the browser sets a button inside a select back to wrapping. */
    white-space: nowrap;
  }

  .ui-select select::picker-icon {
    display: none;
  }

  .ui-select select::picker(select) {
    box-sizing: border-box;
    min-width: max(anchor-size(self-inline), 176px);
    max-width: min(360px, calc(100vw - var(--space-8)));
    max-height: min(360px, 60dvh);
    margin: var(--space-1) 0;
    padding: var(--space-1);
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-outer);
    background: var(--bg-surface);
    color: var(--fg);
    box-shadow: var(--shadow-popover);
    scrollbar-width: thin;
    animation: wi-drop-in var(--duration-fast) var(--ease-out);
  }

  .ui-select option {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: var(--control-height);
    padding: 0 var(--space-2) 0 var(--space-3);
    border-radius: var(--radius);
    background: transparent;
  }

  .ui-select option:hover,
  .ui-select option:focus-visible {
    outline: none;
    background: var(--bg-muted);
  }

  .ui-select option:focus-visible {
    box-shadow: inset 0 0 0 1px var(--accent);
  }

  .ui-select option:checked {
    background: var(--accent-soft);
    color: var(--accent);
  }

  .ui-select option::checkmark {
    order: 1;
  }
}
</style>
