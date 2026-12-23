# 有界差分在真實 SQLite 上的驗收素材（#659 P2-0）

不變式：任何切片大小、任何中途提交之後，追平時 `P(F) = rebuild(F)`。兩條真實的 WAL 連線，一條改事實，一條推進投影，順序由程式控制。
情境只透過 `contract.mjs` 的 driver 介面操作；`reference-driver.mjs` 是證明「情境會過、也會紅」的最小模型，不是框架。

| 檔案 | 內容 |
| --- | --- |
| `contract.mjs` | driver 介面、可申報的能力、片的上限、工作量計數的名稱 |
| `truth.mjs` | 真值：直接從事實用迴圈計算，不知道投影、SQL 或 driver |
| `reference-driver.mjs` | 參考模型與 17 個錯版 |
| `harness.mjs` | 兩條連線的暫存資料庫，以及每次提交都檢查的性質 |
| `scenarios.mjs` | 25 個情境 |
| `representative.mjs` | 最小代表案例，逐片印出 P |
| `random.mjs` | 有種子的隨機序列與縮小 |
| `work.mjs` | 一片的工作量計數 |
| `raw-vs-distinct.mjs` | 原始項目數與去重後路徑數的差別，經由產品的寫入與匯入 |

## 執行

先 `pnpm build`。每支各自獨立，可以同時跑，各在 60 秒內結束。

```sh
node docs/experiments/p20-sqlite-diff/verify.mjs            # --driver=<路徑>；--without=walk 可看未涵蓋的樣子
node docs/experiments/p20-sqlite-diff/mutants.mjs
node docs/experiments/p20-sqlite-diff/representative.mjs    # --fault=walked-is-done 可看怎麼錯
node docs/experiments/p20-sqlite-diff/random.mjs            # --seed=N 重播；--faults 用隨機序列找每個錯版
node docs/experiments/p20-sqlite-diff/work.mjs
node docs/experiments/p20-sqlite-diff/raw-vs-distinct.mjs
```

`verify.mjs` 的結束碼：0 全過、1 有失敗、2 沒有失敗但有情境未涵蓋。

## 每次提交都檢查的性質

- `cursor-past-work`：這一片讓游標越過的擁有者，在這次提交時就等於 `rebuild(F)`。游標跳過頭、用了舊的預讀都會在這裡紅，
  不必等到最後；有些錯最後會被佇列補好，只看終點看不到。
- `false-current`：回報 current 時，全部的列與不完整標記都等於真值。
- `early-ready`：由 building 變成 ready 的那次提交，全部等於真值。
- `needless-write`：寫入的列數等於這一片前後真正不同的列數。
- `diverged`、`stalled`：停止寫入後一定做得完，而且等於真值。

## 哪裡會跨交易

- 重建列舉與展開各有一個持久游標。
- 佇列也跨片：一個 revision 可以有很多擁有者。但每一列涵蓋時都從當前事實重算整個擁有者，涵蓋與投影同一交易，
  所以它的位置不帶舊內容，不是第三個需要另外證明的游標。情境 6 與隨機序列涵蓋它。

## 接上時容易漏的兩件事

- `owners(P)` 是**所有**依擁有者存的投影表的聯集，包含不完整標記。只掃路徑列時，事實已不在、只剩標記的擁有者
  會讓範圍永遠不完整（情境 8c，錯版 `rows-only`）。
- `state = building` 且 `build_cursor` 為 NULL 有兩種意思：還沒開始，或已列舉完在追平。重建開始時若已追平，
  `last_revision` 本來就等於 `build_from`，也分不出來。參考模型用「`build_from` 不是 NULL」表示列舉中。

## 工作量

`W_batch = W_seek + W_candidates + W_diff + W_write`。每片的上限是擁有者數（含已作廢與佇列列）與 JSON 位元組數，
先到先停，所以 JSON 位元組最多超過上限一個來源。`work.mjs` 以計數比較；虛擬機步數由 Python 重放同一批敘述取得，
沒有 `python3` 時印 `not counted`。只看傳回的列數不夠：錯版 `group-scan` 傳回的列一樣多，步數卻隨總數成長。

## 上限用哪一個數

`b` 是兩個 JSON 欄位的 `octet_length` 相加，`r` 是走過的項目數，`n(e)` 是正規化後的不同路徑數。

- `json_each` 先解析整份文字才給第一列，所以 `LIMIT K + 1` 擋不住解析，只有 `b` 擋得住。
- 每個項目至少兩個位元組，`r ≤ b / 2`。所以 `W_candidates ≤ b + r ≤ 1.5 b`，由 `b` 一項就能蓋住。
- 「原始筆數各自不超過 K」會誤判合法資料，也不充分：兩份清單各自合格時，聯集最多可到 `3K`。
- 建議：`b > B` 就不解析、標示不完整；否則邊走邊去重，第 `K + 1` 個不同路徑出現就停，並標示不完整。
  超量由 `n(e) > K` 決定，預算以 `b` 扣款。
- `B = 2K(6 · 1000 + 3) + 64K`，K = 800 時約 9.66 MB：清單不重複、路徑不超過 1,000 字元時，`n(e) ≤ K` 一定放得下。
  重複或更長的路徑可能超過 `B`，這時會保守地標示不完整。
- 現有的讀取上限 `MAX_STORED_CHANGED_FILES_JSON_BYTES` 是 200 條路徑的量，一次合法的完成寫入就能超過，不能拿來當 `B`。

合法寫入能存多少：一次完成最多 800 個原始清單項目與 200 筆變更；`merge` 沒有總數上限。
逐字相同的重複只有匯入（或手改）才會出現。同一檔案的多種拼法在 POSIX 上合法寫入就做得到，因為反斜線是檔名字元，
解析後才換成 `/`；Windows 未驗證。

## 接上正式框架

1. 新增一個 driver 模組，匯出 `createDriver()`，實作 `contract.mjs` 開頭的方法，以 `--driver=<路徑>` 執行 `verify.mjs`、`representative.mjs`、`random.mjs`。
2. 做不到的能力不要放進 `abilities`，對應情境會列為 UNCOVERED。切片方式不同而到不了情境的前提時也是 UNCOVERED。
3. `step()` 一次最多提交一片，`work.rowsWritten` 要是真正執行的寫入列數。
4. `snapshot()` 的 `sources` 要直接讀事實表，不可讀投影。
5. `work.mjs` 只量參考模型：它需要逐句的 `onStatement`。正式框架用 repo 自己的讀取計數量同樣三種片即可。

## 範圍

喚醒、行程中斷、檢查點與排程見 `p20-wake-crash`，這裡不重測。只在 Linux 跑過。

## 裁定（12-23，P2-0 照這裡）

1. `owners(P)` 是所有依擁有者存放的投影表的擁有者聯集，含 `projection_skips`，由表的宣告推出，不手列。
2. `build_cursor` 的值帶階段前綴，含追趕階段；NULL ⟺ 還沒開始列舉。
3. `過大 ⟺ b > B ∨ n(e) > K`。`b` 是兩個欄位的 `octet_length`，解析之前先查；之後邊走邊去重，數到 K + 1 個不同值就停。單批預算以 `b` 計。
4. B 不沿用 `MAX_STORED_CHANGED_FILES_JSON_BYTES`。約 9.66 MB 是「不誤判合法 finalize」的下界，P2-0 開始時量持鎖時間後定案；若必須更小，寫成限制，讀者不得回 `complete`。
