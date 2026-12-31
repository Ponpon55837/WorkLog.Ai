import { computed, ref } from "vue";
import { useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import {
  MAX_OUTSTANDING_ITEM_BATCH_SIZE,
  OUTSTANDING_ITEM_CLOSED_BY,
  type BatchUpdateOutstandingItemStatusInput,
  type ListOutstandingItemsInput,
  type OutstandingItem,
  type OutstandingItemListQueryResult,
  type OutstandingItemStatus,
} from "@work-intelligence/core";
import { ApiError } from "../api/client";
import { useApi } from "../composables/useApi";
import { useGrowingList } from "../composables/useGrowingList";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export type OutstandingClosedFilter = "all" | "hide_source_session";

type OutstandingChunkedResult = {
  updatedItemIds: string[];
  /** Ids the API refused because they were gone or no longer in the expected status. */
  skippedItemIds: string[];
  failure?: Error;
};

const NON_SOURCE_CLOSERS = OUTSTANDING_ITEM_CLOSED_BY.filter((closedBy) => closedBy !== "source_session");

/** The API names the offending ids when it rejects a whole batch for invalid or conflicting items. */
function rejectedItemIds(error: unknown): string[] {
  if (!(error instanceof ApiError) || (error.code !== "conflict" && error.code !== "invalid_input")) return [];
  const details = error.details;
  if (typeof details !== "object" || details === null || !("invalidItemIds" in details)) return [];
  const ids = details.invalidItemIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

export const useOutstandingItemsStore = defineStore("outstanding-items", () => {
  const queryCache = useQueryCache();
  const listEnabled = ref(false);
  const pendingTotalEnabled = ref(false);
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
    enabled: pendingTotalEnabled,
    query: ({ signal }) => useApi().client.listOutstandingItems({ status: "pending", page: 1, pageSize: 1 }, signal),
  });

  const items = computed<OutstandingItem[]>(() =>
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

  /** Only the History page shows the total, on its tab, so only it reads it. */
  function setPendingTotalActive(active: boolean): void {
    pendingTotalEnabled.value = active;
  }

  async function reload(): Promise<void> {
    listEnabled.value = true;
    await list.reload();
  }

  /**
   * The API rejects a whole chunk when one id is stale, so a rejected chunk is retried once without the ids it names.
   * Each chunk commits on its own, so a failure keeps what earlier chunks already changed.
   */
  async function batchUpdateStatusInChunks(
    input: BatchUpdateOutstandingItemStatusInput,
  ): Promise<OutstandingChunkedResult> {
    const { client } = useApi();
    const updatedItemIds: string[] = [];
    const skippedItemIds: string[] = [];
    try {
      for (let start = 0; start < input.itemIds.length; start += MAX_OUTSTANDING_ITEM_BATCH_SIZE) {
        let itemIds = input.itemIds.slice(start, start + MAX_OUTSTANDING_ITEM_BATCH_SIZE);
        for (let attempt = 0; itemIds.length > 0; attempt += 1) {
          try {
            const result = await client.batchUpdateOutstandingItemStatus({ ...input, itemIds });
            if (result.outcome !== "outstanding_items_updated")
              throw new Error(t("outstanding.thisBatchIncludesProjectsWithout"));
            updatedItemIds.push(...result.updatedItemIds);
            break;
          } catch (error) {
            const rejected = new Set(rejectedItemIds(error));
            if (attempt > 0 || rejected.size === 0) throw error;
            skippedItemIds.push(...itemIds.filter((id) => rejected.has(id)));
            itemIds = itemIds.filter((id) => !rejected.has(id));
          }
        }
      }
      return { updatedItemIds, skippedItemIds };
    } catch (error) {
      return { updatedItemIds, skippedItemIds, failure: error instanceof Error ? error : new Error(String(error)) };
    } finally {
      // One refresh for the whole run; refresh errors belong to the queries and must not fail a committed write.
      if (updatedItemIds.length > 0 || skippedItemIds.length > 0) {
        await Promise.allSettled([
          queryCache.invalidateQueries({ key: queryKeys.outstandingItems.list }),
          queryCache.invalidateQueries({ key: queryKeys.outstandingItems.pendingByProject }),
          queryCache.invalidateQueries({ key: queryKeys.sessionDecisions.list }),
          queryCache.invalidateQueries({ key: queryKeys.sessions.list }),
          queryCache.invalidateQueries({ key: queryKeys.sessions.detail }),
          queryCache.invalidateQueries({ key: queryKeys.attention.list }),
          queryCache.invalidateQueries({ key: queryKeys.dashboard.summary }),
        ]);
      }
    }
  }

  /**
   * Ids of every pending item matching the current filters. The walk follows the server's cursor over the item id, which no
   * write changes, so an item completed meanwhile cannot move another one past a page boundary.
   */
  async function listAllPendingIds(signal?: AbortSignal): Promise<string[]> {
    const filter = { ...listScope(), status: "pending" as const, closedBy: undefined };
    const ids = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
      const result = await useApi().client.listOutstandingItemIds({ ...filter, cursor }, signal);
      if (result.outcome !== "outstanding_item_ids") throw new Error(t("outstanding.couldNotLoadOpenItems"));
      for (const id of result.itemIds) ids.add(id);
      const { completeness } = result;
      if (completeness.state === "complete") return [...ids];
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
    setPendingTotalActive,
    applySearch,
    reload,
    loadMore: list.loadMore,
    batchUpdateStatusInChunks,
    listAllPendingIds,
  };
});
