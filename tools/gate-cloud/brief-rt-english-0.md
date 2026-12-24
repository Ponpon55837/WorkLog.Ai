# 紅隊：英文化第 0 批實作（語言判斷的共用基礎，#724）

輪次：英文化第 0 批實作紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（hook 提醒與報告摘要兩個輸出，加語言證據檔的讀寫）

共用狀態：無（證據檔是單一值、暫存檔加改名、後寫為準；寫入規則在設計階段已窮舉）

本任務不屬 Phase 2–4。

基準：d3a96a4436e3703c7dbf73eba717237eecb0481a
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-english-0，兩個提交，起點 08266c76c53cb6ac4bc4d51221c9b667dc0d1022。

## 要打破的主張
```
讀()    = 一般檔案、不超過 1 KB、值合法 ? 值 : 沒有        非阻塞開檔
寫(L)   = 暫存檔加改名、0600；L = 讀() 時不寫；失敗不影響呼叫者；後寫為準
系統    = /^zh\b/i.test(Intl 預設語言) ? zh-TW : en-US
L(行程) = 讀() ?? 系統           L(REST) = ?locale ?? 有效標頭 ?? 讀() ?? 系統
誰寫    = 後端由 App 啟動：只有 App 寫，每次決定都寫；其他：標頭有效 且 ≠ 讀() 時由伺服器寫，在 Host、Origin 檢查之後，預檢不寫
L = zh-TW ⇒ 輸出與起點逐位元組相同；沒有證據且系統不是中文 ⇒ 兩個輸出的固定文字不含中文字
```
1. **逐位元組相同**：用起點與基準兩份建置，中文證據下比對 hook 的全部輸出（有無開始時間、0/1/20/21 個檔案、缺變更狀態、壓縮前後、Codex 與 Claude 兩邊）與 periodSummary（有無專案、沒有工作、進行中、超量 Session）。含長度截斷處：英文較長，截斷會不會切掉必要的指示。
2. **打包後的 hook**：外掛包、獨立套件與 App 安裝檔裡的 hook 是否真的帶到語言模組並讀到同一個設定目錄。實際執行 `scripts/` 底下的外掛與獨立套件建置，在英文系統與中文證據下各跑一次打包後的 hook。
3. **設定目錄一致**：App、伺服器、hook 三方算出的設定目錄在有自訂環境變數、沒有 HOME、Windows 路徑（讀碼即可）時是否相同；不同就是寫了別人讀不到。
4. **寫入時機**：Host 或 Origin 不合、預檢、App 啟動的後端、不合法標頭、`?locale=`（只影響回應，不寫）。每個請求多一次讀檔的成本量一次。設定目錄是唯讀、是連結、檔案被換成 FIFO 或資料夾時請求仍正常。
5. **網頁**：第一個請求、切換語言、英文檔載入失敗、多分頁。切換後報告摘要會重取；沒有多餘的整頁重取迴圈（切換造成的重取再觸發切換）。用起點對照重取次數。
6. **存入與雜湊**：在英文證據與英文標頭下走報告彙整的全部路徑（REST 與 MCP），存進資料庫或參與雜湊、指紋的文字與起點相同。
7. **英文意思**：兩張文字表逐句比對，英文有沒有多說、少說或改變條件（給 Agent 照做的指示不可含糊），單複數正確。
8. 改過的既有測試（`git diff 08266c76c53cb6ac4bc4d51221c9b667dc0d1022..HEAD -- tests`）：斷言有沒有被放寬；共同設定預放中文證據，有沒有讓原本該抓到的問題看不到。

已知、不當成發現：CHANGELOG 的五條限制；匯出 Markdown 標題仍是中文（下一批）；`routes/usage.ts` 自己用 accept-language（下一批）；MCP 固定繁中（後面的批次）；直接呼叫 REST 帶標頭會改證據。

## 必讀清單
plugins/work-intelligence/scripts/{display-language,desktop-integration,node-range}.mjs；apps/server/src/server.ts；apps/desktop/src/main/language.ts；apps/web/src/{api/transport.ts,i18n/index.ts,composables/useAppRefresh.ts}；apps/mcp/src/{finalize-reminder-core,codex-finalize-reminder-core,reminder-text}.ts；packages/storage/src/{report-service,report-summary-text,report-synthesis-service}.ts。
不做前例研究：設計與前例已定案，這輪只找反例。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 60 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 english-0」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令；路徑寫資料夾本身，搜中文先 export LC_ALL=C.UTF-8）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
