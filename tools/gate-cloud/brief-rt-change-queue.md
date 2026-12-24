# 紅隊：變更佇列第 1 個提交的實作（migration 76，#659）

輪次：p2-change-queue 實作紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審這一個提交的 trigger、對照表與四張新表；對照完整性在設計階段已全面驗過）

共用狀態：無（佇列還沒有讀者與回收者；回收與重建的窮舉在設計階段已做完）

基準：c4d4f67592f7651e9cb35985c856c95bd8d868d7
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-change-queue，兩個提交（產品、實驗證據），起點 9790881e89a9917f246af218aa92eff793c60598。

## 要打破的主張
```
每次成功寫入一張入列的表 ⟹ 同一交易內，每個受影響實體的佇列列 revision = 計數器新值
owns(T,c) ⟺ c.id = pk(T) ∧ c 沒有 columns
op = delete（擁有表的 DELETE）；input（群組欄真的變了的 UPDATE）；其他一律 upsert
每個實體恰一列，只留最後一次的 revision 與 op；交易回滾 ⟹ 佇列、計數器、戳記一起回到原值
計數器：每列業務寫入恰加 1（戳記自己的寫入不算）；沒有入列條目的表行為與起點相同
升級不改任何既有列、戳記、計數器；升級後的 trigger = 全新資料庫的 trigger
```
1. **真實產品路徑**：不要用手寫 SQL 證明，改用儲存層服務實際走：建立與重送 Session、修改摘要、作廢與還原、永久刪除 Session 與專案、Knowledge 建立／取代／封存／反駁／回報、報告、待辦結案、整理提案、合併匯入兩台電腦的檔案、db:redact、還原備份。每一步前後比對事實表，凡是有列變了，佇列都要有對應實體，revision 大於寫入前的計數器。
2. **同一交易內的順序**：先刪後以同一個 ID 重建、先建後刪、父子同時刪（子列的 CASCADE 晚於或早於父列）。最後的 op 有沒有可能與事實不符（實體不在但 op 是 upsert，或實體在但 op 是 delete）。後面的投影會把「讀不到來源的列」當刪除，所以前者無害、後者有害；兩種都要列。
3. **一句寫入碰多列、CASCADE、SET NULL、觸發器連鎖**：佇列列還在時再寫一次（外層有自己的衝突策略時，SQLite 會覆蓋觸發器內的 OR IGNORE；這裡用的是 ON CONFLICT DO UPDATE，請在有舊佇列列的情況下實測）。
4. **升級**：從 schema 46 與 75 的樣本升級，逐字比對升級後與全新資料庫的 sqlite_master；中途失敗會不會留半套；升級期間另一個行程開檔；舊版本程式開新檔被拒絕。
5. **產生器改動**：`stampedTableSql` 改用 DROP TRIGGER IF EXISTS。migration 67、73 等舊的呼叫產生的 SQL 與起點逐字相同嗎？有沒有因此把「本來該報錯」變成無聲。
6. **讀取與匯出**：四張新表不出現在匯出檔、專案刪除清單、備份比對、doctor 的問題清單之外的地方有沒有非預期效果（例如檔案大小提示、完整性檢查時間）。
7. **測試有沒有牙齒**：`tests/storage/record-changes.test.ts` 的期望值用同一條公式算，請挑 5 種 trigger 錯法（自選、不要沿用提交說明裡的）實際改壞，看是否都變紅。改過名稱的既有測試，斷言有沒有被放寬。

## 已定案，不當成發現
佇列還沒有讀者與回收者，所以這個提交不得單獨發行；upsert 列長期保留是刻意的；成本帳本的 6 項差異（寫入列數 9→11、recall evaluator 的 rows、bytes、vmSteps、fixture 雜湊）等使用者一次批准；TEXT 主鍵為 NULL 的列不入列；產品不改主鍵。已覆蓋（record-changes、change-map、project-data-coverage、stored-times 測試）；缺：還原清空、專案刪除時清投影列、開檔改寫時間後重建，這三件屬後面的提交。

## 必讀清單
packages/storage/src/{schema-migrations,change-map,session-deletion-service,project-deletion-service,project-data-transfer,database-redaction}.ts；tests/storage/{record-changes,change-map,project-data-coverage}.test.ts；docs/experiments/p26-change-queue/README.md。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 60 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 change-queue」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
