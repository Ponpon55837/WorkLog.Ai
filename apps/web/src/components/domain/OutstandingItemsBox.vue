<script setup lang="ts">
import UiSelect from "../ui/UiSelect.vue";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhCheck, PhProhibit, PhArrowCounterClockwise, PhSquare } from "@phosphor-icons/vue";
import type { OutstandingItem, OutstandingItemStatus, PageInfo } from "@work-intelligence/core";
import Workbench from "../layout/Workbench.vue";
import PageHeader from "../layout/PageHeader.vue";
import OutstandingCleanupPanel from "./OutstandingCleanupPanel.vue";
import OutstandingReader from "./OutstandingReader.vue";
import ProjectFilterSelect from "./ProjectFilterSelect.vue";
import StatusLabel from "./StatusLabel.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiButton from "../ui/UiButton.vue";
import UiCheckbox from "../ui/UiCheckbox.vue";
import UiDateRangeMenu from "../ui/UiDateRangeMenu.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFilterChips from "../ui/UiFilterChips.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiPagination from "../ui/UiPagination.vue";
import UiSelectionBar from "../ui/UiSelectionBar.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import VirtualList from "../VirtualList.vue";
import type { FilterChip } from "../ui/types";
import { watchKeyHints } from "../../composables/useShellKeys";
import { useFocusRestore } from "../../composables/useFocusRestore";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useProjectChip } from "../../composables/useProjectChip";
import { useRowSelection } from "../../composables/useRowSelection";
import { useToast } from "../../composables/useToast";
import { useOutstandingItemsStore, type OutstandingClosedFilter } from "../../stores/outstanding-items";
import { useSessionsStore } from "../../stores/sessions";
import { useTodayStore } from "../../stores/today";
import { errorMessage, formatDate, formatDateRangeText, formatDay, localDate } from "../../utils/format";
import { outstandingItemStatusLabels, type ListPageSize } from "../../utils/labels";
import { outstandingItemStatusVisual } from "../../utils/status";
import { filterChip } from "../../utils/filter-chips";
import { t } from "../../i18n";

const props = defineProps<{
  items: OutstandingItem[];
  pageInfo: PageInfo;
  loading: boolean;
  loaded: boolean;
  error: string;
}>();
const emit = defineEmits<{ retry: []; openSession: [sessionId: string]; showSessions: [] }>();
const projectId = defineModel<string>("projectId", { required: true });
const status = defineModel<OutstandingItemStatus>("status", { required: true });
const page = defineModel<number>("page", { required: true });
const pageSize = defineModel<ListPageSize>("pageSize", { required: true });
const from = defineModel<string>("from", { required: true });
const to = defineModel<string>("to", { required: true });
const closedFilter = defineModel<OutstandingClosedFilter>("closedFilter", { required: true });

const outstandingItemsStore = useOutstandingItemsStore();
const { showToast } = useToast();
const narrow = useMediaQuery("(max-width: 639px)");
// Below this the workbench shows one column, and the list keeps it.
const wide = useMediaQuery("(min-width: 768px)");
const { selectedDetail } = storeToRefs(useSessionsStore());
const { today } = storeToRefs(useTodayStore());
const { selectedIds, allSelected, clearSelection, selectItem, dropFromSelection } = useRowSelection(
  () => props.items.filter((item) => item.status === "pending").map((item) => item.id),
  { onClear: resetSelectionScope },
);
const { boxRef, listRef, restoreFocus, settleFocus } = useFocusRestore({
  rowIdAttribute: "data-item-id",
  actionSelector: ".outstanding-items__actions button",
});

const projectChip = useProjectChip(projectId);

watchKeyHints(() => (wide.value && props.items.length > 0 ? ["step", "read"] : []));

const changingItemIds = ref<string[]>([]);
const readingId = ref("");
// Where the item being read stood, so the one that takes its place is read next.
const readingAt = ref(0);
const selectedAcrossPages = ref(false);
const selectingAll = ref(false);
const batchBusy = ref(false);
let selectionEpoch = 0;
let selectAbort: AbortController | undefined;

