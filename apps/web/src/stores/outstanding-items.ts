import { computed, ref } from "vue";
import { useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import {
  MAX_OUTSTANDING_ITEM_BATCH_SIZE,
  type ListOutstandingItemsInput,
  type OutstandingItemClosedBy,
  type OutstandingItemListQueryResult,
  type OutstandingItemStatus,
  type ShownOutstandingItem,
} from "@work-intelligence/core";
import { ApiError } from "../api/client";
import { useApi } from "../composables/useApi";
import { useGrowingList } from "../composables/useGrowingList";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export type OutstandingClosedFilter = "all" | "hide_source_session";

/** An item to write, as the screen showed it. */
export type OutstandingItemTarget = Pick<ShownOutstandingItem, "id" | "version">;

type OutstandingStatusChange = {
  items: OutstandingItemTarget[];
  status: OutstandingItemStatus;
  expectedStatus: OutstandingItemStatus;
};

type OutstandingChunkedResult = {
  /** The items written, as they are now: what an undo rests on. */
  updated: OutstandingItemTarget[];
  /** Ids the API refused because they were gone or no longer as shown. */
  skippedItemIds: string[];
  /** Of the refused ones, those somebody changed, as they are now. */
  changedItems: ShownOutstandingItem[];
  failure?: Error;
};

const NON_SOURCE_CLOSERS: OutstandingItemClosedBy[] = ["later_session", "user", "cleanup_review", "migration"];

/** The API names the offending items when it rejects a whole batch for invalid or changed ones. */
function rejectedItems(error: unknown): { ids: string[]; changed: ShownOutstandingItem[] } {
  if (!(error instanceof ApiError) || (error.code !== "conflict" && error.code !== "invalid_input"))
    return { ids: [], changed: [] };
  const { invalidItemIds = [], items = [] } = (error.details ?? {}) as {
    invalidItemIds?: string[];
    items?: ShownOutstandingItem[];
  };
  return { ids: invalidItemIds, changed: items };
}

export const useOutstandingItemsStore = defineStore("outstanding-items", () => {
  const queryCache = useQueryCache();
  const listEnabled = ref(false);
  const projectId = ref("");
  const status = ref<OutstandingItemStatus>("pending");
  const from = ref("");
  const to = ref("");
  const closedFilter = ref<OutstandingClosedFilter>("all");
  const searchTerm = ref("");
  /** What the list is searched for now; the box may already hold more, still being typed. */
  const appliedSearchTerm = ref("");

  function listScope(): Omit<ListOutstandingItemsInput, "page" | "pageSize"> {
    return {
      projectId: projectId.value || undefined,
      status: status.value,
      q: appliedSearchTerm.value || undefined,
      // Pending items have no closer, and the API rejects the filter for them.
      closedBy:
        closedFilter.value === "hide_source_session" && status.value !== "pending" ? NON_SOURCE_CLOSERS : undefined,
      from: from.value || undefined,
      to: to.value || undefined,
    };
  }

  const list = useGrowingList<OutstandingItemListQueryResult>({
    key: () => [...queryKeys.outstandingItems.list, listScope()],
    enabled: () => listEnabled.value,
    read: (page, pageSize, signal) => useApi().client.listOutstandingItems({ ...listScope(), page, pageSize }, signal),
  });

  const pendingTotalQuery = useQuery<OutstandingItemListQueryResult>({
    key: () => [...queryKeys.outstandingItems.pendingTotal],
    query: ({ signal }) => useApi().client.listOutstandingItems({ status: "pending", page: 1, pageSize: 1 }, signal),
  });

  const items = computed<ShownOutstandingItem[]>(() =>
    list.data.value?.outcome === "outstanding_items" ? list.data.value.items : [],
  );
  const pendingTotal = computed(() =>
    pendingTotalQuery.data.value?.outcome === "outstanding_items"
      ? pendingTotalQuery.data.value.pageInfo.total
      : undefined,
  );
  const loading = list.loading;
  const loaded = computed(() => list.data.value !== undefined);
  const error = computed(() => {
    if (list.error.value) return errorMessage(list.error.value, t("outstanding.couldNotLoadOpenItems"));
    const result = list.data.value;
    return result?.outcome === "skipped" ? (result.reason ?? t("common.trackingIsNotEnabledFor")) : "";
  });

  function applySearch(): void {
    appliedSearchTerm.value = searchTerm.value.trim();
  }

  function setListActive(active: boolean): void {
    // Before the list is shown, so that a length the address gave with a search is kept.
    if (active) applySearch();
    listEnabled.value = active;
  }

  async function reload(): Promise<void> {
    listEnabled.value = true;
    await list.reload();
  }

  /**
   * The API rejects a whole chunk when one item is no longer as shown, so a rejected chunk is retried once without the
   * items it names. Each chunk commits on its own, so a failure keeps what earlier chunks already changed.
   */
  async function batchUpdateStatusInChunks({
    items: targets,
    status: next,
    expectedStatus,
  }: OutstandingStatusChange): Promise<OutstandingChunkedResult> {
    const { client } = useApi();
    const result: OutstandingChunkedResult = { updated: [], skippedItemIds: [], changedItems: [] };
    try {
      for (let start = 0; start < targets.length; start += MAX_OUTSTANDING_ITEM_BATCH_SIZE) {
        let chunk = targets.slice(start, start + MAX_OUTSTANDING_ITEM_BATCH_SIZE);
        for (let attempt = 0; chunk.length > 0; attempt += 1) {
          try {
            const answer = await client.batchUpdateOutstandingItemStatus({
              itemIds: chunk.map(({ id }) => id),
              status: next,
              expectedStatus,
              versions: Object.fromEntries(chunk.map(({ id, version }) => [id, version])),
            });
            if (answer.outcome !== "outstanding_items_updated")
              throw new Error(t("outstanding.thisBatchIncludesProjectsWithout"));
            const written = new Set(answer.updatedItemIds);
            result.updated.push(...answer.items.filter(({ id }) => written.has(id)));
            break;
          } catch (error) {
            const rejected = rejectedItems(error);
            if (attempt > 0 || rejected.ids.length === 0) throw error;
            result.skippedItemIds.push(...rejected.ids);
            result.changedItems.push(...rejected.changed);
            chunk = chunk.filter(({ id }) => !rejected.ids.includes(id));
          }
        }
      }
      return result;
    } catch (error) {
      return { ...result, failure: error instanceof Error ? error : new Error(String(error)) };
    } finally {
      // One refresh for the whole run; refresh errors belong to the queries and must not fail a committed write.
      if (result.updated.length > 0 || result.skippedItemIds.length > 0) {
        await Promise.allSettled([
          queryCache.invalidateQueries({ key: queryKeys.outstandingItems.list }),
          queryCache.invalidateQueries({ key: queryKeys.outstandingItems.pendingByProject }),
          queryCache.invalidateQueries({ key: queryKeys.sessions.list }),
          queryCache.invalidateQueries({ key: queryKeys.sessions.detail }),
          queryCache.invalidateQueries({ key: queryKeys.attention.list }),
          queryCache.invalidateQueries({ key: queryKeys.dashboard.summary }),
        ]);
      }
    }
  }

  /**
   * Every pending item matching the current filters. The walk follows the server's cursor over the item id, which no
   * write changes, so an item completed meanwhile cannot move another one past a page boundary.
   */
  async function listAllPending(signal?: AbortSignal): Promise<OutstandingItemTarget[]> {
    const filter = { ...listScope(), status: "pending" as const, closedBy: undefined };
    const found = new Map<string, OutstandingItemTarget>();
    let cursor: string | undefined;
    for (;;) {
      const result = await useApi().client.listOutstandingItemIds({ ...filter, cursor }, signal);
      if (result.outcome !== "outstanding_item_ids") throw new Error(t("outstanding.couldNotLoadOpenItems"));
      for (const id of result.itemIds) found.set(id, { id, version: result.versions[id]! });
      const { completeness } = result;
      if (completeness.state === "complete") return [...found.values()];
      // A partial read without a cursor cannot be continued, so the selection would silently be short.
      if (!("nextCursor" in completeness)) throw new Error(t("outstanding.couldNotLoadOpenItems"));
      cursor = completeness.nextCursor;
    }
  }

  return {
    listEnabled,
    projectId,
    status,
    rows: list.rows,
    from,
    to,
    closedFilter,
    searchTerm,
    appliedSearchTerm,
    items,
    listId: list.listId,
    foot: list.foot,
    pendingTotal,
    loading,
    loaded,
    error,
    setListActive,
    applySearch,
    reload,
    loadMore: list.loadMore,
    batchUpdateStatusInChunks,
    listAllPending,
  };
});
