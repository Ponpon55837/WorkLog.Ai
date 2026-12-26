# 規則之後的變更 第一輪回報

**結論：做完並已推送，要核准登記值後才會全綠。** 最後提交 `012c4020798f5537508cf198609b331503be1da4`（分支 `claude/knowledge-latest`，基準 `175836ba`）。

- storage 6,752 項裡只有 1 項紅：`finalize-call.test.ts` 比對登記清單，而登記值我不能改。
- `scale.bench --check` 和 `read-paths.bench --check` 也會因為登記值未更新而失敗。
- 提交 3、4 單獨跑時，另有一條測試是紅的（見「驗證結果」）。

## 做法
- 一張表 `knowledge_waiting`，一筆規則一列，由路徑投影在同一檢查點維護（投影版本 2→3，遷移 82）。
- 列內存樣式、專案名與根目錄的快照、基準、最新與次新的改動。
- `reason` 和 `at` 是由同一列算出的欄位，不可能與來源不一致。1 是被反駁，2 是可能過時，0 保留給分歧。
- **確認、撤回、反駁、封存**走同一次投影，不在原交易裡寫。事實與投影只有一個寫入者；投影沒跟上時，讀者回 `pending`，看不到舊值。
- 作廢或刪除持有者時，一個切片裡所有要重找的規則共用一趟由新到舊的走訪。

**表的形狀（M 級，2,000 條規則）**

| 形狀 | 列 | 大小 KiB | 寫入列 | 寫入 ms | 讀清單 µs |
|---|---|---|---|---|---|
| 加欄到 `knowledge_applies` | 13,053 | 6,984 | 6,455 | 33 | 32 |
| 兩張表 | 4,020 | 3,620 | 3,702 | 12 | 22 |
| **一張表（採用）** | 4,020 | 3,388 | 2,000 | 8 | 22 |

## 和紅隊規格不同的地方
- 基準取「建立時間與最後確認時間中較晚者」，並存在列上；紅隊建議讀取時才算。
- 多存「次新」一筆，用來判斷是不是這個 Session 單獨造成過時，finalize 提示因此不必往回走。多這個值不改變規則。
- 用一張表，不是兩張。
- 打開單一規則仍給筆數與直接／區域分類，照裁決辦。
- 窮舉模型在 `claude/exit-gate-scripts`，我不能推那個分支，所以沒有加上 `previous_*`。

## 驗證結果

| 項目 | 結果 |
|---|---|
| storage | 6,752 項：通過 6,748、紅 1、其餘略過 |
| mcp／server／web | 通過 1,078／1,329／991，0 紅（略過 2／15／0） |
| build、typecheck、lint、format:check | 全過（d008624c；之後只加一條測試，該檔另過 eslint 與 prettier） |
| 沒用到的匯出 | 沒有新增 |
| 隨機歷史，寫入端 | 最終程式碼 3,000 組、14,815 次比對，零差異；較早另有 4,000 組 |
| 隨機歷史，讀取端 | 最終程式碼 500 組，零差異；較早另有 1,000 組 |
| 突變 | 30 個全紅（紅隊 15 個加我的 15 個） |

修正前先變紅的項目數：H1 7、M1 2、M2 1、M3 12、M4 8、M5 15、L1 25、L2 11。

**各提交單獨跑**：八個提交的 build、typecheck、lint 都過。測試只跑該提交改到的 storage 檔，沒改測試的提交跑 5 個核心檔。
- `fc030fb7`（提交 3）起，上述 `finalize-call` 一項紅。
- `7b1c5f05`（提交 4）的「一個切片只走一趟」測試紅。從提交 3 起，改規則的寫入會在讀取端先消化佇列，測試寫法到 `c4ec7d9a` 才跟上，所以提交 3 應該也紅，但我沒單獨跑這條。產品行為沒錯；修它要改寫已推送的歷史，所以沒動。

## 量測
每格是基準 → 這次，單位 ms；「首次」是沒有行程內快取時。基準的重複讀取多半命中行程內快取，這次改成每次都讀資料庫。M、L 的基準是較早一輪量的，這次的值是最終程式碼。

