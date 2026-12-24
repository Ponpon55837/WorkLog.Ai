# 任務：第二階段 P2-8 前置：等價檢查補上路徑排名的案例（雲端）

輪次：p2-path-cases 第 1 輪｜產品改動：無

不變式範圍：單點（只在等價檢查加案例，不改產品程式）

共用狀態：無（案例只讀資料庫）
欄位讀者：不加欄位。開工時跑 `git grep -nE "SELECT \*" -- packages/storage/bench/equivalence`，把結果寫進報告。

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
分支：claude/p26-path-cases。

## 根因
等價檢查用來證明「改版前後答案相同」。現在 `recall` 與 `getContext` 給路徑的案例只比對 Knowledge，沒有比對 Session 的排名順序，所以之後改路徑索引時，Session 排名變了也不會紅。補案例，讓順序成為被比對的答案。

## 要加的案例（`packages/storage/bench/equivalence/cases.mjs`，照現有案例寫法，用 `both(名稱, n, "sequence", …)`）
每個案例比對完整的 Session 序列與 Knowledge 序列（只比 ID 與順序），加上答案的完整度欄位。

| 案例 | 查詢路徑怎麼選（由資料庫算出，選法要確定、可重跑） | 必須變紅的錯版 |
|---|---|---|
| `recall (paths, exact)` | 最大專案裡使用次數最多的完整路徑 | 讀取後不照原本列序排回 |
| `recall (paths, cold path hot basename)` | 檔名最熱、但該完整路徑只出現 1 到 3 次 | 只依檔名取候選，不比路徑 |
| `recall (paths, middle directory)` | 某條路徑的第 2 到第 3 段 | 只做後綴比對 |
| `recall (paths, longer query)` | `repo/` 加一條存在的路徑 | 漏掉「查詢比存的長」的反向後綴 |
| `recall (paths + q)` | 完全相等的那條路徑加一段文字 | 只對文字命中的文件補查路徑 |
| `getContext (paths)` | 完全相等與中間目錄兩條一起給 | 推測路徑的順序顛倒 |

- 選路徑的規則放 `selectors.mjs`（照現有檔案的寫法）；同分時用路徑文字排序決定，不可依 rowid。
- 選不到合適路徑的規模要明確標「選不到」，照現有機制處理，不得當成通過。
- 先確認現有案例是不是已有相近的（`cases.mjs` 約 641 到 700 行；`coverage.mjs` 的對照與 `gap`）。已覆蓋的就擴充那一個，不另加重複的；`coverage.mjs` 的 `gap` 有被補上的要改成 `case`。
- 錯版的證據：在暫時改過的產品程式上跑對應案例看到紅，記下輸出，再還原。錯版不提交。

## 不做
- 不改產品程式、不改 `packages/storage/bench/work-baseline.json`、`scale-known-violations`、`expected-differences.json`、`body-differences.json`。
- 不加規模檢查（scale）的案例：會動到凍結的清單，由主會話另外處理。你可以用一次性的腳本量「冷路徑熱檔名、中間目錄、熱檔名」三種查詢在 S 與 M 的讀取步數，把數字列在報告。
- 如果某個案例在基準上就和基準版本不同，停在那個案例，報告差在哪幾筆、哪個提交造成（`git log -S`），不要登記成預期差異。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/advice-p2-path-ranking.md、S/redesign/advice-p2-path-ranking-disposition.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-p2-path-ranking.md；工作記錄查詢 S/wi-q/s-p26q.out。
第二階段對照：
- Session 路徑排名的順序被比對：缺（本任務的六個案例）
- Knowledge 路徑命中：已覆蓋（等價案例「knowledge.appliesTo (recall)」）

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-feedback`，`git switch -c claude/p26-path-cases 30d3c955d59b61ec116296dbfa428c51a5af3133`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 一個提交。都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、tests/storage 裡讀等價檢查檔案的測試、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`。
- commit 英文訊息，寫 `#659`；推送的內容不寫模型名稱。
- 只推 claude/p26-path-cases；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 90 分鐘內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 路徑案例結果」：起始與結束 SHA；每個案例在 W、S、M 選到的路徑形狀與比對筆數；錯版變紅的輸出；三種查詢的讀取步數表；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，沒有就寫不做與理由）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
