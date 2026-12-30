// The present wording of the reminder and of the skill's sentence, and the reworded ones. Nothing else differs.
export const PRESENT = {
  hint: "仍未處理：逐項讀來源核對（possiblyDone 表示與本次提到同一 issue 或版本，優先核對）；本次工作已直接驗證完成的，於 finalize 的 resolvedOutstandingItemIds 或 finalize 後以一次 work_resolve_outstanding_items 批次結案（本 Session 為依據）；被本次 nextSteps 取代才標記不再需要；無法確認就保留。",
  skill:
    "Only items this work directly verified as complete belong in `resolvedOutstandingItemIds`. Never use the ranking, wording, or reminder as completion evidence; leave uncertain items unchanged.",
};
export const REWORDED = {
  hint: "仍未處理：逐項讀來源核對（possiblyDone 表示與本次提到同一 issue 或版本，優先核對）；本次已直接驗證完成的，於 finalize 的 resolvedOutstandingItemIds 或之後以一次 work_resolve_outstanding_items 結案；被本次 nextSteps 取代才標記不再需要；還沒做而且和這次有關的，結尾用一句話告訴使用者是哪一筆；看不出來就保留。",
  skill:
    "Only items this work directly verified belong in `resolvedOutstandingItemIds`, not by rank or wording. Name a related item still undone to the user in a closing sentence; leave unclear ones.",
};
