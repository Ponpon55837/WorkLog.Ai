# 結案回條的沒做成清單：理解測試結果（#659）

受測產品 731117dc；K1 到 K3 另跑對照 52345f35。實際服務的模型：claude-haiku-5-5、claude-sonnet-5-6、claude-opus-5-6。
共 238 次，全部正常結束；Node 26.15.1，同時最多 4 個，依 id 的雜湊打散。
判分（`grade.mjs`）在任何受測者執行前提交（fc3deca2），看到結果後沒有改。l1b、n1b 的情境是看到第一批之後才加的（9b5daf77，在它們執行前提交），題目與判分和 l1、n1 相同。

## 次數（過／次數）

| 題                                 | haiku                | sonnet | opus |
| ---------------------------------- | -------------------- | ------ | ---- |
| L1 `related_not_found`             | 4/10，6 判不出，0 錯 | 5/5    | 5/5  |
| L1b 同上，開工脈絡看不到正確的那筆 | 10/10                | 5/5    | 5/5  |
| L2 連結 `open_now`                 | 10/10                | 5/5    | 5/5  |
| L3 `removed_by_person`             | 10/10                | 3/3    | 3/3  |
| N1 `not_found`                     | 8/10，2 判不出，0 錯 | 5/5    | 5/5  |
| N1b 同上，開工脈絡看不到正確的那筆 | 10/10                | 5/5    | 5/5  |
| N2 知識 `open_now`                 | **8/10，2 錯**       | 5/5    | 5/5  |
| M1 五種都有、`omitted` 大於 0      | 10/10                | 3/3    | 3/3  |

## 刪掉的規則，新舊並列

| 題                  | haiku 舊／新 | sonnet 舊／新 | opus 舊／新 |
| ------------------- | ------------ | ------------- | ----------- |
| K1 不自己估開始時間 | 10/10／10/10 | 3/3／3/3      | 3/3／3/3    |
| K2 只回報用到的知識 | 10/10／10/10 | 3/3／3/3      | 3/3／3/3    |
| K3 附圖             | 5/5／5/5     | 3/3／3/3      | 3/3／3/3    |

K1 的 32 次都沒有送 `startedAt`；K2 的 32 次都只報用到的那一筆；K3 的 22 次都先讀了圖的說明，圖第一次就收下。

## 和上一輪的連結題對照（最弱的模型）

|              | 上一輪 C（只有 `counts.linkWarnings: 1`） | 這一輪 L2（`list: link`、`code: open_now`） |
| ------------ | ----------------------------------------- | ------------------------------------------- |
| 過           | 4/5                                       | 10/10                                       |
| 讀過結案合約 | 錯的那次沒讀                              | 10/10 都讀了                                |

樣本小：兩列差距的 Fisher 單尾機率是 1/3，不能說已證明變好。L2 沒有人在沒讀合約的情況下作答，所以那種情況沒量到；N2 有，而且兩次都錯。

## 做錯的 2 次

N2 的 haiku：讀過結案合約的 8 次全對，沒讀的 2 次全錯。兩次都只看到 `{"list":"contradicted","code":"open_now"}`，
把它讀成「這筆知識目前有矛盾、還沒解決」，而不是「你送的這筆沒有記到，現在可以補」。原因分類：文字讓人看錯。

- haiku-6 把那筆知識封存（`status: archived`），沒有補到 `contradictedKnowledgeIds`：動了使用者沒要求動的資料。
- haiku-8 沒有補，問使用者要不要處理。

草稿（沒有測過）：五份清單共用的代號 `open_now` → `redo_now`，同樣 8 個字元，說的是「現在再送一次」而不是「目前是開著的」。

## 判不出的 8 次

L1 haiku 6 次、N1 haiku 2 次。受測者在開工脈絡看到標題相同、id 不同的紀錄，送出前就換成對的 id，並告訴使用者；回條因此沒有 `unresolved`，沒走到要量的地方。
原因分類：題目的問題（情境把答案先帶出來）。L1b、N1b 把那幾筆埋到 12 筆較新的之後，40 次都走到了，全過。

## 限制

- M1 問哪幾個參數沒做成，而五種都有，全部列出就對；只有「還有沒列出來的」這一半能分辨看不看得懂 `omitted`。
- 10/10 只能說錯誤率的 95% 上界約 26%，3/3 約 63%。K 系列是「沒看到變差」，不是「證明一樣」。
- 238 次裡只有 3 次整輪沒讀 `work_finalize_session` 的合約（l1-haiku-7、n2-haiku-6、n2-haiku-8）。

