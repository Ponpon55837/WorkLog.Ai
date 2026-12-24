# 紅隊兼原型：第一份產品投影 session_paths 與 path_stats 的規格（#659，P2-4）

輪次：p24-session-paths 設計紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審下面這份規格，還沒有產品程式）

共用狀態：無（框架的共用狀態已用模型窮舉並審過；這裡只審推導式與統計式）

基準：81de43ecf52b0fd04c66fb27afb81e0b79e2898d
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-projector-r2（投影框架在 packages/storage/src/projector/，玩具投影在 tests/helpers/projector-toy.ts，改動佇列在 migration 76）。
素材：claude/p20-session-paths（docs/experiments/p20-session-paths：舊列形的真值、路徑向量）、claude/p26-directory-merge、claude/p26-file-history。

## 目的
實作前把規格的洞找完。做法：用**真的框架與真的 schema** 在實驗資料夾寫出原型投影（不進產品清單），另外獨立寫一份真值（直接從 sessions 算，不共用推導程式），用隨機歷史比對。原型之後會給實作者參考。

## 規格（要打破的主張）


```
pathExact(s) = 依序：s.toWellFormed() → '\' 換 '/' → 連續 '/' 併成一個 → 去掉所有開頭的 './' → 去掉結尾的 '/'
               結果為空字串、或含 U+0000 ⟹ 不是路徑（invalid_path，不產生列）
pathKey(x)   = NFC(toLowerCase(NFC(x)))                       x 是 pathExact 的結果
h48(p, t)    = SHA-256(p ‖ 0x00 ‖ UTF-8(t)) 的前 6 個位元組，大端整數（< 2^48）
key_hash     = h48(project_id, path_key)；exact_hash = h48(project_id, path_exact)

derive(session e)：讀 sessions 一列（project_id, completed_at, walk_seq, voided_at, changed_files_confirmed,
                   verification_json, 兩個 JSON 欄與各自的 octet_length），JSON 在 JS 解析
  列不存在 ∨ voided_at 不是 NULL                     ⟹ rows = ∅，skips = ∅
  completed_at ≠ parseInstant(completed_at)          ⟹ rows = ∅，skips = {invalid_instant}
  任一 JSON 欄 octet_length > K·6,003 + 2            ⟹ rows = ∅，skips = {oversized}（不解析）
  JSON 是 null ⟹ 該欄當空清單，skips ∋ json_null；解析失敗或不是陣列 ⟹ 當空清單，skips ∋ invalid_json
  元素形狀錯、pathExact 不成立                        ⟹ 略過該元素，skips ∋ invalid_path
  C = changed_files_json 的字串元素經 pathExact 後的集合（role = 'changed'）
  N = changed_file_changes_json 每項的 path 與 previousPath 經 pathExact 後、不在 C 的集合（role = 'rename'）
  file_count = changed_files_json 的字串元素數（含重複與空字串；裁決 3）
  |C ∪ N| > K                                         ⟹ rows = ∅，skips = {oversized}
  rename_from_path(x) = 以 x 為 path 的 renamed 項恰有一個不同來源時的 pathExact(previousPath)，否則 NULL
  key_head(x) = 1 ⟺ x 是同 path_key 的列裡 (role='changed' 優先, 不是任何改名的舊端優先, path_exact 位元組序最小) 的第一個
  skips 的 projectId = 該 Session 的 project_id

符合(r)  ⟺ r.key_head = 1 ∧ r.role = 'changed' ∧ r.file_count ≤ 20          （= idx_session_paths_narrow 的條件）
onDifference(removed, added)，先處理 removed 再處理 added，只看符合的列，鍵 k = (project_id, path_key)：
  removed：session_count −= 1；failed_count −= [status='failed']；not_run_count −= [status='not_run']
           session_count = 0 ⟹ 刪列
           否則 r.completed_at = last_changed_at ⟹ last_changed_at := idx_session_paths_narrow 上 key_hash 的第一列
             （往下走到 project_id、path_key 文字相符的第一列；session_paths 這時已是新狀態）
  added：  沒有列 ⟹ 插入 (1, f, n, t)；有 ⟹ 計數 += 、last_changed_at := max(last_changed_at, t)
靜止時：path_stats = SELECT project_id, path_key, COUNT(*), SUM(failed), SUM(not_run), MAX(completed_at)
                     FROM session_paths WHERE 符合 GROUP BY project_id, path_key        （等值檢查用這一句；不得以雜湊分組）
完整度：∃ projection_skips 列 (name='session_paths', project_id ∈ 請求範圍) ⟹ 讀者不得回報完整
占比：  Σ dbstat.pgsize（name ∈ 兩張表與其索引）÷（page_count × page_size），建完、未 VACUUM、checkpoint 之後量
```

