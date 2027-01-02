# 第四階段第三次疊合：登記總表（初稿）
版本 b5b7ecd4adb736212059d00c6c66afb8452dca72，基準 036b0724c。已併入匯入選擇與 core、備份分組、文件分支、#724 匯入英文、結案缺口的測試與讀檔形式、主幹「同一句話」（fb948129d）、介面用字（ff50d69a3）、網頁覆蓋率、來源狀態、清單總數、Agent 讀取缺口、決定清單、慣例標記、small-gaps、網頁核准項、決定後續（64fffc387）、讀不出的版本（6bc71cf62）、依據還算不算數（8fd8fd8b7）、匯入差異的同名資料（911ca15f7）、知識頁同一時刻的新工作（34d62040b）、清單與報告的真正總數（aa7c18687）、決定後續的匯入讀取（779a034f1）、匯入差異的標示（7dfa14e9f）、審查結果的頁面總數（6272b415e）、保留使用者的文字與結案規則（f675c4cff）、結案項目的去向（b7430d031）、使用者的決定清單（50ec5f117）、搜尋大小寫的統一（ab866ce16）、清單旁的總數（967b4774d、9f2419c43）、慣例標記的回答（cf303edc0）、人寫的字被換掉時的說明（0f361fa85）、依舊畫面寫入的核對（88a9f5686）、長文字遮蔽的上限（0f2843bb0）。之後的修正只重跑受影響的節。登記檔都還沒寫。

**數字的版本。** 除另有註明，本檔的數字量自 13303c8cf（等價比對量自 f7f5a5b3a）。之後又併入 width-fold（1f82fb90a），搜尋文字的投影版本由 2 變 3，所以這些不是最後要核准的值：全部分支併完後，會在同一個最終候選提交整份重量，再送核准。文字折疊（大小寫、全形半形）由 JavaScript 函式做，SQLite 的步數只算到呼叫，算不到函式裡的工作，所以重量時寫入搜尋文字的案例要一起列持鎖的毫秒。這份初稿沒有持鎖毫秒。

分類：**變好**＝執行、列、位元組、步四項都沒有變多，而且至少一項變少；有多有少就寫明拿什麼換什麼；**必要**＝換來正確總數或新功能；**放寬**＝上限變大或多一個例外；**待查**＝原因還沒查清，先不要核准。

**請先看這幾項**
| 項目 | 舊→新 | 分類 |
|---|---|---|
| listThreads 第一頁 | 步 25,391→135,384（前一稿 368,410）、位元組 59,142→127,461 | 必要（要回真正總數；毫秒見第 10 節） |
| report fixed-source／later page | 步 3,769→4,040（前一稿 13,135）、執行 12→13 | 必要；13,135 來自 899f2d605，已修，剩下的 271 步是問該頁有沒有接續的工作 |
| getReport year | 步 954,073→1,308,075（基準已 1,059,268）；其中 111,018 步是併入 aa7c18687 後另數期間內全部註記 | 必要 |
| 頁面清單成本公式 | 每筆等待中的請求 3 步，沒有上限 | 放寬 |
| read budget: timeline | 兩項例外（growth、aggregated） | 放寬 |
| session.detail 的門檻 | 例外「延到第 4 階段」（M 17,063、L 112,245 位元組）→成本公式，例外結束 | 變好（公式比例外嚴；第 5 節），待核准 |
| 匯入與匯出時間上限 | 匯入兩案由 1,500 毫秒改成同輪倍數中位數 ≤ 17；專案匯出由 360 毫秒改成 ≤ 3.2 | 待核准；GitHub 上的倍數還沒量（第 8 節） |

工作量登記（work-baseline.json）一律以 Node 26.15.1 量。0c1dee7ef 用 Node 24.24.0 量會多 160 行紅字（158 行是「沒有量到步數」），同時少掉 46 行真正的步數差異，兩份紅字不能互相比對；已寫進 docs/testing.md。

## 1. packages/storage/bench/work-baseline.json
量測：13303c8cf，Node 26.15.1，5,000 個 Session。「舊→新」的舊值是登記檔現值。「first read after 5,000 dirty documents」的資料與量測範圍，以及它和拆解實驗的差別，見第 12 節「兩個問過的地方」。

