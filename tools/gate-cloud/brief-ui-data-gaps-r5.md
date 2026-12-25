# 任務：缺的後端資料——紅隊修正（雲端）

輪次：ui-data-gaps-impl 第 5 輪｜產品改動：有

不變式範圍：單點（只修下列讀取與顯示；不改寫入、不加表、不加索引、不加欄位、不加投影）

共用狀態：無（只讀；不改任何持久化的狀態或進度）；不屬 Phase 2–4

欄位讀者：不增減資料表欄位；`git grep -nE "verification_json|'\$\.gaps'|'\$\.status'|SELECT \*" -- packages/storage/src` 列全並逐一說明有沒有走唯一定義。

基準：19537ac868e6eff54b19d30221a2f6916c817637
分支：claude/ui-data-gaps-3（從基準開，只推這個分支）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已在基準裡；都不影響。

## 退一步
退一步：可選的有逐處補防護、收斂到唯一定義、停止（退掉新欄位）三種，選收斂。
- 問題都來自同一個原因：有唯一定義，但幾個地方自己取值或自己相減。做法是讓它們都走唯一定義，不是逐處補防護。
- 停止也評估過：停止就要退掉熱點與脈絡的新欄位，畫面會回到分不出部分通過；六值狀態本身經 1,600 組隨機資料全部相符，所以不停止，只收斂這幾處。這輪後若同一處再錯，就拿掉那個欄位。
- 顧問（redesign/advice-ui-data-gaps-cost.md）實測過三種省成本的做法，結論是維持每次重算；設計研究見 redesign/research-p2-prestart-inventory.md 與紅隊報告 redesign/cloud/rep-rt-ui-data-gaps.md（重點都寫在下面）。

## 式子
```
唯一定義旁再加一個：gaps(s) = SQL 在 json_valid ∧ json_type(v,'$.gaps')='array' ∧ state(s) ∈ {passed, partial, failed} 時取 '$.gaps'，否則 NULL
  取出後只留非空白字串
六值相加恆等式：總數 = 通過 + 部分通過 + 失敗 + 進行中 + 未執行 + 未提供（時間軸、熱點、報告的每個讀者都要成立）
```

## 要做的（每項獨立提交，附會先變紅的測試）
1. **脈絡整頁失敗**：`thread-reads.ts:88`、`:133` 改用上面的 `gaps(s)`，放在 `query/validity.ts`，和狀態定義並列。缺口是數字、布林、字串、含非字串元素的陣列、沒有狀態只有缺口，都不得讓任何一條脈絡失敗，也不得列出「還沒驗」。測試走真正的匯出、改檔、匯入流程。
2. **熱點兩種期間說法矛盾**：`HotspotDetail.vue` 的「沒有驗證」兩種期間都用 `notRunCount`；期間內剩下的叫「進行中或沒有填驗證」，為 0 時不顯示；全期間沿用現在的「其他（…）」。`hotspot-sessions.spec.ts` 把矛盾寫成期望值（3 與 2）那一條照新規格改，並寫明原因。熱點清單、關聯圖若有同樣的相減一起改。
3. **索引的狀態判讀有第二份**：`projector/session-paths.ts` 用 JS 判讀，重複鍵時和 SQL 不同（實跑：`{"status":"passed","status":"failed"}` 索引算 failed，定義算 passed）。改由同一個 SELECT 裡的 `SESSION_VERIFICATION_SQL` 給，部分通過記為 passed；過長或讀不懂的處理與完整度提示照舊。刪掉不再用的 JS 判讀。沒有已發行版本帶這個索引，不加相容程式。
4. **報告用唯一定義**：`report-service.ts:596` 的狀態與缺口改走定義，任何狀態下五欄加總等於總數。先量步數，結果列進回報。
5. **進行中不算「沒有驗證」**：`timeline-days.ts` 扣掉 `inProgress`，另外標示；還沒載入的日子文字也不能把進行中寫成沒有驗證。
6. **「完成」不含進行中**：今天頁「這週完成 N 筆」要和週報的 N 相等（用時間軸那一週的總數扣掉進行中，不新增後端讀取的成本）；熱度圖與最近八期若含進行中，文字寫「記錄」而不是「完成」，中英都改。
7. **脈絡列的缺口超過 20 個**：照同檔 `owedText` 的做法寫件數。
8. **路徑篩選**：字尾 `ς` 與 `σ` 視為相同；篩選字先去掉開頭的 `./`、`/` 並合併重複斜線。和路徑鍵共用同一個正規化，不另寫一份；若改路徑鍵會影響別的讀者，就只在篩選兩邊套用並說明。
9. 紅隊的錯版沒變紅的四個補測試：變更清單上限的邊界、熱點詳情漏扣部分通過、期間內的沒有驗證、脈絡缺口標成別種。讓等價比對的合成資料裡部分通過數不全是 0；若這會動到登記檔，只提出不改。

## 不要做
- 熱點 200 筆步數測試（上限 60·列數 + 5,000）會紅：原因是每筆工作多讀一次狀態，式子少了工作筆數這一項。**不要改測試或上限**，回報每一項的實際步數與你認為正確的式子（例如 60·列數 + 17·工作數 + 5,000），由主會話提報。
- 不改 work-baseline、scale、body-differences 等登記檔。

## 測試
- 隨機比對：自己寫真值（不呼叫產品的判斷函式），至少 1,000 組，含壞 JSON、重複鍵、不認得的狀態、缺口各種形狀；六值恆等式在時間軸、熱點（期間）、報告、脈絡、關聯圖都成立。先拿掉一條修正確認會抓到。
- Node 26.15.1 與 24.24.0 都跑 storage 相關測試；Windows 的路徑分隔與時區寫法要注意。

## 驗收
- `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit` 都 0；storage、core、server、mcp、web、desktop-core 各自的 `test:coverage` 逐一跑過（不要平行，共用資料夾）；相關 e2e 三瀏覽器。
- 官方量測在最後一個提交上跑完整：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M,L --check --report=<檔>`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`。放背景，不受單一指令時限。**每一格超出都列：登記值、起點 cb77d2f7、現在、毫秒、多提供了什麼**；答案指紋不符的也逐格列原因。這張表會送去給使用者核准，不能漏格、不能用推估。
- 每個提交單獨可建置、型別檢查與相關測試通過。
- 介面：只改上面寫到的文字與數字；版面、內容順序、標題與文字都以定案畫面為準（`git show origin/claude/exit-gate-scripts:tools/ui-preview/workbench.html`）。開工先列對照表：現有欄位、按鈕、提示各到新畫面哪裡（只列本輪動到的）。交回和定案畫面的並排截圖（熱點、時間軸、脈絡、今天，1440 寬），並逐條列差異。另一條分支正在改版面，這裡不要動版面。
- 不做前例研究：理由：設計階段已查過，這輪只收斂到既有的唯一定義。

## 四問（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則 S/redesign/brief-principles.md（重點：根因、公式優先、不疊床架屋、能刪就刪、不為過關動測試、結果如實）。工作記錄 S/wi-q/ui-data-gaps-4-1226.out。先讀 `.claude/skills/worklog-backend`、`.claude/skills/worklog-ui`。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一前景指令十分鐘內，長的放背景。Node 從 nodejs.org 下載並核對 SHA256。
- 只推 claude/ui-data-gaps-3。不開 PR、不留言、不派子代理、不建立工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫原因與影響，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 缺的後端資料 第五輪回報」：第一行分支與完整 SHA；提交；完整的核准表；步數測試的式子建議；隨機組數與錯版；改過期望值的測試逐條原因；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
