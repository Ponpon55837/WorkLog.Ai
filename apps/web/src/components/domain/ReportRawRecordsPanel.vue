<script setup lang="ts">
import { useTemplateRef } from "vue";
import type { WorkSessionRecord } from "@work-intelligence/core";
import GrowingListFoot from "./GrowingListFoot.vue";
import SessionRow from "./SessionRow.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import { useFirstNewRow } from "../../composables/useFirstNewRow";
import type { ListFoot } from "../../composables/useGrowingList";
import { revealRow } from "../../utils/reveal-row";
import { nothingListed } from "../../utils/nothing-listed";
import { t } from "../../i18n";

const { items, loading, loaded, error, foot } = defineProps<{
  items: WorkSessionRecord[];
  loading: boolean;
  loaded: boolean;
  error: string;
  /** What the report covers; its items are the first rows of that. */
  foot: ListFoot;
}>();
const emit = defineEmits<{
  more: [];
  open: [session: WorkSessionRecord, list: readonly WorkSessionRecord[]];
}>();

const newRows = useFirstNewRow(() => items.map((item) => item.id), focusRecord);

const list = useTemplateRef("list");

function focusRecord(id: string): void {
  const row = list.value?.querySelector<HTMLElement>(`[data-session-id="${CSS.escape(id)}"] button`);
  row?.focus({ preventScroll: true });
  revealRow(row);
}

function loadMore(): void {
  newRows.expect();
  emit("more");
}

function openSession(session: WorkSessionRecord): void {
  emit("open", session, items);
}
</script>

<template>
  <section id="report-panel-raw" class="reports__panel" role="tabpanel" aria-labelledby="report-tab-raw">
    <UiFlash v-if="error" tone="danger">{{ error }}</UiFlash>
    <UiSkeleton v-if="loading && items.length === 0" />
    <p v-else-if="nothingListed({ rows: items.length, read: loaded, error })" class="reports__muted">
      {{ t("reports.noRawSessionsInThis") }}
    </p>
    <div v-else-if="items.length > 0" ref="list" role="list" :aria-label="t('reports.rawReportRecordsList')">
      <div v-for="item in items" :key="item.id" role="listitem">
        <SessionRow :session="item" aside="agent" @open="openSession" />
      </div>
    </div>
    <GrowingListFoot v-if="items.length > 0" name="raw-records" :list="foot" undated @more="loadMore" />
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
