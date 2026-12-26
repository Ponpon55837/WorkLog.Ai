import type { AgentReviewUnchecked, PendingCompleteness } from "@work-intelligence/core";
import { flagsTold } from "./knowledge-staleness.js";

/**
 * What to do when the Knowledge that later work put in doubt could not be told in full: the one place this text is
 * written. The request's `unchecked.reason` is one of the two, and the MCP completeness resource lists both.
 */
export const AGENT_REVIEW_UNCHECKED_GUIDANCE = {
  notReady:
    "哪些 Knowledge 之後又有相關變更的索引還沒跟上，這次沒有放進這類 Knowledge。索引會在背景跟上；稍後這個專案沒有進行中的請求時，再開一次請求就會納入。",
  skipped:
    "有記錄無法放進索引，之後又有相關變更的 Knowledge 可能有遺漏。再開請求結果相同，不要用相同參數重試；請告訴使用者。",
} as const;

export function uncheckedOf(completeness: PendingCompleteness | undefined): AgentReviewUnchecked | undefined {
  if (!completeness) return undefined;
  const { notReady, skipped } = AGENT_REVIEW_UNCHECKED_GUIDANCE;
  return { completeness, reason: flagsTold(completeness) ? skipped : notReady };
}