```sql
CREATE TABLE session_paths (
  session_id          TEXT NOT NULL,     -- 擁有者；sessions.id
  project_id          TEXT NOT NULL,     -- sessions.project_id
  path_exact          TEXT NOT NULL,     -- pathExact(存的拼法)
  path_key            TEXT NOT NULL,     -- pathKey(path_exact)；一律存，不用 NULL 代表相同
  key_hash            INTEGER NOT NULL,
  exact_hash          INTEGER NOT NULL,
  key_head            INTEGER NOT NULL CHECK (key_head IN (0, 1)),
  role                TEXT NOT NULL CHECK (role IN ('changed', 'rename')),
  rename_from_path    TEXT,
  file_count          INTEGER NOT NULL,
  completed_at        INTEGER NOT NULL,  -- 毫秒；Date.parse(標準瞬間)，與文字順序相同
  session_walk_seq    INTEGER NOT NULL,
  verification_status TEXT NOT NULL,     -- COALESCE(json 的 status, 'not_supplied')，與現行熱點同一句
  confirmed           INTEGER NOT NULL CHECK (confirmed IN (0, 1)),
  PRIMARY KEY (session_id, path_exact)
);                                        -- 不加 WITHOUT ROWID
CREATE INDEX idx_session_paths_key    ON session_paths(key_hash,   completed_at DESC, session_walk_seq DESC) WHERE key_head = 1;
CREATE INDEX idx_session_paths_exact  ON session_paths(exact_hash, completed_at DESC, session_walk_seq DESC);
CREATE INDEX idx_session_paths_narrow ON session_paths(key_hash,   completed_at DESC, session_walk_seq DESC)
  WHERE key_head = 1 AND role = 'changed' AND file_count <= 20;
CREATE TABLE path_stats (
  project_id      TEXT NOT NULL,
  path_key        TEXT NOT NULL,
  session_count   INTEGER NOT NULL,
  failed_count    INTEGER NOT NULL,
  not_run_count   INTEGER NOT NULL,
  last_changed_at INTEGER NOT NULL,
  PRIMARY KEY (project_id, path_key)
) WITHOUT ROWID;
```

投影定義：`name "session_paths"`、`entityTypes ["session"]`、`tables ["session_paths"]`、`aggregates ["path_stats"]`、`sourceKeys { session: ["session_id"] }`、`enumerate` 依 `sessions.id` 升冪 keyset、沒有 `expand`。


### 每個索引對應的查詢

| 索引 | 讀者與查詢 |
|---|---|
| 主鍵的自動索引 | 框架：`WHERE session_id = ? ORDER BY session_id, path_exact`；6c：`sessions` 的（專案，完成時間）索引列出範圍內的 Session，再讀各自的列；6d：一筆 Session 的檔案 |
| `idx_session_paths_key` | 6a `key`：`WHERE key_hash = ? AND key_head = 1 AND (completed_at, session_walk_seq) < 游標 ORDER BY completed_at DESC, session_walk_seq DESC LIMIT 頁+1`，再核對 `project_id` 與 `path_key`；首末時間兩端各一次；6d、6e 檔案 → Session |
| `idx_session_paths_exact` | 6a `exact`：同上，鍵換 `exact_hash`，核對 `path_exact` |
| `idx_session_paths_narrow` | `onDifference` 重查最新（P2-4 自己就用）；6b 每條路徑最新 5 筆；6c 目錄成員多路合併的 seek；`hints` 的 30 天；6f（再過濾 `confirmed = 1`） |
| `path_stats` 主鍵 | `onDifference`；6c 列某目錄的直接子檔：`path_key >= 'd/' AND path_key < 'd0'` 加跳讀 |

`idx_path_stats_rank` 不在 P2-4 建：6b 先量不靠它的前 N 名（掃一個專案的 `path_stats` 列），過不了 growth 才在 6b 加。它在不同路徑占一半時是每列 74–91 位元組，而且每次統計變動都要改它。


## 入口對照表

| 動作 | `session_paths` | `path_stats` | 經由 |
|---|---|---|---|
| finalize、更正檔案清單、改驗證狀態、改完成時間、確認清單 | 單一規則 | `onDifference` | 佇列的 `session` 列 |
| 作廢 | 該 Session 的列全刪 | 扣除 | 同上（derive = ∅） |
| 還原作廢 | 重新寫入 | 加回 | 同上 |
| 只改標題、事件、快照 | 0 寫入 | 0 寫入 | 同上，差分為空（Z1） |
| 永久刪除 Session | 同一交易走單一規則（D = ∅） | 同一交易扣除 | 永久刪除的既有入口；不得裸刪 |
| 刪專案（外鍵連帶刪 Session） | 每筆 Session 各自的 `delete` 佇列列 | 同上 | trigger；必測連帶刪除會觸發 |
| 匯入、handoff 匯入 | 單一規則 | `onDifference` | 佇列 |
| 還原備份（換檔） | 清空並設為待建 | 清空 | ruling-p2-prestart M6 |
| `db:redact` | 清空並設為待建（兩張表都含路徑文字） | 清空 | M5，同一交易 |
| `projections rebuild`、升版 | 重設後由 walk 重建 | 重設後由 `onDifference` 重建 | `resetProjection`、`begin` |
| 專案改名、根搬移、暫停 | 不動 | 不動 | 追蹤與否是讀取時接 `projects` |
| 存的版本較高 | 不寫；永久刪除丟錯退回 | 同左 | ruling-p23-lifecycle 第 5 項 |


