<script setup lang="ts">
import { computed, ref } from "vue";
import type { ImportDifferenceRow, ImportSide } from "@work-intelligence/core";
import { differenceText } from "../../utils/import-difference-text";
import { importDifferenceFieldLabels } from "../../utils/labels";
import { textDifference } from "../../utils/text-difference";
import UiButton from "../ui/UiButton.vue";
import { t } from "../../i18n";

/** Both copies of one field beside each other, cut to the part that differs when the text around it is long. */
const props = defineProps<{
  table: ImportDifferenceRow["table"];
  entry: ImportDifferenceRow["fields"][number];
  side: ImportSide | "undecided";
}>();

const AROUND = 60;

const whole = ref(false);

const copies = computed(() => ({ local: textOf(props.entry.local), file: textOf(props.entry.file) }));
const difference = computed(() => textDifference(copies.value.local ?? "", copies.value.file ?? ""));
// A link's statement is read whole: a cut or a scroll would take away what tells its two ends apart.
const statement = computed(() => props.entry.field === "direction");
const long = computed(
  () => !statement.value && (difference.value.before.length > AROUND || difference.value.after.length > AROUND),
);
const cut = computed(() => long.value && !whole.value);
const before = computed(() => (cut.value ? lastOf(difference.value.before) : difference.value.before));
const after = computed(() => (cut.value ? firstOf(difference.value.after) : difference.value.after));

function textOf(value: string | null): string | null {
  return differenceText(props.table, props.entry.field, value);
}

function lastOf(text: string): string {
  const characters = Array.from(text);
  return characters.length > AROUND ? `…${characters.slice(-AROUND).join("")}` : text;
}

function firstOf(text: string): string {
  const characters = Array.from(text);
  return characters.length > AROUND ? `${characters.slice(0, AROUND).join("")}…` : text;
}
</script>

<template>
  <section class="difference-field" data-testid="import-difference-field">
    <h4 class="difference-field__name">
      {{ importDifferenceFieldLabels[entry.field] }}
      <UiButton v-if="long" variant="link" size="sm" @click="whole = !whole">{{
        whole ? t("importDifferences.showPart") : t("importDifferences.showWhole")
      }}</UiButton>
    </h4>
    <div class="difference-field__sides">
      <div
        v-for="copy in ['local', 'file'] as const"
        :key="copy"
        :class="['difference-field__side', { 'is-used': side === copy || (side === 'undecided' && copy === 'local') }]"
      >
        <span class="difference-field__label">
          {{ t(`importDifferences.${copy}`) }}
          <span v-if="side === copy || (side === 'undecided' && copy === 'local')">{{
            t("importDifferences.willUse")
          }}</span>
        </span>
        <p v-if="!copies[copy]" class="difference-field__empty">{{ t("importDifferences.empty") }}</p>
        <!-- Focusable, so that a long copy scrolls by keyboard. -->
        <p
          v-else
          :class="['difference-field__text', { 'is-whole': statement }]"
          tabindex="0"
          :aria-label="t(`importDifferences.${copy}`)"
          role="group"
        >
          {{ before }}<mark v-if="difference[copy]">{{ difference[copy] }}</mark
          >{{ after }}
        </p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.difference-field {
  display: grid;
  gap: var(--space-1);
}

.difference-field__name {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  font-weight: 600;
}

.difference-field__sides {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
}

.difference-field__side {
  display: grid;
  align-content: start;
  gap: var(--space-1);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-muted);
  border-radius: var(--radius);
  background: var(--bg-canvas);
}

.difference-field__side.is-used {
  border-color: var(--accent);
}

.difference-field__label {
  display: flex;
  justify-content: space-between;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.difference-field__text {
  max-height: 240px;
  overflow-y: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.difference-field__text.is-whole {
  max-height: none;
}

.difference-field__text mark {
  border-radius: 2px;
  background: var(--attention-soft);
  color: var(--attention);
}

.difference-field__empty {
  color: var(--fg-muted);
}

@media (max-width: 639px) {
  .difference-field__sides {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
