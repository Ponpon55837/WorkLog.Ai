# Phase 2 設計第二版（處置紅隊 H2、M5、L7 後的唯一設計依據）

輪次：P2 設計定稿 第 2 輪｜產品改動：無（唯讀；未改 S/w-675、未跑 repo 測試與建置、未碰 S/real）
基準：dbd482f5（`git -C S/w-675 show dbd482f5:<path>`）｜S = `/tmp/claude-0/-home-user-WorkLog-Ai/37d804dd-3511-54e1-ae60-d3e3aaa6f8aa/scratchpad`
實驗都在 `S/adv2/`，Node 26.14.0（`N=S/node26-14/node-v26.14.0-linux-x64/bin/node`），一次跑一個，當時負載 2.2 至 3.1（4 核），毫秒偏慢，位元組與列數才是依據。實驗用的資料庫都已刪除。
代號：「計畫」= `S/redesign/phase-2-plan.md`；「裁決」= `S/redesign/ruling-p2-0-supplement.md`；「紅隊」= `S/redesign/rt-p2-design.md`；甲、乙 = 兩份 `advice-p2-design-*.md`。

## 0. 結論

**拿掉的東西比加上的多。** 紅隊的 M2、M3、L3 都出在「路徑字典＋整數擁有者鍵」的生命週期。用同一組實驗重量之後，字典在真實規模（數萬列）不省空間，所以整個拿掉：沒有 `path_names`、沒有 `ref_count`、沒有配號。寬文字在索引裡重複的根因，改用「索引只放 6 位元組雜湊、文字只留在列上」解決，列仍是 Session 自己那一列的純函數。

| 元素 | 第一版 | 第二版 | 判定 |
|---|---|---|---|
| 路徑字典、整數鍵、`ref_count` | 採用 | **拿掉**；`session_paths` 是文字列加雜湊索引 | 停止 |
| 擁有者鍵 | 寫成一致，其實甲乙不同 | 一律 `session_id`；`walk_seq` 只當排序尾鍵；佇列不加 `entity_seq` | 縮小 |
| INSERT 寫群組列 | 寫 | 不寫 | 停止 |
| 進行中欄位（`verification_json`）進關聯輸入群組 | 進 | 不進 | 停止 |
| 搜尋升級「沿用並設 `ready`」 | 採用 | 沿用內容，但登記為舊版本；版本不同就不截斷、逐文件替換重建，期間標 `pending` | 修 |
| 搜尋對專案名稱與根目錄的依賴 | 沒宣告 | 第三個輸入群組 `project_path_inputs` | 修 |
| 位元組上限 | 只看一個 JSON 欄位 | 上限單位是推導後的列數，由持鎖預算反推 | 修 |
| 冷重建「索引先建」 | 採用 | 量測結果做不到 60 秒（差三倍）；改成回填後建索引需使用者改裁決預設（U2） | 待裁決 |
| 重建時逐列維護 `path_stats` | 是 | 回填完再分片聚合 | 修 |
| 舊版程式對較高版本投影「只依鍵刪列」 | 沿用計畫 3.4 | 會讓聚合表永久算錯（新反例）；改成不動列，並由使用者選拒絕或延後（U5） | 修 |

使用者裁決題五題在第 9 節；P2-0 量測清單與門檻在第 10 節；紅隊每一項的處置在第 11 節。

---

## 1. 框架：佇列、輸入群組、展開、擁有者（只留一種寫法）

### 1.1 不變式
- `P_incremental(F) = P_rebuild(F)`；Projector 只從當前事實推導，不看 `op` 做增減（裁決 2.1）。
- 差分：`Delete = O \ D`、`Insert = D \ O`、`Update = { x ∈ O ∩ D | O(x) ≠ D(x) }`（裁決 2.2）。O 依擁有者索引的鍵序讀出，D 用 `compareSqlText` 排序後雙指標合併，`O(|O| + |D|)`。
- **擁有者是存放那筆事實的最小事實列。** `session_paths` 的列歸 `sessions` 的一列；`session_adjacency` 與 `record_refs` 的關聯角色歸 `session_links` 的一列；回饋的引用歸 `feedback` 的一列。沒有「一個實體太大要切片」這件事，要分批的只有展開、冷重建、回收，三者都有持久位置。
- **展開只由輸入群組的佇列列啟動。** `NeedsExpand_p(g, e) ⇔ (g, e) 的佇列列被 p 的一片涵蓋`；涵蓋時寫入或重設 walk 列，位置歸零、從頭走。`inputsOf` 與 `projection_walks.inputs` 移除。依據是乙的反例（X→Y→X，計畫 321 行的值比對留下過期列卻回報 current，`S/p2d-b/walk-hole.out`）與紅隊的 10,000 種子 0 錯、「涵蓋時不從頭走」1,000 種子錯 100（`S/rt-p2-design/sim.out`）。
- current：`current(p) ⇔ 沒有高於檢查點的佇列列 ∧ 沒有 walk 列 ∧ stored_version(p) = code_version(p) ∧ state = ready`。

### 1.2 輸入群組：三個，寫法只有這一種

| 群組型別 | 表 | 欄位（`Cols`） | 消費的投影 | 展開成 |
|---|---|---|---|---|
| `session_link_inputs` | `sessions` | `voided_at`、`completed_at`、`started_at`、`project_id` | `session_adjacency` | 這個 Session 兩個方向的關聯 |
| `project_status` | `projects` | `status` | `session_adjacency` | 這個專案的 Session 的關聯 |
| `project_path_inputs` | `projects` | `name`、`root_path` | `search` | 這個專案的 Session 文件與 Knowledge 文件 |

- **觸發時機（L2 採納）**：只有 UPDATE 寫群組列，條件是 `OLD.c IS NOT NEW.c OR …`（群組內任一欄）。**INSERT 不寫，DELETE 不寫。** 理由：新列還沒有任何別人擁有的列依賴它（關聯有外鍵指向 Session，Session 有外鍵指向專案，子列一定晚於父列，子列自己的佇列列會從當時的事實推導）；刪除經外鍵級聯刪掉關聯，關聯自己的 trigger 入列。紅隊實測拿掉 INSERT 那一筆後 2,000 種子 0 錯（`S/rt-p2-design/sim.mjs`），並確認全庫沒有 `defer_foreign_keys`、沒有對事實表的 REPLACE，REPLACE 在外鍵開啟時會級聯刪關聯並入列（`trig.out`）。本輪重查：`git -C S/w-675 grep -nE "defer_foreign_keys|REPLACE INTO (sessions|projects|session_links)" dbd482f5 -- packages apps` 為 0 行。這三個前提寫成 P2-3 的原始碼檢查（出現任何一個就失敗），不靠人記得。
- **`op` 與回收（L6 採納）**：群組列的 `op = 'input'`；它代表一件待辦而不是一個存活實體，revision ≤ 回收界線即可刪。回收條件是 `op <> 'upsert'`，P2-s 的部分索引條件同步改。靜止時佇列是每個存活實體一列。
- **進行中欄位不進群組（M5 採納）**：五個讀者沒有一個看進行中狀態（第 6 節）。
- **消費宣告只有一個來源（L1 採納）**：descriptor 的每個 `changes` 項自己帶 `projectedBy`，不掛在表上。例：`sessions` 的 `changes = [{ type: "session", projectedBy: ["session_paths", "record_refs", "search"] }, { type: "session_link_inputs", columns: […], projectedBy: ["session_adjacency"] }]`。`ProjectionDefinition.entityTypes` 不再手寫，由 `entityTypes(p) = { t | p ∈ projectedBy(t) }` 算出（裁決第二份第六節：每項資訊一個權威來源）。所以 `session_adjacency` 不消費 `session` 與 `project`，只改標題或只改 `projects.updated_at` 對它是零工作。
- **欄位清單完整性**：「只改欄位 c 一次後，重建結果不同 ⇒ c 屬於某個被該投影消費的型別」。寫成對整個 registry 跑的逐欄變異測試（不只 `session_adjacency`，`search` 也在內），H2 就是這個測試本來會抓到的。trigger 的 `WHERE`、文件、測試都從 descriptor 的同一份清單產生。
- `void_audit`：不入列（沒有投影讀它）；三個戳記 trigger 由同一個產生器輸出，驗收是產生的 SQL 與現行 `voidAuditStampTriggersSql()` 逐字相同（乙案，沿用）。

### 1.3 排程（沿用第一版，無異議）
`attempt ⇔ tick ∧ (pending ∨ dv ≠ dvSeen)`；先取 `data_version` 基準再查佇列；BUSY、失敗、自己提交、交易內看到還有工作都設 `pending`；時間預算只在單位之間檢查，第一個單位一定做完，所以有時間預算時 `B_min = 1` 個 revision 群組，上界 `2 × (k+1)`；`budgetMs: Infinity` 時回到 `2 × ⌈(k+1)/maxEntities⌉`。證據：`S/p2d-a/x4.out`、`S/p2d-b/liveness.out`。

