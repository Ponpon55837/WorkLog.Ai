import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { WaitingKnowledgeResult } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { queryKeys } from "./query-keys";

/** A project that is not tracked has nothing that waits. */
function totalOf(answer: WaitingKnowledgeResult | undefined): number | undefined {
  return answer?.outcome === "skipped" ? 0 : answer?.total;
}

/**
 * How much waits for an answer in 工作知識: the number beside the navigation, over all projects, and that of its 待確認
 * tab, over the project chosen there. The server counts both the same way, without what is put away.
 */
export const useWorkKnowledgePendingStore = defineStore("work-knowledge-pending", () => {
  const tabProjectId = ref("");
  const everyProjectQuery = useQuery<WaitingKnowledgeResult>({
    key: () => [...queryKeys.attention.waitingKnowledge, "all"],
    query: ({ signal }) => useApi().client.getWaitingKnowledge(undefined, signal),
  });
  const projectQuery = useQuery<WaitingKnowledgeResult>({
    key: () => [...queryKeys.attention.waitingKnowledge, tabProjectId.value],
    enabled: () => tabProjectId.value !== "",
    query: ({ signal }) => useApi().client.getWaitingKnowledge(tabProjectId.value, signal),
  });

  const pendingTotal = computed(() => totalOf(everyProjectQuery.data.value));
  const tabAnswer = computed(() => (tabProjectId.value ? projectQuery : everyProjectQuery).data.value);
  const tabTotal = computed(() => totalOf(tabAnswer.value));
  /** Each list of the tab; none while it is not known. */
  const tabLists = computed(() => (tabAnswer.value?.outcome === "waiting_knowledge" ? tabAnswer.value : undefined));
  /** Everything the tab lists, put away or not: what its reader steps through. */
  const tabListed = computed(() => {
    const { decisions, candidates, stale } = tabLists.value ?? {};
    return decisions && candidates && stale ? decisions.listed + candidates.listed + stale.listed : undefined;
  });

  return { tabProjectId, pendingTotal, tabTotal, tabLists, tabListed };
});
