import { computed, ref } from "vue";
import { defineStore } from "pinia";
import {
  DECISION_FOLLOW_UP_STATES,
  type DecisionFollowUpCounts,
  type DecisionFollowUpState,
  type ListedSessionDecision,
  type ListSessionDecisionsInput,
  type SessionDecisionListResult,
} from "@work-intelligence/core";
import { useApi } from "../composables/useApi";
import { readFirstRowsByCursor, useGrowingList } from "../composables/useGrowingList";
import { useQuery } from "../composables/useStoreQuery";
import { errorMessage } from "../utils/format";
import { queryKeys } from "./query-keys";
import { t } from "../i18n";

/** One state, every decision the user made, or the decisions that do not say who made them. */
export type UserDecisionFilter = DecisionFollowUpState | "all" | "unspecified";

type UserDecisionCounts = DecisionFollowUpCounts & Record<"all" | "unspecified", number>;

async function readDecisions(
  input: ListSessionDecisionsInput,
  signal: AbortSignal,
): Promise<SessionDecisionListResult> {
  const answer = await useApi().client.listSessionDecisions(input, signal);
  if (answer.outcome === "session_decisions") return answer;
  throw new Error(answer.outcome === "skipped" ? t("common.trackingIsNotEnabledFor") : t("followUp.couldNotLoad"));
}

/** What the page's first answer counted, each by the server; "all" is every state together. */
function countsOf(answer: SessionDecisionListResult | undefined): UserDecisionCounts | undefined {
  if (!answer?.followUpCounts || answer.unspecifiedOriginCount === undefined) return undefined;
  const { followUpCounts, unspecifiedOriginCount } = answer;
  const all = DECISION_FOLLOW_UP_STATES.reduce((sum, state) => sum + followUpCounts[state], 0);
  return { ...followUpCounts, all, unspecified: unspecifiedOriginCount };
}

/** The decisions the user made, by what became of them. */
export const useUserDecisionsStore = defineStore("user-decisions", () => {
  const active = ref(false);
  const state = ref<UserDecisionFilter>("open");
  const projectId = ref("");
  const from = ref("");
  const to = ref("");

  /** What the counts are of too: they do not depend on the state chosen. */
  function narrowing(): Pick<ListSessionDecisionsInput, "projectId" | "from" | "to"> {
    return { projectId: projectId.value || undefined, from: from.value || undefined, to: to.value || undefined };
  }

  function listScope(): ListSessionDecisionsInput {
    const origin = state.value === "unspecified" ? "unspecified" : "user_requested";
    const followUp = state.value === "unspecified" || state.value === "all" ? undefined : state.value;
    return { ...narrowing(), origin, followUp, status: "all" };
  }

  const list = useGrowingList({
    key: () => [...queryKeys.sessionDecisions.list, "user", listScope()],
    enabled: () => active.value,
    readRows: async (rows, signal) => {
      const scope = listScope();
      const page = await readFirstRowsByCursor(rows, (cursor, limit) =>
        readDecisions({ ...scope, cursor, limit }, signal),
      );
      return { ...page, pageInfo: { total: page.total } };
    },
  });
  // Decisions without a source have no state, so their list does not count the states.
  const countsQuery = useQuery({
    key: () => [...queryKeys.sessionDecisions.list, "user-counts", narrowing()],
    enabled: () => active.value && state.value === "unspecified",
    query: ({ signal }) => readDecisions({ ...narrowing(), origin: "user_requested", status: "all", limit: 1 }, signal),
  });

  const decisions = computed<ListedSessionDecision[]>(() => list.data.value?.items ?? []);
  const loaded = computed(() => list.data.value !== undefined);
  const error = computed(() => (list.error.value ? errorMessage(list.error.value, t("followUp.couldNotLoad")) : ""));
  /** Kept while another state of the same decisions is read; none after a failed read, rather than old ones. */
  const heldCounts = computed<{ scope: string; counts: UserDecisionCounts } | undefined>((held) => {
    if (list.error.value || countsQuery.error.value) return undefined;
    const scope = JSON.stringify(narrowing());
    const answer = state.value === "unspecified" ? countsQuery.data.value : list.data.value;
    const counts = state.value === "unspecified" || list.settled.value ? countsOf(answer) : undefined;
    return counts ? { scope, counts } : held?.scope === scope ? held : undefined;
  });
  const counts = computed(() => heldCounts.value?.counts);

  return {
    active,
    state,
    projectId,
    from,
    to,
    rows: list.rows,
    decisions,
    counts,
    settled: list.settled,
    foot: list.foot,
    loading: list.loading,
    loaded,
    error,
    reload: list.reload,
    loadMore: list.loadMore,
  };
});