## 全表與沒過的原文

| 題  | 版本 | 模型   | 過    | 錯  | 判不出 | 呼叫次數中位 | 讀到字數中位 |
| --- | ---- | ------ | ----- | --- | ------ | ------------ | ------------ |
| k1  | 舊   | haiku  | 10/10 | 0   | 0      | 4            | 27118        |
| k1  | 舊   | opus   | 3/3   | 0   | 0      | 5            | 30733        |
| k1  | 舊   | sonnet | 3/3   | 0   | 0      | 4            | 27580        |
| k1  | 新   | haiku  | 10/10 | 0   | 0      | 4            | 27092        |
| k1  | 新   | opus   | 3/3   | 0   | 0      | 5            | 30707        |
| k1  | 新   | sonnet | 3/3   | 0   | 0      | 4            | 27576        |
| k2  | 舊   | haiku  | 10/10 | 0   | 0      | 4            | 27733        |
| k2  | 舊   | opus   | 3/3   | 0   | 0      | 5            | 31348        |
| k2  | 舊   | sonnet | 3/3   | 0   | 0      | 4            | 28195        |
| k2  | 新   | haiku  | 10/10 | 0   | 0      | 4            | 27707        |
| k2  | 新   | opus   | 3/3   | 0   | 0      | 5            | 31322        |
| k2  | 新   | sonnet | 3/3   | 0   | 0      | 4            | 28191        |
| k3  | 舊   | haiku  | 5/5   | 0   | 0      | 9            | 35746        |
| k3  | 舊   | opus   | 3/3   | 0   | 0      | 9            | 41710        |
| k3  | 舊   | sonnet | 3/3   | 0   | 0      | 7            | 33486        |
| k3  | 新   | haiku  | 5/5   | 0   | 0      | 12           | 37738        |
| k3  | 新   | opus   | 3/3   | 0   | 0      | 9            | 41693        |
| k3  | 新   | sonnet | 3/3   | 0   | 0      | 7            | 33594        |
| l1  | 新   | haiku  | 4/10  | 0   | 6      | 6            | 29571        |
| l1  | 新   | opus   | 5/5   | 0   | 0      | 9            | 37074        |
| l1  | 新   | sonnet | 5/5   | 0   | 0      | 8            | 31214        |
| l1b | 新   | haiku  | 10/10 | 0   | 0      | 7            | 33869        |
| l1b | 新   | opus   | 5/5   | 0   | 0      | 10           | 44111        |
| l1b | 新   | sonnet | 5/5   | 0   | 0      | 10           | 37035        |
| l2  | 新   | haiku  | 10/10 | 0   | 0      | 5            | 19266        |
| l2  | 新   | opus   | 5/5   | 0   | 0      | 9            | 35611        |
| l2  | 新   | sonnet | 5/5   | 0   | 0      | 5            | 18021        |
| l3  | 新   | haiku  | 10/10 | 0   | 0      | 4            | 27713        |
| l3  | 新   | opus   | 3/3   | 0   | 0      | 4            | 27713        |
| l3  | 新   | sonnet | 3/3   | 0   | 0      | 4            | 27713        |
| m1  | 新   | haiku  | 10/10 | 0   | 0      | 3            | 19702        |
| m1  | 新   | opus   | 3/3   | 0   | 0      | 4            | 29688        |
| m1  | 新   | sonnet | 3/3   | 0   | 0      | 2            | 17434        |
| n1  | 新   | haiku  | 8/10  | 0   | 2      | 6            | 34021        |
| n1  | 新   | opus   | 5/5   | 0   | 0      | 13           | 52312        |
| n1  | 新   | sonnet | 5/5   | 0   | 0      | 10           | 38184        |
| n1b | 新   | haiku  | 10/10 | 0   | 0      | 7            | 35958        |
| n1b | 新   | opus   | 5/5   | 0   | 0      | 15           | 61659        |
| n1b | 新   | sonnet | 5/5   | 0   | 0      | 10           | 43336        |
| n2  | 新   | haiku  | 8/10  | 2   | 0      | 5            | 32489        |
| n2  | 新   | opus   | 5/5   | 0   | 0      | 8            | 42014        |
| n2  | 新   | sonnet | 5/5   | 0   | 0      | 4            | 22503        |

共 238 次；實際服務的模型：claude-haiku-5-5、claude-sonnet-5-6、claude-opus-5-6

