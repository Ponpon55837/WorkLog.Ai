# 任務：路徑投影的現況清點、正確答案與測試向量（#659 P2-0，雲端）

輪次：P2-4 路徑投影素材 第 1 輪｜產品改動：無

不變式範圍：全部（所有會產生「Session 碰過哪個路徑」的來源，與路徑鍵的每一種寫法）

共用狀態：無（只加實驗素材，沒有兩個寫入者）
欄位讀者：不新增產品欄位；原型表只存在於自己的暫存資料庫；核對指令 `git grep -nE "SELECT \*" -- docs/experiments/p20-session-paths`。

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
分支：claude/p20-session-paths。資料夾只限 `docs/experiments/p20-session-paths/`。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/research-prior-art-gaps.md、S/redesign/ruling-p2-prestart.md、S/redesign/ruling-p2-issue-rules.md、S/redesign/advice-p2-design-v2.md、S/redesign/advice-p2-design-v2-disposition.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；盤點 S/redesign/research-p2-prestart-inventory.md，其中變動 W2、W6、W8、W9 的處置：待結項、遮罩、請求完成的寫入點，不改檔案清單，不影響路徑投影；W2 若會改到檔案清單要列出；工作記錄查詢 S/wi-q/f-p2v2.out、S/wi-q/s-p2map.out。
補充裁決逐項：差分與增量等於重建已覆蓋（p20-sqlite-diff）；缺：路徑投影的獨立真值與手寫預期 → 本任務交付。外部前例裁決與本任務無關的不重做。

目的：實作者寫 P2-4 時，正確答案與邊界案例已經備好，只剩寫投影。**不寫正式投影、不寫 migration、不改產品。**

## 交付內容
1. **現況清點**（README 一張表）：`search_paths` 的 Session 列、`related_work_paths`、`later-change-index.ts` 各自包含哪些路徑、哪些權重、漏掉哪些 Session、改名怎麼存（`changed_file_changes_json`）、大小寫與分隔符怎麼處理。三者對同一筆 Session 不同的地方，逐一列最小例子並實跑。結論要能定出 `role` 需要幾種值、分別是什麼。
2. **路徑鍵參考實作** `path-key.mjs`：`pathExact`、`pathKey`、目錄鍵；和基準現有的正規化函式逐案比對，不同的列出來。**測試向量** `vectors.json`（輸入、pathExact、pathKey、目錄鍵、一句理由），至少：反斜線、`./`、`//`、結尾斜線、`..`（不解析）、大小寫、NFC／NFD、`İ`（U+0130，鍵存在且不等於 `i`）、名稱以 `:12` 結尾、8.3 短檔名、中文、單一代理字元（先 `toWellFormed`）、空字串、專案根前綴逐段移除。性質：pathKey 冪等；由 `pathKey(p)` 切出的目錄鍵 = 目錄的 pathKey。
3. **真值** `truth.mjs`：從 `sessions` 的事實欄位直接算出每筆 Session 該有的 session_paths 列與每條路徑的 path_stats（次數、失敗數、最後時間），可以 O(n²)，不讀任何投影或搜尋表。
4. **案例** `cases/*.mjs`，預期列手寫：5 檔改成 60 檔再改回；改名鏈 a→b→c；同一筆同時列出改名前後；同鍵兩種寫法（只有一列 key_head）；20 檔與 21 檔；作廢、還原、進行中、完成；同一瞬間兩筆；四種壞掉的 JSON（要跳過並留下原因，不能丟例外）；沒有檔案的 Session（零列）。
5. **錯版**至少六個，全部要紅：依雜湊分組不核對文字；同鍵兩種寫法算兩次；改名只留新路徑；`path_stats` 用加減維護；21 檔的也算進相關工作；壞 JSON 時整批停掉。
6. `run.mjs`：`--projection <模組>` 可換成待測的推導函式（介面寫在 README），預設用自己的參考推導；固定種子隨機比對，失敗印最短資料；60 秒內。
7. 雜湊相撞：把鍵雜湊縮到 3 位元跑一次，答案仍要正確。

