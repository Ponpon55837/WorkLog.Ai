# 任務：補上新介面缺的驗證與熱點資料，並接到畫面（雲端）

輪次：ui-data-gaps-impl 第 1 輪｜產品改動：有

不變式範圍：單點（只加兩種讀取回答的欄位並接到畫面；不改寫入、不加表、不加索引、不加投影）

共用狀態：無（只讀；不改任何持久化的狀態或進度）；不屬 Phase 2–4

欄位讀者：不增減資料表欄位；用 `git grep -nE "verification_json|verificationStatus|partiallyVerified|metadata\.verification|SELECT \*" -- packages apps` 列出每個讀者並核對。

基準：d42e257be2ce7ed9ae6a700a7e6bb2bcb9fd7ca8
分支：claude/ui-data-gaps-impl（從基準開，只推這個分支）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的；本任務只讀 sessions 與既有路徑投影，都不影響。

## 背景
設計、式子、補丁與測試在 `git fetch origin claude/ui-data-gaps` 後的 `docs/experiments/ui-data-gaps/`（ce081620d3a1f14188251c2a46e9751f8ed47f2d）。先讀完 README。補丁的底是較早的版本，要用三方合併套到基準上。畫面以定案畫面為準：`git show origin/claude/exit-gate-scripts:tools/ui-preview/workbench.html`，內容順序與標題都要一致（#graph 的「脈絡」與「常改的檔案」）。

## 裁定（與設計不同的地方以這裡為準）
1. 四類計數用一般的 SUM，不把三個數壓進一個整數，也不需要 BigInt。
2. 驗證狀態一律用一個六值欄位 `SessionVerificationFilter`（passed、partial、failed、in_progress、not_run、not_supplied），由 `SESSION_VERIFICATION_SQL("s")` 算出；熱點與脈絡不加 `partiallyVerified` 旗標。`ThreadMember` 在基準上已是六值，保留。時間軸已釋出的兩欄寫法不變。
3. 還欠的事只列最新一筆的缺口（設計第 5 題）。

## 要做的（每項獨立提交）
1. 熱點：`q`、`passedCount`、`partialCount`、最近工作的六值狀態與 `change`（q4）。
2. 脈絡：`owed` 多一種 `gap`（q5）。
3. 時間軸改用唯一的驗證定義（q3 選做補丁）：一筆讀不懂不再讓整個時間軸失敗。
4. 關聯圖工作節點的 `metadata.verification` 改六值（graph-builder.ts、graph-path-search.ts 兩處）；所有讀者一起核對。
5. 畫面：常改的檔案加「找檔名」、四類分段長條與圖例、最新一次的 A／M／D／R 字母、最近五次的正確狀態；預設帶期間，全部期間沒有四類時照舊顯示已知的兩類，不要顯示 0。脈絡「還欠的事」直接寫缺口的文字。補資料清單的狀態改用全站同一個顯示函式。
6. 文件：docs/rest-api.md、發行說明與 CHANGELOG 中英。

## 完成條件
- 設計目錄的測試搬到正式位置，獨立真值不與產品共用 SQL；至少十個錯版都變紅。
- `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、storage、server、mcp、web、core、schema 各整套測試都 0；e2e 跑關聯頁相關檔案三瀏覽器、chromium 全套（`--trace off`；`report-language.spec.ts:13` 與 `session-editor-two-tabs.spec.ts:49` 在基準就失敗）。
- Node 24.24.0 也跑新測試（沒有 vmSteps，用 `vmStepsAvailable`）。
- 效能：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與 `TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check --report=<檔>`、equivalence `--check --tier=W,S,M`。**不改任何登記檔或上限**；把每一個有變的案例列表：改前、改後、增加比例，以及實際毫秒（同一台機器交錯量 20 次取中位數）。相關測試因登記值而紅時照實列出。
- 新增或移動的常數名稱結尾是 LIMIT、WINDOW、BUDGET 時要登記；新的測試案例名不含其他專案名稱。
- 開工先列對照表：現有欄位、按鈕、提示各到新畫面哪裡；少一樣就是沒做完。
- 交回和定案畫面的並排截圖（定案在上、成品在下，1440 寬兩個分頁各一張，另附 390、1024），並逐條列差異與原因。
- 不做前例研究：理由：沿用已定案的設計，單純加讀取欄位。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則 S/redesign/brief-principles.md（你讀不到；重點：根因、公式優先、不疊床架屋、能刪就刪、不為過關動測試、結果如實）。工作記錄 S/wi-q/ui-review-rounds-1225.out（重點已寫進背景）；盤點 S/redesign/research-p2-prestart-inventory.md。先讀 `.claude/skills/worklog-backend`、`.claude/skills/worklog-ui` 與 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/ui-acceptance.md` 的十點，逐點自查。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一指令十分鐘內，長的放背景。Node 用 26.15.1（從 nodejs.org 下載並核對 SHA256），測試另需 24.24.0。
- 只推 claude/ui-data-gaps-impl。不開 PR、不留言、不派子代理、不建立工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫原因與影響，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 缺的後端資料 實作回報」：提交；效能表（完整）；實際輸出；錯版；和定案不同的地方；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