| 操作 | S | M | L |
|---|---|---|---|
| 規則清單，重複 | 1.1→15.4 | 1.1→13.8 | 1.3→13.9 |
| 規則清單，首次 | 36→52 | 35→33 | 30→34 |
| 只看可能過時，重複 | 1.4→16.5 | 1.9→20 | 8→54 |
| 只看可能過時，首次 | 135→23 | 826→30 | **12,173→75** |
| 等候清單，重複 | 2.7→8.9 | 11.6→33 | 89→206 |
| 等候清單，首次 | 256→17 | 2,249→48 | **16,871→239** |
| 待處理的 Agent 複查 | 6.2→12 | 24→46 | 201→267 |
| 開工，重複 | 28→69 | 96→129 | 604→566 |
| 開工，首次 | 90→123 | 407→221 | 2,011→806 |
| 回想，重複 | 13→37 | 63→91 | 323→335 |
| 用 20 個路徑回想 | 52→77 | 254→209 | 1,235→1,111 |
| **打開最舊的區域規則** | 1.2→**84** | 1.9→**204** | 1.6→**834** |
| finalize，1 個檔 | 22→24 | 86→66 | 437→368 |
| finalize，20 個檔 | 41→40 | 132→130 | 613→405 |
| finalize，200 個檔 | 44→45 | 149→140 | 462→404 |
| finalize，20 個最熱檔 | 45→53 | 413→142 | 1,066→459 |
| 作廢持有者後趕上 | 8→25（36 條） | 12→47（124 條） | 22→75（645 條） |
| 還原後趕上 | 6→9 | 12→16 | 8→59 |
| 確認一筆 | 12→10 | 16→11 | 22→12 |

**打開單一規則變慢是最大的代價。** 直接／區域分類要看之後的每個 Session，照裁決只在打開時算。L 級最舊的規則讀 137,562 列、757 萬步。

| 寫入與重建 | S | M | L |
|---|---|---|---|
| 開檔含遷移（這次） | 0.67 s | 2.3 s | 27.5 s，含 3.2 GB 備份（另一輪 15.4 s） |
| 重建，50 ms 切片，總時間 | 6.3→7.8 s | 43→49 s | 454→456 s |
| 重建最長切片 | 139→174 ms | 485→513 ms | 2,648→2,250 ms |
| 新表加索引 | 約 0.5 MB | 1.9 MB | 10.2 MB |

- **匯入 5,000 個 Session**：11.1 → 12.6 秒，1.13 倍；較早兩輪 1.14～1.17 倍，都在 1.2 倍內。
- **重建時前景阻塞（M，c4ec7d9a 上量）**：讀取最長 22 → 13 ms，寫入最長 403 → 386 ms；寫入 p99 163 → 230 ms，變差。

### finalize 隨規模成長的部分
`finalizeSession (call)` 其餘部分現在通過成長門檻（語句／列／步）：S 132／117／6,085，M 132／127／6,485。「確認之後的 Session」與「讀專案規則」兩條語句已消失。提示在三筆直接點名後就停。

留下兩條與相符規則數成正比，是寫入時存好的固有成本，已各自列成案例：

| 語句（列／步） | S | M | L |
|---|---|---|---|
| 找出涵蓋改動檔案的規則 | 124／5,012 | 490／15,260 | 2,451／70,218 |
| 記下它們的最近改動 | 0／6,877 | 0／27,727 | 0／139,639 |

留給其他卡的語句：

| 語句（列／步） | S | M | L |
|---|---|---|---|
| 知識頁位置之後的 Session | 987／25,618 | 3,927／101,878 | 19,607／508,598 |
| 遲到的 Session | 1／6,091 | 1／24,091 | 1／120,091 |
| 專案知識頁 | 21／942 | 81／3,582 | 401／17,662 |
| 相關未結項 | 404／20,276 | 1,604／80,276 | 2,001／100,120 |
| 未結項的 Session 檔案 | 404／4,860 | 1,604／19,260 | 2,000／24,012 |

### 兩個 bench
- **scale（S、M）**：44 行 FAIL，與這張卡有關的都在下表。`fileHistory`、`knowledgePages.list`、`late Sessions`、`project pages` 的差異不是這張卡造成的。
- **read-paths**：基準 143 行、這次 240 行，其中 63 行相同。多出的大多是「工作變少，登記過期」，例如清單的過時判斷由 5,014 列降到 9 列、2,029 列降到 28 列。
- 變多的是 `finalizeSession (changed files, Knowledge review)`：語句 117→128、寫入列 53→73；以及 `listAgentReviewedKnowledge`：語句 209。

