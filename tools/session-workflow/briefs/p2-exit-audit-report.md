# 第二階段出口稽核報告

H 3 M 8 L 3。**結論：第二階段還沒完成。** 投影框架、路徑投影和搜尋投影站得住；相關工作、圖譜路徑、壓測決策和空間裁決還沒收尾。

設計結論：H 0 M 2（M3 空間裁決、M7 規格與實作不一致）

- **基準**：`bcc984cc531a984489a4285c71802f27f8e44fd8`，Node 26.15.1，Linux 4 核，合成資料。
- **沒有推送**：沒有開 PR、留言或派子代理，錯版只在暫存副本。
- **一個意外**：平行建置失敗留下 `.work-intelligence-build-in-progress`，是我造成的，已刪除並重建成功。

## 還沒完成

「提交」是估計數。

| # | 缺什麼與證據 | 要做什麼 | 提交 | 使用者看得到 | 動登記值 |
|---|---|---|---|---|---|
| **H1** | 20 筆第二階段超標仍在；`removedIn: 2` 的讀取上限還有 5 個。`graph-builder.ts:97,203`、`graph-path-search.ts:438,684` 仍讀 `changed_files_json`（P2-6d／6e 沒做） | 逐項修掉，或經審查改列後面階段 | 6–10 | 會（圖譜、搜尋更完整） | 會 |
| **H2** | 相關工作沒進投影框架。`related-work-service.ts:143-184` 在讀取時，用一個交易重建整個專案的待處理列。實測 4,000 筆：專案改名後全部要重建；別的連線握著寫入鎖時，讀取等 5,010 ms 後丟出 `database is locked` | 改讀 `session_paths`，移除 `related_work_paths`／`related_work_dirty`，補「整理中」狀態 | 2–4（含 migration） | 會 | 會 |
| **H3** | P2-10 沒做。`sweep.ts:29` 註明 g0、τ、N 是暫定值。沒有事件迴圈延遲、持鎖時間、對照組，也沒有原執行緒或 worker 的決定依據 | 補量測與對照組，推導常數並登記 | 3–5 | 不會 | 可能 |
| **M1** | `projections-changed` 在程式、測試、文件都是 0 處。只有熱點兩個 store 每 2 秒重試；沒找到瀏覽器端到端測「整理中變完成」 | 實作訊號，或裁定改用輪詢並改驗收條文 | 1–2 | 會 | 不會 |
| **M2** | 上限登錄表沒綁 `CURRENT_PHASE`。改成 3 後相關測試仍全綠，5 個過期上限沒人擋 | 測試加上 `phaseEnded(removedIn)` | 1 | 不會 | 不會 |
| **M3** | 使用者裁決投影合計不超過資料庫 20%（留言 7950659841）。只算路徑投影兩張表，S 級 28.1%、M 級 24.8%。裁決以真實規模為準，我沒找到真實規模的量測 | 量真實規模，再縮索引或重新裁決 | 1–3 | 不會 | 不會 |
| **M4** | 重建量測是空的：`session-paths.bench.mjs` 在 S、M 都印 `slices: 0`、5–6 ms，因為資料產生器已先追平（`synthetic-scale.mjs:733`）。裁決要求的「記錄基準防止變慢」不成立 | 量測前先重設投影，並加非零檢查與基準 | 1 | 不會 | 會（新增） |
| **M5** | 壓力測試對框架錯版不敏感：4 個錯版只紅 1 個（見下表） | 加入刪除、超過一片的積壓、鎖釋放後靜止三種負載 | 1–2 | 不會 | 不會 |
| **M6** | #572、#592、#567 在這個基準上還沒符合驗收（見 issue 表） | 併入第十批；#567 補段落標記 | 2–4 | 會 | 可能 |
| **M7** | #659 主文還寫著已取消的 `record_refs`、`session_adjacency`；也寫「讀取不追進度」，實作卻會先試追一次（`read-gate.ts:50`）。後者我找不到決定紀錄 | 更新主文，補一則決定 | 0 | 不會 | 不會 |
| **M8** | 影子比對沒有紀錄：找不到應比較數、完成數、相符數、未解決差異 | 補一次比對，或裁定以「等於重建」測試取代 | 1 | 不會 | 不會 |
| **L1** | `doctor` 只報狀態（`doctor-core.ts:813`），沒有主文說的唯讀抽樣核對 | 實作或刪掉該句 | 1 | 會（小） | 不會 |
| **L2** | 相關工作缺還原、匯入、更正的測試 | 隨 H2 補 | 併入 H2 | 不會 | 不會 |
| **L3** | 公平性測試沒測「每片實際完成量少於上限」，也沒把分批建置混進公式 | 補一個案例 | 1 | 不會 | 不會 |

## 逐條主張表

