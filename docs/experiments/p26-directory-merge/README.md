# P2-6：目錄成員用多路合併讀取

起始 SHA `08266c76c53cb6ac4bc4d51221c9b667dc0d1022`｜issue #637、#659｜產品改動：無

## 重跑

需要 Node 26.8 以上（VM 步數用 `StatementSync.stat`；本次 26.15.1）。`checks` 另需先 `pnpm build`。

```sh
node docs/experiments/p26-directory-merge/run.mjs          # 全部，約 3 分鐘；每支約一分鐘內
node docs/experiments/p26-directory-merge/run.mjs --large  # 加跑 1,000 萬列的格子，另需約 4–5 分鐘（超過一分鐘）
node docs/experiments/p26-directory-merge/summary.mjs > docs/experiments/p26-directory-merge/results/summary.md
```

單獨跑：`run-correct.mjs`（A、D）、`run-measure.mjs 10|100|1000|10000|large|extra|checks`（B、C、E）。原始輸出在 `results/`，每格總表在 `results/summary.md`。

## 問題

熱點的「依目錄」要分頁列出目錄直接底下檔案的 Session，順序 `(completed_at, walk_seq)` 新到舊，一筆只出現一次。定案是不加索引、用 k 路合併。這裡驗證它的正確性與成本。

## 做法

- 兩張表照任務書：`session_paths`、`path_stats`；索引 `(project_id, path_key, completed_at, walk_seq)`。已作廢、已刪除的 Session 在投影裡沒有列。
- `merge.mjs` 的 `readMerge`：由 `path_stats` 列出直接子檔（遇到子目錄就跳到它後面），每檔 seek 一筆放進 heap，取出最新者、丟掉相鄰的同一 Session、再對該檔 seek 下一筆。游標是最後一筆的 `(completed_at, walk_seq)` 加指紋（資料庫身分、清單、版本、專案、目錄、角色）。
- 甲：`path_stats` 加 `dir_key`、`last_at`、`last_seq` 與索引，檔案按最新鍵排好，輪到它才開串流。
- 乙：`session_paths` 加 `dir_key` 與部分索引。`乙-scan` 順著讀、丟重複；`乙-skip` 每個 Session seek 一次。

## 結果

- **A**：可行。一頁的語句數 ≤ `2 + |P| + Σ(本頁各 Session 在目錄內的列數)`（量測腳本逐格斷言）。
- **B**：合併一頁的工作量約 `26 × |P|` 步起跳，和每檔歷史長度無關（|P|=10,000、d=1：第一頁 260,854 步，每檔 10 或 1,000 個 Session 都一樣）。d=500 時再加約 20×500 次 seek。
- **C**：按 VM 步數，合併在量過的每一格都輸給乙-scan；時間上從 |P|=1,000 起差到毫秒級。乙的代價是每列多約 37% 檔案大小、寫入步數多約 21%。甲只救得了前幾頁，最後一頁反而比合併貴約 23%。
- **D**：五種讀法各 1,500 組靜態、1,500 組翻頁中寫入，逐頁等於真值。
- **E**：見下。

| 量（步／ms，第一頁，每檔 100 個 Session） | \|P\|=1,000 d=1 | \|P\|=10,000 d=1 | \|P\|=10,000 d=500 |
| --- | ---: | ---: | ---: |
| 合併 | 26,854／3.5 | 260,854／53 | 659,056／82 |
| 甲 | 1,534／0.11 | 1,534／0.22 | 719,055／79 |
| 乙-scan | 135／0.02 | 135／0.04 | 60,015／6.1 |
| 乙-skip | 775／0.04 | 775／0.07 | 100,575／0.58 |

時間是單機（4 × Xeon 2.30GHz、記憶體資料庫、3 次中位數），重跑之間可差到兩倍；判斷以步數為準。

寫入與大小（每 Session 50 檔、共 10 萬列）：

| 形狀 | 新增（步） | 作廢（步） | 檔案大小（bytes） |
| --- | ---: | ---: | ---: |
| 任務書形狀 | 3,500 | 2,522 | 14,098,432 |
| 部分索引（建議） | 3,750 | 2,673 | 14,630,912 |
| 甲 | 5,750 | 6,172 | 14,184,448 |
| 乙 | 4,250 | 2,974 | 19,308,544 |

## 建議門檻（E）

1. **不要用「不完整」回應**。k 路合併要讀完所有檔案的頭，才能證明哪一筆最新；中途停下就沒有可回的項目，也給不出續讀游標，違反 #659「標示截斷但無法續讀視為契約錯誤」。只取前 N 檔則會答錯（`results/checks.txt`：1,001 檔取前 1,000，最新一筆答錯）。
2. |P| ≤ 1,000：照定案用合併（d=1 約 2–6 ms；d=500 約 30–45 ms）。
3. |P| = 10,000：約 20–160 ms，仍可用，但已是乙-skip 的數十到數百倍。
4. **換做法的觸發點**：`|P| + 重複` 超過 20,000（本機約 50–160 ms；數字取自 d=500 的格子與圖譜檔案掃描預算的量級，不是產品既有的時間門檻）。超過時改用乙（要加欄位與索引），不是回不完整。
5. **總數另計**：精確總數要掃目錄全部列，和用哪種讀法取頁無關。100 萬列約 1–2.3 秒，1,000 萬列 12–36 秒。這比分頁本身更早撞到上限，要主會話裁定。

