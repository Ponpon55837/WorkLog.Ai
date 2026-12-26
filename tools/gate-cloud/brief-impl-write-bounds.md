# 任務：寫得進去的就匯得出去、匯得回來（雲端）

輪次：write-bounds-impl 第 1 輪｜產品改動：有

不變式範圍：全部（每一個能讓存下的值變大或變深的寫入、兩條匯入路徑、每個匯出入口）

共用狀態：無（不加欄位、表或進度；只在寫入與匯出時量大小）；不屬 Phase 2–4

### #735 驗收清單
- [ ] 每一個會讓已存內容變大或變深的寫入入口都有結論
- [ ] 三種過大內容都在寫入時被拒，什麼都不寫，訊息告訴 Agent 怎麼做
- [ ] 修正前存下的過大內容仍可讀、可編輯、可縮短；匯出時一次列全
- [ ] 沒超過時，匯出的內容與之前逐位元組相同
- [ ] 隨機資料：寫得進去就匯得出、匯得回，內容相同；兩條匯入路徑結果與訊息一致

基準：cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb
分支：claude/write-bounds（從基準開，只推這個分支）
欄位讀者：不增減資料表欄位；`git grep -nE "MAX_PROJECT_DATA|2_000_000|MAX_STORED_JSON_DEPTH|SELECT \*" -- packages apps` 列全並逐一說明是寫入、匯出還是匯入。
盤點處置：S/redesign/research-write-bounds-inventory.md 與現況相同。research-p2-prestart 的 W1、W2、W6、W8、W9、N1、T1、C2、E1 變動都已在基準裡，不影響。
設計：S/redesign/rt-write-bounds-design-disposition.md。你讀不到 S/，設計報告全文（含原型差異與測試檔全文）在 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/write-bounds-design.md`，**先整份讀完**，照「給實作者的最終規格」做。
前例與研究：S/redesign/research-write-bounds.md（MongoDB 也在寫入時擋單筆 16 MiB 與 100 層；Firestore 1 MiB 與 20 層）；盤點 S/redesign/research-write-bounds-inventory.md；同類做法是 #733（提交 3925b5d3）的筆數上限。

## 式子
```
V = 2,000,000 個 UTF-16 單位；D = 100 層；R = 33,554,432 位元組（都用既有常數，移到 core 一處）
over(row) = {v : |v| > V} ∪ {v ∈ *_json : depth(v) > D} ∪ {row : M(row) > R}
寫入：拒絕 ⟺ ∃ x ∈ over(row′) : size(x, row′) > size(x, row)；row′ 是遮蔽、正規化、合併之後要存的列
匯出：F = ⋃ over(遮蔽後的列)；F ≠ ∅ ⟹ 不留檔、不覆蓋，給總數與前 20 筆
匯入：over(檔案的列) 沒有整列超限 ∧ over(要存的列) = ∅；兩條路徑同一函式、同一訊息
```

## 主會話的補充
- 太深或太大的事件內容：整筆結案拒絕，不默默丟掉該欄位。訊息用白話寫明哪個欄位、現在多大、上限多少、可以怎麼做（用取代，或另開一筆接續的工作）；中英文都要，英文注意單複數。
- 已經存著的超限資料不能因此改不了標題或縮短不了（只擋變得更大的）。
- 結案不增加任何 SQL 讀取；登記的讀取量（work-baseline 等）一格都不能變。
- 原型是參考，照專案的程式排列規則重寫；不要貼上後留兩份常數。
- 舊的過深事件內容只能作廢後刪除或改用完整備份，寫進文件的限制，不加維護指令。

## 提交切法
照設計報告 A 寫入、B 匯出、C 匯入三個提交，每個單獨可建置、型別檢查、相關測試通過。

## 測試與驗收
- 設計報告「必測反例」全部移植；隨機歷史留一份一分鐘內的（真的資料庫、兩條匯入）；大量的那份自己跑一次 500 段以上並貼結果。20 種錯版做成產品錯版，逐一看到紅。
- tests/redesign/open/issue-659-write-bounds.test.ts：V3a、V3b、V5 改成「寫入被拒、資料不變、改用取代可以存」，V4 改成「總共剛好 200,000 列兩條都能匯入，200,001 列匯出拒絕」。使用者已同意這幾條改寫；檔案移出 open、登記表一起更新。
- 另外只允許改設計報告列的兩條既有測試文字；還有別的要改就先列理由。
- 網頁：匯出失敗時畫面怎麼顯示長清單，實際看一次並截圖；版面不動，只用既有的提示元件。CLI 匯出被拒的整段流程實測。
- 匯出 100 MiB 的時間與記憶體，改前改後各三次；`node apps/server/bench/project-transfer.bench.mjs --check`。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit`、`node scripts/verify-issue-repros.mjs`、`pnpm test:rest` 都 0；storage、core、schema、server、mcp 的 `test:coverage` 逐一跑（不要平行）；閱讀預算 36,900 不可超；Node 24.24.0 跑新測試。
- 官方量測：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check --report=<檔>`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S`。
- 文件：docs/rest-api.md（拿掉「已知例外（1.8.0 前處理）」那句）、docs/mcp-tools.md、使用手冊、docs/releases/1.8.0-notes.md、CHANGELOG，中英文。

## 四問（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則 S/redesign/brief-principles.md（重點：根因、公式優先、不疊床架屋、能刪就刪、不為過關動測試、結果如實）。工作記錄 S/wi-q/export-row-limit-1226.out。先讀 `.claude/skills/worklog-backend`。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一前景指令十分鐘內，長的放背景。Node 從 nodejs.org 下載並核對 SHA256。
- 只推 claude/write-bounds。不開 PR、不留言、不派子代理、不建立工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫原因與影響，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 寫入上限 第一輪回報」：第一段寫結論與要主會話裁定的事；提交與完整 SHA；入口表；錯版表；成本；登記值有沒有變；改過的既有測試與理由；中英文訊息全文；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
