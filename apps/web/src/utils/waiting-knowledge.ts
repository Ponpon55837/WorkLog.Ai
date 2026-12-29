import type {
  KnowledgeCandidateListResult,
  KnowledgeSearchResult,
  SessionDecisionListQueryResult,
} from "@work-intelligence/core";

/** The first page of each list that waits for an answer in 工作知識, as the server gave it. */
export interface WaitingAnswers {
  decisions: SessionDecisionListQueryResult | undefined;
  candidates: KnowledgeCandidateListResult | undefined;
  /** Active Knowledge that may be out of date. */
  stale: KnowledgeSearchResult | undefined;
}

/**
 * How many records wait for an answer: pending decisions, proposed candidates and Knowledge that may be out of date.
 * Unknown until all three are answered, so a sum of the ones that are is never shown as the total. A skipped answer is
 * one: nothing waits outside the tracked projects.
 */
export function waitingKnowledge({ decisions, candidates, stale }: WaitingAnswers): number | undefined {
  if (!decisions || !candidates || !stale) return undefined;
  // The server has not caught up with every record, so it does not know how many may be out of date.
  if (stale.outcome === "knowledge" && stale.completeness) return undefined;
  return (
    (decisions.outcome === "session_decisions" ? decisions.pendingCount : 0) +
    (candidates.outcome === "knowledge_candidates" ? (candidates.total ?? 0) : 0) +
    (stale.outcome === "knowledge" ? stale.pageInfo.total : 0)
  );
}
