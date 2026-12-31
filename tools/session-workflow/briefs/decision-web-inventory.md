# 決定做了沒：網頁上哪些地方會顯示一筆決定（盤點）

基準：55b802cdef1d629bb67c17bd3860caf38d9e7b9b

| 出口 | 檔案 | 這件怎麼處理 |
|---|---|---|
| 未結項分頁 | OutstandingItemsBox.vue、SessionsView.vue | 加切換；使用者決定的清單與閱讀區是新元件 |
| 工作內容的決策 | SessionDecisions.vue（SessionPanel.vue 用它） | 使用者的決定多狀態與原因 |
| 複製的 Markdown | utils/session-markdown.ts | 下一步已有狀態；決策也用同一處產生的狀態字 |
| 待確認清單 | KnowledgePending.vue、PendingDecision.vue、usePendingEntries.ts | 只有 Agent 自主決定，沒有做了沒，不動 |
| 報告的風險與決定 | ReportRisksPanel.vue | 報告是當時的紀錄，不放現在的狀態，不動 |
| 工作串 | ThreadDetail.vue | 只說審查結果，不動；若資料裡已帶狀態而畫面說相反的話就回報 |
| 讀取與重讀 | api/session-decisions.ts、stores/session-decisions.ts、stores/sessions.ts、stores/outstanding-items.ts | 結掉未結項、作廢、改摘要後要重讀決定清單 |

後端狀態由 packages/storage/src/query/decision-follow-up.ts 算好，回應的 followUp、followUpCounts、unspecifiedOriginCount 直接用。

```inv
W1	23	git grep -nE 'SessionDecisionRecord' HEAD -- ':(glob)apps/web/src/**'
W2	0	git grep -nE 'followUp' HEAD -- ':(glob)apps/web/src/**'
W3	17	git grep -nE 'listSessionDecisions|sessionDecisions' HEAD -- ':(glob)apps/web/src/**'
```
