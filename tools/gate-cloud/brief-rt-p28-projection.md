# 紅隊：搜尋索引改走投影框架（#659、#673，P2-8 的 8.1b）

輪次：p28-search-projection 實作紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審下列一個提交；設計已由紅隊用原型打過，H0 M0）

共用狀態：無（沿用已審過的投影框架、讀取閘與佇列，本提交沒有新的跨行程狀態）

基準：4fe4da6a0633ca92b1add6edec40b4788691e6bc
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-search-r1。要審的是最後一個提交 730562325495b8181177d90c3193ad68218028fe，起點就是上面的基準。

## 要打破的主張
```
投影 search v1；C(e)：id = walk_seq(e)·2^12 + i，超過 2^12 塊收前 2^12 塊並標 oversized；P(e)：先 toWellFormed 再去重
FTS 的列 = {(c.id, tokens(c.content)) | c ∈ search_chunks}，統計等於由這個集合重灌的統計
任何寫入歷史、匯入、刪除、遮蔽、還原、升級之後：三張表 = 由目前事實重建的結果
每個寫 FTS 的函式返回前 last_insert_rowid ≤ 2^53
不可讀 ⟹ 不執行任何讀 search_* 的敘述，回空加 pending；落後 ⟹ 取前 N 筆之前先以同一快照的事實核對（存在、未作廢、同專案）
答案說完整 ⟹ 等於直接從事實算
```

## 必做
1. **獨立真值**：不用提交裡的 search-truth。自己從事實算索引內容與搜尋、召回的結果，走產品寫入入口跑隨機歷史至少兩萬步（作廢、還原、永久刪除、改名、停止追蹤、匯入、兩台電腦往返、遮蔽、備份還原），投影隨機停在未建、走訪中、落後、最新、版本較高五種狀態。
2. **升級**：從基底 schema 46 的檔（有搜尋資料、有寫過內容的知識頁與被隱藏的提醒）、46 到 76 各版升到 77；中途中斷；`packages/storage/bench/upgrade-scale.bench.mjs --tier=S --variants=W` 與 T（實作者沒有跑通，因為當時基準有問題，現在已修）；升級交易的暫存檔在磁碟快滿時的行為；search_fts 用 `delete-all` 而不是 DROP 重建，對帶著 #673 那種漂移的舊檔是否等同新表，Node 24.24.0 與 26.15.1 都看。
3. **誰來建索引**：找出所有會開資料庫的入口（MCP 伺服器、桌面 App、REST 伺服器、CLI、掛鉤）。哪些會長期停在「索引建立中」？只用 MCP 而沒開 App 的使用者，升級後第一次搜尋多久會有結果、訊息是否照實？
4. **REST /api/search** 回陣列，索引不可讀時就是 `[]`，呼叫端分不出「沒有結果」和「還在建」。評估這算不算「看起來確定但其實錯」，列出呼叫者（網頁、外部），給最小修法。
5. **新舊程式同時開**：舊版 1.7.36 程式仍開著時升級，兩邊的讀寫各會怎樣；舊版檔用新 CLI 的 `db:redact` 後，舊表被清但沒標髒，舊版在升級前搜尋是空的：評估嚴重度與最小修法。
6. **成本**：磁碟檔 1,000／20,000 筆 Session：索引大小、整份重建時間、大量改標題後第一次搜尋的時間、一般讀取多幾步，和基準比。實作者的「大四成、重建兩倍」是原型數字，請重量。
7. **既有測試的改動**：約 40 個檔加了 builtBeforeReads／buildProjections，刪了 3 個測試，更新了幾個預期值，放寬了一處原始碼掃描。逐一看有沒有把原本守得到的錯誤變成守不到；特別是 read-path-equivalence、search-repository、stored-times、search-index-identity、text-column-coverage、not-read-window-constants。
8. **測試有沒有牙齒**：自選 6 種提交說明裡沒有的錯法實際改壞（`timeout 120` 包起來），看哪個測試變紅。
9. **跨平台**：新測試與改動的既有測試在 Windows（檔名大小寫會折疊、開著的檔不能刪）與 Node 24（沒有 vmSteps）會不會失敗，讀程式判斷並列出。

## 已定案，不當成發現
#527 的缺口、段尾與三字元索引不在這批；W = 12；索引變大、重建變久；工作量帳本與規模上限在這個尖端可能是紅的（等專案擁有者核准）；整套測試由主會話驗收；開發中資料庫已在 77 版的不補欄。

## 必讀清單
packages/storage/src/projector/search.ts、projector/projector.ts、projector/read-gate.ts、projector/maintenance.ts、search-repository.ts、schema-migrations.ts 的 77、database-redaction.ts、database-maintenance.ts、stored-times.ts、sqlite-fts.ts；tests/storage/search-projection.test.ts；apps/server 與 apps/mcp 用到搜尋的入口。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。
已覆蓋（實作者的測試與錯版）：五種狀態、短隨機歷史、10 個錯版；缺：本檔第 1（獨立真值）、2、3、4、5、6 項。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 120 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 p28 搜尋投影」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
