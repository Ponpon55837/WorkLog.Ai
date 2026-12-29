import { defineStore } from "pinia";
import { computed } from "vue";
import type {
  KnowledgeCandidateListResult,
  KnowledgeSearchResult,
  SessionDecisionListQueryResult,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { waitingKnowledge } from "../utils/waiting-knowledge";
import { queryKeys } from "./query-keys";

/** How many records wait for an answer in 工作知識 across all projects: what its 待確認 tab counts for all of them. */
export const useWorkKnowledgePendingStore = defineStore("work-knowledge-pending", () => {
  const decisionsQuery = useQuery<SessionDecisionListQueryResult>({
    key: () => [...queryKeys.sessionDecisions.pendingTotal],
    query: ({ signal }) => useApi().client.listSessionDecisions({ status: "pending", limit: 1 }, signal),
  });
  // Its own entry under the candidates prefix: every candidate decision refreshes it, yet the candidates list keeps its own loading timing.
  const candidatesQuery = useQuery<KnowledgeCandidateListResult>({
    key: () => [...queryKeys.knowledge.candidatesPendingTotal],
    query: ({ signal }) => useApi().client.listKnowledgeCandidates(undefined, signal, undefined, { limit: 1 }),
  });

  const staleQuery = useQuery<KnowledgeSearchResult>({
    key: () => queryKeys.knowledge.stalePendingTotal,
    query: ({ signal }) =>
      useApi().client.searchKnowledge({ status: "active", possiblyStale: true, page: 1, pageSize: 1 }, signal),
  });

  const pendingTotal = computed(() =>
    waitingKnowledge({
      decisions: decisionsQuery.data.value,
      candidates: candidatesQuery.data.value,
      stale: staleQuery.data.value,
    }),
  );

  return { pendingTotal };
});
