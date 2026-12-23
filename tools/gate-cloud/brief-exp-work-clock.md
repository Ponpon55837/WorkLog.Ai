# 雲端實驗：工作量帳本的模擬時鐘，不再隨遷移筆數移動

輪次：帳本時鐘實驗 第 1 輪｜產品改動：無

目的：只做可重播的實驗，回答「把開庫耗用的時鐘讀數固定後，答案核對碼是否不再隨遷移筆數改變，又仍抓得到真的改變」。不提交產品，不改帳本。結果會交給顧問複核，再由使用者決定要不要採用。

## 原則與證據
- 依據 S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是：從根因出發、不疊床架屋、不為過關而動測試、結果如實）。
- 不做前例研究：主會話已查 CockroachDB 的 rttanalysis（預期次數存檔、超出範圍失敗、用 -rewrite 重寫），它沒有這個時鐘問題；本題由實驗直接判定。
- 已知（對照實驗）：137a8ba5 對帳本全綠；加一筆空遷移 71（`sql: "SELECT 1;"`）就有 10 行 FAIL：7 個案例的 `result`、`(fixture)`、recall evaluator 的 rows +3 與 bytes +24。
- 假設（讀碼，未實測）：`packages/storage/bench/lib/work-baseline.mjs` 的 `pinClock(…, { logical: true })` 每讀一次前進 1 ms；`packages/storage/src/schema-migrations.ts` 每套用一筆遷移寫 `applied_at` 讀一次時鐘，所以多一筆遷移，之後種下的時間全部 +1 ms，而有些 `result` 雜湊含由時間算出的版本字串。

## 起點
- 儲存庫 Ponpon55837/WorkLog.Ai，`git fetch origin claude/exit-a5`，補成完整歷史。
- P = `137a8ba5`（完整 SHA 用 `git rev-parse` 取得並寫進報告），C = `11d283aba1469d50bff02f9ce8565927aa37a4e0`。
- Node 26.15.1 linux-x64，從 nodejs.org 下載並核對 SHASUMS256.txt。各版本用自己的暫時 worktree，`pnpm install --frozen-lockfile`、建置後跑 `pnpm test:work`。不同 worktree 的執行可平行，最多同時 3 個。

## 公式與改法
`fresh open 後的時鐘讀數 = open 前的讀數 + N`，N 為常數，與遷移筆數無關。N 取 P 開一個全新檔案實際耗用的讀數（實測，不要假設是 70），這樣舊帳本值應原樣成立。
只改 `packages/storage/bench/`：讓 pinClock 回傳的控制能讀出與設定讀數，`read-paths.bench.mjs` 的 `createStore` 用它。先列出所有開庫處（createStore、renewStores、`:memory:`、評估工具自己開的連線），印出每處實際耗用的讀數，再決定哪些要固定，理由寫清楚。不得改產品程式、帳本、容差或雜湊函式。

## 實驗
| 編號 | 版本 | 預期 |
|---|---|---|
| E1 | P＋改法 | 104 案例對未修改的帳本全綠 |
| E2 | E1＋空遷移 71 | 7 個 `result` 不變；只剩 `(fixture)`、recall evaluator rows +3、bytes +24 |
| E3 | C＋改法 | 7 個 `result` 不變；只剩 `(fixture)` 與 recall evaluator 的 rows、bytes、vmSteps |
| E4 | E2 再加第二筆空遷移 72 | 7 個 `result` 仍不變 |
| E5 | E1 重跑一次 | 每個數字與 E1 相同（決定性） |
| M1 | E1＋改壞一個答案（例如 7 個案例之一的回傳欄位多一個字或排序反轉） | 該案例變紅 |
| M2 | E1＋讓一個產品寫入多讀一次時鐘並把它存進版本時間 | 如實記錄哪些案例變紅、哪些沒有 |
| M3 | E1＋把 N 改成 N+1 | 7 個 `result` 應變紅，證明根因就是這一毫秒 |

另外只讀不改地回答：`packages/storage/bench/equivalence/` 與 `scale.bench.mjs` 也用 pinClock，有沒有同一個問題；固定後有沒有原本抓得到、現在會漏掉的真實改變（例如遷移裡用時鐘寫了資料），請主動找最小反例。
預期不成立時：寫出最小反例與原因，最多再試一種更簡單的改法，然後停止，不要調到綠。

## 固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案。
- 不提交、不推送、不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence、不用 `--update-baseline`。記憶筆記裡的授權是給主會話的，對你不適用。
- 單次等待用背景加通知，不用長 sleep。只結束自己啟動的行程。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。用繁體中文回報，做完就結束。

## 完成條件
最後一則回覆標題「# 帳本時鐘實驗結果」，內含：
1. 起始 SHA、Node 版本、每處開庫耗用的讀數與 N。
2. 改法的完整 `git diff`（放在一個程式碼區塊）。
3. 每個實驗：結束碼、FAIL 行全文、與預期是否相符。
4. 主張分級（實測／讀碼／推論）、反例嘗試、沒有證明的範圍。
