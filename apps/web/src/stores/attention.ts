import { useMutation, useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type {
  AgentReviewRequest,
  AttentionKind,
  AttentionResult,
  UpdateAttentionPreference,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import type { ListPageSize } from "../utils/labels";
import { newest, placeAnswer } from "./cached-records";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export const useAttentionStore = defineStore("attention", () => {
  const cache = useQueryCache();
  const active = ref(false);
  const projectId = ref("");
  const kind = ref<AttentionKind | "">("");
  const view = ref<"visible" | "suppressed">("visible");
  const page = ref(1);
  const pageSize = ref<ListPageSize>(10);
  const query = useQuery<AttentionResult>({
    key: () => [
      ...queryKeys.attention.list,
      {
        projectId: projectId.value,
        kind: kind.value,
        page: page.value,
        pageSize: pageSize.value,
        ...(view.value === "suppressed" ? { view: view.value } : {}),
      },
    ],
    enabled: active,
    query: ({ signal }) =>
      useApi().client.getAttention(
        {
          projectId: projectId.value || undefined,
          kind: kind.value || undefined,
          view: view.value === "suppressed" ? view.value : undefined,
          page: page.value,
          pageSize: Number(pageSize.value),
        },
        signal,
      ),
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
  const result = computed(() => (query.data.value?.outcome === "attention" ? query.data.value : null));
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
  const items = computed(() => result.value?.items ?? []);
  const groups = computed(() => result.value?.groups ?? []);
  const loaded = computed(() => query.data.value !== undefined);
  const loading = computed(() => query.isLoading.value);
  const error = computed(() => (query.error.value ? errorMessage(query.error.value, t("attention.loadFailed")) : ""));
  const skipped = computed(() => query.data.value?.outcome === "skipped");
  const hasIncomplete = computed(
    () => Boolean(error.value) || groups.value.some((group) => group.state !== "complete"),
  );

  const preferenceMutation = useMutation({
    mutation: async (input: UpdateAttentionPreference) => {
      const result = await useApi().client.updateAttentionPreference(input);
      if (result.outcome === "skipped") throw new Error(t("attention.scopeSkipped"));
      return result;
    },
    onSuccess: async ({ preference }, input) => {
      placeAnswer<AttentionResult>(cache, { key: queryKeys.attention.list }, (shown) =>
        shown.outcome === "attention"
          ? {
              ...shown,
              items: shown.items.map((item) =>
                item.projectId === input.projectId &&
                item.kind === input.kind &&
                item.sourceId === input.sourceId &&
                item.sourceRevision === input.sourceRevision
                  ? { ...item, preference: newest(item.preference, preference, ({ revision }) => revision) }
                  : item,
              ),
            }
          : shown,
      );
      await Promise.allSettled([cache.invalidateQueries({ key: queryKeys.attention.list })]);
    },
  });
  const saving = computed(() => preferenceMutation.isLoading.value);

  async function setPreference(input: UpdateAttentionPreference): Promise<void> {
    await preferenceMutation.mutateAsync(input);
  }
  /**
   * Snoozes the reminder that points at one record, found by paging its kind in its project; false when no reminder is
   * listed for it, as after it was snoozed or hidden.
   */
  async function snoozeSource(kind: AttentionKind, project: string, sourceId: string): Promise<boolean> {
    for (let at = 1; ; at += 1) {
      const list = await useApi().client.getAttention({ projectId: project, kind, page: at, pageSize: 50 });
      if (list.outcome !== "attention") return false;
      const item = list.items.find((entry) => entry.sourceId === sourceId);
      if (item) {
        const { sourceRevision, preference } = item;
        const expectedRevision = preference?.revision ?? 0;
        await setPreference({ projectId: project, kind, sourceId, sourceRevision, expectedRevision, action: "snooze" });
        return true;
      }
      if (at >= list.pageInfo.totalPages) return false;
    }
  }
  function setActive(value: boolean): void {
    active.value = value;
  }
  /** Reads the sidebar count too: it asks the same question through its own entry, and this is the only retry on the page. */
  async function reload(): Promise<void> {
    try {
      await Promise.all([query.refetch(true), cache.invalidateQueries({ key: queryKeys.attention.overview })]);
    } catch {
      // The query keeps the error and the view renders it.
    }
  }
  return {
    projectId,
    kind,
    view,
    saving,
    setPreference,
    snoozeSource,
    page,
    pageSize,
    result,
    items,
    groups,
    loaded,
    loading,
    error,
    skipped,
    hasIncomplete,
    openDecisionRequestAt,
    setActive,
    reload,
  };
});
