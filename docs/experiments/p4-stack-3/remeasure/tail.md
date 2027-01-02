
## 4. packages/storage/bench/call-sites/repeats.json
前一稿的三條都已修掉，不必登記，也不必調高 `most`：
| 入口 | 查詢 | 前一稿 | 現在 |
|---|---|---|---|
| decideKnowledgeCandidate（Agent 審查的接受同樣修了） | 來源沒作廢 | 問兩次 | 一次 |
| getReportList | 專案清單 | 38 次 | 一次 |
| getReportList | 專案名稱 | 37 次 | 一次 |

**要登記的重問**（工作檢查）
| 入口 | 查詢 | 舊→新 | 原因 — 分類 |
|---|---|---|---|
| searchKnowledgeCompactForAgent | `project-repository.ts#ProjectRepository.readByRootPath:7d0797422e` | 沒有→多問 1 次 | 確認範圍時先用路徑、再用編號各查一次專案，這是原有的做法，`searchKnowledge` 與 `searchKnowledgeForAgent` 早已登記同一條；這次把頁面與總數放進同一個讀取交易，所以才數得到（讀碼）。每次一列、走唯一索引 — 放寬 |
| decideKnowledgeCandidate | `projector/projector.ts#replaceRows:2a6b78e08d` | 沒有→多問 1 次 | 知識來源狀態（a7ed6cfe9，併入 1896175b6）。接受候選時，新的 Knowledge 和它的來源 Session 都在佇列裡；Session 變了要重算以它為來源的 Knowledge，所以同一筆在一輪裡算兩次（步數差異為量測，兩個來由為讀碼）。同一個查詢在 finalizeSession、setKnowledgeConvention 已各登記 1 次；可以省，見第 12 節 — 必要 |
| finalizeSession | `projector/projector.ts#replaceRows:2a6b78e08d` | 1 次→0 次 | 結案規則（f675c4cff）併入後不再重問；repeats.json 的 1 可以降為 0 — 變好 |

## 5. packages/storage/bench/scale-answer-costs.json（公式，已提交，仍請核准）
| 案例／查詢 | 舊→新 | 原因 — 分類 |
|---|---|---|
| knowledgePages.list／pages | 頁 36→86；新增有請求的頁 2、列出的請求 12、等待的請求 3 | 精確顯示等待筆數 — 放寬（等待筆數無上限，1 萬筆約 3 萬步） |
| knowledgePages 另一案例的頁清單（說明文字） | 每頁 29–36→63–70，每筆請求 14 | 頁面多查等待中的請求 — 必要；數字於最後一版重核 |
| report (year)／期間總數 | Session 94→117；新增沒有檔案的 Session 16；專案 37→39 | 另數有無檔案、有無交接 — 必要（基準公式已過期） |
| report (year)／前一期間 | 專案 37→39 | 同上 — 必要 |
| report (year)／最新註記 | 新增 18×專案＋15×Session＋4×列出的 Session＋6×其他事件＋8×被擋的註記＋1×結尾註記＋31×留下的註記＋6×最新事件＋9×最新註記＋24 | 只排序可能被列出的註記，不再排序整段期間 — 變好（M 級約 40.6 萬→7.2 萬步） |
| timeline (month)、(year)／每天總數 | 每專案每天 14→9，加「查得到資料的天」5 | 合計不變，只把查到索引盡頭的情形分開 — 必要（不放寬） |
| read budget: timeline | 新增 33×Session＋278，例外 growth、aggregated（#659） | 後續頁也回真正總數 — 放寬 |
| knowledge.search.compact／符合筆數（新案例） | 新增 26×檢查的 Knowledge＋4×比對的欄位＋2×符合＋31，聚合列數＝符合筆數；例外 growth、aggregated（#659） | Agent 搜尋 Knowledge 的第一頁開始附真正總數，要把該專案每筆有效的 Knowledge 比對一次（併入 cc1b997aa）；S、M 各 7 種形狀，公式與實測相差 0 步；M 級整個讀取 16,989（S）→49,739 步、1.67 毫秒 — 放寬（隨專案的 Knowledge 筆數成長，2 萬筆約 90 萬步） |
| knowledge.search.compact（併入 search-fold 之後） | 上一列與它的頁面公式共 12 項待重訂，新值全部併完後重量一次再填 | 比對改由一次 JS 函式讀整筆（50b7825df），「4×比對的欄位」這一項不再成立；符合筆數那一句現在是 1,252 步，舊公式算 1,151（大樣本 9,371 與 8,575）。其他搜尋步數變少是工作移進 JS，不能當成變快 — 待重訂 |
| read budget: knowledge.list／頁面的 Knowledge（**還沒寫，read-budgets 目前紅 2 項**） | 每列 48→58、固定 33→53 | 每列多答來源工作的狀態，以及它是否只靠作廢的來源支持（併入 6cca06f6f）。固定多的 20 步裡，14 步來自 6cca06f6f、6 步來自 evidence-stands（併入 8fd8fd8b7，來源是否算數改用同一個判斷）。每頁 5 筆多 70 步、10 筆多 120 步，都與新公式相符 — 必要 |
| hotspots (date range)／changes of the range（**還沒寫，hotspot-projection 目前紅 2 項**） | 檔案 26→40、rankChanges 5→10、固定 42→176 | 排名旁邊附全部檔案數（併入 aa7c18687）：分組先存成一份，再數、再排。200 到 2,000 個 Session、1,001 到 8,001 個檔案的 6 種組合，照新數字算都一步不差 — 必要 |
| read budget: knowledge.history／稽核筆數（**還沒寫，read-budgets 目前紅 1 項**） | 新增 6×稽核列＋14，列數＝稽核列數 | 第一頁附真正總數，只走索引（併入 aa7c18687）。41、101、201、401、1,001 列量得 260、620、1,220、2,420、6,020 步，全在直線上 — 必要 |
| read budget: report.presentationHistory／版本數（**還沒寫，read-budgets 目前紅 2 項**） | 新案例：3×版本＋11，列數＝版本數；例外 growth（#659） | 同上。40、100、200、400、1,000 個版本量得 131、311、611、1,211、3,011 步，全在直線上；第二個紅是同一條路徑的頁面預算（列 57、限 18） — 必要 |
| read budget: knowledgePage.versions／版本數（**還沒寫，read-budgets 目前紅 1 項（一條公式，兩句訊息）**） | 新案例：3×版本＋11，列數＝版本數；例外 growth（#659） | 第一頁附真正總數，只走清單的索引（併入 967b4774d，分支上沒有回報這一項）。20、200 個版本在測試裡量得 71、611 步；分支另報 1、50、500 個版本是 14、161、1,511 步，全在直線上；一頁列得完就不另外數，後續頁也不數 — 必要（執行 +1、步 +3×版本＋11，沒有一項變少） |
| read budget: knowledge.history／回報筆數（**還沒寫；和稽核筆數同一項測試，紅的項數不變**） | 新增 3×回報＋11，列數＝回報筆數（已撤回的也算） | 第一頁的回報清單附真正總數，只走清單的索引（併入 9f2419c43）。測試裡 40、400 筆量得 131、1,211 步；另外單獨量 0、1、5、50 筆是 12、15、27、162 步（多 1 步：索引後面還有別筆 Knowledge 的列要看一眼才知道結束），排在索引最後的 500 筆是 1,511 步；差的 1 步在容許範圍內。一頁列得完就不另外數，後續頁也不數 — 必要（執行 +1，沒有一項變少） |
| read budget: outstanding.ids（**還沒寫，read-budgets 目前紅 1 項**） | 10 筆的回應 926→1,361 位元組；預算 54×項目＋760＝1,300，差 61 | 每個 ID 附 `version`，全選後才能核對項目有沒有被改過（併入 88a9f5686）。隨項目數線性增加，不隨歷史增加 — 必要 |
| report (year)／期間最新的備註（重推，已提交，仍請核准） | 18×專案＋15×Session＋4×先看的 200 筆＋6×其他事件＋16×結束那筆的備註＋31×列出的備註＋6×找到的事件＋20×找到的備註＋1×伺服器寫的＋52 | 查詢在 18854ba30 改寫，舊公式認不到。每一項從位元組碼的迴圈來，寫在公式的 reason；S、M 共 46 種形狀差 −24～5 步 — 公式重推 |
| report (year)／備註總數（新案例，已提交，仍請核准） | 18×專案＋9×Session＋6×事件＋8×備註＋23，聚合列數＝備註數 | 名單排滿 8 筆才數，才知道另外還有幾筆；S 110,317、M 439,716 步，差 0～16 步（隨期間的事件數成長） — 必要 |
| session.detail／這筆工作的事件 | 步數不變（10×事件＋11，列數＝事件數）；新增位元組 ≤ 這些事件存的內容 | 原本是「一頁預算」的例外；多讀一欄或別筆的列就會紅 — 變好 |
| session.detail／工作本身那一列 | 新增 50 步；位元組 ≤ 92×檔案＋600 | 每個檔案的路徑與來源各存一次 — 變好 |
| session.detail／其餘 | 例外→預算 20 列、5,400 位元組（預算數值不變） | S、M、L 都是 12 列；M、L 都是 1,141 位元組 — 變好 |