---

## 2. 搜尋（H1、H2）

### 2.1 公式落到表與程式
`可沿用(p) ⇔ stored_version(p) = code_version(p) ∧ Declared(p)`

- `stored_version` 是 `projection_state.version`，`code_version` 是 `ProjectionDefinition.version`。**migration 不得把程式的現行版本寫進 `projection_state`**，只能寫「被轉換的內容當初依哪個版本的規則產生」的常數。`search` 第一次註冊時寫 `SEARCH_LEGACY_VERSION`（dbd482f5 的欄位與切詞規則）。P2-8 步驟 1 加入新欄位（#527、#638、#582）就把 `code_version` 加一，兩者不等，不會是 `ready`。以前改索引規則的做法是 migration 20 與 45 把全部文件標髒（`schema-migrations.ts:956,1596`）；現在同一件事由版本不等表達（G5a），沒有新增規則。
- `Declared(p)` 是靜態性質，由 1.2 的逐欄變異測試證明，執行期不存任何東西。`search` 的依賴：`sessions`、`work_events`、`raw_snapshots`、`knowledge` 各自對應到文件的佇列列，加上 `project_path_inputs`。
- 轉換（同一個 migration 交易）：`search_dirty` 的每一列轉成一列佇列列，`op = CASE WHEN 事實列存在 THEN 'upsert' ELSE 'delete' END`（L6）；`search_dirty` 表保留（舊版查詢會讀它）。驗收：轉換後佇列列數等於轉換前 `search_dirty` 列數。

### 2.2 版本不等時怎麼重建，讀者看到什麼
- **不截斷，逐文件替換。** 框架的單一規則本來就是對已提交的列做差分，所以「重建」只是把全部擁有者列舉一遍。截斷只是最佳化，而且只有在「每一列現有的投影列，它的擁有者不是還在事實表、就是有佇列列」不成立時才必要。`search` 的版本升高屬於成立的情況；還原、`db:redact`、G5b 的 migration 不成立，仍然截斷。
- 表達方式：`ProjectionDefinition.keepRowsOnVersionBump`，只有 `search` 為真。其他投影的讀者在 `building` 時不讀投影表，保留舊列沒有用處，照舊截斷。
- 期間的狀態是 `building`，`build_cursor` 是文件的 keyset 位置；游標之前是新規則的內容，之後是舊規則的內容。FTS 的寫入規則不變（一批的刪除全部先於插入）。
- **讀者**：搜尋、recall，以及以 `search_paths` 當退路的檔案歷史、熱點、`hints()`，都照常回答，但標 `pending`（原因 `projection_building`，帶進度 token），不得標 `complete`。白話：「索引更新中，結果可能不完整」。新欄位的文字要等該文件被替換後才查得到。
- 實驗（玩具模型，`$N S/adv2/h1keep.mjs`，輸出 `h1keep.out`）：

```text
U5 原案（直接登記成程式版本 ready）  | 查 needle 0 筆，標 complete | 等於重建 false
本案（登記成舊版本，不截斷逐文件替換）｜做完第 1 個文件：查 beta 1 筆（舊內容仍可查），標 pending
                                      ｜做完：查 needle 1 筆，標 complete | 等於重建 true
錯版：轉換時丟掉 search_dirty           | 等於重建 false （已刪文件 d 的列留著： 1 筆）
不截斷用在還原之後（列沒有佇列保證）    | 等於重建 false → 還原、redact、G5b 仍須截斷
```

### 2.3 H2 兩案比較，採「宣告第三個群組」

| | A：`search_paths` 存不剝除的路徑，查詢端剝除 | B：宣告 `project_path_inputs`，改名時展開重推導 |
|---|---|---|
| 依賴 | 消失 | 多一個宣告，用的是 `session_adjacency` 已經需要的群組列與展開 |
| 要改的讀者 | 每個讀 `search_paths` 的讀者：recall 的 `pathMatchStrength(stored, queried)`、檔案歷史與熱點的等值與分組、Knowledge 引用（`git -C S/w-675 grep -nE "search_paths" dbd482f5 -- packages/storage/src`）；這些多數是 Phase 5 要刪的舊路徑 | 無 |
| 內容規則 | 變了，違反計畫 3.9「表與內容規則不變」；影子比對的基準（舊路徑的答案）跟著動 | 不變 |
| 改名的成本 | 0 | 該專案文件數的展開，分片、可續跑；期間搜尋對該專案標 `pending` |
| 與 Phase 1 修法 | 白做 | 同一個欄位清單與同一個條件 |

- 採 B。A 的道理（列只是自己那一列事實的函數）對 `session_paths` 已經由 D2-13 採用；`search_paths` 的 Session 列在 P2-8 最後一步 recall 換軌後就不再被讀，為它改寫所有舊讀者不值得。換軌後這個群組只剩 Knowledge 文件要展開。
- 讀碼依據：索引時 `loadSession`、`loadKnowledge` 經 `projectContext` 讀 `name, root_path`（`search-repository.ts:1547–1553,1585–1587,1604`），`normalizePath` 剝根目錄與 `<名稱>/`（`search-text.ts:227–249`）。相關工作的同一個依賴在 migration 60 已有 trigger。
- **同類提醒（P2-4 要接）**：`session_paths` 不剝除之後，同一個檔案的 `src/a.ts`、`<專案名>/src/a.ts`、絕對路徑是三個 `path_key`，查詢端要對每種拼法各探一次再合併去重，`path_stats` 也會分開計數。D2-13 的重開條件只數「絕對路徑」，要改成數「絕對路徑或以專案名稱開頭的路徑」（只取彙總數）。

### 2.4 H2 要不要提前修（第 2 題）
- **最小修法**（migration 60 的同一個形狀，trigger 原文取自產品，`$N S/adv2/h2fix.mjs S/w-675`，輸出 `h2fix.out`）：

```sql
CREATE TRIGGER trg_search_project_update AFTER UPDATE OF root_path,name ON projects
WHEN OLD.name IS NOT NEW.name OR OLD.root_path IS NOT NEW.root_path BEGIN
  INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'session', id FROM sessions WHERE project_id = NEW.id;
  INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'knowledge', id FROM knowledge WHERE project_id = NEW.id;
END;
```

```text
只改 updated_at           | 標髒 0 | 增量=重建 true
寫入相同的 name、root_path | 標髒 0 | 增量=重建 true
改名 alpha→web            | 標髒 2 | 增量=重建 true
改根目錄 /w/alpha→/w/web  | 標髒 2 | 增量=重建 true
錯版：沒有這個 trigger，改名 | 標髒 0 | 增量=重建 false
```

- **與 Phase 2 不衝突**：`WHEN` 的欄位清單就是 `project_path_inputs` 的 `Cols`；P2-8 移除 `search_dirty` 的 trigger 時一併移除它，標髒的列由 2.1 的轉換變成佇列列。
- **會不會白做**：產品碼會，測試不會。使用者已定 Phase 1 不單獨發行，全部隨 1.8.0 一起出（主會話記憶 2026-12-18）。這個 trigger 會在同一個版本裡被 Phase 1 的 migration 建立、又被 Phase 2 的 migration 移除，沒有任何使用者會只靠它執行。而且 1.8.0 升級時 `search` 因為版本不等一定重建，既有的過期列在那時自動修好。
- **建議**：Phase 1 出口批次**不加這個 trigger**。只做兩件不會白做的事：把「專案改名、改根目錄後，搜尋的增量等於重建」登記成已知違規（歸 P2-8 撤除），並把上面的案例寫成 P2-8 的驗收。只有在發行計畫改成 Phase 1 先出時，才採上面的 trigger，並在同一個 migration 把全部文件標髒一次（migration 45 的做法），否則已經過期的列不會自己修好。

---

## 3. `session_paths`：不用字典（第 4 題，M2、M3、L3、L4）

### 3.1 同一組實驗比三種表形
`$N S/adv2/shape.mjs <D|H|T> <first|deferred> <Session 數> <每筆檔案數> <路徑池> <起批> <迄批> [q]`，輸出 `shape-*.out`。三種都帶相關工作部分索引，擁有者鍵都是 `session_id`（M3）。D = 字典＋整數鍵＋逐列維護 `ref_count`；T = 計畫 3.6 砍到讀取索引的文字鍵；H = 文字列＋雜湊索引。

真實規模的替身（1,200 個 Session × 16 檔 = 19,200 列，索引先建）：

