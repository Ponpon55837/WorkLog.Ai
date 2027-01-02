# 讀寫矩陣的跑法

欄 × 壞法 × 列 × 入口，用受審提交自己的 `tests/{storage,server,mcp}/damaged-cell-*.test.ts`，兩版 Node 各跑一次再逐格比對。全部是合成資料。

1. Node 從 nodejs.org 下載，用同目錄的 `SHASUMS256.txt` 核對，把它的 `bin` 放在 `PATH` 最前面。
2. 受審提交放在獨立、乾淨的工作樹：`git worktree add --detach <樹> <提交>`，在裡面跑 `pnpm install --frozen-lockfile`，再跑 `pnpm build`（server 那組沒建置跑不起來）。
3. `tools-rt/matrix.sh <樹> <輸出資料夾>`。全跑粗估一小時左右，是推算、沒有實測；請放背景，不要設短的時限。
4. `python3 tools-rt/compare.py <A> <B>`。有任何不同、缺格、缺檔就以 1 結束。

環境變數：

| 名稱 | 意思 |
| --- | --- |
| `SUITES` | 只跑其中幾組，例如 `"server mcp"` |
| `FILES` | 只跑一個測試檔（要配單一 `SUITES`） |
| `CELLS` | 不設＝全部的格（`DAMAGED_CELLS=every`）；設成空字串＝預設抽樣，約 6 分鐘 |

輸出資料夾：

- `what.txt`：提交、工作樹有沒有改過、Node 與 SQLite 版本、各組結束碼
- `<組>.jsonl`：一行一格，`{"column","damage","row","entry","result"}`；`result` 空字串＝對，有字＝看到的錯，沒有這個欄＝沒有列放得下這個壞字
- `<組>.json`：vitest 的 JSON 報告；`<組>.log`：畫面輸出

交回比對時，`what.txt`、三個 `.jsonl`、三個 `.json` 都要。時限調到 30 分鐘，只避免全跑的長測試被當成卡住，不改判定。