const reading = computed<OutstandingItem | undefined>(
  () =>
    props.items.find((item) => item.id === readingId.value) ??
    props.items[Math.min(readingAt.value, props.items.length - 1)],
);
// Another list only when the person asks for one; a re-read of this one keeps its scroll position.
const listKey = computed(() =>
  JSON.stringify([projectId.value, status.value, closedFilter.value, from.value, to.value, page.value, pageSize.value]),
);
const readingIndex = computed(() => props.items.findIndex((item) => item.id === reading.value?.id));
const canSelectAllMatching = computed(
  () => allSelected.value && !selectedAcrossPages.value && props.pageInfo.total > selectedIds.value.length,
);
const selectionSummary = computed(() => {
  const count = selectedIds.value.length;
  if (selectedAcrossPages.value && count === props.pageInfo.total) return t("outstanding.selectedAll", { count });
  if (allSelected.value && !selectedAcrossPages.value) return t("outstanding.selectedPage", { count });
  return t("outstanding.selectedCount", { count });
});
const selectionBusy = computed(() => batchBusy.value || selectingAll.value || changingItemIds.value.length > 0);
const dateRange = computed({
  get: () => ({ from: from.value, to: to.value }),
  set: (range) => {
    from.value = range.from;
    to.value = range.to;
  },
});

const statusOptions = (Object.keys(outstandingItemStatusLabels) as OutstandingItemStatus[]).map((value) => ({
  value,
  label: outstandingItemStatusLabels[value],
  icon: outstandingItemStatusVisual[value].icon,
  tone: outstandingItemStatusVisual[value].tone,
}));
const closedFilterOptions = computed(() => [
  { value: "all", label: t("outstanding.closedFilterAll") },
  { value: "hide_source_session", label: t("outstanding.closedFilterHideSource") },
]);
const emptyTitle = computed(() =>
  status.value === "pending"
    ? t("outstanding.noPendingOpenItems")
    : t("outstanding.noItemsRightNow", { value: outstandingItemStatusLabels[status.value] }),
);
const hasFilters = computed(
  () =>
    projectId.value !== "" ||
    status.value !== "pending" ||
    closedFilter.value !== "all" ||
    Boolean(from.value || to.value),
);
const filterChips = computed(() => {
  const chips: FilterChip[] = [];
  if (projectChip.value) chips.push(projectChip.value);
  if (status.value !== "pending") {
    chips.push(filterChip("status", t("common.status"), outstandingItemStatusLabels[status.value]));
  }
  if (status.value !== "pending" && closedFilter.value !== "all") {
    const closed = closedFilterOptions.value.find((option) => option.value === closedFilter.value);
    chips.push(filterChip("closed", t("outstanding.closedFilterLabel"), closed?.label ?? closedFilter.value));
  }
  if (from.value || to.value) {
    chips.push(filterChip("date", t("outstanding.sourceSessionDate"), formatDateRangeText(dateRange.value)));
  }
  return chips;
});

function removeFilter(key: string): void {
  if (key === "project") projectId.value = "";
  else if (key === "status") status.value = "pending";
  else if (key === "closed") closedFilter.value = "all";
  else dateRange.value = { from: "", to: "" };
}

function clearFilters(): void {
  projectId.value = "";
  status.value = "pending";
  from.value = "";
  to.value = "";
  closedFilter.value = "all";
  page.value = 1;
}

function resetSelectionScope(): void {
  selectionEpoch += 1;
  selectAbort?.abort();
  selectedAcrossPages.value = false;
}

async function undoStatus(
  itemIds: string[],
  applied: OutstandingItemStatus,
  previous: OutstandingItemStatus,
): Promise<void> {
  const result = await outstandingItemsStore.batchUpdateStatusInChunks({
    itemIds,
    status: previous,
    expectedStatus: applied,
  });
  const updated = result.updatedItemIds.length;
  const skipped = result.skippedItemIds.length;
  if (skipped > 0) showToast(t("outstanding.undoneAndSkipped", { updated, skipped }), "default");
  else if (updated > 0) showToast(t("outstanding.undone", { count: updated }), "success");
  if (result.failure) showToast(errorMessage(result.failure, t("outstanding.couldNotUndoRefreshAnd")), "danger");
  await restoreFocus();
}