**現在對不上、待重訂的公式**（還沒寫；全部併完後重量一次再訂。訂的時候照句子的寫法推，不是把量到的數字填進去）

@STALE@

這些句子在基準 036b0724c 用同一支量測（Node 26，S、M 兩個規模）全部對得上（差 −21～39 步，容許 50）；「符合筆數」是這次才有的公式，基準沒有。逐句分成三類：

| 句子 | 類別 | 主要案例的步數 S、M（基準→現在） | 原因與提交 |
|---|---|---|---|
| 熱點的 changes of the range | **真的多做** | 141,405→169,359、560,626→667,337 | 每個檔案的分組先存起來一次，才能同時數總數與取前幾名：每檔 +14、每次擠下名單 +5（79050cd3e、aa7c18687） — 必要（真正總數） |
| recall、getContext 的 feedback of the ranked Knowledge | **真的多做** | 11,932→12,230、28,415→29,069；getContext 主要案例不變 | 「這筆工作還算不算數」多判斷那一列在不在：工作的確認 +2、反駁 +4（70d187c42） — 必要（規則集中一處） |
| 時間軸的 feedback of each project、totals of feedback（月、年） | **真的多做** | 主要案例不變；回報最多的形狀 +804 | 同上，每筆工作的回報 +2（70d187c42） — 必要 |
| agentReview.pending 的 what waits in each project | **真的多做** | 43,687→55,147、111,559→129,419 | 候選知識要查來源工作是否作廢，每筆約 +22（bb219ef41）；只靠作廢來源的知識也要列出，被回報的知識多一次合併去重（a7ed6cfe9 起的來源規則） — 必要（以前漏列） |
| attention 的 the shown Knowledge | **真的多做** | 9,825→11,356、17,034→17,577 | 每筆列出的知識多答來源狀態、所有還成立的反駁（c83064e55、c35567dcc、8dca07f70） — 必要 |
| attention 的 count of possibly stale、count of contradicted | 公式認不到 | 2,211→2,195、11,613→11,497；1,276→1,324、2,202→2,362 | 每筆仍是 4 步。只靠作廢來源的知識改記在「有疑問」這一組，公式的事實還照舊規則數（a7ed6cfe9 起） — 事實要補 |
| attention 的 reports against the shown Knowledge | 公式認不到（變少） | 2,621→2,470、5,230→4,418 | 一般使用不再讀進來比對（0054f91da） — 重推 |
| knowledge.search.compact 的 exact total of the matches | 公式認不到 | 新句子；現在 8,394、33,394 | 比對改由一次 JS 函式讀整筆（50b7825df）；步數少是移進 JS，不是變快 — 重推 |

**多做兩成的兩句：同一趟能不能順便算出來，不另存一份？** 都不能，沒有改。毫秒是同一台、機器空著時交錯各 41 次的中位數（Node 26，只算查詢本身，含取列）。

熱點 range：總數要等最後一組分完才知道，那時取前幾名的排序已經丟掉其他組，所以 SQL 一定要存一份。`COUNT(*) OVER ()` 看似同一趟，其實也存一份，而且更慢。

| 做法 | S 步數／毫秒 | M 步數／毫秒 |
|---|---|---|
| 不給總數（改前） | 141,420／1.36 | 560,586／5.23 |
| **現在：分組先存一次** | 169,389／1.81 | 667,187／6.86 |
| `COUNT(*) OVER ()` | 204,479／2.25 | 803,149／8.59 |
| 每組呼叫一次 JS 計數函式 | 145,348／1.51 | 575,730／5.71 |

計數函式答案相同、最省，但總數對不對要靠「SQLite 對每組剛好呼叫一次」，沒查到文件保證，換版本可能悄悄算錯；M 省 1.15 毫秒，不採用。

agentReview.pending：候選的索引沒有來源工作，知道作廢與否一定要多讀一列。把來源放進索引就是另存一份。

| 做法 | S 步數／毫秒 | M 步數／毫秒 |
|---|---|---|
| 改前（來源作廢的照樣算，答案不同） | 43,631／1.71 | 111,153／4.99 |
| **現在** | 55,147／2.35 | 129,419／6.18 |
| 先列出作廢的工作再比對 | 79,374／3.02 | 232,977／9.98 |
| 有疑問的知識兩組分開列，不合併去重 | 52,642／2.30 | 125,270／6.14 |

最後一種答案相同，步數少 3～5%，毫秒只差 0.05，要多一段排除條件，不採用。候選查來源本身占 0.38（S）、0.42（M）毫秒，換來作廢工作的候選不再要人審。

「newest notes of the period」已照 18854ba30 改寫後的句子重推並提交，見本節前面的表。

### GitHub 在 5883a751b 上的規模紀錄（執行 53117276841、53117278894）

S、M 級的紅和上面完全相同，衍生儲存的 S、M、L 級也和第 2 節逐列相同。L 級另外紅的如下，都不是答案不對：

