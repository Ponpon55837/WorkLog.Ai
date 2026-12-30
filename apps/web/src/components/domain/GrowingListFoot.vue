<script setup lang="ts">
import { LIST_LIMIT, type ListFoot } from "../../composables/useGrowingList";
import { t } from "../../i18n";
import { formatCount } from "../../utils/format";
import UiFlash from "../ui/UiFlash.vue";
import UiLoadMore from "../ui/UiLoadMore.vue";

/** The foot of a list read as its first so many rows (`useGrowingList`). `name` starts its test ids. */
defineProps<{
  name: string;
  list: ListFoot;
  /** The list has no dates to narrow it by, so the longest one points to the filters alone. */
  undated?: boolean;
}>();
const emit = defineEmits<{ more: [] }>();
</script>

<template>
  <UiFlash v-if="list.failed" tone="danger">{{ t("ui.couldNotLoadMore") }}</UiFlash>
  <!-- As long as it gets is how the list works, not something that went wrong. -->
  <p v-if="list.capped" class="list-foot__note" :data-testid="`${name}-capped`">
    {{ t(undated ? "ui.listCappedUndated" : "ui.listCapped", { count: formatCount(LIST_LIMIT) }) }}
  </p>
  <UiLoadMore
    :name="name"
    :shown="list.shown"
    :total="list.total"
    :has-more="list.hasMore"
    :loading="list.loading"
    @more="emit('more')"
  />
</template>

<style scoped>
.list-foot__note {
  margin: 0;
  padding: var(--space-2) var(--space-2) 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
