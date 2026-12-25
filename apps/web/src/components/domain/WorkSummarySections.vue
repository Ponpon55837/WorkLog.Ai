<script setup lang="ts">
import { computed } from "vue";
import type { WorkSummarySections } from "@work-intelligence/core";
import { workSummarySectionLabels } from "../../utils/labels";
import VirtualList from "../VirtualList.vue";
import { t } from "../../i18n";

/** `verification` is the one-line account of the checks; the default slot holds what was not checked. */
const props = defineProps<{ summary?: WorkSummarySections; verification?: string }>();

/** Only sections with something in them; the unchecked part follows the checks. */
const sections = computed(() =>
  workSummarySectionLabels.map((section) => {
    const items = props.summary?.[section.key] ?? [];
    const note = section.key === "verification" ? props.verification : undefined;
    return { ...section, items, note, shown: items.length > 0 || Boolean(note) };
  }),
);
</script>

<template>
  <div class="work-summary" data-testid="session-work-summary">
    <p v-if="!summary" class="work-summary__legacy">{{ t("session.thisSessionHasNoFive") }}</p>
    <template v-for="section in sections" :key="section.key">
      <section v-if="section.shown" class="work-summary__section">
        <h3>{{ section.label }}</h3>
        <p v-if="section.note" class="work-summary__note">{{ section.note }}</p>
        <VirtualList
          v-if="section.items.length > 4"
          :items="section.items"
          :enabled="true"
          :estimate-item-height="56"
          max-height="min(24vh, 240px)"
          :label="t('session.list', { label: section.label })"
        >
          <template #default="{ item }">
            <p class="work-summary__item">{{ item }}</p>
          </template>
        </VirtualList>
        <ul v-else-if="section.items.length">
          <li v-for="(item, index) in section.items" :key="index">{{ item }}</li>
        </ul>
      </section>
      <slot v-if="section.key === 'verification'" />
    </template>
  </div>
</template>

<style scoped>
.work-summary {
  display: grid;
  gap: var(--space-4);
}

.work-summary__legacy {
  color: var(--fg-muted);
  font-size: var(--text-sm);
}

.work-summary__section h3 {
  margin-bottom: var(--space-2);
  color: var(--fg);
  font-size: var(--text-md);
  font-weight: 600;
}

.work-summary__note {
  margin: 0 0 var(--space-2);
  line-height: 1.6;
}

.work-summary__section ul {
  display: grid;
  gap: var(--space-1);
  margin: 0;
  padding-left: 20px;
  line-height: 1.6;
}

.work-summary__item {
  margin: 0;
  padding: 2px 0 2px 20px;
  line-height: 1.6;
}

.work-summary__section li::marker {
  color: var(--fg-muted);
}
</style>
