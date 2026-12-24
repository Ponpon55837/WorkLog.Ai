# 任務：語言判斷的共用基礎，加兩個使用者（#724 第 0 批，雲端）

輪次：英文化第 0 批 第 1 輪｜產品改動：有

不變式範圍：單點（第 0 批只有兩個輸出文字的使用者：hook 提醒、報告的 periodSummary；其餘固定文字在後面的 A、B、C 批）

共用狀態：無（證據檔是單一值、暫存檔加改名、後寫為準，讀不到就當沒有；寫入規則已在設計階段用模型窮舉過，見「依據」）
欄位讀者：不碰資料庫欄位，不新增 SELECT *；核對指令 `git grep -nE "SELECT \*" -- packages/storage/src/report-service.ts`。

本任務是 1.8.0 發布前的英文化，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-english-0。

不做前例研究：理由是設計階段已做完前例、兩輪紅隊與兩次顧問複核，本批只照定案實作。

## 根因
文字在產生的地方就定了語言，而使用者看到的語言只有畫面知道，其他出口（hook、報告摘要）沒有共用的地方可查。做法：畫面把「使用者選的語言」留成一個小檔，其他出口讀同一個檔；文字依語言取。

## 式子
```
證據檔 = <設定目錄>/display-language.json，內容 {"language":"zh-TW"|"en-US"}
讀()   = 一般檔案、不超過 1 KB、值合法 ? 值 : 沒有          非阻塞開檔（FIFO、裝置檔不可卡住）
寫(L)  = 暫存檔加改名、0600；L = 讀() 時不寫；失敗不影響呼叫者；後寫為準
系統   = /^zh\b/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? zh-TW : en-US
L(行程)= 讀() ?? 系統                                     真的要輸出文字時才算
L(REST)= 請求明示的 locale ?? 有效標頭 ?? 讀() ?? 系統       每個請求算一次，沒有「記得的值」
誰寫   = 後端由 App 啟動（有桌面服務物件）：只有 App 寫，每次決定顯示語言都寫，包含啟動時沒有改變
         其他：標頭有效 且 標頭 ≠ 讀() 時由伺服器寫，在 Host 與 Origin 檢查都通過之後
標頭   = x-work-intelligence-locale，值只收 zh-TW、en-US，其餘當作沒帶；不用 Accept-Language
```
驗收式：`L = zh-TW ⇒ 輸出與今天逐位元組相同`；`沒有證據 且 系統不是中文 ⇒ 兩個使用者的固定文字不含中文字`。

## 要做
1. **語言模組** `plugins/work-intelligence/scripts/display-language.mjs` 與 `.d.mts`，放法照同資料夾的 `node-range.mjs`（apps 以相對路徑引用，後面的批次讓 launcher 直接用）。設定目錄用同資料夾 `desktop-integration.mjs` 的 `configDirectory`。內容：讀、寫、系統、L(行程)。只有這一份實作；沒人用的匯出不要留。列出所有明列外掛檔案的清單（`git grep -n "node-range.mjs"`），該加的一起加。
2. **伺服器** `apps/server/src/server.ts`：
   - `applyCorsHeaders` 的允許標頭加上新標頭。
   - `handle()` 在 Host、Origin 檢查之後取 L(REST) 並照「誰寫」寫入；OPTIONS 不寫。寫入失敗只記錄，不影響回應。
   - 路由取得 L 的方式只開一條（例如放進 handler 的參數），`routes/reports.ts` 用它。
3. **網頁** `apps/web/src/api/transport.ts` 的 `fetchResponse` 每個請求送標頭，值是**使用者選的語言**（`i18n/index.ts` 的 `requestedLocale`，不是 `currentLocale`：中文檔載入失敗時畫面是英文，不可以寫成證據）。確認第一個請求送出時已經是偵測後的值，不是模組初值；做不到就在偵測前不送標頭。直接用 `fetch` 或 `EventSource` 而沒經過 `fetchResponse` 的地方列出來，能帶的帶，不能帶的說明原因。
   切換語言後呼叫 `invalidateActiveQueries()`，讓後端給的文字重取一次。
