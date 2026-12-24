# 研究：先用拋棄式版本加上第二階段的資料表，看會紅哪些檢查

輪次：p2-schema-dryrun 資料表試裝 第 1 輪｜產品改動：無

不變式範圍：全部（一次新增七類資料表與變更 trigger 時，儲存庫裡每一個會反應的檢查）

基準：30d3c955d59b61ec116296dbfa428c51a5af3133
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-feedback。

欄位讀者：本輪的新表只存在於你的拋棄式工作樹；要列出哪些測試與 bench 會用 SELECT * 或整列複製而受影響，附 git grep。

目的：正式加表時，一次就把該登記的地方都登記完，不要一輪一輪被檢查擋下。**這是試裝：改動不推送、不當成產品設計。** 下面的定義是草案，欄位可能還會變；你不必改進它，只記錄反應。

## 做法
1. 在自己的工作樹加一支編號 migration（接在基準最後一號之後），建立下面的表與索引；再依變更對照加變更 trigger（有條目的表換掉原有的計數／戳記 trigger，沒有條目的表不動；不做任何投影的寫入）。
2. 每次只加一樣（先佇列與狀態表、再 trigger、再 session_paths＋path_stats、再 record_refs、再 session_adjacency），各跑一次檢查，記下變紅的項目，再加下一樣。這樣才知道哪個紅是誰引起的。
3. 檢查包含：typecheck、lint、未使用匯出、packages/storage 全部測試、apps/server、apps/mcp、packages/desktop-core、tests/schema、等價 W／S／M、`read-paths.bench.mjs 5000 --work --check`、`scale.bench.mjs --tier=S,M --check`。分開跑，一個紅了繼續跑下一個。
4. 每個紅分類：(甲) 登記清單（該加哪一列，貼出能轉綠的最小改動）；(乙) 真的行為問題（最小重現）；(丙) 數字變了（列出項目、前、後，和原因）；(丁) 測試假設（例如寫死版本號或表數）。

## 要回答
1. 登記清單總表：檔案、要加的內容、哪一樣引起。匯出入、永久刪除、還原後清空、`db:redact`、備份、schema 指紋、遮罩、時間欄、project-data-coverage 都要各有一句結論，沒反應的也要寫「沒有檢查會反應」——那是漏洞，要特別標出。
2. trigger 的代價：finalize、匯入 100 筆、永久刪除各多寫幾列、多少步；`recall evaluator` 因 migration 列數多讀的列有沒有變。
3. 帳本會變動的項目清單與數字（只列，不更新帳本）。動帳本要使用者同意，所以要一次列齊。
4. 從 1.7.36（main，0c4533f3bdf522a2da1a3b12ace4909ac6e0f304，資料庫版本 46）升級到試裝版，過不過；升級前後匯出檔是否相同。
5. trigger 定義寫在編號 migration 裡，日後清單變了，舊 migration 會不會產生不同的 trigger？現況的時間戳記 trigger 怎麼處理這件事？附位置。
6. 新表名與欄名有沒有撞到既有的命名規則或保留字。