| L 級的關卡 | 數值 | 原因與提交 — 分類 |
|---|---|---|
| knowledgePage.versions：成長、聚合、預算 | 步數 166→1,184、聚合列 0→200、列 255（限 58） | 一頁列不完時另數總數，3×200＋11 步（967b4774d），就是上面待寫的公式；S 級的頁一次列得完，所以不紅 — 必要 |
| knowledge.history：預算 | 列 263（限 112） | 多的 151 列是稽核 150 列加回報 1 列的總數（aa7c18687、9f2419c43），S、M、L 都一樣 — 必要 |
| hotspots（全期間）：成長、聚合 | 步數 189,887→914,220，聚合列 60,448→301,163；L 級在 GitHub 上的時間，加總數之前 1.18、之後 12.28 毫秒 | 數全部檔案，每個檔案 3 步，只走索引；隨檔案數線性增加（aa7c18687）。S→M 的 2.51 倍是檔案數 60,448→155,638 的 2.57 倍 — 必要，還要寫公式 |
| report（年）：執行次數 | 28→38（M）→68（L） | 待審決定的第一頁每個專案各問一次（`report-decisions.ts` 的 `pending`），專案數是 10、20、50。每次最多讀一頁再多一筆，L 級 50 次共 2,550 步（18854ba30） — 必要，還要寫公式 |
| report（年）：公式以外的步數（**紀錄沒有印出來**） | S 91,238→M 177,856→L 632,416，超過 1.25 倍＋500 | 關卡先比執行次數，紅了就不再印步數，所以執行次數那條解決後這條才會出現。多的是兩個真正總數：已定的決定 23,804→472,726 步、待審的決定 4,501→87,377 步（18854ba30），佔 L 級整份報告 1.8% — 必要，還要寫兩條公式 |
| recall：公式以外的步數 | 1,531→2,511（限 2,413） | 前 8 筆裡的 Knowledge，S 級 2 筆、L 級 7 筆；每筆多答來源狀態，約多 36 步（c35567dcc、70d187c42）。最多 8 筆，不隨資料量成長。基準 L 級是 2,250，原本就接近上限 — 必要，還要寫公式 |
| attention 的 contradicted Knowledge of a shown project | 四種專案組合多 53～91 步 | 和 count of contradicted 同一原因：只靠作廢來源的 Knowledge 改記在「有疑問」這一組（推論，沒有單獨量） — 事實要補 |
| session.detail：預算 | 不再紅 | 0ffbd3907 在 GitHub 上是紅的，這次通過 — 變好 |

**這些公式在 GitHub 何時判定。** 「多掃整張事件表」的錯版只有 M 級會紅，S 級看不出來。`scale-bench.yml` 的 `Scale tiers S and M` 每次執行都跑 S 和 M，不能只挑部分案例，也沒有會被跳過的條件。它在這三種情況執行：每個 PR、整合線 `claude/backend-redesign-1.8`（含 `-*`）的每次推送、手動執行。**只推送 `claude/phase4-stack-3` 不會跑**，要手動啟動。這條分支最近一次是 0ffbd3907（手動，2026-12-30），M 級有判定 session.detail；公式是之後的 f2217a79f 才加入，所以還沒有在 GitHub 上判定過，本機 M 級通過。

**scale-known-violations.json**
| 案例 | 舊→新 | 原因 — 分類 |
|---|---|---|
| session.detail 的預算，M、L 級 | 例外結束（各追加一筆 `retired`，已提交，仍請核准）；原上限 17,063、112,245 位元組，現在 17,055、112,237 | 變長的是這筆工作自己的內容，不是清單，改由上面的公式判定；名單從此沒有有效的例外 — 變好 |

## 6. packages/storage/bench/equivalence/
S 級在 @EQ@ 上跑；W、M 級與最後一版還要重跑。forbidden 為 0；不合項目基準 10 個案例、這條分支 32 個。**全部是「預期」，沒有「要修」，也沒有「待查」**。核對方法：舊版（3028c80aa）、基準（036b0724c）、這條分支各自對同一份 S 資料作答，逐欄比對；後來多的 10 個案例，和已列案例裡新的不同，是在 b5b7ecd4a 上比的。對照式改過一處：來源已作廢的待確認候選不算在等（f7f5a5b3a；改之前 S 級有 6 個 forbidden，都是這 4 筆候選）。

### 這條分支才有的不同
| 案例 | 不同在哪 | 判定與依據 |
|---|---|---|
| getKnowledgePageContext | budget_moved 0→4；checkout；reviewToken 的 at、id、n、m、d | 預期。同一次讀取**多列 4 個** Session（48→52），不是少列。預算仍是 12,000 字元，但不再計入送出時會省略的理由標記：52 個計 11,919 字元，舊算法 12,855。建立位置另計 1,092 字元，整份回答 13,479→15,564 字元。憑證的位置跟著列到哪裡走（第 5、11 組） |
| getKnowledgePageContext (review only) | sessions、unmappedSessions 多了 checkout | 預期。列出的 Session 相同（第 11 組） |
| getSessionDetailForAgent 四種 | 新欄位 session.checkout，revision 換新 | 預期。revision 是內容的摘要，其他欄位相同（第 11 組） |
| fileHistory (hot)、(cold)、knowledge.appliesTo (file history) | 每筆多了 checkout | 預期。筆數、順序、其他欄位相同（第 11 組） |
| report、(week)、(month) | evidence 20→640、56、301 筆；evidencePageInfo、sessionTruncation 移除 | 預期。讀整段期間，不再只給一頁（第 8 組）。只有 MCP 的 view=full 用這份回答，說明文字本來就寫「全部證據、沒有預算」；預設的 Agent 讀法仍有字元預算，網頁不讀它 |
| attention、(grouped) | 知識頁提醒的 sourceRevision 換新 | 預期。它只供畫面送回這次選擇時核對，不存進資料庫。列出的提醒、順序、筆數相同（第 5 組） |
| listSessionsForAgent、searchKnowledgeCompactForAgent、knowledge.appliesTo (search) | 新欄位 total | 預期。第一頁附真正總數，列出的項目與順序都相同（4ea04ddd2） |
| previewProjectDataImport | 五處 knowledge_page_update_requests: 0；新欄位 deletedAlone | 預期。新資料表的筆數（第 5 組）；單獨刪除過而不匯入的筆數另列一欄（匯入選擇） |
| candidates.pending | old_extra 0→4；total 264→260 | 預期。少的 4 筆來源都已作廢，還原後回來；其餘的筆數與內容相同（bb219ef41） |
| agentReview.pending | fact_corrected 1→2；一個專案的 candidateCount 200→196；8 個專案的 knowledgeCount 各多 1（例：170→171） | 預期。前者是上面那 4 筆；後者是來源已作廢的 8 筆 Knowledge，現在要人確認（bb219ef41、a7ed6cfe9） |
| attention | old_dropped 87→95、order_corrected 670→668；total 1,305→1,313；12 則多了 sourceVoided: true | 預期。逐則比過：沒有一則消失，多出的 8 則就是那 8 筆；另 4 則原本就在，原因由「可能過時」改成「要確認」。順序的變動都由這 12 則引起（a7ed6cfe9） |
| attention (grouped) | total 1,305→1,313、Knowledge 那組 670→678；專案的先後、筆數、預覽，12 則預覽多了 sourceVoided | 預期。同一批 12 則，最近更新時間變新的專案排到前面（a7ed6cfe9） |
| knowledge.list | 2 筆多了 sourceState: voided 與 review（source_voided） | 預期。只有這 2 筆的來源已作廢，其餘 249 筆相同（a7ed6cfe9） |
| graph (first page to last page) | 1 個節點多了 metadata.sourceState | 預期。同一規則；節點與連線都相同（a7ed6cfe9） |
| hotspots 三種 | 新欄位 total（60,448、1,819、1,165）；completeness 由 complete 改成 partial | 預期。列出的 20 個與順序相同；以前只列前 20 個卻說完整，現在說只列了 20 個（aa7c18687） |
| knowledgePage.versions、knowledge.history、getSessionDetail 與 Agent 讀法的 links | 新欄位 total（10；150 與 1；0） | 預期。其他欄位相同（true-totals） |
| listSessionDecisions (pending) | 新欄位 total、completeness、projectName、sessionOpenItemCount、unspecifiedOriginCount | 預期。50 筆的內容與順序相同；以前沒有說後面還有（決定清單的分頁與說明） |
| report 三種 | decisions 由 8 筆事件改成期間內的決定（年 113 筆列 20、月 10、週 2）；原來那 8 筆移到 notes，附總數 | 預期。原來的內容本來就不是決定（47ed2e1fc） |
| matchingProjects | 陣列改成 { items, total } | 預期。同一個專案，total 1（ab60a579d） |

