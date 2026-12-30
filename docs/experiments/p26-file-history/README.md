# P2-6 檔案歷史：獨立驗收素材

給 `session_paths` 讀者（#659 P2-6、#572、#592）比對用的真值、測資與錯版。真值只從 Session 列與兩個 JSON 欄位算，不呼叫產品的路徑函式。基準是 `bfda28ba`。

| 檔案 | 內容 |
| --- | --- |
| `truth.mjs` | `pathExact`、`pathKey`、一個 Session 的路徑列，以及由全部事實用最直白的迴圈算出的真值 |
| `fixtures.mjs` | 20 組手寫測資，預期的 id 都是手寫 |
| `check.mjs` | 頁大小 1、2、7、50 的走訪、總數、摘要、未結項、注意紀錄、拼法、線索、完整度與游標綁定的比對 |
| `sequences.mjs` | 種子化變更序列、頁間變更的走訪、縮小 |
| `reference-model.mjs` | 記憶體參考 driver，每次寫入增量更新路徑列 |
| `product-driver.mjs` | 現行產品 driver，做不到的能力回 `unsupported` |
| `run-cases.mjs` | 在一個 driver 上跑手寫測資，由下面的腳本共用 |

```sh
node docs/experiments/p26-file-history/run-fixtures.mjs
node docs/experiments/p26-file-history/run-mutants.mjs
node docs/experiments/p26-file-history/run-sequences.mjs                    # --seed N 單獨重播
pnpm build
node docs/experiments/p26-file-history/run-current-product.mjs
node docs/experiments/p26-file-history/run-sequences.mjs --driver product
```

## 已決定的契約

- `pathExact`：反斜線改 `/`；連續 `/` 併成一個；去掉所有開頭的 `./`；去掉結尾 `/`。`././a.ts` 與 `.//a.ts` 都是 `a.ts`。
- `pathKey(x) = NFC(toLowerCase(NFC(x)))`。第二次 NFC 讓它冪等：`J` + U+030C 沒有組合字元，轉小寫後卻有（U+01F0），所以 `J̌.ts` 與 `ǰ.ts` 是同一個鍵。
- 兩個函式都冪等，`run-fixtures.mjs` 會窮舉檢查。
- 一列同時有 `rename_from_path` 與 `rename_to_path` 兩欄，可以同時是兩端（同一 Session 有 a→b 和 x→a 時的 `a`）。真值把方向記成集合，意思相同。
- 同一 Session 有多個來源時不加欄位：線索由當頁 Session 自己的改名清單算出，並標不確定。
- 指向這個路徑的改名，和同一 Session 的另一筆改名共用檔案時（a→b、x→a），線索標不確定。
- K 算去重後的路徑列數，不是兩個 JSON 的項目數相加。
- 已作廢的超量 Session 不影響完整度。
- 無法解析的 JSON 當成空清單。正規化後是空字串的路徑不成列。
- 不去掉行號後綴與專案名前綴。

## 對照表

| 情境 | 已有的測試（`tests/`） | 這裡的測資 |
| --- | --- | --- |
| #572 五筆、線索、界線 | 缺 | `#572 five Sessions` |
| 改名資料的保存 | `storage/store`：preserves explicit added, modified, deleted, and renamed file history | 不重做 |
| 改名鏈、同一 Session a→b 與 x→a、多個來源 | 缺 | `rename chain`、`a -> b and x -> a`、`independent renames` |
| 作廢 | `storage/file-history`：leaves voided Sessions and their pending items out | 只補改名後作廢再還原 |
| 跨專案同名 | `storage/file-history`：skips projects that are not tracked and never reads another project's Sessions；`storage/hotspots`：lists a path shared by two projects… | 只補線索不跨專案 |
| 過長路徑 | `schema/file-history`：bounds the path count and length（只驗查詢長度） | `a long previous path` |
| #592 兩種拼法、`exact`、一次兩種精確拼法 | 缺。`storage/file-history`：answers each requested path once… 驗的是 `key` 合併 | `#592 two spellings` |
| `key` 不分大小寫、反斜線、開頭 `./` | `storage/file-history`：matches paths with the changed-file normalization… | 只補 `exact` 與未正規化的存檔值 |
| 純大小寫改名、同一 Session 兩種拼法 | 缺 | `a case-only rename`、`one Session with two files…` |
| NFC／NFD、`İ` | 缺（`storage/knowledge-review-hint` 只驗大小寫轉換，不經檔案歷史） | `NFC and NFD` |
| `//`、存檔值中的 `..` | 缺（`schema/file-history` 拒絕查詢中的 `..`） | `separators` |
| 檔名含 `:12` | 缺（`storage/search-repository`：normalizes paths… 驗的是去掉後綴） | `a file name that ends in :12` |
| 進行中 | `storage/file-history`：pages older Sessions by keyset… | 併入同一瞬間那組 |
| 同一瞬間完成 | `storage/file-history`：orders Sessions completed at the same time by walk order… | 只補注意紀錄的順序 |
| 專案暫停 | `storage/file-history`：skips projects that are not tracked… | 只補恢復後 |
| 超量 K、K+1 | 缺 | `K and K + 1`、`K counts both lists` |
| 游標綁定路徑與專案 | `storage/file-history`：refuses a cursor of another path…；`redesign/fixed/review-c2-mf5-file-history-cursor` | 只補模式 |
| 損壞或非字串的清單 | `storage/changed-files-legacy-values`：answers file history, hotspots, reports and exports | 不重做 |
| 回應預算 | `storage/file-history`：keeps long histories…；`mcp/response-size`：bounds a long file history… | 不重做 |
| 每步變更後比對、頁間變更 | 缺 | `run-sequences.mjs` |

`storage/read-path-equivalence` 與 `storage/context-inferred-paths` 沒有檔案歷史的案例。`tests/server` 沒有檔案歷史的案例，它目前只由 MCP 提供。

## 頁間有變更時

仍能保證：一直是成員、完成時間沒變的 Session 恰好列出一次；每頁列出的都是讀取當時的成員；完成時間沒變的 Session 不會重複。

不能保證：走訪中更正完成時間的 Session 可能漏列或重複；新加入、還原、縮小後重新納入的 Session 若排在游標之前就看不到；第一頁的總數與摘要不隨後面的變更更新。

## 接上 P2-6

1. 寫一個 driver，提供 `apply(step)`、`facts()`、`read({ project, paths, mode, cursor, pageSize })`、`close()`；`product-driver.mjs` 的前兩項可以直接沿用，只改 `read`。
2. `read` 的 `unsupported` 留空，`complete`、`spellings`、`hint` 就會被比對。放不進預算的線索回 `{ omitted: true }`。
3. K 要能由建構參數傳入：手寫測資用 800，序列用 40 才會常常跨過上限。
4. `run-current-product.mjs` 第 3 類修好後會報「declared difference is gone」，這時刪掉測資上的 `product` 標記。1.8.0 的讀取已全部符合，標記都刪了。
5. 已決定：行號後綴與專案名前綴不另外處理。改用 `pathKey` 後，查詢不再收進帶這些後綴、前綴的舊紀錄，結果變少是可接受的。