## 試裝用的定義（草案）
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
```sql
CREATE TABLE record_changes (
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  project_id  TEXT,
  revision    INTEGER NOT NULL,           -- the latest change
  first_revision INTEGER NOT NULL,        -- the oldest change no projection has applied yet (r6)
  op          TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
  PRIMARY KEY (entity_type, entity_id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX idx_record_changes_revision ON record_changes(revision, entity_type, entity_id);
```
```sql
CREATE TABLE projection_state (
  name            TEXT PRIMARY KEY,
  version         INTEGER NOT NULL,           -- projector version that owns the rows
  state           TEXT NOT NULL CHECK (state IN ('building', 'ready', 'disabled')),
  last_revision   INTEGER NOT NULL,           -- every change with revision <= this is applied
  build_cursor    TEXT,                       -- keyset position of a running full build, NULL when none
  build_from      INTEGER,                    -- data_revision when the build started
  skipped         INTEGER NOT NULL DEFAULT 0, -- entities or values the projector could not derive
  updated_at      TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE projection_skips (
  name        TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('invalid_json', 'json_null', 'oversized', 'invalid_instant', 'invalid_path')),
  PRIMARY KEY (name, entity_type, entity_id, reason)
) WITHOUT ROWID;
```
```sql
CREATE TABLE projection_walks (           -- kind "queue"; a row exists only while a walk is unfinished
  name         TEXT NOT NULL,             -- projection
  entity_type  TEXT NOT NULL,
  entity_id    TEXT NOT NULL,
  inputs       TEXT NOT NULL,             -- the projection's inputs of this entity that the walk runs for (r6)
  position     TEXT,                      -- keyset position inside expand()
  PRIMARY KEY (name, entity_type, entity_id)
) WITHOUT ROWID;
```
```sql
CREATE TABLE path_stats (
  project_id      TEXT NOT NULL,
  path_key        TEXT NOT NULL,
  dir_key         TEXT NOT NULL,
  session_count   INTEGER NOT NULL,   -- live for "statistics", file_count <= BROAD_SESSION_FILES
  failed_count    INTEGER NOT NULL,
  not_run_count   INTEGER NOT NULL,
  last_changed_at TEXT NOT NULL,
  PRIMARY KEY (project_id, path_key)
) WITHOUT ROWID;
CREATE INDEX idx_path_stats_rank ON path_stats(project_id, session_count DESC, failed_count DESC, last_changed_at DESC, path_key);
```
```sql
CREATE TABLE record_refs (
  src_type         TEXT NOT NULL,  -- knowledge | knowledge_page | report | candidate | feedback | session | outstanding_item
  src_id           TEXT NOT NULL,
  role             TEXT NOT NULL,  -- source | section_source | summary_source | candidate_source | feedback_evidence
                                   -- | link_related | link_continues | supersedes | issue
  slot             TEXT NOT NULL DEFAULT '',  -- section key or ordinal when one source cites a target more than once
  dst_type         TEXT NOT NULL,  -- session | knowledge | issue
  dst_id           TEXT NOT NULL,
  project_id       TEXT NOT NULL,  -- project of the source
  dst_seen_version TEXT,           -- A2.4: target's content_updated_at recorded at citation time, when the fact row has it
  PRIMARY KEY (src_type, src_id, role, slot, dst_type, dst_id)
) WITHOUT ROWID;
CREATE INDEX idx_record_refs_dst ON record_refs(dst_type, dst_id, role, src_type, src_id);
CREATE INDEX idx_record_refs_project_dst ON record_refs(project_id, dst_type, role, dst_id);
```
```sql
CREATE TABLE session_adjacency (
  link_id               TEXT NOT NULL,     -- owner: one live link gives two rows, one per end
  node_session_id       TEXT NOT NULL,     -- the Session whose neighbours this row lists
  relation              TEXT NOT NULL,     -- as seen from the node: parent | child | related
  link_walk_seq         INTEGER NOT NULL,  -- the link row's own walk_seq: the walk order and the cursor key
  neighbour_session_id  TEXT NOT NULL,
  neighbour_project_id  TEXT NOT NULL,
  neighbour_start_key   TEXT NOT NULL,     -- COALESCE(started_at, completed_at) of the neighbour: what a range's end is compared with
  is_anchor             INTEGER NOT NULL,  -- 1 when this row is the timeline's row of the link: the node is the OLDER end and
                                           -- the neighbour meets every stream condition that does not depend on the request
  PRIMARY KEY (node_session_id, relation, link_walk_seq)
) WITHOUT ROWID;
-- The timeline's two scope forms (r6b). Every WHERE term of the read is a key term of one of them.
CREATE INDEX idx_session_adjacency_anchor_project
  ON session_adjacency(node_session_id, neighbour_project_id, neighbour_start_key, link_walk_seq) WHERE is_anchor = 1;
CREATE INDEX idx_session_adjacency_anchor_all
  ON session_adjacency(node_session_id, neighbour_start_key, link_walk_seq) WHERE is_anchor = 1;
CREATE INDEX idx_session_adjacency_link ON session_adjacency(link_id);
```

`record_changes` **不建 `project_id`**（下方草案有，已裁定拿掉；upsert 也不寫它）。trigger 由下面的變更對照產生，擴充現有的 `stampedTableSql`，不另寫一支：每列事件計數器加 1、保留現有戳記、再依公式 upsert 佇列。

### 變更對照： 最小型別

```ts
// packages/storage/src/change-map.ts（新檔；只有 trigger 產生器與測試讀它）
interface ChangeEntry {
  /** 佇列列的 entity_type。 */
  readonly type: string;
  /** 這張表上放該實體 id 的欄。 */
  readonly id: string;
  /** 有寫：只有 UPDATE 且其中一欄改了才入列（輸入群組，op = 'input'）。沒寫：任何列事件都入列。 */
  readonly columns?: readonly string[];
}
type ChangeMap = Readonly<Record<ProjectDataTable, readonly ChangeEntry[]>>;   // 每表一條；[] 另在 NO_CHANGES 寫理由
```

由公式推出、**不寫**的：