## 已定（不要重開；和基準程式不合時列出來）
```sql
CREATE TABLE session_paths (
  session_id          TEXT NOT NULL,      -- 擁有者鍵（M3）；刪除與重新匯入都用它找列
  project_id          TEXT NOT NULL,
  path_exact          TEXT NOT NULL,
  path_key            TEXT,               -- 與 path_exact 相同時存 NULL，讀取用 COALESCE(path_key, path_exact)
  key_hash            INTEGER NOT NULL,   -- h48(project_id, pathKey)
  exact_hash          INTEGER NOT NULL,   -- h48(project_id, path_exact)
  key_head            INTEGER NOT NULL CHECK (key_head IN (0, 1)),
  rename_from_path    TEXT,
  rename_to_path      TEXT,
  change_kind         INTEGER NOT NULL,
  role                INTEGER NOT NULL,
  file_count          INTEGER NOT NULL,
  completed_at        INTEGER NOT NULL,   -- 毫秒；時間契約的標準瞬間換算，投影表不匯出
  session_walk_seq    INTEGER NOT NULL,   -- 只當排序尾鍵（MF5），不是擁有者鍵
  verification_status INTEGER NOT NULL,
  voided              INTEGER NOT NULL CHECK (voided IN (0, 1)),
  in_progress         INTEGER NOT NULL CHECK (in_progress IN (0, 1)),
  confirmed           INTEGER NOT NULL CHECK (confirmed IN (0, 1))
);
CREATE UNIQUE INDEX ux_session_paths_owner ON session_paths(session_id, path_exact);
CREATE INDEX idx_session_paths_key     ON session_paths(key_hash,   completed_at DESC, session_walk_seq DESC) WHERE voided = 0 AND key_head = 1;
CREATE INDEX idx_session_paths_exact   ON session_paths(exact_hash, completed_at DESC, session_walk_seq DESC) WHERE voided = 0;
CREATE INDEX idx_session_paths_related ON session_paths(key_hash,   completed_at DESC, session_walk_seq DESC)
  WHERE voided = 0 AND in_progress = 0 AND confirmed = 1 AND key_head = 1 AND file_count <= 20;
```
- `h48(project_id, text)` = `SHA-256(project_id ‖ 0x00 ‖ UTF-8(text))` 的前 6 個位元組，大端整數；讀取一律再核對 `project_id` 與文字；聚合以文字分組。
- `path_stats` 只數 `file_count ≤ 20`、有效的 Session；同一交易由差分帶出，一律從事實重算，不累加。
- 計畫 P2-4 原文（只供理解，凡與上面不同以上面為準）：

### P2-4 `session_paths` and `path_stats`

Files: migration (same floating entry), `packages/core/src/path-key.ts` (new), `packages/storage/src/projector/session-paths.ts` (new), tests.

1. **Inventory first**: what today's `search_paths` Session rows, `related_work_paths` and `later-change-index.ts` each contain (which paths, which weights, which Sessions are left out, how renames are stored in `changed_file_changes_json`). The result fixes the `role` values and the ledger entries. Write it into `docs/releases/1.8.0-notes.md`.
2. `pathExact()` and `pathKey()` in core with a table test: separators, `./`, `//`, trailing slash, `..` (not resolved), case, NFC/NFD (one key, two spellings), `İ` (U+0130: a key exists, differs from `i`), a stored name ending in `:12` (kept), a Windows 8.3-looking name (left alone — it is a different string, the repair stays where it is today), non-ASCII. Properties: `pathKey` is idempotent; the directory key cut from `pathKey(p)` equals `pathKey` of the directory. A project-root prefix is removed segment by segment through `pathKey`, never by an offset taken from a lowered string. A test asserts the function source has no reference to `process.platform` or `path.sep`, and a platform-forced run (`win32` and `posix` code paths of the surrounding normaliser) gives identical rows (A2.3).
3. The projection: one parser for `changed_files_json`, `changed_file_changes_json` and the verification status (G4); canonical instant (G1); the four bad shapes produce skips, never a throw; `file_count` on every row; `voided`/`in_progress` inputs.
4. `path_stats` through `onDifference`, in the same transaction.
5. Incremental = rebuild with the standard history, plus: a Session re-finalized from 5 to 60 files and back; a rename chain; two Sessions on the newest instant of a path (so `last_changed_at` recomputation is exercised).
6. Bench: catch-up for a 200-file Session; rebuild at L; file size.

Acceptance: equality harness green in two zones; rebuild within the 60 s share; nothing reads the tables yet.

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）使用。`git fetch origin claude/exit-feedback`，從基準開分支（`git switch -c claude/p20-session-paths 30d3c955d59b61ec116296dbfa428c51a5af3133`），`git rev-parse HEAD` 要等於基準，不符就停下回報。`pnpm install --frozen-lockfile` 後 `pnpm build`，不得改 lockfile。
- **只准新增檔案，而且只能在 `docs/experiments/p20-session-paths/`**。不改產品、migration、共用測試與 helper、package.json、CI、任何基準或帳本。動到範圍外（改了再還原也算）整條擋下。
- 腳本用 `.mjs`，用 `node <檔案>` 直接跑，不接進 vitest 與 CI；產品函式從 packages/storage/dist 匯入，不改產品匯出。
- 每個腳本 60 秒內；要更久就拆開。不用固定 sleep；每個等待有上限；暫存資料庫放系統暫存區並刪除；只結束自己啟動的行程。
- 只推 claude/p20-session-paths；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。
- 只用合成資料。外部查詢不含專案名稱或使用者資訊。發現會洩漏資料的安全問題，只寫在回覆，不寫進 repo。
- 程式碼與註解用英文；commit 一到三個，英文訊息，寫出不變式與成本；推送的內容不寫模型名稱。`pnpm lint`、`pnpm format:check` 要過。
- 同一處連續兩次修不好就停下回報並附替代方案。做完就結束，不自己找新題目。總計 90 分鐘內。

## 輸出
最後一則回覆，繁體中文，標題「# 路徑投影素材結果」：起始與結束 SHA；現況差異表與 role 結論；向量筆數；案例、錯版、隨機比對與相撞實驗的結果；指令與實際輸出；契約不清楚、要主會話裁定的清單；`## 根因`（只描述，不提修法）；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 四問`；`## 未查`。
