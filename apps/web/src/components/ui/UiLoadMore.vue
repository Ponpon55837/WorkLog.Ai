<script setup lang="ts">
import UiButton from "./UiButton.vue";
import { t } from "../../i18n";

/** The foot of a list read page by page: how many of all it shows, and the next page. `name` starts its test ids. */
defineProps<{
  name: string;
  shown: number;
  total: number;
  hasMore: boolean;
  loading: boolean;
}>();
const emit = defineEmits<{ more: [] }>();
</script>

<template>
  <div class="ui-load-more">
    <span :data-testid="`${name}-shown`">{{ t("attention.shownOf", { shown, count: total }) }}</span>
    <UiButton v-if="hasMore" size="sm" :data-testid="`${name}-more`" :loading="loading" @click="emit('more')">{{
      t("attention.loadMore")
    }}</UiButton>
  </div>
</template>

<style scoped>
.ui-load-more {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-2);
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
