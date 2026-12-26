H 0 M 2 L 6

# 紅隊：路徑這組的實作（第 1 輪）

受審 `1361d5d8f`，基準 `bcc984cc5`。Node 26.15.1，在自己的複本 `S/w-rtpp` 做。M 級資料由 `generateScaleDatabase({tier:"M"})` 產生：20,020 筆工作、392,340 列 `session_paths`、155,641 列 `graph_files`。
沒有找到「標成 complete 但路徑長度或總數錯」的一般情況。例外是 L3（檔名含不成對代理字元，基準也有）與 L2（衍生表先被外力改壞）。
重現用的暫時測試沒有留在版控裡；各段寫出步驟與實際輸出。

## M1　改很多次的檔案當端點時，問的方向會決定找不找得到（基準也有；這次已有現成的數字可以修）
原因：`graph-path-search.ts` 的 `expansionSize` 對檔案一律回 1，註解卻寫「這一邊等待的節點會加入多少」。兩邊同重時先展開起點，於是被 1,000 筆以上工作修改的檔案先把整份額度讀完，另一邊只有幾筆的檔案沒有機會展開。

重現（1,101 筆工作只改 `hot.ts`，另一筆同時改 `hot.ts`、`cold.ts`；`settle` 後呼叫 `store.getGraphPath`）：
```
hot->cold  found:false  partial/work_budget examined 1000
cold->hot  found:true   2 步  complete  讀 8 列
```
另一例：`hot.ts` 對另一個專案的孤立工作，兩個方向都是 partial；孤立那邊幾筆就讀完，本來可以答「確定沒有」。

M 級合成資料：最熱的檔案各對同專案 40 個只改過 1 到 3 次的檔案：
```
1215 筆  從熱檔問 40/40 找不到，從冷檔問 16/40 找不到
1001 筆  從熱檔問 40/40 找不到，從冷檔問 17/40 找不到
780、654 筆  兩個方向都 0/40
```
答案有標 partial，不是假的「沒有關係」，所以是 M 不是 H。

最小改法：檔案的重量 = `graph_files.entries`（以主鍵查一次，O(log n)）。最短的證明不依賴選哪一邊，不必重證。原型（連同 M2 的修法）量到：hot->cold 變 2 步 complete、讀 11 列；孤立例兩個方向都 complete；M 級兩個方向變成一致（15/40 與 15/40、16/40 與 16/40），剩下的是額度內仍讀不完的。
原型下 `graph-path`、`graph-path-history`、`review-f2-shortest-path` 共 158 個測試有 1 個紅：`stays within the meter at a file 10,000 Sessions changed`。它的另一端是很小的元件，修好後會答 complete；那個測試要換成兩端都很大的資料，不是放寬期望值。

## M2　`includeDerived` 退步：兩個檔案一起改過 1,100 次，舊版答得出來，新版答找不到
重現（`a.ts`、`b.ts` 同時出現在 1,101 筆工作，`includeDerived: true`）：
```
基準  found:true  1 步  partial（graph.pathDerived）
受審  found:false 0 步  partial（graph.pathSearch，examined 1000）
```
約 600 筆時受審版是 1 步 complete。

原因：`fileCandidates` 把共同修改的邊放在整份工作清單讀完之後才送出；額度在清單中途用完，早已數到上百次的關係就被丟掉。任務問的「有沒有被當成已數完」：沒有，方向相反，是過度保守。

最小改法：「至少 3 筆」只增不減，一旦成立就永遠成立，所以在**剛好數到 3 的那一刻**送出這條邊。原型量到 1,100 筆時變成 1 步 complete。
要注意：這時的次數只是下界，理由「N 筆 Session 同時修改」不能直接印 3。只對最後路徑上的邊補數一次，或寫「至少」。原型沒有處理這一點。

