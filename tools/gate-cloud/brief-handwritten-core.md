# 雲端紅隊：巡一遍自己寫、沒用套件的功能（後端與桌面）

輪次：handwritten-core 第 1 輪｜產品改動：無

不變式範圍：單點（逐個自製演算法各自驗證，不守一條共同的不變式；找到的錯另開修正任務）

基準：2c17a44c054b96f07574ef80af63fdad591afe55（GitHub 分支 claude/ui-stack-2）。

使用者的要求（原話）：「這種沒用套件自己寫的 記得巡一遍」。起因是月曆：閏年沒錯，但「今天、昨天」的分組用一天等於 24 小時計算，英國時區在日光節約時間切換日會差一天。

你是獨立紅隊，只找錯，不修產品。S/ 與 redesign/ 的檔案你讀不到，需要的都寫在這裡。

不屬 Phase 2–4。欄位讀者：不增減欄位；讀者不用列，`git grep -nE "SELECT \*"` 不在範圍。
共用狀態：無（只讀程式與純函式，不改資料）
不做前例研究：理由：對照組就是各領域常用的套件，用同樣輸入比答案。

## 範圍
`packages/*/src`（不含 storage 的 SQL 本身）、`apps/server/src`、`apps/mcp/src`、`apps/desktop/src`。已知的自製項目：
- 時間：`packages/core/src/instant.ts`、`calendar-range.ts`、`day-boundaries.ts`、`report-calendar.ts`、`packages/storage/src/stored-times.ts`、`work-timestamps.ts`
- 設定檔：`packages/agent-setup/src/json-config.ts`（保留註解與排版的 JSON 編輯）、`toml.ts`、`lossless.ts`、`diff.ts`
- 命令與命令列：`packages/agent-setup/src/hook-command.ts`（引號與跳脫）、`commands.ts`、`apps/server/src/cli-args.ts`、`packages/desktop-core/src/legacy-service/parse.ts`
- 版本與更新：`packages/desktop-core/src/update-check/version.ts`、`releases.ts`
- 路徑與比對：`packages/core/src/applies-to.ts`、`packages/storage/src/path-safety.ts`、`file-history-paths.ts`、`project-path-remap.ts`、`inferred-task-paths.ts`、忽略規則
- 檔案與程序：`atomic-file.ts`、`atomic-write.ts`、`lease.ts`、`ring-buffer.ts`、`rename-retry.ts`、`shutdown.ts`、重試與退避
- HTTP：`apps/server/src/http.ts`、`static-files.ts`（範圍、快取、路徑）、`routes/router.ts`、語言偏好標頭、事件串流
- 文字與演算法：`packages/storage/src/search-text.ts`（切詞）、`version-rank.ts`、`sql-text-order.ts`、`handoff-parser.ts`、`bounded-text.ts`、`keyset-cursor.ts`

## 先做
1. 自己再列一次：凡是「一般專案會用套件、我們自己寫」的都列入，附檔案、行號、行數、誰在用。上面的清單不完整，用 `git grep` 補，附指令。
2. 每一項分類：
   - 甲 已有足夠測試，隨機比對也過
   - 乙 有錯（附最小反例）
   - 丙 沒錯但缺邊界測試
   - 丁 平台內建功能或現有相依套件就能取代，而且會更少程式

## 怎麼驗
- 隨機比對：在專案外的暫存資料夾裝對照套件（只供比對，不加進專案），同樣的輸入各跑至少 10,000 組，比答案；規格本來就不同的地方先寫明，不算錯。
- 每一項至少試這些邊界：
  - 時間：閏年、閏秒字串、日光節約時間切換日的一天起訖、歷史時區變更、年份 0000 與 9999、毫秒以下位數、時區代號大小寫
  - 設定檔：註解、尾逗號、BOM、CRLF、重複的鍵、鍵含點或引號、深層巢狀、數字精度、空檔、寫入後再讀與原檔其餘內容逐位元相同
  - 命令：空字串、空白、單雙引號、反斜線結尾、`%`、`$`、反引號、換行、中文路徑；POSIX、cmd、PowerShell 分開比，能真的執行的就真的執行
  - 版本：預先發行版、組建資訊、位數不同、前置零
  - 路徑：Windows 磁碟機代號與 UNC、大小寫、`..`、結尾斜線、符號連結、Unicode 正規化、萬用字元 `**`
  - HTTP：編碼過的路徑、重複標頭、很長的查詢字串、範圍要求、中斷連線
  - 文字：代理對截斷、組合字元、全形與半形、中日韓混排
- 每個 H／M／L 都要有最小反例與可重跑指令，說明使用者會看到什麼、在什麼環境才會遇到，並在 1.7.36（main 0c4533f3bdf522a2da1a3b12ace4909ac6e0f304）跑一次，說明是原本就有還是這次改版造成。先試著推翻自己。沒有錯就說沒有，不要湊數。
- 不因為「大家都用套件」就建議換；只有會答錯、或能明顯刪掉程式時才建議，並寫出套件大小、維護狀況與授權。
- 對照套件建議（自己判斷是否合適）：date-fns 或 Temporal polyfill、semver、picomatch、jsonc-parser、另一個 TOML 實作、shell-quote、diff、send。
- 和安全有關的發現（路徑跳脫、命令注入這類）只在回報寫結論與檔案位置，並標明「不公開」，不寫攻擊步驟。

## 四個自查問題（逐題回答）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md 的內容（重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。

## 資源與固定規則
- 資源：可跑測試：需要重現反例。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，總計 120 分鐘內。不跑完整套件。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。比對腳本放未追蹤檔案，關鍵的全文貼進回報。
- 不查敏感資訊遮蔽的程式，那部分另外處理；碰到就跳過，不要在回報裡描述。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 自製功能巡查 後端與桌面」：第一行「H <n> M <n> L <n>」與一句結論；全部項目一張表（功能、檔案、行數、分類、比了幾組、對照套件）；每個發現的位置、反例、影響、最小修法；建議補的測試；「## 四問」「## 同類」（附 git grep 指令）「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