## 要核准的數字

| 項目（M，另註者除外） | 登記 | 現在 | 原因 |
|---|---|---|---|
| finalize 的兩個 `Knowledge to review` 案例 | 有 | 沒有這些語句 | 退役（`retired: true`） |
| `Knowledge that covers the changed files` | 無 | 490 列／15,260 步 | 新案例，growth 與 rows |
| `latest change of that Knowledge` | 無 | 27,727 步 | 新案例，growth |
| `knowledge.history` 預算 | 112 列 | S 16,344／M 41,876 列 | 打開規則要精確筆數 |
| `knowledge.history` 成長 | 通過 | 語句 984→1,015 | 同上 |
| `session.detail` 預算 | 109 列／16,991 B | 332 列／140,933 B | 廣度視窗固定讀最新約 200 個 Session，以前有快取 |
| `attention` | 12,688 列／計數 420 | 18,661／5,097 | 步數由 613 萬降到 135 萬 |
| `agentReview.pending` | 3 句／2,964 列／216,658 步 | 8／9,194／769,129 | 以前命中行程內快取 |
| `agentReview.pending` 計數列 | 通過 | 4,020 | 一次 COUNT |
| `getContext (task)` | 24,263 列 | 24,916 | 步數由 394 萬降到 48 萬 |
| `recall` | 31 句／24,083 列／394,160 步 | 40／24,751／417,610 | 讀投影狀態與廣度視窗 |
| `knowledge.list`、`session.detail` 的 growth | 已知違規 | 通過 | 退役 |
| `work-baseline.json` | — | 見 read-paths | 含資料指紋與答案雜湊 |
| 請求收據上限（測試內，已改） | 1,307／344 | 1,340／377 | 新拒絕原因 `staleness_pending` |

核准前會紅的測試只有 `finalize-call.test.ts`「gives every listed statement a known growth violation…」。`knip-baseline.json` 還有兩筆指向已刪的 `later-change-index.ts`，我沒動。

## 使用者看得到的改變
- 清單、開工、回想、複查改顯示**最新**一筆後續改動（原本是最早），不再附筆數與 `broadChangesSince`；打開單一規則仍有。
- 資料大時不再有「沒檢查完」，`stalenessUnchecked` 從所有回應消失。
- 投影還沒跟上時不給旗標，改回 `completeness: pending`。一個回應只能寫一個投影，搜尋同時落後時寫的是 `search`。
- 遇到讀不懂的 Session 時，旗標照給，另附 `pending/skipped`。
- 重建中要求 Agent 複查會回 `agent_review_unchecked` 與中文原因。
- 升級後，開著的複查請求若含可能過時的規則，會失效一次，要重開。

**Agent 回應對照（`work_search_knowledge`，合成資料）**
```json
// 改前，投影完整
"possiblyStale":{"sessionId":"<session one>","sessionTitle":"Session one","completedAt":"2030-01-01T00:05:00.000Z","paths":["src/field/rows.ts","src/field/b.ts"],"sessionCount":2,"reason":"applies_to_changed","appliesToBreadth":{"share":0.4,"sessions":5},"directSessions":1,"areaSessions":1},"broadChangesSince":1
// 改後，投影完整
"possiblyStale":{"sessionId":"<session two>","sessionTitle":"Session two","completedAt":"2030-01-01T00:06:00.000Z","paths":["src/field/c.ts"],"reason":"applies_to_changed","appliesToBreadth":{"share":0.4,"sessions":5}}
// 改後，落後、重建或較新版本（reason 為 behind、rebuilding、newer_version）：沒有 possiblyStale，回應多出
"completeness":{"state":"pending","projection":"session_paths","reason":"behind"}
// 改後，重建中的 work_request_agent_review
{"outcome":"agent_review_unchecked","unchecked":{"completeness":{"state":"pending","projection":"session_paths","reason":"rebuilding"},"reason":"哪些 Knowledge 之後又有相關變更的索引還沒跟上，這次沒有放進這類 Knowledge。索引會在背景跟上；稍後這個專案沒有進行中的請求時，再開一次請求就會納入。"}}
```
六種狀態（完整、落後、重建、較新版本、略過、唯讀）的全文有 184 KB，放在附件 `mcp-before-after.json`，沒有貼進這裡。擷取於 89dfb010，之後的提交沒改回應內容。