## L1　一筆工作被略過，總數就永遠走慢路（答案對；速度等於回到逐筆展開）
重現：M 級複本把一筆工作的清單改成 `["","new-only.ts","x\u0000y","x\u0000y",7]`，`settle` 後量 `graphFileTotals`，7 次取中位數：

| 情況 | 產品 | 補算式 |
|---|---|---|
| S，沒有略過 | 6.6 ms | 6.3 ms |
| S，略過 1 筆／4 筆 | 103.6／116.3 ms | 4.2／10.9 ms |
| M，沒有略過 | 12.0 ms | 11.6 ms |
| M，略過 1 筆／4 筆 | 389.9／573.1 ms | 11.1／16.4 ms |

可以只補算。任務書的式子要修正兩處：被略過的工作可能仍有部分列在累計裡（`invalid_path` 只丟那個名字）；檔案數是「不同名字」，不能直接相加。令 K 是有略過、未作廢、在範圍內的工作，L(s) 是原始清單，N(s) 是它在 `session_paths` 裡 `changed` 列代表的名字（含重複）：
```
邊數   = Σ entries + Σ_{s∈K} ( |L(s)| − |N(s)| )
檔案數 = |graph_files| + | { (專案, 名) : 名 ∈ L(s), s ∈ K } \ graph_files 的鍵 |
```
前提：投影已建好而且沒有落後，只差略過。JSON 壞、JSON null、路徑無效、太大四種略過同時存在時，S 與 M 兩級都和慢路逐值相等。時間壞的略過造不出來（資料庫的觸發器拒絕），沒有實測。`derive_failed` 的工作沒有列，式子照樣成立，這點是讀碼。K 空時就是現在的快路；K 是全部時成本等於慢路。

怎麼會發生：產品寫入口拒絕空字串、`./`、`/`、U+0000；直接呼叫 `finalizeSession` 帶 2,001 個檔案會存下來並標 `oversized`，而 MCP 更新的輸入上限是 200。所以主要會來自舊資料與匯入（推論），列 L。

## L2　累計一旦不一致就不會自己恢復，而且圖譜首頁現在也會一起失敗
重現：`settle` 後 `DELETE FROM graph_files WHERE path='a.ts'`，再作廢一筆列出 `a.ts` 的工作：
```
作廢前  getGraph：檔案 3（實際 4），標 complete，沒有提示
作廢後  getGraph、getHotspots、settle 都丟 "graph_files does not hold what session_paths lost."
        deleteSession（已作廢的那筆）→ session_delete_failed
        resetProjection 後重建 → 檔案 4、邊 8，恢復
```
原因：`catchUpForRead` 只吞「現在不能寫」的錯；掃描每次都重試同一筆，不會重設（讀碼）。能恢復的是 `db:projections rebuild`。在基準做同樣的事（改刪 `path_stats` 的列）時，熱點與刪除也會壞，但 `getGraph` 正常；首頁失敗是這次新增的影響面。
隨機歷史裡沒有找到自然發生的途徑，要外力改壞或以後的程式錯誤才會到，所以列 L。

最小改法（衍生資料壞了應該重建，不是讓讀者失敗）：不變式錯誤用專用錯誤類別，`runProjectionSlice` 接到後在新的交易呼叫既有的 `resetProjection`，讀者就會得到 `rebuilding`。兩張累計表共用，不加新狀態。沒有做原型。

## L3　檔名含不成對代理字元時，路徑搜尋肯定地說節點不存在（基準也有）
重現：`finalizeSession` 帶 `["src/\ud800.ts","src/b.ts"]`，再用 `getGraph` 回傳的節點 id 去問：
```
getGraph 有節點 file:<專案>:src/\ud800.ts
getGraphPath(session, 該節點) → found:false, state:"complete"「這個範圍內找不到節點」   （實際距離 1）
```
原因：`graph_files` 的鍵用 `graphFileKey` 換寫，但 `hasFile` 直接綁原名，綁定時變成 U+FFFD；同專案另有 `src/\ufffd.ts` 時會查到那一個。`sessionsOfFile` 的 `f.value = $path` 有同樣的問題（讀碼）。
`graph-path-history.test.ts` 的 `names.filter((name) => !/\p{Surrogate}/u.test(name))` 正好排除這種名字，所以測試看不到。

