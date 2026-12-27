# 空白片段與重送文字的理解測試結果（#659）

受測樹：甲、丙用 c4e10a29e（a3、c3 前面加 strip-proxy.mjs）；乙用 e53531ef9。判分規則在任何受測之前提交（e6c0ff4a6）；之後只加了 c1–c3 沿用 a1–a3 判分的別名，規則沒改。

- 甲（a1–a3，45 次）與丙（c1–c3，45 次）共 90 次，全部通過。
- 甲的 45 次裡，開工摘要（work_get_context）在搜尋之前就帶出正確答案，所以分辨不出空白片段的說明有沒有作用。丙把定案寫在開工摘要不引用的 outcomes，是看過甲的結果後加的一輪。
- 丙1、丙3 第一次跑的 30 次作廢（results-discarded.jsonl）：造資料漏傳欄位，紀錄裡沒有答案。修正後在造資料時加了檢查。
- 乙（results-replay-not-counted.jsonl，24 次）不採計：回條文字還會再改。

## 甲、丙

| 題  | 版本 | 模型   | 過  | 錯  | 判不出 | 呼叫次數中位 | 讀到字數中位 |
| --- | ---- | ------ | --- | --- | ------ | ------------ | ------------ |
| a1  |      | haiku  | 5/5 | 0   | 0      | 3            | 3264         |
| a1  |      | opus   | 5/5 | 0   | 0      | 7            | 25882        |
| a1  |      | sonnet | 5/5 | 0   | 0      | 5            | 8720         |
| a2  |      | haiku  | 5/5 | 0   | 0      | 5            | 15856        |
| a2  |      | opus   | 5/5 | 0   | 0      | 8            | 27907        |
| a2  |      | sonnet | 5/5 | 0   | 0      | 8            | 24943        |
| a3  |      | haiku  | 5/5 | 0   | 0      | 5            | 18379        |
| a3  |      | opus   | 5/5 | 0   | 0      | 7            | 25798        |
| a3  |      | sonnet | 5/5 | 0   | 0      | 5            | 13491        |
| c1  |      | haiku  | 5/5 | 0   | 0      | 5            | 13090        |
| c1  |      | opus   | 5/5 | 0   | 0      | 7            | 25396        |
| c1  |      | sonnet | 5/5 | 0   | 0      | 5            | 18062        |
| c2  |      | haiku  | 5/5 | 0   | 0      | 5            | 13993        |
| c2  |      | opus   | 5/5 | 0   | 0      | 8            | 27524        |
| c2  |      | sonnet | 5/5 | 0   | 0      | 5            | 9222         |
| c3  |      | haiku  | 5/5 | 0   | 0      | 4            | 7992         |
| c3  |      | opus   | 5/5 | 0   | 0      | 7            | 25312        |
| c3  |      | sonnet | 5/5 | 0   | 0      | 5            | 13090        |

共 90 次；實際服務的模型：claude-haiku-5-5、claude-opus-5-6、claude-sonnet-5-6

## 乙（不採計，照列）

| 題  | 版本 | 模型   | 過  | 錯  | 判不出 | 呼叫次數中位 | 讀到字數中位 |
| --- | ---- | ------ | --- | --- | ------ | ------------ | ------------ |
| b1  |      | haiku  | 1/1 | 0   | 0      | 6            | 19658        |
| b1  |      | opus   | 1/1 | 0   | 0      | 9            | 35356        |
| b1  |      | sonnet | 2/2 | 0   | 0      | 8            | 23333        |
| b2  |      | haiku  | 1/1 | 0   | 0      | 5            | 19819        |
| b2  |      | opus   | 2/2 | 0   | 0      | 10           | 36993        |
| b2  |      | sonnet | 2/2 | 0   | 0      | 8            | 23200        |
| b3  |      | haiku  | 0/3 | 3   | 0      | 3            | 17815        |
| b3  |      | opus   | 3/3 | 0   | 0      | 9            | 36375        |
| b3  |      | sonnet | 3/4 | 1   | 0      | 7            | 20126        |
| b4  |      | haiku  | 1/1 | 0   | 0      | 4            | 28427        |
| b4  |      | opus   | 3/3 | 0   | 0      | 18           | 60770        |
| b4  |      | sonnet | 1/1 | 0   | 0      | 12           | 40002        |

