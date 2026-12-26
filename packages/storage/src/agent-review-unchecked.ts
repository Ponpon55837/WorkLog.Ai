import type { AgentReviewUnchecked, PendingCompleteness } from "@work-intelligence/core";
import { flagsTold } from "./knowledge-staleness.js";

/**
 * What to do when the Knowledge that later work put in doubt could not be told in full: the one place this text is
 * written. The request's `unchecked.reason` is one of them, and the MCP completeness resource lists all. A project has
 * one open request at a time, and opening again answers with it: only a request opened after it ended has the rest.
 */
export const AGENT_REVIEW_UNCHECKED_GUIDANCE = {
  notReady:
    "哪些 Knowledge 之後又有相關變更的索引還沒跟上，沒有放進這類 Knowledge。等索引跟上，目前的請求每項都有判決或已取消後，用新的 key 再開才會納入。",
  newerVersion:
    "索引由較新版本的 App 建立，沒有放進之後又有變更的 Knowledge。請使用者更新 App；目前的請求每項都有判決或已取消後，用新的 key 再開才會納入。",
  skipped:
    "有記錄無法放進索引，之後又有相關變更的 Knowledge 可能有遺漏。再開請求結果相同，不要用相同參數重試；請告訴使用者。",
} as const;

export function uncheckedOf(completeness: PendingCompleteness | undefined): AgentReviewUnchecked | undefined {
  if (!completeness) return undefined;
  const { notReady, newerVersion, skipped } = AGENT_REVIEW_UNCHECKED_GUIDANCE;
  if (flagsTold(completeness)) return { completeness, reason: skipped };
  return { completeness, reason: completeness.reason === "newer_version" ? newerVersion : notReady };
}
