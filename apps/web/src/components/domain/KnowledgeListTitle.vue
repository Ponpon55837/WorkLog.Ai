<script setup lang="ts">
import { formatCount } from "../../utils/format";
import { t } from "../../i18n";

/** The title of a Knowledge list with how many records it holds, or how many of them the filters leave. */
defineProps<{
  title: string;
  /** Unset until it is known, so that nothing reads as an empty list. */
  total?: number;
  /** Only while a filter is on, even when it leaves every record. */
  matched?: number;
}>();
</script>

<template>
  <h2 class="knowledge-list-title" data-testid="knowledge-list-title">
    <span>{{ title }}</span>
    <span v-if="total !== undefined" class="knowledge-list-title__count">{{
      matched === undefined
        ? t("knowledge.listTotal", { total: formatCount(total) })
        : t("knowledge.listMatched", { matched: formatCount(matched), total: formatCount(total) })
    }}</span>
  </h2>
</template>

<style scoped>
.knowledge-list-title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0 var(--space-2);
  padding: var(--space-2) var(--space-2) 0;
  font-size: var(--text-sm);
  font-weight: 500;
}

.knowledge-list-title__count {
  color: var(--fg-muted);
  font-weight: 400;
}
</style>