```
owns(T, c)        ⟺ c.id = pk(T) ∧ c.columns 未寫
op(T, c, 事件)     = 'delete'  ⟺ owns ∧ 事件 = DELETE
                    'input'   ⟺ c.columns 有寫
                    'upsert'  其餘
入列(T, c, INSERT) = NEW.id                      （群組不入列）
入列(T, c, DELETE) = OLD.id                      （群組不入列）
入列(T, c, UPDATE) = { NEW.id } ∪ { OLD.id | OLD.id IS NOT NEW.id }        非群組
                    { NEW.id | ∃ col ∈ columns: OLD.col IS NOT NEW.col }    群組
一律加 `WHERE <id> IS NOT NULL`（可空的 id 欄，見反例 9）
bound(T)          = Σ_c ( owns ∨ columns ? 1 : 2 )      一次 trigger 最多寫幾列（修訂群組上界）
types             = { c.type }                          全部型別
projections(T)    = { p | entityTypes(p) ∩ types(T) ≠ ∅ }   G5b 與 M1「卸下 trigger 的步驟要重設誰」用
```

改掛父層不需要任何旗標：非擁有條目的 UPDATE 一律帶「OLD 不同才寫」那一句，沒改掛時是零寫入。

**`projectedBy` 不放這裡。** 理由三個：(i) 佇列列只帶 `type`，投影分不出是哪張表造成的，所以「同型別、不同表、不同 `projectedBy`」在執行期沒有意義，消費關係本來就是 `型別 → 投影`；(ii) 它不影響 trigger 文字，放進凍結快照會讓 P2-4、P2-5、P2-5A、P2-8 每加一個投影就得改快照；(iii) 投影宣告自己的 `entityTypes` 仍是單一來源，E1 測試（兩份清單相等）變成不必要，由逐欄變異測試直接守「讀了卻沒宣告」。

**`project` 欄先不要（M2 的一部分）。** `git grep`／`grep -n` 計畫、設計第二版與各裁定，找不到 `record_changes.project_id` 的讀者（完整度用的是 `projection_skips.project_id`，那是投影寫的）。而且值不可靠：`work_events`、`session_*_updates`、`report_presentations` 沒有 `project_id` 欄，實體第一次入列若來自子表就是 NULL，`COALESCE` 只會留舊值；Session 換專案時留的是哪一個也沒定義。沒有讀者又不可靠的欄，照「能刪就刪」拿掉；日後有讀者再用編號 migration 加。

### 逐表草稿（35 張）

「擁有者＝最小事實列」（設計第二版 1.1）之下，子表若只是父實體文件的一部分就記父實體；自己就是一筆事實（關聯、回饋）就記自己。`消費者` 欄是預期，不寫進對照，定案由逐欄變異測試與 P2-5 步驟 1 的引用盤點決定；標「待盤點」的是我沒有逐欄讀過讀者的。

| 表 | 條目 `{type, id}` | 預期消費者 | 註 |
|---|---|---|---|
| `projects` | `{project, id}`；`{project_status, id, [status]}`；`{project_path_inputs, id, [name, root_path]}` | 群組：`session_adjacency`、`search` | `project` 型別目前沒有消費者；若到 P2-8 仍沒有就刪掉這一條（少一次寫入） |
| `sessions` | `{session, id}`；`{session_link_inputs, id, [voided_at, completed_at, started_at, project_id]}` | `session_paths`、`record_refs`、`search`；群組：`session_adjacency` | 群組欄照設計第二版 1.2，不含進行中欄位 |
| `work_events` | `{session, session_id}` | `search` | 現有 `trg_search_events_*` |
| `raw_snapshots` | `{session, session_id}` | `search` | 現有 `trg_search_snapshots_*`；`session_id` 若可空靠 `IS NOT NULL` |
| `evidence` | `[]` | 無（待盤點） | 現況沒有搜尋 trigger；保留戳記 trigger |
| `void_audit` | `[]` | 無 | **不動**它的三個 `trg_stamp_void_audit_*`；見下 |
| `session_verification_updates` | `[]` | 無 | 稽核列 |
| `session_links` | `{session_link, id}` | `session_adjacency`、`record_refs` | 只記自己（M2）。兩端 Session 的變化走 `session_link_inputs` 展開 |
| `knowledge` | `{knowledge, id}` | `record_refs`、`search` | `session_id` 是引用的來源欄，邊由 Knowledge 這一端推導，不記 Session |
| `session_decisions` | `[]` 或 `{session, session_id}` | 待盤點 | 看 P2-5 的角色清單有沒有從決策出發的引用（`knowledge_id`） |
| `knowledge_pages` | `{knowledge_page, id}` | `record_refs` | `sections_json` 的段落來源 |
| `knowledge_page_versions` | `[]` | 無 | 歷史列 |
| `session_diagrams` | `[]` | 無（待盤點） | 現況不進搜尋 |
| `knowledge_audit` | `[]` | 無 | |
| `knowledge_feedback` | `{feedback, id}` | `record_refs`（`feedback_evidence`） | 只記自己（M2） |
| `knowledge_candidate_requests` | `[]` | 無 | |
| `knowledge_candidates` | `{candidate, id}` | `record_refs`（`candidate_source`） | |
| `report_synthesis_requests` | `[]` | 無 | |
| `report_summaries` | `{report, id}` | `record_refs`（`summary_source`） | |
| `report_presentations` | `[]` | 無 | |
| `attention_preferences` | `[]` | 無 | |
| `metadata_backfill_requests` | `[]` | 無 | |
| `session_summary_updates`、`session_work_summary_updates` | `[]` | 無 | 內容已寫回 `sessions`，那一列自己會入列 |
| `outstanding_items` | `{outstanding_item, id}` | `record_refs`（`issue`） | 只改 `position`／`text`／`retired_at` 的寫入也會入列：trigger 不看欄位（ruling-p2-prestart 08:40 刷新的要求） |
| `outstanding_item_events` | `[]` | 無 | |
| `outstanding_cleanup_requests`、`_submissions`、`_request_items`、`_proposals`、`_proposal_evidence` | `[]` | 無 | |
| `agent_review_requests`、`_submissions`、`_request_items` | `[]` | 無 | |
| `report_summary_replacements` | `[]` | 無 | |

