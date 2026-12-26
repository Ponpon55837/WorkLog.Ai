# 任務：回顧報告改成「一件工作一段」，並標出現在的狀態——後端（雲端）

輪次：report-reads-impl 第 1 輪｜產品改動：有

不變式範圍：全部（報告的產生、存檔、讀取與匯出；畫面另外一輪做）

共用狀態：無（不加欄位、表、索引或進度；現在的狀態在讀取當下由紀錄算）；不屬 Phase 2–4

### #734 驗收清單
- [ ] 請求裡的每筆來源恰好出現一次：在某一件工作裡，或在「其他」
- [ ] 失敗、進行中、沒有驗證不會被寫成完成；沒讀完就說無法確認
- [ ] 報告之後才發生的事標得出來，也分得出是新增還是改過
- [ ] 不會帶出別的專案或已暫停專案的標題
- [ ] 舊報告的讀取與匯出逐位元組不變
- [ ] 複製給別人時可以不帶來源編號，只留總筆數與報告版本

基準：cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb
分支：claude/report-reads（從基準開，只推這個分支）
欄位讀者：不增減資料表欄位；`git grep -nE "report_syntheses|report_presentations|executiveSummary|sourceIdLines|read_revision|promptVersion|SELECT \*" -- packages apps` 列全並逐一說明要不要改。
盤點處置：S/redesign/research-report-reads-inventory.md 的六列與現況相同。research-p2-prestart 的 W1、W2、W6、W8、W9、N1、T1、C2、E1 變動都已在基準裡，不影響。
設計與前例：S/redesign/rt-report-reads-design-disposition.md、S/redesign/research-review-report.md。你讀不到 S/，設計報告全文在 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/report-reads-design.md`，**先整份讀完**；原型與測試在 GitHub 分支 `claude/report-reads-proto` 的 docs/experiments/report-reads/（若還沒推上來，先做提交 1，再抓一次）。

## 要做的
照設計報告「給實作者的最終規格」做提交 1 到 4。原型是參考，產品要照專案的程式排列規則重寫，不整份貼。主會話改了四處，以這裡為準：
1. 「最後停在：檔案、分支」只在還沒完成的工作出現；完成的不列。
2. 狀態文字：left(W) 非空時寫「最後一次通過，但之前有 n 筆沒通過，沒看到後來怎麼處理」；英文「The last run passed, but n earlier record(s) did not pass and nothing later picks them up」（n=1 用單數）。＜狀態＞不是通過時照實寫那個狀態。
3. 「另有 n 件，見下面」只在 n ≥ 2 時出現；n = 1 就直接列出那一件。
4. 英文與中文的句子都要像人說話：不用「呈現修訂」這種內部詞，改成「版面調整第 n 次」，0 次不寫；舊報告的文字不動。

## 式子（全文見設計報告）
```
區塊來源 ∪ 其他 = 請求的全部來源，每筆恰好一次
新版面 = promptVersion = "report-synthesis-v5" ∧ 四個舊區塊都空 ∧ 每個 highlights 區塊至少一筆來源 ∧ 沒有共用來源
往下走只走追蹤中（報告有指定專案時只走該專案）、有效的 continues；不進別的區塊的來源；作廢的照走不顯示
完成 ⟹ 最後一筆不是失敗或進行中 ∧ 沒有未處理的失敗 ∧ 沒有未關的待辦 ∧ 後續已讀完
```
狀態只用 `SESSION_VERIFICATION_SQL`，連結只用 `LIVE_LINK_SQL`，不另寫判讀。

## 提交切法
1. core：型別、`workReportProblems`、`isWorkReport`、接續鍵。
2. storage：讀取工作與現況；呈現的讀取、更新、匯出加 `works`（只有 v5 才有）。
3. 匯出：`sources=count|list`（預設 `list`）、新版 Markdown、中英文字表；沒有來源的區塊不再印空的來源行（舊報告也是，這一項是修錯，單獨說明影響到哪些舊輸出）。
4. 存檔拒絕、收據、契約 v5、接續鍵、新寫作指南與寫作 skill（兩處鏡像都改；契約 v4 與 skill 裡「來源涵蓋範圍集中寫一個風險區塊」一起改掉）。
畫面、複製按鈕、文件與 e2e 不在這一輪；但 web 現有測試與型別檢查要維持通過，v5 報告在現有畫面上不能壞（可以先照舊版面顯示）。

## 測試與驗收
- F1–F21 全部移植成正式測試（F11 一定要在）；隨機測試留一份小的（一分鐘內），真值自己寫，不引用產品函式。設計報告的 19 種錯版做成產品錯版，逐一看到紅。
- 1,000 份舊報告：讀取與帶編號匯出和基準逐位元組相同（空來源行那一項除外，列出數量）。
- 真的用新指南：照 docs 裡的一週合成資料，自己扮演 Agent，只看工具回傳的契約與指南（不看設計報告的樣張）寫一份中文週報存檔，把複製出來的全文附在回報；寫的過程哪裡看不懂指南，列出來並改指南。
- 讀取成本：1,000 與 20,000 筆各量一次 executions／rows／bytes／vmSteps／毫秒。登記檔（work-baseline、scale、body-differences、read-budget）不改，會超的逐格列：登記值、現在、毫秒、多提供了什麼。閱讀預算 36,900 不可超。
- 要動的既有測試逐條列理由；舊報告的期望值不該改，若非改不可先停下來回報。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit` 都 0；storage、core、server、mcp、web、desktop-core 的 `test:coverage` 逐一跑（不要平行，共用資料夾）；`tests/mcp/mcp-language.test.ts`；Node 24.24.0 跑新測試。
- 官方量測在最後一個提交上跑：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M,L --check --report=<檔>`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`。
- 每個提交單獨可建置、型別檢查與相關測試通過。

## 四問（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則 S/redesign/brief-principles.md（重點：根因、公式優先、不疊床架屋、能刪就刪、不為過關動測試、結果如實）。工作記錄 S/wi-q/report-reads-spec-1226.out。先讀 `.claude/skills/worklog-backend`。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一前景指令十分鐘內，長的放背景。Node 從 nodejs.org 下載並核對 SHA256。
- 只推 claude/report-reads。不開 PR、不留言、不派子代理、不建立工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫原因與影響，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 回顧報告後端 第一輪回報」：第一段寫結論與要主會話裁定的事；提交與完整 SHA；舊報告有沒有任何位元組改變；新週報全文；錯版表；成本與登記差異表；改過的既有測試與理由；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