| 主文主張 | 結論 | 證據 |
|---|---|---|
| 變更佇列、投影狀態、框架 | 做了 | `projector/projector.ts`；投影測試 15 檔 257 項通過 |
| 增量等於重建 | 做了（路徑、搜尋） | `session-paths-history`、`search-projection`、`projection-lifecycle` |
| `session_paths` | 做了 | `projector/session-paths.ts` |
| 搜尋改由框架驅動，移除 `search_dirty` | 做了 | `projector/search.ts`、`schema-migrations.ts:297` |
| 相關工作改由框架驅動，移除 `related_work_dirty` | **沒做** | H2 |
| 檔案歷史、熱點改讀投影 | 做了 | `file-history-service.ts:263`、`hotspot-repository.ts:226` |
| 圖譜連線與路徑搜尋改讀投影 | **沒做** | H1 |
| 作廢影響預覽改讀投影 | 改了做法：直接讀來源 | 留言 8038860210；`void-impact.test.ts` |
| `record_refs`、`session_adjacency` | 改了做法：取消 | 只在留言 8038860210，主文沒改 |
| 路徑段尾表 | 改了做法：換索引（約 0.24 秒；加表約 0.05 秒但資料庫大 33%） | 只在留言 8051054022 |
| 移除候選預算與空白頁 | 改了做法，條文沒更新 | 它依賴已取消的 `session_adjacency` |
| 只從事實推導，不看 `op` | 做了 | P→Q→R 測試 |
| 每行程一個推進者、零等待取鎖、低頻檢查 | 做了 | `start-api.ts:189`、`index-main.ts:67`、`projection-sweep-wiring` |
| 讀取只回報、不追進度 | 改了做法 | M7 |
| `projections-changed` | **沒做** | M1 |
| 佇列回收；停用的投影不擋 | 做了，但「停用」指沒有狀態列；狀態列仍在就會擋 | R1–R8；留言 7516859930、8023477810 |
| 種子化排程 | 做了 | `seeded histories` |
| 壓測推導間隔與放置 | **沒做** | H3 |
| 200 萬列重建 60 秒 | 改了做法：使用者取消 60 秒，改為記錄基準 | 留言 7950659841；基準不成立（M4） |
| P2-0 驗收：日期範圍加深頁游標 | 未驗證 | 沒有單獨核對 |
| P2-0 驗收：佇列列數等於現存實體數 | 做了 | 回收與種子化測試 |
| P2-0 驗收：寫入者離開後追平，Web 變為完成 | **做了一半** | 後端有測試，Web 沒有 |

**`CURRENT_PHASE=3` 實跑**：
- S、M 兩級剛好 20 個 FAIL，沒有第 21 個。
- 分布：
  - `sessions.list (query)` 2、`graph (first page)` 1、`graph (path search)` 2
  - `fileHistory` hot／cold 各 2、`hotspots` 全期 1／日期 2
  - `recall` 2、`relatedWork` 2、finalize 相關待辦 2、其 Session 檔案 2
- `read-budget-known-growth.json` 第二階段是 0 筆。
- 相關測試 65、79、36 項全綠，所以只有規模量測會擋。
- 兩條收尾分支在 GitHub 上不存在，無法核對它們的範圍。請派工方確認 `sessions.list (query)`、`graph (first page)` 和 finalize 的 4 筆有人認領。

**`removedIn: 2` 的五個上限**：`relatedWork.postings`、`search.weightedReferences`、`search.weightedPaths`、`graph.pathSearch.scan`、`graph.pathDerived`。

## 10 張 issue 結論表

「走過」指啟動真的 API 與 MCP，用合成資料操作一次。

| Issue | 走過的結果 | 結論 |
|---|---|---|
| #658 | 每頁 3 筆翻完 8 筆，不重複、不遺漏 | 可以關。沒找到獨立提交。M 級仍讀約 1,009 列，推測來自全專案 Knowledge 掃描（該級約 1,001 筆），登記項要另外處理 |
| #637 | 熱點 7 筆，分頁正好 7 筆；作廢、廣泛變更、別專案都排除 | 可以關（首版只做檔案） |
| #592 | 兩種大小寫各查各的 | **還差**：601 字元的路徑存得進去、查不回來，上限仍是 500（`file-history.ts:7`）。`a\..\b` 另開小卡 |
| #572 | 看得到改名前的檔名 | **還差**：照舊名查，後來重建的同名檔案也混進來，沒有時間界線 |
| #616 | 55 筆較新關聯後仍找到舊的中繼；中繼作廢後不再經過它 | 可以關。「預算用盡」只由測試涵蓋（148 項通過） |
| #571 | 作廢前列出引用它的報告 | 可以關。知識頁部分只由測試涵蓋 |
| #567 | 作廢後，報告列出該來源與原因 | **還差**：沒標出受影響的段落，留言也寫完成後才關 |
| #527 | 搜尋與召回都命中，並標明是未驗證範圍 | 可以關 |
| #638 | 前後兩個事件各找到 1 筆 | 可以關 |
| #582 | 只在正文的詞找得到頁面與段落 | 可以關。鍵盤與跳轉沒有實跑瀏覽器 |