最小改法：`hasFile` 用同一個 `graphFileKey`；`listed` 改在 JS 用 `parseChangedFiles` 比對；拿掉測試的排除。

## L4　「單一片段 2 到 3 秒」：現有量測程式量的不是產品會做的事
`session-paths.bench.mjs` 的註解寫「`projections rebuild` 今天每片 500 筆、沒有時間預算」，但 `maintenance.ts` 已經傳 `budgetMs: 50`，掃描也是 50。量測程式自己沒有傳，所以一片做完 500 筆。

M 級重建，磁碟檔，預設 `synchronous=FULL`（單位 ms，各跑一次）：

| 設定 | 整片 p50／最大 | 其中 COMMIT 呼叫 p50／最大 |
|---|---|---|
| 受審，預算 50 | 99／114 | 49／64 |
| 基準，預算 50 | 96／134 | 45／84 |
| 受審，沒有預算 | 576／693 | 90／141 |
| 基準，沒有預算 | 649／736 | 81／125 |
| 受審，沒有預算，`synchronous=NORMAL` | 578／656 | 96／127 |
| 受審，沒有預算，不自動檢查點 | 503／556 | 21／45 |
| 受審，沒有預算，快取 64 MB | 474／527 | 99／159 |

- 主因是一片寫太多列：沒有預算時，扣掉 COMMIT 的本體最多 603 ms。
- COMMIT 呼叫的時間大多是自動檢查點：關掉它由 90 降到 21，改 NORMAL 幾乎不變。
- 別人等多久：另開一個行程約每毫秒試一次 `BEGIN IMMEDIATE`。預算 50 時連續搶不到鎖 p50 61、最大 66 ms，比整片的 99 短，表示檢查點那段沒有擋住寫入；沒有預算時最大 670 ms。
- 這台機器的 M 級**沒有重現 2 到 3 秒**，最大 734 ms。更大的資料或更慢的磁碟會到幾秒是推論。

最小改法：量測程式改傳 `budgetMs: 50`，並改掉過時的註解。以 M 級的結果看，產品不用改，也不需要為此調 `synchronous`。

## L5　三個植入的錯版沒有測試會紅
13 個錯版，10 個紅，3 個沒紅。每個只跑相關的檔案（路徑類跑 `graph-path`、`graph-path-history`；總數類跑 `session-paths`、`graph-totals-history`、`graph-files-lifecycle`、`path-readers-snapshot`；熱點類跑 `hotspot-merge`、`path-readers-snapshot`），沒有跑全套。

| 錯版 | 結果 |
|---|---|
| A 歸零的列不刪 | 紅 11 |
| B 不成對代理字元不換鍵 | 紅 3 |
| C 只有一種寫法就不記 `stored_as` | 紅 4 |
| D 熱點「下一列」漏掉時間鍵 | 紅 2 |
| E 佇列同分時專案順序相反 | 紅 2 |
| F 有略過仍用累計 | 紅 2 |
| G 投影版本沒有升 | 紅 2 |
| **H 額度用完時丟掉已讀到的鄰居** | **沒紅**（157 個全過） |
| I 重建中仍讀索引判斷檔案在不在 | 紅 3 |
| J 永遠展開起點那邊 | 紅 4 |
| **K `projectWeight` 拿掉上限** | **沒紅**（只影響成本） |
| **L 計數變負不丟錯** | **沒紅** |
| M 每次共同修改多算一次 | 紅 4 |

補法：H 用「檔案的第 k 筆工作就是目標、額度剛好 k、後面還有候選」的案例，應答 found 且 complete。L 用 L2 的重現。K 用 `withReadProbe` 比 1,000 與 5,000 筆工作的專案步數。

