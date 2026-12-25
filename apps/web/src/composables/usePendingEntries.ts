import { computed } from "vue";
import { storeToRefs } from "pinia";
import type {
  AgentReviewedKnowledge,
  KnowledgeCandidate,
  KnowledgeRecord,
  SessionDecisionRecord,
} from "@work-intelligence/core";
import { useAgentReviewStore } from "../stores/agent-review";
import { useKnowledgeStore } from "../stores/knowledge";
import { useSessionDecisionsStore } from "../stores/session-decisions";
import { t } from "../i18n";

export type PendingEntry =
  | { key: string; kind: "decision"; decision: SessionDecisionRecord }
  | { key: string; kind: "stale"; item: KnowledgeRecord }
  | { key: string; kind: "candidate"; candidate: KnowledgeCandidate }
  | { key: string; kind: "reviewed"; record: AgentReviewedKnowledge };

export type PendingSection = { id: "decisions" | "stale" | "candidates" | "knowledge"; entries: PendingEntry[] };

/** The two rows under the list that open a request to the Agent beside it. */
export const ASK_REVIEW_KEY = "ask-review";
export const ASK_CANDIDATES_KEY = "ask-candidates";

export function decisionKey(id: string): string {
  return `decision:${id}`;
}

/** What waits for a decision, or what the Agent already decided, in the groups the list shows. */
export function usePendingEntries(options: { candidatesFirst: () => boolean }) {
  const { decisions, decisionsLoaded, decisionsError } = storeToRefs(useSessionDecisionsStore());
  const { candidates, candidatesLoaded, candidatesError, staleKnowledge, staleKnowledgeSettled } =
    storeToRefs(useKnowledgeStore());
  const {
    filter,
    reviewedCandidates,
    reviewedCandidatesLoaded,
    reviewedCandidatesError,
    reviewedKnowledge,
    reviewedKnowledgeLoaded,
    reviewedKnowledgeError,
  } = storeToRefs(useAgentReviewStore());

  const agentView = computed(() => filter.value === "agent");
  /** Every group has answered, so the first row of the list is the one it will stay. */
  const settled = computed(() => {
    const decided = decisionsLoaded.value || Boolean(decisionsError.value);
    if (agentView.value) {
      return (
        decided &&
        (reviewedCandidatesLoaded.value || Boolean(reviewedCandidatesError.value)) &&
        (reviewedKnowledgeLoaded.value || Boolean(reviewedKnowledgeError.value))
      );
    }
    return decided && (candidatesLoaded.value || Boolean(candidatesError.value)) && staleKnowledgeSettled.value;
  });
  const sections = computed<PendingSection[]>(() => {
    const decisionSection: PendingSection = {
      id: "decisions",
      entries: decisions.value.map((decision) => ({ key: decisionKey(decision.id), kind: "decision", decision })),
    };
    const listed = agentView.value ? reviewedCandidates.value : candidates.value;
    const candidateSection: PendingSection = {
      id: "candidates",
      entries: listed.map((candidate) => ({ key: `candidate:${candidate.id}`, kind: "candidate", candidate })),
    };
    const other: PendingSection = agentView.value
      ? {
          id: "knowledge",
          entries: reviewedKnowledge.value.map((record) => ({
            key: `reviewed:${record.requestId}:${record.knowledge.id}`,
            kind: "reviewed",
            record,
          })),
        }
      : {
          id: "stale",
          entries: staleKnowledge.value.map((item) => ({ key: `stale:${item.id}`, kind: "stale", item })),
        };
    return options.candidatesFirst()
      ? [candidateSection, decisionSection, other]
      : [decisionSection, other, candidateSection];
  });
  const entries = computed(() => sections.value.flatMap((section) => section.entries));
  const keys = computed(() => {
    if (!settled.value) return [];
    const listed = entries.value.map((entry) => entry.key);
    return agentView.value ? listed : [...listed, ASK_REVIEW_KEY, ASK_CANDIDATES_KEY];
  });

  function heading(id: PendingSection["id"]): string {
    if (agentView.value) {
      if (id === "decisions") return t("knowledge.reviewedDecisionsGroup");
      return id === "candidates" ? t("knowledge.reviewedCandidatesGroup") : t("knowledge.reviewedKnowledgeGroup");
    }
    if (id === "decisions") return t("knowledge.pendingDecisionsGroup");
    return id === "candidates" ? t("knowledge.pendingCandidatesGroup") : t("knowledge.pendingStaleGroup");
  }

  return { agentView, settled, sections, entries, keys, heading };
}
