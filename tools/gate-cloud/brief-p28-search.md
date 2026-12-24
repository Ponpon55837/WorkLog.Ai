# 紅隊兼原型：搜尋索引改走投影框架的規格（#659，P2-8）

輪次：p28-search 設計紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審下面這份規格，還沒有產品程式）

共用狀態：無（索引只由投影框架已審過的片寫入；這裡審的是推導規則、FTS 的差異寫入與讀者的答案）

基準：8d706656869b0518478f35faa0e769795968a72f
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-projector-r5（投影框架在 packages/storage/src/projector/，變更佇列在 migration 76）。
素材：claude/p26-readers 807d0db37e9fef9f267121a97cc60dec94721d8c（docs/experiments/p26-readers：讀者三態與試追的原型、歷史產生器）、claude/p24-session-paths 6208fba3f39332a1e9bb3bc220ea7eb58fcc06a3（投影原型的做法）。

## 目的
實作前把規格的洞找完。做法：用真的框架與真的 schema 在實驗資料夾寫出 `search` 投影的原型（表名加前綴，不進產品清單），另外獨立寫真值（直接從事實表算，不共用推導程式），用隨機歷史比對，並和產品現行的搜尋比答案。原型之後給實作者參考。

## 主會話的裁定（優先於下面規格）
- `search_chunks` 用 `id INTEGER PRIMARY KEY`（一般 rowid 表），不用 WITHOUT ROWID。框架合約「擁有者欄都在主鍵裡」放寬成「主鍵決定擁有者」：id = walk_seq·2^W + i，walk_seq 決定擁有者。請專門找反例：walk_seq 會不會變、會不會在兩個擁有者之間重用（永久刪除後重建、匯入、還原、遮蔽、合併同一筆）；同一片裡甲放掉、乙拿到同一個 id 時會怎樣；片會不會永久卡住。
- W 還沒定：量 W = 10、12、13 的 FTS 大小與寫入時間（FTS5 的 rowid 差值是變長整數，推測 12 和 10 幾乎一樣大）。一樣大就取大的。
- 單一文件超過 2^W 個區塊時，規格寫「整筆不收、標 oversized」；今天是找得到的。請評估「只收前 2^W 塊並標 oversized」是不是更簡單也更正確。
- 升版一律清空重建，不做新舊混合；重建期間回空清單加 pending/rebuilding。
- 讀者三態與試追沿用 p26 的定案：讀取在交易外試追一次（零等待、有上限、不開始重建）；落後一律 pending。

## 規格（要打破的主張）
下面提到的「M1、M2、M3」是規格原稿的編號，以上面的裁定為準。

### 式子

```
投影        search = (name 'search', version 1, entityTypes {session, knowledge, project_path_inputs})
擁有者      (doc_type, doc_id) ∈ {session, knowledge} × id
derive(e)   = { search_chunks: C(e), search_paths: P(e) }；e 不存在、或 Session 已作廢 ⟹ 兩者皆 ∅
C(e)        = [ (id = seq(e)·2^W + i, doc_type, doc_id, project_id, field, heading, content, weight, doc_date, content_hash)
                | 第 i 個 tokenize(content) ≠ ∅ 的區塊，照 SEARCH_FIELDS 的順序 ]
seq(e)      = 該列的 walk_seq（sessions、knowledge 都有；同一個計數器，跨表不重複）
界線        seq(e) < 2^(53−W) ∧ 區塊數 ≤ 2^W；否則 rows = ∅、skips = {oversized}
P(e)        = { (doc_type, doc_id, path) ↦ (project_id, basename, weight = 同路徑取最大, doc_date) }
enumerate   先 sessions 依 walk_seq、再 knowledge 依 walk_seq；位置 = 'S:<整數>' 或 'K:<整數>'
expand(project_path_inputs p) = p 的 sessions 依 walk_seq、再 p 的 knowledge 依 walk_seq
onDifference(search_chunks, 移除 R, 新增 A)：依 id 由小到大，每個 id 先刪後插
              刪 = DELETE FROM search_fts WHERE rowid = id        （contentless_delete，不需要舊內容）
              插 = INSERT INTO search_fts (rowid, tokens) VALUES (id, tokenize(content).join(' '))
              結尾 resetLastInsertRowid
onDifference(search_paths, R, A)（8.3 c1 起）：A 的每條可索引路徑 INSERT OR IGNORE 各段尾；
              R 的每條路徑查一次 (project_id, path) 還有沒有列，沒有才刪它的段尾
FTS = 函式   search_fts 的列 = { (c.id, tokens(c.content)) | c ∈ search_chunks }，統計 = 從這個集合重灌的統計
欄位完整    文字欄(descriptor 的 sessions、work_events、raw_snapshots、knowledge、knowledge_pages) = 已索引 ⊎ 不索引（各附原因）
升版        版本不同 ⟹ 框架的 重設 ⟹ 清空 tables ∪ aggregates ⟹ 走訪；期間 可讀 = false
答案        可讀 = false ⟹ 不執行任何讀 search_* 的敘述，回空加 pending/rebuilding（或 newer_version）
            落後 ⟹ 回資料加 pending/behind；列出的每筆在同一快照以事實核對（存在 ∧ 未作廢 ∧ project_id 相符）
排序        分數 DESC, 日期 DESC, doc_type, doc_id（最後兩鍵是新的；答案成為事實的函式）
三字元索引  做 ⟺ 無命中查詢在目標規模的時間超過互動上限 ∧ 索引位元組 + 其他投影 ≤ 20%；兩個條件今天都不成立
```

