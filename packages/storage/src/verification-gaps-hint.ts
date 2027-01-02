import type { WorkSessionRecord } from "@work-intelligence/core";

const GAPS_WITHOUT_NEXT_STEPS_HINT =
  "verification.gaps 已記錄未驗證範圍，但 nextSteps 是空的。其中需要之後補驗或處理的項目，請寫進 nextSteps；只是範圍說明就不必。";

const MISSING_GAPS_HINT =
  "狀態是 passed，驗證文字卻提到未執行或未驗證的範圍，且沒有 verification.gaps。確有未驗證範圍時，用 work_update_session_metadata 重送完整 verification（status、summary 與 gaps；verification 整個取代，漏帶 summary 會被清掉），gaps 逐項列出範圍與原因。由關鍵字比對，可能誤判，伺服器未更動內容。";

const NOT_VERIFIED_PATTERN = /未執行|未驗證|沒有執行|\bnot run\b|\bnot verified\b/i;

export function findVerificationGapsHint(session: WorkSessionRecord): string | undefined {
  const { verification } = session;
  if (verification?.gaps?.length) {
    const hasNoNextSteps = !session.unreadable?.includes("workSummary") && !session.workSummary?.nextSteps.length;
    return verification.status === "passed" && hasNoNextSteps ? GAPS_WITHOUT_NEXT_STEPS_HINT : undefined;
  }
  if (verification?.status !== "passed" || verification.gaps !== undefined) return undefined;
  const texts = [verification.summary ?? "", ...(session.workSummary?.verification ?? [])];
  return texts.some((text) => NOT_VERIFIED_PATTERN.test(text)) ? MISSING_GAPS_HINT : undefined;
}
