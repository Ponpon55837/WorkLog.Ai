# 處置：未結項由誰結案（設計紅隊第 1 輪 H 0 M 5，全部接受）

規則模型：無新規則（這是設計與審查的原文，規則由任務書與處置定）
例外：無
和 advice-closing-path.md 不同時以這裡為準。模型 models/closing-event.mjs 有收據。

- M1：`reopened(S,i) ⟺ 現在是待處理 ∧ 有一則 w ∈ cur(i) 是網頁寫的 ∧ S 有一則由待處理結掉的事件 c，且 c.t < w.t`。
- M2：`closingDoubt` 只說紀錄靠不靠得住（沒有紀錄、說法不一、結案工作不在這台、已作廢）。驗證另外帶值，只要指得出結案工作就帶，包括沒跑與沒回報。說明句：沒有 closingDoubt 只表示紀錄指得出是誰結的，不表示測過；驗證不是通過就要說出來。
- M3：`nextStepStatuses` 跟著 `session.workSummary.nextSteps` 走，四種讀法（完整、handoff、completion、只選該欄）都帶。沒有後續事項就不輸出。
- M4：一份規則與回條修正由 human-text-kept 第 8 項做，現在就交過去；#745 只接它的片段。
- M5：結案工作不在這台的值叫 `closer_not_here`；整理審核的存疑用 evidence-stands 的 CLEANUP_STANDS_SQL，作廢用 SESSION_STANDS_SQL，不另寫。
- 範圍縮小：三個提交（儲存與型別、Agent 兩個出口與說明、網頁）。不做閱讀面板的整理依據、不加 user_edit。
- 用字照紅隊第 5 節。「來源 Session／來源工作」用現在語系檔較多的那一種，全部一致。
- L3 一起改讀 cur；L5 更正說明；L2、L4 列已知限制。
- L1（匯入時選「保留已結案」仍寫成來源更新時移除，還會被篩選藏起來）：會讓人看錯，讓那次選擇留一則使用者的事件；放 T7（回條與合併）做。
- 決定的 followUp.parts 與 nextStepStatuses 讀同一段 SQL，各一條相等測試。