升級後藏起來的提醒會不會回來，實際試過：基準版把 11 則全部藏起來，再用這條分支打開，9 則仍藏著，2 則「已要求更新」的知識頁會再出現一次，因為請求改用編號辨認。基準版沒有發行過；從 1.7.36 升級的人本來就會看到每則提醒再出現一次，更新紀錄已寫明。

### 基準就已經有的不同（這條分支沒有改變）
| 案例 | 不同在哪 | 判定與依據 |
|---|---|---|
| candidates.overlap（W、M） | both_missed 1、marker_added 1 移除，old_dropped 1 | 預期。舊版漏掉的重疊，新版找得到 |
| knowledge.list、knowledge.appliesTo (search) | appliesToBreadth.windowLimit | 預期。新增欄位，寫明只看最近 200 筆 |
| knowledge.history | 整份摘要 | 預期。可能過時的依據改指最新的 Session，並附最後確認時間與是否完整 |
| candidates.pending、candidates.rejected | 整份摘要；elsewhereRequests | 預期。新增欄位（這份資料裡是空的）與真正總數 |
| report、(week)、(month) | risks 的 sourceSessionCount；年報 risks 的 detail | 預期。風險數改算整段期間，年報 200→1,118 |
| report、(week)、(month) | periodSummary 的文字 | 預期。「檔案變更 metadata」改寫為「檔案變更」，數字不變（#724，5a05a5647） |
| report、(week)、(month) | risks 的 label | 預期。風險名稱由「熱點：檔案」改為「常改的檔案：檔案」（#730，介面用字分支）；筆數與順序不變 |
| getKnowledgePageContext、(review only) | notListed、completeness 取代 truncated | 預期。寫明沒列出幾筆 |

### W、M 級（5883a751b；GitHub 執行 53117280623，本機重跑逐行相同）
forbidden 都是 0；不合的案例 W 級 35 個、S 級 32 個、M 級 33 個。S 級與上面的表逐行相同。W、M 級另外用基準 036b0724c 對同一份資料作答，逐欄比過：沒有一項是答案不對。

| 級 | 案例 | 不同在哪 | 判定與依據 |
|---|---|---|---|
| M | attention、(grouped) | 5,526→5,537；沒有一則消失，多的 11 則與原因改掉的 29 則（可能過時→要確認）來源都已作廢；其餘的順序相同 | 預期，同 S 級（a7ed6cfe9） |
| M | candidates.pending、agentReview.pending | 258→254；少的是 kc-0-53、103、203、253，和 S 級同樣 4 筆 | 預期（bb219ef41） |
| M | knowledge.list | 7 筆多了 sourceState 與 review，其餘與順序相同 | 預期（a7ed6cfe9） |
| M | report 三種 | decisions 共 456、38、7 筆；原來那 8 筆就是 notes 的前 8 筆 | 預期（18854ba30） |
| M | getKnowledgePageContext | 多列 4 個 Session（48→52），前 48 個相同 | 預期，同 S 級 |
| M | hotspots 三種、listSessionDecisions | 列出的項目與順序相同，多了總數 | 預期（aa7c18687） |
| W | exportReportPresentation | 匯出文字不再逐一寫出 Session ID，改寫「根據 1 筆工作記錄」與變動的筆數 | 預期（bca7ac221）；只有 W 級有這個案例 |
| W | report.presentationHistory | 多了總數 31 | 預期（aa7c18687） |
| W | 其餘和 S 級同名的案例 | 只有新欄位與文字，同 S 級 | 預期 |
| W（基準就有） | agentReview.reviewedKnowledge、candidates.pending、candidates.rejected、fileHistory (hot)、graph、knowledge.history、knowledgePage.versions、listSessionsForAgent、searchKnowledgeCompactForAgent、sessions.list（全部專案）、timeline (window) | 下一頁游標最後的編號多 1，所以摘要換新；列出的項目相同 | 預期。fc1f329ab 在 GitHub 上是 0 項，用它對同一份資料作答比出來的；是哪個提交多寫一列**不明** |
| W（基準就有） | attention、(grouped) | sourceRevision 換新 | 預期。只供送回時核對 |

同一次執行裡，`--determinism` 與「Issue reproductions」都**沒有跑**：前者用 `&&` 接在比對後面，後者是下一個步驟，比對一紅就略過。登記核准寫入後要再跑一次才算數。

核准後要寫進兩份帳本的是上面三張表的項目；目前都沒寫。

