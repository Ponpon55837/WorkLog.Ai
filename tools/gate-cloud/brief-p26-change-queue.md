# 任務：第二階段 P2-3 提交 1：變更佇列、變更對照與 trigger（雲端）

輪次：p2-change-queue 第 1 輪｜產品改動：有

不變式範圍：全部（每一張專案資料表的每一種寫入，都要讓佇列得到正確的列）

共用狀態：有（`record_changes` 由 trigger 寫入；入口對照表在 redesign/research-p2-prestart-inventory.md，窮舉模型輸出 redesign/p21-model/reclaim.model.out）
欄位讀者：不在既有表加欄位；新表目前沒有產品讀者。開工時跑 `git grep -nE "SELECT \*" -- packages/storage/src`，確認沒有一句會讀到新表。

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
分支：claude/p26-change-queue。

## 根因
投影（檔案、引用、關聯、搜尋的索引表）要能只重算有變的那幾筆。現在只有一個全庫計數器，知道「有東西變了」，不知道是哪一筆。做法是在同一個交易裡由 trigger 記下「哪個實體變了」，每個實體一列。這個提交只做記錄，不做投影框架，也沒有人讀佇列。

## 資料表（一個 migration，編號接在基準最後一版之後；只由編號 migration 建立，不進 `DATABASE_SCHEMA`，開檔不補）
```sql
CREATE TABLE record_changes (
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  revision    INTEGER NOT NULL,
  op          TEXT NOT NULL CHECK (op IN ('upsert', 'delete', 'input')),
  PRIMARY KEY (entity_type, entity_id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_record_changes_revision ON record_changes(revision, entity_type, entity_id);
CREATE INDEX idx_record_changes_reclaim ON record_changes(revision) WHERE op <> 'upsert';

CREATE TABLE projection_state (
  name          TEXT PRIMARY KEY,
  version       INTEGER NOT NULL,
  state         TEXT NOT NULL CHECK (state IN ('building', 'ready', 'disabled')),
  last_revision INTEGER NOT NULL,
  build_cursor  TEXT,
  build_from    INTEGER,
  skipped       INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE projection_skips (
  name        TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('invalid_json', 'json_null', 'oversized', 'invalid_instant', 'invalid_path')),
  project_id  TEXT,
  PRIMARY KEY (name, entity_type, entity_id, reason)
) WITHOUT ROWID;

CREATE TABLE projection_walks (
  name        TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  inputs      TEXT NOT NULL,
  position    TEXT,
  PRIMARY KEY (name, entity_type, entity_id)
) WITHOUT ROWID;
```
四張都不是專案資料：不匯出、不帶戳記、沒有變更 trigger。不要 `project_id`（佇列）、`first_revision`、`applied_through`。

## 變更對照
`packages/storage/src/change-map.ts`（新檔，只有 trigger 產生器與測試讀它）：
```ts
interface ChangeEntry {
  readonly type: string;                   // 佇列列的 entity_type
  readonly id: string;                     // 這張表上放該實體 id 的欄
  readonly columns?: readonly string[];    // 有寫＝輸入群組：只有 UPDATE 且其中一欄改了才入列，op = 'input'
}
```
其餘都由公式推出，不寫進對照：
```
owns(T, c)         ⟺ c.id = pk(T) ∧ c.columns 未寫
op(T, c, 事件)      = 'delete' ⟺ owns ∧ 事件 = DELETE；'input' ⟺ c.columns 有寫；其餘 'upsert'
入列(T, c, INSERT)  = NEW.id；(DELETE) = OLD.id                         群組兩者都不入列
入列(T, c, UPDATE)  = {NEW.id} ∪ {OLD.id | OLD.id IS NOT NEW.id}          非群組
                     {NEW.id | ∃ col ∈ columns: OLD.col IS NOT NEW.col}   群組
每一句都加 WHERE <id> IS NOT NULL
bound(T)           = Σ_c (owns ∨ columns ? 1 : 2)                        一次 trigger 最多寫幾列
衝突時             revision 與 op 都更新
```

