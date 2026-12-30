import { useMutation, useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, nextTick, ref, shallowRef, watch } from "vue";
import {
  ATTENTION_ROW_LIMIT,
  isAttentionItemGroup,
  type AgentReviewRequest,
  type AttentionItem,
  type AttentionKind,
  type AttentionPage,
  type AttentionPreference,
  type AttentionQuery,
  type AttentionResult,
  type UpdateAttentionPreference,
} from "@work-intelligence/core";
import { expectAnnouncedChange } from "../composables/useAppRefresh";
import { useApi } from "../composables/useApi";
import { nextCursorOf } from "../composables/useCursorPages";
import { useQuery } from "../composables/useStoreQuery";
import { remindersIn } from "../utils/attention";
import { errorMessage } from "../utils/format";
import { newest, placeAnswer } from "./cached-records";
import { readAgentReviewRequests } from "./every-page";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

/** How many rows the list starts with, and how many more each "load more" asks for. */
const BATCH = 50;

export const useAttentionStore = defineStore("attention", () => {
  const cache = useQueryCache();
  const active = ref(false);
  const projectId = ref("");
  const kind = ref<AttentionKind | "">("");
  const view = ref<"visible" | "suppressed">("visible");
  const narrowed = computed(() => projectId.value !== "" || kind.value !== "" || view.value !== "visible");
  const filters = computed<AttentionQuery>(() => ({
    projectId: projectId.value || undefined,
    kind: kind.value || undefined,
    view: view.value === "suppressed" ? view.value : undefined,
  }));
  /** The list is always read as its first so many rows, so one answer is one state of it. */
  const rows = ref(BATCH);
  const ownRead = computed(() => narrowed.value || rows.value > BATCH);
  /** The sidebar and the overview page count from this; it is also this list's answer while it is the first batch of all. */
  const overviewWanted = ref(false);
  const overviewQuery = useQuery<AttentionResult>({
    key: queryKeys.attention.overview,
    enabled: () => overviewWanted.value || (active.value && !ownRead.value),
    query: ({ signal }) => useApi().client.getAttention({ rows: BATCH }, signal),
  });
  const listQuery = useQuery<AttentionResult>({
    key: () => [...queryKeys.attention.list, filters.value, rows.value],
    enabled: () => active.value && ownRead.value,
    query: ({ signal }) => useApi().client.getAttention({ ...filters.value, rows: rows.value }, signal),
  });
  const shownQuery = () => (ownRead.value ? listQuery : overviewQuery);
  const shown = computed(() => {
    const query = shownQuery();
    return { data: query.data.value, error: query.error.value, isLoading: query.isLoading.value };
  });
  const openRequestsQuery = useQuery<AgentReviewRequest[]>({
    key: () => [...queryKeys.agentReview.requests, "open"],
    enabled: active,
    query: ({ signal }) => readAgentReviewRequests(["pending", "processing"], signal),
  });
  /** The last answer of this list and how many rows it was asked for: it stays on screen while more are read. */
  const held = shallowRef<{ page: AttentionPage; rows: number }>();
  const result = computed<AttentionPage | null>(() => {
    const { data } = shown.value;
    if (!data) return held.value?.page ?? null;
    return data.outcome === "attention" ? data : null;
  });
  /** More rows were asked for than the answer on screen was. */
  const wantsMore = computed(() => held.value !== undefined && rows.value > held.value.rows);
  /** When the newest open Agent review request that carries decisions was made, per project. */
  const openDecisionRequestAt = computed(() => {
    const requestedAt = new Map<string, string>();
    for (const request of openRequestsQuery.data.value ?? []) {
      const known = requestedAt.get(request.projectId);
      if (request.decisionCount > 0 && (!known || request.requestedAt > known)) {
        requestedAt.set(request.projectId, request.requestedAt);
      }
    }
    return requestedAt;
  });
  /** The rows shown: a reminder, or a group of them. */
  const entries = computed(() => result.value?.items ?? []);
  const shownCount = computed(() => remindersIn(entries.value));
  /** Of those, the ones the list starts with. */
  const firstCount = computed(() => remindersIn(entries.value.slice(0, BATCH)));
  const groups = computed(() => result.value?.groups ?? []);
  const loaded = computed(() => shown.value.data !== undefined || held.value !== undefined);
  const loading = computed(() => shown.value.isLoading);
  const failure = computed(() => (shown.value.error ? errorMessage(shown.value.error, t("attention.loadFailed")) : ""));
  const error = computed(() => (wantsMore.value ? "" : failure.value));
  const moreError = computed(() => (wantsMore.value ? failure.value : ""));
  const loadingMore = computed(() => wantsMore.value && (loading.value || !failure.value));
  const hasMore = computed(
    () => Boolean(nextCursorOf(result.value?.completeness)) && (held.value?.rows ?? BATCH) < ATTENTION_ROW_LIMIT,
  );
  const skipped = computed(() => shown.value.data?.outcome === "skipped");
  const hasIncomplete = computed(
    () => Boolean(error.value) || groups.value.some((group) => group.state !== "complete"),
  );

  /** How many the list on screen has in all, as the server counted them. */
  const listTotal = computed(() =>
    view.value === "suppressed" ? (result.value?.suppressedCount ?? 0) : (result.value?.total ?? 0),
  );

  function placePreference(preference: AttentionPreference, input: UpdateAttentionPreference): void {
    const placed = (item: AttentionItem): AttentionItem =>
      item.projectId === input.projectId &&
      item.kind === input.kind &&
      item.sourceId === input.sourceId &&
      item.sourceRevision === input.sourceRevision
        ? { ...item, preference: newest(item.preference, preference, ({ revision }) => revision) }
        : item;
    placeAnswer<AttentionResult>(cache, { key: queryKeys.attention.list }, (shown) =>
      shown.outcome === "attention"
        ? {
            ...shown,
            items: shown.items.map((entry) =>
              isAttentionItemGroup(entry) ? { ...entry, preview: entry.preview.map(placed) } : placed(entry),
            ),
          }
        : shown,
    );
  }

  const preferenceMutation = useMutation({
    onMutate: () => ({ announcedRead: expectAnnouncedChange() }),
    mutation: async (input: UpdateAttentionPreference) => {
      const result = await useApi().client.updateAttentionPreference(input);
      if (result.outcome === "skipped") throw new Error(t("attention.scopeSkipped"));
      return result;
    },
    onSuccess: async ({ preference }, input, { announcedRead }) => {
      // A read for the announcement holds the answer already. Without one it is placed before the invalidation, never
      // after: what is put in the cache counts as freshly read, and would not be read again.
      if (!(await announcedRead?.())) {
        placePreference(preference, input);
        await Promise.allSettled([cache.invalidateQueries({ key: queryKeys.attention.list })]);
      }
      // The next choice is made against the list read back.
      await nextTick();
    },
  });
  const saving = computed(() => preferenceMutation.isLoading.value);

  async function setPreference(input: UpdateAttentionPreference): Promise<void> {
    await preferenceMutation.mutateAsync(input);
  }
  /**
   * Snoozes the reminder that points at one record, found by reading on through its kind in its project, a list that
   * groups nothing; false when no reminder is listed for it, as after it was snoozed or hidden.
   */
  async function snoozeSource(kind: AttentionKind, project: string, sourceId: string): Promise<boolean> {
    let cursor: string | undefined;
    do {
      const page = await useApi().client.getAttention({ projectId: project, kind, cursor, limit: BATCH });
      if (page.outcome === "skipped") return false;
      if (page.outcome !== "attention") throw new Error(t("attention.loadFailed"));
      const item = page.items.find(
        (entry): entry is AttentionItem => !isAttentionItemGroup(entry) && entry.sourceId === sourceId,
      );
      if (item) {
        const { sourceRevision, preference } = item;
        const expectedRevision = preference?.revision ?? 0;
        await setPreference({ projectId: project, kind, sourceId, sourceRevision, expectedRevision, action: "snooze" });
        return true;
      }
      cursor = nextCursorOf(page.completeness);
    } while (cursor);
    return false;
  }
  /** Reads the list again with one batch more, or asks again for the rows that could not be read. */
  async function loadMore(): Promise<void> {
    if (loadingMore.value || !hasMore.value) return;
    if (moreError.value) {
      await listQuery.refetch();
      return;
    }
    rows.value = Math.min(rows.value + BATCH, ATTENTION_ROW_LIMIT);
    await nextTick();
    await listQuery.refresh();
  }
  function setActive(value: boolean): void {
    active.value = value;
    // Read for the sidebar already, so showing the page asks again only for an answer that has grown old.
    if (value && overviewWanted.value && !ownRead.value) void overviewQuery.refresh();
  }
  /** Asks for the sidebar count, which every page shows. */
  async function loadOverview(): Promise<void> {
    overviewWanted.value = true;
    await overviewQuery.refresh();
  }
  /** Reads the sidebar count too: this is the only retry on the page. Each query keeps its error for the view. */
  async function reload(): Promise<void> {
    await Promise.allSettled([overviewQuery.refetch(true), ...(ownRead.value ? [listQuery.refetch(true)] : [])]);
  }

  // A later flush would leave the rows of the filter before for whoever sets one and reads the list in the same tick.
  watch(
    filters,
    () => {
      rows.value = BATCH;
      held.value = undefined;
    },
    { flush: "sync" },
  );
  watch(
    () => shown.value.data,
    (data) => {
      if (data) held.value = data.outcome === "attention" ? { page: data, rows: rows.value } : undefined;
    },
    { immediate: true, flush: "sync" },
  );

  return {
    projectId,
    kind,
    view,
    saving,
    setPreference,
    snoozeSource,
    result,
    entries,
    shownCount,
    firstCount,
    listTotal,
    groups,
    loaded,
    loading,
    error,
    skipped,
    hasIncomplete,
    hasMore,
    loadingMore,
    moreError,
    loadMore,
    openDecisionRequestAt,
    overview: overviewQuery.data,
    overviewError: overviewQuery.error,
    overviewLoading: overviewQuery.isLoading,
    setActive,
    loadOverview,
    reload,
  };
});