async function updateItemStatus(item: OutstandingItem, nextStatus: OutstandingItemStatus): Promise<void> {
  if (changingItemIds.value.includes(item.id)) return;
  const previous = item.status;
  const nextItemId = props.items[props.items.findIndex((candidate) => candidate.id === item.id) + 1]?.id;
  changingItemIds.value = [...changingItemIds.value, item.id];
  try {
    // The batch endpoint is the one that checks the status the row was showing.
    const result = await outstandingItemsStore.batchUpdateStatusInChunks({
      itemIds: [item.id],
      status: nextStatus,
      expectedStatus: previous,
    });
    if (result.failure) {
      showToast(errorMessage(result.failure, t("outstanding.couldNotUpdateTheOpenItemPleaseTry")), "danger");
      return;
    }
    dropFromSelection([item.id]);
    if (result.skippedItemIds.length > 0) {
      showToast(t("outstanding.itemNoLongerPending"), "default");
    } else {
      const message =
        nextStatus === "pending"
          ? t("outstanding.openItemReopened")
          : nextStatus === "completed"
            ? t("outstanding.markedAsDone")
            : t("outstanding.markedAsNoLongerNeeded");
      // Undoing a reopen would record the user as the closer, so only a user's own close can be put back.
      const undoable = nextStatus !== "pending" || item.closedBy === "user";
      showToast(
        message,
        "success",
        undoable ? { label: t("common.undo"), run: () => undoStatus([item.id], nextStatus, previous) } : undefined,
      );
    }
    await restoreFocus(nextItemId);
  } finally {
    changingItemIds.value = changingItemIds.value.filter((id) => id !== item.id);
  }
}

async function updateBatch(nextStatus: "completed" | "not_needed"): Promise<void> {
  if (selectionBusy.value || status.value !== "pending" || selectedIds.value.length === 0) return;
  const itemIds = [...selectedIds.value];
  batchBusy.value = true;
  try {
    const result = await outstandingItemsStore.batchUpdateStatusInChunks({
      itemIds,
      status: nextStatus,
      expectedStatus: "pending",
    });
    dropFromSelection([...result.updatedItemIds, ...result.skippedItemIds]);
    const { updatedItemIds } = result;
    const undo = updatedItemIds.length
      ? { label: t("common.undo"), run: () => undoStatus(updatedItemIds, nextStatus, "pending") }
      : undefined;
    if (result.failure) {
      const reason = errorMessage(result.failure, t("outstanding.couldNotUpdateTheOpen"));
      showToast(
        t("outstanding.partiallyUpdated", { updated: updatedItemIds.length, total: itemIds.length, reason }),
        "danger",
        undo,
      );
    } else if (result.skippedItemIds.length > 0) {
      const counts = { updated: updatedItemIds.length, skipped: result.skippedItemIds.length };
      showToast(t("outstanding.updatedAndSkipped", counts), "default", undo);
    } else {
      showToast(t("outstanding.updatedOpenItems", { length: updatedItemIds.length }), "success", undo);
    }
    await restoreFocus();
  } finally {
    batchBusy.value = false;
  }
}

async function selectAllMatching(): Promise<void> {
  if (selectingAll.value) return;
  const epoch = selectionEpoch;
  selectAbort = new AbortController();
  selectingAll.value = true;
  try {
    const ids = await outstandingItemsStore.listAllPendingIds(selectAbort.signal);
    if (epoch !== selectionEpoch) return;
    selectedIds.value = ids;
    selectedAcrossPages.value = true;
  } catch (error) {
    if (epoch === selectionEpoch) showToast(errorMessage(error, t("outstanding.couldNotLoadOpenItems")), "danger");
  } finally {
    selectingAll.value = false;
  }
}

function closedByLabel(item: OutstandingItem): string | undefined {
  if (item.status === "pending") return undefined;
  if (item.closedBy === "later_session") return t("outstanding.closedByLaterSession");
  if (item.closedBy === "source_session" && item.status === "not_needed") return t("outstanding.closedBySourceSession");
  return undefined;
}

