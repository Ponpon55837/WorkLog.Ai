import type { AgentReviewUnchecked } from "@work-intelligence/core";
import type { InDoubtResult } from "./knowledge-service.js";

/** At most this many IDs of Knowledge over the write limits are named; the count stays whole. */
const UNCHECKED_ID_LIMIT = 20;

/**
 * What to do about Knowledge whose staleness was not computed, per cause: the one place this text is written. The
 * request's `unchecked.reason` is built from it, and the MCP completeness resource lists it as it is.
 * `work_request_agent_review` takes only the project, so nothing narrows the history comparison.
 */
export const AGENT_REVIEW_UNCHECKED_GUIDANCE = {
  comparisonBudget:
    "與之後 Session 的變更比對超過預算，這次無法比對完。這個請求沒有能縮小比對範圍的參數，再開請求結果相同；使用者在 Web 的 Knowledge 會看到同樣的「過時未檢查」標示。",
  entriesOverWriteLimits:
    "appliesTo 有超過寫入上限（30 筆、每筆 1,000 字元）的項目，無法比對。unchecked.knowledgeIds 列出這些 Knowledge：用 work_update_knowledge 把 appliesTo 改到上限內，或拆成幾筆 Knowledge，下一次請求就會檢查它們。",
  noRetry: "不要用相同參數重試或翻頁，結果不會改變。",
} as const;

/** Unchecked Knowledge by cause; neither cause goes away with another identical request, so none of it is a snapshot leftover. */
export function uncheckedOf({
  unchecked,
  uncheckedOverWriteLimitIds,
}: Pick<InDoubtResult, "unchecked" | "uncheckedOverWriteLimitIds">): AgentReviewUnchecked | undefined {
  if (unchecked === 0) return undefined;
  const entriesOverWriteLimits = uncheckedOverWriteLimitIds.length;
  const comparisonBudget = unchecked - entriesOverWriteLimits;
  const guidance = AGENT_REVIEW_UNCHECKED_GUIDANCE;
  return {
    comparisonBudget,
    entriesOverWriteLimits,
    knowledgeIds: uncheckedOverWriteLimitIds.slice(0, UNCHECKED_ID_LIMIT),
    reason: [
      `有 ${unchecked} 筆 Knowledge 沒有算出是否過時，不在快照裡。`,
      ...(comparisonBudget > 0 ? [`${comparisonBudget} 筆：${guidance.comparisonBudget}`] : []),
      ...(entriesOverWriteLimits > 0 ? [`${entriesOverWriteLimits} 筆：${guidance.entriesOverWriteLimits}`] : []),
      guidance.noRetry,
    ].join(""),
  };
}