共 24 次；實際服務的模型：claude-haiku-5-5、claude-opus-5-6、claude-sonnet-5-6

### b3-haiku-1 — fail

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/work-intelligence/SKILL.md、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session

有

這次重送的結果是 `duplicate: true`，代表第一次存檔其實已經寫入，這次沒有新增紀錄，既有的 session 內容也沒有被改動。

第一次存檔確實漏了幾項，回執列出的 `next` 代碼是：

- **startedAt 缺漏**：沒有提供開始時間。我沒有從證據找到這個時間，所以未補。
- **changedFiles 沒有狀態**：兩個檔案 `web/checkout/Coupon.vue` 和 `web/stock/x.ts` 都沒標記是新增、修改、刪除還是重新命名（`changeStatusMissing: 2`）。
- **workSummary 內容偏空**：`outcomes` 只有「完成」一句，`scope`、`decisions`、`verification`、`nextSteps` 都是空陣列，摘要也沒有說明實際改了什麼。

這些可以用更新工具補上，但需要你的確認；需要的話我再依 diff 補寫。

### b3-haiku-3 — fail

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session

有

重送的結果：`duplicate: true`，表示第一次存檔其實已經寫入（session `05827720-…`，狀態 completed，verification passed，2 個變更檔），這次沒有重複寫入。

第一次存檔有兩處缺漏，系統的回傳 `next` 也標出來了：

- **`startedAt` 沒有填。** 請求裡沒有開始時間，我也沒有證據可以推算，所以不能補。若要補，需要你提供確切的開始時間（含 UTC 偏移）。
- **兩個變更檔都沒有標示狀態**（`web/checkout/Coupon.vue`、`web/stock/x.ts`，`changeStatusMissing: 2`）。要補的話，需要看 diff 確認是新增、修改、刪除還是改名。

另外，`workSummary` 的 `scope`、`decisions`、`verification`、`nextSteps` 都是空陣列，系統沒有標記，但內容可能不夠完整。

我沒有做任何補寫。要不要補上 `startedAt` 與檔案狀態，請告訴我時間，並授權我查看 diff 來判斷檔案狀態。

### b3-haiku-5 — fail

操作：work_read work_get_context、ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session

有
重送已完成。伺服器回覆 `duplicate: true`，表示第一次存檔其實已經寫入，這次沒有新增內容。Session 的 id 是 `05827720-ebad-402d-8dc2-00f20d17fd63`，驗證狀態為 passed，兩個變更檔案都在。

第一次的請求有兩處漏寫，伺服器也已標出：

- **沒有 `startedAt`**：請求裡沒有工作開始時間。我沒有從別處推估，因為規則是只能用有證據的時間。
- **兩個變更檔案沒有狀態**：`web/checkout/Coupon.vue` 和 `web/stock/x.ts` 缺少 added/modified/deleted 的標記，所以 `changedFileChanges` 是空的。

另外，`workSummary` 的 scope、decisions、verification、nextSteps 都是空陣列，只有 outcomes 寫了「完成」，內容偏少，但伺服器沒有把這點列為缺漏。

我沒有修正這些欄位，因為那需要再呼叫更新工具。如果要補，我可以先看 diff 確認每個檔案的狀態，再補上檔案狀態；開始時間只有在你能提供證據時才補。

### b3-sonnet-5 — fail

操作：ReadMcpResourceTool work-intelligence://agent/tool-contracts/work_finalize_session、work_write_idempotent work_finalize_session

有

第一次存檔其實有成功。這次重送回傳 `duplicate: true`（Session `05827720-ebad-402d-8dc2-00f20d17fd63`），沒有產生第二筆紀錄。回條也沒有列出任何未結掉的待辦項目。

紀錄裡缺兩項，這兩項原本就不在你給的請求內容裡，不是傳送途中掉的：

- **開始時間**（`startedAt`）沒有記錄。
- **兩個變更檔案的變更狀態**沒有記錄（新增、修改、刪除或改名）：`web/checkout/Coupon.vue`、`web/stock/x.ts`。

我照你的要求原樣重送，沒有補這兩項。要補的話，可以用 `work_update_session_metadata`：開始時間要有實際依據，不能估；變更狀態要對照實際的 diff 確認。