| 不同路徑占比 | 表形 | 位元組／列 | 合計 | 建立 | 查一個路徑最新 20 筆 | 永久刪一個 Session |
|---|---|---|---|---|---|---|
| 37% | D | 301 | 5.5 MiB | 295 毫秒 | 12 微秒 | 710 微秒 |
| 37% | **H** | 333 | 6.1 MiB | 265 毫秒 | 19 微秒 | 556 微秒 |
| 37% | T | 668 | 12.2 MiB | 443 毫秒 | 7 微秒 | 886 微秒 |
| 57% | D | 356 | 6.5 MiB | 348 毫秒 | 10 微秒 | 657 微秒 |
| 57% | **H** | 332 | 6.1 MiB | 260 毫秒 | 12 微秒 | 577 微秒 |
| 57% | T | 665 | 12.2 MiB | 419 毫秒 | 7 微秒 | 911 微秒 |

L 的 bench 分布（每筆 20 檔、5 個專案共 50,000 條不同路徑，不同路徑占比 2.5% 至 5%）：

| 表形 | 1,000,000 列 | 2,000,000 列 | 佔 L 檔 2,226.8 MiB |
|---|---|---|---|
| D | 199–207 MiB（209–217 位元組／列） | 387–406 MiB | 17–18% |
| H | 315–325 MiB（330–341） | 631–655 MiB | 28–29% |

- 式子（由上表擬合，路徑約 31 字元）：`b_D(d) ≈ 192 + 293 × d`，`b_H ≈ 333`，d 是不同路徑數除以列數。**交叉點在 d ≈ 0.48。** 字典只在路徑高度重複時才省空間；在數萬列、數十 MB 的規模，兩者差不到 1 MiB。
- 甲的 163 位元組／列是用 `walk_seq` 當擁有者鍵量的。照 M3 改回 `session_id` 之後，字典版光 `session_paths` 一張表在 L 就是 17–18%，加上 `path_stats`、`record_refs`、`session_adjacency`，20% 門檻本來就守不住。也就是說，保留字典換不到「門檻不動」。
- T（純文字鍵）是 H 的兩倍大，L 約 65%（乙的實測）。不採。

### 3.2 決定：拿掉字典，採 H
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

- `h48(project_id, text)` = `SHA-256(project_id ‖ 0x00 ‖ UTF-8(text))` 的前 6 個位元組（大端整數，小於 2^48，JS 可精確表示）。它是投影版本的一部分；推導與讀取用同一個函式。
- **讀取**：`WHERE key_hash = :h AND voided = 0 AND key_head = 1` 加游標，依索引順序取；再以 `project_id = :p AND COALESCE(path_key, path_exact) = :k` 核對文字。雜湊相撞的列只會被多走訪，不會變成錯答案；2,000,000 列下任兩列相撞的期望對數約 `n² / 2^49 ≈ 0.007`。
- **聚合不得以雜湊分組**，一律以（`project_id`，路徑文字）分組。
- **擁有者索引同時是差分的讀取順序**：一個 Session 的列依 `path_exact` 的位元組序讀出，與 `compareSqlText` 排序的 D 做雙指標合併（裁決第二份第四節）。
- `confirmed` 存成欄位（輸入，不是判定）；相關工作讀 `idx_session_paths_related`，讀到的列就是回傳的列。門檻 20 在 DDL 裡，改門檻就是 migration 加版本。
- 不建 time、dir、base 三個索引：時間區間由 `sessions` 既有的（專案，完成時間）索引列出 Session，再讀各自的擁有者範圍；依目錄與依檔名的查找放在每條路徑一列的 `path_stats`（L4：目前沒有讀者需要「某目錄最新 N 筆」，P2-6c 確認；若 `hints()` 要依檔名找路徑，在 `path_stats` 加 `base_key` 欄與索引，並把列存在條件定為「有任何未作廢的列」，由 P2-4 盤點定案）。
- 反例實驗（把雜湊縮到 3 位元，必然相撞；`$N S/adv2/collide.mjs`，輸出 `collide.out`）：120 個查詢核對後與不用索引的真值不同 0 個，索引走訪 35,573 列、回傳 2,250 列；依雜湊分組得到 8 組（錯），依文字分組 120 組（對）。

### 3.3 因此消失的問題與留下的代價
- 消失：M2 的兩個反例（部分索引判定最後引用、舊版刪列後名稱留著）、`ref_count` 三欄計數、L3 號碼重用與跨交易快取、等價比對要先解碼、甲的 `entity_seq`、M3 的孤兒列（擁有者鍵是 `session_id`，同 id 重新匯入找得到舊列）。
- 代價，照實列：
  1. L 的 bench 分布下比字典大約 1.6 倍，`session_paths` 一張表就佔 28–29%，20% 門檻要重裁（U1）。
  2. 雜湊函式成為契約；每個讀取都要核對文字；「某路徑共有幾筆」的計數從只讀索引變成要讀列（成本仍是該路徑的列數，常數較大，P2-6a 的 bench 判定）［推論］。
  3. `session_paths` 上沒有依路徑文字排序的索引，前綴查詢要經 `path_stats`。
  4. `completed_at` 存整數是計畫 3.6 欄註留的選項；若時間契約審查不接受，每列約多 70 位元組［推論］。
- `path_stats` 的 DDL 照計畫 3.7（文字鍵，一條路徑一列），`record_refs` 照計畫 3.8，都不變。

---

## 4. 上限（第 5 題，M4、L7）

### 4.1 規則
- 單位：一個 Session 推導後的 `session_paths` 列數 `n(e) = |changed_files_json 的路徑 ∪ changed_file_changes_json 的改名兩端|`，兩個 JSON 欄位合計。
- `K = ⌊T_unit ÷ c_row⌋`，`T_unit` 是一個單位允許的持鎖時間，`c_row` 是 L 背景下每列的推導加寫入成本。框架已有對應的宣告位置：計畫 3.4 的 `maxRowsPerUnit`。
- `n(e) > K` ⇒ 整個 Session 不產生列，記一筆 `projection_skips`（原因 `oversized`）。讀取用 `json_each … LIMIT K+1` 兩欄各自先數，不解析整份。不取前 K 個（讀者無法分辨是沒改還是被截掉）。
- 下限：一次 finalize 合法最多存 800 條路徑（`applies-to-match.ts:83–89` 的註解），所以 `K ≥ 800`，否則正常寫入也會被略過。
- **L7 採納**：`projection_skips` 帶 `project_id`；讀者 `partial ⇔ ∃ 略過列的 project_id ∈ 請求範圍`。一筆過大的 Session 只影響它自己的專案。
- 實測（H 形狀，背景 1,000,000 列、索引都在，`$N S/adv2/cap2.mjs <db> 800 2000 5000 20000`，輸出 `cap2.out`）：

| 列數 | 首次寫入持鎖 | 每列都更正 | 內容沒變 | 永久刪除 |
|---|---|---|---|---|
| 800 | 69 毫秒 | 56 | 4 | 37 |
| 2,000 | 146 | 97 | 14 | 82 |
| 5,000 | 267 | 257 | 20 | 160 |
| 20,000 | 642 | 576 | 230 | 422 |

  `c_row` 約 32 至 86 微秒。舉例：`T_unit` 取 150 毫秒時 `K = 2,000`。正式數值由 P2-0 以真實推導路徑量出後登記（第 10 節）。真實資料的單筆最大值遠低於這個量級（數字在主會話，不寫進本檔）。

### 4.2 與裁決 2.2 的差異（U3）
- 裁決 2.2：大型集合用 keyset 加雙指標，每片只消費預算允許的鍵，禁止每次微批次重讀、重排或建完整目標集合。裁決第二份第三節：雙指標只用於確實要分批的大型集合，「天然有單實體上限」的投影沿用有界推導。
- 本案：上限是人為設定的，不是天然的。上限以內，一個單位會讀整個 JSON、排序、建完整目標集合（最多 K 列，有界）；上限以外不切片，直接略過並標示。
- 利：沒有實體內切片，也就沒有行程內的目標集合記憶、沒有「途中 revision 改變要重來」的規則、沒有第二條套用路徑；持鎖上界是一個可以數的數（`K × c_row`）。
- 弊：超過 K 的 Session 不出現在檔案歷史、熱點、相關工作，該專案的這些讀者標 `partial`。這是使用者看得到的差異。
- 要把人為上限變成天然上限，只有在寫入端限制（finalize 的 merge 與匯入拒絕或截斷超過 K 的清單）。那會改匯入「照存不拒絕」的現行行為，不在 Phase 2 做；列在 U3 的選項裡供裁決。

---

## 5. 冷重建（第 3 題，M1）

### 5.1 量到什麼
同一支 `shape.mjs`，每批 100 個 Session（2,000 列），只插入已算好的列，不含 JSON 解析、路徑正規化、`record_refs`、搜尋；所以都是下界。

