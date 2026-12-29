import type { DatabaseSync } from "node:sqlite";
import type { AttentionKind, WaitingKnowledgeResult, WaitingListCount } from "@work-intelligence/core";
import { countCandidates } from "./knowledge-candidate-pages.js";
import type { KnowledgeDoubtReader } from "./knowledge-doubt.js";
import { runReadTransaction } from "./sqlite-transaction.js";

export interface WaitingKnowledgeDependencies {
  doubt: KnowledgeDoubtReader;
  countPendingDecisions(projectId?: string): number;
  /** The sources of the reminders of a kind that are put away now. */
  putAway(kind: AttentionKind, projectId?: string): string[];
}

/**
 * What waits for an answer in 工作知識, of one tracked project or of every one, in one snapshot:
 *
 *   total = |listed| - |put away|    over the pending decisions, the proposed candidates and the Knowledge in doubt
 *
 * The caller has caught up with later work before.
 */
export function readWaitingKnowledge(
  db: DatabaseSync,
  { doubt, countPendingDecisions, putAway }: WaitingKnowledgeDependencies,
  projectId?: string,
): Exclude<WaitingKnowledgeResult, { outcome: "skipped" }> {
  return runReadTransaction(db, () => {
    const decisions = { listed: countPendingDecisions(projectId), putAway: putAway("decision", projectId).length };
    const candidates = { listed: countCandidates(db, { projectId, status: "proposed" }), putAway: 0 };
    const stale = staleCount(doubt, putAway, projectId);
    return {
      outcome: "waiting_knowledge",
      ...(stale ? { total: waiting(decisions) + waiting(candidates) + waiting(stale) } : {}),
      decisions,
      candidates,
      ...(stale ? { stale } : {}),
    };
  });
}

function waiting({ listed, putAway }: WaitingListCount): number {
  return listed - putAway;
}

/** A reminder about Knowledge can also be about a fork, whose item need not be in doubt. */
function staleCount(
  doubt: KnowledgeDoubtReader,
  putAway: WaitingKnowledgeDependencies["putAway"],
  projectId?: string,
): WaitingListCount | undefined {
  const { answer, pending } = doubt.inDoubt(projectId);
  if (pending) return undefined;
  const listed = new Set(answer);
  return { listed: listed.size, putAway: putAway("knowledge", projectId).filter((id) => listed.has(id)).length };
}
