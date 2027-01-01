<script setup lang="ts">
import { ref } from "vue";
import type { IconComponent } from "./types";
import { useFieldDescription, useLengthLimit } from "./field";
import { TEXT_LIMITS } from "../../utils/text-limits";

const props = withDefaults(
  defineProps<{
    icon?: IconComponent;
    type?: "text" | "search" | "date";
    placeholder?: string;
    label?: string;
    size?: "md" | "sm";
    mono?: boolean;
    /** A longer text is kept and told of, never cut; only a search box cuts it. */
    maxlength?: number;
    /** The text already kept, which a save leaves alone. */
    stored?: string;
    required?: boolean;
    disabled?: boolean;
    autofocus?: boolean;
  }>(),
  { type: "text", size: "md" },
);

const model = defineModel<string>({ default: "" });

const describedBy = useFieldDescription();

const input = ref<HTMLInputElement | null>(null);

useLengthLimit(
  input,
  () => model.value,
  () => (props.type === "search" ? {} : props),
);

// The root is a <span>, not a <label>: inside UiField (a <label>) a nested label would become the input's nearest label and leave it unnamed.
// The wrapper still focuses the input but never steals clicks from slotted prefix/suffix controls.
function focusFromWrapper(event: MouseEvent): void {
  const target = event.target as Element | null;
  if (target?.closest("button, a, input, select, textarea, [role='button']")) {
    return;
  }
  input.value?.focus();
}

defineExpose({ focus: () => input.value?.focus() });
</script>

<template>
  <span
    :class="[
      'ui-text-input',
      `ui-text-input--${size}`,
      { 'ui-text-input--bare': !icon && !$slots.prefix && !$slots.suffix },
    ]"
    @click="focusFromWrapper"
  >
    <component :is="icon" v-if="icon" :size="18" class="ui-text-input__icon" aria-hidden="true" />
    <slot name="prefix" />
    <input
      ref="input"
      v-model="model"
      :type="type"
      :placeholder="placeholder"
      :aria-label="label"
      :aria-describedby="describedBy"
      :maxlength="type === 'search' ? (maxlength ?? TEXT_LIMITS.search) : undefined"
      :required="required"
      :disabled="disabled"
      :data-autofocus="autofocus || undefined"
      :class="{ mono }"
    />
    <slot name="suffix" />
  </span>
</template>

<style scoped>
.ui-text-input {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  height: var(--control-height);
  padding: 0 var(--space-3);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--bg-muted);
  color: var(--fg-muted);
  cursor: text;
}

.ui-text-input--sm {
  height: var(--control-height-sm);
  padding: 0 var(--space-2);
}

.ui-text-input.ui-text-input--sm input {
  font-size: var(--text-sm);
}

.ui-text-input input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  outline: 0;
  background: none;
  color: var(--fg);
  font-size: var(--text-md);
  color-scheme: dark;
}

/* With nothing beside it, the field itself is the box. */
.ui-text-input--bare,
.ui-text-input--bare.ui-text-input--sm {
  padding: 0;
  border: 0;
  background: none;
}

.ui-text-input--bare input {
  padding: 0 var(--space-3);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--bg-muted);
}

.ui-text-input--bare.ui-text-input--sm input {
  padding: 0 var(--space-2);
}

.ui-text-input:not(.ui-text-input--bare):focus-within,
.ui-text-input--bare input:focus {
  border-color: var(--accent);
  box-shadow: inset 0 0 0 1px var(--accent);
}

.ui-text-input input::placeholder {
  color: var(--fg-muted);
}

.ui-text-input input.mono {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
}
</style>