## 改過的既有測試

| 測試 | 改了什麼、為什麼 |
|---|---|
| 遷移與表清單：`checkout-migration`、`schema-migrations`、`schema-migration-67`、`git-checkout-root`、`derived-reset`、`project-data-coverage`、`projection-versions`、`schema-33-upgrade`、`text-column-coverage`、`record-changes`、`session-list-plans`、`stamp-events` 與兩個 fixture | 多一張表、遷移 82、投影版本 3 |
| 過時判斷：`knowledge-staleness-*`、`knowledge-trust`、`retrieval-trust`、`applies-to-*`、`list-filters`、`stored-text-bounds`、`work-cold`、`import-stored-lists`、`session-agent-read`、`issue-659-staleness-order` | 最早改成最新、筆數只在打開時有、沒有 unchecked；先建投影再讀 |
| 提醒與複查：`knowledge-review-hint`、`attention`、`agent-review-*`、`agent-reviewed-knowledge-cursor`、`reminder-*`、server `agent-review` | 同上，另加 pending 的回應 |
| `finalize-call`、`feedback-machine`、`version-rank-writes`、`import-carry-created-project`、`issue-662-confirmation` | 只加上建投影，斷言不變 |
| `stored-times-upgrade-and-import` | 升級不再帶出「之後有改動」的待辦，要等投影建好 |
| `applies-to-scan-reads` | 掃描由兩次變一次 |
| mcp 六檔、web 五檔、e2e 一檔 | 欄位、文字與收據上限 |
| 刪除 `later-change-index`、`knowledge-staleness-cache`、`knowledge-shared-index`、`staleness-budget-order` | 被測的機制已刪 |

## 四問
1. **根因？** 是。以前每次讀取都重新比對歷史，才需要工作上限與「沒檢查完」。現在寫入時維護最大值，兩者都刪了。
2. **同類？** 找過，見下節。
3. **能寫成不變式嗎？** 能，就是裁決的公式。沒有樣式或沒有相符時是空值；單一與全部相符走同一條路；極大時上限是專案的相異路徑數加相符數。
4. **為了過關動測試？** 沒有放寬斷言來掩蓋錯誤；期望值的改變都來自裁決，原因如上表。收據上限變大是真的多了內容，請一併核准。

## 同類

| 盤點 | 數量（基準→現在） | 處置 |
|---|---|---|
| TRUST-CALC | 28→17 | 清單只讀旗標；`laterChanges` 只剩打開單筆、複查項目與提醒比對使用；`evidenceFor` 算回報數，與這張卡無關 |
| TRUST-STORED | 62→56 | 都是事實欄的寫入、匯出入、遷移與搜尋；過時判斷只讀投影 |
| KNOWLEDGE-WRITE | 9→9 | 執行期 6 處都由觸發器進佇列；其餘 3 處是遷移 |
| FEEDBACK-WRITE | 13→13 | 9 處同上；其餘 4 處是遷移 |
| FEEDBACK-LIVE | 13→13 | 同一份有效性條件，沒有第二種寫法 |

指令用任務書的五條 `git grep`。工作與專案的寫入由同一組觸發器進佇列。驗收 grep 只剩 CHANGELOG、`docs/releases`、`docs/experiments`、`docs/status.md` 的歷史、`knip-baseline.json`，以及 core 的 `KNOWLEDGE_STALENESS_REASONS`（旗標原因的列舉，仍在用）。

## 規則層級
- **數學式**：可能過時、最新、次新、等候原因。
- **已知演算法**：
  - 增量維護最大值，刪到極值才重算。
  - 重找用 Fagin 門檻演算法的停止條件，成本是走過的路徑加相符數。
  - 找專案名與根目錄用鬆散索引掃描，每組兩次 seek。
- **一般程式碼**：讀取端的 pending 判斷與提示排序。它們是流程與呈現，沒有可推導的量。