| 表 | 條目 |
|---|---|
| `projects` | `{project_status, id, [status]}`、`{project_path_inputs, id, [name, root_path]}`（INSERT、DELETE 不入列） |
| `sessions` | `{session, id}`、`{session_link_inputs, id, [voided_at, completed_at, started_at, project_id]}` |
| `work_events`、`raw_snapshots` | `{session, session_id}` |
| `session_links` | `{session_link, id}` |
| `knowledge` | `{knowledge, id}` |
| `knowledge_pages` | `{knowledge_page, id}` |
| `knowledge_feedback` | `{feedback, id}` |
| `knowledge_candidates` | `{candidate, id}` |
| `report_summaries` | `{report, id}` |
| `outstanding_items` | `{outstanding_item, id}` |
| `outstanding_item_events` | `{item_event, id}` |
| `outstanding_cleanup_proposal_evidence` | `{cleanup_evidence, id}` |
| 其餘專案資料表 | `[]`，在 `NO_CHANGES` 逐表寫一行理由 |

- `[]` 的表與 `void_audit` 現有 trigger 一個字都不動。
- `MIGRATION_<N>_CHANGES` 是 `schema-migrations.ts` 裡的字面常數，鍵用字串；`change-map.ts` 匯出的活對照就是它，用 `satisfies` 檢查鍵等於 `PROJECT_DATA_TABLES`。日後要改對照就加新 migration 與新常數。
- trigger 名稱 `trg_queue_<表>_<insert|update|delete>`，取代該表原有的 `trg_data_revision_*` 或 `trg_stamp_*`。產生器只有一支：擴充 `stampedTableSql`，每列事件計數器恰加 1，戳記寫入與 WHEN 防護照現有寫法，佇列列的 `revision` 等於計數器的新值（戳記表即 `walk_seq`）。對已換成 `trg_queue_*` 的表再跑一次產生器要成功，trigger 文字相同。
- migration 只建空表與換 trigger，不搬資料。已存在的資料不補進佇列：之後的投影以建置讀事實。

## 測試（新檔 `tests/storage/change-map.test.ts`、`tests/storage/record-changes.test.ts`）

| 測試 | 斷言 | 必須變紅的錯版 |
|---|---|---|
| T1 | 對照的鍵 = `PROJECT_DATA_TABLES`；`[]` 的表都有理由 | 新表沒寫條目 |
| T2 | `id` 欄是主鍵，或指向該型別擁有表的外鍵；`columns` 都存在；**每個一般型別恰有一張擁有它的表** | `knowledge_feedback` 寫成 `{knowledge, id}`；群組欄拼錯 |
| T3 | 全新資料庫的 `trg_queue_%` 文字 = 由活對照產生的文字 | 改對照沒加 migration |
| T4 | 遷到版本 N 的 `trg_queue_%` 名稱與文字的 SHA-256 = 字面值 | 改舊快照；改產生器 |
| T5 | 每張專案資料表的每種操作恰有一個會動計數器的 trigger（改寫 project-data-coverage 現有那一個） | 漏卸舊 trigger |
| T6 | `DATABASE_SCHEMA` 不建四張新表與 `trg_queue_%` | 開檔補建 |
| T7 | 每表每條目做兩輪：寫入、更新、改掛、刪除、同 ID 加回；可空欄試 NULL ↔ 值；佇列等於公式，列數 ≤ `bound(T)`。期望由測試自己依公式算，不呼叫產生器 | 改掛只記 NEW；子列刪除記成 `delete`；群組在 INSERT 入列；群組比較用 `<>`；衝突時不更新或不改 `op` |
| T8 | 每個可空的 `id` 欄寫 NULL：業務寫入成功且不入列 | 沒有 `IS NOT NULL` |
| T9 | `ON DELETE CASCADE`、`SET NULL`、`ON CONFLICT DO UPDATE`、多列語句各自正確；戳記表一次 insert 計數器加 1、佇列一列、`revision = walk_seq` | 戳記寫入被當成業務更新 |
| T10 | 產品程式沒有 `defer_foreign_keys`、沒有對事實表的 `REPLACE`（`sqlite-fts.ts` 的暫存表列為例外）、沒有 `recursive_triggers`、沒有關閉外鍵、沒有更新事實表主鍵 | 任何一個出現 |
| T12 | `NOT_PROJECT_DATA` = 衍生表 ⊎ 還原後保留的表（逐表理由），四張新表在衍生那一邊；現有 `search_*`、`related_work_*` 先列在保留 | 新表沒分類 |
| 其他 | 前一版升級樣本可升級；兩個行程同時升級，鎖內時間量出來 | |