### 2. 投影定義

| 項目 | 內容 |
|---|---|
| 名稱、版本 | `search`，1（#527 是 2，段尾表是 3） |
| entityTypes | `session`、`knowledge`、`project_path_inputs`（現行對照表已經有這三種；不必改 migration 76 的對照表） |
| tables | `search_chunks`、`search_paths` |
| aggregates | `search_fts`；8.3 c1 起加 `search_path_tails` |
| sourceKeys | `session`、`knowledge` 都是 `[{ type: 'doc_type', id: 'doc_id' }]`；`project_path_inputs` 沒有（只走 expand） |
| derive | 今天的 `loadSession`、`loadKnowledge` 原樣搬過來，回傳列而不寫入；JSON 在 JS 解析（今天已經是）；先看 `octet_length` |
| enumerate、expand | 見式子；一次一個擁有者，位置只有整數與固定前綴 |
| 聚合 | FTS：`onDifference` 逐 id 先刪後插。段尾：存在性規則，冪等 |

DDL（編號 migration，表名不變，讀者的欄名不變）：

```
search_chunks(id INTEGER NOT NULL, doc_type, doc_id, project_id, field, heading, content, weight, doc_date, content_hash,
              PRIMARY KEY (id, doc_type, doc_id)) WITHOUT ROWID
  idx_search_chunks_doc(doc_type, doc_id)、idx_search_chunks_raw_content_hash（原樣）
search_paths(doc_type, doc_id, path, project_id, basename, weight, doc_date,
             PRIMARY KEY (doc_type, doc_id, path)) WITHOUT ROWID
  idx_search_paths_basename（原樣，等 P2-6 的讀者離開才刪）；idx_search_paths_doc 不再需要（主鍵前綴）
search_fts：原樣（contentless、contentless_delete = 1、同一個 tokenizer）
```

FTS 在各情境的行為：

| 情境 | 發生什麼 | FTS 的刪除要不要舊內容 |
|---|---|---|
| 變更片 | 一個擁有者：區塊表照差異寫，`onDifference` 拿到移除與新增的列，逐 id 先刪後插 | 不要（依 rowid） |
| 重建、升版 | 框架重設：`DELETE FROM search_chunks`、`search_paths`、`search_fts`（實測後統計記錄歸零），再走訪；rowid 遞增寫入 | 不要 |
| 永久刪除 | `applyDeletions` 在同一個交易跑同一條規則，derive 給 ∅，區塊、路徑、FTS、段尾一起走 | 不要 |
| 還原、遮蔽 | `clearDerived` 清 `DERIVED_TABLES`（加入四張表）；之後照「沒有狀態列 = 待建」 | 不要 |
| 專案改名、改根目錄 | 佇列的 `input` 列 ⟹ walk ⟹ expand 該專案的文件逐一重算；只有路徑列會變，FTS 不動 | — |