## 7. 測試裡的允許清單與固定值（已提交，仍請核准）
| 檔名 | 舊→新 | 原因 — 分類 |
|---|---|---|
| tests/storage/fixtures/query-contract-allowlist.json | 新增 query/thread-starts.ts 的 LIMIT 2 | 只判斷是否至少有兩個相連 Session，不是給人看的清單 — 放寬 |
| 同上（**還沒寫，測試目前是紅的**） | 新增 knowledge-page-requests.ts 的 REQUESTS_SHOWN（10） | 提交 db315ac1f（每筆請求自成一列）。沒有 OFFSET，是固定的 `LIMIT 10`：索引已照頁、是否答覆、時間排好，查詢計畫是覆蓋索引且不排序，等待再多也最多讀 10 列。一次讀頁給最舊的 10 筆，存檔也只結清給過的；另附真正總數，其餘下次再給。已經是有界查詢，紅的是「有新的上限常數」；要免登記只能全給（沒有上限）或把常數藏起來，都不好 — 放寬 |
| tests/storage/query-contract-inventory.test.ts 的 SESSION_LINK_FILES（**還沒寫，測試目前是紅的**） | 新增 knowledge-page-import.ts | 提交 e98cc00d6（另一台刪掉的 Session 也要算進匯入檔的頁面引用）。檢查只找檔案裡有沒有 `session_links` 這個字；這裡是從匯入檔被擋下的列裡挑出連結，不查資料表。可以改由 project-data-transfer.ts（已在名單）先挑好再傳進來，就不必登記，但只是把字搬家、多一個參數 — 必要，建議登記 |
| tests/storage/fixtures/query-contract-allowlist.json | report-service.ts 的 REPORT_PENDING_DECISION_LIMIT 移除 | 移到下一列的分類 — 變好 |
| tests/storage/fixtures/not-read-window-constants.json | 新增 REPORT_SPANNING_LIMIT、REPORT_PENDING_DECISION_LIMIT（display-cap-with-count） | 顯示上限，附真正總數 — 放寬 |
| 同上（**還沒寫，window-registry 目前紅 1 項**） | 新增 report-service.ts 的 REPORT_DECISION_LIMIT（20，display-cap-with-count） | 報告最多列 20 筆決策，旁邊附真正總數 — 放寬 |
| packages/storage/src/query/read-budget.ts 的 knowledge.search.compact | 新增 `exactTotal`；列數與位元組的上限不變 | 總數那一句改由第 5 節的公式判定，頁面其餘仍守原上限（S、M 都是 24 列、限 26） — 必要 |
| tests/storage/version-rank-scan.test.ts 的 LEDGER | 新增 project-data-decision-sets.ts 改 origin、project-data-item-sets.ts 改 updated_at 各一句（核准前已提交：64aec11ee）。origin 目前歸 DECISION_PLACE、updated_at 歸 IMPORT；核心那邊建議兩句都用 IMPORT | 主幹新增的兩句匯入寫入，fb948129d 上漏列；誰決定的跟著留下的清單走，未結項的時間沿用合併結果，都不是新版本 — 必要 |
| tests/storage/live-file-handles.test.ts | backup.ts 的 openSync 4→6（核准前已提交：small-gaps 98b3fd894） | 備份時多開著剛做好的備份檔和占名字的空檔，用來判斷檔名是否還指著它們；沒有打開使用中的資料庫 — 必要 |
| tests/storage/request-current-by-project.test.ts | 容許的步數差：清理請求 2，另外兩類仍是 1（ea6ffbaef） | 清理請求的兩個項目數走同一個索引，隨機 id 決定是否走到索引末端，兩個一起多一步。植入：讓另外兩類多走到四列，差 7 與 28 步，都紅 — 清理請求那一類為放寬 |
| tests/storage/project-data-import-work.test.ts | 「每列 ≤ 33 步」改成兩條：每筆事件 < 30 步、每個 Session < 79 步（ea6ffbaef） | 實測剛好 29 與 78，多一步就紅。多放一個「Session 數不變、事件加倍」的檔案，把兩種成本分開；原來的 34 已取消。植入：事件多查一個條件，35 步、紅；Session 多查一次決定，86 步、紅。前一稿說多的 8 步是查未結項，量過之後不對：那 8 步各是決定與圖表的查詢，這份檔案沒有未結項 — 變嚴，仍請核准 |
| tests/storage/query-contract-inventory.test.ts 的 SESSION_LINK_FILES | project-data-difference-rows.ts 換成 project-data-difference-marks.ts（核准前已提交：併入 911ca15f7） | 程式搬了檔，沒有新的讀取 — 必要 |
| tests/scripts/interface-language.test.ts 的 LEFT | 新檢查，列 34 檔還有單語文字；#724 後匯入的三個檔已不在名單，schema/src/index.ts 剩 6 | 沒有雙語的文字只能變少；每檔都寫明誰看得到 — 必要 |
| tests/mcp/agent-reading-budget.test.ts 的固定閱讀上限 | 36,800→36,500 | 刪掉重複說明 439 字（調低，不必核准）；刪前刪後各 40 次，Agent 都做對 — 變好 |
| tests/mcp/mcp-language.test.ts | 雜湊 d2229dec…→23162b05… | 知識頁合約文字改寫 — 必要 |
| tests/server/__golden__/cli-language-zh-TW-catalog.txt | 對基準 +23／−10 行 | 命令列新訊息與改寫 — 必要 |
| report-agent-bytes 的 paged、context 雜湊 | 換新 | 多了建立位置；450 個 Session 時第一個來源少放 2 筆證據並寫明 — 必要 |
| report-agent-bytes 的 paged、full、context 雜湊（200、201、450 與最舊那筆有最新註記，共 10 個） | 換新 | 期間摘要「檔案變更 metadata」改成「檔案變更」（#724）；把舊字放回去，10 個都和舊值相同 — 必要 |
| report-agent-bytes 的 paged、full、context 雜湊（200、201、450 與最舊那筆有最新註記） | 換新 | 中文報告把「Changed files metadata」「變更檔案 metadata 未提供」改成「變更的檔案」「沒有記錄變更的檔案」（併入 4d2e17675）；把舊字放回去，全部和舊值相同 — 必要 |
| report-agent-bytes 的 paged、full、context 雜湊（0、200、201、450 與最舊那筆有最新註記，共 13 個） | 換新 | 報告的 `decisions` 改成期間內的決策，結語與備註改名 `notes`（併入 47ed2e1fc）。把三個中文用詞放回去，13 個都等於該分支自己的值；和併入前逐欄比對，不同的只有 `decisions`、`notes` 和它們的 `budgetOmitted` 計數。最舊那筆有最新註記時，第一頁由 19 筆 Session 變 10 筆（最新 20 筆決策占了位置）；五種情況（0、200、201、450 筆，以及最舊那筆有最新註記）併入前後的總頁數都是 1、6、6、12、6，各頁合起來的 Session 與證據列逐列相同 — 必要 |
| tests/mcp/batch-receipt-bound.test.ts | agent_review_verdicts_submitted 7,149→7,281（核准前已提交：cac3d036f、7ab6b86b3） | 審查完成時附上受影響知識頁的總數（併入 6272b415e，+106）；拒絕專案外的路徑時有自己的代碼（併入 last-pieces，+26），仍在一次 Agent 回答的上限內 — 必要 |
| tests/storage/fixtures/response-lists-without-total.json（**還沒寫，response-list-totals 目前紅 1 項**） | 新增 OutstandingItemStatusConflict.items | stale-write（併入 88a9f5686，分支上就漏列）：列出這次請求裡被改過的未結項，全部都給，最多就是請求帶的 100 筆，沒有省略 — 必要 |
| 同上（**還沒寫，同一個測試**） | 移除 FinalizedSessionResult.knowledgeToReview、WorkIntelligenceStore.matchingProjects 兩筆 | receipt-merge（併入 0e56837d8）：兩個清單現在都有總數，登記過時 — 變好 |
| tests/storage/session-revision-kept.test.ts | 兩個版本摘要換新（核准前已提交：63e744cac） | `links` 第一頁附 `total`（true-totals 490ffafb8，併入 aa7c18687，分支上就漏改）；逐欄比過，只多這一欄。Agent 手上的舊版本值會失效一次，下次讀取拿到全文 — 必要 |
| tests/storage/session-revision-kept.test.ts | 有後續事項的那筆 `4y4Fy6g3MAixDsWy` → `NJywkJ2u354ho1_G`；沒有後續事項的那筆不變（未寫入，測試仍紅） | 完整詳情多 `nextStepStatuses`（d19b55c38 加上，e5ecfc821 再加 `step`；併入 90ef2bfc4）。拿掉這一欄重算，得回 `4y4Fy6g3MAixDsWy`，所以只差這一欄。這是要的：後續事項結案後，Agent 手上的舊版本值要失效，`next-step-statuses.test.ts:132` 與 docs/mcp-tools.md 都寫明。有後續事項的 Session，舊版本值會失效一次 — 必要 |
| tests/mcp 的收據上限與 tests/storage/fixtures/response-lists-without-total.json | outstanding_items_resolved 2,577→2,665、backfill_applied 4,089→5,417、finalized 1,711→1,713、idempotency_conflict 464→449；名單新增 SessionSideEffects.replaced（都在 closing-path f675c4cff 的提交裡） | 收據說明換掉了誰寫的文字、撤下了哪些慣例、項目現在的狀態；1,900 那條沒動，仍是綠的 — 必要 |
| report-agent-bytes 的 13 個雜湊 | 換新（核准前已提交：9c75992ea） | `notes` 改成「總數＋項目」，省略的筆數改以總數計（併入 aa7c18687，分支上就漏改）。逐欄比對：列出的項目相同，只有 200 個 Session 的第一頁少放 1 筆待確認決定，因為總數多占了幾個字元 — 必要 |
| report-agent-bytes 的 context，0 個 Session | e890363609cc13b5169babb628a62cac8beb66392aa32fe818415a5a587817aa → 113a9ec1d05729fd734b28b2d46fbd17448f18c80aeddddb7c91c931822a0e11（核准前已提交） | 綜述原本在期間開始前就要求，Session 全部算不可用，記下的是空內容。改成期間中（1 月 17 日）要求，一部分可用、一部分不可用，並讀完每一頁；paged、full 不變 — 必要；0 個的內容仍是空的，只因改記成每頁一項、日期改變而換新 |
| report-agent-bytes 的 context，200 個 Session | 7ccec5c6896b411e1feafaedcb2dc2e197c1480317183302ee987c1b2d2d95da → b1c9aa0bf8c86b8e677839d2a4de5a9e859ef655d16082aa062b57657822df34（核准前已提交） | 同上 |
| report-agent-bytes 的 context，201 個 Session | 99f4fa63ad8e9478768187a7f1176c879499b09dd9406b62d6b88029b73e70ac → e5cc6b8b4c988b5cc2b54c9e300694a594ca9b5623f72ca719e2d41d121dc565（核准前已提交） | 同上 |
| report-agent-bytes 的 context，450 個 Session | f7d5b3ddec0ccb9c3af0c71d326c0e2f302e9074b9db2fe5aba4906f7ea614cd → e65c5bf6e1462806bc621f2294ae9664beb0c131999392e8dd7c221fbc9ccd7f（核准前已提交） | 同上 |
| report-agent-bytes 的 最舊那筆有最新註記 | 68e095679852935ff247edfccb940e6ec8caf7012d2c5bf1198750bcf7f754a9 → f1ec4ef2211c7f66b21a04afad5af5ce138fdd3d57727add617856a199f7bb1d（核准前已提交） | 同上 |
| tests/mcp/batch-receipt-bound.test.ts、request-receipt-bound.test.ts | backfill_applied 4,066→4,089、metadata_backfill_request 994→1,017（核准前已提交：9c75992ea） | 收據多一欄 `notCollected`，各多 23 字元，都在一次 Agent 回答的上限內（分支上就漏改） — 必要 |
| tests/storage/fixtures/stored-read-allowlist.json | 新檢查；併入 47ed2e1fc 後改 4 處、5f0fadbdb 後 3 處 | 兩處讀取移進有 `json_valid` 防護的共用函式（`snapshotValueSql`、`storedListSql`），總數變少；新的 `SERVER_NOTE_SQL` 讀 3 次事件細節，分辨伺服器自己寫的註記。併入 5f0fadbdb 後再改 3 列：`toKnowledge` 5→4，同一次讀取移到共用的 `parseReview`（1），叫用它的 `knowledgeDoubtOf` 也照規則算 1；實際多讀 0 次 — 必要 |
| 同上（**還沒寫，stored-read-ratchet 的 parse 項目前是紅的**） | knowledge-doubt.ts 的 toInDoubt 2→1；knowledge-feedback.ts 的 parseReview 1→0、knowledgeDoubtOf 1→2、reviewJsonOf 0→1 | 提交 c83064e55、c35567dcc（併入 6cca06f6f）。總數不變，4 處都用容許壞資料的 `parseStoredObject`；只是解析搬到共用函式 — 必要 |
| 同上（**還沒寫，parse 項紅**） | knowledge-person-write.ts 的 sentBefore parse 0→2 | stale-write 分支的新功能（併入 88a9f5686），分支上就漏列。重送時以主鍵讀那次操作的一列歷史，認出是不是同一次寫入 — 必要 |
| 同上（**還沒寫，parse 與 sql 兩項都紅**） | project-data-overwritten.ts 的 hideInTextHistory parse 0→1、sql 0→2，listIn parse 0→1，withSections parse 0→1，hideInTitleHistory sql 1→0；knowledge-feedback.ts 的 CONVENTION_LOST_SQL sql 0→2 | closing-path 分支的新功能（併入 f675c4cff；提交 215f67cf2、73703319b），分支上就漏列。讀的是修改紀錄裡「誰寫的、換掉什麼」與「慣例為什麼撤下」，只取有問到的 Session 或 Knowledge；CONVENTION_LOST_SQL 先問 `json_valid` — 必要 |
| tests/storage/adv675-p6-inventory.test.ts（**還沒寫，紅 1 項**） | knowledge-service.ts 的 redactStoredCopy 3→2、knowledge-rows.ts 新增 2 處（共 3→4） | stale-write：認重送時，把存過的內容與這次的內容都遮蔽後再比；寫慣例標記的函式搬到新檔（ff52ebbe8），總數不再變 — 必要 |
| 同上（**還沒寫，parse 與 sql 兩項都紅**） | agent-verdicts.ts 的 markWithdrawnBy sql 0→6；project-data-transfer.ts 的 withdrawalAnswer parse 0→1（原名 withdrawnFor，475431cbe 改名，讀法不變） | convention-flag 分支的新功能（a1562bbc8、f46c22e4b），分支上就漏列。前者撤銷裁決時以主鍵讀一列歷史，三欄標記加上防壞資料的檢查；後者匯入時每條知識各讀一次撤下標記的原因，用容許壞資料的 `parseStoredObject` — 必要 |
| 同上（**還沒寫，parse 與 sql 兩項都紅**） | decision-left.ts 的 storedLeft parse 0→1、storeDecisionsLeft sql 0→1；query/decision-follow-up.ts 的 readFollowUp parse 0→1、answerOf sql 0→1、partsOf sql 0→1 | decision-state 分支的新功能（併入 64fffc387），分支上就漏列。讀的都是決定留下了哪些未結項的欄（`left_json`）；欄位本身有 `json_valid` 的限制，存不進壞資料；readFollowUp 解析的是同一句 SQL 自己組的結果 — 必要 |
| 同上（**還沒寫，parse 項紅**） | agent-review-service.ts 的 completionOf 1→0、withKnowledgePages 1→0、touchedPages 0→1 | true-totals 分支（併入 6272b415e）把兩處讀法合成一處，總數變少 — 變好 |
| 同上（**還沒寫，sql 項紅**） | row-versions.ts 的 readableVersionSql sql 0→2 | broken-version 分支的新功能（併入 6bc71cf62），分支上就漏列。在 SQL 判斷一列的版本讀不讀得出；先問 `json_valid` 才解析，壞資料不會讓寫入失敗 — 必要 |
| 同上（**還沒寫，parse 與 sql 兩項都紅**） | knowledge-history-pages.ts 的 isObjectSql sql 0→2；session-record-codecs.ts 的 parseChangedFields parse 0→1 | web-totals（併入 967b4774d）：一筆存壞的歷史不再讓整頁讀不出來，照列並標示讀不到。讀的仍是同一列的欄位，不多讀一列；五千個 Session 的 138 個工作量案例，四個 Δ 都是 0 — 必要 |
| 同上（**還沒寫，parse 與 sql 兩項都紅**） | replaced-text.ts 的 replacedLast sql 0→4、dropTextMarks sql 0→2、moveImportedMarks sql 0→2、textsIn parse 0→2；knowledge-replaced-text.ts 的 historyOf.at parse 0→3；knowledge-page-manual-text.ts 的 textsOf parse 0→1；report-manual-text.ts 的 HOLDS_OVERRIDES sql 0→3 | human-text-kept 的提交（隨 cf303edc0 併入）：Agent 換掉的字是不是人寫的，從修改紀錄判斷並告訴 Agent（#747）。取代先前列的 authorsOf、unsaid。每一處都先問 `json_valid`，或用容許壞資料的讀法 — 必要 |
| tests/storage/stored-json-shapes.test.ts（**20→21 還沒寫，紅 1 項**） | 知識快照的欄位 19→20（核准前已提交：33927aece）→21 | 快照多記「誰寫的」（writer）與「慣例有沒有放回」（conventionPutBack）（#747、#659） — 必要 |
| tests/storage/adv675-p6-inventory.test.ts（**還沒寫，同一項目前是紅的**） | knowledge-page-service.ts 的 redactText 4→5 | 請求送來的標題與問題先遮蔽，再和存著的頁面比 — 必要 |
| tests/storage/version-rank-scan.test.ts（**還沒寫，測試目前是紅的**） | 新增 replaced-text.ts 寫 sessions.request_fingerprint 的 2 處豁免 | 隨文字寫入移動「哪些字是 Agent 寫的」標記，以及遮蔽內容後清掉標記（併入 0f361fa85）。這一欄只屬於這台電腦，沒有匯出檔帶著它，所以不必升版本 — 放寬（多一種豁免） |
| tests/mcp 的收據上限 | knowledge_updated 991→1,369、knowledge_page_update_requested 702→923、knowledge_page_saved 10,929→11,121、report_summary_saved 667→859、backfill_applied 5,417→5,232（核准前已提交；human-text-kept 降到 5,206，last-pieces 的新代碼 +26） | 收據說明這次換掉了使用者寫的字；1,900 那條沒動，仍是綠的 — 必要（四項變大，換一項變小） |
| tests/scripts/interface-language.test.ts 的 LEFT，packages/core/src/index.ts | 7→8 | 預設知識頁以前的一句題目，只拿來和已存的資料比對，好讓英文畫面顯示英文；網頁分支漏改名單 — 放寬 |
| runtime-gc 的 sleep 測試 | 比較毫秒→比較 10／20／30 毫秒的先後 | 原測法偶發失敗；不睡、忽略時間、睡太久仍會紅 — 必要 |

