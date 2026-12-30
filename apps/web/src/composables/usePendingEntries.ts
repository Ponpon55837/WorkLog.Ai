import { computed, ref, watch } from "vue";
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

export type PendingSection = {
  id: "decisions" | "stale" | "candidates" | "knowledge";
  entries: PendingEntry[];
  /** Its list was read, or could not be. */
  answered: boolean;
};

/** The longest anything is kept back for a list still to answer; `base.css` holds what is hidden in place as long. */
const HOLD_LIMIT_MS = 5_000;

/** The two rows under the list that open a request to the Agent beside it. */
export const ASK_REVIEW_KEY = "ask-review";
export const ASK_CANDIDATES_KEY = "ask-candidates";

export function decisionKey(id: string): string {
  return `decision:${id}`;
}

export function staleKey(id: string): string {
  return `stale:${id}`;
}

/** What waits for a decision, or what the Agent already decided, in the groups the list shows. */
export function usePendingEntries() {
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
  const sections = computed<PendingSection[]>(() => {
    const decisionSection: PendingSection = {
      id: "decisions",
      answered: decisionsLoaded.value || Boolean(decisionsError.value),
      entries: decisions.value.map((decision) => ({ key: decisionKey(decision.id), kind: "decision", decision })),
    };
    const listed = agentView.value ? reviewedCandidates.value : candidates.value;
    const candidateSection: PendingSection = {
      id: "candidates",
      answered: agentView.value
        ? reviewedCandidatesLoaded.value || Boolean(reviewedCandidatesError.value)
        : candidatesLoaded.value || Boolean(candidatesError.value),
      entries: listed.map((candidate) => ({ key: `candidate:${candidate.id}`, kind: "candidate", candidate })),
    };
    const other: PendingSection = agentView.value
      ? {
          id: "knowledge",
          answered: reviewedKnowledgeLoaded.value || Boolean(reviewedKnowledgeError.value),
          entries: reviewedKnowledge.value.map((record) => ({
            key: `reviewed:${record.requestId}:${record.knowledge.id}`,
            kind: "reviewed",
            record,
          })),
        }
      : {
          id: "stale",
          answered: staleKnowledgeSettled.value,
          entries: staleKnowledge.value.map((item) => ({ key: staleKey(item.id), kind: "stale", item })),
        };
    return [decisionSection, other, candidateSection];
  });
  /** Every group has answered, so the first row of the list is the one it will stay. */
  const settled = computed(() => sections.value.every((section) => section.answered));
  /** A group has not answered for so long that the others no longer wait for it. */
  const overdue = ref(false);
  /** The list can be used, though a late group may still join it. */
  const usable = computed(() => settled.value || overdue.value);
  /** The groups with none still to come above them: what is drawn stays where it is when the next one answers. */
  const placedSections = computed(() => {
    if (overdue.value) return sections.value.filter((section) => section.answered);
    const waiting = sections.value.findIndex((section) => !section.answered);
    return waiting === -1 ? sections.value : sections.value.slice(0, waiting);
  });
  const entries = computed(() => sections.value.flatMap((section) => section.entries));
  const keys = computed(() => {
    if (!usable.value) return [];
    const listed = entries.value.map((entry) => entry.key);
    return agentView.value ? listed : [...listed, ASK_REVIEW_KEY, ASK_CANDIDATES_KEY];
  });

  watch(
    settled,
    (all, _before, onCleanup) => {
      overdue.value = false;
      if (all) return;
      const timer = setTimeout(() => (overdue.value = true), HOLD_LIMIT_MS);
      onCleanup(() => clearTimeout(timer));
    },
    { immediate: true },
  );

  function heading(id: PendingSection["id"]): string {
    if (agentView.value) {
      if (id === "decisions") return t("knowledge.reviewedDecisionsGroup");
      return id === "candidates" ? t("knowledge.reviewedCandidatesGroup") : t("knowledge.reviewedKnowledgeGroup");
    }
    if (id === "decisions") return t("knowledge.pendingDecisionsGroup");
    return id === "candidates" ? t("knowledge.pendingCandidatesGroup") : t("knowledge.pendingStaleGroup");
  }

  return { agentView, settled, usable, placedSections, entries, keys, heading };
}