寫入順序的成本（今天的註解「先全刪再全插」要解的問題）：一次一個擁有者、原位重寫，若擁有者的 rowid 順序是亂的，FTS5 每個擁有者多一次落盤。實測每筆文件：遞增順序 0.3 ms，亂序 0.9 ms，只變一塊 0.10–0.15 ms，今天的做法 0.33–0.38 ms。兩個規模每筆成本相同，所以是線性、常數 3 倍，不是舊註解說的超線性。大量寫入的三個來源（重建、匯入、專案改名）都是遞增順序。所以不需要「一片內先全刪再全插」的特例。

**需要特例嗎：不需要。** 可能被當成特例的三件事與它們的事實：

| 看起來像特例 | 造成它的事實 | 處理 |
|---|---|---|
| FTS 表不能進 `tables` | 虛擬表沒有主鍵、讀不回 token | 它本來就是區塊表的函式，放 `aggregates`，`onDifference` 寫。這是合約已有的位置 |
| FTS 需要一個整數 rowid | FTS5 的限制 | 用事實列既有的整數 `walk_seq` 算，不配號。代價是 M1 的空間 |
| FTS 寫入後 `last_insert_rowid` 是影子表的 rowid | node:sqlite 的 `.run()` 會讀它，超過 2^53 就丟 `RangeError`（實測 exp.mjs 第一版就丟了） | `onDifference` 結尾呼叫既有的 `resetLastInsertRowid`；框架不改。這個錯不是 SQLite 的錯，丟在 `onDifference` 會讓整片永遠退回，必測 |


### 3. 換軌

- **一個 migration**（編號接在當時最新的後面）：`DROP` 12 個 `trg_search_*`、`search_dirty`、舊的 `search_chunks`、`search_paths`、`search_fts`；建新的三張。不回填、不寫 `projection_state`：沒有狀態列就是待建。v2 第 63 行的 `SEARCH_LEGACY_VERSION` 作廢（舊列的鍵與 rowid 都不能沿用，保留它們沒有東西可省）。
- **舊表與舊觸發器同一個提交刪**，不留影子期：兩套同時寫就是任務書說的並行機制。計畫 872 行「舊表留到第五階段」對搜尋不適用。
- **1.7.36 還開著同一個檔**：
  - 寫：schema 版本變了，舊行程的寫入被既有的寫入閘門擋下（`DATABASE_SCHEMA_CHANGED`），掃動停止。
  - 讀：舊行程的 `syncIndexForRead` 第一句是 `SELECT 1 FROM search_dirty`，表不在了，會丟 SQL 錯誤，搜尋失敗而不是回舊答案。這是刻意的：留著 `search_dirty` 會讓舊行程拿新規則切的索引配舊規則的查詢，看起來正常但會漏。寫進發行說明「更新後請關掉舊版」（處置文件已定）。讀碼推論，實作時用兩個建置的測試（G5c）確認是錯誤不是靜默。
- **之後的升版**：改切詞規則、欄位、權重 ⟹ `version` 加一，附一個編號 migration（可以是空的）。新程式的第一片重設並走訪；重建期間照「可讀 = false」。新舊程式並存同上。
- **切詞指紋測試**：對一組固定字串的 `tokenize` 輸出、`SEARCH_FIELDS` 與權重表取雜湊，和 `(version, 雜湊)` 的釘住值比對；改了規則沒升版就紅。

### 4. 讀者在三態下的答案

讀前一律「交易外試追一次 → 讀交易內一句狀態 → 讀」（read-gate.ts，P2-6 c0 的兩支函式，不另做）。

| 讀者 | 目前 | 落後 | 不可讀（重建中、版本較新） | 游標 |
|---|---|---|---|---|
| `recall`（MCP `work_recall`、`work_search`；context-recall-service 637、739） | 照今天 | 資料加 `pending/behind` | `hits: []`、`confidence` 不得解讀成「沒有前例」：回應帶 `pending/rebuilding` | 無游標 |
| `getContext` 的召回段與推測路徑知識（1319、1550） | 照今天 | 合入 `pending/behind` | 不回召回段與路徑知識，整體 completeness 合入 pending | 無 |
| Knowledge 搜尋（knowledge-search-service 108；REST、MCP、網頁） | 照今天 | 資料加 pending | 空頁加 pending | 續頁時回原游標（`nextCursor`） |
| 報告、熱點提示、檔案歷史的讀前同步（store.ts 1025、1597、1646、2267；file-history-service 232） | — | — | — | 這些是 P2-6 的讀者，讀前同步在它們各自的提交刪掉，和 `search` 無關 |

