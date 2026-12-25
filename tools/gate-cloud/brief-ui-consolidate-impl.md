# 任務：六頁新介面整體收尾（雲端）

輪次：ui-consolidate-impl 第 1 輪｜產品改動：有

不變式範圍：單點（只收斂網頁的重複、修正網頁自製功能；不改寫入、不加表、不加索引、不加投影、不改 REST 與 MCP）

共用狀態：無（只動畫面與瀏覽器端函式；不改任何持久化的狀態或進度）；不屬 Phase 2–4

欄位讀者：不增減資料表欄位；用 `git grep -nE "formatReadableSummary|dayIndex|SELECT \*" -- packages apps` 列出每個讀者並核對。

基準：cb77d2f7bf9930d05d369759bf0404b3f408b745
分支：claude/ui-consolidate（從基準開，只推這個分支）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的；本任務只動網頁，都不影響。

## 背景
六頁各由不同人做，已疊成一條線。使用者對畫面已定案，並說過「UI也做錯太多次了吧」：**以定案畫面為準**，內容順序、標題與用詞都照定案檔 `git show origin/claude/exit-gate-scripts:tools/ui-preview/workbench.html`（#home、#log、#know、#pages、#pending、#graph、#report、#manage）。自製功能巡查的完整報告：`git show origin/claude/exit-gate-scripts:tools/gate-cloud/ref-handwritten-web.md`。使用者原話：「這種沒用套件自己寫的 記得巡一遍」。

## 裁定
1. H1：刪掉 formatReadableSummary 的斷字、`|` 換行、去 `#` 三條規則，原樣顯示；函式若只剩原樣回傳就整個刪除。改到的舊預期值是規格改變，逐條列出。
2. M1：按鍵分派處一次擋掉組字中的按鍵（`event.isComposing || event.keyCode === 229`），指令面板與彈出層走同一個判斷，不各寫一份。編輯視窗有未存草稿時按 Esc 先問，和 ReportBlockEditor 同一套行為與文字。
3. M2 用日期字串比較。M3：面板底部不超過可視區，超過時面板自己捲動。
4. `dayIndex` 改成 Date.UTC(年, 月, 日) / 86,400,000；月曆改週一開始（星期標籤與格子一起改）。
5. L1 到 L6 照報告修；L7 只記錄，不修。

## 要做的（每項獨立提交）
0. 先讓基準變綠（GitHub 上這個版本的檢查有八條紅，主會話已逐條看過原因）：
   - `pnpm lint` 的排列檢查：`WorkSummarySections.vue` 用 `node scripts/sfc-layout.mjs --fix`。
   - 工具按鈕右緣：定案在 1024、1440、1800 寬，最右邊的「整頁閱讀」離視窗右緣都是 16，內容欄才是 48（窄的 32）。成品的知識頁與脈絡把按鈕放進右欄，跟著內容縮了 48。改外框一處，五頁都是 16，`knowledge-design.spec.ts:327`（1440、1800）與 `threads.spec.ts:254` 改成直接量離視窗右緣 16，並和第 6 項放在同一個量測函式。
   - `report-layout.spec.ts:191`：那時已寫入第二筆，總數是 RECORDS + 2，主會話換字串時寫錯。
   - `today-reader.spec.ts:456`：位置現在寫成「第 2 筆，共 3 筆」，測試改讀語系鍵。
   - `work-intelligence.spec.ts:3014`：報告頁不再有分頁列；淡出是 UiSegmentedControl 的行為，換到仍會溢出的真實頁面測；UiUnderlineNav 如果只剩包一層就併掉。
   - `shell-frame.spec.ts:111`：`/projects?session=<id>` 現在打不開 Session。先查清楚是網址轉址時弄丟參數，還是管理頁改版後不再支援；從管理頁點得到 Session 的功能不能少。若真的已沒有「沒有欄位的頁面」會打開浮層，就刪掉那段用不到的程式和測試，並列出證據。
1. 上面的裁定，每項一個提交，附會變紅的測試。日期測試用子行程設 TZ（GMT、Europe/London、America/Santiago、Africa/Cairo、Asia/Taipei），放在不拖慢整套的一支檔案。
2. 重複收斂：`apps/web/src/utils/format.ts` 裡意思相同的日期函式併成一份（formatDayTime、formatPeriodDay、formatMonthDay、formatShortDay、formatShortDayTime、formatShortDate 逐一列「誰用、輸出長什麼樣」，輸出相同才併，不同的留著並說明）；allProjects 與 allTrackedProjects 文字相同就留一個；六頁各自的樣式、分頁、折疊、圖示寫法若有第二份就併進 ui 元件。先列清單再動手，刪掉的行數要大於新增。
3. 報告頁：熱度圖日期走共用格式（12 月、2026 年 12 月 24 日），拿掉月份與星期標籤並靠左；下一期是未來時箭頭停用；專案選單拿掉資料夾圖示與框。報告「數字」裡的知識數與「最近八期」由另一條分支處理，不要碰。
4. UiButton 載入中用 aria-disabled，不讓焦點掉走；390 寬時標籤不擠在一起；詳情欄不顯示原始的 Agent 識別碼，用既有的顯示名稱。
5. 語系檔重複鍵的檢查：加進現有的語系測試，讀原始文字，任何一層有重複鍵就紅。
6. 同一支 e2e（tests/e2e/session-reader.spec.ts）量五頁閱讀區左邊距：1024 寬 32、1440 寬 52、1800 寬 48，誤差 1。
7. 發行說明中英：「已知限制」標題不可插在功能清單中間。`.claude/skills/worklog-ui` 更新成現在的元件與版面。

## 完成條件
- 開工先列對照表：現有欄位、按鈕、提示各到新畫面哪裡；收尾後一樣都不能少。
- `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit` 都 0；web 與 desktop-core 各整套、`tests/mcp/mcp-language.test.ts` 都過；e2e 三瀏覽器全套（`--trace off`），失敗的在基準上重跑同一條證明是不是原本就有。
- 每個提交單獨可建置、型別檢查通過、網頁測試通過。
- 交回和定案畫面的並排截圖（定案在左、成品在右，1440 寬八張：每個 # 一張；另附今天、歷程、報告的 1800、1024、390），並逐條列差異與原因。沒有差異也要寫「逐項對過」。
- 截圖放 docs/experiments/ui-consolidate/shots（.webp），獨立成最後一個提交，之後不進產品歷史。
- 不做前例研究：理由：巡查已用現成套件逐一比對過，畫面已定案。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則 S/redesign/brief-principles.md（你讀不到；重點：根因、公式優先、不疊床架屋、能刪就刪、不為過關動測試、結果如實）。工作記錄 S/wi-q/ui-review-rounds-1225.out（重點已寫進背景）；盤點 S/redesign/research-p2-prestart-inventory.md。先讀 `.claude/skills/worklog-backend`、`.claude/skills/worklog-ui` 與 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/ui-acceptance.md` 的十點，逐點自查。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一指令十分鐘內，長的放背景。Node 用 26.15.1（從 nodejs.org 下載並核對 SHA256），測試另需 24.24.0。
- 只推 claude/ui-consolidate。不開 PR、不留言、不派子代理、不建立工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫原因與影響，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 介面收尾 實作回報」：提交；刪除與新增行數；實際輸出；錯版；和定案不同的地方；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
