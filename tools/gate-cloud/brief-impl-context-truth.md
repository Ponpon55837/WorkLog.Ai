# 任務：開工脈絡的答案比對補一份獨立真值，並備齊登記數字（雲端）

輪次：context-truth 第 1 輪｜產品改動：無

不變式範圍：單點（只改量測工具的真值與新增條目；產品程式一行都不動）

共用狀態：無（只加量測用的唯讀查詢）；不屬 Phase 2–4。

欄位讀者：不增減欄位；`git grep -nE "getContext \(task|taskContextProjection|SELECT \*" -- packages/storage/bench` 列出每個用到的地方。

基準：4410b8499ba3a2eacc2acfbd85e6e84495eb3290（GitHub 分支 claude/backend-redesign-1.8-b9）
分支：claude/context-truth（從基準開，只推這個分支）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動已在基準裡，不影響。
研究：S/redesign/research-context-truth.md；裁定：S/redesign/research-context-omission-cost.md。先前 WI：S/wi-q/issue-census-1226.out。你讀不到 S/，需要的都在這裡。

## 為什麼
`packages/storage/bench/equivalence` 對 `getContext (task)` 與「一週後」兩案報 forbidden（new_extra、fact_wrong）。主會話用小例證實新的回答才對：60 筆相符的工作與 1 筆相符的知識，舊版回沒有知識、沒說省略；新版列出那筆知識並說明另有 43 筆工作。工具沒有這兩案的獨立真值，才把修正判成錯。

## 要做的事（一個提交）
1. 在 truth.mjs 為這兩案寫真值：直接從事實表算出「這個任務相符的工作與知識各有哪些、各幾筆、該不該列出」。不可呼叫產品的搜尋或脈絡程式，也不可讀產品的搜尋索引；斷詞與相符規則照文件寫成獨立的小函式，並用隨機資料和窮舉比對證明它對（含中日韓、大小寫、同分）。做不到完全獨立的部分要寫明，並改用較弱但仍獨立的判斷（例如只證明多出的那一筆確實相符、總數等於相符筆數）。
2. 投影裡「已顯示＋省略」的定義改成總數 = 顯示 + 省略，用真值判斷；不可新增略過，也不可動 FORBIDDEN_CLASSES 與 classify 的規則。
3. 有了真值後，差異應歸為 old_dropped、fact_corrected、marker_added 之類；照實寫進 expected-differences.json（附 issue #659、原因、每級確切筆數）。任何一條仍是 forbidden 就停下來回報，不可硬湊。
4. body-differences.json 只新增這批真的出現的欄位（`omitted`、`knowledgeHint`、`knowledgeConfidence`、`knowledge`、`pendingOutstandingItems`、`pendingOutstandingItemsOmitted`），逐條寫原因，雜湊用 `run.mjs --record-digests --tier=W,S,M` 產生；既有條目一個字都不能改。`pendingOutstandingItems` 少列的那幾筆要說明是被什麼擠掉、回覆有沒有說。
5. **不可改** `packages/storage/bench/work-baseline.json` 與 Scale 的上限。改成量好、列表交回：
   - work 帳本：每個數字不同的案例，登記值 → 現在，附多提供了什麼。
   - Scale S、M、L：同上。
   - 時間：起點 cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb 與基準在同一台、同一份資料交替各跑至少 15 次（M 級與 5,000 筆），報中位數與四分位距；L 級各 3 次。量測時不跑別的工作。
   - 「少顯示了什麼」：M 級與 5,000 筆的資料上，列出這次因為加說明而少列的項目種類與筆數，以及 Agent 照說明再讀一次能不能拿到。

## 驗收
- `TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`：forbidden 0、mismatch 0。
- 錯版至少 6 個（產品少列一筆相符的知識、多列一筆不相符的、總數少 1、省略筆數寫死、工作與知識對調、排序顛倒）讓比對變紅；另外把真值故意寫錯也要變紅。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`pnpm test:scripts` 都 0。

## 四問（逐題有根據地回答）
根因、同類（還有哪些案例沒有真值，只列不改）、公式、有沒有為了過關動測試。

## 限制
- 不開 PR、不在 GitHub 留言、不建立工作階段；只用合成資料。提交說明不寫模型名稱、其他專案名稱、個人資料；結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）；S/redesign/ruling-external-prior-art-659.md；S/redesign/ruling-p2-0-supplement.md。

## 輸出
最後一則回覆，繁體中文，標題「# 開工脈絡真值 第一輪回報」：第一段寫結論；提交與完整 SHA；真值怎麼獨立、哪裡做不到；三級比對輸出；登記數字表；時間表；少顯示的項目；錯版表；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