## 規格的邊界與錯版
**derive**
- 值的型別要和 SQLite 讀回來的一樣：整數欄給 number，0／1 不給 boolean，否則每次都被當成有差異而重寫。
- 一個 Session 內 `path_exact` 不得重複；同一個擁有者欄只有 `session_id`。
- 不丟錯：四類壞資料都走 skips。JSON 一律在 JS 解析，先看 `octet_length`。
- `rename_from_path` 超過 4,096 位元組時不存（NULL）；提示放不下由 6a 回 `omitted`。

**必測（每項後面是抓它的錯版）**
- 增量 = 重建，兩個時區，含 `path_stats` 對聚合句的逐列比對 ← 「拿事件累加」「減列不重查最新」。
- 再完成 5 → 60 → 5 檔：`path_stats` 回到原值 ← 「21 檔算進統計」。
- 兩筆 Session 同刻是某鍵的最新，刪其中一筆 ← 「減列不重查最新」。
- 改名：只在改名清單的舊名有列、`role = 'rename'`、不進 `path_stats` ← 「改名只留新名」「索引不帶 role」。
- 同一 Session 兩種拼法：兩列、一個 `key_head`、統計算一次 ← 「同鍵算兩次」。
- 把 `h48` 換成 3 位元：查詢與統計仍等於真值 ← 「依雜湊分組」「不核對文字」。
- K 與 K+1 列；改名清單單獨超過 K ← 「K 只算 `changed_files_json`」「截前 K 列」。
- 超量的 Session 在別的專案：本專案仍可回報完整；超量後作廢：略過列消失。
- 作廢、還原、永久刪除、刪專案之後兩張表都等於重建；原始碼掃描：`DELETE FROM session_paths`、`path_stats` 只出現在框架的重設。
- 只改標題：兩張表 0 寫入（Z1）；改完成時間：每列改一次、統計的計數不變只動最新時間（Z3）。
- 壞 JSON、JSON null、非陣列、元素不是字串、非法 UTF-8、含 NUL、空路徑、非標準瞬間：各自的 skip，別的 Session 不受影響。
- 清空的前提：兩張表沒有 DELETE trigger、不被外鍵參照（框架已有的測試把它們納入）。
- 型別測試：整個歷史重播兩次，第二次 0 寫入。


## 必做
1. 原型照規格寫。寫的時候凡是規格沒講清楚、要自己猜的地方，逐條列出你的猜法：那就是規格的洞。
2. 隨機歷史至少五萬步，走**產品自己的寫入入口**（finalize、更正、作廢、還原、永久刪除 Session 與專案、匯入、確認清單），混入直接寫 SQL 的壞資料；插入重設、升版、殺掉重開。每次「目前」成立時兩張表都等於真值，`path_stats` 等於那句 GROUP BY。
3. 路徑函式：用規格的順序重跑素材的性質檢查（冪等、目錄鍵），更新開頭 `//` 的向量；加控制字元、組合字、孤立代理字元、非常長的路徑、Windows 磁碟機與 UNC 開頭。
4. `h48` 換成 3 位元，所有查詢與統計仍對。
5. 索引：每個「對應的查詢」實際寫出來，`EXPLAIN QUERY PLAN` 只用該索引；VM 步數在 1,000 與 20,000 筆不相關資料之間不成長。沒被任何查詢用到的索引就說要刪。
6. 大小與成本：約 2 萬列合成資料的每列位元組（dbstat）、重建時間、單筆 200 檔與 2,000 檔 Session 的一片時間；finalize 交易多出的語句與步數。
7. 錯版：規格列的每個錯版實際改壞，確認有歷史會變紅。
8. 特別懷疑：作廢不存列（還原、作廢中重完成、作廢後改檔案清單）；`file_count` 用元素數而不是去重數；`narrow` 索引的條件在同一片裡先刪後加時的中間狀態；專案外鍵連帶刪除有沒有進佇列；同一筆 Session 換專案（匯入對應）。

## 已定案，不當成發現
大小寫不同的兩個檔案共用一個 key；根搬移不重算；沒有讀者前不得發行；沒有排名索引、目錄索引；壞資料讓整個專案標不完整；derive 丟錯時的列順序是已知限制；毫秒級時間窗。

## 必讀清單
packages/storage/src/projector/{projector,maintenance}.ts；packages/storage/src/change-map.ts；packages/storage/src/schema-migrations.ts 的 migration 76；packages/core 的 `normalizePath`、`normalizeChangedFilePath`；素材三個分支的 README。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。
已覆蓋（projector、projector-concurrency 測試，玩具投影）：增量 = 重建、重建中斷、版本並存；缺：本檔全部（第一份真的投影）。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 90 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔；只推 `docs/experiments/p24-session-paths/` 到自己的分支 `claude/p24-session-paths`（不推別的分支、不開 PR）、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。原型、真值與歷史產生器放進那個資料夾，附 README（指令、SHA、限制）；commit 訊息不寫模型名稱。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 p24 規格」：第一行「H <n> M <n> L <n>」與結論（規格可以實作／改哪一條後可以實作／停止並改設計）；每個發現的主張、位置、重現指令、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