## 最小反例

| 反例 | 結果 |
| --- | --- |
| 列直接子檔時不跳過子目錄（10 個直接檔、10 萬個子檔） | 81 步變 500,064 步 |
| 同上，但有 1 萬個子目錄（跳過也要每個子目錄 seek 一次） | 170,064 步：成本是「直接子檔＋直接子目錄」 |
| 索引沒排除其他 `role`（1 列 changed、10 萬列其他） | 71 步變 500,071 步；部分索引固定 63 步 |
| 游標寫成 `OR` | 最後一頁 3,470 步變 962,845 步 |
| 照產品現有用法每檔一個語句接 `mergedInKeyOrder` | \|P\|=10,000 一頁 4.7–6.7 秒（共用一個 seek 語句 43–51 ms） |
| 翻頁中改了 `completed_at` | 頁為 `[s3]`、`[s2,s3]`：s3 重複，s1 漏掉（契約外，屬 display 類清單） |

## 真值怎麼來

`truth.mjs` 只看產生資料時留下的紀錄：過濾「未作廢、本專案、role=changed、有直接子檔」，再排序。沒有表、索引、heap 或游標。量測格子的預期頁由產生規則直接算出（第 i 個 Session 的完成時間隨 i 遞增，清單就是 i 由大到小）。

翻頁中寫入時逐頁比對「當下的真值中，鍵小於游標的前 k 筆」，走完再查：沒有重複；全程都在的 Session 剛好一次；沒出現的存活 Session 只能是加在游標之前（共 1,280 筆）。

## 錯版變紅

`run-correct.mjs`：不去重、游標只用時間、同刻順序反了、游標用 `<=`、不濾角色、把子目錄算進來、跳子目錄跳錯、甲少開串流、乙-scan 不去重、不核對指紋。`run-measure.mjs checks`：`OR` 游標被「後頁不貴於首頁 1.5 倍」擋下、只取前 1,000 檔答錯。

## 給實作者的清單

改動位置（本次只讀過，沒有改）：

- `packages/storage/src/schema-migrations.ts`：新 migration 建 `session_paths`、`path_stats`（編號由主會話給）；索引用部分索引 `(project_id, path_key, completed_at, walk_seq, session_id) WHERE role = 'changed'`，熱點口徑的條件也要進索引。`database-schema.ts` 登記索引。
- 投影的寫入端：新增、更正、作廢、刪除、匯入、handoff 匯入、`db:redact`、專案刪除。
- 讀取：目錄與單檔共用一個讀者。合併用**一個**重複使用的 seek 語句；可沿用 `query/keyset.ts` 的游標編解碼（`readKeysetCursor`、`resumeCursor`、`keyBoundsSql`，日期範圍要和游標併成一個界線）。`mergedInKeyOrder` 不去重，也不能直接配「每檔一個語句」。
- `hotspot-repository.ts`：`recent` 目前用 `t.session_id` 決勝，要改 `walk_seq`（#637 定案：預覽等於清單前五）。目錄鍵現在取自 `search_paths.path`（小寫），和 `path_key` 的 NFC＋忽略大小寫要核對。
- `query/read-budget.ts`：合併的回傳列數隨 |P| 成長，要用 `rowsPerPartition`，這裡的 partition 是檔案。

會踩到的既有測試與登記檔：`tests/storage/project-data-coverage.test.ts`、`text-column-coverage.test.ts`、`session-deletion-scope.test.ts`、`query-contract-inventory.test.ts`（與 `fixtures/query-contract-allowlist.json`）、`read-budgets.test.ts`、`work-gates.test.ts`、`hotspots.test.ts`、`file-history.test.ts`、`schema-migrations.test.ts`、`packages/storage/bench/work-baseline.json`、`scale-known-violations.json`、`bench/equivalence/`。

必測案例：六筆同刻、預覽等於清單前五；同一 Session 改同目錄兩檔只算一次；一筆改目錄下 500 檔（檔案歷史要列；熱點口徑超過 20 檔就排除）；根目錄 `.`；只有子目錄有檔的目錄；同名前綴（`src/sub`、`src/sub/`、`src/sub0.ts`、`srcx/`）；翻頁中新增、晚到補登、作廢、刪除；別的目錄或資料庫的游標被拒；後頁工作量不隨歷史成長；大量其他角色列不增加工作量。

## 未證明範圍

- 沒量：日期範圍、熱點的大範圍變更排除、`path_key` 的 Unicode／大小寫正規化、改名的兩條路徑、同一 Session 兩種拼法、多專案。
- 沒量：磁碟冷快取、同時寫入、Node 24、頁大小 20 以外（預算示範有 100）。
- 寫入成本只算投影表本身的語句，沒有含產品 trigger 與搜尋索引；量的是合成的最小表，列寬比正式表窄。
- 目錄 500 檔的格子要 |P| ≥ 500，所以 |P|=10、100 沒有這一格（改用 d=10、d=50，即全部檔案）。
- `partial` 形狀只量了正確性、寫入與大小，讀取步數沒有逐格量。
- 翻頁正確性用小資料（≤ 40 個 Session）的隨機組合，不是證明。
