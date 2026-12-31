<script setup lang="ts">
import UiSelect from "../ui/UiSelect.vue";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { PhClockCounterClockwise, PhListChecks, PhMagnifyingGlass, PhSquare } from "@phosphor-icons/vue";
import type { OutstandingItemStatus, ShownOutstandingItem } from "@work-intelligence/core";
import Workbench from "../layout/Workbench.vue";
import PageHeader from "../layout/PageHeader.vue";
import ChangedItemsNotice from "./ChangedItemsNotice.vue";
import GrowingListFoot from "./GrowingListFoot.vue";
import OutstandingCleanupPanel from "./OutstandingCleanupPanel.vue";
import OutstandingReader from "./OutstandingReader.vue";
import ProjectFilterSelect from "./ProjectFilterSelect.vue";
import UiBoxRow from "../ui/UiBoxRow.vue";
import UiButton from "../ui/UiButton.vue";
import UiCheckbox from "../ui/UiCheckbox.vue";
import UiDateRangeMenu from "../ui/UiDateRangeMenu.vue";
import UiEmptyState from "../ui/UiEmptyState.vue";
import UiFilterChips from "../ui/UiFilterChips.vue";
import UiFlash from "../ui/UiFlash.vue";
import UiIconButton from "../ui/UiIconButton.vue";
import UiLabel from "../ui/UiLabel.vue";
import UiSelectionBar from "../ui/UiSelectionBar.vue";
import UiSkeleton from "../ui/UiSkeleton.vue";
import UiTextInput from "../ui/UiTextInput.vue";
import VirtualList from "../VirtualList.vue";
import type { FilterChip } from "../ui/types";
import { watchKeyHints } from "../../composables/useShellKeys";
import { useFirstNewRow } from "../../composables/useFirstNewRow";
import { useFocusRestore } from "../../composables/useFocusRestore";
import type { ListFoot } from "../../composables/useGrowingList";
import { useMediaQuery } from "../../composables/useMediaQuery";
import { useProjectChip } from "../../composables/useProjectChip";
import { useRowSelection } from "../../composables/useRowSelection";
import { useToast } from "../../composables/useToast";
import {
  useOutstandingItemsStore,
  type OutstandingClosedFilter,
  type OutstandingItemTarget,
} from "../../stores/outstanding-items";
import { useSessionsStore } from "../../stores/sessions";
import { errorMessage, formatCount, formatDateRangeText, formatDayTime, formatShortDate } from "../../utils/format";
import { outstandingItemStatusLabels } from "../../utils/labels";
import { outstandingItemStatusVisual } from "../../utils/status";
import { listTotalText } from "../../utils/list-position";
import { withGone } from "../../utils/outstanding-message";
import { filterChip } from "../../utils/filter-chips";
import { useProjectsStore } from "../../stores/projects";
import { t } from "../../i18n";

const props = defineProps<{
  items: ShownOutstandingItem[];
  /** Names the list and what narrows it: another one starts at its top, and with its first item in the reader. */
  listId: string;
  foot: ListFoot;
  /** What the listed items were searched for; the box may hold more, still being typed. */
  searched: string;
  loading: boolean;
  loaded: boolean;
  error: string;
}>();
const emit = defineEmits<{ retry: []; more: []; searchNow: []; openSession: [sessionId: string]; showSessions: [] }>();
const projectId = defineModel<string>("projectId", { required: true });
const status = defineModel<OutstandingItemStatus>("status", { required: true });
const from = defineModel<string>("from", { required: true });
const to = defineModel<string>("to", { required: true });
const closedFilter = defineModel<OutstandingClosedFilter>("closedFilter", { required: true });
const search = defineModel<string>("search", { required: true });

const outstandingItemsStore = useOutstandingItemsStore();
const { showToast } = useToast();
// Below this the workbench shows one column: the list, or the item opened from it.
const wide = useMediaQuery("(min-width: 768px)");
const projectsStore = useProjectsStore();
const { selectedDetail, refusal } = storeToRefs(useSessionsStore());
const { selectedIds, allSelected, clearSelection, selectItem, dropFromSelection } = useRowSelection(
  () => props.items.filter((item) => item.status === "pending").map((item) => item.id),
  { onClear: resetSelectionScope },
);
const { boxRef, listRef, restoreFocus, settleFocus } = useFocusRestore({
  rowIdAttribute: "data-item-id",
  actionSelector: ".ui-box-row__link",
});

const projectChip = useProjectChip(projectId);
const newRows = useFirstNewRow(() => props.items.map((item) => item.id), focusRow);

watchKeyHints(() => (wide.value && props.items.length > 0 ? ["step", "read"] : []));