function isChanging(item: OutstandingItem): boolean {
  return batchBusy.value || changingItemIds.value.includes(item.id);
}

function step(offset: number): void {
  const next = props.items[readingIndex.value + offset];
  if (next) readingId.value = next.id;
}

function onKeydown(event: KeyboardEvent): void {
  // With a Session open beside the list, J and K are the panel's.
  if (!wide.value || selectedDetail.value || event.metaKey || event.ctrlKey || event.altKey) return;
  if ((event.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable='true'], [role=dialog]"))
    return;
  if (event.key === "j") step(1);
  else if (event.key === "k") step(-1);
}

watch([projectId, status, from, to, closedFilter], clearSelection);
watch(
  [() => reading.value?.id, readingIndex],
  ([id, index]) => {
    if (!id) return;
    readingId.value = id;
    readingAt.value = index;
  },
  { immediate: true },
);

watch(() => props.items, settleFocus, { flush: "post" });

watch([page, pageSize], () => {
  if (!selectedAcrossPages.value) clearSelection();
});

watch(
  () => props.items,
  (items) => {
    const visibleIds = new Set(items.map((item) => item.id));
    const pendingIds = new Set(items.filter((item) => item.status === "pending").map((item) => item.id));
    // A same-page SSE refresh keeps eligible selections instead of undoing a user's click. Across pages, ids that are
    // not on screen cannot be checked, so only the visible ones that stopped being pending are dropped.
    selectedIds.value = selectedIds.value.filter((id) =>
      selectedAcrossPages.value ? pendingIds.has(id) || !visibleIds.has(id) : pendingIds.has(id),
    );
    if (selectedAcrossPages.value && selectedIds.value.length === 0) clearSelection();
  },
);

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  selectAbort?.abort();
});
</script>