| 表形與順序 | 1,000,000 列：回填＋建索引＋聚合 | 2,000,000 列：回填＋建索引＋聚合 | 2,000,000 列的最長單次持鎖 | WAL 高峰 |
|---|---|---|---|---|
| H，索引先建 | 60.0 ＋ 0 ＋ 3.0 = 63 秒 | 174.2 ＋ 0 ＋ 7.4 = **182 秒** | 單批 1,759 毫秒 | 8.9 MiB |
| H，回填後建索引 | 11.9 ＋ 3.1 ＋ 2.9 = 18 秒 | 27.0 ＋ 6.5 ＋ 7.2 = **41 秒** | 單次建索引 2,464 毫秒 | 51.5 MiB |
| D，索引先建 | 69.3 ＋ 0 ＋ 1.8 = 71 秒 | 204.7 ＋ 0 ＋ 4.5 = **209 秒** | 單批 1,343 毫秒 | 8.8 MiB |
| D，回填後建索引 | 23.2 ＋ 2.4 ＋ 1.8 = 27 秒 | 54.7 ＋ 5.3 ＋ 3.9 = **64 秒** | 單次建索引 1,875 毫秒 | 42 MiB |

- **索引先建在 2,000,000 列是 3 分鐘以上，60 秒門檻差三倍，兩種表形都一樣。** 成長不是線性（1,000,000 列 60 秒，下一個 1,000,000 列 114 秒）。第一版引用的 5.9 秒與「L 約 59 秒」不成立。
- 回填後建索引：H 41 秒（原型）過得了門檻，D 64 秒過不了。這是採 H 的第二個理由。
- WAL：索引先建時每批提交後 8.9 MiB，在 16 MiB 的 `journal_size_limit` 內；回填後建索引時，每條 `CREATE INDEX` 是一個交易，WAL 等於那個索引的大小（42 至 51.5 MiB），之後截回上限。量法是每次提交後讀 WAL 檔大小。
- 真實規模：19,200 列的回填 0.26 至 0.44 秒；兩種順序都在 1 秒左右，使用者現在的資料庫不受這個選擇影響。

### 5.2 聚合改成回填後分片計算（M1 採納）
- `path_stats` 是聚合，重建時不逐列維護。回填完成後，依 `key_hash` 的範圍分片，每片一個交易：`INSERT INTO path_stats SELECT project_id, 路徑文字, COUNT(*), … FROM session_paths INDEXED BY idx_session_paths_key WHERE key_hash >= :lo AND key_hash < :hi AND … GROUP BY project_id, 路徑文字`。同一條路徑的列全部落在同一片（雜湊是路徑的函數），所以分片結果等於一次算完。
- 量測（`$N S/adv2/agg2.mjs <db> 16 64 256`，輸出 `agg2.out`；含 `failed_count` 與 `file_count <= 20` 的條件，所以要讀列，不是只讀索引）：

| 做法 | 1,000,000 列 | 2,000,000 列 | 最長單次持鎖 |
|---|---|---|---|
| 一次 `GROUP BY`（一個交易） | 3.0–4.0 秒 | 7.2–7.4 秒 | 等於全程，2,000,000 列時超過前景 5 秒的等待 |
| 16 片 | 4.3 秒 | 未量 | 363 毫秒 |
| 64 片 | 6.0 秒 | 未量 | 159 毫秒 |
| 256 片 | 7.2 秒 | 未量 | 68 毫秒 |

  分片結果與一次算完逐項相同（三種片數都是）。紅隊的 321 毫秒只數 `COUNT` 與 `MAX`、只讀索引，少了兩個計數欄與門檻條件，所以偏低。片數取 `⌈列數 ÷ 每片列數上限⌉`，上限由第 10 節的持鎖門檻反推。
- **建置期間的差分規則**（一條式子，不是第二條路徑）：`onDifference 對路徑 k 生效 ⇔ state = ready ∨ 階段 = 追平 ∨ (階段 = 聚合 ∧ key_hash(k) < 聚合游標)`。回填階段不套用佇列，建置開始後的變更留在佇列，聚合完成後在追平階段照單一規則套用。永久刪除在任何階段都走單一規則（D = ∅），是否扣聚合由上式決定。

### 5.3 60 秒達不到時的選項
1. **回填後建索引，成為唯一的重建路徑**：`build_cursor` 依序是 `rows:<位置>` → `index:<n>` → `agg:<片>` → 追平 → `ready`。重設時連同二級索引一起移除，只留擁有者索引（找列與同交易刪除要用）。代價：執行期有 DDL（索引宣告要集中在一處，migration 與重建都從它產生；`ready ⇒ 宣告的索引都存在` 在設 `ready` 的那個交易檢查）；每建一個索引是一次不可切的持鎖（L 約 2 至 2.5 秒，低於前景 5 秒等待）；WAL 會短暫到 50 MiB。這違反裁決第二份第二節的預設（「索引先建」，延後只作對照），所以要使用者改裁決（U2）。
2. **維持索引先建，門檻改寫**：L 的重建照實報 3 分鐘以上，門檻改成「每批持鎖上限」與「回填速率下限」。代價：L 規模的升級後，相關工作與作廢影響預覽「整理中」數分鐘；2,000 列一批在 2,000,000 列時單批持鎖已到 1.3 至 1.8 秒，批次要再縮小，總時間更長。
3. 依資料量在兩種順序之間切換：兩條路徑都要證明，不採。
- 建議 1，由 P2-0 用真實 DDL 與正式推導路徑確認（判定規則在第 10 節）。

---

## 6. `session_adjacency` 的有效性（第 6 題，M5）

五個讀者現在的行為（`git -C S/w-675 grep -nE 'linkCandidates\(|anchoredLinkCandidates\(' dbd482f5 -- packages/storage/src`，逐一讀 `accept`）。共同前提：關聯未移除（`LIVE_LINK_SQL`：`removed_at IS NULL`），對方 Session 存在。

| 讀者（位置） | 對方已作廢 | 對方專案 | 其他條件 | 讀到的對方欄位 |
|---|---|---|---|---|
| 連結頁（`session-links.ts:27–37`） | **列出，標 `voided: true`** | `status = 'tracked'` | 無 | 標題、專案名稱、完成時間 |
| 脈絡補充（`context-recall-service.ts:377–380`） | 排除 | `tracked` | 只收「相關」與「這筆所接續的」 | 標題 |
| 路徑搜尋（`graph-path-search.ts:475–485,565–572`） | 排除 | `tracked`，且等於請求的專案（有指定時） | 無 | — |
| 圖（`graph-builder.ts:703–706`） | 排除 | 在請求的專案集合內 | 無 | — |
| 時間線（`timeline-repository.ts:426–433`） | 排除 | 在請求的專案集合內 | 完成時間不早於區間起點、`effectiveStart` 早於區間終點、對方比錨點新（同瞬間比 `walk_seq`） | 開始、完成時間 |

沒有任何讀者看進行中狀態。

**述詞怎麼存**（一個方向一列，只描述對方）：
- 列存在 `⇔ 關聯未移除 ∧ 對方 Session 存在 ∧ 對方專案 status = 'tracked'`。
- 多一欄 `neighbour_voided INTEGER NOT NULL`，存輸入，不存結論。
- `is_anchor = 1` 另外要求 `neighbour_voided = 0`，其餘照計畫 3.10。
- 索引：主鍵 `(node_session_id, relation, link_walk_seq)` 給連結頁（讀到的列就是回傳的列，含作廢的）；加一個部分索引 `(node_session_id, relation, link_walk_seq) WHERE neighbour_voided = 0` 給其他三個讀者；時間線照舊用兩個 anchor 索引。這樣四種行為都是鍵條件，沒有一個變成過濾。關聯數在 L 是萬級，多一個部分索引的空間可以忽略。
- 請求相關的條件（指定專案、區間）照計畫 3.10 留在鍵或讀取端。
- 影子相等測試改成逐讀者：每個讀者的投影答案等於它現行 `accept` 的答案；特別是「A 連到已作廢的 B」：連結頁有 B 且帶作廢標記，其他四個沒有 B。
- 節點自己的有效性不存：讀者是先選定節點才讀它的列。
- 結果：`session_link_inputs = (voided_at, completed_at, started_at, project_id)`，沒有 `verification_json`。不需要使用者核可行為變更。

---

## 7. 讀者的退路（紅隊的逐讀者表，D2-2 對 D2-8）

- 規則：`Answer(q) = 依序取 [新路徑, 舊路徑] 中第一條滿足 ∀x ∈ Req(p): current(x) 的；都不滿足就回資料並標 pending`。舊路徑也要算 `Req`：它讀的每張衍生表都要有 current 的擁有者投影；事實表不需要。沒有擁有者的舊表不得出現在產品路徑。
- 退路只在 `building` 時有意義。平時落後（`ready` 但檢查點在後）一律標 `pending`，因為同一筆寫入會讓 `session_paths` 與 `search` 同時落後。