## L6　候選額度沒有算進每筆工作的清單長度
每一筆候選都用 `json_each` 掃清單。1,000 筆候選、目標檔排在清單最後：每筆 200 個檔案 25 ms、65 萬步；每筆 2,000 個檔案 179 ms、605 萬步。有上界（超過 2,000 個不同路徑的工作沒有索引列），現在不用改；若 L3 改成 JS 比對，可一起處理。

## 四問
1. 是不是從根因處理：總數與熱點是（計數由同一筆差異維護；合併改成優先佇列）。路徑搜尋的檔案重量沒有（M1），共同修改的送出時機沒有（M2）。
2. 同類有沒有一起找過：
   - `grep -rn "projectionReadState(\|catchUpForRead(" packages/storage/src`：圖譜、搜尋、熱點、檔案歷史四個讀者都先追上再讀。讀路徑投影的圖譜、熱點、檔案歷史會受 L2 影響；前兩個實測，檔案歷史是讀碼。
   - `grep -rn "json_each(.*changed_files_json\|CHANGED_FILES_ARRAY_SQL" packages/storage/src`：`graph-files.ts` 的慢路兩處與 `listed` 一處（L3、L6）；`knowledge-page-progress.ts`、`session-repository.ts`、`knowledge-review-hint.ts` 不在這次改動內，沒有逐一驗 L3 的問題。
   - `grep -n "maxEntities: 500\|SLICE_UNITS" -r packages/storage/bench packages/storage/src`：沒帶時間預算的是 `session-paths.bench.mjs` 與 `settle-projections.mjs`，都不是產品程式。
3. 能不能改成公式：檔案重量 = `entries`；共同修改 = 計數第一次到 3；總數 = 累計 + 略過的差額。邊界：空與全部見 L1 的 K；單一與極大見 M1（1 筆對 1,101 筆）；熱點的 limit 0、1、50、5,000 見反例嘗試。
4. 有沒有為了過關動測試：多數改動是先把索引建好再問，或跟著遷移編號與新表調整，合理。被拿掉的：
   - `shortestPath` 的單元測試，函式已刪，合理。
   - 掃描額度與「兩個額度都用完」的案例，額度已刪，合理。
   - 「找到但不保證最短」的案例，因額度而產生的那種狀態已不存在，合理。
   - `answers a complete no-path when one side runs out while the other was cut`：它要的行為「小的那邊讀完就能確定沒有」，在熱檔超過 1,000 筆時做不到（M1）。這在基準的候選額度下也做不到，所以不是退步，但修 M1 時應以候選額度重寫一份。

## 規則層級
- 檔案重量 = `graph_files.entries`：數學式。
- 共同修改在第 3 筆成立：數學式（單調門檻）。
- 總數補算：數學式（集合差與加總）。
- 熱點合併：已知演算法（k 路合併，優先佇列）；取前 N 名本質是排序，不能化成一條式子。
- 路徑搜尋：已知演算法（雙向逐層廣度優先）；最短路沒有封閉式。
- 累計損壞就重設：一般程式碼；它處理的是不變式已經不成立的情況，沒有式子可用。

## 主張分級
- 「第一個共同節點給出最短路」：成立［讀碼推證；隨機歷史實測沒有反例］。兩邊已完整展開 a、b 層而無共同節點，則距離 > a+b。下一層的新節點深度是 a+1，另一邊持有它的深度 d ≤ b，總長 ≤ a+b+1，所以必等於 a+b+1 且 d = b。同一層誰先碰到、推論邊與記錄邊並存（同為一步）、專案節點放最後，都只影響選哪一條，不影響長度。起點等於終點回 0 步。
- 因額度而「找到但不保證最短」的情況已不存在［讀碼］；只剩索引不完整時的 pending。
- `graph_files` = 清單次數、增量等於重建［實測］：另跑 `FIRST_SEED=700000 HISTORIES=60`，`graph-totals-history`、`path-readers-snapshot`、`session-paths`、`graph-path-history` 共 46 個全過；歷史含作廢、還原、刪除、匯入、換專案、失敗片段、重設。
- 鍵不會撞［讀碼］：換寫固定是 U+0000 加四位十六進位，而含 U+0000 的名字沒有列。大小寫、NFC／NFD 各自以原樣成鍵。
- `projectWeight` 不計費不貴［實測一種形狀］：300 個專案各 300 筆，整次搜尋 11 ms。每個專案最多數 1,001 筆且只數一次。
- 熱點合併等於全部排序取前 N［實測］。
- 遷移 78 在下列情況正確［實測］：見反例嘗試。