- **`[]` 的表不換 trigger。** 它們現有的 `trg_data_revision_*` 或 `trg_stamp_*` 已經每列事件加一次計數器，P2-3 的 migration 不碰（少卸少建，升級時間與出錯面都小）。`project-data-coverage.test.ts` 最後一個測試改成「每表每種操作恰有一個會動計數器的 trigger：`trg_data_revision_`、`trg_stamp_` 或 `trg_change_`」。
- **`void_audit`**：`[]`，三個戳記 trigger 原樣留著，migration 不重建。設計第二版要「同一產生器輸出、逐字相同」的驗收因此變成「migration 前後 `sqlite_master` 這三列逐字相同」，更強也更省。migration 67 的註解已明寫產生器不得跑在 `void_audit` 上（L-11）。
- **兩個實體的表**：照 M2 沒有這種表了。若主線維持計畫 3.2，型別仍然夠用：`session_links: [{session_link,id},{session,session_id},{session,related_session_id}]`，`bound = 1+2+2 = 5`，反例 3、4、8 已試過正確。
- **型別數**：trigger 用到 9 個一般型別中的 8 個（`session`、`knowledge`、`knowledge_page`、`report`、`candidate`、`outstanding_item`、`session_link`、`feedback`）加 `project` 與 3 個群組。計畫 `ChangeEntity.type` 的聯集少了 `session_link`、`feedback` 與群組。

`session_paths` 以第一段為準。其他段若提到還不存在的函式或表，用能建起來的最小寫法代替並註明。

前例：沿用 S/redesign/research-prior-art-gaps.md，不做新的外部研究。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/advice-p21-disposition.md、S/redesign/advice-p21-change-map.md、S/redesign/ruling-p2-prestart.md、S/redesign/ruling-p2-issue-rules.md、S/redesign/advice-p2-design-v2.md、S/redesign/advice-p2-design-v2-disposition.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；盤點 S/redesign/research-p2-prestart-inventory.md，其中變動 W2、W6、W8、W9 的處置：試裝時確認這幾個寫入點會不會觸發 trigger 並列出；工作記錄查詢 S/wi-q/s-p2dry.out。
補充裁決逐項：增量等於重建、崩潰後續做、獨立真值已覆蓋（docs/experiments 的 p20-sqlite-diff、p20-cold-replay、p20-wake-crash、p20-issue-repro）；缺：無，本任務只盤點現況。外部前例裁決與本任務無關的不重做。

## 資源與固定規則
- 資源：可跑測試：這一題就是要看檢查的反應。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt），`pnpm install --frozen-lockfile`、`pnpm build`；bench 用短的 TMPDIR。單一背景指令上限兩小時，總計 90 分鐘內。
- 不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 外部查詢只用通用技術詞，不含這個專案的名稱或使用者資訊。只用合成資料。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。
- 發現會洩漏資料的安全問題，只寫在回覆，不寫進任何會公開的地方。

- 只改自己的拋棄式工作樹；不放寬、不跳過、不刪任何測試來轉綠，(甲) 類只加該登記的列。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端研究 p2-schema-dryrun」：先一段白話結論與總表；登記清單總表；逐項紅燈分類；帳本變動清單；試裝用的完整 diff 放在最後一節；現況清單放在一個 ```inv 區塊，每列 `<代號>\t<輸出行數>\t<在儲存庫根目錄執行的指令>`（不得寫死提交編號，不要用 wc 或 grep -c 結尾）；`## 和計畫不合的地方`（要主會話裁定的，附建議）；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`（寫沿用）；`## 前例搜尋紀錄`（寫沿用）；`## 四問`；`## 未查`。
