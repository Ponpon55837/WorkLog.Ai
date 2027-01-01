<script setup lang="ts">
import { computed, ref } from "vue";
import type { ImportDifferenceRow, ImportSide } from "@work-intelligence/core";
import { differenceText } from "../../utils/import-difference-text";
import { importDifferenceFieldLabels } from "../../utils/labels";
import { textDifference } from "../../utils/text-difference";
import UiButton from "../ui/UiButton.vue";
import ImportCopyPair from "./ImportCopyPair.vue";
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
const long = computed(() => difference.value.before.length > AROUND || difference.value.after.length > AROUND);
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
    <ImportCopyPair v-slot="{ copy }" :side="side">
      <p v-if="entry.unreadable?.includes(copy)" class="difference-field__empty">{{ t("unreadable.copy") }}</p>
      <p v-if="!copies[copy]" class="difference-field__empty">{{ t("importDifferences.empty") }}</p>
      <!-- Focusable, so that a long copy scrolls by keyboard. -->
      <p v-else class="difference-field__text" tabindex="0" :aria-label="t(`importDifferences.${copy}`)" role="group">
        {{ before
        }}<template v-for="(piece, index) in difference[copy]" :key="index"
          ><mark v-if="piece.differs">{{ piece.text }}</mark
          ><template v-else>{{ piece.text }}</template></template
        >{{ after }}
      </p>
    </ImportCopyPair>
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

.difference-field__text {
  max-height: 240px;
  overflow-y: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  color: var(--fg-muted);
}

.difference-field__empty {
  color: var(--fg-muted);
}
</style>