## 8. 匯入與匯出的時間上限（倍數 17 與 3.2，待核准）
毫秒上限會隨機器忙閒變動，同一份程式就會忽紅忽綠（GitHub 量到 1,524，上限 1,500）。改成同一輪「匯入時間 ÷ 固定工作時間」的倍數，取 10 輪的中位數；固定工作和產品程式無關。健康檢查仍是 1,500 毫秒。

| 案例 | 原上限 | 新上限 | 本機量到（併入後，Node 26） | 分支上量到 |
|---|---|---|---|---|
| previewProjectDataImport（全部專案） | 1,500 毫秒 | 倍數 17 | 9.48 | 10.3–11.2 |
| importProjectData（全部已存在） | 1,500 毫秒 | 倍數 17 | 10.59 | 11.0–12.7 |
| exportProjectData（全部專案） | 360 毫秒 | 倍數 3.2 | 2.20 | 1.8–2.7 |

分支上故意讓匯入跑兩次或多花一倍時間，倍數是 19.4–22.0，會紅；匯出是 4.0–4.5，也會紅。匯出離正常最高只有 18%，三者裡最緊。GitHub 上的倍數還沒量，等下一輪；機器型號不同，倍數可能不同。整庫匯出（`exportTo`）仍是 300 毫秒，沒有改。