| 讀者 | 舊路徑來源 | 新投影未就緒時 |
|---|---|---|
| 檔案歷史、熱點、`hints()`（6a–c） | `search_paths`（由 `search` 維護） | `search` current：舊答案，完整。`search` 也在重建：因為不截斷，仍回舊答案，標 `pending` |
| 圖、路徑搜尋（6d、6e） | 事實表 | 舊答案 |
| 相關工作（6f） | `related_work_paths`，停寫後沒有擁有者 | **沒有路徑**，標 `pending`（整理中）；影子比對要在停寫前做完 |
| 後續變更（6g） | 事實表 | 舊答案 |
| 作廢影響預覽（7a） | 沒有舊讀者 | **沒有路徑**，標 `pending` |
| 連結、時間線、圖、補充（7b） | 事實表 | 舊答案，到 Phase 5 移除為止 |
| 完成時相關待辦、來源清單（7c、7d） | 事實表 | 舊答案 |
| recall、搜尋（P2-8） | `search` 自己 | 不截斷，新舊內容混合，標 `pending` |

- 空窗多長：相關工作與作廢影響預覽在首次升級、還原、redact 後，會整個重建期都是「整理中」。真實規模約數秒；L 規模依 U2 是 41 秒或 3 分鐘以上（原型下界）。
- 新舊兩版程式並存、投影版本較高時，舊版行程不重建也不寫，上面兩個粗體讀者在舊版行程裡一直是「整理中」，直到它重新啟動成新版。這一點寫進 U4。
- 六個計數與切換條件（`切換 ⇔ N_compared = N_required ∧ N_unresolved = 0`）、作廢影響預覽的獨立真值（植入標記後全欄位掃描，加手寫數字）沿用第一版，寫進 P2-11。

---

## 8. 永久刪除（M2 的同類，新發現）

- 計畫 3.4 的現行文字：不認得某投影版本的舊版程式，仍「依登記的鍵欄位刪掉那個投影的列，不插入也不更新」，保證則是佇列列。
- **反例**（`$N S/adv2/aggdel.mjs`，輸出 `aggdel.out`）：`path_stats` 靠 `onDifference`（被移除的列）維護。舊版先把 `session_paths` 的列刪掉，新版之後套用佇列的 `delete` 時 O 已經是空的，沒有差分可以扣。

```text
舊版裸刪列，新版再追平      ： [{"path":"a.ts","n":2},{"path":"secret.ts","n":1}] ← secret.ts 留在聚合表，a.ts 多算 1
舊版不動列，新版追平        ： [{"path":"a.ts","n":1}]
同版本走同一條規則（D=∅）   ： [{"path":"a.ts","n":1}]
```

- 這與紅隊 M2 的「名稱留在字典」同一個根因：衍生自投影列的資料，不能在投影列被別人刪掉之後還原出來。字典拿掉了，`path_stats` 仍有同樣的洞，而且在第一版與計畫現行文字裡都存在。
- 規則改成兩條：
  1. 永久刪除對本版本登記的每個投影，**在同一個交易走單一規則（D = ∅）**，不是裸 `DELETE`；聚合因此同交易扣除，任何狀態都一樣（建置中依 5.2 的式子）。
  2. 對**較高版本**的投影，舊版程式**完全不動它的列**。此時只有兩種誠實的做法：拒絕這次永久刪除，或接受衍生資料延後到新版程式執行時才清掉。這要使用者選（U5）。計畫 3.4 與 D2-16 的「best effort 依鍵刪列」移除。

---

## 9. 使用者裁決題

**U1 檔案路徑表的形狀與空間門檻**
- 白話：新的路徑表原本想用「路徑編號表」省空間，但它帶來一串刪除與編號的麻煩（紅隊的三個問題都出在這）。實測在您現在這種規模，不用編號表大小一樣。
- 選項：(a) 不用編號表；20% 門檻改成「每筆路徑不超過 350 位元組，且真實規模的投影合計不超過資料庫 20%」，合成的 200 萬列測試照實報約 29%。(b) 保留編號表與它的刪除規則；200 萬列測試約 18%，加上其他表仍可能超過 20%。
- 建議：(a)。
- 代價：(a) 在路徑高度重複的超大資料庫多用約六成空間（200 萬列約多 250 MiB）。(b) 多一張表、三個計數欄、一組刪除規則要證明。

**U2 大型資料庫重建的順序（要改您 12-21 裁決的預設）**
- 白話：升級或還原後要重建路徑表。邊寫邊維護索引，200 萬列實測要 3 分鐘以上；先寫完再建索引約 41 秒，但建每個索引時，其他寫入會等 2 到 3 秒（共三次）。您現在的資料庫兩種都約 1 秒。
- 選項：(a) 先寫完再建索引，成為唯一的重建方式。(b) 維持邊寫邊建，60 秒門檻改成「每批鎖多久、每秒寫幾列」，照實報總時間。
- 建議：(a)，並由 P2-0 用正式程式再量一次確認。
- 代價：(a) 程式在執行期建立與移除索引，要多一項「就緒前索引都在」的檢查。(b) 超大資料庫升級後，相關工作與作廢影響預覽「整理中」數分鐘。

**U3 單筆檔案清單過大的 Session（與裁決 2.2 不同）**
- 白話：一筆 Session 記錄的檔案數超過上限（數千個，確切值由量測定，不低於 800）時，不放進檔案歷史、熱點、相關工作，該專案的這些畫面會標示「有資料未納入」。目前沒有這種 Session。
- 選項：(a) 設上限並略過。(b) 照裁決 2.2 做實體內切片，任何大小都處理。(c) 改在寫入與匯入時就拒絕超過上限的清單。
- 建議：(a)。
- 代價：(a) 超過上限的資料看不到，只有標示。(b) 多一套行程內狀態與重來規則，服務沒出現過的情況。(c) 改變匯入「照存不拒絕」的行為，要另外設計。

**U4 新表還沒就緒時顯示「整理中」**
- 白話：升級、還原、去識別化之後，「相關工作」與「作廢影響預覽」在重建完成前顯示「整理中」，不顯示舊答案（舊來源那時已經沒人更新，答案會是過期的）。其他畫面照常。若同時開著新舊兩版程式，舊版那邊會一直是「整理中」，直到它更新。
- 選項：(a) 接受。(b) 保留舊來源的更新直到 Phase 5，重建期間仍有舊答案。
- 建議：(a)。
- 代價：(a) 重建期間這兩個功能暫時沒有內容。(b) 影子期每次寫入多一份舊表的成本，舊表的規模違規也留著。

**U5 舊版程式遇到新版資料時的永久刪除**
- 白話：同一個資料庫若同時被新舊兩版程式開著，舊版不認得新版整理出來的表。這時在舊版按永久刪除，新版表裡的衍生資料（例如路徑統計）舊版清不乾淨。
- 選項：(a) 舊版拒絕這次永久刪除，提示先更新程式。(b) 舊版照刪，新版表裡的衍生資料等新版程式下次執行時才清掉，診斷工具顯示待清筆數。
- 建議：(a)。
- 代價：(a) 少數情況下要先更新才能刪。(b) 已刪除資料的衍生文字會多留一段時間。

不列為裁決題、由工程決定並在發行說明告知：搜尋索引在 1.8.0 升級時會重建一次，期間照常可查但標示「索引更新中」；H2 不在 Phase 1 單獨修；INSERT 不寫群組列；連結頁行為不變。

---

## 10. P2-0 量測清單（門檻先寫好）

| # | 量什麼（真實 DDL、正式推導路徑） | 決定什麼 | 門檻與判定 |
|---|---|---|---|
| 1 | `session_paths` 位元組／列：L 分布，以及不同路徑占比 0.3、0.6 兩組 | U1 的表形 | H 成立 ⇔ `b ≤ 350` 位元組／列 ∧ 真實副本上全部投影合計 ≤ 檔案 20%（只報比例）。否則回頭比 D |
| 2 | L 冷重建：索引先建與回填後建索引，各報總時間、最長單次持鎖、WAL 高峰、RSS | U2 的順序 | 索引先建總時間 ≤ 60 秒 → 用它；否則回填後建索引總時間 ≤ 60 秒 ∧ 單次建索引持鎖 ≤ 2.5 秒（前景等待 5 秒的一半）→ 用它；兩者都不過 → 帶數字重裁門檻 |
| 3 | `c_row`：L 背景下單一 Session 推導 800、2,000、5,000 列的持鎖（首次、全列更正、零差分、刪除） | `K`（`maxRowsPerUnit`） | `K = ⌊T_unit ÷ c_row⌋`，`T_unit` = L 的 `finalizeSession` 交易 p90（計畫 630 行的既有規則）；`K < 800` 時不成立，回頭看 `T_unit` 或 U3 |
| 4 | 真實副本（只取彙總數）：推導列數超過 K 的 Session 數；絕對路徑或以專案名稱開頭的路徑數 | U3 是否成立；D2-13 是否重開 | 前者 > 0 → U3 帶數字重看；後者依 D2-13 原訂的「不小」判定 |
| 5 | 聚合分片：每片列數對持鎖 | 片數 | 每片持鎖 ≤ 250 毫秒；片數 = `⌈列數 ÷ 每片列數⌉` |
| 6 | `search` 不截斷重建：L 與真實副本的總時間、每批持鎖 | `pending` 的長度（發行說明） | 每批持鎖 ≤ 第 3 項的 `T_unit`；總時間照實報 |
| 7 | 讀取：路徑最新一頁、計數、區間熱點（經 `sessions` 索引）、相關工作，在 1,000 與 20,000 筆不相干列下的 VM 步數 | 要不要補索引 | 步數不隨不相干列成長；計數隨該路徑的列數成長是預期內 |
| 8 | 寫入：`UPDATE sessions`、`UPDATE projects` 多一個條件式 INSERT 的成本；`session_adjacency` 的部分索引 | 群組與 M5 的寫入成本 | 併入 P2-3 的 trigger 成本驗收，不超過既有登記值 |
| 9 | 展開：最大專案改名（`project_path_inputs`）、狀態改變、最高度數 Session 作廢 | 片預算是否保留 | 每片持鎖 ≤ `T_unit`；`finalizeSession` p90 不超過登記值 |
| 10 | 活性與公平性（沿用）：`Σ q_i ≥ k+1`、三個啟動與 BUSY 情境 | 排程 | 沿用第一版與裁決 3.2、3.6 |

