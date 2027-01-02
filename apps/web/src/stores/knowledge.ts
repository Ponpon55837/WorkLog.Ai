import { useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, nextTick, ref, watch } from "vue";
import { KNOWLEDGE_WRITE_BASIS } from "@work-intelligence/core";
import type {
  CountedPage,
  DecideKnowledgeCandidateInput,
  DecideKnowledgeCandidateResult,
  KnowledgeAuditRecord,
  KnowledgeFeedbackRecord,
  KnowledgeCandidate,
  KnowledgeCandidateListResult,
  KnowledgeHistoryResult,
  KnowledgeKind,
  KnowledgeRecord,
  KnowledgeSearchResult,
  KnowledgeVersionConflictResult,
  KnowledgeStatus,
  CancelKnowledgeCandidateRequestResult,
  RequestKnowledgeCandidatesResult,
  PendingReason,
  SetKnowledgeConventionResult,
  UpdateKnowledgeByPersonInput,
  UpdateKnowledgeByPersonResult,
  KnowledgePersonWrite,
  SetKnowledgeConventionInput,
} from "@work-intelligence/core";
import { errorMessage } from "../utils/format";
import { holdsContent } from "../utils/knowledge-form";
import { createOperationIds } from "../utils/operation-ids";
import { useApi } from "../composables/useApi";
import { nextCursorOf, useCursorPages } from "../composables/useCursorPages";
import { useGrowingList } from "../composables/useGrowingList";
import { useQuery } from "../composables/useStoreQuery";
import { useWrite } from "./api-write";
import { readEveryPage } from "./every-page";
import { queryAnswer } from "./query-answer";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export type KnowledgeChanges = Partial<
  Pick<KnowledgeRecord, "kind" | "title" | "body" | "tags" | "references" | "status" | "appliesTo">
> & { confirm?: true; seenContradictions?: string[] };

/**
 * A person's write says what their screen showed; the store says which operation it is. `shownAt` is when the record
 * shown was last written: a press on a later state of it is another operation, though it says the same.
 */
type OnScreen<Input extends KnowledgePersonWrite> = Omit<Input, "operationId"> &
  Required<Pick<Input, "basedOn">> & { shownAt: string };
type KnowledgeCandidateDecision = { input: DecideKnowledgeCandidateInput; projectRoot?: string };
type KnowledgeCandidateRequestInput = { projectRoot: string; refreshProjectRoot?: string };
type KnowledgeHistoryList = "history" | "feedback";

/** Whether a record still holds what an update asked of it: each field it sent, and the words it confirmed. */
function holdsUpdate(now: KnowledgeRecord, input: Omit<OnScreen<UpdateKnowledgeByPersonInput>, "shownAt">): boolean {
  return (
    holdsContent(now, input) &&
    (!input.confirm ||
      (Boolean(now.lastConfirmedAt) && holdsContent(now, input.basedOn, KNOWLEDGE_WRITE_BASIS.confirm)))
  );
}

/**
 * A write sent again after its answer was lost is answered as stored, with the record as it is now. When that no longer
 * holds what was asked, somebody changed it in between: the person hears that, not that their write is what stands.
 */
function unlessUndone<Result extends UpdateKnowledgeByPersonResult | SetKnowledgeConventionResult>(
  result: Result,
  holds: (now: KnowledgeRecord) => boolean,
): Result | KnowledgeVersionConflictResult {
  if (result.outcome !== "knowledge_updated" || !("duplicate" in result) || holds(result.knowledge)) return result;
  return { outcome: "version_conflict", reason: t("knowledge.changedSinceRead"), knowledge: result.knowledge };
}

const STALE_LISTED = 50;
const CONVENTION_PAGE = 100;