<template>
  <Workbench ref="boxRef" data-testid="outstanding-items-box" :fullable="Boolean(reading)">
    <template #head>
      <PageHeader>
        <template #actions><ProjectFilterSelect v-model="projectId" scope="all" /></template>
      </PageHeader>
      <slot name="tabs" />
      <div class="outstanding-items__filters">
        <UiSelect
          v-model="status"
          :label="t('common.status')"
          default-value="pending"
          :options="statusOptions"
          size="sm"
        />
        <UiSelect
          v-if="status === 'not_needed'"
          v-model="closedFilter"
          :label="t('outstanding.closedFilterLabel')"
          default-value="all"
          :options="closedFilterOptions"
          size="sm"
        />
        <UiDateRangeMenu v-model="dateRange" variant="button" icon-only :label="t('outstanding.sourceSessionDate')" />
        <OutstandingCleanupPanel @open-session="emit('openSession', $event)" />
      </div>
      <UiFilterChips :chips="filterChips" clearable @remove="removeFilter" @clear="clearFilters" />

      <UiSelectionBar
        v-if="status === 'pending' && items.length > 0"
        v-model="allSelected"
        :label="t('outstanding.selectAllOpenItemsOn')"
        :select-text="t('outstanding.selectPage')"
        :group-label="t('outstanding.bulkActions')"
        :summary="selectionSummary"
        :count="selectedIds.length"
        :indeterminate="selectedIds.length > 0 && !allSelected"
        :disabled="selectionBusy"
        toolbar-testid="outstanding-batch-toolbar"
        summary-testid="outstanding-selection-summary"
      >
        <UiButton
          v-if="canSelectAllMatching"
          variant="link"
          size="sm"
          :loading="selectingAll"
          :disabled="selectionBusy"
          @click="selectAllMatching"
          >{{ t("outstanding.selectAllMatching", { count: pageInfo.total }) }}</UiButton
        >
        <UiButton variant="link" size="sm" :disabled="selectionBusy" @click="clearSelection">{{
          t("outstanding.clearSelection")
        }}</UiButton>
        <UiButton size="sm" :disabled="selectionBusy" @click="updateBatch('completed')">{{
          t("outstanding.markDone")
        }}</UiButton>
        <UiButton size="sm" :disabled="selectionBusy" @click="updateBatch('not_needed')">{{
          t("outstanding.markNotNeeded")
        }}</UiButton>
      </UiSelectionBar>
    </template>

    <section id="sessions-panel-outstanding" role="tabpanel" aria-labelledby="sessions-tab-outstanding">
      <UiFlash v-if="error" tone="danger" data-testid="outstanding-items-error">
        {{ error }}
        <template #actions
          ><UiButton size="sm" @click="emit('retry')">{{ t("common.retry") }}</UiButton></template
        >
      </UiFlash>
      <UiSkeleton
        v-if="loading && !loaded"
        :count="4"
        :label="t('outstanding.loadingOpenItems')"
        data-testid="outstanding-items-loading"
      />
      <UiEmptyState
        v-else-if="loaded && !error && items.length === 0"
        :icon="PhSquare"
        :title="emptyTitle"
        :description="t('outstanding.nextstepsReportedByCompletedSessions')"
        data-testid="outstanding-items-empty"
      >
        <template #action>
          <UiButton v-if="hasFilters" @click="clearFilters">{{ t("common.clearFilters") }}</UiButton>
          <UiButton v-else @click="emit('showSessions')">{{ t("outstanding.backToWorkHistory") }}</UiButton>
        </template>
      </UiEmptyState>
      <VirtualList
        v-else-if="!error && items.length > 0"
        ref="listRef"
        :items="items"
        :item-key="(item) => item.id"
        :enabled="wide"
        :reset-key="listKey"
        max-height="100%"
        :label="t('outstanding.openItemsList')"
      >
        <template #default="{ item }">
          <UiBoxRow
            class="outstanding-items__row"
            data-testid="outstanding-item"
            :data-item-id="item.id"
            :clickable="wide"
            :selected="wide && item.id === reading?.id"
            @select="readingId = item.id"
          >
            <template #leading>
              <UiCheckbox
                :model-value="selectedIds.includes(item.id)"
                :label="t('outstanding.selectOpenItem', { text: item.text })"
                :disabled="item.status !== 'pending' || isChanging(item) || selectionBusy"
                @update:model-value="selectItem(item.id, $event)"
              />
            </template>
            <template #title
              ><span :title="item.text">{{ item.text }}</span></template
            >
            <template #labels>
              <StatusLabel v-if="item.status !== 'pending'" :status="outstandingItemStatusVisual[item.status]" />
              <UiLabel v-if="closedByLabel(item)" data-testid="outstanding-item-closed-by">{{
                closedByLabel(item)
              }}</UiLabel>
            </template>
            <template #meta>
              <span class="outstanding-items__project" :title="item.projectName">{{ item.projectName }}</span>
              ·
              <!-- This action opens the source Session panel while preserving the current filters. -->
              <UiButton
                variant="link"
                truncate
                class="outstanding-items__source"
                :title="item.sourceSessionTitle"
                :aria-label="t('outstanding.openSourceSession', { sourceSessionTitle: item.sourceSessionTitle })"
                @click="emit('openSession', item.sourceSessionId)"
              >
                {{ item.sourceSessionTitle }}
              </UiButton>
            </template>
            <template #trailing>
              <time
                class="outstanding-items__date"
                :datetime="item.sourceSessionCompletedAt"
                :title="formatDate(item.sourceSessionCompletedAt)"
                >{{ formatDay(item.sourceSessionCompletedAt, localDate(today)) }}</time
              >
              <div class="outstanding-items__actions">
                <template v-if="item.status === 'pending'">
                  <UiButton
                    size="sm"
                    :icon="PhCheck"
                    :icon-only="!narrow"
                    :label="t('outstanding.markDoneAction')"
                    :aria-label="t('outstanding.markDoneItem', { text: item.text })"
                    :loading="isChanging(item)"
                    :disabled="isChanging(item)"
                    @click="updateItemStatus(item, 'completed')"
                  />
                  <UiButton
                    size="sm"
                    :icon="PhProhibit"
                    :icon-only="!narrow"
                    :label="t('outstanding.markNotNeededAction')"
                    :aria-label="t('outstanding.markNotNeededItem', { text: item.text })"
                    :loading="isChanging(item)"
                    :disabled="isChanging(item)"
                    @click="updateItemStatus(item, 'not_needed')"
                  />
                </template>
                <UiButton
                  v-else
                  size="sm"
                  :icon="PhArrowCounterClockwise"
                  :icon-only="!narrow"
                  :label="t('outstanding.reopen')"
                  :aria-label="t('outstanding.reopenItem', { text: item.text })"
                  :loading="isChanging(item)"
                  :disabled="isChanging(item)"
                  @click="updateItemStatus(item, 'pending')"
                />
              </div>
            </template>
          </UiBoxRow>
        </template>
      </VirtualList>
    </section>

    <template v-if="loaded && pageInfo.total > 0" #foot>
      <UiPagination
        v-model:page-size="pageSize"
        :page-info="pageInfo"
        compact
        :size-label="t('outstanding.openItemsPerPage')"
        @page="page = $event"
      />
    </template>

    <template v-if="reading && !error" #reader>
      <OutstandingReader
        :item="reading"
        :closed-by="closedByLabel(reading)"
        :position="{ index: readingIndex, count: items.length, from: pageInfo.from, total: pageInfo.total }"
        :changing="isChanging(reading) || selectionBusy"
        @update="updateItemStatus(reading, $event)"
        @open-session="emit('openSession', $event)"
        @step="step"
      />
    </template>
  </Workbench>
