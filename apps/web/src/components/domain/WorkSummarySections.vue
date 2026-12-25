<script setup lang="ts">
import type { NextStepStatus, WorkSummarySections } from "@work-intelligence/core";
import { workSummarySectionLabels } from "../../utils/labels";
import VirtualList from "../VirtualList.vue";
import NextStepStatusLabel from "./NextStepStatusLabel.vue";
import { t } from "../../i18n";

const props = defineProps<{ summary?: WorkSummarySections; nextStepStatuses?: NextStepStatus[] }>();

function statusOf(section: keyof WorkSummarySections, index: number): NextStepStatus | undefined {
  return section === "nextSteps" ? props.nextStepStatuses?.[index] : undefined;
}
</script>

<template>
  <div class="work-summary" data-testid="session-work-summary">
    <p v-if="!summary" class="work-summary__legacy">{{ t("session.thisSessionHasNoFive") }}</p>
    <section v-for="section in workSummarySectionLabels" :key="section.key" class="work-summary__section">
      <h3>
        {{ section.label }} <span class="work-summary__key">{{ section.key }}</span>
      </h3>
      <VirtualList
        v-if="(summary?.[section.key]?.length ?? 0) > 4"
        :items="summary?.[section.key] ?? []"
        :enabled="true"
        :estimate-item-height="56"
        max-height="min(24vh, 240px)"
        :label="t('session.list', { label: section.label })"
      >
        <template #default="{ item, index }">
          <p class="work-summary__item">
            {{ item }}
            <NextStepStatusLabel v-if="statusOf(section.key, index)" :status="statusOf(section.key, index)!" />
          </p>
        </template>
      </VirtualList>
      <ul v-else-if="summary?.[section.key]?.length">
        <li v-for="(item, index) in summary[section.key]" :key="index">
          {{ item }}
          <NextStepStatusLabel v-if="statusOf(section.key, index)" :status="statusOf(section.key, index)!" />
        </li>
      </ul>
      <p v-else class="work-summary__empty">—</p>
    </section>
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
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  margin-bottom: var(--space-2);
  color: var(--fg);
  font-size: var(--text-md);
  font-weight: 600;
}

.work-summary__key {
  color: var(--fg-muted);
  font-size: var(--text-xs);
  font-weight: 500;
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
  color: var(--fg-subtle);
}

.work-summary__empty {
  color: var(--fg-muted);
}
</style>