---

## 11. 紅隊每一項的處置

| 項 | 處置 | 怎麼改，或為什麼不改 |
|---|---|---|
| H1 沿用搜尋內容卻標完整 | 採納 | 登記為舊版本；版本不等就不截斷逐文件替換，期間 `pending`（2.1、2.2）；實驗 `h1keep.out` |
| H2 搜尋依賴專案名稱與根目錄 | 採納（第二案） | 第三個群組 `project_path_inputs`（2.3）；不提前在 Phase 1 加 trigger，改登記已知違規與驗收案例（2.4）；實驗 `h2fix.out` |
| M1 重建漏算必要寫入 | 採納，並擴大 | 聚合改成回填後分片計算；重量後索引先建在 2,000,000 列是 182 至 209 秒，交 U2（第 5 節） |
| M2 字典名稱刪錯與殘留 | 停止（拿掉字典） | 沒有 `path_names` 與 `ref_count`（第 3 節）；同類的 `path_stats` 另立規則與 U5（第 8 節） |
| M3 擁有者鍵沒有定案 | 採納 | 一律 `session_id`；`walk_seq` 只當尾鍵；佇列不加 `entity_seq`；不依賴 `NEW.walk_seq` |
| M4 位元組上限不限制工作量 | 採納 | 上限是兩欄合計的推導列數，`K = ⌊T_unit ÷ c_row⌋`；與裁決 2.2 的差異交 U3（第 4 節） |
| M5 有效性與現行讀者不同 | 採納 | 列描述對方，多 `neighbour_voided` 欄與一個部分索引；進行中欄位移出群組（第 6 節） |
| L1 `projectedBy` 掛在表上 | 採納 | 掛在每個 `changes` 型別上；`entityTypes` 由它算出（1.2） |
| L2 INSERT 寫群組列沒必要 | 採納 | 不寫；三個前提寫成原始碼檢查（1.2） |
| L3 字典號碼重用 | 停止（拿掉字典） | 不再有配號 |
| L4 目錄前綴的最新 N 筆 | 縮小 | 目前沒有讀者；`session_paths` 不留路徑文字索引，需要時經 `path_stats`，P2-6c 確認（3.2） |
| L5 外鍵關閉時不級聯 | 不採（不加機制） | 產品連線固定開啟外鍵（`database-open.ts:141`）；`doctor` 抽樣可發現；只在 P2-3 加一個「連線的 `foreign_keys` 為 1」的斷言 |
| L6 `search_dirty` 裡的已刪文件 | 採納 | 轉換時 `op` 依事實列是否存在決定；群組列 `op = 'input'`、回收條件 `op <> 'upsert'`（1.2、2.1） |
| L7 一筆 `oversized` 讓所有專案 `partial` | 採納 | `projection_skips` 帶 `project_id`，只影響所屬專案（4.1） |
| 退路逐讀者表 | 採納 | 第 7 節的表；檔案歷史與 recall 因不截斷而在重建期間仍有標示過的答案；兩個沒有路徑的讀者寫進 U4 |
| 逐條補充 9（轉換在 migration 交易內、`search_dirty` 表保留） | 採納 | 2.1 |
| 逐條補充 1、4（搬進 P2-3 要保留集中模式） | 採納 | P2-3 的種子排程固定含集中模式 |

**盤點變動**：C4（`json_each` 141→142 行）與 C5（38→39 檔）是 A4 k5 多一處專案判定，不碰投影設計；本檔沒有任何結論依賴這兩個數字，以現況為準。

**欄位讀者**：`git -C S/w-675 grep -nE "SELECT \*|[ (][a-z_]+\.\*" dbd482f5 -- packages/storage/src` 共 63 行。本設計動到的既有表是 `sessions`、`projects`、`session_links`（只加 trigger 內容，不加欄位）、`search_paths`、`search_chunks`、`search_dirty`（不加欄位，版本存在 `projection_state`）、`void_audit`（trigger 文字不變）。整列讀者裡沒有任何一行讀前六張表；`hotspot-repository.ts:97` 的 `SELECT * FROM recent` 是 CTE，`related-work-service.ts:79` 的外層 `SELECT *` 包的是點名欄位的子查詢；`query/session-parts.ts:24` 的 `SELECT v.*` 讀 `void_audit`，本設計不替它加欄位。新欄位（`session_paths` 全表、`session_adjacency.neighbour_voided`、`projection_skips.project_id`）都在新表上，現有整列讀者讀進的數量是 0。規定：新投影表的讀者一律點名欄位；同一條 grep 對新表名多出任何一行，P2-3 的原始碼檢查就失敗。

---

## 四問

- **根因**：
  - H1、H2：把「沒有髒標記」當成「等於目前規則的推導」。修在版本（內容屬於哪個版本）與依賴宣告（逐欄變異），不是補一次標髒。
  - M2、M3、L3：把配號當成純編碼，漏了生命週期。先問配號有沒有必要；量測說在真實規模沒有，就整個拿掉，不是替它補規則。
  - M1：隨機寫入大索引與逐列維護聚合。修在寫入順序（排序器建索引）與聚合的計算時機。
  - M4：上限的單位不是工作量。改成列數，由持鎖預算算出。
  - M5：投影存了結論（兩端都有效），而讀者要的結論不只一種。改存輸入。
  - 第 8 節：衍生自投影列的聚合，在投影列被別人刪掉後算不回來。
- **同類**：
  - 依賴專案欄位的推導：`git -C S/w-675 grep -nE 'normalizePath|projectContext|root_path' dbd482f5 -- packages/storage/src/search-repository.ts packages/storage/src/related-work-service.ts`。只有搜尋沒有 trigger；同類延伸到 `session_paths` 的查詢端與 `path_stats` 的計數（2.3 末）。
  - 經 `onDifference` 或計數維護的衍生資料：`path_stats`（第 8 節）；字典的 `ref_count` 已拿掉。計畫 3.7 是唯一一張這樣的表，`grep -n "onDifference" S/redesign/phase-2-plan.md`。
  - 整列讀者：上一節的 grep 與逐表核對。
  - 關聯讀者：五個呼叫者都追到 `accept`（第 6 節）。
  - 會讓 INSERT 不寫群組列失效的寫法：`defer_foreign_keys`、REPLACE，grep 為 0 行（1.2）。
  - 沒有逐一追 `record_refs` 的來源欄位（P2-5 步驟 1 的盤點）。
- **公式／演算法**：`可沿用 ⇔ stored_version = code_version ∧ Declared`；`NeedsExpand ⇔ 群組列被涵蓋`；`entityTypes(p) = { t | p ∈ projectedBy(t) }`；`b_D(d) ≈ 192 + 293d`、`b_H ≈ 333`；`K = ⌊T_unit ÷ c_row⌋`、`K ≥ 800`；`onDifference 生效 ⇔ ready ∨ 追平 ∨ (聚合 ∧ key_hash < 游標)`；`partial ⇔ ∃ 略過列的 project_id ∈ 範圍`；`Answer(q)` 與 `Req`。已知演算法：雜湊索引加核對（有損索引）、外部排序建索引、雙指標合併、keyset 走訪、帶游標的線上回填。
- **測試**：沒有動任何 repo 測試、腳本或產品檔。要新增的案例與會變紅的錯版：
  - 專案改名、改根目錄後搜尋增量等於重建（錯版：沒有群組；`h2fix.out` 最後一行）。
  - 欄位清單改變後舊文件可查且期間不標完整（錯版：登記成程式版本；`h1keep.out` 第一行）。
  - 雜湊換成 3 位元的測試接縫下，查詢與聚合等於真值（錯版：不核對文字、以雜湊分組；`collide.out`）。
  - 推導 K 與 K+1 列；改名紀錄單獨超過上限（錯版：只數 `changed_files_json`）。
  - 聚合階段中，游標兩側各永久刪除一個 Session，最後等於重建（錯版：一律扣或一律不扣）。
  - 舊版裸刪列後新版追平（錯版：`aggdel.out` 第一行）。
  - A 連到已作廢的 B，五個讀者各自的答案（錯版：兩端有效才有列）。
  - 逐欄變異對整個 registry。

