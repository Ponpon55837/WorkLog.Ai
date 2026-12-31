<script setup lang="ts">
import { computed } from "vue";
import type { ImportSide } from "@work-intelligence/core";
import { t } from "../../i18n";

/**
 * The local copy beside the file's, each headed by its side, with the one the import takes framed and said so. The
 * default slot draws one copy; a `<mark>` in it is styled as what differs.
 */
const props = defineProps<{
  side: ImportSide | "undecided";
  /** A sentence that names each card as a whole, for a copy that is read in parts. */
  names?: Record<ImportSide, string> | undefined;
}>();

defineSlots<{ default(props: { copy: ImportSide }): unknown }>();

const copies: readonly ImportSide[] = ["local", "file"];

// What is not chosen keeps this computer's copy.
const used = computed((): ImportSide => (props.side === "undecided" ? "local" : props.side));
</script>

<template>
  <div class="import-copies">
    <div
      v-for="copy in copies"
      :key="copy"
      :class="['import-copy', { 'is-used': used === copy }]"
      :role="names ? 'group' : undefined"
      :aria-label="names?.[copy]"
    >
      <span class="import-copy__head">
        <strong>{{ t(`importDifferences.${copy}`) }}</strong>
        <span v-if="used === copy" class="import-copy__used">{{ t("importDifferences.willUse") }}</span>
      </span>
      <slot :copy="copy" />
    </div>
  </div>
</template>

<style scoped>
.import-copies {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-2);
}

.import-copy {
  display: grid;
  align-content: start;
  gap: var(--space-1);
  min-width: 0;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border-muted);
  border-radius: var(--radius);
  background: var(--bg-canvas);
}

.import-copy.is-used {
  border-color: var(--accent);
}

.import-copy__head {
  display: flex;
  justify-content: space-between;
  gap: var(--space-2);
  font-size: var(--text-sm);
}

.import-copy__head strong {
  font-weight: 600;
}

.import-copy__used {
  color: var(--accent);
}

/* The underline says it too where the colors are not told apart. */
.import-copy :deep(mark) {
  border-radius: 2px;
  background: var(--attention-soft);
  color: var(--fg);
  font-weight: 500;
  box-decoration-break: clone;
  text-decoration: underline;
  text-decoration-color: var(--attention);
  text-decoration-thickness: 2px;
  text-underline-offset: 4px;
}

@media (max-width: 639px) {
  .import-copies {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
