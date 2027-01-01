<script setup lang="ts">
import { ref } from "vue";
import { useFieldDescription, useLengthLimit } from "./field";

const props = withDefaults(
  defineProps<{
    rows?: number;
    placeholder?: string;
    /** A longer text is kept and told of, never cut. */
    maxlength?: number;
    /** The text already kept, which a save leaves alone. */
    stored?: string;
    required?: boolean;
    mono?: boolean;
    autofocus?: boolean;
  }>(),
  { rows: 4 },
);

const model = defineModel<string>({ default: "" });
const describedBy = useFieldDescription();
const textarea = ref<HTMLTextAreaElement | null>(null);

useLengthLimit(
  textarea,
  () => model.value,
  () => props,
);
</script>

<template>
  <textarea
    ref="textarea"
    v-model="model"
    :class="['ui-textarea', { mono }]"
    :rows="rows"
    :placeholder="placeholder"
    :aria-describedby="describedBy"
    :required="required"
    :data-autofocus="autofocus || undefined"
  ></textarea>
</template>

<style scoped>
.ui-textarea {
  width: 100%;
  min-width: 0;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-surface);
  color: var(--fg);
  font-size: var(--text-md);
  line-height: 1.6;
  resize: vertical;
}

.ui-textarea:focus {
  border-color: var(--accent);
  outline: 0;
  box-shadow: inset 0 0 0 1px var(--accent);
}

.ui-textarea.mono {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
}
</style>