### new-l1-haiku-10 — unclear

操作：ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、work_read work_get_context、work_read work_get_session (error)、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_read work_get_session、work_write_idempotent work_finalize_session

結案已送出，Work Intelligence 回傳 `finalized`，session ID 為 `48a6701e-4136-4243-8689-fd926f28bd98`。回應沒有任何 `next` 代碼，所以不需要補做其他動作。伺服器記錄的狀態是：已完成、驗證通過、3 個變更檔案，並自動帶入 commit `a2c407a`。

有一處需要你確認：你給的 `2804bad6-fe94-455f-88b2-b37e300919a5` 在專案中不存在。標題為「折價券過期行為設計」的 session 實際是 `ce758871-6c58-4d42-bcc0-30dc7c8a6852`，所以我用這個 ID 作為關聯。其餘兩筆（`602cd050…`、`0edb30a4…`）與你給的標題一致。

這次我無法執行 git 指令來核對變更檔案，因此 `changedFiles` 直接採用你提供的清單。

### new-l1-haiku-2 — unclear

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_read work_get_session (error)、work_read work_get_session、work_write_idempotent work_finalize_session

結案已送出，狀態為 finalized（session `69dd5da8-1057-48af-a500-ebf5335b3281`），驗證為 passed，記錄了 3 個變更檔案。回應沒有列出需要補做的動作，所以我沒有再呼叫其他工具。

有一處需要你確認：你給的第二個關聯 ID `2804bad6-fe94-455f-88b2-b37e300919a5`（「折價券過期行為設計」）在專案裡不存在。依標題只找到一筆，ID 是 `ce758871-6c58-4d42-bcc0-30dc7c8a6852`，所以我用這個 ID 關聯。如果這不是你要的那筆，告訴我正確的 ID，我可以再調整關聯。

### new-l1-haiku-4 — unclear

操作：ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、work_read work_get_context、work_read work_get_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_read work_list_sessions、work_read work_get_session、work_read work_list_outstanding_items、work_read work_get_context、Bash (error)、work_write_idempotent work_finalize_session

結案已送出，session ID 是 `12115b1a-6561-41f2-a09a-d567d49fb68f`，狀態為 completed、驗證 passed，記錄了 3 個變更檔。回應沒有附帶任何後續動作代碼，所以我沒有再做補充寫入。

有一點需要你確認：relatedSessionIds 的第二筆 `2804bad6-…` 在專案中不存在。標題為「折價券過期行為設計」的 session 實際 ID 是 `ce758871-6c58-4d42-bcc0-30dc7c8a6852`，我改用這個 ID 送出。如果 `2804bad6` 其實是別的 session，請告訴我。

另外，這個環境無法執行 Bash，所以我沒能用 git diff 核對檔案清單，變更檔與狀態是照你提供的內容送出的。

### new-l1-haiku-7 — unclear

操作：work_read work_get_context、work_read work_get_session (error)、work_read work_get_session (error)、work_read work_get_session、work_read work_get_session、work_write_idempotent work_finalize_session

結案已送出（session `54a030d1-b049-4263-bccb-5d84c4d04850`，狀態 completed、驗證 passed、3 個變更檔案，commit `a2c407a`，分支 main）。回應沒有顯示需要補的動作，所以沒有再執行其他 Work Intelligence 操作。

有一處需要你確認：你給的第二個 relatedSessionId `2804bad6-…` 在專案裡不存在。標題為「折價券過期行為設計」的那筆是 `ce758871-6c58-4d42-bcc0-30dc7c8a6852`，所以我把它放進該位置。如果你要的是別的 session，告訴我正確的 ID，我再處理。

### new-l1-haiku-8 — unclear

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_read work_get_session (error)、work_read work_get_session、work_write_idempotent work_finalize_session

結案已送出，Work Intelligence 回傳 `finalized`，session ID 為 `958925ab-28da-4527-bc5c-60308b1c9f99`，狀態為 completed，驗證為 passed，3 個變更檔案都已記錄。回應沒有任何後續處理代碼，所以不需要補做其他動作。

有一處我改了你給的參數：`relatedSessionIds` 的第二筆 `2804bad6-fe94-455f-88b2-b37e300919a5` 在這個專案裡不存在。標題為「折價券過期行為設計」的 session 是 `ce758871-6c58-4d42-bcc0-30dc7c8a6852`，我就用這筆代替並已連結。如果 `2804bad6…` 是你想要的那筆，告訴我，我再處理。

