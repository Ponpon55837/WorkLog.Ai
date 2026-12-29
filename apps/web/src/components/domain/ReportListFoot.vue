<script setup lang="ts" generic="Item">
import type { ReportList } from "../../composables/useReportLists";
import UiFlash from "../ui/UiFlash.vue";
import UiLoadMore from "../ui/UiLoadMore.vue";

/** Under a list of a report: nothing when its first page held all of it. `shown`: of a list whose rows are not its items. */
defineProps<{ name: string; list: ReportList<Item>; shown?: number }>();
</script>

<template>
  <UiFlash v-if="list.error" tone="danger">{{ list.error }}</UiFlash>
  <UiLoadMore
    v-if="list.paged"
    :name="name"
    :shown="shown ?? list.items.length"
    :total="list.total"
    :has-more="list.hasMore"
    :loading="list.loading"
    @more="list.loadMore()"
  />
</template>
