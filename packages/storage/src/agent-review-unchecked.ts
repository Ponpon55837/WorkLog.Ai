import type { AgentReviewUnchecked } from "@work-intelligence/core";
import type { InDoubtResult } from "./knowledge-service.js";

/**
 * What to do about Knowledge whose staleness was not computed: the one place this text is written. The request's
 * `unchecked.reason` is built from it, and the MCP completeness resource lists it as it is.
 * `work_request_agent_review` takes only the project, so nothing narrows the history comparison.
 */
export const AGENT_REVIEW_UNCHECKED_GUIDANCE = {
  comparisonBudget:
    "與之後 Session 的變更比對超過預算，這次無法比對完。這個請求沒有能縮小比對範圍的參數，再開請求結果相同；使用者在 Web 的 Knowledge 會看到同樣的「過時未檢查」標示。",
  noRetry: "不要用相同參數重試或翻頁，結果不會改變。",
} as const;

/** Unchecked Knowledge; another identical request does not change it, so none of it is a snapshot leftover. */
export function uncheckedOf({ unchecked }: Pick<InDoubtResult, "unchecked">): AgentReviewUnchecked | undefined {
  if (unchecked === 0) return undefined;
  const guidance = AGENT_REVIEW_UNCHECKED_GUIDANCE;
  return {
    comparisonBudget: unchecked,
    reason: `有 ${unchecked} 筆 Knowledge 沒有算出是否過時，不在快照裡。${guidance.comparisonBudget}${guidance.noRetry}`,
  };
}