const changingItemIds = ref<string[]>([]);
const readingId = ref("");
// The checkboxes and the bulk actions are there only while someone is selecting.
const picking = ref(false);
// On a phone the reader covers the list, so it waits for a tap.
const opened = ref(false);
// Where the item being read stood, so the one that takes its place is read next.
const readingAt = ref(0);
/** Every matching item was selected, those not listed yet among them. */
const selectedBeyondList = ref(false);
/** What that selection was read as; an item the list shows goes by what the list shows. */
const matching = ref<OutstandingItemTarget[]>([]);
/** The items the last write left alone, somebody having changed them. */
const changedItems = ref<ShownOutstandingItem[]>([]);
const selectingAll = ref(false);
const batchBusy = ref(false);
let selectionEpoch = 0;
let selectAbort: AbortController | undefined;

const reading = computed<ShownOutstandingItem | undefined>(
  () =>
    props.items.find((item) => item.id === readingId.value) ??
    props.items[Math.min(readingAt.value, props.items.length - 1)],
);
const readingIndex = computed(() => props.items.findIndex((item) => item.id === reading.value?.id));
const canSelectAllMatching = computed(
  () => allSelected.value && !selectedBeyondList.value && (props.foot.total ?? 0) > selectedIds.value.length,
);
const selectionSummary = computed(() => {
  const count = selectedIds.value.length;
  if (selectedBeyondList.value && count === (props.foot.total ?? 0))
    return t("outstanding.selectedAll", { count: formatCount(count) });
  if (allSelected.value && !selectedBeyondList.value)
    return t("outstanding.selectedPage", { count: formatCount(count) });
  return t("outstanding.selectedCount", { count: formatCount(count) });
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
  props.searched
    ? t("outstanding.noItemsMatchSearch")
    : status.value === "pending"
      ? t("outstanding.noPendingOpenItems")
      : t("outstanding.noItemsRightNow", { value: outstandingItemStatusLabels[status.value] }),
);
const hasFilters = computed(
  () =>
    search.value !== "" ||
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
  search.value = "";
}

function resetSelectionScope(): void {
  selectionEpoch += 1;
  selectAbort?.abort();
  selectedBeyondList.value = false;
  matching.value = [];
}

async function undoStatus(
  items: OutstandingItemTarget[],
  applied: OutstandingItemStatus,
  previous: OutstandingItemStatus,
): Promise<void> {
  const result = await outstandingItemsStore.batchUpdateStatusInChunks({
    items,
    status: previous,
    expectedStatus: applied,
  });
  changedItems.value = result.changedItems;
  const updated = result.updated.length;
  const skipped = result.skippedItemIds.length;
  if (skipped > 0) showToast(withGone(t("outstanding.undoneAndSkipped", { updated, skipped }), result.gone), "default");
  else if (updated > 0) showToast(t("outstanding.undone", { count: updated }), "success");
  if (result.failure) showToast(errorMessage(result.failure, t("outstanding.couldNotUndoRefreshAnd")), "danger");
  await restoreFocus();
}

async function updateItemStatus(item: ShownOutstandingItem, nextStatus: OutstandingItemStatus): Promise<void> {
  if (changingItemIds.value.includes(item.id)) return;
  const previous = item.status;
  const nextItemId = props.items[props.items.findIndex((candidate) => candidate.id === item.id) + 1]?.id;
  changingItemIds.value = [...changingItemIds.value, item.id];
  try {
    const result = await outstandingItemsStore.batchUpdateStatusInChunks({
      items: [item],
      status: nextStatus,
      expectedStatus: previous,
    });
    if (result.failure) {
      showToast(errorMessage(result.failure, t("outstanding.couldNotUpdateTheOpenItemPleaseTry")), "danger");
      return;
    }
    dropFromSelection([item.id]);
    if (result.skippedItemIds.length > 0) {
      showToast(t(result.gone ? "outstanding.itemGone" : "outstanding.itemNoLongerPending"), "default");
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
        undoable ? { label: t("common.undo"), run: () => undoStatus(result.updated, nextStatus, previous) } : undefined,
      );
    }
    await restoreFocus(nextItemId);
  } finally {
    changingItemIds.value = changingItemIds.value.filter((id) => id !== item.id);
  }
}

