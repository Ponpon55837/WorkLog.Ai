<script setup lang="ts">
import { storeToRefs } from "pinia";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiDisclosure from "../ui/UiDisclosure.vue";
import UiLabel from "../ui/UiLabel.vue";
import { useUsageStore } from "../../stores/usage";
import { formatTokens } from "../../utils/format";
import { t } from "../../i18n";

const usageStore = useUsageStore();
const { sharedRows } = storeToRefs(usageStore);
</script>

<template>
  <UiDisclosure
    v-if="sharedRows.length > 0"
    flat
    :title="t('usage.sharedTitle')"
    :count="sharedRows.length"
    data-testid="usage-shared"
  >
    <p class="usage-shared__hint">{{ t("usage.sharedDescription") }}</p>
    <template v-for="group in sharedRows" :key="group.key">
      <UiBoxRow data-testid="usage-unallocated">
        <template #title>{{ t("usage.sharedUnallocated", { projects: group.names }) }}</template>
        <template #labels
          ><UiLabel :tone="group.included ? 'success' : 'attention'">{{
            group.included ? t("usage.sharedCounted") : t("usage.sharedNotCounted")
          }}</UiLabel></template
        >
        <template #meta>{{
          t("usage.sharedMeta", {
            conversations: group.conversations,
            tokens: formatTokens(group.primary),
          })
        }}</template>
      </UiBoxRow>
      <UiBoxRow v-for="entry in group.projects" :key="entry.projectId" data-testid="usage-allocated">
        <template #title>{{ entry.name }}</template>
        <template #labels
          ><UiLabel v-if="!entry.included" tone="neutral">{{ t("usage.sharedNotSelected") }}</UiLabel></template
        >
        <template #meta
          >{{
            t("usage.sharedMeta", {
              conversations: entry.conversations,
              tokens: formatTokens(entry.primary),
            })
          }}
          · {{ t("usage.basisCounts", entry.byBasis) }}</template
        >
      </UiBoxRow>
    </template>
  </UiDisclosure>
</template>

<style scoped>
.usage-shared__hint {
  margin: 0;
  padding: var(--space-2) 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
