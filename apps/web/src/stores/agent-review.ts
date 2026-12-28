import { computed, ref } from "vue";
import { useMutation, useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { openRequestStatuses } from "@work-intelligence/core";
import type {
  AgentReviewedKnowledge,
  AgentReviewedKnowledgeListResult,
  AgentReviewPendingListResult,
  AgentReviewPendingProject,
  AgentReviewRequest,
  AgentReviewRequestListResult,
  AgentReviewRequestQuery,
  CreateAgentReviewRequestInput,
  KnowledgeCandidate,
  KnowledgeCandidateListResult,
  OverturnAgentReviewInput,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useCursorPages } from "../composables/useCursorPages";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

export type AgentReviewListFilter = "pending" | "agent";

/** The requests this computer can work on, newest first: one page of each of their statuses. */
async function listOpenRequests(
  page: Omit<AgentReviewRequestQuery, "status">,
  signal: AbortSignal,
): Promise<AgentReviewRequest[]> {
  const { client } = useApi();
  const lists = await Promise.all(
    openRequestStatuses("agent_review_requests").map((status) =>
      client.listAgentReviewRequests({ ...page, status }, signal),
    ),
  );
  return lists
    .flatMap((list) => (list.outcome === "agent_review_requests" ? list.requests : []))
    .sort((left, right) => right.requestedAt.localeCompare(left.requestedAt));
}

export const useAgentReviewStore = defineStore("agent-review", () => {
  const queryCache = useQueryCache();
  const active = ref(false);
  const filter = ref<AgentReviewListFilter>("pending");
  const projectId = ref("");
  const knowledgeActive = ref(false);
  const projectRoot = ref<string | undefined>();
  const createKeys = new Map<string, string>();

  const latestQuery = useQuery<AgentReviewRequestListResult>({
    key: () => [...queryKeys.agentReview.requests, { projectId: projectId.value }],
    enabled: () => active.value && Boolean(projectId.value),
    query: ({ signal }) =>
      useApi().client.listAgentReviewRequests({ projectId: projectId.value, page: 1, pageSize: 1 }, signal),
  });
  // Asked for by itself: the project's newest request can be another computer's, or finished there.
  const openRequestQuery = useQuery<AgentReviewRequest[]>({
    key: () => [...queryKeys.agentReview.requests, "open", { projectId: projectId.value }],
    enabled: () => active.value && Boolean(projectId.value),
    query: ({ signal }) => listOpenRequests({ projectId: projectId.value, page: 1, pageSize: 1 }, signal),
  });
  const openRequestsQuery = useQuery<AgentReviewRequest[]>({
    key: () => [...queryKeys.agentReview.requests, "open", "with-failed"],
    enabled: active,
    query: ({ signal }) => listOpenRequests({ page: 1, pageSize: 20 }, signal),
  });
  const pendingQuery = useQuery<AgentReviewPendingListResult>({
    key: () => queryKeys.agentReview.pending,
    enabled: active,
    query: ({ signal }) => useApi().client.listAgentReviewPending(signal),
  });
  const completedRequestQuery = useQuery<AgentReviewRequestListResult>({
    key: () => [...queryKeys.agentReview.requests, { projectId: projectId.value, status: "completed" }],
    enabled: () => active.value && Boolean(projectId.value),
    query: ({ signal }) =>
      useApi().client.listAgentReviewRequests(
        { projectId: projectId.value, status: "completed", page: 1, pageSize: 1 },
        signal,
      ),
  });
  const reviewedCandidatesQuery = useQuery<KnowledgeCandidateListResult>({
    key: () => [...queryKeys.agentReview.candidates, projectRoot.value ?? "all"],
    enabled: () => active.value && filter.value === "agent",
    query: ({ signal }) => useApi().client.listKnowledgeCandidates(projectRoot.value, signal, "agent"),
  });
  const reviewedCandidatePages = useCursorPages<KnowledgeCandidate>({
    key: () => [...queryKeys.agentReview.candidates, projectRoot.value ?? "all"],
    firstPage: () =>
      reviewedCandidatesQuery.data.value?.outcome === "knowledge_candidates"
        ? reviewedCandidatesQuery.data.value
        : undefined,
    loadPage: async (cursor, signal) => {
      const page = await useApi().client.listKnowledgeCandidates(projectRoot.value, signal, "agent", { cursor });
      if (page.outcome === "knowledge_candidates") return page;
      return { message: page.outcome === "invalid_cursor" ? t("knowledge.candidatesChangedReload") : page.reason };
    },
    failureMessage: () => t("knowledge.couldNotLoadKnowledgeCandidates"),
  });
  const reviewedKnowledgeQuery = useQuery<AgentReviewedKnowledgeListResult>({
    key: () => [...queryKeys.agentReview.knowledge, projectRoot.value ?? "all"],
    enabled: () => active.value && knowledgeActive.value,
    query: ({ signal }) => useApi().client.listAgentReviewedKnowledge(projectRoot.value, signal),
  });
  const reviewedKnowledgePages = useCursorPages<AgentReviewedKnowledge>({
    key: () => [...queryKeys.agentReview.knowledge, projectRoot.value ?? "all"],
    firstPage: () =>
      reviewedKnowledgeQuery.data.value?.outcome === "agent_reviewed_knowledge"
        ? reviewedKnowledgeQuery.data.value
        : undefined,
    loadPage: async (cursor, signal) => {
      const page = await useApi().client.listAgentReviewedKnowledge(projectRoot.value, signal, { cursor });
      if (page.outcome === "agent_reviewed_knowledge") return page;
      return { message: page.outcome === "invalid_cursor" ? t("knowledge.candidatesChangedReload") : page.reason };
    },
    failureMessage: () => t("knowledge.couldNotLoadAgentReviewedKnowledge"),
  });

  const createMutation = useMutation({
    mutation: (input: CreateAgentReviewRequestInput) => useApi().client.createAgentReviewRequest(input),
    onSuccess: () =>
      Promise.allSettled([
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
        queryCache.invalidateQueries({ key: queryKeys.agentReview.root }),
      ]),
  });
  const cancelMutation = useMutation({
    mutation: (requestId: string) => useApi().client.cancelAgentReviewRequest(requestId),
    onSuccess: () =>
      Promise.allSettled([
        queryCache.invalidateQueries({ key: queryKeys.attention.list }),
        queryCache.invalidateQueries({ key: queryKeys.agentReview.root }),
      ]),
  });
  const overturnMutation = useMutation({
    mutation: (input: OverturnAgentReviewInput) => useApi().client.overturnAgentReview(input),
    onSuccess: async (result) => {
      if (result.outcome !== "agent_review_overturned") return;
      await refreshAfterOverturn();
    },
  });

  const openRequest = computed(() =>
    openRequestQuery.data.value?.find((request) => request.projectId === projectId.value),
  );
  /** The request this computer can work on, else the newest one unless it was cancelled. */
  const shownRequest = computed<AgentReviewRequest | undefined>(() => {
    if (openRequest.value) return openRequest.value;
    const result = latestQuery.data.value;
    const request = result?.outcome === "agent_review_requests" ? result.requests[0] : undefined;
    return request && request.projectId === projectId.value && request.status !== "cancelled" ? request : undefined;
  });
  const latestCompletedRequest = computed<AgentReviewRequest | undefined>(() => {
    const result = completedRequestQuery.data.value;
    const request = result?.outcome === "agent_review_requests" ? result.requests[0] : undefined;
    return request && request.projectId === projectId.value && request.status === "completed" ? request : undefined;
  });
  const hasOpenRequest = computed(() => openRequest.value !== undefined);
  const openRequests = computed(() => openRequestsQuery.data.value ?? []);
  const openRequestsLoaded = computed(() => openRequestsQuery.data.value !== undefined);
  const pendingProjects = computed<AgentReviewPendingProject[]>(() => pendingQuery.data.value?.projects ?? []);
  const pendingLoaded = computed(() => pendingQuery.data.value !== undefined);
  const openRequestsError = computed(() =>
    openRequestsQuery.error.value
      ? errorMessage(openRequestsQuery.error.value, t("knowledge.couldNotLoadAgentReview"))
      : "",
  );
  const pendingError = computed(() =>
    pendingQuery.error.value ? errorMessage(pendingQuery.error.value, t("knowledge.couldNotLoadAgentReview")) : "",
  );
  const requestLoaded = computed(
    () => latestQuery.data.value !== undefined && openRequestQuery.data.value !== undefined,
  );
  const requestError = computed(() => {
    const error = latestQuery.error.value ?? openRequestQuery.error.value;
    return error ? errorMessage(error, t("knowledge.couldNotLoadAgentReview")) : "";
  });
  const skipped = computed(() => latestQuery.data.value?.outcome === "skipped");
  const reviewedCandidates = computed<KnowledgeCandidate[]>(() =>
    reviewedCandidatesQuery.data.value?.outcome === "knowledge_candidates"
      ? [...reviewedCandidatesQuery.data.value.items, ...reviewedCandidatePages.more.value]
      : [],
  );
  const reviewedCandidateTotal = computed(() =>
    reviewedCandidatesQuery.data.value?.outcome === "knowledge_candidates"
      ? reviewedCandidatesQuery.data.value.total
      : 0,
  );
  const reviewedCandidatesHasMore = computed(() => reviewedCandidatePages.hasMore.value);
  const reviewedCandidatesLoadingMore = computed(() => reviewedCandidatePages.loading.value);
  const reviewedCandidatesMoreError = computed(() => reviewedCandidatePages.error.value);
  const reviewedCandidatesCheckedNothing = computed(() => reviewedCandidatePages.checkedNothing.value);
  const reviewedCandidatesLoaded = computed(() => reviewedCandidatesQuery.data.value !== undefined);
  const reviewedCandidatesLoading = computed(() => reviewedCandidatesQuery.isLoading.value);
  const reviewedCandidatesError = computed(() =>
    reviewedCandidatesQuery.error.value
      ? errorMessage(reviewedCandidatesQuery.error.value, t("knowledge.couldNotLoadKnowledgeCandidates"))
      : "",
  );
  const reviewedKnowledge = computed<AgentReviewedKnowledge[]>(() =>
    reviewedKnowledgeQuery.data.value?.outcome === "agent_reviewed_knowledge"
      ? [...reviewedKnowledgeQuery.data.value.items, ...reviewedKnowledgePages.more.value]
      : [],
  );
  const reviewedKnowledgeTotal = computed(() =>
    reviewedKnowledgeQuery.data.value?.outcome === "agent_reviewed_knowledge"
      ? (reviewedKnowledgeQuery.data.value.total ?? 0)
      : 0,
  );
  const reviewedKnowledgeHasMore = computed(() => reviewedKnowledgePages.hasMore.value);
  const reviewedKnowledgeLoadingMore = computed(() => reviewedKnowledgePages.loading.value);
  const reviewedKnowledgeMoreError = computed(() => reviewedKnowledgePages.error.value);
  const reviewedKnowledgeCheckedNothing = computed(() => reviewedKnowledgePages.checkedNothing.value);
  const reviewedKnowledgeLoaded = computed(() => reviewedKnowledgeQuery.data.value !== undefined);
  const reviewedKnowledgeError = computed(() =>
    reviewedKnowledgeQuery.error.value
      ? errorMessage(reviewedKnowledgeQuery.error.value, t("knowledge.couldNotLoadAgentReviewedKnowledge"))
      : "",
  );

  async function reloadOverview(): Promise<void> {
    await Promise.allSettled([openRequestsQuery.refetch(true), pendingQuery.refetch(true)]);
  }

  function setScope(nextProjectId: string, nextProjectRoot: string | undefined): void {
    projectId.value = nextProjectId;
    projectRoot.value = nextProjectRoot;
  }

  function setActive(value: boolean): void {
    active.value = value;
  }

  function setKnowledgeActive(value: boolean): void {
    knowledgeActive.value = value;
  }

  /** A retry after a failed attempt reuses the key, so the server never opens two requests for one click. */
  async function createRequest(targetProjectId: string) {
    const idempotencyKey = createKeys.get(targetProjectId) ?? crypto.randomUUID();
    createKeys.set(targetProjectId, idempotencyKey);
    const result = await createMutation.mutateAsync({ projectId: targetProjectId, idempotencyKey });
    createKeys.delete(targetProjectId);
    return result;
  }

  async function cancelRequest(requestId: string) {
    return cancelMutation.mutateAsync(requestId);
  }

  async function overturn(input: OverturnAgentReviewInput) {
    return overturnMutation.mutateAsync(input);
  }

  /**
   * Reloads everything an overturn can change. Also used after an overturn refused because the list was out of date.
   * Refreshes can be superseded by SSE; their errors do not undo a committed overturn.
   */
  async function refreshAfterOverturn(): Promise<void> {
    await Promise.allSettled([
      queryCache.invalidateQueries({ key: queryKeys.attention.list }),
      queryCache.invalidateQueries({ key: queryKeys.agentReview.root }),
      queryCache.invalidateQueries({ key: queryKeys.sessionDecisions.list }),
      queryCache.invalidateQueries({ key: queryKeys.knowledge.candidates }),
      queryCache.invalidateQueries({ key: queryKeys.knowledge.list }),
      queryCache.invalidateQueries({ key: queryKeys.agentReview.knowledge }),
      queryCache.invalidateQueries({ key: queryKeys.sessions.detail }),
      queryCache.invalidateQueries({ key: queryKeys.reports.report }),
      queryCache.invalidateQueries({ key: queryKeys.commandPalette.search }),
      queryCache.invalidateQueries({ key: queryKeys.views.graph }),
    ]);
  }

  return {
    active,
    filter,
    projectId,
    projectRoot,
    shownRequest,
    latestCompletedRequest,
    hasOpenRequest,
    openRequests,
    openRequestsLoaded,
    pendingProjects,
    pendingLoaded,
    openRequestsError,
    pendingError,
    reloadOverview,
    requestLoaded,
    requestError,
    skipped,
    reviewedCandidates,
    reviewedCandidateTotal,
    reviewedCandidatesHasMore,
    reviewedCandidatesLoadingMore,
    reviewedCandidatesMoreError,
    reviewedCandidatesCheckedNothing,
    loadMoreReviewedCandidates: reviewedCandidatePages.loadMore,
    reviewedCandidatesLoaded,
    reviewedCandidatesLoading,
    reviewedCandidatesError,
    reviewedKnowledge,
    reviewedKnowledgeTotal,
    reviewedKnowledgeHasMore,
    reviewedKnowledgeLoadingMore,
    reviewedKnowledgeMoreError,
    reviewedKnowledgeCheckedNothing,
    loadMoreReviewedKnowledge: reviewedKnowledgePages.loadMore,
    reviewedKnowledgeLoaded,
    reviewedKnowledgeError,
    setScope,
    setActive,
    setKnowledgeActive,
    createRequest,
    cancelRequest,
    overturn,
    refreshAfterOverturn,
  };
});
