# 紅隊：英文化第 A 批實作（MCP 與外掛自己產生的文字，#724）

輪次：英文化第 A 批實作紅隊 第 1 輪｜產品改動：無

不變式範圍：單點（apps/mcp 與外掛腳本自己產生的文字；儲存層回傳的文字在後面的批次）

共用狀態：無（語言證據檔的讀寫在第 0 批已驗，本批只讀）

本任務不屬 Phase 2–4。

基準：68ddacf93b0aa20c547ee5572ca77316ab902c23
儲存庫 Ponpon55837/WorkLog.Ai，分支 claude/exit-english-a-r2，四個提交，起點 9790881e89a9917f246af218aa92eff793c60598。

## 要打破的主張
```
L(行程) = 語言紀錄檔 ?? 系統語言；MCP server 啟動時讀一次，launcher 每次輸出時讀
L = zh-TW ⇒ 所有工具說明、契約、提示、資源、行程訊息與起點逐位元組相同
L = en-US ⇒ 本批文字不含中文字，例外只有儲存標記「資料不足」、觸發語「整理未結項」、欄位說明與 work-record-and-report-format 文件
英文契約引用的畫面標籤 = 網頁英文語系檔同一鍵的值
Node 太舊時的拒絕訊息在舊 Node 上仍載得動（只用內建模組與旁邊兩支腳本）
```
1. **逐位元組相同**：起點與基準各建置一份，中文證據下用真正的 stdio 連線比對 initialize 的 instructions、tools/list、prompts/list 與 get、resources/list 與每個 read、錯誤與重新連線訊息、launcher 與監督行程的每個輸出。
2. **英文下的意思**：逐句比對中英文，有沒有多說、少說、改變條件或必填要求；輸出語言的指示會不會讓中文使用者在英文系統上得到英文紀錄（證據檔為中文時一定要中文）。沒有 Accept-Language 之類的別條路。
3. **語言的時機**：行程啟動後切換畫面語言，哪些立即變、哪些要重新連線；說明文字有沒有說錯。證據檔不存在、壞掉、唯讀、權限不足、是資料夾或 FIFO 時仍啟動。
4. **打包後**：外掛包、獨立套件與 App 安裝檔裡的 MCP server、launcher、hook 帶到語言模組並讀同一個設定目錄；`packages/shared/src/mcp-runtime.ts` 的執行期清單與真正匯入的檔案一致（多或少都算發現）。storage 直接匯入 plugins/ 下的模組，打包與宣告檔是否正確。
5. **存入與雜湊**：在英文下走報告彙整、知識頁、候選、交接、收尾的全部寫入，存進資料庫或參與雜湊、指紋、重送比對的文字與起點相同；先用中文啟動建立請求、換英文重送同一鍵，結果是重送而不是衝突。
6. **大小上限**：英文較長；instructions、tools/list 與各回條仍在既有的長度預算內，沒有必要指示被截掉。
7. **舊 Node**：從 nodejs.org 取一個不支援的版本（例如 20.x）實際執行閘門、hook 與 launcher，訊息語言正確、結束碼與起點相同、不丟載入錯誤。
8. **測試改動**：`git diff 9790881e89a9917f246af218aa92eff793c60598..HEAD -- tests`：既有斷言有沒有放寬；launcher 測試壓住計時器後是否還測到原本要測的事。
9. **文件**：CHANGELOG、1.8.0 notes、docs/mcp-tools.md 與程式一致。

已知、不當成發現：儲存層與其他套件回傳的文字仍是中文（completeness 資源的「過時未檢查」也是）；命令列與診斷在 C 批；第 0 批 CHANGELOG 列的限制；docs/status.md 等發版才寫。

## 必讀清單
apps/mcp/src/{contracts,agent-resources,server,index-main,launcher,supervision,store-access}.ts；plugins/work-intelligence/scripts/{node-range,display-language,desktop-integration}.mjs；packages/shared/src/mcp-runtime.ts；packages/storage/src/database-connection.ts；tests/mcp/{mcp-language,process-language}.test.ts。
不做前例研究：設計與前例已定案，這輪只找反例。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
- 每個 H／M 要有最小反例與可重跑指令，並先試著推翻自己；同時在起點跑一次，說明是這次造成的還是原本就有。沒有反例就說沒有，不要湊數。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 60 分鐘內。不跑完整套件，驗收由主會話另外做。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。測試檔放未追蹤檔案，全文貼進回報。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 雲端紅隊 english-a」：第一行「H <n> M <n> L <n>」與結論（可以合併／修後合併／停止並改設計）；每個發現的主張、位置、重現程式全文、最小修法（優先刪除或簡化）；逐項結果；## 四問（根因、同類、公式、有沒有動測試）；## 同類（附 git grep 指令；路徑寫資料夾本身，搜中文先 export LC_ALL=C.UTF-8）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（寫沿用）；## 未查。