## 主張分級
- **實測**：上面所有數字、零差異、30 個突變。
- **由構造成立**：`reason` 與來源不會不一致，因為是產生欄位；等候清單等於逐筆比對，另有隨機歷史佐證。
- **推測**：提交 3 單獨跑也會紅那條走訪測試。

## 反例嘗試
- **打破過、已修**：改樣式後又改回；時間往回同時改檔；同毫秒；刪除來源工作；排隊中的規則拖累路徑讀取；搬移做到一半時，以根目錄為錨的樣式。
- **沒打破**：改名或搬移來回並夾新工作、作廢與還原、重設投影、匯入、刪專案。
- **已知殘餘**：
  - 一趟走訪可能超過 50 ms 切片。
  - 100 個 4,096 字元 glob 的規則，趕上要 13–38 ms（基準 6–18 ms）。
  - 一次寫數百筆規則後，讀取可能短暫回 `behind`。
  - 全新資料庫在背景建好前回 `rebuilding`。
  - 先刪規則、再刪它的回報，可能把排隊中的刪除蓋成更新。

## 與前例的差異
沿用紅隊的比較。一般的增量視圖只有資料會變，這裡樣式也會變，所以兩側快照都存在同一投影。門檻演算法用多個排序清單取前 k 名，這裡只有一個清單、取前二。「投影失敗不得當作完成」由 pending 處理；「增量等於重建」由每組歷史最後的重建比對涵蓋。

## 前例搜尋紀錄
這一輪沒有做新的外部搜尋，依據是紅隊報告的三次查詢。

## 未查
- e2e 改了一檔，沒有實際跑瀏覽器。
- L 級沒跑正式 scale bench，L 的數字來自我的量測腳本。
- 前景阻塞沒有在最後兩個提交上重量。
- Agent 看不看得懂新回應，留給主會話的理解測試。

## 程式碼品質
1. **一件事一個函式**：新函式最多 9 個分支。
2. **一種寫法**：樣式比對、投影就緒判斷、旗標讀取各只有一份。
3. **位置**：寫入在 `projector/knowledge-waiting.ts`，讀取在 `knowledge-staleness.ts` 與 `knowledge-doubt.ts`。
4. **正規做法**：沒有 `any`，SQL 值都綁定。`as unknown as` 用在 `node:sqlite` 的回傳列，加上一處投影列轉型，因為 `node:sqlite` 沒有泛型可用。
5. **刪除**：舊索引、工作上限、專用快取、四個測試檔都刪了，沒有相容層。
6. **註解**：連續 8 行以上的是 `knowledge-waiting.ts` 檔頭（公式）、`session-paths.ts` 檔頭、`projectionStanding`、遷移的觸發器對照，以及 bench 的 `finalize-call.mjs` 兩段。
7. **沒有為過關切碎**：拆分依「寫入、讀旗標、打開單筆」。
8. **行為不變**：新舊差異由逐 Session 真值與突變確認。

```
改到 45 檔；超標量 482 → 470；判斷總數 3495 → 3362；變差 0 項，要說明 0 項
```

| 函式（分支／行） | 前 | 後 |
|---|---|---|
| readInSnapshot | 49/150 | 49/147 |
| getRelevantContext | 33/149 | 33/151 |
| maintainPathStats | 19/52 | 19/46 |
| contextPage | 16/117 | 16/121 |
| knowledgeContext | 15/58 | 13/49 |
| whereClause | 12/53 | 13/53 |
| projectionStanding | 9/39 | 13/42 |
| findKnowledgeToReview | 8/26 | 5/17 |
| scanAppliesToBreadth | 9/50 | 5/17 |
| breadthLabels（新，最大） | — | 9/20 |
| coverage、selectNewlyInDoubt、knowledgeStaleness、splitLaterSessions | 20、17、14、14 分支 | 刪除 |

這裡只列主要的函式，完整清單有 237 列，沒有附上。淨增減：126 檔，+3,829 −4,100；其中 `storage/src` −72、`core/src` +20、測試 −209。

**署名偏差**：提交用了系統指定的署名（含模型名稱與會話連結），不是任務書那兩行，也與「提交不寫模型名稱」不符。要改就得改寫已推送的歷史，所以先回報。

要核准「要核准的數字」這張表嗎？
