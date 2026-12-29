# 審查結果頁的知識頁狀態：為什麼會說錯（未修）

`pageState`（`packages/storage/src/agent-review-service.ts`）用 `MAX(版本的 created_at) >= completed_at` 判斷「審查完成後這一頁有沒有更新」。

不變式：適用對象＝已完成審查列出的每一頁｜時間點＝任一次列出｜正確答案＝「已更新」⟺ 頁面目前的版本不是審查完成當下的那一版。

## 最短反例（都只用正常操作，實際跑過）

| 步驟 | 畫面 | 事實 |
| --- | --- | --- |
| 時鐘快 1 小時時存檔 → 時鐘校正 → 完成審查 | 已更新 | 完成後沒有人存過 |
| 完成審查 → 時鐘慢 1 小時 → 存檔 | 沒有變動 | 完成後存過一版 |

## 根因

比的是兩個時鐘時間，而完成當下頁面是哪一版沒有記下來。版本時間又一定晚於該頁所有版本，所以快過的時鐘會一直留著。只改這個函式，沒有任何現成資料能分辨兩種情況。

## 做法（要動到別處，等決定）

1. 完成審查時，在 `completion_pages_json` 每一頁多記目前版本的 id（沒寫過是 null）；列出時 `已更新 ⟺ 目前版本的 id 不同`，不再看時間。匯入改號不改 id。
2. 要動：`agent-review-service.ts` 的 `completionPages`、`storedCompletionPages`、`parseStoredPages`、`withKnowledgePages`；`packages/schema` 的 `storedAgentReviewPagesSchema`；對外回傳要去掉 id；測試裡逐字比對這份清單的地方。欄位已存在，不用遷移；匯入的檢查收未知欄位。
3. 要決定：已經完成的舊審查沒有這個 id，補不回來。建議顯示既有的「無法確認」（`unconfirmed`），不再用時間猜。
4. 跨電腦：審查帶到另一台時，那台的頁面若是別的版本，會顯示「已更新」，即使那一版比較舊。
