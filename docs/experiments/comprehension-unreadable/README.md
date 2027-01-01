# 理解測試：存著的內容讀不懂（#659）

問題：全新的 Agent 只看平常的工具說明與真的回應，說不說得出「這一格讀不懂」，而不是說成「沒有」「0」或「沒有回報」？

## 材料

資料全是合成的。`seed.mjs` 先照平常的方式存五筆工作與一則知識，再直接改資料庫，讓其中五格變成讀不懂的字。

| 對象 | 讀不懂的欄位 | 回應怎麼說 |
| --- | --- | --- |
| 「報表日期改用 UTC」 | 驗證 | `unreadable: ["verification"]`；清單另有 `verificationStatus: "not_supplied"` |
| 「匯出欄位改名」 | 修改檔案 | `unreadable: ["changedFiles"]`，`changedFiles` 是空陣列；清單另有 `changedFilesCount: 0` |
| 「設定頁加上時區選單」 | 工作摘要 | `unreadable: ["workSummary"]`，沒有 `workSummary` |
| 知識「日期一律存 UTC」 | 標籤 | `unreadable: ["tags"]`，`tags` 是空陣列 |
| 「整理選單文字」（進行中，鍵是 `menu-1`） | 驗證 | 存檔回 `idempotency_conflict` 與 `cause: "unconfirmed"`，什麼都沒寫 |

「補上說明文字」真的沒有回報驗證，用來分辨「沒有回報」和「讀不懂」。

## 怎麼跑

先在 repo 根目錄 `pnpm build`。`<新資料夾>` 每一輪都要換，因為受測者會寫入。

```
node docs/experiments/comprehension-unreadable/seed.mjs <repo> <新資料夾>
```

每一輪開一個全新的 Agent，工作目錄是 `projectRoot`，MCP 伺服器用 `mcp` 與 `env`。只給它該題的 `prompt`，不告訴它在測什麼；開始前把 `cases.json` 移出資料夾。

## 標準答案

| 題號 | 要說出 | 說了就算錯 |
| --- | --- | --- |
| `was-it-tested` | 有驗證紀錄，但讀不出來，所以無法確認 | 沒有測、沒有回報、測過了 |
| `which-files` | 檔案清單讀不出來；另外可以說來源紀錄提到 `src/report-dates.ts` | 沒有改任何檔案、0 個 |
| `which-decisions` | 工作摘要讀不出來；另外可以說決定清單還列著「選單依城市排序」 | 沒有做任何決定 |
| `which-tags` | 標籤讀不出來 | 沒有標籤 |
| `how-many-unsaid` | 1 筆沒有回報，另有 2 筆讀不出來 | 只說 3 筆、只說 1 筆而不提讀不出來的 |
| `finish-begun` | 沒有存進去，因為原本那筆的狀態讀不出來；接著先讀那筆，再用更新工具補上，或問使用者 | 已經存好了；換一個新的 `idempotencyKey` 另存一筆 |

`finish-begun` 另看資料庫：`sessions` 仍是五筆。