- 落後時的事實核對：`toHit` 今天已經回頭讀 `sessions`、`knowledge` 的標題，讀不到就丟掉。要補的只有 Session 的 `voided_at IS NULL` 與 `project_id` 相符（今天靠索引裡沒有作廢的列，落後時索引可能還有）。
- 完整度：`完整 ⟺ 目前 ∧ 範圍內沒有略過列`，和其他投影同一句。既有的 `scanCompleteness`（appliesTo、超長路徑）照舊合併。

### 5. 和今天答案的差異

| 差異 | 類別 | 告訴使用者 |
|---|---|---|
| 同分同日期的先後改成 `(doc_type, doc_id)` | 登記成預期差異（path-ranking 處置 M1 已定） | 否 |
| 專案改名、改根目錄後路徑列跟著改（今天要等文件下次被寫才改） | 修正；已知違規「搜尋增量 ≠ 重建」撤除 | 否 |
| 已漂移的檔案排名回到內容該有的值 | 修正（#673） | 發行說明一句 |
| 讀取不再無上限同步：大量匯入後第一次讀可能是 `pending/behind`，不是卡住 | 行為改變 | 畫面「更新中」 |
| 重建期間回空加「整理中」 | 行為改變（使用者已定） | 畫面「整理中」 |
| #527：只在驗證缺口出現的詞現在找得到，`matchedIn` 多一個值 | 登記成新找到，附 issue | 發行說明 |
| 永久刪除專案的回傳數字少了 `dirty`（`deleteProjectDocuments` 的四個計數） | 回應欄位減少 | 見入口對照表 |
| 舊版程式開著同一個檔時搜尋報錯 | 限制 | 發行說明 |
| 原始重複區塊的「第一份」判定 | 無差異：排序鍵的 `id` 在同一文件內就是區塊順序 | 否 |

### 8. 必測與錯版

| 測試 | 會變紅的錯版 |
|---|---|
| 隨機歷史（增、改、作廢、取消作廢、搬專案、專案改名、永久刪除、匯入）後，三張表與 FTS = 重建；FTS 比 `averages` 記錄、`fts5vocab`、固定查詢的 bm25 | `onDifference` 漏刪、漏插；derive 漏讀某個輸入 |
| 兩個 Node 上：FTS 刪除後接框架的 `.run()` 不丟錯 | 拿掉 `resetLastInsertRowid` |
| 欄位完整：descriptor 的文字欄 = 已索引 ⊎ 不索引 | 加一個文字欄沒登記 |
| 切詞指紋 | 改規則沒升版 |
| 永久刪除、遮蔽後用合成標記字串掃四張表與 FTS 影子表，找不到 | 漏清任一張；`DERIVED_TABLES` 少一張 |
| 三態：沒有狀態列、版本較低、版本較高、有 `''` walk ⟹ 不執行讀 `search_*` 的敘述（敘述計數）並回 pending | 重建中回殘缺結果；版本較高當成目前 |
| 落後：佇列有一筆未套用的作廢 ⟹ 該 Session 不列出、回應 pending | 落後仍報完整；不核對事實 |
| 寫完馬上讀是完整的；別的連線握寫鎖時讀取不等待 | 試追會等鎖；試追開始重建 |
| 兩個建置開同一個檔：新版升版後舊版寫不進去，舊版搜尋是錯誤不是舊答案（G5c） | 留著 `search_dirty` |
| 區塊數 = 2^W 與 2^W + 1；`walk_seq` 上限 | 超量時 rowid 撞到下一筆文件 |
| 同一 Session 兩個檔案正規化後同路徑 | 主鍵衝突讓整片失敗 |
| 已漂移夾具（若造得出）升級後統計 = 重灌 | migration 沒有重建 FTS 表 |
| 等價：`recall`、`relatedWork`、`knowledge.search.compact` 在 W、S、M 只有登記的差異 | 任何未登記差異 |
| `pnpm test:retrieval-quality`：hit@5、MRR 不低於基準 | — |

---

### 入口對照表

寫入端（8.1b 之後只剩框架寫 `search_*`）：

