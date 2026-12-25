# 提醒選擇的共用狀態（#725）

## 入口對照表

| 提醒 | 來源查詢 | 舊辨識值收了什麼 | 新辨識值：自己／相關 | 會讓它重新出現的寫入 |
|---|---|---|---|---|
| Knowledge | `KnowledgeService.inDoubt` | 原因、筆數、時間、`updatedAt`、`review`、`possiblyStale`（含全專案佔比） | 標題、內文、適用範圍／未作廢的衝突 Session、之後改到同檔的 Session | 新衝突、新的同檔工作、改內容 |
| 知識頁 | `attentionPages` | 版本、時間、位置、待核對段落、全專案後續 Session 的筆數／最後時間／最大 ID | 標題、問題、段落／已請求、來源、待核對項、確定相關的等待 Session | 新的確定相關紀錄、第一次請求更新、新的待核對項 |
| 報告請求、補資料請求 | 各自的請求表 | 狀態、筆數、時間 | 狀態／無 | 狀態改變 |
| 決策 | `session_decisions` | 筆數、時間 | 無／無 | 無（新決策是另一則提醒） |
| 未結項 | `outstanding_items`＋`sessions` | 筆數、最後時間、最大 ID | 無／每個未結項 ID | 新未結項、還原沒看過的 |
| 補資料 | `sessions` | 筆數、最後時間、最大 ID | 無／每個缺資料的 Session ID | 新的缺資料 Session |

| `attention_preferences` 的寫入者 | 位置 | 處理 |
|---|---|---|
| 使用者選擇 | `attention-service.ts:229` | 改寫新格式 |
| migration 57 換算 | `stored-time-hashes.ts:110` | 改讀凍結公式，跳過新前綴 |
| 匯入（通用寫入） | `project-data-transfer.ts:3588、3601` | 辨識值、狀態、延後期限一起留本機的（`:195`） |
| 匯入時決策改指向 | `project-data-decision-sets.ts:301` | 不用改：辨識值不含來源 ID |
| 來源刪除的觸發器 6 個 | `schema-migrations.ts:1731–1746` | 不用改 |
| 刪除專案、外鍵連動 | `project-deletion-service.ts:276` 附近 | 不用改 |
| 新的 migration 78 | 原型補丁 | 只碰沒有新前綴、而且不是顯示中的列 |