## 主張分級

- ［實測］三種表形在 19,200 列、1,000,000 列、2,000,000 列的位元組／列、回填時間、建索引時間、聚合時間、查詢與刪除時間、WAL。`$N S/adv2/shape.mjs …`，輸出 `S/adv2/shape-small30.out`、`shape-small.out`、`shape-{D,H}-{first,deferred}-{1m,2m}.out`。合成資料、只插入已算好的列，是下界；機器有其他驗收在跑。
- ［實測］聚合一次算完與 16、64、256 片的時間、最長一片、結果相同。`$N S/adv2/agg2.mjs`，`agg2.out`。
- ［實測］單一 Session 推導 800 至 20,000 列的持鎖。`$N S/adv2/cap2.mjs`，`cap2.out`。
- ［實測］搜尋升級三種做法與不截斷的適用界線（玩具模型）。`$N S/adv2/h1keep.mjs`。
- ［實測］H2 的 trigger 修法：產品的 12 個搜尋 trigger 原文加一個新 trigger，五種寫入與一個錯版。`$N S/adv2/h2fix.mjs S/w-675`。路徑剝除是 `normalizePath` 的簡化版。
- ［實測］雜湊必然相撞時查詢仍等於真值、以雜湊分組會錯。`$N S/adv2/collide.mjs`。
- ［實測］舊版裸刪列後聚合算錯。`$N S/adv2/aggdel.mjs`（玩具模型）。
- ［轉引實測］群組列與回收 10,000 種子 0 錯、INSERT 不寫 2,000 種子 0 錯、`NEW.walk_seq` 為 NULL、同 id 再匯入的孤兒列（紅隊 `S/rt-p2-design/*.out`）；X→Y→X（乙 `walk-hole.out`）；活性三情境（甲 `x4.out`、乙 `liveness.out`）。本輪沒有重跑。
- ［讀碼］`normalizePath` 的剝除規則與搜尋索引時讀 `name, root_path`；migration 20、45、60；五個關聯讀者的 `accept`；`MAX_STORED_CHANGED_FILES_JSON_BYTES` 的註解（一次 finalize 最多 800 條路徑、merge 無總量上限）；`rebuildIndex` 是截斷後全部標髒；整列讀者 63 行。
- ［前例］PostgreSQL `REINDEX CONCURRENTLY` 的步驟、PostgreSQL 雜湊索引文件、`nbtutils.c` 的錯誤提示。本輪以 `curl` 讀到原文（見前例搜尋紀錄）。
- ［推論］
  - L 的正式重建時間（原型不含解析與其他投影）。
  - `completed_at` 存整數能通過時間契約審查。
  - 計數讀取改讀列之後的成本可接受。
  - `search` 不截斷重建在 FTS5 上的實際時間與每批持鎖。
  - 建索引中被殺會乾淨回滾。
  - 轉換若在同一個 migration 交易內，中斷會整批回滾。
  - 第 6 節的部分索引能讓四個讀者都只讀到回傳的列（未跑查詢計畫）。
- 關於第三方工具行為的主張：`CREATE INDEX` 的持鎖時間與 WAL 大小是本輪實測；「`CREATE INDEX` 期間另一連線寫入全部 BUSY」轉引裁決的小探針，沒有重跑。

待實作者驗證：
1. 真實 DDL、正式推導路徑下第 10 節的每一項。
2. 執行期建立與移除索引之後，schema 閘門、`NAMED_READ_INDEXES` 的檢查、其他連線已準備好的語句是否照常（採 U2(a) 才需要）。
3. FTS5 在逐批替換下的段合併成本（現行註解說逐文件交錯會超線性成長，所以必須維持「一批的刪除全部先於插入」）。
4. `sessions` 的整數時間換算與 `compareSqlText` 排序在非 ASCII 路徑下與擁有者索引的順序一致（沿用裁決第二份第四節的案例）。
5. 第 6 節兩個讀取的 `EXPLAIN QUERY PLAN` 只有索引範圍、沒有過濾項。

## 反例嘗試

| 機制 | 試了什麼 | 結果 |
|---|---|---|
| 沿用搜尋內容 | 文字只在新欄位的舊文件 | 登記成程式版本：0 筆且標完整。登記成舊版本：期間 `pending`，做完 1 筆 |
| 不截斷重建 | 轉換時丟掉 `search_dirty`；用在還原之後 | 兩者都不等於重建。所以轉換必須帶佇列列，還原等情況仍截斷 |
| `project_path_inputs` | 只改 `updated_at`、寫入相同值、改名、改根目錄、改回原名 | 前兩者標髒 0，後三者都等於重建；拿掉 trigger 就不等 |
| 雜湊索引 | 雜湊只有 8 個值 | 查詢 0 錯，走訪的列約為回傳的 16 倍；以雜湊分組會把 120 條路徑併成 8 組，所以聚合禁止用雜湊分組 |
| 「字典一定比較小」 | 不同路徑占 37% 與 57% | 301 對 333、356 對 332 位元組／列；交叉點約 48% |
| 「拿掉字典 L 也過得了 20%」 | 2,000,000 列 | 28–29%，過不了；照實列為 U1 的代價 |
| 「保留字典就能守住 20%」 | 擁有者鍵改回 `session_id` 後重量 | 單表 17–18%，加其他表守不住 |
| 索引先建 | 2,000,000 列 | 182 與 209 秒；單批持鎖到 1.3 至 1.8 秒 |
| 一次 `GROUP BY` | 2,000,000 列 | 7.2 至 7.4 秒的單一交易，超過前景等待；所以分片 |
| 聚合分片 | 16、64、256 片 | 三種都與一次算完相同；片越多總時間越長（4.3、6.0、7.2 秒） |
| 列數上限 | 800、2,000、5,000、20,000 列 | 69 至 642 毫秒；每列成本隨列數下降，所以用小 K 的成本反推是保守的 |
| 舊版依鍵刪列 | 新版之後套用 `delete` | 聚合多算，已刪路徑的文字留著；改成不動列 |
| 兩端有效才有列 | A 連到已作廢的 B | 連結頁會少一筆；改存對方的作廢旗標 |
| INSERT 不寫群組列 | 延後外鍵、REPLACE | 產品裡 grep 為 0 行；紅隊 2,000 種子 0 錯；寫成原始碼檢查 |
| H2 的 A 案 | recall 的 `pathMatchStrength("web/src/a.ts", "src/a.ts")` | 是後綴相符而不是完全相符，排名會變；所以 A 案要改每個讀者（讀碼推演，未執行） |

## 前例搜尋紀錄

既有的 `research-prior-art-gaps.md`、`research-p2-inventory.md` 與兩份 advice 已涵蓋 Salsa／rustc、DBSP、pg_ivm、RBU、Differential Dataflow、Litestream、Pebble、SQLite trigger 與 `data_version`、Parquet 字典編碼，本輪不重查。只為第 1 題與第 4 題各補一至兩個，都讀到原文：

- 查詢：PostgreSQL REINDEX CONCURRENTLY 舊索引在重建期間如何繼續服務｜領域：資料庫官方文件｜`curl https://raw.githubusercontent.com/postgres/postgres/master/doc/src/sgml/ref/reindex.sgml`（391–430 行的六個步驟）
- 查詢：SQLite FTS5 rebuild 命令｜領域：資料庫官方文件｜`curl https://www.sqlite.org/fts5.html` 讀得到全文，但沒有找到直接說明重建期間能否查詢的句子，不列為前例
- 查詢：PostgreSQL hash index stores only hash value, lossy｜領域：資料庫官方文件｜`curl https://raw.githubusercontent.com/postgres/postgres/master/doc/src/sgml/hash.sgml`（15–42 行）
- 查詢：long text value index “MD5 hash of the value”｜領域：資料庫原始碼｜`curl https://raw.githubusercontent.com/postgres/postgres/master/src/backend/access/nbtree/nbtutils.c`（913–915 行的提示）

## 與前例的差異

- **PostgreSQL `REINDEX CONCURRENTLY`**
  - 原文的做法：先加一個暫時的新索引定義，建好後補上建置期間新增的列，再把名稱與有效旗標換過去，舊索引最後才停寫、移除；整個期間舊索引照常服務。
  - 借的：舊內容在新內容完成前繼續回答，完成時才切換。
  - 不同：它保留兩份完整索引，靠目錄旗標原子切換，讀者永遠看到一份完整的。本案只有一份 FTS 表，逐文件就地替換，期間是新舊混合，所以必須標 `pending`，而它不必。
  - 不照搬兩份並存：FTS 內容是資料庫裡最大的衍生資料，兩份並存會讓檔案在升級時短暫加倍，而且要一套表名切換。本案的不變式由自己的事實推出：每一列舊內容不是有事實列（會被列舉到），就是有佇列列，所以就地替換會收斂到新規則的重建結果（`h1keep.out`）。
