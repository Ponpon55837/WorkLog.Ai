import { useMutation, useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, nextTick, ref, watch } from "vue";
import {
  isAttentionItemGroup,
  type AgentReviewRequest,
  type AttentionEntry,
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
import { nextCursorOf, useCursorPages } from "../composables/useCursorPages";
import { useQuery } from "../composables/useStoreQuery";
import { remindersIn } from "../utils/attention";
import { errorMessage } from "../utils/format";
import { newest, placeAnswer } from "./cached-records";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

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
  /** The sidebar and the overview page count from this; it is also this list's answer while nothing narrows the list. */
  const overviewWanted = ref(false);
  const overviewQuery = useQuery<AttentionResult>({
    key: queryKeys.attention.overview,
    enabled: () => overviewWanted.value || (active.value && !narrowed.value),
    query: ({ signal }) => useApi().client.getAttention({ limit: BATCH }, signal),
  });
  const listQuery = useQuery<AttentionResult>({
    key: () => [...queryKeys.attention.list, filters.value],
    enabled: () => active.value && narrowed.value,
    query: ({ signal }) => useApi().client.getAttention({ ...filters.value, limit: BATCH }, signal),
  });
  const shownQuery = () => (narrowed.value ? listQuery : overviewQuery);
  const shown = computed(() => {
    const query = shownQuery();
    return { data: query.data.value, error: query.error.value, isLoading: query.isLoading.value };
  });
  const openRequestsQuery = useQuery<AgentReviewRequest[]>({
    key: () => [...queryKeys.agentReview.requests, "open"],
    enabled: active,
    query: async ({ signal }) => {
      const { client } = useApi();
      const results = await Promise.all(
        (["pending", "processing"] as const).map((status) =>
          client.listAgentReviewRequests({ status, page: 1, pageSize: 20 }, signal),
        ),
      );
      return results.flatMap((list) => (list.outcome === "agent_review_requests" ? list.requests : []));
    },
  });
  const later = useCursorPages<AttentionEntry, AttentionPage>({
    key: () => [...queryKeys.attention.list, filters.value],
    firstPage: () => (shown.value.data?.outcome === "attention" ? shown.value.data : undefined),
    loadPage: async (cursor, signal) => {
      const page = await useApi().client.getAttention({ ...filters.value, cursor, limit: BATCH }, signal);
      if (page.outcome === "attention") return page;
      if (page.outcome === "invalid_cursor" && page.reason === "data_changed") {
        // The new first page takes over from this request; the message is for one that could not be read.
        await shownQuery().refetch();
        await nextTick();
      }
      return { message: t(page.outcome === "skipped" ? "attention.scopeSkipped" : "attention.loadFailed") };
    },
    failureMessage: () => t("attention.loadFailed"),
  });
  /** The first page shown: the one the pages after it were read from. */
  const result = computed(() => later.first.value ?? null);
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
  const entries = computed(() => [...(result.value?.items ?? []), ...later.more.value]);
  const shownCount = computed(() => remindersIn(entries.value));
  /** A kind any page read could not read is missing from the list, however complete the first page found it. */
  const groups = computed(() => {
    const failed = new Set(
      later.pages.value.flatMap((page) =>
        page.groups.flatMap((group) => (group.state === "failed" ? [group.kind] : [])),
      ),
    );
    return (result.value?.groups ?? []).map((group) =>
      failed.has(group.kind) ? { ...group, state: "failed" as const } : group,
    );
  });
  const loaded = computed(() => shown.value.data !== undefined);
  const loading = computed(() => shown.value.isLoading);
  const error = computed(() => (shown.value.error ? errorMessage(shown.value.error, t("attention.loadFailed")) : ""));
  const skipped = computed(() => shown.value.data?.outcome === "skipped");
  const hasIncomplete = computed(
    () => Boolean(error.value) || groups.value.some((group) => group.state !== "complete"),
  );

  /** How many the list on screen has in all, as its first page counted them. */
  const listTotal = computed(() =>
    view.value === "suppressed" ? (result.value?.suppressedCount ?? 0) : (result.value?.total ?? 0),
  );

  /** What the server examined held none of the list, so there is more to read before anything can be said of it. */
  const readingOn = computed(() => listTotal.value > 0 && later.checkedNothing.value && !later.error.value);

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
        // A changed first page is read on from, so later pages take the answer from the read below.
        if (later.pages.value.length === 0) placePreference(preference, input);
        await Promise.allSettled([cache.invalidateQueries({ key: queryKeys.attention.list })]);
      }
      // The next choice is made against the list read back.
      await nextTick();
      await later.settled();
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
  function setActive(value: boolean): void {
    active.value = value;
    // Read for the sidebar already, so showing the page asks again only for an answer that has grown old.
    if (value && overviewWanted.value && !narrowed.value) void overviewQuery.refresh();
  }
  /** Asks for the sidebar count, which every page shows. */
  async function loadOverview(): Promise<void> {
    overviewWanted.value = true;
    await overviewQuery.refresh();
  }
  /** Reads the sidebar count too: this is the only retry on the page. Each query keeps its error for the view. */
  async function reload(): Promise<void> {
    await Promise.allSettled([overviewQuery.refetch(true), ...(narrowed.value ? [listQuery.refetch(true)] : [])]);
  }

  watch(
    () => active.value && readingOn.value && !later.loading.value,
    (idle) => {
      if (idle) void later.loadMore();
    },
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
    listTotal,
    groups,
    loaded,
    loading,
    error,
    skipped,
    hasIncomplete,
    hasMore: later.hasMore,
    loadingMore: later.loading,
    moreError: later.error,
    readingOn,
    loadMore: later.loadMore,
    openDecisionRequestAt,
    overview: overviewQuery.data,
    overviewError: overviewQuery.error,
    overviewLoading: overviewQuery.isLoading,
    setActive,
    loadOverview,
    reload,
  };
});