</template>

<style scoped>
.outstanding-items__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

section {
  height: 100%;
}

section :deep(.ui-box-row) {
  border-top: 0;
  border-radius: var(--radius);
}

/* The checkbox sits above the row's stretched link. */
.outstanding-items__row :deep(.ui-box-row__leading) {
  position: relative;
  z-index: 1;
}

/* The list column is narrow: the project select stays on the title's line. */
.workbench__head :deep(.page-header__copy) {
  flex-basis: 0;
}

.workbench__head :deep(.ui-filter-chips) {
  padding: var(--space-2) 0 0;
  border-bottom: 0;
}

.outstanding-items__row {
  align-items: center;
  padding-block: var(--space-2);
}

.outstanding-items__row :deep(.ui-box-row__leading) {
  padding-top: 0;
}

.outstanding-items__row :deep(.ui-box-row__text) {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.outstanding-items__source {
  position: relative;
  z-index: 1;
  max-width: min(32rem, 55vw);
  vertical-align: bottom;
}

.outstanding-items__date {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}

.outstanding-items__actions {
  display: flex;
  gap: var(--space-1);
}

/* With a mouse the two buttons appear on the row in use, over its date; they stay in the Tab order either way. */
@media (hover: hover) and (min-width: 640px) {
  .outstanding-items__row :deep(.ui-box-row__trailing) {
    position: relative;
  }

  .outstanding-items__actions {
    position: absolute;
    top: 50%;
    right: 0;
    z-index: 1;
    transform: translateY(-50%);
    border-radius: var(--radius);
    background: var(--bg-surface);
    opacity: 0;
  }

  .outstanding-items__row:is(:hover, :focus-within) .outstanding-items__actions {
    opacity: 1;
  }

  .outstanding-items__row:is(:hover, :focus-within) .outstanding-items__date {
    visibility: hidden;
  }
}

/* Beside the reader, which shows the whole item, a row is one line of text over one line of where it came from. */
@media (min-width: 768px) {
  .outstanding-items__row :deep(.ui-box-row__link) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .outstanding-items__row :deep(.ui-box-row__meta) {
    display: flex;
    gap: var(--space-1);
  }

  .outstanding-items__project {
    flex: none;
    overflow: hidden;
    max-width: 45%;
    text-overflow: ellipsis;
  }

  .outstanding-items__source {
    min-width: 0;
  }
}

@media (max-width: 639px) {
  .outstanding-items__row {
    flex-wrap: wrap;
  }

  .outstanding-items__row :deep(.ui-box-row__meta) {
    white-space: normal;
  }

  .outstanding-items__row :deep(.ui-box-row__trailing) {
    flex-basis: 100%;
    justify-content: flex-end;
  }
}
</style>
