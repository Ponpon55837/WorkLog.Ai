# 紅隊：副本交出就不刪、沒完成就停（#666 第 3 輪）

輪次：#666 實作紅隊 第 3 輪｜產品改動：有（審的是 9 個產品提交，紅隊自己不改）

不變式範圍：全部（App 主行程的刪檔、停服務、恢復原服務、備援連接埠記號）

本任務不屬 Phase 2–4。

基準：9917b629091c28352ac538fc5439dd337bfdf934
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-666-restore-r3，9 個提交，起點 5cefd06df83704ef60c5838f84c978f6cb7c77d1。

## 退一步
退一步：第 2 輪的三個 M 都來自「用推斷決定能不能刪、有沒有停」。第 3 輪改成刪掉推斷。同一處如果又找到 H 或 M，結論要在「刪除或簡化」「列為限制」「停止並改設計」裡選，不再補條件。

## 要打破的主張
只打這次的改動，對照 5cefd06df83704ef60c5838f84c978f6cb7c77d1。
```
App 主行程          永遠不刪它複製或還原出來的資料庫
寫檔的子程序        只刪自己這次沒寫完的檔，而且在回覆之前
操作沒完成 ∧ 這次服務已啟動   ⟹ 停掉這次的服務
稱 stopped          ⟺ 停止報告是 exited ∧ portReleased，或 supervisor 沒有服務
備援連接埠記為不能用 ⟺ 備援也因連接埠失敗
切換失敗 ∧ 原本有服務 ⟹ 盡力帶回原服務；帶回成功就不開修復提示
```
1. **弄丟資料**：任何一條路讓已交給服務的檔被刪、挪走、覆蓋。
2. **說的和實際不一致**：畫面說失敗但服務在新檔；稱停止但服務還在；留下檔案卻沒告訴使用者；帶回原服務後仍開修復提示，或沒帶回卻不提示。每一個 `managed.start`、`managed.stop`、`supervisor.stop` 的呼叫處都走一遍。
3. **停錯服務**：操作失敗時停掉的不是這次啟動的那個；自動重試、連接埠變更、備份還原、維護、結束 App 與停止交疊；`already-running`、同編號重送、操作忙碌時誤停。
4. **帶不回或無限重試**：原服務帶回也失敗時停在哪裡，會不會一直重試。
5. **備援連接埠**：該記沒記、不該記卻記；回給使用者的失敗原因是不是最能解決問題的那個。
6. **協定刪除**：`remove-database` 通道刪掉後，新舊 App 與子程序混用時會不會卡住；有沒有留下沒人用的程式。
7. 最後一個提交（9917b629）讓複製前的停止與網路磁碟判定後的停止共用同一條規則：停不掉時狀態寫 running，看有沒有地方因此卡住或說錯。
8. 逐一核對改過期望值的既有測試（`git diff 5cefd06df83704ef60c5838f84c978f6cb7c77d1..HEAD -- tests`）：斷言有沒有被放寬；被刪掉的測試原本守的事，現在由誰守著。

已知、不當成發現：失敗的副本會留下，每試一次多一份；啟動前停不掉原服務（PORT_NOT_RELEASED）時仍稱 stopped；備援記號要到設定的連接埠啟動成功才清；停服務途中自動重試搶先時可能多顯示一次失敗；並行的位置判斷可能留下較舊的結論（只供顯示）；備份檔的刪除只看路徑（另一張卡）；MCP、API、CLI 會在原地升級（使用說明已寫）；54552456 到 43e2de9a 過不了 unused 檢查（合併前會折疊）；沒有 Electron 畫面與 Windows、macOS 實機。

## 必讀清單
apps/desktop/src/main/{backend,index,local-copy,restore-to-local,first-run,ipc,approve-migration,storage-risk,quit,change-port}.ts；packages/desktop-core/src/backend/{managed-service,backend-supervisor}.ts；packages/desktop-core/src/shell/{copy-to-local,startup-fallback,storage-start-policy}.ts；apps/server/src/{database-copy,desktop-child}.ts；tests/desktop-core/desktop-switch-outcome.test.ts（真的子程序、supervisor、日誌檔、設定檔，可直接加案例）。
設計依據（主會話的檔案，你讀不到，結論已寫在上面的公式）：S/redesign/advice-666-r3.md、S/redesign/advice-666-r3-disposition.md、S/redesign/research-666-r3-inventory.md。
盤點變動的處置：served 31→21（通道與 `served` 已刪，剩下的是別的名稱剛好相符）；restore 4→6（`restorePrevious` 改成共用函式並多一個呼叫處）；stop 4→5（操作沒完成就停）。三者都是這輪改動本身，逐一核對。
不做前例研究：設計與前例已定案，這輪只找反例。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己。沒有反例就說沒有，不要湊數。
- 遮蔽或安全相關的發現只寫在最後一則回覆，不寫進任何檔案、提交或公開處。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 60 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 666-restore-r3」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令；路徑寫資料夾本身，搜中文先 export LC_ALL=C.UTF-8）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