async function updateBatch(nextStatus: "completed" | "not_needed"): Promise<void> {
  if (selectionBusy.value || status.value !== "pending" || selectedIds.value.length === 0) return;
  const shown = new Map([...matching.value, ...props.items].map((item) => [item.id, item]));
  const items = selectedIds.value.flatMap((id) => shown.get(id) ?? []);
  batchBusy.value = true;
  try {
    const result = await outstandingItemsStore.batchUpdateStatusInChunks({
      items,
      status: nextStatus,
      expectedStatus: "pending",
    });
    const { updated } = result;
    dropFromSelection([...updated.map(({ id }) => id), ...result.skippedItemIds]);
    changedItems.value = result.changedItems;
    const undo = updated.length
      ? { label: t("common.undo"), run: () => undoStatus(updated, nextStatus, "pending") }
      : undefined;
    if (result.failure) {
      const reason = errorMessage(result.failure, t("outstanding.couldNotUpdateTheOpen"));
      showToast(
        t("outstanding.partiallyUpdated", { updated: updated.length, total: items.length, reason }),
        "danger",
        undo,
      );
    } else if (result.skippedItemIds.length > 0) {
      const counts = { updated: updated.length, skipped: result.skippedItemIds.length };
      showToast(withGone(t("outstanding.updatedAndSkipped", counts), result.gone), "default", undo);
    } else {
      showToast(t("outstanding.updatedOpenItems", { length: updated.length }), "success", undo);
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
    const found = await outstandingItemsStore.listAllPending(selectAbort.signal);
    if (epoch !== selectionEpoch) return;
    matching.value = found;
    selectedIds.value = found.map(({ id }) => id);
    selectedBeyondList.value = true;
  } catch (error) {
    if (epoch === selectionEpoch) showToast(errorMessage(error, t("outstanding.couldNotLoadOpenItems")), "danger");
  } finally {
    selectingAll.value = false;
  }
}

function read(item: ShownOutstandingItem): void {
  refusal.value = "";
  readingId.value = item.id;
  opened.value = true;
}

function togglePicking(): void {
  picking.value = !picking.value;
  if (!picking.value) clearSelection();
}

function statusIcon(item: ShownOutstandingItem) {
  return item.status === "pending" ? PhSquare : outstandingItemStatusVisual[item.status].icon;
}

function closedByLabel(item: ShownOutstandingItem): string | undefined {
  if (item.status === "pending") return undefined;
  if (item.closedBy === "later_session") return t("outstanding.closedByLaterSession");
  if (item.closedBy === "source_session" && item.status === "not_needed") return t("outstanding.closedBySourceSession");
  return undefined;
}

function isChanging(item: ShownOutstandingItem): boolean {
  return batchBusy.value || changingItemIds.value.includes(item.id);
}

/** The next item may be one the list has not read yet. */
async function step(offset: number): Promise<void> {
  const from = reading.value?.id;
  const target = readingIndex.value + offset;
  if (target >= props.items.length && props.foot.hasMore) {
    await outstandingItemsStore.loadMore();
    await nextTick();
    if (reading.value?.id !== from) return;
  }
  const next = props.items[target];
  if (next) read(next);
}

function focusRow(id: string): void {
  if (!wide.value) return document.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(id)}"] button`)?.focus();
  void listRef.value?.focusItem(props.items.findIndex((item) => item.id === id));
}

function loadMore(): void {
  newRows.expect();
  emit("more");
}

function onKeydown(event: KeyboardEvent): void {
  // With a Session open beside the list, J and K are the panel's.
  if (!wide.value || selectedDetail.value || event.metaKey || event.ctrlKey || event.altKey) return;
  if ((event.target as HTMLElement | null)?.closest("input, textarea, select, [contenteditable='true'], [role=dialog]"))
    return;
  if (event.key === "j") void step(1);
  else if (event.key === "k") void step(-1);
}

watch([projectId, status, from, to, closedFilter], clearSelection);
watch(status, () => (picking.value = false));
watch(
  () => reading.value,
  (item) => {
    if (!item) opened.value = false;
  },
);
watch(
  [() => reading.value?.id, readingIndex],
  ([id, index]) => {
    if (!id) return;
    readingId.value = id;
    readingAt.value = index;
  },
  { immediate: true },
);

// An item that is in the new list too stays open; without it the reader goes to the first one.
watch(
  () => props.listId,
  () => (readingAt.value = 0),
);
watch(() => props.items, settleFocus, { flush: "post" });

watch(
  () => props.items,
  (items) => {
    const visibleIds = new Set(items.map((item) => item.id));
    const pendingIds = new Set(items.filter((item) => item.status === "pending").map((item) => item.id));
    // An SSE refresh keeps eligible selections instead of undoing a user's click. Ids selected beyond the list cannot be
    // checked, so only the listed ones that stopped being pending are dropped.
    selectedIds.value = selectedIds.value.filter((id) =>
      selectedBeyondList.value ? pendingIds.has(id) || !visibleIds.has(id) : pendingIds.has(id),
    );
    if (selectedBeyondList.value && selectedIds.value.length === 0) clearSelection();
  },
);

onMounted(() => window.addEventListener("keydown", onKeydown));
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  selectAbort?.abort();
});
</script>

