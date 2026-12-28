<script setup lang="ts">
import type { PageInfo, WorkSessionRecord } from "@work-intelligence/core";
import type { ListPageSize } from "../../utils/labels";
import SessionRow from "./SessionRow.vue";
import UiPagination from "../ui/UiPagination.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { t } from "../../i18n";

const { items, loading, pageInfo } = defineProps<{
  items: WorkSessionRecord[];
  /** What the report covers; its items are one page of that. */
  loading: boolean;
  pageInfo: PageInfo;
}>();
const emit = defineEmits<{
  page: [page: number];
  open: [session: WorkSessionRecord, list: readonly WorkSessionRecord[]];
}>();
const pageSize = defineModel<ListPageSize>("pageSize", { required: true });
function openSession(session: WorkSessionRecord): void {
  emit("open", session, items);
}
</script>

<template>
  <section id="report-panel-raw" class="reports__panel" role="tabpanel" aria-labelledby="report-tab-raw">
    <UiSkeleton v-if="loading && items.length === 0" />
    <p v-else-if="items.length === 0" class="reports__muted">{{ t("reports.noRawSessionsInThis") }}</p>
    <div v-else role="list" :aria-label="t('reports.rawReportRecordsList')">
      <div v-for="item in items" :key="item.id" role="listitem">
        <SessionRow :session="item" aside="agent" @open="openSession" />
      </div>
    </div>
    <UiPagination
      v-model:page-size="pageSize"
      :page-info="pageInfo"
      :size-label="t('reports.rawReportRecordsPerPage')"
      @page="emit('page', $event)"
    />
  </section>
</template>

<style scoped>
/* Rows start where the text does; the hover background reaches a little past it. */
.reports__panel :deep(.ui-box-row) {
  margin-inline: calc(-1 * var(--space-2));
  padding-inline: var(--space-2);
  border-radius: var(--radius);
}

.reports__muted {
  margin: 0;
  color: var(--fg-muted);
  font-size: var(--text-sm);
}
</style>
