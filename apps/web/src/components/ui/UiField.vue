<script setup lang="ts">
import { computed, provide, ref, useId } from "vue";
import { fieldDescriptionKey, fieldProblemKey } from "./field";

/** A `group` field is a labelled group, not a <label>: a wrapping <label> would hand its text to the first button only. */
const props = defineProps<{ label: string; hint?: string; error?: string; group?: boolean }>();

const labelId = useId();
const hintId = useId();
const controlProblems = ref(new Map<string, string>());
const problem = computed(() => props.error || [...controlProblems.value.values()][0]);

provide(
  fieldDescriptionKey,
  computed(() => (!props.group && (problem.value || props.hint) ? hintId : undefined)),
);
provide(fieldProblemKey, (control, message) => {
  if (message) controlProblems.value.set(control, message);
  else controlProblems.value.delete(control);
});
</script>

<template>
  <component
    :is="group ? 'div' : 'label'"
    class="ui-field"
    :role="group ? 'group' : undefined"
    :aria-labelledby="group ? labelId : undefined"
    :aria-describedby="group && (problem || hint) ? hintId : undefined"
  >
    <span :id="labelId" class="ui-field__label">{{ label }}</span>
    <slot />
    <span v-if="problem" :id="hintId" class="ui-field__error" role="alert">{{ problem }}</span>
    <span v-else-if="hint" :id="hintId" class="ui-field__hint">{{ hint }}</span>
  </component>
</template>

<style scoped>
.ui-field {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.ui-field__label {
  color: var(--fg);
  font-size: var(--text-sm);
  font-weight: 600;
}

.ui-field__hint {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.ui-field__error {
  color: var(--danger);
  font-size: var(--text-sm);
}
</style>