<template>
  <Workbench
    side-column
    ref="boxRef"
    data-testid="outstanding-items-box"
    :reading="!wide && opened && Boolean(reading)"
    :fullable="Boolean(reading) && !refusal"
  >
    <template #head>
      <PageHeader one-line>
        <!-- The line is there from the start, so the count does not push the page down as it arrives. -->
        <template #description>{{ loaded && !error ? listTotalText(foot, searched) : "\u00a0" }}</template>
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
        <UiIconButton
          v-if="status === 'pending' && items.length > 0"
          :icon="PhListChecks"
          :label="t('outstanding.selectItems')"
          size="sm"
          :aria-pressed="picking"
          @click="togglePicking"
        />
        <OutstandingCleanupPanel @open-session="emit('openSession', $event)" />
        <form class="outstanding-items__search" role="search" @submit.prevent="emit('searchNow')">
          <UiTextInput
            v-model="search"
            class="outstanding-items__search-input"
            type="search"
            :icon="PhMagnifyingGlass"
            :label="t('outstanding.searchItems')"
            :placeholder="t('outstanding.searchItemsPlaceholder')"
          />
        </form>
      </div>
      <UiFilterChips :chips="filterChips" clearable @remove="removeFilter" @clear="clearFilters" />

      <UiSelectionBar
        v-if="picking && status === 'pending' && items.length > 0"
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
          >{{ t("outstanding.selectAllMatching", { count: formatCount(foot.total ?? 0) }) }}</UiButton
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
      <ChangedItemsNotice :items="changedItems" @dismiss="changedItems = []" />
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
        :list-id="listId"
        :estimate-item-height="64"
        max-height="100%"
        :label="t('outstanding.openItemsList')"
      >
        <template #default="{ item }">
          <UiBoxRow
            class="outstanding-items__row"
            data-testid="outstanding-item"
            :data-item-id="item.id"
            clickable
            :selected="wide && !refusal && item.id === reading?.id"
            @select="read(item)"
          >
            <template #leading>
              <UiCheckbox
                v-if="picking && item.status === 'pending'"
                :model-value="selectedIds.includes(item.id)"
                :label="t('outstanding.selectOpenItem', { text: item.text })"
                :disabled="isChanging(item) || selectionBusy"
                @update:model-value="selectItem(item.id, $event)"
              />
              <span
                v-else
                class="outstanding-items__state"
                role="img"
                :aria-label="outstandingItemStatusLabels[item.status]"
              >
                <component :is="statusIcon(item)" :size="18" aria-hidden="true" />
              </span>
            </template>
            <template #title
              ><span :title="item.text">{{ item.text }}</span></template
            >
            <template #labels>
              <UiLabel v-if="closedByLabel(item)" data-testid="outstanding-item-closed-by">{{
                closedByLabel(item)
              }}</UiLabel>
            </template>
            <template #meta>
              <span
                class="outstanding-items__meta"
                :title="`${projectsStore.displayName(item.projectId, item.projectName)} · ${item.sourceSessionTitle}`"
                >{{ projectsStore.displayName(item.projectId, item.projectName) }} · {{ item.sourceSessionTitle }}</span
              >
            </template>
            <template #trailing>
              <time
                class="outstanding-items__date"
                :datetime="item.sourceSessionCompletedAt"
                :title="formatDayTime(item.sourceSessionCompletedAt)"
                >{{ formatShortDate(item.sourceSessionCompletedAt) }}</time
              >
            </template>
          </UiBoxRow>
        </template>
      </VirtualList>
    </section>

    <template v-if="!error && items.length > 0" #foot>
      <GrowingListFoot name="outstanding" :list="foot" @more="loadMore" />
    </template>

    <template v-if="refusal || (reading && !error)" #reader>
      <UiEmptyState v-if="refusal" :icon="PhClockCounterClockwise" :title="refusal" />
      <OutstandingReader
        v-else-if="reading"
        :item="reading"
        :closed-by="closedByLabel(reading)"
        :position="{ index: readingIndex, total: foot.total, hasNext: readingIndex < items.length - 1 || foot.hasMore }"
        :changing="isChanging(reading) || selectionBusy"
        @update="updateItemStatus(reading, $event)"
        @open-session="emit('openSession', $event)"
        @step="step"
        @back="opened = false"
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

/* The status menu takes the line, the date and list buttons stand at its end. */
.outstanding-items__filters > .ui-select {
  flex: 1 1 0;
}

.outstanding-items__search {
  display: flex;
  flex-basis: 100%;
}

.outstanding-items__search-input {
  flex: 1;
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

/* One line each, as in the design; the whole text is in the reader and on hover. */
.outstanding-items__row :deep(.ui-box-row__link) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.outstanding-items__row :deep(.ui-box-row__link span) {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}

.outstanding-items__state {
  display: inline-flex;
  color: var(--fg-muted);
}

.outstanding-items__meta {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.outstanding-items__date {
  color: var(--fg-muted);
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
}
</style>
