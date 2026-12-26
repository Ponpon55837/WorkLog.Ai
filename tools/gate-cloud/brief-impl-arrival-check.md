# 任務：知識頁的晚到檢查先算最小值，不可能有晚到的頁不讀（雲端）

輪次：arrival-check 第 1 輪｜產品改動：有

不變式範圍：單點（理由：只在清單讀法加一個先行判斷，答案逐位元組不變）

共用狀態：有（只讀知識頁的審閱位置與已審閱版次，不寫、不推進；不加欄位、表或快取）。入口對照表在 S/redesign/p3-source-marks-state.md；模型 S/redesign/p3-source-marks.model.out。不屬 Phase 2–4 的其他部分不動。這個判斷只能讓清單少讀，任何情況都不可改變審閱位置。

欄位讀者：不增減欄位；`git grep -nE "receipt_revision|reviewed_through_revision|arrivedSessions|SELECT \*" -- packages/storage/src` 列出每個讀者。

基準：85f92dde22b80b9795442e6dacd5298ef31eb8a2
分支：claude/arrival-check（從基準開，只推這個分支）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動都已在基準裡，不影響。
前例與研究：S/redesign/research-arrival-check.md（SQLite 的 MIN/MAX 與覆蓋索引；做法是後綴最小值）。裁定：S/redesign/ruling-scale-tail.md。先前 WI：S/wi-q/issue-census-1226.out。你讀不到 S/，需要的都在本檔與原型分支：`git fetch origin claude/scale-tail`，讀 `docs/experiments/scale-tail/README.md` 與 `arrival-check.patch`（以 cc89b549 為底，請照基準的寫法重做，不要硬套）。

## 式子
```
r = 頁的已審閱版次；p = 頁的位置時間；e = Session 的收件版次
頁有晚到 ⟹ ∃ Session：e > r ∧ 完成時間 ≤ p ⟹ min{完成時間 : e > r} ≤ p
所以 min{完成時間 : e > r} > p ⟹ 該頁不用讀（單向；作廢的也算進最小值，只會多讀，不會漏）
每個專案讀一遍，相鄰兩個 r 之間各取最小值，從最新往回累積
成本：Σ(頁數 × 該頁審閱後的 Session 數) → Σ(Session 數 + 頁數)
```

## 要做的事（一個提交）
1. 照式子在清單、待處理、開工脈絡、存檔後提醒共用的那條路加先行判斷。基準多了知識頁來源標記，確認「來源需核對」與「重新相關」兩種不會被這個判斷略過，逐一說明為什麼。
2. 收件版次為 0 或空、時間相同、時間寫法不同（毫秒位數）、沒有 Session、頁從未存過、位置時間為空、專案停止追蹤，各有測試。
3. 答案不變：隨機歷史 300 段以上，新舊兩種讀法逐位元組比對（清單、待處理、開工脈絡、存檔提醒、整頁讀取），其中至少一半的頁真的有晚到。1.7.36 升級來的資料也要。
4. 工作量測試：頁數與未審閱數各加倍時，讀取列數以相加成長，不是相乘；數列數與句數，不用時間。Node 24.24.0 與 26.15.1 都要成立。
5. `packages/storage/bench` 裡登記語句名稱（CALL_STATEMENTS）照新的語句更新。**登記的讀取量、規模上限、答案雜湊的值不可自行更新**：列一張改前改後表交回（每格都列，變多的標出來），主會話會請使用者核准。
6. 錯版至少 6 種（比較用小於、累積方向相反、漏掉最後一段、不分專案、用審閱時間代替版次、略過來源需核對的頁），逐一看到紅。
7. CHANGELOG 與 docs/releases/1.8.0-notes.md 各一句，中英文，用白話：知識頁很多時，開總覽、開工與存檔更快。

## 驗收
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 都 0；storage 的 `test:coverage`、server 與 mcp 整套；Node 24.24.0 跑新測試。
- 量測（只報告）：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check --report=<檔>`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S`；每項先在基準跑一次，分清楚哪些差異原本就有。
- 用原型分支的量測程式重跑 M 級三種頁形狀，改前改後各 7 次。

## 四問（逐題有根據地回答）
根因、同類、公式、有沒有為了過關動測試。

## 限制
- 只推 claude/arrival-check；不開 PR、不在 GitHub 留言、不建立工作階段。只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料。提交寫明演算法名稱與成本，結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）；S/redesign/ruling-external-prior-art-659.md；S/redesign/ruling-p2-0-supplement.md。

## 輸出
最後一則回覆，繁體中文，標題「# 晚到檢查 第一輪回報」：第一段寫結論；提交與完整 SHA；登記值改前改後表；隨機歷史次數與有晚到的比例；錯版表；前後時間；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