## 9. MCP 啟動載入
上限 4,450,000 位元組不變；4,496,157→@BYTES@，餘 @ROOM@ — 變好。

每次併入後的量（更早的合併沒有逐次量）：
| 併入 | 多 | 之後 | 餘 |
|---|---|---|---|
| f17cf7b03 時 | | 4,352,522 | 97,478 |
| 到 web-approved-rest ab1703fa2 為止的各條 | 56,529 | 4,409,051 | 40,949 |
| decision-state 64fffc387 | 17,915 | 4,426,966 | 23,034 |
| broken-version 6bc71cf62 | 1,517 | 4,428,483 | 21,517 |
| （修正：報告只載入用到的一句） | −7,686 | 4,420,797 | 29,203 |
| evidence-stands 8fd8fd8b7 | 5,763 | 4,426,560 | 23,440 |
| import-link-ends 911ca15f7 | 91 | 4,426,651 | 23,349 |
| page-same-instant 34d62040b | 562 | 4,427,213 | 22,787 |
| true-totals aa7c18687 | 5,820 | 4,433,033 | 16,967 |
| decision-state 779a034f1、import-readable 7dfa14e9f | 0 | 4,433,033 | 16,967 |
| （拆分：Agent 報告不再載入網頁的各份清單） | −5,999 | 4,427,034 | 22,966 |
| true-totals 6272b415e | 2,432 | 4,429,466 | 20,534 |
| closing-path f675c4cff（含 human-text-kept） | 18,951 | 4,448,417 | 1,583 |
| （搬移：備份、專案設定、刪除只留給 App 的 store） | −56,166 | 4,392,251 | 57,749 |
| （搬移：提醒、時間軸、工作串、知識頁編輯只留給 App 的 store） | −117,795 | 4,274,456 | 175,544 |
| stale-write 88a9f5686 | 12,707 | 4,287,163 | 162,837 |
| closing-path b7430d031 | 5,005 | 4,292,168 | 157,832 |
| decision-web 50ec5f117 | 506 | 4,292,674 | 157,326 |
| search-fold ab866ce16 | 3,000 | 4,295,674 | 154,326 |
| web-totals 967b4774d | 670 | 4,296,344 | 153,656 |
| convention-answer cf303edc0（含 human-text-kept 的一部分） | 18,197 | 4,314,541 | 135,459 |
| human-text-kept 0f361fa85（其餘部分） | −107 | 4,314,434 | 135,566 |
| web-totals 9f2419c43 | 325 | 4,314,759 | 135,241 |
| 長文字遮蔽的上限 0f2843bb0（派工會話直接提交） | 6,559 | 4,321,318 | 128,682 |
| last-pieces 95e3f2df8（含重複指紋與備註公式兩件、提醒改句） | 3,805 | 4,325,123 | 124,877 |
| receipt-merge 0e56837d8 | 556 | 4,325,679 | 124,321 |
| （修正：回來的決策認回出處）db1248b47 | 405 | 4,326,084 | 123,916 |
| rt-p4-whole 2b9307772（只有測試） | 0 | 4,326,084 | 123,916 |
| width-fold 1f82fb90a | −14 | 4,326,070 | 123,930 |
| test-guards-2 8dbd700ad（只有測試與檢查工具） | 0 | 4,326,070 | 123,930 |
| test-guards-2 5883a751b（含 click-fixes 63e2ac2e9） | 0 | 4,326,070 | 123,930 |
| click-fixes cda0249ca（四個小收尾，合併提交 689d0935a） | 0 | 4,326,070 | 123,930 |
| early-checks e725557d9（獨立檢查各自跑完、所有階段的重現、別的磁碟不在專案裡，合併提交 b917eb78d，含後面改的兩個變數名） | −58 | 4,326,012 | 123,988 |
| 等待起算點（3d345e3f1、ed02d4752：B 只算沒人宣告的時間，換 WAL 先宣告） | +370 | 4,326,382 | 123,618 |

## 10. listThreads 第一頁的毫秒（不是登記值，供第 1 節參考）
同一份合成資料各跑 20 次，資料每次都先變動一次，所以總數不能沿用；格內是中位數／p90。基準不給總數，標「空」的格子回的是空的第一頁：讀取額度用完就停。「同資料再讀」是總數可沿用時。
| 資料 | 範圍 | 基準 | 前一稿 | 現在 | 現在，同資料再讀 |
|---|---|---|---|---|---|
| S 5,000，工作量檢查的連結 | 一個專案 | 5.52／8.08 | 11.37／13.14 | 10.34／17.42 | 4.77／5.42 |
| S 5,000，工作量檢查的連結 | 全部專案 | 17.48／22.59 | 9.89／17.39 | 9.75／10.51 | 4.95／5.22 |
| S 5,000 | 一個專案 | 12.15／16.51 | 8.73／10.94 | 6.42／7.27 | 3.75／4.08 |
| S 5,000 | 全部專案 | 23.52／29.75（空） | 7.61／10.01 | 7.06／7.65 | 4.24／4.58 |
| M 20,000 | 一個專案 | 20.35／29.16（空） | 20.55／21.63 | 11.66／13.14 | 5.47／6.11 |
| M 20,000 | 全部專案 | 32.84／40.16（空） | 12.70／16.49 | 15.18／17.04 | 7.49／8.01 |
| L 100,000 | 一個專案 | 21.17／25.35（空） | 96.56／119.74 | 40.34／41.36 | 15.52／17.98 |
| L 100,000 | 全部專案 | 56.95／69.81（空） | 64.50／68.72 | 63.31／65.78 | 33.83／36.34 |
| L 100,000，每三筆一串 | 一個專案 | 4.22／5.28 | 96.76／102.95 | 97.78／102.76 | 5.30／5.88 |
| L 100,000，每三筆一串 | 全部專案 | 7.99／13.72 | 90.32／93.58 | 92.79／95.31 | 9.60／12.28 |