## 反例嘗試
- 熱點（S 級）：全部專案、重複的專案、空清單、含不存在的專案 id、單一專案，各配 limit 0、1、50、5,000，共 20 組，和「全部排序取前 N」的專案與路徑次序相同。
- 遷移：77 的 M 級檔升級後，重建前總數就等於舊版（155,641 檔、421,877 邊），熱點標 `rebuilding`；新版唯讀開 78 未重建的檔，總數相同；新版唯讀開 77 而預期 78 時得到 `DATABASE_SCHEMA_CHANGED`；舊版開 78 得到 `DATABASE_SCHEMA_VERSION_TOO_NEW`。重建中途砍掉由既有的 `graph-files-lifecycle` 覆蓋，錯版 G 會讓它紅。遷移語句本身執行到一半被砍沒有另外試。
- 檔名：`a\b.ts` 與 `a/b.ts` 寫入時合成一個；`A.ts` 與 `a.ts` 是兩個；重複檔名寫入時去重。
- 既有的 6 個相關測試檔在受審提交上 207 個全過：`bash S/vt.sh S/w-rtpp tests/storage/graph-path.test.ts …`。

## 前例搜尋紀錄
- 查詢：bidirectional breadth-first search stopping condition proof｜領域：圖演算法
- 直接讀文件：SQLite WAL 的自動檢查點、遞迴查詢的佇列與 LIMIT｜領域：資料庫官方文件
- 直接讀原始碼：NetworkX 的雙向搜尋｜領域：圖函式庫

arxiv.org 與 ucl.ac.uk 在這個環境連不到，Pohl 停止條件的論文只看到搜尋摘要，沒有讀原文，不拿來當證據。

## 與前例的差異
- NetworkX 每次展開「節點數較少」的那一邊，也是整層展開、第一次相遇就停。它的鄰居都在記憶體，用節點數就夠；本案每條關係都要花額度，所以應該用關係數當重量，這就是 M1。
- NetworkX 沒有額度，不需要「還沒找到」這個答案；本案保留 partial 是對的。
- SQLite 文件提到可把檢查點移到別的執行緒或行程，避免偶爾變慢的 COMMIT。本案不照搬：實測檢查點沒有擋住別人的寫入。

## 參考資料對照
- https://www.sqlite.org/lang_with.html ：ORDER BY 決定從佇列取出的次序；LIMIT 0 不加入任何列，負數表示不限。支持熱點合併的寫法與 limit 0。
- https://www.sqlite.org/wal.html ：檢查點由讓 WAL 超過門檻的那次 COMMIT 所在執行緒執行，所以多數 COMMIT 很快、偶爾很慢。對應 L4。
- https://raw.githubusercontent.com/networkx/networkx/main/networkx/algorithms/shortest_paths/unweighted.py ：`_bidirectional_pred_succ`，整層展開、相遇即停。

## 未查
- L 級資料、慢磁碟、Windows；2 到 3 秒的原始量測條件。
- 真實資料裡有多少檔案超過 1,000 筆工作（沒有碰真實資料）。
- Git 觀察到的變更檔案能不能讓一筆工作超過 2,000 個檔案。
- M1、M2 的原型沒有跑完整測試；M2 的次數文字沒有做。
- `graph_files` 的空間（另有裁定處理）。
