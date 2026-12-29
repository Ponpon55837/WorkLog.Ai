<script setup lang="ts">
import { nextTick, ref } from "vue";
import { PhX } from "@phosphor-icons/vue";
import type { FilterChip } from "./types";
import UiButton from "./UiButton.vue";
import { t } from "../../i18n";

/**
 * The filters a list currently applies, each removable on its own; `clearable` adds a clear-all link. Chips of another
 * kind say what they are with `label`, and what removing one does with its `removeLabel`.
 */
defineProps<{ chips: readonly FilterChip[]; clearable?: boolean; label?: string }>();

const emit = defineEmits<{ remove: [key: string]; clear: [] }>();

const root = ref<HTMLElement | null>(null);

// Removing a chip must not drop focus: it moves to the next chip, the clear link, or the list header's filter.
async function remove(key: string, index: number): Promise<void> {
  const box = root.value?.closest<HTMLElement>(".ui-box, .workbench__head");
  emit("remove", key);
  await nextTick();
  const buttons = root.value?.querySelectorAll<HTMLElement>(".ui-filter-chips__remove, .ui-button") ?? [];
  const target = buttons[Math.min(index, buttons.length - 1)];
  (target ?? box?.querySelector<HTMLElement>(".ui-select select, button"))?.focus();
}
</script>

<template>
  <div
    v-if="chips.length"
    ref="root"
    class="ui-filter-chips"
    role="group"
    :aria-label="label ?? t('ui.appliedFilters')"
  >
    <span v-for="(chip, index) in chips" :key="chip.key" class="ui-filter-chips__chip">
      <span class="ui-filter-chips__text" :title="chip.label">{{ chip.label }}</span>
      <button
        type="button"
        class="ui-filter-chips__remove"
        :aria-label="chip.removeLabel ?? t('ui.removeFilter', { filter: chip.label })"
        @click="remove(chip.key, index)"
      >
        <PhX :size="14" aria-hidden="true" />
      </button>
    </span>
    <UiButton v-if="clearable" variant="link" size="sm" @click="emit('clear')">{{ t("common.clearFilters") }}</UiButton>
  </div>
</template>

<style scoped>
.ui-filter-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-4);
  border-bottom: 1px solid var(--border-muted);
}

.ui-filter-chips__chip {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  max-width: 100%;
  min-width: 0;
  height: 24px;
  padding: 0 var(--space-1) 0 var(--space-2);
  border-radius: var(--radius-pill);
  background: var(--accent-soft);
  color: var(--accent);
  font-size: var(--text-sm);
  font-weight: 500;
}

.ui-filter-chips__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ui-filter-chips__remove {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-pill);
  background: none;
  color: inherit;
}

.ui-filter-chips__remove:hover {
  background: var(--accent-border);
}
</style>
