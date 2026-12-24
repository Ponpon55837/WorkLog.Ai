# 路徑投影素材（#659 P2-0，P2-4 用）

不變式：任何寫入之後，`session_paths` 與 `path_stats` 等於只用 `sessions` 事實欄位重算的結果。
這裡沒有正式投影、migration 或產品改動；原型表只存在於記憶體資料庫。基準 `30d3c955`，Node 26.15.1，先 `pnpm build`。

| 檔案 | 內容 |
| --- | --- |
| `path-key.mjs` | `pathExact`、`pathKey`、`directoryKey`、`h48` 的參考實作 |
| `vectors.json`、`check-keys.mjs` | 30 筆手寫向量、性質（全部碼位加隨機字串）、與基準正規化逐案比對 |
| `truth.mjs` | 真值：從事實欄位用迴圈計算，不讀任何投影 |
| `reference.mjs` | 參考推導與六個錯版 |
| `cases/` | 手寫預期列（`_shape.mjs` 說明簡寫） |
| `run.mjs`、`mutants.mjs` | 案例、固定種子隨機比對、3 位元雜湊；錯版必須全紅 |
| `inventory.mjs` | 用建置後的 store 實跑現況三個來源的最小例子 |

```sh
node docs/experiments/p20-session-paths/check-keys.mjs
node docs/experiments/p20-session-paths/run.mjs          # --projection <模組> --fault <名稱> --seed N --rounds N
node docs/experiments/p20-session-paths/mutants.mjs
node docs/experiments/p20-session-paths/inventory.mjs
```

## 接上待測推導

`--projection` 指向的模組匯出 `createProjection({ hash, fault })`，回傳：

- `apply(facts, sessionIds)`：`facts = { projects: [{id, name, root_path}], sessions: [sessions 列] }`；
  重新推導這些 Session，已不在 `facts` 的要移除其列。不得因某一筆的壞 JSON 丟例外。
- `read()`：`{ rows, stats, skips }`。`rows` 的欄位即 `session_paths`；`stats` 是
  `{project_id, path, session_count, failed_count, last_completed_at}`（`path` 是鍵）；`skips` 是
  `{session_id, column, reason}`。順序不拘。
- `hash(project_id, text)` 由呼叫端給（48 位元或 3 位元）；`fault` 只有參考推導使用。

代碼：`change_kind` 0 無、1 added、2 modified、3 deleted、4 renamed。`verification_status`
0 無或不可讀、1 passed、2 failed、3 not_run、4 in_progress。`completed_at` 是 epoch 毫秒。

## 現況清點

| | `search_paths`（Session 列） | `related_work_paths` | `LaterChangeIndex` |
| --- | --- | --- | --- |
| 來源欄位 | `changed_files_json` 的字串元素 | 同左 | 同左 |
| 改名欄位 `changed_file_changes_json` | 不讀 | 不讀 | 不讀 |
| 排除的 Session | 作廢 | 作廢、未確認、超過 20 個字串、非追蹤專案（不建） | 呼叫端排除作廢，另有時間窗與大小上限 |
| 超過 20 檔 | 保留，`weight = 20/n` | 整筆不寫 | 保留，`isBroad` |
| 進行中 | 含 | 含 | 含 |
| 絕對路徑（專案外） | 保留 | 排除 | 保留 |
| 同一 Session 重複拼法 | 每個元素一列（會重複） | 去重 | 清單保留重複，路徑編號相同 |
| 正規化 | `normalizePath`：trim、`\`→`/`、開頭一個 `./`、`#L…` 與 `:n` 去尾、小寫、去根或**專案名**前綴、尾斜線；不做 NFC、不併 `//` | 同左 | 同左 |

實跑的最小例子（`inventory.mjs`）：

| 例子 | search | related | later |
| --- | --- | --- | --- |
| E1 未確認 `x.ts` | `x.ts@1` | 無 | `x.ts` |
| E2 21 檔 | 21 列 `@0.952` | 無 | 21，broad |
| E3 進行中 | 有 | 有 | 有 |
| E4 作廢 | 無 | 無 | 無 |
| E5 `A.ts`、`a.ts` | `a.ts` 兩列 | `a.ts` 一列 | `a.ts` 兩次 |
| E6 改名 `old→new`（清單兩名都在） | 兩列 | 兩列 | 兩個 |
| E7 改名後把清單換成只剩 `new2` | 只有 `new2` | 只有 `new2` | 只有 `new2`；`old2` 只剩在改名欄位，沒有讀者看得到 |
| E8 `/elsewhere/o.ts`、`c:/o.ts` | 兩列 | 無 | 兩個 |
| E9 `././c.ts`、`d//e.ts`、`f.ts:12`、`g.ts#L3`、`proj/h.ts` | `./c.ts`、`d//e.ts`、`f.ts`、`g.ts`、`h.ts` | 同左 | 同左 |
| E10 20 字串＋1 數字 | 20 列 `@1` | **寫了 20 列，但當候選時被排除**（SQL 用 `json_array_length` = 21） | 20 |
| E11 `café`（NFC、NFD）、`İ.ts` | 兩個 `café` 各一列；`i̇.ts` | 同左 | 同左 |

E10 是同一模組內兩種計數法不一致；E1、E3、E4、E7、E10 由 `inventory.mjs` 的輸出可直接看到。
非追蹤專案、時間窗、大小上限是讀程式得出，沒有實跑。

## `role` 的結論

需要兩種值：

- `0` 列在 `changed_files_json`。現有三個讀者看的就是這一種；`path_stats` 只數這一種。
- `1` 只在 `changed_file_changes_json` 出現（改名舊名、或清單被換掉後留下的項目）。E7 證明現行寫入端做得出來。

改名方向不需要另一種 role：`rename_from_path`、`rename_to_path`、`change_kind` 已能表達。「超過 20 檔」「未確認」
「進行中」「作廢」是 Session 欄位，「專案外絕對路徑」看文字即可，都不放進 role。

## 本素材自己做的選擇（待裁定）

- `pathExact` 不 trim、不去 `:n`／`#L`、不去專案名前綴；開頭 `//` 保留；單一代理字元轉 U+FFFD。
- 同鍵多種拼法：`key_head` 給 role 小者，再取 UTF-8 位元組序最小者。
- `file_count` 是清單中字串元素數（含重複與空字串，與現行權重相同；不含改名獨有路徑）。
- `path_stats` 的「有效」= 未作廢（含進行中、未確認，與現行 hotspot 相同）。
- 一條路徑有多筆 change 時取最後一筆。
- 讀不出 `completed_at` 的 Session 整筆略過並記原因。
