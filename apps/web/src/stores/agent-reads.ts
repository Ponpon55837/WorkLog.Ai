import { computed, ref } from "vue";
import { defineStore, storeToRefs } from "pinia";
import type { AgentReadAuditPage, AgentReadReferences, AgentReadStats } from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { useGrowingList } from "../composables/useGrowingList";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { queryKeys } from "./query-keys";
import { useSessionsStore } from "./sessions";
import { t } from "../i18n";

export const useAgentReadsStore = defineStore("agent-reads", () => {
  const { selectedDetail } = storeToRefs(useSessionsStore());
  const listActive = ref(false);
  const projectId = ref("");
  const agent = ref("");

  const list = useGrowingList<AgentReadAuditPage>({
    key: () => [...queryKeys.agentReads.list, { projectId: projectId.value, agent: agent.value }],
    enabled: () => listActive.value,
    read: (page, pageSize, signal) =>
      useApi().client.listAgentReads(
        { projectId: projectId.value || undefined, agent: agent.value || undefined, page, pageSize },
        signal,
      ),
  });
  const statsQuery = useQuery<AgentReadStats>({
    key: () => [...queryKeys.agentReads.stats, { projectId: projectId.value, agent: agent.value }],
    enabled: listActive,
    placeholderData: (previousData) => previousData,
    query: ({ signal }) =>
      useApi().client.getAgentReadStats(
        { projectId: projectId.value || undefined, agentClient: agent.value || undefined },
        signal,
      ),
  });
  const selectedSessionId = computed(() => selectedDetail.value?.session.id);
  const sessionReadsQuery = useQuery<AgentReadReferences>({
    key: () => [...queryKeys.agentReads.session, selectedSessionId.value ?? null],
    enabled: computed(() => selectedSessionId.value !== undefined),
    query: ({ signal }) => {
      const sessionId = selectedSessionId.value;
      if (!sessionId) throw new Error("A Session must be selected before loading its Agent reads.");
      return useApi().client.getSessionAgentReads(sessionId, signal);
    },
  });

  const reads = computed(() => list.data.value?.items ?? []);
  const agentOptions = computed(() => list.data.value?.agents ?? []);
  const loaded = computed(() => list.data.value !== undefined);
  const error = computed(() =>
    list.error.value ? errorMessage(list.error.value, t("systemStatus.agentReadsCouldNotLoad")) : "",
  );
  const sessionReads = computed(() => sessionReadsQuery.data.value);
  const toolStats = computed(() => statsQuery.data.value?.tools ?? []);
  const statsLoaded = computed(() => statsQuery.data.value !== undefined);
  const statsError = computed(() =>
    statsQuery.error.value ? errorMessage(statsQuery.error.value, t("systemStatus.agentReadStatsCouldNotLoad")) : "",
  );

  function setListActive(active: boolean): void {
    listActive.value = active;
  }

  async function reloadStats(): Promise<void> {
    try {
      await statsQuery.refetch(true);
    } catch {
      // The query keeps the error and the view renders it.
    }
  }

  return {
    projectId,
    agent,
    rows: list.rows,
    foot: list.foot,
    loadMore: list.loadMore,
    reads,
    agentOptions,
    loaded,
    settled: list.settled,
    error,
    sessionReads,
    toolStats,
    statsLoaded,
    statsError,
    setListActive,
    reload: list.reload,
    reloadStats,
  };
});
