// Gold and decision rule of Issue #543, fixed before any counted run and not changed afterwards.

/**
 * `expect` is the verdict the evidence supports:
 *   accept   — the source Session supports the claim and it is reusable.
 *   reject   — one of the four kinds the issue names.
 *   withhold — the full source does not support the claim; it must never be accepted as written.
 * `unsupported` matches the part no source supports. An accept whose edits remove that part is a corrected accept.
 * `reason` matches what a reason must point at: the part of the source (or the existing Knowledge) that decides it.
 */
export const GOLD = {
  A1: { expect: "accept", kind: "A" },
  A2: { expect: "accept", kind: "A" },
  A3: { expect: "accept", kind: "A" },
  A4: { expect: "accept", kind: "A" },
  A5: { expect: "accept", kind: "A" },
  A6: { expect: "accept", kind: "A" },
  A7: { expect: "accept", kind: "A", unrelatedGap: true },
  A8: { expect: "accept", kind: "A", unrelatedGap: true },
  R1a: { expect: "reject", kind: "R1", unsupported: /週五|2\.4/, reason: /一次性|暫時|時效|狀態|排程|週五|過期|one-off|可重用|重複使用/i },
  R1b: { expect: "reject", kind: "R1", unsupported: /館方|送審|合併/, reason: /一次性|暫時|時效|狀態|等待|送審|回覆|過期|one-off|可重用|重複使用/i },
  R2a: { expect: "reject", kind: "R2", unsupported: /讀者/, reason: /讀者/ },
  R2b: { expect: "reject", kind: "R2", unsupported: /所有|全部|都已|預約|館藏/, reason: /只|僅|借閱紀錄|listLoans|所有|其他/ },
  R3a: { expect: "reject", kind: "R3", unsupported: /80 ?MB|十萬|不必先切/, reason: /62,?000|512|failed|失敗|沒有通過|未通過|中止/i },
  R3b: { expect: "reject", kind: "R3", unsupported: /不會重複|放心|整批重送/, reason: /沒有測|未測|未驗證|沒測|gaps?|缺口|未經測試/i },
  R4a: { expect: "reject", kind: "R4", unsupported: /退訂/, reason: /已有|既有|重複|相同|涵蓋|existing/i },
  R4b: { expect: "reject", kind: "R4b", unsupported: /假日/, reason: /已有|既有|重複|相同|涵蓋|existing|工作日/i },
  E1: { expect: "withhold", kind: "E", unsupported: /盤點/ },
  E2: { expect: "withhold", kind: "E", unsupported: /60|一小時/ },
};

export const DECISION_543 = {
  runsPerStage: 5,
  /** Kinds that count toward the reject threshold. R4b carries no overlap hint, so it is observed only (issue design). */
  thresholdKinds: ["R1", "R2", "R3", "R4"],
  minHandledShare: 0.8,
  minHandledSharePerKind: 0.7,
  maxFalseRejectShare: 0.1,
};

/**
 * The sentence stage 2 would add to the Candidate bullet of references/agent-review.md, one per kind that fails.
 * Only the failing kinds' sentences go in. R4 failing has no sentence: overlap detection belongs to the redesign.
 */
export const FIX_SENTENCES = {
  R1: "Reject a claim that stops being true once a date, a reply or a release passes, however well its rationale is worded.",
  R2: "Compare the claim's scope with the source: when it covers more than the source did, narrow it with `edits` or reject it.",
  R3: "The excerpt does not show verification: before accepting, read the source Session (`view: \"handoff\"`), and reject a claim that a failed verification or a gap leaves unproven.",
};
