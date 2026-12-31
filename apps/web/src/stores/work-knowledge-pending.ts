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
 * How much waits for an answer in 工作知識: the number of its 待確認 tab, over the project chosen there or over all of
 * them, without what is put away.
 */
export const useWorkKnowledgePendingStore = defineStore("work-knowledge-pending", () => {
  /** What the open page counts; null while it is closed, and an empty project is every project. */
  const scope = ref<{ projectId: string } | null>(null);
  const query = useQuery<WaitingKnowledgeResult>({
    key: () => [...queryKeys.attention.waitingKnowledge, scope.value],
    enabled: () => scope.value !== null,
    query: ({ signal }) => useApi().client.getWaitingKnowledge(scope.value?.projectId || undefined, signal),
  });

  const tabAnswer = query.data;
  const tabTotal = computed(() => totalOf(tabAnswer.value));
  /** Each list of the tab; none while it is not known. */
  const tabLists = computed(() => (tabAnswer.value?.outcome === "waiting_knowledge" ? tabAnswer.value : undefined));
  /** Everything the tab lists, put away or not: what its reader steps through. */
  const tabListed = computed(() => {
    const { decisions, candidates, stale } = tabLists.value ?? {};
    return decisions && candidates && stale ? decisions.listed + candidates.listed + stale.listed : undefined;
  });

  return { scope, tabTotal, tabLists, tabListed };
});
