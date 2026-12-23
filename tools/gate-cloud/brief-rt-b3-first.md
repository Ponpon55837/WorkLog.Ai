# 雲端紅隊：請求表前段四個修正（#659 批次 b3）

輪次：批次 b3 前段實作紅隊 第 1 輪｜產品改動：有

不變式範圍：全部（匯入尾段的自動改寫；候選、報告重試、清理與審查請求的每一個狀態入口）

本任務不屬 Phase 2–4。

基準：0af14be133e488938102ef17a0b98c0039ed6bb7
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-b3-r2。只審這四筆：b39525c3、9760b0c5、cb4ffcb7、0af14be1（`git diff be8ce599..0af14be133e488938102ef17a0b98c0039ed6bb7`）。

## 退一步
結論三選一並說理由：可合併；修後合併；停止並改設計。沒有反例就說沒有，不要湊數。

## 要打破的主張
```
F1  自動封存／撤回確認(列) = (同內文, 新狀態, 該列的秩 + 1 ms)，只由列的內容決定
F2  寫入候選 ⟹ 同一個交易內請求仍在進行中
F3  重試 id = sha256("report-retry:" + 原 id) 前 32 個十六進位字元
F4  進行中的清理／審查：未裁決 > 0 ⇒ 值不變；= 0 且有結論 ⇒ completed；= 0 且無結論 ⇒ cancelled
```
1. F1：兩台或三台以任意順序互匯，加上中途的編輯、封存、還原、取代、確認與撤回：較晚的使用者編輯不會輸給自動改寫；兩台最後逐欄相同；再匯一次零寫入。找秩 + 1 ms 反而造成假衝突、狀態來回跳、或時間倒退而讓「過時」「最近更新」等讀取說錯的情形。秩為空或時間寫法不同（時區、精度）的舊列也要試。
2. F1 的呼叫者分類（使用者動作 vs 自動）沒有錯；匯入預覽的筆數與實際寫入一致。
3. F2：認領、提交、取消、逾時重領、開下一筆，兩個行程任意交錯：不會重開已結束的請求，不會有兩套候選；輸掉競爭的一方得到正確回答，且零寫入。
4. F3：兩台各自重試、只有一台完成、重試的重試、有一台已有舊版亂數 id 的重試，經兩個匯入入口：說清楚哪些收斂、哪些仍衝突，衝突時有沒有寫了一半。
5. F4：提交、`complete: true`、刪除 Session（單筆、連續多筆、同一請求兩種項目）、匯入、取消的任意順序：進行中的請求只要沒有可做的項目就會結束，還有未裁決的項目就不會結束；結束的請求不再被寫；專案接著能開新的請求。
6. F4：cancelled 的審查請求帶固定的 failureReason，網頁、REST、MCP 顯示與說明一致，不會被當成失敗而要使用者重試。
7. F4：未裁決 > 0 時仍寫回同樣的值（讓 data_revision 加一，帳本才不變）。找它在刪除 Session 的路徑造成的副作用。
8. 四項都沒有改變既有回覆的欄位；docs/mcp-tools.md、docs/rest-api.md、CHANGELOG 與程式一致。

已知、不當成發現：毫秒級窗口；舊版已用亂數 id 建立的重試互匯仍衝突；升級前已卡住的請求不會自動修復；重匯舊檔讓已回答的知識頁更新請求復活（另有卡片）；兩個只影響回應的小問題（審查認領改到 0 列仍回內容、回補回應的狀態在程式裡設）。

## 必讀清單
docs/experiments/inventory-b3/README.md（分支 claude/exit-inv-b3，用 git show 讀，含重現腳本）；packages/storage/src/{version-rank,knowledge-service,knowledge-candidates,report-synthesis-service,request-settlement,outstanding-cleanup-service,agent-review-service,session-deletion-service,project-data-transfer}.ts；tests/storage/{import-automatic-dates,knowledge-candidate-races,report-retry-id,request-settlement}.test.ts。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。
不做前例研究：設計與前例已在盤點與顧問階段完成，這輪只找反例。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己。寫一支短的隨機產生器：交錯項目數、操作種類、順序與入口，斷言主張 1、3、5；每個情境用新的行程，因為同一行程的時鐘只會往前，會造成假的衝突，跑到一分鐘內能完成的次數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 60 分鐘內。
- 不改產品檔、不推送、不開 PR、不留言、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊結果 b3-first」：第一行「H <n> M <n> L <n>」與結論；每個發現的主張、位置、重現程式全文；八項主張逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
