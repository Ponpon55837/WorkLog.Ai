# 紅隊：背景推進、重設、永久刪除（#659，P2-3 第 4 批）

輪次：p23-lifecycle 實作紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（只審下列四個提交；推進的狀態機已用模型窮舉過）

共用狀態：無（設計階段模型 427,992 個狀態 0 反例、11 個錯版全紅；這輪驗的是程式有沒有照式子寫、接線有沒有漏）

基準：86806628ec62542ea76917a2e82a4ca51f38db05
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-projector-r3。要審最後四個提交：94ecd5c7（合約收緊）、1d4a3acc（推進）、15c92878（重設）、86806628（永久刪除）。起點是 81de43ec。

## 要打破的主張
```
訊號 σ        = (PRAGMA data_version, total_changes())      不讀任何表；兩個值都只和自己上次讀到的比
Items         = { (p, 變更), (p, 走訪) : p ∈ 清單 } ∪ { 回收 }，固定順序
Work(快照)    = { (p, 走訪)  : 沒有列 ∨ 存的版本 < 程式版本 ∨ (版本相等 ∧ 有 walk) }
              ∪ { (p, 變更)  : 版本相等 ∧ last_revision < MAX(record_changes.revision) }
              ∪ { 回收       : ∃ 佇列列 op <> 'upsert' ∧ revision ≤ W }        W 照 ruling-p23-build
              存的版本較高的投影不產生任何項
初值          pending = true；seen = 無；turn = 0；fails = 0；at = now
tick(now)     σ' = 讀訊號
              ¬pending ∧ σ' = seen            ⟹ at = now + T                    （閒置：只讀訊號）
              否則 pending = true；seen = σ'（先記基準）；I = Work(讀快照)
                I = ∅                         ⟹ pending = false；at = now + T    （唯一清除 pending 的地方）
                I ≠ ∅                         ⟹ i = I 中從 turn 起循環的第一項；r = 一片(i)；turn = i + 1
                                                 fails = r 丟錯 ? fails + 1 : 0（忙碌不算丟錯，也不歸零）
                                                 at = now + (fails ≥ |I| ? T : g)
g             = max(g0, 上一片持鎖時間 h)        前景搶到鎖的機會 g/(g+h) ≥ 1/2
忙碌          ⟺ db.isTransaction ∨ SQLite 結果碼是 BUSY 或 LOCKED
停止          關閉，或片丟出 DatabaseSchemaChangedError：取消計時器，之後不再 tick
一片的上限    變更片：maxEntities 個單位，且單位之間檢查 budgetMs；走訪片：maxEntities′ = clamp(1, n·τ/h, N)
主執行緒等待  ≤ 一片的持鎖 ≤ budgetMs + 一個單位的時間
改用 worker   ⟺ n = 1 時 h 的 p99 仍 > τ（單位不可再切） ∨ L 規模在 g/(g+h) = 1/2 下追平時間超過 P2-10 定的目標
刪除交易      r0 = 交易開始時的 data_revision；提交前對 revision > r0 的佇列列跑 cover，不移動檢查點
              存的版本 < 程式版本 ⟹ 重設(p)；沒有列 ⟹ 不做（表本來就空）；存的版本較高 ⟹ 丟錯，整個刪除退回
clearDerived  = descriptor 裡 kind 為 projection、queue 的每一張存在的表 DELETE（含 projection_state）
生命週期不變式 每個不經變更 trigger 改事實的步驟，在同一個交易呼叫 clearDerived
```

補充裁定：自己提交後不喚醒（T = 2,000 ms 內會看到）；匯入子行程不補做；掃動用 store 主連線；存的版本較高時永久刪除整個丟錯退回；非忙碌的錯誤只退避、不寫日誌。

`clearDerived` 的呼叫點：還原（暫存副本、改路徑的同一交易）、`db:redact --apply`（同一交易）、開檔時恢復時間 trigger 而且真的改寫了值。`db:maintain` 與匯入的 trigger 卸除不呼叫（實作者讀碼認為不改事實；請驗證）。

## 必做
1. **接線**：真的啟動 API 與兩個 MCP 行程開同一個檔，用自己寫的投影（以 `startProjectionSweep(清單)` 或在未追蹤的複本裡登記），任一行程 SIGKILL、正常離開、在片中被殺；沒有任何讀寫之後投影在 T 加幾片內變成目前。MCP 行程能自己結束，不因計時器留著。store 關閉時、關閉後、重新開啟時計時器不碰已關的連線。
2. **和前景共用一條連線**：跨 `await` 開著的讀取語句、迭代中的 `iterate()`、匯出串流、`runReadTransaction` 進行中，掃動醒來會怎樣；`db.isTransaction` 擋不擋得住每一種。前景 `busy_timeout` 在片丟錯後有沒有還原。
3. **忙碌與磁碟**：別的行程長時間持鎖；資料庫變唯讀；磁碟滿（能植入就植入）；另一個行程升級 schema；還原在掃動開著時換檔；Windows 語意推論即可，標明未測。
4. **重設**：找出每一個不經變更 trigger 改事實的路徑（卸 trigger、直接 ATTACH、VACUUM INTO、migration、修復指令、匯入的雜湊搬運），逐一證明有清或不需要清。先放一份故意改壞的投影列再走每個入口，看會不會留下。
5. **永久刪除**：三個入口（Session、專案、知識頁），含外鍵連帶、交易中丟錯、投影在建立中、存的版本較低與較高、聚合扣除、被刪的擁有者同時有未套用的佇列列；刪除後立刻查投影表，不得留下任何被刪資料的文字。先刪後匯入同一筆。
6. **片的時間**：走訪片沒有時間預算，單位數依上一片的持鎖時間調整。構造「先 500 筆很小、接著一批很大」的擁有者，量最長持鎖；若超過 1 秒，提出最小修法（優先刪掉 walkUnits 這個機制，讓走訪和變更片用同一個時間預算）。
7. **閒置成本**：清單為空與非空時，閒置只執行一句讀訊號；三個行程同時閒置會不會互相喚醒停不下來（自己的片、checkpoint、回收都會改訊號）。
8. **測試有沒有牙齒**：自選 6 種提交說明裡沒有的錯法實際改壞（包一層 `timeout 120`，避免無限迴圈留在背景），看哪個測試變紅。
9. 短負載壓力測試：`WI_SQLITE_STRESS_SECONDS=6 pnpm test:sqlite-stress` 跑三次。

## 已定案，不當成發現
還沒有產品投影，清單是空的，所以現在只有回收會寫；四個提交不得單獨發行；讀者三態、進度通知、worker、抖動不做；g0、時間上限、單位上限是暫定值；清空在一個交易；整套測試與三個凍結檢查由主會話驗收；工作量帳本在起點 81de43ec 就是紅的（等核准）。

## 必讀清單
packages/storage/src/projector/{sweep,projector,derived-tables,maintenance,projections}.ts；packages/storage/src/{sqlite-transaction,store,backup,database-redaction,database-initialization,database-maintenance,schema-migrations}.ts；三個 *-deletion-service.ts；apps/server/src/start-api.ts；apps/mcp/src/index-main.ts；tests/storage/{projector-sweep,derived-reset,permanent-deletion-projections}.test.ts；tests/stress/。
不做前例研究：設計與前例已定案（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md），這輪只找反例。
已覆蓋（projector-sweep、derived-reset、permanent-deletion-projections 測試）：開機積壓、別的連線提交後離開、忙碌、輪流、版本並存、單一行程片中被殺；缺：本檔第 1（真的 API 加 MCP）、2、4、6、7 項。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 80 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 p23 背景推進」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