4. **App** `apps/desktop/src/main/language.ts`：`load`、`apply`、`set` 每次決定顯示語言都寫證據檔，包含沒有改變而提早返回的那條路；`en` 對映成 `en-US`。`preferences.json` 不動。寫入不可擋住啟動。
5. **使用者一：periodSummary** `packages/storage/src/report-service.ts`（periodScope、oversizedNote、inProgressNote、periodSummary）：語言是必填參數，沒有預設。REST 傳 L(REST)；MCP 在 A2 批之前明定傳 `zh-TW`；**會存進資料庫或進入雜湊的路徑一律 `zh-TW`**（`report-synthesis-service.ts` 等，逐一確認並列表）。效能工具與等價工具明定傳 `zh-TW`。
6. **使用者二：hook 提醒** `apps/mcp/src/finalize-reminder-core.ts`、`codex-finalize-reminder-core.ts`：兩個檔案所有輸出文字都有兩種語言；L 只在真的要輸出文字時才讀一次。日期、路徑、指令名與欄位名不翻譯。
7. **文字表**：每個領域一張 `Record<代碼, Record<語言, (參數) => string>>`，放在使用它的模組旁邊；少一種語言時型別檢查要失敗。不做通用框架、不加後備語言。英文句子要自然，意思與中文逐句相同，不加新資訊。
8. **測試共同設定**：`tests/helpers/isolated-environment.ts` 給每個測試的設定目錄放中文證據，開子行程的輔助函式（`bounded-process.ts`、`process-limit.ts` 等）一併帶到，讓現有斷言不用改。英文分支另寫測試。已知會受影響：tests/mcp/agent-observation、tests/server/dashboard、tests/scripts/entry-through-symlink；測「設定目錄壞掉」的用環境變數 `LANG=zh_TW.UTF-8`。
   不可以為了過關改既有斷言的文字。需要改就停下回報是哪一個、為什麼。
9. `CHANGELOG.md` 與 `docs/releases/1.8.0-notes.md`（中英兩段都寫）各加一條，含限制：升級後還沒開過網頁或 App、系統語言又偵測不到中文的人會先看到英文，開一次就恢復；系統語言是中文的英文使用者會先看到中文，開一次就改正；`LC_ALL=""` 時偵測不到系統語言；多個分頁或伺服器共用設定目錄時跟著最後一個請求；網頁用 `VITE_API_URL` 連到舊伺服器時新標頭會被擋。

## 要有的測試（每個都要證明拿掉對應改動會變紅，輸出貼進報告）
- 讀：不存在、空檔、超過 1 KB、不是 JSON、值不合法、資料夾、FIFO（Windows 略過）都當成沒有，而且立即返回。
- 寫：值相同時不動檔案（比 mtime 與 inode）；權限 0600；設定目錄不能寫時請求照常成功。
- 伺服器：Host 或 Origin 不合的請求不寫；有桌面服務物件時帶標頭也不寫；標頭值不合法不寫；預檢回應列出新標頭；明示的 locale 優先於標頭。
- 網頁：每個請求都有標頭；中文檔載入失敗時仍送 zh-TW；切換語言後查詢會重取。
- App：啟動時語言沒有改變也寫；`en` 寫成 `en-US`。
- 兩個使用者：中文證據時輸出與基準逐位元組相同（用固定字串，不用同一張表算期望值）；沒有證據且 `LANG=en_US.UTF-8` 時所有輸出不含 `\p{Script=Han}`；每一個代碼兩種語言都實際產生過一次。
- MCP 的報告與存入資料庫的文字，在英文證據下仍與今天相同。

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並寫成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：S/redesign/design-724-english-v4.md（含顧問增補）、S/redesign/advice-724-v4.md、S/redesign/rt-724-design-disposition.md、S/redesign/adv-724/evidence.model.mjs（反例 0，三個錯版變紅）；工作記錄查詢 S/wi-q/s-lang0.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-english-0 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-web-code-style` 三份規範。
- 分成兩個提交：一、語言模組、伺服器、網頁、App 與測試共同設定；二、兩個使用者。每個提交都要能單獨建置、通過型別檢查與相關測試，且沒有未使用的匯出（第一個提交裡若有只給第二個用的匯出，就放到第二個）。
- 不改 `packages/storage/bench/work-baseline.json` 與任何凍結的門檻檔。數字變了就停下回報。
- 不放寬、不跳過任何檢查。commit 英文訊息，寫明式子；推送的內容不寫模型名稱。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`pnpm test:coverage:rest`（逐套件跑，一個紅不要停）、tests/storage 裡與報告有關的測試與掃描原始碼的帳本測試（version-rank-scan、version-rank-writes、adv675-p6-inventory、cross-join-naming、git-source-boundary）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`。
- 只推 claude/exit-english-0；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 英文化第 0 批結果」：起始與結束 SHA；每個提交做了什麼；式子落在哪個檔案哪一行；存入或雜湊的路徑清單；沒經過 `fetchResponse` 的請求清單；變紅的證據；兩張文字表的中英對照全文；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令；路徑寫資料夾本身）；`## 測試`；`## 四問`；`## 未查`。
