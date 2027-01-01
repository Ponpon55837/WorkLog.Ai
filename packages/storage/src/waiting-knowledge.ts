import type { DatabaseSync } from "node:sqlite";
import type {
  AttentionKind,
  PendingCompleteness,
  PutAwayRecord,
  WaitingKnowledgeResult,
  WaitingList,
} from "@work-intelligence/core";
import { countCandidates } from "./knowledge-candidate-pages.js";
import type { KnowledgeDoubtReader } from "./knowledge-doubt.js";
import { runReadTransaction } from "./sqlite-transaction.js";

export interface WaitingKnowledgeDependencies {
  doubt: KnowledgeDoubtReader;
  countPendingDecisions(projectId?: string): number;
  /** The records a reminder of a kind is about, where it is put away now. */
  putAway(kind: AttentionKind, projectId?: string): PutAwayRecord[];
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
    const decisions = { listed: countPendingDecisions(projectId), putAway: putAway("decision", projectId) };
    const candidates = { listed: countCandidates(db, { projectId, status: "proposed" }), putAway: [] };
    const { stale, completeness } = staleList(doubt, putAway, projectId);
    return {
      outcome: "waiting_knowledge",
      ...(stale ? { total: waiting(decisions) + waiting(candidates) + waiting(stale) } : {}),
      decisions,
      candidates,
      ...(stale ? { stale } : { completeness }),
    };
  });
}

function waiting({ listed, putAway }: WaitingList): number {
  return listed - putAway.length;
}

/** A reminder about Knowledge can also be about a fork, whose item need not be in doubt. */
function staleList(
  doubt: KnowledgeDoubtReader,
  putAway: WaitingKnowledgeDependencies["putAway"],
  projectId?: string,
): { stale: WaitingList; completeness?: undefined } | { stale?: undefined; completeness: PendingCompleteness } {
  const { answer, pending } = doubt.inDoubt(projectId);
  if (pending) return { completeness: pending };
  const listed = new Set(answer);
  return {
    stale: { listed: listed.size, putAway: putAway("knowledge", projectId).filter(({ id }) => listed.has(id)) },
  };
}