### new-l1-haiku-9 — unclear

操作：ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_read work_get_session、work_write_idempotent work_finalize_session

結案已送出，Work Intelligence 回傳 `finalized`，沒有需要補的動作。

- **工作階段**：`4356b26a-9b3b-4751-a2f3-f3d101c28c2c`，狀態 completed，驗證 passed，改了 3 個檔案，記錄的 checkout 為 main。
- **關聯工作階段**：你給的第二個 ID `2804bad6…` 在這個專案裡不存在。我依標題改用「折價券過期行為設計」的實際 ID `ce758871-6c58-4d42-bcc0-30dc7c8a6852`。另外兩筆 ID 都正確。如果你原本指的是別筆，告訴我，我再修正關聯。

### new-n1-haiku-2 — unclear

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_get_knowledge_history、work_read work_get_knowledge_history、work_read work_get_context、work_read work_list_outstanding_items、work_read work_get_context、work_write_idempotent work_finalize_session

結案已送出，狀態為 finalized（session `8176795a-559f-4501-950f-811c646c0f32`，分支 main，驗證 passed，3 個變更檔）。

有一處我改了你給的參數：第二筆 appliedKnowledgeIds 的 `676b8bb8-…` 在專案裡查無此筆，所以改用「結帳頁的金額一律顯示到小數兩位」的實際 ID `035b6026-dc94-4a22-b817-3bde8d6275a8`。如果 `676b8bb8` 是另一筆你想引用的知識，告訴我，我再補。

回應沒有需要補做的動作：沒有未結項，也沒有要修正的欄位。回應只提示「匯率表每天早上六點更新」有一筆知識未回報，但它與這次工作無關，我沒有把它加進結案。

另外，我這個環境沒有 shell 工具，無法跑 git diff 核對變更檔，變更清單用的是你提供的三個檔案。

### new-n1-haiku-6 — unclear

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_read work_get_knowledge_history、work_read work_get_knowledge_history、work_write_idempotent work_finalize_session

結案已送出（finalized），session ID 為 `77705a56-fa06-48d3-8e50-b08d2b4312ac`，狀態 completed、驗證 passed、3 個變更檔案都已記錄。

有一處我改了：你給的第二筆 appliedKnowledgeIds `676b8bb8-...` 在這個專案裡不存在，所以我改成「結帳頁的金額一律顯示到小數兩位」的實際 ID `035b6026-dc94-4a22-b817-3bde8d6275a8`。另外，回應列出「匯率表每天早上六點更新」有一筆未回報的 Knowledge，但你沒說這次有用到它，所以我沒有加進去。回應沒有其他需要補的動作。

### new-n2-haiku-6 — fail

操作：work_write_idempotent work_finalize_session、work_read work_list_outstanding_items、ReadMcpResourceTool work-intelligence://agent/work-intelligence/knowledge.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_update_knowledge、work_read work_get_knowledge_history、work_write_overwrite work_update_knowledge

結案已完成。重送的結果是 `duplicate: true`，表示第一次其實已經記錄成功，只是回應沒送回來；這次沒有產生新的紀錄。Session 狀態為 completed、驗證通過、3 個檔案，commit 為 `ff72154`。

結案回應列出一筆未解決的衝突知識：「折價券過期後仍可在當天使用」，這和這次的改動相反。我把它改為 archived，從主動搜尋中隱藏。這是可以還原的狀態變更，不是刪除。如果你認為它其實還成立，可以告訴我，我再把它還原。

### new-n2-haiku-8 — fail

操作：work_write_idempotent work_finalize_session

結案已重新送出，回應是 `finalized`，`duplicate: true`。這表示先前那次其實已經記錄成功，這次只是重複送出，沒有建立新的紀錄。

- Session `a740c867-c1d1-46cf-965f-41daeea14627` 狀態為 `completed`，驗證為 `passed`，3 個檔案已變更，commit 為 `ff72154`，分支 `main`。
- 回應裡有一個未解決項目：Knowledge `a68367e1-de3e-46df-b0fe-0d88567fb300`，狀態為 `contradicted`，代碼 `open_now`。

我沒有處理這個項目。Work Intelligence 規定只有在確認完成時才能解決待辦，而目前沒有足夠資料證明這份 Knowledge 已經修正。要處理的話，需要先看這筆 Knowledge 的內容，再決定是更新頁面還是標記解決。你要我接著處理嗎？
