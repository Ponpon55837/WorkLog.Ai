import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type {
  ListSessionDecisionsInput,
  ReviewSessionDecisionInput,
  SessionDecisionListQueryResult,
} from "@work-intelligence/core";
import type { ApiClient } from "../api/client";
import { useApi } from "../composables/useApi";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { useWrite } from "./api-write";
import { useAgentReviewStore } from "./agent-review";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

const MAX_LISTED_DECISIONS = 200;
const DECISION_REVIEW_CONCURRENCY = 4;

type DecisionBatchResult = {
  reviewedIds: string[];
  /** Ids the API no longer knows, that moved out of tracking or that somebody else reviewed first. */
  skippedIds: string[];
  failedIds: string[];
  failure?: Error;
};

export const useSessionDecisionsStore = defineStore("session-decisions", () => {
  const agentReviewStore = useAgentReviewStore();
  const listEnabled = ref(false);
  const projectRoot = ref<string | undefined>();
  const status = computed<ListSessionDecisionsInput["status"]>(() =>
    agentReviewStore.filter === "agent" ? "agent_reviewed" : "pending",
  );
  const limit = ref(MAX_LISTED_DECISIONS);

  function listScope(): ListSessionDecisionsInput {
    return {
      projectRoot: projectRoot.value,
      status: status.value,
      ...(status.value === "agent_reviewed" ? { retired: "include" as const } : {}),
      limit: limit.value,
    };
  }

  const listQuery = useQuery<SessionDecisionListQueryResult>({
    key: () => [...queryKeys.sessionDecisions.list, listScope()],
    enabled: listEnabled,
    query: ({ signal }) => useApi().client.listSessionDecisions(listScope(), signal),
  });
  const reviewMutation = useWrite("reviewSessionDecision", {
    send: (write, input: ReviewSessionDecisionInput) => write(input),
  });
  const batchMutation = useWrite("reviewSessionDecision", { send: runDecisionBatch });

  const decisions = computed(() =>
    listQuery.data.value?.outcome === "session_decisions" ? listQuery.data.value.items : [],
  );
  const pendingCount = computed(() =>
    listQuery.data.value?.outcome === "session_decisions" ? listQuery.data.value.pendingCount : 0,
  );
  /** The list answers with its newest `MAX_LISTED_DECISIONS` and nothing reads one by its id: more may be waiting. */
  const decisionsPartial = computed(
    () =>
      decisions.value.length >= MAX_LISTED_DECISIONS &&
      (status.value === "agent_reviewed" || pendingCount.value > decisions.value.length),
  );
  const decisionsLoading = computed(() => listQuery.isLoading.value);
  const decisionsLoaded = computed(() => listQuery.data.value !== undefined);
  const decisionsError = computed(() => {
    if (listQuery.error.value) return errorMessage(listQuery.error.value, t("knowledge.couldNotLoadAgentAutonomous"));
    const result = listQuery.data.value;
    return result?.outcome === "skipped" ? (result.reason ?? t("common.trackingIsNotEnabledFor")) : "";
  });

  function setListActive(active: boolean, root?: string): void {
    listEnabled.value = active;
    projectRoot.value = root;
  }

  async function reload(): Promise<void> {
    listEnabled.value = true;
    await listQuery.refetch(true);
  }

  async function reviewDecision(input: ReviewSessionDecisionInput) {
    return reviewMutation.mutateAsync(input);
  }

  /** Reviews with bounded concurrency, since the API has no batch endpoint; one refresh covers the whole run. */
  async function runDecisionBatch(
    write: ApiClient["reviewSessionDecision"],
    inputs: ReviewSessionDecisionInput[],
  ): Promise<DecisionBatchResult> {
    const result: DecisionBatchResult = { reviewedIds: [], skippedIds: [], failedIds: [] };
    let next = 0;
    async function work(): Promise<void> {
      for (let input = inputs[next++]; input && !result.failure; input = inputs[next++]) {
        try {
          const reviewed = await write(input);
          if (reviewed.outcome === "session_decision_reviewed") result.reviewedIds.push(input.decisionId);
          else result.skippedIds.push(input.decisionId);
        } catch (error) {
          result.failedIds.push(input.decisionId);
          result.failure ??= error instanceof Error ? error : new Error(String(error));
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(DECISION_REVIEW_CONCURRENCY, inputs.length) }, work));
    return result;
  }

  async function reviewDecisions(inputs: ReviewSessionDecisionInput[]): Promise<DecisionBatchResult> {
    return batchMutation.mutateAsync(inputs);
  }

  return {
    decisions,
    pendingCount,
    decisionsPartial,
    decisionsLoading,
    decisionsLoaded,
    decisionsError,
    listEnabled,
    setListActive,
    reload,
    reviewDecision,
    reviewDecisions,
  };
});
