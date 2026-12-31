# 全部筆數：網頁上哪些地方把「列出幾筆」當成「全部幾筆」（盤點）

基準：50ec5f117df3dc7f6498b1c846240f6a1a0a4ffa

| 出口 | 檔案 | 這件怎麼處理 |
|---|---|---|
| 常改的檔案 | HotspotsBoard.vue | 標題數字與閱讀區「共幾筆」改用後端總數；只列前幾名時加一句 |
| 報告的結語與備註 | ReportRisksPanel.vue（report.notes） | total；只列最新 8 則時加一句 |
| 關聯的工作 | SessionPanelLinks.vue | total；改用載入更多 |
| 用量：依對話、其他工具 | UsageBreakdowns.vue | 後端總數；只列前 20 時加一句。模型、操作、組成、分享若是全部就不動，寫出依據 |
| 缺資料的工作 | MetadataBackfillSection.vue | 後端總數；一次請求最多收幾筆的說明 |
| 匯入紀錄 | ImportHistoryDisclosure.vue、BackupSection.vue | 內容不同的紀錄、沒有匯入的紀錄各一句，用 importDifferences 現有的句子 |
| 知識變更歷史 | KnowledgeRecordHistory.vue | 後端總數；讀不到的那一筆要標示 |
| 知識頁版本 | KnowledgePageHistory.vue | 已改成有舊版時不寫數字；後端有總數就用總數 |
| 報告調整歷程與舊版本 | SynthesisCard.vue、SynthesisPresentation.vue | 後端總數 |
| 待確認、Agent 已審 | KnowledgePending.vue | 「還沒載入」那句用後端總數 |
| 整理未結項的兩份清單 | OutstandingCleanupPanel.vue | 後端總數 |
| 審查影響的知識頁 | AgentReviewRequestBox.vue | knowledgePagesTotal；null 時說可能還有其他頁 |
| 作廢影響 | SessionVoidImpact.vue | 已用總數，不動 |
| 一筆工作自己的檔案、決策、事件、圖、證據 | SessionPanel*.vue | 一次讀完整筆，長度就是全部；抽查後寫依據，不動 |

後端欄位在 packages/core/src/index.ts，已由 claude/true-totals 加好；缺的先回報，不在這條加。

```inv
W1	31	git grep -nE ':count="[^"]*\.length' HEAD -- ':(glob)apps/web/src/**/*.vue'
W2	10	git grep -nE 'length, total|total: [a-zA-Z.]*\.length|total="[^"]*\.length' HEAD -- ':(glob)apps/web/src/**'
W3	22	git grep -nE '來源 Session' HEAD -- apps/web/src/i18n/locales/zh-TW.json
W4	24	git grep -niE 'source session' HEAD -- apps/web/src/i18n/locales/en-US.json
W5	18	git grep -nE 'GrowingListFoot|UiLoadMore' HEAD -- ':(glob)apps/web/src/**/*.vue'
```
