# 紅隊：第一階段出口修正（決策合併、時間補回、同鍵不同內容）

輪次：出口修正實作紅隊 第 2 輪｜產品改動：無

不變式範圍：全部（專案資料的匯出、匯入、合併；升級補值；帶鍵的內容寫入）

本任務不屬 Phase 2–4。

基準：0f627e4dcddc0fae186b9e10eb2d3ee32737a218
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-fix，六個提交，起點 6901304281b6b1493eabfffafd668334526de1a2。

## 退一步
結論三選一並說理由：可以合併；修後合併；停止並改設計。

## 要打破的主張（只看這次修正，不重審整串）
上一輪已隨機跑過數千組，找到兩個問題並修正。這一輪只確認修正本身，不重找已知限制。
```
計畫佔用的唯一鍵 = 會寫入的列（add、update）的鍵；沒有要寫的列由資料庫現況代表
evidence 重送比對與保存用同一份文字（落單的 surrogate 先換成 U+FFFD）
```
1. **唯一鍵**（packages/storage/src/project-data-transfer.ts 的 addPlan 與 plannedUniqueKeysForRow）：每一個處置（add、update、keep、duplicate、conflict、skip 等，以程式為準）逐一列表：不登記鍵時，後面的列會不會被誤放行，造成匯入中途撞唯一索引。每一張有唯一索引的匯入表都要看，不只決策：session_decisions、outstanding_items、knowledge_page_versions、report_requests、knowledge_items、sessions 的冪等鍵。用真的匯出與匯入、兩種 ID 順序、兩種匯入策略跑。
2. 同一份檔案內有兩列同鍵：預覽報的數與實際寫入一致，失敗時整批復原。
3. evidence：成對與落單的 surrogate、空白、只差遮蔽、作廢後重送，原樣重送永遠是重播。同類的 Knowledge 重送是否也一致（只報告）。
4. 逐一核對這一輪改過的測試（tests/storage/outstanding-items.test.ts、search-repository.test.ts、project-data-decision-merge.test.ts、replay-content.test.ts）：斷言有沒有被放寬；把修正還原後，對應的新測試是不是會紅。
5. 三台、含作廢與重複文字的隨機匯入至少 1,000 組：不得有例外、衝突或遺失已審結論。

已知、不當成發現：docs/user-guide.md「兩台電腦合併審查結果與 Knowledge 的已知限制」列的七點；報告摘要第一次發布為準；毫秒級視窗。

## 必讀清單
packages/storage/src/{project-data-decision-sets,outstanding-item-membership,project-data-item-sets,project-data-transfer,session-decision-service,knowledge-service,schema-migrations}.ts；store.ts 的 attachEvidence；tests/storage/project-data-decision-sets.test.ts、replay-content.test.ts、version-rank-scan.test.ts；docs/mcp-tools.md 與冪等鍵有關的段落。
不做前例研究：設計與前例已定案，這輪只找反例。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點 6901304281b6b1493eabfffafd668334526de1a2 跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。
- 逐一核對被改過期望值的既有測試（`git diff 6901304281b6b1493eabfffafd668334526de1a2..HEAD -- tests`）：新期望是不是規則推得出來，有沒有斷言被放寬。
- 遮蔽或安全相關的發現只寫在最後一則回覆，不寫進任何檔案、提交或公開處。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 60 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 exit-fix-r2」：第一行「H <n> M <n> L <n>」與結論；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令；路徑寫資料夾本身，搜中文先 export LC_ALL=C.UTF-8）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