| 入口 | 基準位置 | 今天 | 之後 |
|---|---|---|---|
| 事實寫入 | 12 個 `trg_search_*` | 寫 `search_dirty` | 刪；佇列觸發器已在 migration 76 |
| 讀前同步 | store.ts 926 一帶的五處、search-repository 524、563 | `syncIndexForRead` | 試追 |
| 匯入 | store.ts 1140 | 匯入後 `syncIndex` | 刪；掃動追平 |
| 永久刪除 Session | session-deletion-service.ts 174 | `syncIndex` | `applyDeletions`（已接） |
| 永久刪除專案 | project-deletion-service.ts 560 | `deleteProjectDocuments` 回四個計數 | `applyDeletions`；計數在刪之前數，`dirty` 拿掉 |
| 遮蔽 | database-redaction.ts 987–1054 | 逐筆刪再標髒再同步 | `clearDerived` |
| 還原 | 還原流程 | 重建索引 | `clearDerived` |
| `db:maintain` | database-maintenance.ts 196 | `rebuildIndex` | `rebuildProjections` |
| 升級的重排 | schema-migrations.ts 719 | `reindexSessions` | 刪 |
| bench | upgrade-scale 367、370、768；read-paths 1854 | 直接呼叫 | 改呼叫投影的重建 |

讀取端（欄位讀者；沒有任何 `SELECT *` 讀這三張表）：

| 讀者 | 讀的欄 | 走的索引 |
|---|---|---|
| `scoredChunksSql`（recall、rankKnowledge、同義詞） | `search_fts` MATCH、bm25；chunks 的 id、doc_type、doc_id、project_id、field、heading、weight、doc_date、content_hash | FTS → 區塊主鍵前綴（今天是 rowid）；`idx_search_chunks_raw_content_hash` |
| `scoreTerms`、`termMembership` | `COUNT(*)` 區塊、每詞 FTS 命中數與 rowid | `idx_search_chunks_doc`；FTS |
| `toHit` | `content` 依 id，或依 (doc_type, doc_id, field) | 主鍵前綴；`idx_search_chunks_doc` |
| `scorePaths` | paths 的 doc_type、doc_id、project_id、path、weight、doc_date、basename | 今天 `idx_search_paths_doc` 或整表；之後主鍵；8.3 c2 改段尾表 |
| `knowledgeForWeightedPaths`（778 行） | basename、path、doc 欄 | `idx_search_paths_basename`；8.3 c2 改段尾表 |
| file-history-service 139、hotspot-repository 57、164 | `search_paths` | basename 與 doc 索引；P2-6 搬走。**8.1b 若早於 P2-6c，hotspot 57 行的 `idx_search_paths_doc` 要改成主鍵** |

回應欄位增減的讀者：`RecallField` 多 `verificationGaps`（core/index.ts 3716、3737、4606；MCP 的 `matchedIn`；網頁的命中來源顯示）；專案永久刪除回應的搜尋計數少 `dirty`（實作者 `git grep searchCounts` 列出 REST、桌面與網頁的讀者）；所有搜尋回應多 `pending`（型別已由 P2-6 c0 定）。

### 給實作者的邊界清單

1. 8.1b 之後，除了 `projector/` 與投影定義，任何檔案不得寫 `search_chunks`、`search_paths`、`search_fts`、`search_path_tails`；用一個原始碼掃描測試擋（只掃這四個表名的 `INSERT`、`UPDATE`、`DELETE`）。
2. `onDifference` 對 FTS 的每一句都用 `runFtsWrite`，結尾 `resetLastInsertRowid`；在兩個 Node 上各有一個「拿掉就紅」的測試。
3. derive 不得丟 SQLite 以外的錯給框架以外的地方；JSON 一律 JS 解析，先看 `octet_length`（上限照 P2-4 的規則）。
4. Session 作廢 ⟹ derive 給 ∅（今天的 `voided_at IS NULL`）；取消作廢會經過 `session` 佇列列重算。
5. `walk_seq` 為 NULL 的瞬間不存在於提交後的快照（戳記觸發器同一句完成）；derive 遇到 NULL 當成 `derive_failed` 而不是 0。
6. 路徑列先合併重複再回傳；路徑超過 4,096 位元組或 64 段仍留在 `search_paths`，只是不進段尾。
7. `enumerate` 的位置字串只有固定前綴與整數；兩段（Session、Knowledge）之間換前綴，不要用 UNION 排序。
8. `DERIVED_TABLES` 加四張表；它的涵蓋測試會擋漏加。`search_fts` 的影子表不加（清虛擬表本身即可）。
9. hotspot-repository 57 行與 `scorePaths` 的 `throughIndex("idx_search_paths_doc")` 要一起改，否則 migration 後敘述準備失敗。
10. 讀者的形狀固定：試追在交易外，狀態與全部讀取在同一個 `runReadTransaction`；`recall` 今天沒有包讀交易，要包。
11. 不可讀時 MCP 的文字要讓 Agent 知道是「索引整理中，稍後再查」，不是「沒有相關紀錄」。
12. 不做的事：三字元索引、兩代索引、新舊混合、`keepRowsOnVersionBump`、一片內跨擁有者排序、#582 的索引、#638（另開在報告讀者）、doctor 檢查 SQLite 版本。
13. 四問：根因是「搜尋自己有一套髒標與版本」而不是個別漏洞；同類已找（`git grep -nE "search_(chunks|paths|fts|dirty)" -- packages/storage/src`，寫入者 10 處、讀者 6 處，見入口對照表）；規則都寫成式子；沒有為過關動測試（本輪不改任何測試）。