**對照完整性（驗收證據，放 `docs/experiments/p26-change-queue/`，不是常駐測試）：** 對著 migration 真正產生的 trigger 跑：
1. 用 `docs/experiments/p20-record-refs` 的 36 個手寫案例與 24 組隨機序列，依佇列列重算擁有者，結果 = 從事實重建。
2. 每次寫入後，搜尋現有的 `search_dirty` 新增的每份文件，在佇列都有對應的 `(session 或 knowledge, id)`。
3. 逐欄變異：只改一欄、插入只差一欄的列、刪一列（只增的表用插入）；範圍是全部使用者表扣掉衍生表。重建結果變了卻沒有對應佇列列的欄 = 0。並列出「投影有讀、變異後結果卻都沒變」的欄，逐欄寫理由。
4. 檔案與關聯的真值用 `docs/experiments/p26-file-history/truth.mjs` 與 `docs/experiments/p20-adjacency/truth.mjs`；後者先確認它讀的欄位與本檔的群組欄一致，不一致就回報。
拿掉 `outstanding_item_events` 或 `outstanding_cleanup_proposal_evidence` 的條目，第 1 項必須變紅。

## 帳本與既有測試
- 寫入帳本、Scale 資料庫大小、匯入時間會變，這是預期。**不要改** `packages/storage/bench/work-baseline.json`、`scale-known-violations` 與任何凍結檔；把每一筆前後數字列成表交回，主會話要拿去請使用者批准。
- 讀取量、`data_revision` 每列加 1、等價檢查不該變；變了就是錯，停下回報。
- 引用 `trg_data_revision_`、`trg_stamp_` 名稱的既有測試約 26 個檔，紅了只能改名稱比對，不能改斷言的意思，逐檔列出。跟著版本號動的測試與樣本照 worklog-backend 規範更新。
- 不改 `packages/core`、匯出入欄位清單、三個刪除服務、`store.ts`。不加沒有使用者的匯出。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/rt-p21-design.md、S/redesign/rt-p21-design-disposition.md、S/redesign/advice-p21-rt.md、S/redesign/advice-p21-change-map.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-p20-record-refs.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md，其中變動 W2、W6、W8、W9 的處置：都是第一階段出口批次新增的寫入點，全部經過同一批表的 trigger，由 T7、T9 與完整性證據涵蓋，不逐點處理；工作記錄查詢 S/wi-q/s-p21-1.out、S/wi-q/s-p21-2.out、S/wi-q/s-p21-3.out。
第二階段對照：
- 新表要分類：已覆蓋（project-data-coverage「classifies every table as exportable project data or an explicit exception」）
- 每次寫入都有佇列列：缺（T7、T9 與完整性證據）
- 舊 migration 不漂移：缺（T3、T4）

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-feedback`，`git switch -c claude/p26-change-queue 30d3c955d59b61ec116296dbfa428c51a5af3133`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 一個產品提交，加一個實驗證據提交。都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、整套 tests/storage、`pnpm test:coverage:rest`（逐套件跑，一個紅不要停）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與 `node packages/storage/bench/scale.bench.mjs --tier=S,M --check` 跑完把差異列表，不更新基準。
- commit 英文訊息，寫式子與成本（每列事件一次佇列 upsert，O(log n)），寫 `#659`；推送的內容不寫模型名稱。
- 這個提交不得單獨發行（佇列還沒有回收者），寫進 commit 訊息。
- 只推 claude/p26-change-queue；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 變更佇列實作結果」：起始與結束 SHA；做了什麼；每個測試對應的錯版變紅證據；完整性證據四項的輸出；帳本前後數字表；改了名稱比對的測試清單；升級鎖內時間；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，沒有就寫不做與理由）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 測試`；`## 四問`（是不是根因、同類有沒有一起找、能不能改成公式、有沒有為過關動測試）；`## 未查`。
