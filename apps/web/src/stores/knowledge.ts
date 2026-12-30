import { useMutation, useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { computed, nextTick, ref, watch } from "vue";
import type {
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
  KnowledgeStatus,
  PageInfo,
  CancelKnowledgeCandidateRequestResult,
  RequestKnowledgeCandidatesResult,
  RecordKnowledgeInput,
  PendingReason,
  RecordKnowledgeResult,
  SetKnowledgeConventionResult,
  UpdateKnowledgeInput,
  UpdateKnowledgeResult,
} from "@work-intelligence/core";
import { errorMessage } from "../utils/format";
import { pageSizeToQuery, type ListPageSize } from "../utils/labels";
import { useApi } from "../composables/useApi";
import { nextCursorOf, useCursorPages } from "../composables/useCursorPages";
import { useQuery } from "../composables/useStoreQuery";
import { readEveryPage } from "./every-page";
import { queryAnswer } from "./query-answer";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export type KnowledgeChanges = Partial<
  Pick<KnowledgeRecord, "kind" | "title" | "body" | "tags" | "references" | "status" | "appliesTo">
> & { confirm?: true; seenContradictions?: string[] };

const emptyPageInfo: PageInfo = {
  page: 1,
  pageSize: 20,
  total: 0,
  totalPages: 1,
  from: 0,
  to: 0,
  hasPrevious: false,
  hasNext: false,
  truncated: false,
};

type KnowledgeCandidateDecision = { input: DecideKnowledgeCandidateInput; projectRoot?: string };
type KnowledgeCandidateRequestInput = { projectRoot: string; refreshProjectRoot?: string };
type KnowledgeHistoryList = "history" | "feedback";

const STALE_LISTED = 50;
const CONVENTION_PAGE = 100;

export const useKnowledgeStore = defineStore("knowledge", () => {
  const queryCache = useQueryCache();
  const listEnabled = ref(false);
  const conventionsEnabled = ref(false);
  const knowledgePage = ref(1);
  const knowledgePageSize = ref<ListPageSize>(10);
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
      page: knowledgePage.value,
      pageSize: knowledgePageSize.value,
    };
  }

  const listQuery = useQuery<KnowledgeSearchResult>({
    key: () => [...queryKeys.knowledge.list, knowledgeListScope()],
    enabled: listEnabled,
    placeholderData: (previousData) => previousData,
    query: ({ signal }): Promise<KnowledgeSearchResult> =>
      useApi().client.searchKnowledge(knowledgeListScope(), signal),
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
  const historyQuery = useQuery({
    key: () => [...queryKeys.knowledge.history, historyKnowledgeId.value, historyProjectRoot.value],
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
  const candidatePages = useCursorPages<KnowledgeCandidate>({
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

  const updateKnowledgeMutation = useMutation({
    mutation: (input: UpdateKnowledgeInput) => useApi().client.updateKnowledge(input.knowledgeId, input),
    onSuccess: async (result, input) => {
      if (result.outcome !== "knowledge_updated") return;
      // A read refresh must not turn a committed write into an editor failure.
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
        queryCache.invalidateQueries({ key: queryKeys.agentReview.root }),
        queryCache.invalidateQueries({ key: queryKeys.knowledge.list }),
        queryCache.invalidateQueries({ key: queryKeys.knowledge.conventions }),
        queryCache.invalidateQueries({ key: [...queryKeys.knowledge.history, input.knowledgeId] }),
        queryCache.invalidateQueries({ key: queryKeys.knowledge.fork }),
        queryCache.invalidateQueries({ key: queryKeys.commandPalette.search }),
        queryCache.invalidateQueries({ key: queryKeys.views.graph }),
      ]);
    },
  });
  const setConventionMutation = useMutation({
    mutation: (input: { knowledgeId: string; projectRoot: string; confirmed: boolean }) =>
      useApi().client.setKnowledgeConvention(input.knowledgeId, {
        projectRoot: input.projectRoot,
        confirmed: input.confirmed,
      }),
    onSettled: async (_result, _error, input) => {
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: queryKeys.knowledge.list }),
        queryCache.invalidateQueries({ key: queryKeys.attention.waitingKnowledge }),
        queryCache.invalidateQueries({ key: queryKeys.knowledge.conventions }),
        queryCache.invalidateQueries({ key: [...queryKeys.knowledge.history, input.knowledgeId] }),
      ]);
    },
  });
  const recordKnowledgeMutation = useMutation({
    mutation: (input: RecordKnowledgeInput) => useApi().client.recordKnowledge(input),
    onSuccess: async (result) => {
      if (result.outcome !== "knowledge_recorded") return;
      // A read refresh must not turn a committed write into an editor failure.
      await Promise.allSettled([
        queryCache.invalidateQueries({ key: queryKeys.knowledge.list }),
        queryCache.invalidateQueries({ key: queryKeys.attention.waitingKnowledge }),
        queryCache.invalidateQueries({ key: queryKeys.knowledge.fork }),
        queryCache.invalidateQueries({ key: queryKeys.commandPalette.search }),
        queryCache.invalidateQueries({ key: queryKeys.views.graph }),
      ]);
    },
  });
  const requestKnowledgeCandidatesMutation = useMutation({
    mutation: (input: KnowledgeCandidateRequestInput) => useApi().client.requestKnowledgeCandidates(input.projectRoot),
    onSuccess: async (_result, _input) => {
      await Promise.allSettled([queryCache.invalidateQueries({ key: queryKeys.knowledge.candidates })]);
    },
  });
  const cancelCandidateRequestMutation = useMutation({
    mutation: (requestId: string) => useApi().client.cancelKnowledgeCandidateRequest(requestId),
    onSuccess: async () => {
      await Promise.allSettled([queryCache.invalidateQueries({ key: queryKeys.knowledge.candidates })]);
    },
  });
  const decideKnowledgeCandidateMutation = useMutation({
    mutation: ({ input }: KnowledgeCandidateDecision) => useApi().client.decideKnowledgeCandidate(input),
    onSuccess: async (result, variables) => {
      if (result.outcome !== "knowledge_candidate_decided" && result.outcome !== "already_decided") return;
      const invalidations = [
        queryCache.invalidateQueries({ key: queryKeys.knowledge.candidates }),
        queryCache.invalidateQueries({ key: queryKeys.attention.waitingKnowledge }),
        queryCache.invalidateQueries({ key: queryKeys.agentReview.root }),
      ];
      if (variables.input.decision === "accept") {
        invalidations.push(queryCache.invalidateQueries({ key: queryKeys.knowledge.list }));
      }
      if (result.outcome === "knowledge_candidate_decided" && result.knowledge) {
        invalidations.push(
          queryCache.invalidateQueries({ key: queryKeys.commandPalette.search }),
          queryCache.invalidateQueries({ key: queryKeys.views.graph }),
        );
      }
      await Promise.allSettled(invalidations);
    },
  });

  const knowledgeItems = computed(() =>
    listQuery.data.value?.outcome === "knowledge" ? listQuery.data.value.items : [],
  );
  const knowledgePageInfo = computed(() =>
    listQuery.data.value?.outcome === "knowledge"
      ? listQuery.data.value.pageInfo
      : { ...emptyPageInfo, pageSize: pageSizeToQuery(knowledgePageSize.value) },
  );
  /**
   * How many records the list holds and, while a filter is on, how many of the status's records it leaves. The last
   * known pair stays, like the rows do, until both numbers of the new question are known.
   */
  const knowledgeTotals = computed<{ total: number; matched?: number } | undefined>((previous) => {
    if (listQuery.isPlaceholderData.value || listQuery.data.value?.outcome !== "knowledge") return previous;
    const listed = listQuery.data.value.pageInfo.total;
    if (!knowledgeNarrowed.value) return { total: listed };
    const all = baselineQuery.data.value;
    return all?.outcome === "knowledge" ? { total: all.pageInfo.total, matched: listed } : previous;
  });
  const knowledgeLoading = computed(() => listQuery.isLoading.value);
  const knowledgeLoaded = computed(() => listQuery.data.value !== undefined);
  const knowledgePending = computed<PendingReason | undefined>(() => {
    const data = listQuery.data.value;
    return data?.outcome === "knowledge" ? data.completeness?.reason : undefined;
  });
  const knowledgeError = computed(() => {
    if (listQuery.error.value) return errorMessage(listQuery.error.value, t("knowledge.couldNotLoadKnowledge"));
    const result = listQuery.data.value;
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
  /** Standing confirmations and contradictions of the open Knowledge: the record's exact counts, not the loaded rows. */
  const knowledgeFeedbackTotal = computed<number | undefined>(() => {
    const result = historyQuery.data.value;
    if (result?.outcome !== "knowledge_history") return undefined;
    return (result.knowledge.evidence?.confirmed ?? 0) + (result.knowledge.evidence?.contradicted ?? 0);
  });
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
    () =>
      !listQuery.isPlaceholderData.value && listQuery.data.value?.outcome === "knowledge"
        ? listQuery.data.value.pageInfo.page
        : undefined,
    (loadedPage) => {
      if (loadedPage !== undefined && knowledgePage.value !== loadedPage) knowledgePage.value = loadedPage;
    },
  );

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
    listEnabled.value = active;
    if (active) appliedKnowledgeQuery.value = knowledgeQuery.value.trim();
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
      await listQuery.refetch(true);
    } catch (error) {
      if (!useApi().isAbortError(error)) return;
    }
  }

  async function updateKnowledge(input: UpdateKnowledgeInput): Promise<UpdateKnowledgeResult> {
    return await updateKnowledgeMutation.mutateAsync(input);
  }

  async function setKnowledgeConvention(input: {
    knowledgeId: string;
    projectRoot: string;
    confirmed: boolean;
  }): Promise<SetKnowledgeConventionResult> {
    return await setConventionMutation.mutateAsync(input);
  }

  async function recordKnowledge(input: RecordKnowledgeInput): Promise<RecordKnowledgeResult> {
    return await recordKnowledgeMutation.mutateAsync(input);
  }

  async function loadKnowledgeHistory(knowledgeId: string, projectRoot: string): Promise<KnowledgeRecord | undefined> {
    historyKnowledgeId.value = knowledgeId;
    historyProjectRoot.value = projectRoot;
    historyEnabled.value = true;
    // A failure stays on the query, where `knowledgeHistoryError` shows it.
    const answer = await queryAnswer(historyQuery).catch(() => undefined);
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
    knowledgePage,
    knowledgePageSize,
    knowledgePageInfo,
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
    recordKnowledge,
    openedKnowledge,
    openedKnowledgePending,
    knowledgeHistory,
    knowledgeFeedback,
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