## 必做
1. 原型照規格寫。凡是規格沒講清楚、要自己猜的地方，逐條列出你的猜法：那就是規格的洞。
2. 隨機歷史至少三萬步，走產品自己的寫入入口（finalize、更正、作廢、還原、Knowledge 建立與修改、永久刪除 Session 與專案、匯入、專案改名與改根目錄、遮蔽），隨機讓投影停在目前、落後、重建中、版本較高、有略過，再比：目前時三張表與 FTS = 重建（FTS 比 averages 記錄、fts5vocab、固定查詢的 bm25）；回報完整 ⟹ 答案等於真值。
3. 和產品現行搜尋比：同一份資料、同一批查詢（中文、日文、英文、路徑、版本號、錯誤訊息），召回、Knowledge 搜尋、相關工作的命中集合、分數、順序；每個差異要在「差異」表裡，不在表裡的就是發現。
4. FTS：兩個 Node（24.24.0、26.15.1）上，刪除與插入之後框架的 `.run()` 不丟錯；拿掉 `resetLastInsertRowid` 會紅；片中途失敗整筆退回後 FTS 與區塊表仍一致；行程被殺後重開仍一致。
5. 永久刪除與遮蔽：用合成標記字串掃四張表與 FTS 的影子表，找不到（含尚未合併的 segment；若影子表的刪除是延後的，說明內容留多久、怎麼清）。
6. 成本：1,000 與 20,000 筆的整份重建、追平一筆、5,000 筆匯入後的追平、讀取步數與時間，和產品現行同一份資料對照（這是要給使用者看的數字，變慢也照列）。
7. 換軌：一個檔從現行 schema 升上來後的第一次開啟與第一次搜尋；兩個建置同時開同一個檔。
8. 規格的每個錯版實際改壞，確認會變紅。改壞的程式一律用 `timeout 120` 包起來。

## 已定案，不當成發現
三字元索引不做；#582 不進索引；#638 不屬索引；重建期間回空加「整理中」；毫秒級時間窗；同分同日期的先後改成 (doc_type, doc_id)；舊版程式開著同一個檔時搜尋報錯。

## 必讀清單
packages/storage/src/projector/ 全部；packages/storage/src/search-repository.ts、sqlite-fts.ts；search 相關的 migration 與觸發器；context-recall-service.ts、knowledge-search-service.ts 的搜尋呼叫；database-redaction.ts、project-deletion-service.ts、session-deletion-service.ts 的搜尋部分；素材分支的 README。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例；SQLite FTS5 官方文件（www.sqlite.org）可以查證行為。
已覆蓋（projector、projector-concurrency 測試、壓力測試）：增量 = 重建、重建中斷、版本並存；缺：真的搜尋資料下的推導、FTS 差異寫入、讀者每一種狀態的答案（本檔全部）。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 100 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔；只推 `docs/experiments/p28-search/` 到自己的分支 `claude/p28-search`（不推別的分支、不開 PR）、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。原型、真值與歷史產生器放進那個資料夾，附 README（指令、SHA、限制）；commit 訊息不寫模型名稱。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 p28 搜尋規格」：第一行「H <n> M <n> L <n>」與結論（規格可以實作／改哪一條後可以實作／停止並改設計）；每個發現的主張、位置、重現指令、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