export const useKnowledgeStore = defineStore("knowledge", () => {
  const queryCache = useQueryCache();
  const sendOnce = createOperationIds();
  const listEnabled = ref(false);
  const conventionsEnabled = ref(false);
  const knowledgeQuery = ref("");
  const appliedKnowledgeQuery = ref("");
  const knowledgeKind = ref<KnowledgeKind | "">("");
  const knowledgeProjectId = ref("");
  const knowledgeStatus = ref<KnowledgeStatus>("active");
  const knowledgeConvention = ref<"" | "only">("");
  const knowledgePossiblyStale = ref<"" | "only">("");
  const knowledgeUnreported = ref<"" | "only">("");
  const historyKnowledgeId = ref("");
  const historyProjectRoot = ref("");
  const historyEnabled = ref(false);
  const historyPageRequest = ref<{ list: KnowledgeHistoryList; cursor: string } | undefined>();
  const historyExtraAudit = ref<KnowledgeAuditRecord[]>([]);
  const historyExtraFeedback = ref<KnowledgeFeedbackRecord[]>([]);
  const historyAuditCursor = ref<string | undefined>();
  const historyFeedbackCursor = ref<string | undefined>();
  const historyPageLoading = ref(false);
  const historyPageError = ref("");
  const historyGeneration = ref(0);
  const candidateProjectRoot = ref<string | undefined>();
  const candidatesEnabled = ref(false);
  const candidatesQuietRefresh = ref(false);
  const staleEnabled = ref(false);
  const staleProjectId = ref("");
  const knowledgeNarrowed = computed(() =>
    Boolean(
      knowledgeQuery.value ||
      knowledgeKind.value ||
      knowledgeProjectId.value ||
      knowledgeConvention.value === "only" ||
      knowledgePossiblyStale.value === "only" ||
      knowledgeUnreported.value === "only",
    ),
  );

  function knowledgeListScope() {
    return {
      q: appliedKnowledgeQuery.value.trim() || undefined,
      kind: knowledgeKind.value || undefined,
      projectId: knowledgeProjectId.value || undefined,
      status: knowledgeStatus.value,
      convention: knowledgeConvention.value === "only" ? true : undefined,
      possiblyStale: knowledgePossiblyStale.value === "only" ? true : undefined,
      unreported: knowledgeUnreported.value === "only" ? true : undefined,
    };
  }

  const list = useGrowingList<KnowledgeSearchResult>({
    key: () => [...queryKeys.knowledge.list, knowledgeListScope()],
    enabled: () => listEnabled.value,
    read: (page, pageSize, signal) =>
      useApi().client.searchKnowledge({ ...knowledgeListScope(), page, pageSize }, signal),
  });
  /** Knowledge that may be out of date waits for a decision like a candidate does; the newest page of it. */
  const staleQuery = useQuery<KnowledgeSearchResult>({
    key: () => [...queryKeys.knowledge.list, "may-be-stale", staleProjectId.value],
    enabled: staleEnabled,
    query: ({ signal }): Promise<KnowledgeSearchResult> =>
      useApi().client.searchKnowledge(
        {
          projectId: staleProjectId.value || undefined,
          status: "active",
          possiblyStale: true,
          page: 1,
          pageSize: STALE_LISTED,
        },
        signal,
      ),
  });
  const conventionsQuery = useQuery<KnowledgeRecord[]>({
    key: () => queryKeys.knowledge.conventions,
    enabled: conventionsEnabled,
    query: ({ signal }) =>
      readEveryPage(async (page) => {
        const input = { status: "active", convention: true, page, pageSize: CONVENTION_PAGE } as const;
        const result = await useApi().client.searchKnowledge(input, signal);
        return result.outcome === "knowledge" ? result : { items: [] };
      }),
  });
  const baselineQuery = useQuery<KnowledgeSearchResult>({
    key: () => [...queryKeys.knowledge.list, "baseline", knowledgeStatus.value],
    enabled: () => listEnabled.value && knowledgeNarrowed.value,
    query: ({ signal }): Promise<KnowledgeSearchResult> =>
      useApi().client.searchKnowledge({ status: knowledgeStatus.value, page: 1, pageSize: 1 }, signal),
  });
  function historyKey(): string[] {
    return [...queryKeys.knowledge.history, historyKnowledgeId.value, historyProjectRoot.value];
  }
  const historyQuery = useQuery({
    key: historyKey,
    enabled: computed(() => historyEnabled.value && Boolean(historyKnowledgeId.value && historyProjectRoot.value)),
    query: ({ signal }): Promise<KnowledgeHistoryResult> => {
      if (!historyKnowledgeId.value || !historyProjectRoot.value) {
        throw new Error("Knowledge history needs a Knowledge ID and tracked project root.");
      }
      return useApi().client.getKnowledgeHistory(
        historyKnowledgeId.value,
        { projectRoot: historyProjectRoot.value, limit: 100 },
        signal,
      );
    },
  });
  const historyPageQuery = useQuery({
    key: () => [
      ...queryKeys.knowledge.history,
      historyKnowledgeId.value,
      historyProjectRoot.value,
      "page",
      historyPageRequest.value?.list ?? "none",
      historyPageRequest.value?.cursor ?? "none",
    ],
    enabled: false,
    query: ({ signal }): Promise<KnowledgeHistoryResult> => {
      const request = historyPageRequest.value;
      if (!request || !historyKnowledgeId.value || !historyProjectRoot.value) {
        throw new Error("A Knowledge history cursor is required before loading another page.");
      }
      // A cursor is bound to its list, so the answer is that list's next page alone.
      return useApi().client.getKnowledgeHistory(
        historyKnowledgeId.value,
        { projectRoot: historyProjectRoot.value, cursor: request.cursor, limit: 100 },
        signal,
      );
    },
  });
  const candidatesQuery = useQuery({
    key: () => [...queryKeys.knowledge.candidates, candidateProjectRoot.value ?? "all"],
    enabled: candidatesEnabled,
    query: ({ signal }): Promise<KnowledgeCandidateListResult> =>
      useApi().client.listKnowledgeCandidates(candidateProjectRoot.value, signal),
  });
  const candidatePages = useCursorPages<KnowledgeCandidate, CountedPage<KnowledgeCandidate>>({
    key: () => [...queryKeys.knowledge.candidates, candidateProjectRoot.value ?? "all"],
    firstPage: () =>
      candidatesQuery.data.value?.outcome === "knowledge_candidates" ? candidatesQuery.data.value : undefined,
    loadPage: async (cursor, signal) => {
      const page = await useApi().client.listKnowledgeCandidates(candidateProjectRoot.value, signal, undefined, {
        cursor,
      });
      if (page.outcome === "knowledge_candidates") return page;
      return { message: page.outcome === "invalid_cursor" ? t("knowledge.candidatesChangedReload") : page.reason };
    },
    failureMessage: () => t("knowledge.couldNotLoadKnowledgeCandidates"),
  });

  const updateKnowledgeMutation = useWrite("updateKnowledge", {
    send: async (write, { shownAt, ...input }: OnScreen<UpdateKnowledgeByPersonInput>) =>
      unlessUndone(
        await sendOnce({ shownAt, ...input }, (operationId) => write(input.knowledgeId, { ...input, operationId })),
        (now) => holdsUpdate(now, input),
      ),
  });
  const setConventionMutation = useWrite("setKnowledgeConvention", {
    send: async (write, { shownAt, knowledgeId, ...input }: OnScreen<SetKnowledgeConventionInput>) =>
      unlessUndone(
        await sendOnce({ shownAt, knowledgeId, ...input }, (operationId) =>
          write(knowledgeId, { ...input, operationId }),
        ),
        (now) => Boolean(now.conventionConfirmedAt) === input.confirmed,
      ),
  });
  const requestKnowledgeCandidatesMutation = useWrite("requestKnowledgeCandidates", {
    send: (write, input: KnowledgeCandidateRequestInput) => write(input.projectRoot),
  });
  const cancelCandidateRequestMutation = useWrite("cancelKnowledgeCandidateRequest", {
    send: (write, requestId: string) => write(requestId),
  });
  const decideKnowledgeCandidateMutation = useWrite("decideKnowledgeCandidate", {
    send: (write, { input }: KnowledgeCandidateDecision) => write(input),
  });

  const knowledgeItems = computed(() => (list.data.value?.outcome === "knowledge" ? list.data.value.items : []));
  /**
   * How many records the list holds and, while a filter is on, how many of the status's records it leaves. The last
   * known pair stays, like the rows do, until both numbers of the new question are known.
   */
  const knowledgeTotals = computed<{ total: number; matched?: number } | undefined>((previous) => {
    if (!list.settled.value || list.data.value?.outcome !== "knowledge") return previous;
    const listed = list.data.value.pageInfo.total;
    if (!knowledgeNarrowed.value) return { total: listed };
    const all = baselineQuery.data.value;
    return all?.outcome === "knowledge" ? { total: all.pageInfo.total, matched: listed } : previous;
  });
  const knowledgeLoading = list.loading;
  const knowledgeLoaded = computed(() => list.data.value !== undefined);
  /** The rows answer the filters and the search as they are now. */
  const knowledgeSettled = computed(
    () => list.settled.value && appliedKnowledgeQuery.value === knowledgeQuery.value.trim(),
  );
  const knowledgePending = computed<PendingReason | undefined>(() => {
    const data = list.data.value;
    return data?.outcome === "knowledge" ? data.completeness?.reason : undefined;
  });
  const knowledgeError = computed(() => {
    if (list.error.value) return errorMessage(list.error.value, t("knowledge.couldNotLoadKnowledge"));
    const result = list.data.value;
    return result?.outcome === "skipped" ? result.reason : "";
  });
  const staleKnowledge = computed(() =>
    staleQuery.data.value?.outcome === "knowledge" ? staleQuery.data.value.items : [],
  );
  const staleKnowledgeTotal = computed(() =>
    staleQuery.data.value?.outcome === "knowledge" ? staleQuery.data.value.pageInfo.total : 0,
  );
  const staleKnowledgeSettled = computed(() => staleQuery.data.value !== undefined || Boolean(staleQuery.error.value));
  const staleKnowledgeError = computed(() =>
    staleQuery.error.value ? errorMessage(staleQuery.error.value, t("knowledge.couldNotLoadKnowledge")) : "",
  );
  /** Why the possibly stale records may not all be listed yet. */
  const staleKnowledgePending = computed<PendingReason | undefined>(() =>
    staleQuery.data.value?.outcome === "knowledge" ? staleQuery.data.value.completeness?.reason : undefined,
  );
  const conventionCounts = computed<Record<string, number>>(() => {
    const counts: Record<string, number> = {};
    for (const item of conventionsQuery.data.value ?? []) {
      counts[item.projectId] = (counts[item.projectId] ?? 0) + 1;
    }
    return counts;
  });
  /** The record the history panel shows, with how much later work changed what it covers. */
  const openedKnowledge = computed(() =>
    historyQuery.data.value?.outcome === "knowledge_history" ? historyQuery.data.value.knowledge : undefined,
  );
  const openedKnowledgePending = computed<PendingReason | undefined>(() =>
    historyQuery.data.value?.outcome === "knowledge_history" ? historyQuery.data.value.completeness?.reason : undefined,
  );
  const knowledgeHistory = computed<KnowledgeAuditRecord[]>(() =>
    historyQuery.data.value?.outcome === "knowledge_history"
      ? [...historyQuery.data.value.history.items, ...historyExtraAudit.value]
      : [],
  );
  const knowledgeFeedback = computed<KnowledgeFeedbackRecord[]>(() =>
    historyQuery.data.value?.outcome === "knowledge_history"
      ? [...historyQuery.data.value.feedback.items, ...historyExtraFeedback.value]
      : [],
  );
  /** Every report the open Knowledge's list holds, withdrawn ones too, as counted with the first page. */
  const knowledgeFeedbackTotal = computed(() =>
    historyQuery.data.value?.outcome === "knowledge_history" ? historyQuery.data.value.feedback.total : undefined,
  );
  /** Every change of the open Knowledge, as counted with the first page. */
  const knowledgeHistoryTotal = computed(() =>
    historyQuery.data.value?.outcome === "knowledge_history" ? historyQuery.data.value.history.total : undefined,
  );
  const knowledgeHistoryHasMore = computed(() => Boolean(historyAuditCursor.value));
  const knowledgeFeedbackHasMore = computed(() => Boolean(historyFeedbackCursor.value));
  const knowledgeHistoryPageLoading = computed(() => historyPageLoading.value);
  const knowledgeHistoryPageError = computed(() => historyPageError.value);
  /** Only the first read: a background one must not take the sections away, or the ones a person opened close. */
  const knowledgeHistoryLoading = computed(() => historyQuery.isLoading.value && historyQuery.data.value === undefined);
  const knowledgeHistoryError = computed(() => {
    if (historyQuery.error.value)
      return errorMessage(historyQuery.error.value, t("knowledge.couldNotLoadTheKnowledge"));
    const result = historyQuery.data.value;
    if (result?.outcome === "skipped") return result.reason;
    return result?.outcome === "not_found" ? t("knowledge.knowledgeGone") : "";
  });
  /** The history could not be read, which says nothing about whether the record exists. */
  const knowledgeHistoryUnread = computed(() => Boolean(historyQuery.error.value));
  const candidates = candidatePages.items;
  const candidatesTotal = computed(() => candidatePages.first.value?.total);
  const candidatesHasMore = computed(() => candidatePages.hasMore.value);
  const candidatesLoadingMore = computed(() => candidatePages.loading.value);
  const candidatesMoreError = computed(() => candidatePages.error.value);
  const candidatesCheckedNothing = computed(() => candidatePages.checkedNothing.value);
  const openCandidateRequests = computed(() =>
    candidatesQuery.data.value?.outcome === "knowledge_candidates"
      ? (candidatesQuery.data.value.openRequests ?? [])
      : [],
  );
  const elsewhereCandidateRequests = computed(() =>
    candidatesQuery.data.value?.outcome === "knowledge_candidates"
      ? (candidatesQuery.data.value.elsewhereRequests ?? [])
      : [],
  );
  const candidateBacklog = computed(() =>
    candidatesQuery.data.value?.outcome === "knowledge_candidates" ? (candidatesQuery.data.value.backlog ?? []) : [],
  );
  const candidateRequesting = computed(
    () => requestKnowledgeCandidatesMutation.isLoading.value || cancelCandidateRequestMutation.isLoading.value,
  );
  const candidatesError = computed(() =>
    candidatesQuery.error.value
      ? errorMessage(candidatesQuery.error.value, t("knowledge.couldNotLoadKnowledgeCandidates"))
      : "",
  );
  const candidatesLoading = computed(() => candidatesQuery.isLoading.value && !candidatesQuietRefresh.value);
  const candidatesLoaded = computed(() => candidatesQuery.data.value !== undefined);

  watch(
    () => historyQuery.data.value,
    (firstPage) => {
      historyGeneration.value += 1;
      historyExtraAudit.value = [];
      historyExtraFeedback.value = [];
      historyPageRequest.value = undefined;
      historyPageLoading.value = false;
      historyPageError.value = "";
      const loaded = firstPage?.outcome === "knowledge_history" ? firstPage : undefined;
      historyAuditCursor.value = nextCursorOf(loaded?.history.completeness);
      historyFeedbackCursor.value = nextCursorOf(loaded?.feedback.completeness);
    },
  );

  function setCandidatesActive(active: boolean): void {
    candidatesEnabled.value = active;
  }

  function setKnowledgeListActive(active: boolean): void {
    // Before the list is shown, so that a length the address gave with a search is kept.
    if (active) appliedKnowledgeQuery.value = knowledgeQuery.value.trim();
    listEnabled.value = active;
  }

  function setStaleKnowledgeActive(active: boolean, projectId = ""): void {
    staleEnabled.value = active;
    staleProjectId.value = projectId;
  }

  function setConventionsActive(active: boolean): void {
    conventionsEnabled.value = active;
  }

  function loadKnowledge(): void {
    listEnabled.value = true;
    appliedKnowledgeQuery.value = knowledgeQuery.value.trim();
  }

  async function retryKnowledge(): Promise<void> {
    try {
      await list.reload();
    } catch (error) {
      if (!useApi().isAbortError(error)) return;
    }
  }

  async function updateKnowledge(
    input: OnScreen<UpdateKnowledgeByPersonInput>,
  ): Promise<UpdateKnowledgeByPersonResult> {
    return await updateKnowledgeMutation.mutateAsync(input);
  }

  async function setKnowledgeConvention(
    input: OnScreen<SetKnowledgeConventionInput>,
  ): Promise<SetKnowledgeConventionResult> {
    return await setConventionMutation.mutateAsync(input);
  }

  async function loadKnowledgeHistory(knowledgeId: string, projectRoot: string): Promise<KnowledgeRecord | undefined> {
    historyKnowledgeId.value = knowledgeId;
    historyProjectRoot.value = projectRoot;
    historyEnabled.value = true;
    // A failure stays on the query, where `knowledgeHistoryError` shows it.
    const answer = await queryAnswer(queryCache, historyQuery, historyKey()).catch(() => undefined);
    const current = historyKnowledgeId.value === knowledgeId && historyProjectRoot.value === projectRoot;
    return current && answer?.outcome === "knowledge_history" ? answer.knowledge : undefined;
  }

  async function loadMoreKnowledgeHistory(list: KnowledgeHistoryList): Promise<void> {
    const cursor = list === "history" ? historyAuditCursor.value : historyFeedbackCursor.value;
    if (!cursor || historyPageLoading.value) return;
    const generation = historyGeneration.value;
    historyPageError.value = "";
    historyPageRequest.value = { list, cursor };
    historyPageLoading.value = true;
    await nextTick();
    try {
      const response = await historyPageQuery.refetch(true);
      if (generation !== historyGeneration.value || response.status !== "success") return;
      const page = response.data;
      if (page.outcome === "invalid_cursor") {
        historyPageError.value = t("knowledge.historyChangedReload");
        return;
      }
      if (page.outcome !== "knowledge_history_page") {
        historyPageError.value = page.outcome === "skipped" ? page.reason : t("knowledge.knowledgeGone");
        return;
      }
      if (page.list === "history") {
        historyExtraAudit.value = [...historyExtraAudit.value, ...page.items];
        historyAuditCursor.value = nextCursorOf(page.completeness);
      } else {
        historyExtraFeedback.value = [...historyExtraFeedback.value, ...page.items];
        historyFeedbackCursor.value = nextCursorOf(page.completeness);
      }
    } catch (error) {
      if (generation === historyGeneration.value && !useApi().isAbortError(error)) {
        historyPageError.value = errorMessage(error, t("knowledge.couldNotLoadTheKnowledge"));
      }
    } finally {
      if (generation === historyGeneration.value) historyPageLoading.value = false;
    }
  }

  function closeKnowledgeHistory(): void {
    historyEnabled.value = false;
    historyKnowledgeId.value = "";
    historyProjectRoot.value = "";
  }

  async function loadCandidates(projectRoot?: string, quiet = false): Promise<void> {
    candidateProjectRoot.value = projectRoot;
    candidatesEnabled.value = true;
    candidatesQuietRefresh.value = quiet;
    if (!quiet) return;
    try {
      await candidatesQuery.refetch(true);
    } catch (error) {
      if (!useApi().isAbortError(error)) return;
    } finally {
      candidatesQuietRefresh.value = false;
    }
  }

  async function requestKnowledgeCandidates(
    projectRoot: string,
    refreshProjectRoot?: string,
  ): Promise<RequestKnowledgeCandidatesResult> {
    return await requestKnowledgeCandidatesMutation.mutateAsync({ projectRoot, refreshProjectRoot });
  }

  async function cancelKnowledgeCandidateRequest(requestId: string): Promise<CancelKnowledgeCandidateRequestResult> {
    return await cancelCandidateRequestMutation.mutateAsync(requestId);
  }

  async function decideKnowledgeCandidate(
    input: DecideKnowledgeCandidateInput,
    projectRoot?: string,
  ): Promise<DecideKnowledgeCandidateResult> {
    return await decideKnowledgeCandidateMutation.mutateAsync({ input, projectRoot });
  }

  return {
    knowledgeItems,
    knowledgeRows: list.rows,
    knowledgeFoot: list.foot,
    loadMoreKnowledge: list.loadMore,
    knowledgeQuery,
    knowledgeKind,
    knowledgeProjectId,
    knowledgeStatus,
    knowledgeConvention,
    knowledgePossiblyStale,
    knowledgeUnreported,
    conventionCounts,
    knowledgeTotals,
    knowledgeLoading,
    knowledgeLoaded,
    knowledgeSettled,
    knowledgePending,
    knowledgeError,
    setKnowledgeListActive,
    setCandidatesActive,
    setConventionsActive,
    staleKnowledge,
    staleKnowledgeTotal,
    staleKnowledgeSettled,
    staleKnowledgeError,
    staleKnowledgePending,
    setStaleKnowledgeActive,
    loadKnowledge,
    retryKnowledge,
    updateKnowledge,
    setKnowledgeConvention,
    openedKnowledge,
    openedKnowledgePending,
    knowledgeHistory,
    knowledgeFeedback,
    knowledgeHistoryTotal,
    knowledgeHistoryHasMore,
    knowledgeFeedbackHasMore,
    knowledgeFeedbackTotal,
    knowledgeHistoryPageLoading,
    knowledgeHistoryPageError,
    loadMoreKnowledgeHistory,
    knowledgeHistoryLoading,
    knowledgeHistoryError,
    knowledgeHistoryUnread,
    loadKnowledgeHistory,
    closeKnowledgeHistory,
    candidates,
    candidatesTotal,
    candidatesHasMore,
    candidatesLoadingMore,
    candidatesMoreError,
    candidatesCheckedNothing,
    loadMoreCandidates: candidatePages.loadMore,
    openCandidateRequests,
    candidateProjectRoot,
    elsewhereCandidateRequests,
    candidateBacklog,
    candidateRequesting,
    candidatesLoading,
    candidatesLoaded,
    candidatesError,
    loadCandidates,
    requestKnowledgeCandidates,
    cancelKnowledgeCandidateRequest,
    decideKnowledgeCandidate,
  };
});