只讀索引：原本就只讀索引，走完 10 萬筆只要 5.6 毫秒，貴的是逐筆查連結。所以改成連結在 8,192 條以內時從連結的兩端出發，超過才走全部 Session，與清單本身同一個判斷。

### 搜尋不分全形半形之後的毫秒（width-fold 1f82fb90a）
合成資料 M（20,020 個 Session），併入前後交錯各跑兩輪、每輪 21 次，格內是兩輪的中位數。前三列的期間含 155,860 列改過的檔案。

| 讀取 | 併入前 | 併入後 | 分類 |
|---|---|---|---|
| 常改檔案的篩選，有符合的 | 50.3、49.7 | 92.2、91.7 | 必要 |
| 常改檔案的篩選，沒有符合的 | 20.8、21.5 | 61.7、62.0 | 必要 |
| 常改資料夾的篩選 | 488.6、489.2 | 526.3、531.4 | 必要 |
| 索引落後時的清單搜尋（直接比對全部 Session） | 283.8、295.8 | 368.1、381.8 | 必要 |

原因相同：打的字和存的字兩邊都要折寬度，少折一邊就找不到。常改檔案與資料夾的篩選原本直接比對存好的鍵，現在每列多呼叫一次共用的折疊函式；清單搜尋原本就逐欄呼叫，只多換全形字這一步。折疊在 JavaScript 裡做，讀取步數看不到它，所以只能看毫秒。width-fold 分支自己量的常改檔案篩選是 58→204 毫秒（15.5 萬列，派工會話轉述），比這裡的差距大；資料與機器狀態不同，沒有逐一對照。索引跟上之後的清單搜尋讀的是已折好的文字，查詢時不用再折存的那一邊。

## 11. 第五階段參考：還讀整列的查詢（不必核准）
這些表沒有版本欄 vv，現在沒有症狀，這次不改。以後替表加欄位，下面的讀取會跟著變大。後面是現在讀了但沒用到的欄（以文字搜尋找出，未逐一執行）。

| 表 | 沒用到的欄 |
|---|---|
| agent_read_audit | 沒找到 |
| agent_review_requests | idempotency_key |
| agent_review_request_items | decision_sequence、walk_seq |
| knowledge_candidate_requests | 沒查 |
| metadata_backfill_requests | walk_seq |
| outstanding_cleanup_request_items | source_updated_at |
| outstanding_cleanup_proposals | submission_id |
| outstanding_cleanup_proposal_evidence | 3 欄 |
| report_synthesis_requests | calendar_json、walk_seq、read_revision |
| raw_snapshots（報告整理的內容） | kind、captured_at |

## 12. 可以便宜省下的（只列出，沒有改）
| 讀取 | 現在多做的 | 改法 | 估計省下 | 依據 |
|---|---|---|---|---|
| 清理請求清單、清理內容、提議清單，以及 9 種 getContext | 「全部幾項」與「看過幾項」各走一次同一段索引 | 合成一次：`COUNT(*)` 與 `COUNT(examined_submission_id)` | 每次約 1,457–1,505 步 | 增加量是量測；能全省下是推論 |
| 清理提議清單（100 筆） | `SELECT *` 帶出沒用到的版本等欄 | 只列用到的欄 | 800 位元組 | 量測 |
| 接受候選、設定慣例、完成工作時的重算 | Knowledge 與它的來源 Session 同時在佇列，同一筆算兩次 | 同一輪裡已算過、之後沒再變的就不再算 | 每筆一次重算（約 5 次查詢） | 讀碼 |
| Agent 更新 Session 的文字、補登資料 | 「哪些字是 Agent 寫的」標記另寫一次 `UPDATE sessions`，每次都帶動這張表的觸發器 | 和同一筆交易裡的 `updated_at` 寫成一次 | 每次寫入約 911 步 | 步數是量測；能合併是讀碼 |
| 每日工作數（熱力圖） | 先算出每個 Session 的驗證狀態存成一份，再依日期數 | 直接在分組裡數 | 步數少一成到一成六（合成資料 S 90,562→81,126，M 237,250→198,426），毫秒幾乎不變 | 量測，結果逐列相同；為什麼先存一份沒有查 |
| 跨專案的決定清單 | 每個專案各問一次分組數 | 合成一句 | P 個專案少 P−1 次查詢 | 讀碼；步數沒量 |

### 兩個問過的地方
**listSessionDecisions (pending)，執行 2→6，現在 5。** 多的是：追蹤中的專案清單 1 次、每個專案的分組數 2 次、每個專案的頁面由 1 變 2 次（兩個專案）。第一頁另數等待筆數的那次已經拿掉（裁定 §1）。換來的欄位是專案名稱、該 Session 的未結事項數、第一頁總數、來源不明的筆數（#747 決定清單）；舊欄位的值與順序不變。「之後怎麼了」只對使用者要求的決定去查，Agent 自己做的決定只多比一次條件，沒有白算。

**5,000 個改過的 Session 之後的第一次讀取。** 有兩份資料的數字，不能互相相減。

| | 正式案例（第 1 節、work-baseline.json） | 拆解實驗（只用來找原因，不登記） |
|---|---|---|
| 鎖內執行 | 115,525（不變） | 120,512→115,512（基準 115,512） |
| 鎖內步 | 3,612,810→3,663,334 | 3,350,058→3,300,058（基準 3,300,006） |
| 提交 | 舊值是登記檔現值；新值 13303c8cf | 前：6438c68df；後：同一份程式只加裁定 §2 的修改（後來提交為 30dbca8b0）；基準：036b0724c |
| Node | 26.15.1 | 26.15.1 |
| 資料 | 整份讀取基準的合成資料庫，5,000 個 Session 全部標成改過；等待重算的知識頁數與已答覆的請求數沒有直接數；由多出的 44 步＝4×11 推論是 4 頁、都沒有已答覆的請求 | 1 個專案、5,001 個內容相同的 Session，其中 5,000 個改過標題；4 頁知識頁等待重算，每頁 1 筆已答覆的請求 |
| 量測範圍 | 更新全部索引，再搜尋一次；上兩列只算其中持有寫入鎖的部分 | 只有更新全部索引；上兩列同樣只算持鎖的部分 |
| 逐句 SQL 明細 | 沒有保存；只有逐提交的合計，在 `remeasure/sweep.json` | 沒有保存；執行時只印出其中兩句的次數與步數 |

兩邊鎖內執行相差 13 次：未查。資料不同，總數接近不代表是同一件事。

兩件事分開看：
1. **多出的查詢已經消掉。** 來源狀態（1896175b6）讓每個改過的 Session 多查一次，n 個就多 n 次執行、10n 步。裁定 §2 把它和原本的查詢合成一句，兩份資料都少了 5,000 次執行與 50,000 步。拆解實驗剩下比基準多 52 步，也就是每個等待的知識頁 13 步（4 頁；沒有已答覆的請求時是 11 步），用來查等待中的請求，功能需要。
2. **搜尋折疊另外加了 50,480 步。** 併入 search-fold（50b7825df）後，搜尋文字改用共用的折疊函式建立，每個 Session 約多 10 步，執行次數不變，功能需要（#659）。這一筆只在正式案例量到；拆解實驗是在併入之前做的，不含它。正式案例多的 50,524 步＝這 50,480 步＋887df1db6（讀知識頁時查等待中的請求）的 44 步。