「可以關」指程式符合驗收；依留言，實際關閉在合進 `main` 之後。

## 壓力測試對照表

| 要求 | 狀態 |
|---|---|
| 資料前綴、不超前、聚合正確 | 有斷言 |
| 停止寫入後 30 秒內追平、等於重建 | 有斷言 |
| 行程被強制結束後正確 | 有斷言 |
| 前景寫入 BUSY 比率 | 有斷言（不超過 5 次或 2%，取大者） |
| 負載中推進量、停止時待處理數 | 有量，不斷言 |
| Checkpoint | 有量次數與頁數，沒量時間 |
| 推進者的取鎖嘗試、成功、連續 BUSY | 沒有（忙碌被吞掉） |
| 單一語句時間、含 COMMIT 的持鎖時間 | 沒有 |
| 事件迴圈延遲、請求延遲、前景寫入 p95 | 沒有 |
| 最舊等待、安靜專案進展 | 沒有 |
| 提交到可見、Web 變為完成的時間 | 沒有 |
| 沒有投影推進的對照組 | 沒有 |

短負載實跑（10 秒，種子 425544669），摘錄：

```
writer ops=208 busy=0 otherErrors=0 | sweeper busy=0
projection advancedDuringLoad=1338 pendingAtStop=6
snapshots count=7 verified=7
Test Files 1 passed (1)  Tests 1 passed (1)  Duration 18.55s
```

| 錯版 | 投影測試（96 項） | 壓力測試（6–8 秒） |
|---|---|---|
| 停用的投影擋住回收 | 紅 13 | **綠** |
| 中斷後不接續 | 紅 10 | 紅 |
| 落後卻回報完成 | 紅 45 | 沒跑 |
| 檢查點越過未完成 | 紅 3 | **綠** |
| 取不到鎖就忘記 | 紅 4 | **綠** |
| 改用 UTF-16 排序 | 紅 1 | 沒跑 |

壓力測試的綠燈只代表短負載沒抓到，45 秒預設負載未驗證。

## 投影 × 操作表

| 投影 | 作廢 | 還原 | 更正 | 匯入 | 永久刪除 |
|---|---|---|---|---|---|
| `session_paths`、`path_stats` | 有 | 有 | 有 | 有 | 有 |
| `search_chunks`、`search_paths`、`search_fts` | 有 | 有 | 有 | 有（`projection-lifecycle`；隨機歷史不含匯入） | 有 |
| `related_work_paths` | 只由查詢條件排除 | **缺** | 只有專案改名 | **缺** | 有 |

### 使用者先前列的驗收

| 項目 | 結論 |
|---|---|
| 兩個來源增減、批次中途改變、逐筆／分批／重建成員與欄位相等 | 已覆蓋（`seeded histories`、`build: a group input changed…`） |
| 多行程交錯 | 已覆蓋（`projector-concurrency`） |
| TopK、大量無效歷史、接續正確 | 部分：`hotspot-sessions`「go on past a page that is all left out」；整個投影層的通用測試缺 |
| 失敗不算完成、最後一筆失敗後背景追上 | 已覆蓋（`projector-sweep` 強制結束與積壓測試） |
| 檢查點不越過未完成、落後不算完成 | 已覆蓋（錯版確認會紅） |
| 刪來源後另一來源仍支持 | 已覆蓋（`path_stats` 同時刻兩筆最新） |
| 差分游標、修改後重算 | 已覆蓋（框架測試）；「無效候選計入工作量」沒找到專屬測試，缺 |
| 公平性 2·⌈(k+1)/B⌉ | 部分（L3） |
| 對方回滾、自己的提交、無前景讀寫 | 已覆蓋（`projector-sweep` 三個案例） |
| 執行緒或 worker 的量測依據 | 缺（H3） |
| 影子比對未解決為 0 | 缺（M8） |
| 表大小與 L 級重建 | 門檻有裁決；實測 S 28.1%、M 24.8%；L 級只有留言記的搜尋約 5 分半；最終裁決缺 |
| 程式與 SQLite 文字順序 | 補充字元已覆蓋（`key order`）；大小寫、NFC／NFD、複合鍵沒有逐項確認 |
| `localeCompare`／預設排序是否參與合併 | 投影合併沒有用到，用的是 `compareSqlText`；其餘多為顯示排序，未逐一證明 |

## 四問