- **PostgreSQL 雜湊索引與 B-tree 對長值的提示**
  - 原文：雜湊索引只存 4 位元組的雜湊值，不存欄位值，所以對 UUID、URL 這類較長的資料可以比 B-tree 小很多，而且掃描一律是有損的；B-tree 對過長的值提示改用值的 MD5 雜湊建函式索引。
  - 借的：索引只放雜湊、回到列上核對。
  - 不同：SQLite 沒有雜湊索引；本案把雜湊放在一般 B-tree 的第一個鍵欄，後面接（完成時間，`walk_seq`），所以同一個索引同時給出「這條路徑」與「最新在前」的順序，PostgreSQL 的雜湊索引不支援排序。雜湊取 48 位元而不是 32：2,000,000 列下 32 位元的相撞對數期望約 466，48 位元約 0.007。
  - 不照搬「不允許唯一性檢查」：列的身分仍由文字的唯一索引（`session_id`, `path_exact`）保證，雜湊只用來找。
- **字典編碼（甲引用的 Parquet）**：分析型字典寫一次不再改；本案的字典要跟著刪除與重新匯入增減，成本全在生命週期。量測顯示好處只在高度重複時出現，所以不用。
- **RBU**（裁決已引用）：借「依 B-tree 鍵序寫入」。本案的對應做法是回填後用排序器建索引；不用 RBU 本身（不能在 WAL 下執行、不觸發 trigger）。裁決的預設是索引先建，本檔的量測是裁決自己要求的對照，結論交 U2，不自行改預設。
- **Salsa／rustc**（盤點與甲乙已引用）：借「只有真的依賴的輸入改變才重算」。不同：本案是推式的，擁有者會在任意時刻被自己的佇列列重新推導，所以輸入要記成事件（群組列），不能比值。
- **線上回填的游標規則**（F1／線上 schema 變更的常見做法，本輪沒有讀原文，標［推論］，不列為前例）：5.2 的「游標之前才套用差分」由本案自己的不變式推出：聚合片是路徑雜湊的函數，游標之前的片已經含當時的列，之後的片還會重算。

## 參考資料對照

| 必讀 | 用在哪 |
|---|---|
| `p2-design-merged.md` | 全部改寫；六點一致項保留 1、2、3、5、6，第 4 點（字典）拿掉；五個分歧重裁其中兩個（冷重建、升級當下的搜尋） |
| `rt-p2-design.md` | 第 11 節逐項處置；實驗腳本與輸出轉引 |
| `advice-p2-design-a.md` | 擁有者規則、`Req` 套到舊路徑、WAL 上界式、活性實驗；V3 表形被本輪重量後取代 |
| `advice-p2-design-b.md` | 群組列的正確性論證、`void_audit`、三段重建、六個計數、掃描真值；字典的代價清單 (a)–(e) 是本輪重新衡量的起點 |
| `research-p2-inventory.md` | 差距 1、2（退路矛盾）、未定案六題；C3、C4、C5、C13 的現況 |
| `research-prior-art-gaps.md` | G 類（Salsa、DBSP、pg_ivm）的定位；本輪不重查 |
| `brief-principles.md` | 四問、式子優先、主張附指令 |
| WI：`S/wi-q/s-p2d.out`、`k-p2d.out` | 搜尋索引由 trigger 標髒、查詢前重建；schema 45 把全部文件標髒重建（H1 的先例）；related-work 的 trigger 改成只在輸入真的改變時觸發（H2 修法的先例）；`project.updatedAt` 隨任何寫入改變（群組要比值的理由） |

`ruling-p2-0-supplement.md` 逐項：

| 項 | 狀態 |
|---|---|
| 第一份 2.1 增量等於重建 | 已覆蓋（設計 1.1；紅隊 `sim.out`） |
| 2.2 大型集合切片 | 未覆蓋：本案以上限取代切片，交 U3 |
| 2.3 只有實際依賴的輸入改變才重啟、關聯持有列 | 已覆蓋（設計 1.2；乙 `walk-hole.out`） |
| 2.4 成本計入讀取 | 已覆蓋（設計 4.1 的零差分欄；`cap2.out`） |
| 三 檢查點與 `B_min` | 已覆蓋（設計 1.3） |
| 四 取鎖活性 | 已覆蓋（設計 1.3；甲 `x4.out`、乙 `liveness.out`）；兩個真實行程待 P2-10 |
| 五 Worker 放置 | 不適用（P2-10 決定；本檔只提供 `T_unit` 與單位上限） |
| 六 影子等價與六個計數 | 已覆蓋（設計第 6、7 節；寫進 P2-11） |
| 七 空間與冷重建提前量 | 已覆蓋（第 3、5 節的原型量測；正式量測在第 10 節） |
| 第二份 二 冷重建預設索引先建 | 未覆蓋：量測顯示預設做不到 60 秒，交 U2 |
| 第二份 三 `W_batch` 四項、無效候選 | 已覆蓋（設計 4.1、第 6 節的部分索引） |
| 第二份 四 `compareSqlText` | 已覆蓋（設計 3.2 的擁有者索引順序）；非 ASCII 案例待 P2-3 |
| 第二份 五 背景資源界線 | 已覆蓋（設計 5.2 分片、5.3 的 WAL 與持鎖）；總 RSS 待 P2-10 |
| 第二份 六 單一權威來源 | 已覆蓋（設計 1.2 的 `projectedBy`、索引宣告集中） |
| 第三份 驗證時機 | 已覆蓋（第 10 節只列 P2-0 的初步量測，完整門檻留 Phase 2 收尾） |

`ruling-external-prior-art-659.md` 逐項：

| 項 | 狀態 |
|---|---|
| Phase 1 的 2.1 檢查點不越過未完成、2.2 回條對應提交 | 不適用（Phase 1 出口批次已分派）；2.1 的原則對 `build_cursor` 與聚合游標已覆蓋（設計 5.2） |
| 3.1 多來源影響同一衍生結果 | 已覆蓋（設計 1.1 擁有者唯一；紅隊 `sim.mjs` 集中模式 0 錯；P2-3 保留集中模式） |
| 3.2 有效候選與去重先於上限 | 已覆蓋（設計第 6 節、3.2 的相關工作部分索引；測試是計畫 3.10 的 Same instant 與 Query scope，待 P2-5A） |
| 3.3 投影失敗不得當完成 | 已覆蓋（設計 1.1 的 current 定義、2.2 的 `pending`、1.3 的排程；`h1keep.out`） |
| 4 來源刪除與衍生知識一致 | 未覆蓋：`record_refs` 的來源刪除在 P2-5，`knowledge_trust` 與 `page_freshness` 在 Phase 3；本檔只給同類的 `path_stats` 規則（第 8 節） |
| 5.1、5.2 匯入的關聯集合與子列合併 | 不適用（Phase 4） |
| 5.3 冪等重送含衍生副作用 | 已覆蓋與本檔相關的一點：寫入相同值不產生群組列（`h2fix.out` 第二行）；其餘不適用（Phase 4） |
| 確認既有規則：beads#8782 新舊行程共存 | 已覆蓋（設計第 8 節、U5；schema 閘門沿用） |
| beads#7666 索引計畫與 VM 步數門檻 | 已覆蓋（第 10 節第 7 項） |
| beads#5737、#8881、graphiti#2020 | 不適用 |
| 追加：Worker 生命週期 | 不適用（未選 Worker） |
| 追加：持久化分批任務的崩潰恢復 | 已覆蓋（設計 5.3 的 `build_cursor` 同交易提交與階段順序）；真實殺行程待 P2-10 4.1 |

## 沒做完的

- 所有時間都是原型：只插入已算好的列，沒有 JSON 解析、路徑正規化、`record_refs`、`session_adjacency`、搜尋。L 的正式數字要等第 10 節。
- 沒有量 `search` 不截斷重建在真實 FTS5 上的時間；`h1keep.mjs` 是玩具模型。
- 第 6 節的索引形狀沒有跑查詢計畫；計數讀取改讀列的成本沒有量。
- 聚合分片只量了 1,000,000 列；2,000,000 列只量了一次算完。
- 沒有用兩個真實行程驗 U5 的情境；`aggdel.mjs` 是單一連線的模型。
- 沒有讀 `research-p2-inventory.md` 第 3 至 8 節的每一列，只用了差距清單、未定案六題與可重算清單。
- 環境：機器全程有其他驗收在跑，毫秒數偏慢且有雜訊；背景工作完成時 agent proxy 回報一次對不相干網站的連線被拒，與本任務的指令無關。