### 1a 這次改變的案例
| 案例 | 舊→新 | 原因｜分類 |
|---|---|---|
| getContext (large report source request) | 結果摘要換新；位元組 465481→465466（基準已是 465436）；列 2803→2802（基準已過期） | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 +6 步 +135；f4ad4266e 知識頁附等待中的請求筆數：位元組 +24 步 +48；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +341；3bc75174e 來源狀態改用較省的寫法：步 -205；c8ca78f63 清理請求的項目數改數現有的列，Session 刪除後才正確（9bac744f4）：步 +1,457；其餘 2 個提交合計：步 +24 — 必要 |
| report fixed-source context page | 列 55→56；位元組 97225→97233；步 3769→4040（基準已是 13135）；結果摘要換新；執行 12→13（基準已過期） | 7befae9bf 該頁有接續的工作才讀整份報告的連結：列 +1 位元組 +8 步 -9,095 — 必要；列、位元組變多，換步變少 |
| report Agent context budget | 執行 32→42（基準已是 34）；列 926→967；步 577980→789349（基準已是 640089）；結果摘要換新；位元組 304220→302856（基準已是 304252） | 46f2f04de 報告改讀整段期間，不再只讀一頁：執行 +1 列 +623 位元組 +1,134 步 +52,520；0c74a8296 每個 Session 附上建立位置：執行 +2 列 +2 位元組 +72 步 +42；d1f6706dc 只排序報告可能列出的註記：列 -615 步 -21,370；7befae9bf 該頁有接續的工作才讀整份報告的連結：列 +1 位元組 +8 步 -9,095；fbd505eed 報告附期間內全部決定與未結事項的總數：執行 +4 列 +29 位元組 -2,618 步 +64,153；035bedf0a 另數期間內全部註記：執行 +1 列 +1 位元組 +8 步 +63,010 — 必要；執行、列、步變多，換位元組變少 |
| report Agent context later page | 列 55→56；位元組 97221→97229；步 3769→4040（基準已是 13135）；結果摘要換新；執行 12→13（基準已過期） | 0c74a8296 查詢與列數沒變，樣本內容少 4 位元組（推論）：位元組 -4；7befae9bf 該頁有接續的工作才讀整份報告的連結：列 +1 位元組 +8 步 -9,095；fbd505eed 報告附期間內全部決定與未結事項的總數：位元組 +4 — 必要；列、位元組變多，換步變少 |
| getAttention (mixed sources) | 執行 62→63；位元組 35860→35900；結果摘要換新 | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：執行 +1 位元組 +8 步 +169；f4ad4266e 知識頁附等待中的請求筆數：位元組 +32 步 +60；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +62；3bc75174e 來源狀態改用較省的寫法：步 -16；其餘 2 個提交合計：步 +18 — 必要 |
| getAttention (600 Knowledge with appliesTo × 5,000 Sessions, cache miss after a write) | 步 13148→13717；結果摘要換新 | 1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +908；3bc75174e 來源狀態改用較省的寫法：步 -345；其餘 1 個提交合計：步 +6 — 必要 |
| getSessionDetail (200 architecture nodes) | 步 286→370；結果摘要換新；位元組 24204→24152 | c7d8baa15 圖表照建立順序與編號排，多讀一個排序欄位：位元組 +17 步 +27；f46f2974c 只讀畫面用到的欄位：位元組 -69 步 -5；1896175b6 Session 記下的 Knowledge 附來源狀態：步 +14；c28a063f8 決定附「之後怎麼了」：步 +6；3dab2ae7e 決定的後續要看結案的驗證還算不算數：步 +18 — 必要；步變多，換位元組變少 |
| getSessionDetailForAgent (full + revision, 200 nodes) | 結果摘要換新；位元組 24502→24450 | c7d8baa15 圖表照建立順序與編號排，多讀一個排序欄位：位元組 +17 步 +27；f46f2974c 只讀畫面用到的欄位：位元組 -69 步 -5；1896175b6 Session 記下的 Knowledge 附來源狀態：步 +14；c28a063f8 決定附「之後怎麼了」：步 +6；3dab2ae7e 決定的後續要看結案的驗證還算不算數：步 +18 — 必要；步變多，換位元組變少 |
| getSessionDetailForAgent (unchanged knownRevision, 200 nodes) | 結果摘要換新；位元組 24502→24450 | c7d8baa15 圖表照建立順序與編號排，多讀一個排序欄位：位元組 +17 步 +27；f46f2974c 只讀畫面用到的欄位：位元組 -69 步 -5；1896175b6 Session 記下的 Knowledge 附來源狀態：步 +14；c28a063f8 決定附「之後怎麼了」：步 +6；3dab2ae7e 決定的後續要看結案的驗證還算不算數：步 +18 — 必要；步變多，換位元組變少 |
| getSessionProjection (completion, 200 nodes omitted) | 結果摘要換新；位元組 24705→24653 | c7d8baa15 圖表照建立順序與編號排，多讀一個排序欄位：位元組 +17 步 +27；f46f2974c 只讀畫面用到的欄位：位元組 -69 步 -5；1896175b6 Session 記下的 Knowledge 附來源狀態：步 +14；c28a063f8 決定附「之後怎麼了」：步 +6；3dab2ae7e 決定的後續要看結案的驗證還算不算數：步 +18；其餘 1 個提交合計：步 +1 — 必要；步變多，換位元組變少 |
| getSessionProjection (handoff, 200 nodes omitted) | 結果摘要換新；位元組 24719→24667 | c7d8baa15 圖表照建立順序與編號排，多讀一個排序欄位：位元組 +17 步 +27；f46f2974c 只讀畫面用到的欄位：位元組 -69 步 -5；1896175b6 Session 記下的 Knowledge 附來源狀態：步 +14；c28a063f8 決定附「之後怎麼了」：步 +12；3dab2ae7e 決定的後續要看結案的驗證還算不算數：步 +30；其餘 1 個提交合計：步 +1 — 必要；步變多，換位元組變少 |
| getSessionProjection (selected native source) | 步 365→428；結果摘要換新；位元組 24676→24624 | c7d8baa15 圖表照建立順序與編號排，多讀一個排序欄位：位元組 +17 步 +27；f46f2974c 只讀畫面用到的欄位：位元組 -69 步 -5；1896175b6 Session 記下的 Knowledge 附來源狀態：步 +14；c28a063f8 決定附「之後怎麼了」：步 +6；3dab2ae7e 決定的後續要看結案的驗證還算不算數：步 +18；其餘 1 個提交合計：步 +1 — 必要；步變多，換位元組變少 |
| listSessionsForAgent (all projects, Agent budget) | 執行 4→5；列 74→75；位元組 40168→40176；步 7613→22670；結果摘要換新 | 4ea04ddd2 Agent 清單第一頁附真正總數：執行 +1 列 +1 位元組 +8 步 +15,048；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：步 +9 — 必要 |
| getReport week | 執行 21→30（基準已是 22）；列 369→402；位元組 76722→80896（基準已是 76786）；步 52362→65753（基準已是 55437）；結果摘要換新 | 46f2f04de 報告改讀整段期間，不再只讀一頁：執行 +1 列 +31 位元組 +1,135 步 +2,515；d1f6706dc 只排序報告可能列出的註記：列 -23 步 +1,285；fbd505eed 報告附期間內全部決定與未結事項的總數：執行 +6 列 +24 位元組 +2,967 步 +3,635；035bedf0a 另數期間內全部註記：執行 +1 列 +1 位元組 +8 步 +2,881 — 必要 |
| getReport (in-progress verification) | 執行 22→29（基準已是 23）；列 207→238；位元組 41185→45254（基準已是 41217）；步 24720→33113（基準已是 26359）；結果摘要換新 | 46f2f04de 報告改讀整段期間，不再只讀一頁：執行 +1 列 +15 位元組 +1,134 步 +1,473；d1f6706dc 只排序報告可能列出的註記：列 -7 步 +977；fbd505eed 報告附期間內全部決定與未結事項的總數：執行 +4 列 +22 位元組 +2,895 步 +2,677；035bedf0a 另數期間內全部註記：執行 +1 列 +1 位元組 +8 步 +1,627 — 必要 |
| getReport month | 執行 21→30（基準已是 22）；列 632→686；位元組 165647→172767（基準已是 165711）；步 169737→216878（基準已是 182054）；結果摘要換新 | 46f2f04de 報告改讀整段期間，不再只讀一頁：執行 +1 列 +142 位元組 +1,135 步 +10,446；d1f6706dc 只排序報告可能列出的註記：列 -134 步 -1,175；fbd505eed 報告附期間內全部決定與未結事項的總數：執行 +6 列 +45 位元組 +5,913 步 +12,874；035bedf0a 另數期間內全部註記：執行 +1 列 +1 位元組 +8 步 +12,679 — 必要 |
| getReport year | 執行 21→30（基準已是 22）；列 960→1014；位元組 267760→274879（基準已是 267824）；步 954073→1308075（基準已是 1059268）；結果摘要換新 | 46f2f04de 報告改讀整段期間，不再只讀一頁：執行 +1 列 +1,246 位元組 +1,134 步 +89,992；d1f6706dc 只排序報告可能列出的註記：列 -1,238 步 -47,558；fbd505eed 報告附期間內全部決定與未結事項的總數：執行 +6 列 +45 位元組 +5,913 步 +95,355；035bedf0a 另數期間內全部註記：執行 +1 列 +1 位元組 +8 步 +111,018 — 必要 |
| getActivity (year)（量自 5883a751b，對照 73b2d66e3） | 位元組 7076→9996；步 63653→147980；結果摘要換新；執行、列不變 | 2e55a8add 每天另附「其中進行中的」筆數，每個 Session 要讀出驗證狀態：步 +84,327（每個 Session 約 17 步）、位元組 +2,920 — 必要；熱力圖與週列的數字原本和點開的清單不一致。專案多時反而較省：合成資料 S（10 個專案）步 122,109→90,562、4.04→2.59 毫秒，M（20 個專案）247,037→237,250、8.49→5.96 毫秒 |
| listProjectDataCounts (each project's Sessions, Knowledge and pages)（量自 5883a751b，對照 73b2d66e3） | 位元組 120→136；步 15208→15239；結果摘要換新；執行、列不變 | 79fd99485 每個專案另附作廢的工作筆數：步 +31、位元組 +16 — 必要；專案卡片與刪除前的說明要分清清單裡有的和刪除會帶走的 |
| first read after 5,000 dirty documents | 步 3781765→3832289；鎖內步 3612810→3663334 | 1896175b6 每個改過的 Session 另查一次以它為來源的 Knowledge：執行 +5,000 步 +50,000；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -5,000 步 -50,000；50b7825df Session 的搜尋文字改用共用的大小寫折疊函式建立（#659）：步 +50,480；其餘 1 個提交合計：步 +44 — 必要 |
| getContext with knowledge backlog (cold token) | 結果摘要換新；位元組 466034→466019（基準已是 465989）；列 2823→2822（基準已過期） | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 +6 步 +135；f4ad4266e 知識頁附等待中的請求筆數：位元組 +24 步 +48；fbd505eed 挑選候選時，有缺口的驗證不再當成通過：步 +1,122；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +341；3bc75174e 來源狀態改用較省的寫法：步 -205；c8ca78f63 清理請求的項目數改數現有的列，Session 刪除後才正確（9bac744f4）：步 +1,457；其餘 2 個提交合計：步 +24 — 必要 |
| getContext with knowledge backlog (warm token) | 結果摘要換新；位元組 465481→465466（基準已是 465436）；列 2803→2802（基準已過期） | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 +6 步 +135；f4ad4266e 知識頁附等待中的請求筆數：位元組 +24 步 +48；fbd505eed 挑選候選時，有缺口的驗證不再當成通過：步 +1,122；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +341；3bc75174e 來源狀態改用較省的寫法：步 -205；c8ca78f63 清理請求的項目數改數現有的列，Session 刪除後才正確（9bac744f4）：步 +1,457；其餘 2 個提交合計：步 +24 — 必要 |
| getContext (project with pages) | 結果摘要換新；位元組 465481→465466（基準已是 465436）；列 2803→2802（基準已過期） | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 +6 步 +135；f4ad4266e 知識頁附等待中的請求筆數：位元組 +24 步 +48；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +341；3bc75174e 來源狀態改用較省的寫法：步 -205；c8ca78f63 清理請求的項目數改數現有的列，Session 刪除後才正確（9bac744f4）：步 +1,457；其餘 2 個提交合計：步 +24 — 必要 |
| getContext (related pending items) | 結果摘要換新；位元組 1267431→1267396（基準已是 1267386）；列 9067→9066（基準已過期） | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 +2 步 +66；f4ad4266e 知識頁附等待中的請求筆數：位元組 +8 步 +15；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +490；3bc75174e 來源狀態改用較省的寫法：步 -290；c8ca78f63 清理請求的項目數改數現有的列，Session 刪除後才正確（9bac744f4）：步 +1,457；其餘 2 個提交合計：步 +48 — 必要 |
| finalizeSession (related pending reminder) | 執行 24→27（基準已是 26）；鎖內執行 11→13（基準已是 12）；結果摘要換新；列 777→779（基準已過期）；位元組 97445→97461（基準已過期） | c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：步 +24；c8ca78f63 只排進投影會讀的變更（a69176921）：步 -13；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 步 +11；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：步 +9；其餘 1 個提交合計：步 -2 — 必要 |
| finalizeSession (changed files, Knowledge review) | 執行 148→151（基準已是 150）；鎖內執行 125→127（基準已是 126）；結果摘要換新；列 966→968（基準已過期）；位元組 128471→128487（基準已過期） | c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：步 +24；1896175b6 寫入時另查以這個 Session 為來源的 Knowledge：執行 +1 步 +29；3bc75174e 來源狀態改用較省的寫法：步 -3；c8ca78f63 只排進投影會讀的變更（a69176921）：步 -13；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 步 +11；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：步 +9；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -1 步 -10；其餘 1 個提交合計：步 -2 — 必要 |
| listKnowledgePages (staleness) | 位元組 14554→14594；步 447→655；結果摘要換新 | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 +8 步 +136；f4ad4266e 知識頁附等待中的請求筆數：位元組 +32 步 +64 — 必要 |
| finalizeSession (knowledge page reminder) | 執行 24→27（基準已是 26）；鎖內執行 11→13（基準已是 12）；結果摘要換新；列 781→783（基準已過期）；位元組 97772→97788（基準已過期） | c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：步 +24；c8ca78f63 只排進投影會讀的變更（a69176921）：步 -13；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 步 +11；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：步 +9；其餘 1 個提交合計：步 -2 — 必要 |
| MCP guarded finalize (schema check) | 執行 25→28（基準已是 27）；鎖內執行 11→13（基準已是 12）；結果摘要換新；列 782→784（基準已過期）；位元組 97788→97804（基準已過期） | c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：步 +24；c8ca78f63 只排進投影會讀的變更（a69176921）：步 -13；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 步 +11；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：步 +9；其餘 1 個提交合計：步 -2 — 必要 |
| getKnowledgePageContext (review) | 位元組 31298→31300；步 4172→4471；結果摘要換新 | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 -6 步 +32；0c74a8296 每個 Session 附上建立位置：步 +246；f4ad4266e 知識頁附等待中的請求筆數：位元組 +8 步 +15 — 必要 |
| getKnowledgePageContext (review-only) | 位元組 36231→36233；步 5001→5300；結果摘要換新 | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 -6 步 +32；0c74a8296 每個 Session 附上建立位置：步 +246；f4ad4266e 知識頁附等待中的請求筆數：位元組 +8 步 +15 — 必要 |
| getKnowledgePageContext (review, cursor near newest) | 位元組 14280→14282；步 2324→2477；結果摘要換新 | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 -6 步 +32；0c74a8296 每個 Session 附上建立位置：步 +100；f4ad4266e 知識頁附等待中的請求筆數：位元組 +8 步 +15 — 必要 |
| listSessionDecisions (pending) | 執行 2→5；列 501→503；位元組 11001→12380；步 17584→30665；結果摘要換新 | c7d8baa15 新資料表與版本欄位（schema 95–97）：位元組 +850 步 +225；f46f2974c 只讀畫面用到的欄位：位元組 -850 步 -225；b36331a86 決定清單改成跨專案合併的分頁，附總數、專案名稱、該 Session 未結事項數與來源不明筆數（#747）：執行 +4 列 +4 位元組 +1,395 步 +12,810；c28a063f8 決定附「之後怎麼了」，並分開數各種來源：列 -1 位元組 -8 步 +5,790；30dbca8b0 第一頁列出全部等待項目時，只數一次（裁定 §1）：執行 -1 列 -1 位元組 -8 步 -5,541；其餘 1 個提交合計：步 +22 — 必要 |
| listOutstandingCleanupRequests (page 5) | 步 3440→4947 | c8ca78f63 清理請求的項目數改數現有的列，Session 刪除後才正確（9bac744f4）：步 +1,505 — 必要 |
| getOutstandingCleanupContext (first page) | 步 7256→8795；結果摘要換新 | 0c74a8296 每個 Session 附上建立位置：步 +9；c8ca78f63 清理請求的項目數改數現有的列，Session 刪除後才正確（9bac744f4）：步 +1,457 — 必要 |
| listOutstandingCleanupProposals (page 100) | 位元組 103222→104022；步 12265→13924；結果摘要換新 | c8ca78f63 清理請求的項目數改數現有的列，Session 刪除後才正確（9bac744f4）：步 +1,457；3dab2ae7e 每筆提議多帶版本與依據筆數（migration 99）：位元組 +800 步 +200 — 必要 |
| recall evaluator (snapshot + MCP recall/context) | 列 8925→9006（基準已是 8946）；位元組 1386513→1390037（基準已是 1387190）；鎖內步 361905→371637；結果摘要換新；執行 330→328；寫入 10039→10034；鎖內執行 41→36 | 887df1db6 樣本多了更新請求的資料表：列 +8 位元組 +637 步 +279；0c74a8296 樣本多了建立位置，讀取稽核少寫 5 列：執行 -2 列 +36 位元組 +1,522 步 +123；c7d8baa15 樣本的資料表與索引變多，完整性檢查與清稽核都多走：列 +7 位元組 +82 步 +18,171；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +760；3bc75174e 來源狀態改用較省的寫法：步 -460；c8ca78f63 只排進投影會讀的變更（a69176921），樣本較小：步 -22,727；c28a063f8 schema 97 的 migration 紀錄多一列：列 +3 位元組 +24 步 +517；175d31f06 schema 98 的 migration 紀錄多一列：列 +3 位元組 +24 步 +17；3dab2ae7e schema 99 的 migration 紀錄多一列：列 +3 位元組 +144 步 +212；98d13550a 資料庫結構檢查多列兩個索引名稱（#747）：位元組 +153 步 +16；3da51096e 資料庫結構檢查多比對一段名稱（#747）：位元組 +261 步 -4；其餘 1 個提交合計：步 +36 — 必要；列、位元組變多，換執行、步變少 |
| getGraph (10-Knowledge project beside 30,000 Knowledge, first page) | 執行 23→24；結果摘要換新 | 887df1db6 查詢沒變也沒變多；樣本資料換了，差幾步（推論）：步 -4；3dab2ae7e 查來源 Session 的狀態，圖上才能標出：執行 +1 步 +41 — 必要 |
| getGraph (200 tracked projects, 600 Knowledge citing no Session, first page) | 執行 619→620；結果摘要換新 | 887df1db6 查詢沒變也沒變多；樣本資料換了，差幾步（推論）：步 +175；3dab2ae7e 查來源 Session 的狀態，圖上才能標出：執行 +1 步 +41 — 必要 |
| getHotspots (files) | 執行 25→26；列 216→217；位元組 17878→17886；步 8782→9236；結果摘要換新 | 035bedf0a 附全部檔案或資料夾的數目：執行 +1 列 +1 位元組 +8 步 +454 — 必要 |
| getHotspots (directories, month) | 位元組 23503→24303；步 124532→127085；結果摘要換新 | 035bedf0a 附全部檔案或資料夾的數目：位元組 +800 步 +2,553 — 必要 |
| getSessionDetail (next steps) | 步 301→398；結果摘要換新 | c7d8baa15 圖表照建立順序與編號排，多讀一個排序欄位：步 +4；1896175b6 Session 記下的 Knowledge 附來源狀態：步 +14；c28a063f8 決定附「之後怎麼了」：步 +6；3dab2ae7e 決定的後續要看結案的驗證還算不算數：步 +18；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：步 +9 — 必要 |
| searchKnowledge (possibly stale only) | 步 8215→8489；結果摘要換新；列 312→311（基準已過期）；位元組 26079→26034（基準已過期） | 1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +630；3bc75174e 來源狀態改用較省的寫法：步 -341；其餘 1 個提交合計：步 +6 — 必要 |
| listThreads (first page) | 列 458→1150；位元組 59142→127461；步 25391→135384；結果摘要換新；執行 508→292 | d2396a8c1 第一頁回真正總數，不再只算一個窗口：執行 -216 列 +692 位元組 +68,319 步 +342,779；4f5114031 連結少時從連結兩端數，不走完所有 Session：步 -233,026；其餘 2 個提交合計：互相抵銷 — 必要；列、位元組、步變多，換執行變少 |
| compareBackup (5,000 Sessions) | 列 10202→10224（基準已是 10212）；位元組 504326→504502（基準已是 504406） | 887df1db6 更新請求的新資料表在兩邊各算一次（migration 94）：列 +2 位元組 +16 步 +6；c7d8baa15 新資料表與版本欄位（schema 95–97）：列 +4 位元組 +32 步 +12；c28a063f8 schema 97 的 migration 紀錄多一列：列 +2 位元組 +16 步 +6；175d31f06 schema 98 的 migration 紀錄多一列：列 +2 位元組 +16 步 +6；3dab2ae7e schema 99 的 migration 紀錄多一列：列 +2 位元組 +16 步 +6 — 必要 |
| getFileHistory (3 paths) | 位元組 8889→9025；結果摘要換新 | 0c74a8296 每個 Session 附上建立位置：步 +17；f4ad4266e 每筆歷史附驗證狀態：位元組 +136 步 +263 — 必要 |
| agentReview (500 pending decisions: snapshot, first context page) | 位元組 154339→176852（基準已是 176820）；步 318743→328938（基準已是 326418）；鎖內步 259915→273815（基準已是 271812）；結果摘要換新；列 904→1390（基準已過期）；執行 582→580（基準已過期）；鎖內執行 557→555（基準已過期） | c7d8baa15 匯入 core 的版本欄位跟著 `SELECT *` 讀出來（之後 f46f2974c 拿掉）：位元組 +10,659 步 +1,630；f46f2974c 只讀畫面用到的欄位：位元組 -10,659 步 -1,127；c8ca78f63 審查請求附項目數，刪除後才正確（9bac744f4）：位元組 +32 步 +2,004；其餘 5 個提交合計：步 +13 — 必要 |
| agentReview (200 possibly stale Knowledge: snapshot, first context page) | 執行 310→320（基準已是 315）；列 2232→2260（基準已是 2230）；位元組 220019→221143（基準已是 220003）；步 175431→180098；鎖內執行 280→290（基準已是 285）；結果摘要換新 | 0c74a8296 每個 Session 附上建立位置：執行 +5 列 +30 位元組 +1,108 步 +298；c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：步 +203；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +6,576；3bc75174e 來源狀態改用較省的寫法：步 -3,928；c8ca78f63 審查請求附項目數，刪除後才正確（9bac744f4）：位元組 +32 步 +804；其餘 1 個提交合計：步 +37 — 必要 |
| listAgentReviewedKnowledge (200 standing verdicts) | 步 49046→51065；結果摘要換新 | 1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +5,414；3bc75174e 來源狀態改用較省的寫法：步 -3,400；其餘 1 個提交合計：步 +6 — 必要 |
| searchKnowledge (200 x 30 x 1,000-char appliesTo, 8 near-miss words) | 結果摘要換新；步 74773→8185 | d2396a8c1 網頁搜尋讀每一筆 Knowledge，不再逐筆計算文字大小（de4077fed）：步 -33,600；50b7825df Knowledge 的字改由一次 JS 函式比對整筆（#659），工作移進步數算不到的地方：步 -34,839；其餘 3 個提交合計：步 +570 — 必要；步數變少的部分是工作移進 JS，不算變好 |
| searchKnowledgeCompactForAgent (200 x 30 x 1,000-char appliesTo, page of 100) | 執行 4→5；列 104→105；步 3215→4874；結果摘要換新；位元組 15481→14681 | 4ea04ddd2 Agent 清單第一頁附真正總數：執行 +1 列 +1 位元組 +8 步 +624；1896175b6 每筆 Knowledge 附來源狀態；標記換格式，每列少 8 位元組：位元組 -808 步 +2,747；3bc75174e 來源狀態改用較省的寫法：步 -1,718；其餘 1 個提交合計：步 +6 — 必要；執行、列、步變多，換位元組變少 |
| searchKnowledge (staleness, Knowledge newer than 5,000 Sessions, project-wide breadth) | 結果摘要換新；步 19660→7087；列 213→212（基準已過期）；位元組 413764→411693（基準已過期） | d2396a8c1 網頁搜尋讀每一筆 Knowledge，不再逐筆計算文字大小（de4077fed）：步 -8,526；50b7825df Knowledge 的字改由一次 JS 函式比對整筆（#659），工作移進步數算不到的地方：步 -4,057；其餘 3 個提交合計：步 +31 — 必要；步數變少的部分是工作移進 JS，不算變好 |
| searchKnowledge (staleness, 2,000 Sessions of 50 distinct files, page 20) | 步 2074→2293；結果摘要換新 | 1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +554；3bc75174e 來源狀態改用較省的寫法：步 -340；其餘 2 個提交合計：步 +5 — 必要 |
| searchKnowledge (15-star glob over long paths, decided or stopped at the match ceiling) | 步 1533→1754；結果摘要換新 | 1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +554；3bc75174e 來源狀態改用較省的寫法：步 -340；其餘 2 個提交合計：步 +7 — 必要 |
| searchKnowledgePages (words in page text) | 執行 1→3；列 4→8；位元組 12237→12497；步 99→226；結果摘要換新 | 9ea22c9d4 搜尋頁面附總數與來源待確認標記：執行 +2 列 +4 位元組 +260 步 +127 — 必要 |
| finalizeSession (changed files, no Knowledge waiting) | 執行 132→135（基準已是 134）；鎖內執行 110→112（基準已是 111）；結果摘要換新；列 865→867（基準已過期）；位元組 124527→124543（基準已過期） | c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：步 +24；1896175b6 寫入時另查以這個 Session 為來源的 Knowledge：執行 +1 步 +10；c8ca78f63 只排進投影會讀的變更（a69176921）：步 -13；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 步 +11；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：步 +9；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -1 步 -10；其餘 1 個提交合計：步 -2 — 必要 |
| getKnowledgePageContext (never written, read on) | 位元組 52633→52771；步 11391→12006；結果摘要換新 | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 +258 步 +116；0c74a8296 每個 Session 附上建立位置：步 +487；397333413 量測樣本先結清更新請求（只改樣本，產品沒變）：位元組 -136 步 -24；f4ad4266e 知識頁附等待中的請求筆數：位元組 +16 步 +36 — 必要 |
| daily: Session edits | 執行 363→415（基準已是 376）；列 261→266（基準已是 270）；位元組 36686→38631（基準已是 36814）；步 60884→77384（基準已是 64471）；寫入 302→329（基準已是 298）；鎖內執行 268→318（基準已是 279）；鎖內步 57563→73946（基準已是 61139）；結果摘要換新 | c7d8baa15 每次改內容記一次「這台改了幾次」；改圖另讀整組圖表：執行 +24 位元組 -230 步 +4,023；f46f2974c 只讀畫面用到的欄位：位元組 -229 步 -13；fbd505eed 修改的回覆另數相連的工作（035bedf0a 之後拿掉）：執行 +2 列 +2 位元組 +16 步 +113；1896175b6 寫入時另查以這個 Session 為來源的 Knowledge：執行 +5 步 +92；c8ca78f63 只排進投影會讀的變更（a69176921）：列 -6 位元組 -376 步 -1,821；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +6 列 +2 位元組 +69 步 +213；175d31f06 改寫版本前先確認它讀得出來（migration 98）：步 +3,918；035bedf0a 相連的工作數改用清單附的總數，不再另數（490ffafb8）：執行 -2 列 -2 位元組 -16 步 -113；09d39ca46 結案時另讀內容與驗證最後由誰改：執行 +21 列 +30 位元組 +2,146 步 +1,854；369aefdc5 寫入前核對畫面看到的版本（#747）：執行 +1 步 +9；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -5 步 -50；98d13550a Agent 的寫入另記「哪些字是 Agent 寫的」，換掉人寫的字時才說得出來（#747）；標記自成一次寫入，每次約 911 步：執行 +1 列 -16 位元組 +2,095 步 +4,733；d915fb82a 存檔的每一段自己讀一次紀錄列，請求指紋隨那一列帶出，不再另查（#747）：執行 -14 列 -14 位元組 -1,658 步 -156；其餘 5 個提交合計：步 +111 — 必要；執行、位元組、步變多，換列變少 |
| daily: evidence and diagrams | 執行 90→105（基準已是 92）；列 64→75（基準已是 66）；位元組 11965→13024（基準已是 11981）；步 15484→18390；寫入 80→85；鎖內執行 58→72（基準已是 59）；鎖內步 14563→17468 | c7d8baa15 每次改內容記一次「這台改了幾次」；改圖另讀整組圖表：執行 +12 列 +9 位元組 +1,600 步 +1,749；f46f2974c 只讀畫面用到的欄位：位元組 -557 步 -40；c8ca78f63 只排進投影會讀的變更（a69176921）：步 -228；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 步 +11；175d31f06 改寫版本前先確認它讀得出來（migration 98）：步 +1,180；其餘 4 個提交合計：步 +4 — 必要 |
| daily: Knowledge kept | 執行 470→499（基準已是 484）；列 519→535（基準已是 529）；位元組 43886→44067（基準已是 43566）；步 35686→41240（基準已是 38071）；鎖內執行 323→351（基準已是 336）；鎖內步 30615→36108（基準已是 32996）；寫入 165→174（基準已過期） | c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：執行 +4 列 +1 位元組 +146 步 +751；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：執行 +10 列 +8 步 +1,657；3bc75174e 來源狀態改用較省的寫法：步 -375；c8ca78f63 只排進投影會讀的變更（a69176921）：列 -5 位元組 -290 步 -659；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 步 +11；175d31f06 改寫版本前先確認它讀得出來（migration 98）：步 +671；3dab2ae7e 來源還算不算數改用同一個判斷：步 +216；09d39ca46 結案時另讀內容與驗證最後由誰改：執行 +1 步 +889；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -2 列 +1 位元組 +36 步 -32；98d13550a 更新 Knowledge 時從修改紀錄判斷換掉的字是誰寫的（#747）：執行 +2 列 +2 位元組 +617 步 +31；909c2df31 換掉的字是誰寫的，改成照紀錄順序一次讀出，少一次定位（#747）：執行 -1 列 -1 位元組 -8 步 -14；其餘 4 個提交合計：步 +23 — 必要 |
| daily: Knowledge candidates | 執行 153→165（基準已是 159）；列 164→170（基準已是 168）；位元組 21822→22141（基準已是 21918）；步 15052→16382；鎖內執行 98→105（基準已是 99）；鎖內步 12145→13425；寫入 49→48 | f4ad4266e 接受 Knowledge 前確認來源沒作廢：執行 +1 列 +1 位元組 +8 步 +17；7126a8b63 同一次讀取裡，來源與專案清單只問一次：執行 -1 列 -1 位元組 -8 步 -17；c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：位元組 +136 步 +729；f46f2974c 只讀畫面用到的欄位：位元組 -200 步 -16；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：執行 +6 列 +4 位元組 +355 步 +282；c8ca78f63 只排進投影會讀的變更（a69176921）：列 -3 位元組 -177 步 -461；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 列 +1 位元組 +45 步 +29；175d31f06 改寫版本前先確認它讀得出來（migration 98）：步 +354；3dab2ae7e 候選與審查的來源不在了就不算（migration 99）：位元組 +64 步 +235；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -1 步 -10；其餘 7 個提交合計：步 -6 — 必要 |
| daily: Agent review | 執行 264→273（基準已是 269）；列 256→258（基準已是 253）；步 18699→20700；寫入 66→71；鎖內執行 160→167（基準已是 163）；鎖內步 14638→16142；位元組 21859→21796（基準已是 21583） | 0c74a8296 每個 Session 附上建立位置：執行 +1 列 +1 位元組 +36 步 +20；f4ad4266e 接受 Knowledge 前確認來源沒作廢：執行 +1 列 +1 位元組 +8 步 +17；c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：位元組 +153 步 +897；f46f2974c 只讀畫面用到的欄位：位元組 -153 步 -11；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：執行 +2 列 +1 步 +313；c8ca78f63 審查請求附項目數（9bac744f4）：位元組 +64 步 +2；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 列 +2 位元組 +65 步 +86；175d31f06 改寫版本前先確認它讀得出來（migration 98）：步 +477；13446bc54 審查結果附頁面總數：位元組 +40 步 +90；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -1 步 -10；其餘 7 個提交合計：步 -13 — 必要 |
| daily: next steps and their cleanup | 執行 187→195（基準已是 191）；列 166→180（基準已是 170）；位元組 37256→37895（基準已是 37288）；步 24953→26316；鎖內執行 109→115（基準已是 111）；鎖內步 20156→21376；結果摘要換新；寫入 132→118 | c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：步 +977；c8ca78f63 只排進投影會讀的變更（a69176921）；清理請求改數現有的列（9bac744f4）：列 +4 位元組 +88 步 -1,184；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +3 列 +5 位元組 +120 步 +58；175d31f06 改寫版本前先確認它讀得出來（migration 98）：步 +780；3dab2ae7e 決定的後續要看結案的驗證還算不算數：位元組 +8 步 +6；09d39ca46 結案時另讀內容與驗證最後由誰改：步 +187；369aefdc5 寫入前核對畫面看到的版本（#747）：執行 +1 列 +1 位元組 +239 步 +57；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：位元組 +152 步 +411；其餘 3 個提交合計：步 +29 — 必要 |
| daily: Knowledge page saved | 執行 846→876（基準已是 855）；列 1202→1213（基準已是 1211）；位元組 91561→91942（基準已是 91633）；步 59110→62925；寫入 233→237；鎖內執行 607→632（基準已是 612）；鎖內步 50826→54623；結果摘要換新 | 887df1db6 更新請求逐筆保存、逐筆結清（migration 94）：執行 +4 列 +1 位元組 +187 步 +1,118；f4ad4266e 知識頁附等待中的請求筆數：位元組 +136 步 +265；47589047f 知識頁版本只有一個順序，存檔時多查最大時間：執行 +3 列 +3 位元組 +72 步 +93；c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：執行 +9 位元組 +102 步 +1,268；1896175b6 寫入時另查以這個 Session 為來源的 Knowledge：執行 +4 步 +40；c8ca78f63 只排進投影會讀的變更（a69176921）：列 -3 位元組 -204 步 -501；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +3 步 +33；175d31f06 改寫版本前先確認它讀得出來（migration 98）：步 +1,108；09d39ca46 結案時另讀內容與驗證最後由誰改：執行 +2 列 +1 位元組 +16 步 +57；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -4 步 -40；其餘 6 個提交合計：步 +143 — 必要 |
| daily: context of more Knowledge pages than it shows | 位元組 30819→30859；步 3196→3359 | 887df1db6 讀知識頁時從請求表查等待中的請求（migration 94）：位元組 +8 步 +152；f4ad4266e 知識頁附等待中的請求筆數：位元組 +32 步 +60；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：步 +17；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：步 +18；其餘 2 個提交合計：步 +5 — 必要 |
| daily: report written | 執行 180→196（基準已是 184）；列 261→302（基準已是 263）；位元組 49783→54030（基準已是 49875）；步 19484→24554（基準已是 21250）；鎖內執行 100→114（基準已是 103）；鎖內步 17304→22374（基準已是 19070）；結果摘要換新；寫入 37→34 | d2396a8c1 連結與來源改成一次讀完：執行 -3 列 -3 位元組 -374 步 -158；46f2f04de 報告改讀整段期間，不再只讀一頁：執行 +1 列 +8 位元組 +1,236 步 +669；d1f6706dc 只排序報告可能列出的註記：步 +549；7befae9bf 該頁有接續的工作才讀整份報告的連結：列 +1 位元組 +8 步 +140；fbd505eed 報告附期間內全部決定與未結事項的總數：執行 +8 列 +30 位元組 +9,942 步 +2,767；1896175b6 寫入時另查以這個 Session 為來源的 Knowledge：執行 +3 列 +1 位元組 +8 步 +50；2b92377bd 報告的決定只帶編號走訪，不搬整列 Session：位元組 -6,665 步 -576；c8ca78f63 只排進投影會讀的變更（a69176921）：列 -1 位元組 -56 步 -284；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 步 +17；035bedf0a 每份報告附建立時間：位元組 +24 步 +1；09d39ca46 結案時另讀內容與驗證最後由誰改：執行 +1 列 +7 位元組 +1,472 步 +278；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -1 步 -10；98d13550a 存報告時查前一版有沒有使用者寫的字（#747）：執行 +1 列 -5 位元組 -1,448 步 -220；3da51096e 作廢前預覽多算待確認的 Knowledge 候選、列出被取代的規則，結案項目也算進清理審查以它為證據的（#747）：執行 +1 列 +1 位元組 +8 步 +49；其餘 5 個提交合計：步 +32 — 必要 |
| daily: metadata backfill | 執行 147→155（基準已是 151）；步 33224→35311；寫入 53→58；鎖內執行 94→101（基準已是 97）；鎖內步 27475→29556；列 159→148（基準已是 163）；位元組 58467→51185（基準已是 58499） | c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：執行 +3 位元組 +34 步 +507；c8ca78f63 只排進投影會讀的變更（a69176921）：步 -149；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 步 +11；175d31f06 改寫版本前先確認它讀得出來（migration 98）：步 +566；035bedf0a 缺口數改成一次數完，建立請求時少掃一次：執行 -1 列 -15 位元組 -7,565 步 -333；09d39ca46 結案時另讀內容與驗證最後由誰改：執行 +2 步 +33；98d13550a Agent 的寫入另記「哪些字是 Agent 寫的」，換掉人寫的字時才說得出來（#747）；標記自成一次寫入，每次約 911 步：執行 +1 列 +2 位元組 +362 步 +903；d915fb82a 存檔的每一段自己讀一次紀錄列，請求指紋隨那一列帶出，不再另查（#747）：執行 -2 列 -2 位元組 -145 步 -22；其餘 2 個提交合計：步 -5 — 必要；執行、步變多，換列、位元組變少 |
| daily: reminder hidden and shown again | 執行 101→104（基準已是 103）；列 98→101（基準已是 100）；位元組 8398→8454（基準已是 8414）；步 6498→6732；寫入 22→23；鎖內執行 52→54（基準已是 53）；鎖內步 4367→4600；結果摘要換新 | 887df1db6 查詢沒變也沒變多；樣本資料換了，差幾步（推論）：步 -10；c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：步 +156；1896175b6 寫入時另查以這個 Session 為來源的 Knowledge：執行 +1 步 +10；c8ca78f63 只排進投影會讀的變更（a69176921）：步 -13；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +1 列 +1 位元組 +40 步 +29；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：步 +9；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -1 步 -10；其餘 2 個提交合計：步 -2 — 必要 |
| daily: Session continued and read by an Agent | 執行 256→276（基準已是 266）；列 215→227（基準已是 225）；位元組 25841→27272（基準已是 26518）；步 19318→20618；鎖內執行 125→137（基準已是 130）；鎖內步 14564→15575（基準已是 14968）；寫入 77→76 | 0c74a8296 每個 Session 附上建立位置：執行 +3 列 +3 位元組 +108 步 +59；c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：執行 +3 列 +1 位元組 +243 步 +650；f46f2974c 只讀畫面用到的欄位：位元組 -315 步 -21；fbd505eed 修改的回覆另數相連的工作（035bedf0a 之後拿掉）：執行 +1 列 +1 位元組 +8 步 +75；1896175b6 寫入時另查以這個 Session 為來源的 Knowledge：執行 +4 步 +82；c8ca78f63 只排進投影會讀的變更（a69176921）：列 -2 位元組 -130 步 -394；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +4 步 +74；175d31f06 改寫版本前先確認它讀得出來（migration 98）：步 +368；3dab2ae7e 來源還算不算數改用同一個判斷：步 +78；035bedf0a 相連的工作數改用清單附的總數，不再另數（490ffafb8）：執行 -1 列 -1 位元組 -8 步 -75；09d39ca46 結案時另讀內容與驗證最後由誰改：執行 +2 步 +27；30dbca8b0 「記下它的」與「以它為來源的」Knowledge 合成一次查詢（裁定 §2）：執行 -4 步 -40；98d13550a 查詢沒變；樣本裡少了幾筆歷史事件或多了標記欄的內容（#747，推論）：執行 -1 列 +1 位元組 +1,029 步 -21；d915fb82a 存檔的每一段自己讀一次紀錄列，請求指紋隨那一列帶出，不再另查（#747）：執行 -1 列 -1 位元組 -181 步 -12；其餘 3 個提交合計：步 +26 — 必要 |
| daily: projects and Sessions around a Session | 執行 549→558（基準已是 555）；位元組 83424→83477（基準已是 83472）；鎖內執行 393→399（基準已是 396）；結果摘要換新；列 689→695（基準已過期） | 887df1db6 查詢沒變也沒變多；樣本資料換了，差幾步（推論）：步 -130；397333413 量測樣本先結清更新請求（只改樣本，產品沒變）：步 -23；c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：步 +73；c8ca78f63 只排進投影會讀的變更（a69176921）：步 -52；c28a063f8 寫入時另讀這個 Session 的決定留下了什麼：執行 +3 步 +33；3dab2ae7e 來源還算不算數改用同一個判斷：步 +16；09d39ca46 結案時另讀內容與驗證最後由誰改：列 +6 位元組 +858 步 -2；90ef2bfc4 未結事項附由哪筆工作結案、它的驗證還算不算數（#745）：步 +36；50b7825df Session 的搜尋文字改用共用的大小寫折疊函式建立（#659）：步 +9；98d13550a 查詢沒變；樣本裡少了幾筆歷史事件或多了標記欄的內容（#747，推論）：列 -6 位元組 -853 步 -4 — 必要；執行、位元組變多，換步變少 |
| daily: what a period did to Knowledge | 位元組 25057→25423（基準已是 25175）；步 19359→22341（基準已是 21618）；鎖內執行 73→78（基準已是 76）；鎖內步 6176→6892；列 216→208（基準已是 218）；執行 121→125（基準已過期） | 46f2f04de 報告改讀整段期間，不再只讀一頁：執行 -2 列 -2 位元組 +1,505 步 -399；d1f6706dc 只排序報告可能列出的註記：列 -2 步 +739；c7d8baa15 每次改內容記一次「這台改了幾次」（schema 96）：位元組 +24 步 +177；fbd505eed 報告附期間內全部決定與未結事項的總數：列 -8 位元組 -1,281 步 -173；1896175b6 每筆 Knowledge 附來源工作的狀態（作廢、驗證失敗）：執行 +2 列 +2 步 +294；3bc75174e 來源狀態改用較省的寫法：步 -72；175d31f06 改寫版本前先確認它讀得出來（migration 98）：步 +177；09d39ca46 結案時另讀內容與驗證最後由誰改：步 +102；98d13550a 查詢沒變；樣本裡少了幾筆歷史事件或多了標記欄的內容（#747，推論）：步 -102；其餘 4 個提交合計：步 -20 — 必要；位元組、步變多，換列變少 |
| listSessionDecisions (every status, two words) | 無→執行 6、列 55、位元組 12388、步 81439 | 新案例：決定清單照字搜尋（6ddc022f2） — 必要 |
| getReportPage year | 無→執行 23、列 769、位元組 443769、步 1228373 | 新案例：報告頁（第 8 組） — 必要 |
| getReportList year (each list's first page) | 無→執行 351、列 2955、位元組 653850、步 695432 | 新案例：各清單第一頁合計 — 必要 |
| getReportList year (evidence of a rare text) | 無→執行 501、列 7910、位元組 2893912、步 499949 | 新案例：找罕見字要讀完整段期間 — 必要 |
| (fixture) 樣本指紋 | 2b4700af…→b80bd944… | migration 93–99、樣本頁面的請求已結清，且作者編號改為固定（之後重跑都會是同一個值） — 必要 |

### 1b 基準就已過期（036b0724c 量到的數字相同，不是這次造成）
| 案例 | 舊→新 |
|---|---|
| getContext | 列 1202→1201；位元組 112168→112123；結果摘要換新 |
| getContext (paths, appliesTo-matched Knowledge) | 列 11274→11273；位元組 1529895→1529850；結果摘要換新 |
| getContext (task only, no inference) | 列 9004→9003；位元組 1215522→1215477；結果摘要換新 |
| getContext (task only, inferred-path Knowledge) | 列 9080→9079；位元組 1230783→1230738；結果摘要換新 |
| recall (20 Knowledge hits with staleness) | 列 3450→3449；位元組 391409→391364；結果摘要換新 |
| recall (paths, appliesTo) | 列 2885→2884；位元組 362040→361995；結果摘要換新 |
| searchKnowledge (staleness) | 列 290→289；位元組 25517→25472；結果摘要換新 |
| searchKnowledgeForAgent (relaxed fallback) | 列 336→335；位元組 343382→343337；結果摘要換新 |
| searchKnowledge (no feedback yet) | 列 289→288；位元組 25255→25210；結果摘要換新 |
| knowledgeCandidateOverlaps (30 candidates, 500 Knowledge) | 執行 3→5；位元組 208060→212060；步 16346→14353；結果摘要換新 |
| scanAppliesToBreadth (write-time, newest 200 of 5,000 Sessions) | 列 202→201；位元組 412223→410152 |

另有 26 個案例只有「結果摘要」要換新，數字都沒變：getAttention (suppressed preferences)、exportReportPresentation (snapshot and Markdown)、getReportPresentation (version and source gate)、listSessionsPage (default)、listSessionDigests (page 100 + pending items)、listSessionsForAgent (commitSha prefix)、getDashboardSummary、requestKnowledgeCandidates selection、listKnowledgePagesByCursor (all projects)、listOutstandingItems (pending)、listOutstandingItems (source date range)、matchingProjects (unregistered subfolder)、getGraph、getGraph (default first page)、getGraph (with derived)、getGraph (200 tracked projects, 600 Knowledge citing no Session, next page)、getTimeline (month)、listSessionsPage (verification)、getThread (30 Sessions)、listThreadOwed (30 Sessions)、listThreadSegment (30 Sessions)、listAgentReviewPending (10 projects, 1,400 pending decisions: counts only)、listAgentReviewPending (200 possibly stale Knowledge: one trust batch)、knowledgeToReview (200 candidates, 5,000 later Sessions)、unreportedKnowledge (5,000 reads x 50 Knowledge, one client)、searchKnowledge (staleness over 5,000 Sessions of 20 x 100-char files)。

## 2. packages/storage/bench/scale-derived-storage.json
量測：13303c8cf。單位位元組。基準 0 項過期。record_changes 與它的索引少一半以上：沒有投影會讀的九種變更不再排進去，S 級 13,223→6,140 列（實測，a69176921） — 變好。其餘 ±數頁，原因是新資料表與編號順序改變後索引分頁不同（推論） — 必要（變大的屬放寬）。

| 級 | 名稱 | 舊→新 | 差 |
|---|---|---|---|
| S | idx_knowledge_applies_key | 114688→110592 | -3.6% |
| S | idx_knowledge_waiting_context | 24576→28672 | +16.7% |
| S | idx_record_changes_revision | 430080→180224 | -58.1% |
| S | idx_session_paths_key | 2793472→2834432 | +1.5% |
| S | knowledge_waiting | 94208→98304 | +4.3% |
| S | record_changes | 532480→221184 | -58.5% |
| S | search_fts_data | 1929216→1933312 | +0.2% |
| S | search_path_refs | 2125824→2146304 | +1.0% |
| S | session_paths | 6471680→6459392 | -0.2% |
| S | session_text_fts_data | 10678272→10780672 | +1.0% |
| S | session_text_fts_docsize | 94208→90112 | -4.3% |
| S | session_text_fts_idx | 40960→24576 | -40.0% |
| S | session_texts | 167936→172032 | +2.4% |
| M | idx_knowledge_applies_key | 421888→430080 | +1.9% |
| M | idx_knowledge_waiting_context | 94208→98304 | +4.3% |
| M | idx_knowledge_waiting_latest_session | 61440→73728 | +20.0% |
| M | idx_knowledge_waiting_previous_session | 36864→40960 | +11.1% |
| M | idx_knowledge_waiting_reason | 69632→73728 | +5.9% |
| M | idx_path_stats_rank | 10059776→10072064 | +0.1% |
| M | idx_record_changes_revision | 1662976→729088 | -56.2% |
| M | idx_session_paths_key | 11694080→11776000 | +0.7% |
| M | knowledge_applies | 450560→438272 | -2.7% |
| M | knowledge_waiting | 385024→393216 | +2.1% |
| M | path_stats | 7958528→7954432 | -0.1% |
| M | record_changes | 2002944→892928 | -55.4% |
| M | search_fts_data | 7684096→7712768 | +0.4% |
| M | search_path_refs | 8781824→8773632 | -0.1% |
| M | session_paths | 26849280→27308032 | +1.7% |
| M | session_text_fts_data | 39936000→39895040 | -0.1% |
| M | session_text_fts_docsize | 348160→352256 | +1.2% |
| M | session_text_fts_idx | 49152→65536 | +33.3% |
| M | session_texts | 675840→671744 | -0.6% |
| M | sqlite_autoindex_knowledge_waiting_1 | 77824→81920 | +5.3% |
| L | idx_knowledge_applies_key | 2232320→2240512 | +0.4% |
| L | idx_knowledge_waiting_context | 458752→446464 | -2.7% |
| L | idx_knowledge_waiting_latest_session | 389120→376832 | -3.2% |
| L | idx_knowledge_waiting_previous_session | 241664→237568 | -1.7% |
| L | idx_knowledge_waiting_reason | 401408→397312 | -1.0% |
| L | idx_path_stats_newest | 21778432→21696512 | -0.4% |
| L | idx_path_stats_rank | 19705856→19746816 | +0.2% |
| L | idx_record_changes_revision | 8310784→3657728 | -56.0% |
| L | idx_session_paths_key | 59953152→59957248 | +0.0% |
| L | knowledge_applies | 2174976→2183168 | +0.4% |
| L | knowledge_waiting | 1949696→1953792 | +0.2% |
| L | path_stats | 15572992→15458304 | -0.7% |
| L | record_changes | 9834496→4415488 | -55.1% |
| L | search_fts_data | 38461440→38502400 | +0.1% |
| L | search_path_refs | 44179456→44191744 | +0.0% |
| L | session_paths | 138706944→137715712 | -0.7% |
| L | session_text_fts_data | 189075456→189247488 | +0.1% |
| L | session_text_fts_docsize | 1818624→1802240 | -0.9% |
| L | session_text_fts_idx | 102400→86016 | -16.0% |
| L | session_texts | 3256320→3284992 | +0.9% |
| L | sqlite_autoindex_knowledge_waiting_1 | 389120→401408 | +3.2% |

## 3. packages/storage/bench/call-sites/（measured.json、ledger.json、maintenance.json）
下面量自 13303c8cf。5883a751b 另有兩句換指紋：ActivityRepository.dailySessions 37a3ec73fa→98c041aaa0（同時數進行中的工作）、projectDataProjectCounts 0449c76c36→1ff67b11b3（另數作廢的筆數） — 必要。
量測：13303c8cf。

| 要登記幾條 | 要移除幾條 |
|---|---|
| 227（基準已有 29） | 132（基準已有 4） |

`tests/storage/call-sites.test.ts` 的紅字把兩欄加在一起，所以會看到 359 條。舊值新值以「函式:SQL 指紋」表示；多數是 `WorkIntelligenceStore` 改名 `AgentStore` 或同一函式文字改變；明列欄位（f46f2974c）只換了既有查詢的指紋，沒有新查詢。Agent 清單加總數（4ea04ddd2）多 8 條、移除 6 條：只有 `request-lists.ts` 的 `countRequests` 是新的 SQL；其餘是同一段 SQL 搬到新函式（總數與頁面拆開）。登在哪個檔由登記時的工作檢查與規模檢查決定。分類：必要。

**要登記**（* 為基準已有）
- apps/server/src/database-inspection.ts：*countForeignKeyViolations:ef61e4dcf0
- agent-decision-order.ts：*readEffectiveDecision:53e9097d57
- agent-review-service.ts：AgentReviewService.snapshot:7c98bd4f70、AgentReviewService.snapshot:beb0618439、*AgentReviewService.decisionOverlaps:3d98138333、AgentReviewService.sourceRows:d255e310c0、AgentReviewService.sessions:1cb63cd717、AgentReviewService.decisionRow:1b1903f1fd、AgentReviewService.toRequests:6dba128977
- agent-verdicts.ts：statusChanges:b3d9f1f2b5、statusChanges:e35cce479a、markWithdrawnBy:7dafb38a93、*takenOver:2b58c6249d、recordDirectVerdict:ff22f96ed9
- attention-items.ts：PointedRecords.shown:863e0486f1
- attention-sources.ts：AttentionSources.pageParts:7802640933
- database-redaction.ts：*exportedRowRead:ff75062cd0、maskedWriter:f26c11bc05
- decision-left.ts：storeDecisionsLeft:b94b3b9e0e、storeDecisionsLeft:006510983c、storeDecisionsLeft:e0832aea64
- decision-questions.ts：decisionQuestions:3510aa7a57、toldDecisions:e553f22587
- diagram-service.ts：DiagramService.replaceWithFinalize:1b7a649420、DiagramService.listForSession:4f1fab740b、DiagramService.setVoid:c4426e2555、DiagramService.setVoid.admit:c4426e2555、DiagramService.setVoid:c6e46db266、DiagramService.storedDiagram:e76836a873
- file-history-service.ts：FileHistoryService.sessionTexts:f0a3bae432
- finalize-drawings.ts：finalizeDrawings:debeb4e64c、countContentChanged:38877250c0、holdEveryDrawing:e1f014543a
- first-versions.ts：writeFirstVersions:c149b7dba7、writeFirstVersions:847448997c
- foreign-key-violations.ts：*primaryKey:ca8547a06a、*brokenConstraint:22271c1e8b、*brokenConstraint:7113a0b49c、*foreignKeyViolations:f07f9e21da、*foreignKeyViolations:2a49cb9316
- graph-builder.ts：sourceStates:8f526f7896
- hotspot-repository.ts：HotspotRepository.allTimeFiles:b2ce225b85、HotspotRepository.rangeFiles:5b50efca52、HotspotRepository.folders:d457f29e4d
- knowledge-candidate-backlog.ts：loadUncoveredBacklogSessions:289b200331
- knowledge-candidate-overlap.ts：*overlapScanOf:146bb02456、*recordsInScope:73aa2efafa
- knowledge-candidate-pages.ts：countCandidates:a0a672ccfd、countProposedFrom:7c123109f3
- knowledge-candidates.ts：liveSourceIds:b64fed3db1
- knowledge-context-pages.ts：readPagesInOrder:d522df5d25、readPagesById:1138e388f4
- knowledge-conventions.ts：writeConventionMark:1202cd75c4、countConventions:819d79d4b1
- knowledge-doubt.ts：KnowledgeDoubtReader.doubtedRows:a4ab26a516、KnowledgeDoubtReader.rows:5a9461b47e
- knowledge-feedback.ts：conventionsInDoubt:9370a60e8f、lostConventionsOf:ec982a26b1、insertPersonsReport:9c2f71878b、recordSessionReport:ba7adb8beb、knowledgeOfSession:a5dd45ec4d
- knowledge-forks.ts：importForks:4e8a93b476
- knowledge-history-pages.ts：auditPage:e9323c43b1、auditPage:27b55a5a1f、readFeedbackWithTotals:8ce02336f9
- knowledge-page-list.ts：KnowledgePageList.citing:fe4bd36132、KnowledgePageList.requested:97578832b4
- knowledge-page-manual-text.ts：replacesManualSections:dc4c9d96a5
- knowledge-page-requests.ts：pendingRequestIds:4a59f109ce、insertRequest:d304c3b5bd、settleRequests:ec0bf09625
- knowledge-page-service.ts：KnowledgePageService.requestUpdate.write:122440f60a、KnowledgePageService.requestUpdate.write:666460f850、KnowledgePageService.findPage:297c908e3d、KnowledgePageService.findPageById:741e670ac5、KnowledgePageService.versionsApartFrom:62836fe032、KnowledgePageService.insertVersion:1a93dce61a、KnowledgePageService.writeVersion:1334842127、KnowledgePageService.windowRows:54b47f5f60、KnowledgePageService.newestSessions:11e54e5720、KnowledgePageService.arrivedSessions:8527595bd7、KnowledgePageService.contextRows:4bc66f7f20、KnowledgePageService.newSessionRows:5f102d8b8e、KnowledgePageService.changedSourceRows:92b9d816cc
- knowledge-page-versions.ts：countPageVersions:d28ae4f3c1
- knowledge-replaced-text.ts：historyOf:2fbf1fe1ac
- knowledge-repository.ts：KnowledgeRepository.countMatching.countWhere:030c7b258f
- knowledge-rows.ts：insertKnowledgeAuditRow:d9bc2aa330、knowledgeRowById:985f0f3c24
- knowledge-service.ts：SupersedeChains.constructor:02855d861f、SupersedeChains.constructor:97f60f9c91、archiveBehind:1d6a51f439、showSupersession:5afee3d774、showSupersession:95858878dd、KnowledgeService.namedKnowledge:e6f4a42f65、KnowledgeService.withDoubt:8a17aaefe5、KnowledgeService.storeUpdate.write:4a129ac9d7、KnowledgeService.storeUpdate.write:325e840d85
- knowledge-undetermined.ts：unsettledOf:e52794cd83、liveSessions:32d5ce2e19、timesAfter:74fe5ae8d8、factsOf:2701b26976
- metadata-backfill-service.ts：MetadataBackfillService.previewPage:60f6f43880、MetadataBackfillService.notCollected:7edb134e68、MetadataBackfillService.hasGap:f64f4f52c5
- missing-parents.ts：*columnNames:0423b7e512、*projectReferences:39725f2d6c、*earliestTimes:f13eccede3、*addMissingProjects:ea66023ac5、*addMissingProjects:9b28e4aefa、*addMissingProjects:d8f3a7ca85、*describeMissingParents:f07f9e21da、*describeMissingParents:63ae59ff1b、*describeMissingParents:70a5819f53
- outstanding-cleanup-service.ts：OutstandingCleanupService.countListed:b94b1c1a4d、OutstandingCleanupService.requestsPage:60f6f43880、OutstandingCleanupService.laterSessionPage:8b5bac0b2f、OutstandingCleanupService.submit:ce8a6d0871、OutstandingCleanupService.submit:a8677a2c75、OutstandingCleanupService.completedAfterRequest:e26ffdeed9
- outstanding-item-service.ts：moveItem:b320f528a5、OutstandingItemService.nextStepStatuses:585b4e4362、OutstandingItemService.keptOpen:5d19086ab6、OutstandingItemService.keptOpen:b374469afb、OutstandingItemService.openOffList:5f39c4f71f、OutstandingItemService.explainRejections:0426c4ea4c、OutstandingItemService.closedByActorSession:be159c4c6e、OutstandingItemService.notNeededByActorSession:9740c23a19、OutstandingItemService.transitionPendingInTransaction:64173e91ae
- project-data-difference-rows.ts：writeDifferenceRows:606a352e33、writeDifferenceRows:8c11d54067、writeDifferenceRows:e69537b8cb、storedRows:75b0b32cec
- project-data-same-words.ts：SameWords.constructor.here:85a75f1ad6
- project-repository.ts：ProjectRepository.rootPaths:b96005ad47
- projector/knowledge-page-state.ts：derivePage:0e6ea039d9
- projector/session-text.ts：derive:e6a307dff3
- query/link-candidates.ts：readContinuationsOf:763e659099、countTrackedLinks:606b255aba、anyContinuation:c0e4582b02、*readReportWorkEdges:3596dad5de
- query/session-order.ts：projectIdsOf:9aaffccd5d
- query/spanning-sessions.ts：countSpanning:d092300632
- query/thread-reads.ts：readThreadSessions:2b425dfb06
- query/thread-starts.ts：readThreadStarts:1f4dd51a9a、hasFewLinks:83c4f877fe、linkedSessionsByCompleted:d61331d294、linkedSessionsByCompleted:fce196812a、linkedSessionsByCompleted:2c59fa569e、linkedSessions:bb43daf893
- replaced-text.ts：moveTextMarks:9bf2098c6e、dropTextMarks:c1d87dbbe0、moveImportedMarks:a768439a34、reverifiedLastByAgent:03d89f1b2a、replacedLast:ac5ae744a0
- report-decisions.ts：ReportDecisionReader.pending.page:60f6f43880、ReportDecisionReader.pending.page:684634f688、ReportDecisionReader.pending.total:7581442f72、ReportDecisionReader.decisionsOf:3073886631
- report-manual-text.ts：replacesManualText:72e2866fa6
- report-period-reads.ts：sumOfSessions:a54a585c47
- report-presentation-history.ts：readPresentationHistoryPage:e085b7ab21
- report-service.ts：ReportReadService.getReportPeriodMetrics:3d3a6b75f1、ReportReadService.getReportNotes:2b4723f1b8、ReportReadService.getReportNotes:36dcccc7b7、ReportReadService.getAgentAutonomousDecisions:fa146f816f
- report-synthesis-service.ts：ReportSynthesisService.summaryVersions:5a966a4cf6、ReportSynthesisService.listReportSummaries.count:030c7b258f
- report-works-repository.ts：*readReportWorkRows:c5f5f020a3、*readReportWorkTitles:1792409ca4、*readReportWorkDetails:d200623565、*readReportProjectNames:d31cf10a53、*readReportRunning:121f636b73、*readReportWorkItems:fba2f8282e
- request-lists.ts：countRequests:70bb78e290
- row-versions.ts：writeVersionAuthor:16f20c9614、renewUnreadable:22165a24cf、dropFirstCodes:ce852e6583、dropFirstCodes:0b681257a0
- search-repository.ts：SearchRepository.evidenceFactors:2b733502b7
- session-agent-read-service.ts：SessionAgentReadService.projected:6aa3398dbf
- session-content-time.ts：readContent:4fe5380afa
- session-content.ts：storedSessionParts:7d0aa6f051
- session-decision-list.ts：SessionDecisionList.page:60f6f43880、SessionDecisionList.count:30f4f6ee20、SessionDecisionList.read:908ee9225e
- session-decision-service.ts：readDecisionRows:d249751fcf、replaceSessionDecisions:ad18973c18、SessionDecisionService.review:1b1903f1fd、SessionDecisionService.storeReview:52c8be99b4、SessionDecisionService.storeReview:9e7459fb2b
- session-link-merge.ts：readPairLink:bad2c2cf18、readVersionedPairLink:bad2c2cf18
- session-record-service.ts：SessionRecordService.getSessionDetail:dee275ffc7、SessionRecordService.getSessionDetail:40e643db79、SessionRecordService.getSessionDetail:003c0327f9、SessionRecordService.getSessionDetail:49330fb42f、SessionRecordService.getSessionDetail:b63a377d86、SessionRecordService.setEvidenceVoid:90d3faeb0e、SessionRecordService.setEvidenceVoid:90d3faeb0e~2、SessionRecordService.setEvidenceVoid:90d3faeb0e~3、SessionRecordService.correctVoidedEvidence:6a05bf784d
- session-repository.ts：SessionRepository.countFiltered:2e93cb8ad8
- session-source.ts：SessionSources.of:871e0f5846
- session-text-matches.ts：ScannedTextMatches.count:27b55a5a1f
- session-text-search.ts：IndexedTextMatches.countIndexed:27b55a5a1f
- store.ts：AgentStore.constructor:0f73e70409、AgentStore.constructor.getKnowledgeWithTrustMany:2f3e77634b、AgentStore.trackedKnowledgeWithTrust:8c92b833ab、AgentStore.countKnowledgeBySession:8b7b89cc77、AgentStore.attachEvidence.admit:3140ac59df、AgentStore.attachEvidence:3d29bcc73f、AgentStore.attachEvidence:4bd79ed6e7、AgentStore.attachEvidence:325e840d85、AgentStore.finalizeSession:a7900620e0、AgentStore.finalizeSession:27d599d290、AgentStore.finalizeSession:8787aad794、AgentStore.finalizeSession:236672eb74、AgentStore.finalizeSession:edde3ecb40、AgentStore.keepFirstWrite:9bf2098c6e
- stored-value-limits.ts：*sessionRow:c448206ff8
- void-impact.ts：sessionVoidItems:098f9c3a34、knowledgeFrom:a89b5cfe58、knowledgeFrom:27b55a5a1f、citingReports:9c489e9f4f、readableReports:58a81b0b47、readableReports:76193e74b8

**也要登記**：依主鍵讀一筆，靜態掃描不要求登記，但量測時走到了，共 8 條
- finalize-drawings.ts：holdDrawings:fc60f857d0
- knowledge-candidates.ts：KnowledgeCandidateService.sourceSessions:8ac97c72d0
- session-decision-service.ts：SessionDecisionService.reviewRefused:02578b37ef
- session-record-service.ts：SessionRecordService.applyTitle:9a1342e51f、SessionRecordService.applyVerification:e18bf493f3
- session-repository.ts：SessionRepository.keyOf:6551caf7b4
- store.ts：AgentStore.attachEvidence.admit:eb4b2cfe8c、AgentStore.attachEvidence:91086a2930

**哪個提交帶進來**（只算「要登記」；看最後改到那段 SQL 的提交）

規則是每一句查詢都要有情境走到，或在名單裡。改寫不能免登記，因為換個寫法還是一句查詢；量測走到的會自動寫進 measured.json，只有走不到的才要人手列。

| 條數 | 提交 | 做了什麼 |
|---|---|---|
| 32 | - | SQL 沒變，只是所在的函式搬移或改名 |
| 29 | * | 基準已有，這條分支沒有動 |
| 15 | f46f2974c | Name the columns the Session detail and the review lists read |
| 13 | db315ac1f | Keep each update request of a Knowledge page as a row with its own ID |
| 9 | bf8ec631c | Tell an Agent where its request stands and where each listed Session was made (#706) |
| 9 | d0909948a | Read the list of threads a page at a time, count them from their links, and check a voided Session's reports in one pass (#659) |
| 7 | 38f3a0d10 | Read every number and list of the report page from the whole period (#659) |
| 6 | c3c9530e6 | Keep an item's own status apart from what a newer version hides (#659) |
| 5 | 2e79b47d3 | Give the first page of six Agent lists an exact total |
| 4 | b16632b15 | Count the diagrams a Session was finalized with as part of what it says (#659) |
| 4 | a7ed6cfe9 | Tell on every read of Knowledge when its source Session is voided or failed its verification (#659) |
| 4 | ba3cc0286 | fix(attention): count the records nobody can tell are about a hidden Knowledge reminder |
| 4 | 7559d5fe2 | Keep a step the person asked for, and the person's decisions, off the list (#747) |
| 4 | 12dd39cb0 | Ask which copy to keep where nothing puts two in order, and write what was chosen (#659, #614) |
| 3 | 68899ebc4 | Read a stored text that is not JSON as empty in the statements that failed whole |
| 3 | 7daad0575 | Store what a write says is left of each decision (#747) |
| 3 | 490ffafb8 | Say how many links, changes and adjustments there are on their first page (#659) |
| 3 | 4f8e6aa14 | Keep a row whose version cannot be read writable, under a new author (#659) |
| 2 | 6272b415e | Say how many Knowledge pages a finished Agent review touched |
| 2 | 64963b115 | Make the first count of a row from all that it says, and let none outlive it (#659) |
| 2 | 0b956711c | Ask in the receipt who made a decision sent as text, and for places beyond the files the work changed (#747) |
| 2 | aa7c18687 | Count a period's hotspots from the groups kept once, and judge a page apart from its total (#659) |
| 2 | 73703319b | Tell an Agent when its write takes a project convention away (#747) |
| 2 | 47589047f | Give a Knowledge page one order of versions, and ask where 1.7 left its history out of order (#659) |
| 2 | bf089bda2 | Ask who wrote a Knowledge text of every row of its history, and in no order (#747) |
| 2 | 7c4a1d00d | Tell an Agent's own text by a mark of it, not by the last event (#747) |
| 2 | 1047a3ea6 | Let an Agent's write through where a cell it reads for whose text it was is damaged (#747) |
| 2 | 8b751c766 | Count every note of a report's period beside the newest eight (#659) |
| 2 | d39a698bc | Read the versions of a report by cursor, with how many there are (#659) |
| 2 | dfe6d7dc6 | List the user's decisions by what became of them (#747) |
| 2 | 722565a65 | List and search recorded decisions, for REST and the Agent, with keyset paging |
| 2 | beb23e124 | Keep what every place of a decision left where a list says it fewer times (#747) |
| 2 | 1afedaf26 | Count on every row how often each computer changed it (#659) |
| 1 | 9bac744f4 | Count the items of a request over the rows there are now (#659) |
| 1 | 843a56f39 | Undo an archive verdict although the copy of what it changed is damaged (#659) |
| 1 | 116e675e8 | Test what the planted mistakes of the red team could still change unnoticed (#747) |
| 1 | a93fc7004 | Mark a pass with gaps wherever an Agent answer lists only the status |
| 1 | dfff12527 | Give every row one first count, made of what it says and when, and compare nothing else (#659) |
| 1 | 2483ad8be | Give a row from before the counts a first count made from what it says (#659) |
| 1 | a7dce9d08 | Say on the graph and on a graph path what is wrong with the source of a Knowledge node (#659) |
| 1 | 79050cd3e | Count every hotspot beside the ones listed, and stop calling a cut list complete (#659) |
| 1 | 5e27e1909 | Count what waits in Knowledge once, without what is put away, and say beside each list how many are (#659) |
| 1 | c21008d5d | Say how many pending candidates leave the lists when a Session is voided (#747) |
| 1 | 70d187c42 | Hold in one place whether a Session still supports what was said on it (#659) |
| 1 | c83064e55 | Read the source of a Knowledge once for its state and the review it causes |
| 1 | 475431cbe | Note a person's no and a doubt on a rule that lost its convention mark earlier (#659) |
| 1 | d26a61d4a | Settle only the contradictions a confirmation was given after reading |
| 1 | 0054f91da | Leave a contradiction of Knowledge to a confirmation that saw it, not to a later use |
| 1 | 30dbca8b0 | Find the Knowledge a changed Session's state is part of in one statement (#659) |
| 1 | e86967ee7 | Compare two computers' Knowledge decisions by each item's own status (#659) |
| 1 | 9f2419c43 | Count every report on a Knowledge record, and inset the report's notes |
| 1 | 33927aece | Tell an Agent whose text its write takes the place of outside a Session (#747) |
| 1 | 967b4774d | Say how many versions a Knowledge page has beside its list, not only how many are loaded (#659) |
| 1 | bafd441a5 | Say on a metadata backfill receipt how many gaps the request did not take (#659) |
| 1 | bf3571940 | Order two Sessions of the same millisecond by the one recorded first when closing an item (#659) |
| 1 | 20be03b88 | Count what a cleanup review closed as done only while every Session it was closed on stands (#659) |
| 1 | ef9083fa8 | Date the event of an item by the row it changed, so its last event is the last one written (#747) |
| 1 | e688ef71c | Say when a decision is not marked as self-reported, and pin a step that stays closed after an import (#747) |
| 1 | b7af5ef49 | Name the Session that closed an open item, and say why when none can be named (#745) |
| 1 | 215f67cf2 | Keep the user's text that a write replaces, and say so in the receipt |
| 1 | dc5bae74a | Judge whose a text is item by item, and a repeat by the records (#747) |
| 1 | 848ab24d6 | Tell who closed an open item by one rule, also after an import (#747) |
| 1 | 906a4223b | Ask which of two rows of the same words stays, and keep what a person answered (#659) |
| 1 | 02954c194 | Find the project of a linked worktree when it was registered by another name of its folder |
| 1 | a5324e988 | Give the true number of links in the receipt of a link write |
| 1 | 7befae9bf | Read the links of a whole report only for a page with a linked Session |
| 1 | 7126a8b63 | Ask once whether a candidate's source is live, and read the projects once in a walk of a report |
| 1 | 3558c6a3c | Tell an Agent how many Sessions a spanning list has when it is cut (#659) |
| 1 | 4f5114031 | Count the threads from the ends of their links where links are few |
| 1 | d915fb82a | Read the cell of a Session's call once in each write that moves the marks of its text (#747) |
| 1 | 42e256dc4 | Take a new author where an import goes on from a version that cannot be read (#659) |
| 1 | c56739fb7 | Count what a cleanup review closed on a Session in the void impact (#747) |
| 1 | 863ebd3b6 | Name the rule a Knowledge replaced in the impact list before a void (#747) |

**要移除**（* 為基準已有）
- attention-items.ts：PointedRecords.shown:a7bd77ec32
- diagram-service.ts：DiagramService.listForSession:0347f42eb6、DiagramService.storedDiagram:e03be5601c、DiagramService.setVoid.admit:2d486421e5、DiagramService.setVoid:2d486421e5、DiagramService.setVoid:b5da21d6d5、DiagramService.replaceWithFinalize:8cf75635a9
- file-history-service.ts：FileHistoryService.sessionTexts:74ef22e831
- hotspot-repository.ts：HotspotRepository.rangeFiles:36308acd16、HotspotRepository.folders:ee02b0a0cf
- knowledge-candidates.ts：KnowledgeCandidateService.sourceSessions:c751caf2e9、liveSourceIds:e2c811d592
- knowledge-context-pages.ts：readPagesById:45b267ef89、readPagesInOrder:b0d6501567
- knowledge-doubt.ts：KnowledgeDoubtReader.rows:087e9defeb、KnowledgeDoubtReader.contradicted:066c578098
- knowledge-feedback.ts：recordSessionReport:f2267633d1、insertPersonsReport:6fc32eb71f、markedInDoubtIds:098ccb658b
- knowledge-history-pages.ts：auditRows:e9323c43b1
- knowledge-page-service.ts：KnowledgePageService.countVersions:acf20d6e44、KnowledgePageService.findPage:7e13ca6606、KnowledgePageService.newSessionRows:61840c3f5f、KnowledgePageService.windowRows:f40c799350、KnowledgePageService.arrivedSessions:5b848fe6a2、KnowledgePageService.changedSourceRows:484c300862、KnowledgePageService.findPageById:d69d95c468、KnowledgePageService.newestSessions:db34a76db2、KnowledgePageService.requestUpdate.write:ffa86713a7、KnowledgePageService.writeVersion:03985a0d18、KnowledgePageService.requestUpdate.write:ec2fa9c55a、KnowledgePageService.contextRows:8b698dbdf9
- knowledge-service.ts：insertKnowledgeAuditRow:d9bc2aa330、knowledgeRowById:985f0f3c24、KnowledgeService.setKnowledgeConvention.write.countConventions:819d79d4b1、KnowledgeService.setKnowledgeConvention.write:230d4632aa、KnowledgeService.updateKnowledge.write:325e840d85、KnowledgeService.updateKnowledge.write:4a129ac9d7、supersededKnowledge:02855d861f、supersededKnowledge:97f60f9c91、writeConventionMark:1202cd75c4、KnowledgeService.namedKnowledge:df0f3753bd
- outstanding-cleanup-service.ts：OutstandingCleanupService.listRequests:b94b1c1a4d、OutstandingCleanupService.completedAfterRequest:5953bd6f5c、OutstandingCleanupService.laterSessionPage:1145154ec1、OutstandingCleanupService.submit:2fe2f13878、OutstandingCleanupService.submit:fc3e1e129b、OutstandingCleanupService.listRequestsByCursor:60f6f43880
- outstanding-item-service.ts：OutstandingItemService.nextStepStatuses:7ad174a5ee、OutstandingItemService.notNeededByActorSession:e25d4d41c3、OutstandingItemService.syncForSessionInTransaction:b320f528a5、OutstandingItemService.transitionPendingInTransaction:525c9ca939、OutstandingItemService.transitionPendingInTransaction:f606932bf0、OutstandingItemService.batchUpdateStatus:efdcee04e1、OutstandingItemService.transitionedByActorSession:09c7f6d96b、OutstandingItemService.updateStatus:efdcee04e1、OutstandingItemService.syncForSessionInTransaction:303c24fb43、OutstandingItemService.explainRejections:b7d0104ac5
- report-service.ts：ReportReadService.getAgentAutonomousDecisions:291e553b90、*ReportReadService.getReportPeriodMetrics:ba4ddee04c
- search-repository.ts：SearchRepository.evidenceFactors:65216fa0c7
- session-decision-service.ts：readDecisionRows:613b74a198、replaceSessionDecisions:9f350d53d1、SessionDecisionService.list:06ed2f40e0、SessionDecisionService.list:387441f31e、SessionDecisionService.review:2552add811、SessionDecisionService.review:52c8be99b4、SessionDecisionService.review:6e2fef29f9
- session-link-merge.ts：readPairLink:f44537c908
- session-record-service.ts：SessionRecordService.getSessionDetail:12e6c34208、SessionRecordService.getSessionDetail:3564d80c6c、SessionRecordService.getSessionDetail:562ffd5828、SessionRecordService.getSessionDetail:5dc32d7e86、SessionRecordService.getSessionDetail:a23a39de5d、SessionRecordService.applyTitle:6022db698d、SessionRecordService.applyVerification:27ca1b3f63、SessionRecordService.correctVoidedEvidence:9fc49a3f13、SessionRecordService.saveSessionEdits.readStored:eb4b2cfe8c、SessionRecordService.setEvidenceVoid:e097d96d27、SessionRecordService.setEvidenceVoid:e097d96d27~2、SessionRecordService.setEvidenceVoid:e097d96d27~3
- session-repository.ts：SessionRepository.listPageRows:2e93cb8ad8
- session-text-search.ts：IndexedTextMatches.page:27b55a5a1f
- store.ts：WorkIntelligenceStore.constructor.getKnowledgeWithTrustMany:2f3e77634b、WorkIntelligenceStore.finalizeSession:236672eb74、WorkIntelligenceStore.finalizeSession:27d599d290、WorkIntelligenceStore.finalizeSession:edde3ecb40、WorkIntelligenceStore.keepFirstWrite:9bf2098c6e、WorkIntelligenceStore.attachEvidence.admit:2f90346b5d、WorkIntelligenceStore.attachEvidence.admit:eb4b2cfe8c、WorkIntelligenceStore.attachEvidence:325e840d85、WorkIntelligenceStore.attachEvidence:3d29bcc73f、WorkIntelligenceStore.attachEvidence:4bd79ed6e7、WorkIntelligenceStore.attachEvidence:91086a2930、WorkIntelligenceStore.constructor:0f73e70409、WorkIntelligenceStore.finalizeSession:a7900620e0、WorkIntelligenceStore.trackedKnowledgeWithTrust:8c92b833ab、WorkIntelligenceStore.countKnowledgeBySession:8b7b89cc77、WorkIntelligenceStore.finalizeSession:8787aad794
- agent-review-service.ts：AgentReviewService.decisionRow:6e2fef29f9、AgentReviewService.sessions:ec01ce5749、AgentReviewService.snapshot:613b294b7f、AgentReviewService.snapshot:aa55015896、AgentReviewService.sourceRows:41f60bdff4、AgentReviewService.toRequests:e9203292ef
- agent-verdicts.ts：recordDirectVerdict:c30f924dbe
- knowledge-candidate-backlog.ts：loadUncoveredBacklogSessions:ff24310dfb
- knowledge-candidate-overlap.ts：*findKnowledgeCandidateOverlaps:46d27dc488、*findKnowledgeCandidateOverlaps:89c494129a、*overlapScanOf.beyond:15211a1a06
- knowledge-candidate-pages.ts：readCandidatePage:a0a672ccfd
- knowledge-page-list.ts：KnowledgePageList.citing:77cc3a2aad、KnowledgePageList.requested:45716d8464
- knowledge-repository.ts：KnowledgeRepository.count.countWhere:030c7b258f
- metadata-backfill-service.ts：MetadataBackfillService.hasGap:c564081502、MetadataBackfillService.previewMetadataBackfillByCursor:60f6f43880
- projector/knowledge-page-state.ts：derivePage:f76c19bcc2
- projector/session-text.ts：derive:5fb8885d2b
- query/link-candidates.ts：readContinuations:ee9b34a4ef
- query/session-order.ts：testedInOrder.projectIds:9aaffccd5d
- query/thread-reads.ts：readThreadSessions:92fe794420
- report-synthesis-service.ts：ReportSynthesisService.listReportSummaries:915e0657c7、ReportSynthesisService.listReportSummaries:9a14a7d00b
- session-agent-read-service.ts：SessionAgentReadService.projected:2ebf83291e
- session-content-time.ts：readContent:fc29567757、storedDecisions:fa13f3a17b
- void-impact.ts：citingReports:c849472d62
- attention-sources.ts：AttentionSources.pageParts:6f83b5dee0
- database-redaction.ts：applyToDatabase:db71885805、applyToDatabase:f26c11bc05、applyToDatabase:f5f522dfb8
- knowledge-forks.ts：importForks:24d7ef6ba0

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

量測：13303c8cf。共 10 句。

| 句子 | 路徑 | 不符的案例 | 量到－公式算的 | 相差最多的一筆 |
|---|---|---|---|---|
| changes of the range | hotspots | 17 | +797～+198,678 | 量到 1,283,285，公式算 1,084,607 |
| feedback of the ranked Knowledge | recall | 18 | +144～+2,211 | 量到 111,358，公式算 109,147 |
| exact total of the matches | knowledge.search.compact | 12 | -13,641～+3,127 | 量到 36,646，公式算 50,287 |
| feedback of each project | timeline | 18 | +55～+803 | 量到 22,234，公式算 21,431 |
| totals of feedback | timeline | 18 | +55～+806 | 量到 18,244，公式算 17,438 |
| what waits in each project | agentReview.pending | 26 | +2,377～+18,458 | 量到 135,602，公式算 117,144 |
| the shown Knowledge | attention | 26 | -234～+2,095 | 量到 14,242，公式算 12,147 |
| reports against the shown Knowledge | attention | 22 | -1,388～-57 | 量到 4,418，公式算 5,806 |
| count of possibly stale Knowledge | attention | 8 | -117～-56 | 量到 11,497，公式算 11,614 |
| count of contradicted Knowledge | attention | 8 | +63～+160 | 量到 2,362，公式算 2,202 |
| feedback of the ranked Knowledge | getContext | 7 | +63～+222 | 量到 9,859，公式算 9,637 |

同一輪另外紅的關卡：

- `knowledge.history: budget gate failed (S: {"rows":{"used":263,"allowed":112}})`
- `knowledge.history: budget gate failed (M: {"rows":{"used":263,"allowed":112}})`
- `hotspots (all time): growth gate failed (VM steps 189887 -> 475975 (2.51x, limit 1.25x + 500) from S to M)`
- `hotspots (all time): aggregated gate failed (counted rows 60448 at S, 155638 at M)`
- `report (year): growth gate failed (executions 28 -> 38 (limit +2) from S to M)`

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
S 級在 f7f5a5b3a 上跑；W、M 級在 5883a751b 上跑（見本節最後）；最後一版還要重跑。forbidden 為 0；不合項目基準 10 個案例、這條分支 32 個。**全部是「預期」，沒有「要修」，也沒有「待查」**。核對方法：舊版（3028c80aa）、基準（036b0724c）、這條分支各自對同一份 S 資料作答，逐欄比對；後來多的 10 個案例，和已列案例裡新的不同，是在 b5b7ecd4a 上比的。對照式改過一處：來源已作廢的待確認候選不算在等（f7f5a5b3a；改之前 S 級有 6 個 forbidden，都是這 4 筆候選）。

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
上限 4,450,000 位元組不變；4,496,157→4,326,070，餘 123,930 — 變好。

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