1. **根因？** H1、H2 是同一個：路徑投影建好了，但相關工作與圖譜兩個讀者沒搬過去。M2、M4、M5 的共同根因是檢查會綠，卻沒確認自己真的量到東西。
2. **同類找過？** 有，命令與命中見「同類」。
3. **能改成公式嗎？** 可以。
   - 出口條件：`{登記項 | phase < CURRENT_PHASE} = ∅ ∧ {上限 | removedIn < CURRENT_PHASE} = ∅`。
   - 邊界：空集合通過；有一筆即失敗；全部過期時全列出；筆數再多也只掃一次清單。
   - 重建量測另加 `slices ≥ 1`。
4. **有改測試讓它過嗎？** 沒有，測試一行都沒動。

## 規則層級

- **數學**：投影等於 f(事實)、檢查點是已完整處理的最大前綴，都已採用。
- **已知演算法**：排序雙指標合併、keyset 分頁，已採用。
- **程式**：g0、τ、N 只能靠量測，因為它們取決於硬體與負載。目前連量測都沒有，所以是 H3。
- 沒有更高的層級可替代「讀者搬到投影」，這是待完成的實作。

## 同類

```
git grep -nE "related_work_(paths|dirty)" -- 'packages/*/src'    # 讀寫都在 related-work-service.ts，屬 H2
git grep -n "changed_files_json" -- packages/storage/src         # 28 檔；圖譜與相關工作屬第二階段，其餘未逐一裁定
git grep -c "projections-changed"                                # 0，屬 M1
git grep -n "phaseEnded" -- packages tests                       # 沒有上限登錄表，屬 M2
git grep -nE "localeCompare\(|\.sort\(\)" -- packages/storage/src # 投影目錄 0 處
```

## 主張分級

- **實跑確認**：20 筆 FAIL、六個錯版、H2 的鎖錯誤、空間比例、空的重建量測、issue 表中的走查結果。
- **讀程式確認**：H1 的讀者、`projections-changed` 不存在、暫定常數。
- **推論**：#658 剩餘列數來自 Knowledge 掃描；提交數估計。
- **引用留言，未重現**：L 級搜尋約 5 分半、路徑段尾表數字。

## 反例嘗試

- 以為 `CURRENT_PHASE=3` 會有第 21 個失敗：沒有。
- 以為上限登錄表會跟著變紅：沒有，成為 M2。
- 以為別人寫入時相關工作仍可讀：不行，成為 H2。
- 以為壓力測試能抓到框架錯版：4 個只抓到 1 個，成為 M5。
- 以為 #658 會因登記項而不能關：分頁行為正確，推翻。

## 與前例的差異

- [Marten 的討論](https://github.com/JasperFx/marten/discussions/4953)提到非同步投影可能越過尚未提交的事件。這裡的序號在 SQLite 單一寫入交易內產生，沒有同樣的空隙。
- [Oskar Dudycz 的重建做法](https://event-driven.io/en/rebuilding_event_driven_read_models)是追近後再切換讀者。這裡是重建期間回「整理中」，不同時保留兩份。
- [GoldenGate 的心跳表](https://docs.oracle.com/en/database/goldengate/core/26/coredoc/monitor-monitor-lag.html)以時間戳量延遲。這裡只有待處理筆數，沒有時間，對應 H3。

## 前例搜尋紀錄

- 查詢：SQLite WAL multiple processes BEGIN IMMEDIATE SQLITE_BUSY starvation background writer busy_timeout fairness｜領域：資料庫鎖與並行（沒找到直接談公平性的來源）
- 查詢：incremental view maintenance projection checkpoint rebuild catch-up event sourcing asynchronous projection stale read detection｜領域：事件溯源與投影
- 查詢：measuring replication lag heartbeat monitoring oldest unprocessed change consumer lag freshness SLO｜領域：資料複寫與可觀測性

## 未查

- L 級規模、L 級重建時間與空間；真實規模資料。
- macOS、Windows；瀏覽器端到端測試；45 秒預設壓力負載。
- schema 46 升級後的投影是否等於全新匯入：沒找到專屬測試，未驗證。
- 新舊版本互相匯出匯入；完整測試套件。
- 搜尋投影佔資料庫的比例。

```inv
基準：bcc984cc531a984489a4285c71802f27f8e44fd8
git grep -nE "removedIn: 2" -- packages/storage/src/query/window-registry.ts
git grep -nE "related_work_(paths|dirty)" -- packages/storage/src/related-work-service.ts
git grep -n "changed_files_json" -- packages/storage/src/graph-builder.ts packages/storage/src/graph-path-search.ts
git grep -c "projections-changed"
git grep -n "provisional" -- packages/storage/src/projector/sweep.ts
git grep -n "MAX_PATH_LENGTH = 500" -- packages/schema/src/file-history.ts
git grep -n "phaseEnded" -- packages tests
git grep -n "projectionSettler" -- packages/storage/bench/lib/synthetic-scale.mjs
```
