# 任務：匯入比新舊第三輪：原樣重存不算修改、舊回填的完成時間不當版本（雲端）

輪次：p32-session-version 第 3 輪｜產品改動：有

不變式範圍：全部（每一個會讓 Session 版本前進的寫入，以及升級時對這個時間的處理）

共用狀態：有（sessions.content_updated_at）。入口對照表在 S/redesign/p3-session-version-state.md；模型 S/redesign/p3-session-version.model.out。不屬 Phase 2–4 的其他部分不動。

欄位讀者：不增減欄位；`git grep -nE "content_updated_at|touchSession\(|SELECT \*" -- packages apps` 核對每個讀者與寫入者。

基準：85f92dde22b80b9795442e6dacd5298ef31eb8a2
分支：claude/p32-session-version-3（從基準開，只推這個分支）

盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1、KEEP1、TOUCH、TOUCHF、SWRITE 的變動都已在基準裡，本任務照基準的寫法改。
依據：S/redesign/advice-session-version-r3.md（這輪定案，全文在 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/advice-session-version-r3.md`，先讀完）、S/redesign/advice-session-version.md（前輪規格）、S/redesign/rt-p32-session-version-2-disposition.md（這輪的裁定）、S/redesign/research-session-version-r3.md（根因與同類）、S/redesign/research-session-version-r3-writes.md（盤點）、S/redesign/research-session-version.md。你讀不到 S/，需要的都在本檔；紅隊報告全文（含重現程式）在 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/rt-p32-session-version-2.md`，先讀完。

退一步：這條規則已修過兩輪。顧問比過停止、退回、照修三個選項，建議照修：同一條式子在三個位置沒做到。只改下面列的四處。若你發現還有第三類入口、或隨機歷史仍有遺失／錯蓋，停止實作，把反例寫進報告交回，不要再補丁。

## 式子
```
C = contentDiffers 比較的 Session 欄位 ∪ 該 Session 的決策列（id、位置、文字、來源、是否退役）
v = max(created_at, content_updated_at ?? updated_at, voided_at)
自己的寫入：C 有變 ⟹ v′ = max(now, v + 1 ms)；C 沒變 ⟹ v′ = v（算旁邊的寫入）
升級 78：   v 不變，等於 1.7 用來比較的 updated_at
匯入：      C 相同 ∧ 較新者勝 ⟹ v′ = max(v, v檔)，不回報衝突；C 不同照既有規則
```

## 要做的事（最多三個小提交，不夾帶別的改動）
1. `packages/storage/src/session-record-service.ts` 的 `applySummary` 與 `applyWorkSummary`：寫入前後的 C 不同才算內容變動。重用 contentDiffers 與既有的決策列讀法，不另寫一套。只改決策來源也算變動；來源送 unspecified 而保留舊值不算。冪等重送不變。
2. `packages/storage/src/schema-migrations.ts` 第 78 版：`<` 改 `<>`。不要改成全部清空（模型證明比較差）。
3. `packages/storage/src/project-data-transfer.ts` 的 `planExistingRow`：`sessions` ∧ 較新者勝 ∧ versionRank(檔案) > versionRank(本機) 時，內容看起來相同也不略過，走既有的「較新 → 更新」。重用 versionRank，不加新的寫入種類。主會話已在真實建置重現它要修的反例：兩台都從 1.7.36 升級，A 的舊紀錄加過連結（內容時間被清空），B 只改一條決策的來源，互相匯入後 A 仍是舊來源、沒有衝突回報。
4. 同一函式（遮蔽次數取大值的旁邊）：匯入較新內容時先補 content_updated_at ??= updated_at，再讓 updated_at 取兩邊較晚者，避免本機較晚的連結從「有更新過」消失。
3a. 斷言：匯出欄位 − content_updated_at − 不比較的欄位 ⊆ contentDiffers 讀的欄位（型別或測試擇一，能用型別就用型別）。
5. CHANGELOG 中「即使這台電腦的時鐘比較慢」那句改成符合事實：這台上已經有的版本之後一定排在後面；兩台電腦時鐘不準造成的先後，1.8.0 仍有限制。中英文與 docs/releases/1.8.0-notes.md 一致，用白話。
6. `touchSession` 的「每個交易一次」註解改正；`tests/storage/schema-migrations.test.ts:247` 指錯的檔名改正。
7. 已知限制寫進文件：用「合併」匯入時，改了又改回的紀錄可能仍回報衝突；兩台電腦時鐘不準的先後仍有限制（第四階段處理）。

## 測試與驗收
- 顧問報告「必測反例」1–7 全部要有測試；內容相同的更新不得讓知識頁過期、第二次匯入零寫入、匯入計畫摘要與預覽筆數照實。
- 查清一處落差：紅隊說 M2 之後兩台都是舊標題，顧問讀碼認為應該是版本相等而回報衝突；用真實 1.6.86 建置跑一次並寫下原因。
- 新測試，修正前要紅：摘要、工作摘要、決策原樣重存（兩條匯入路徑）；只改決策來源；完成時間超前的舊回填（用 1.6.86 的真實寫法建樣本，或照遷移 42 的結果建，說明用哪種）；紅隊第 9 項兩個抓不到的錯版各補一條。
- 紅隊的 fuzz.mjs、old.mjs、noop.mjs 在你的建置重跑：無時鐘偏差 520 段以上加「重存相同內容」260 段以上，遺失、錯蓋、未回報的不收斂都要 0；加入只改決策來源、舊版升級兩種歷史；分份平行，不要讓單一指令超過兩分鐘。
- 不可放寬既有測試；`schema-migrations`、`upgrade-samples` 的期望值若要改，先列每一處與理由。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit`、`pnpm test:rest` 都 0；storage 與 schema 的 `test:coverage`（依序跑）；Node 24.24.0 跑新測試。
- 官方量測：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S`。登記值不可自行更新；有差就列表交回，並先確認基準是不是本來就有同樣的差。

## 四問（逐題有根據地回答）
根因、同類、公式、有沒有為了過關動測試。

## 限制
- 只推 claude/p32-session-version-3；不開 PR、不在 GitHub 留言、不改登記帳本、不建立工作階段。只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料。提交結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 不屬 Phase 2–4 其他項目的東西不碰。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）。S/wi-q/p32-session-version-1226.out；S/redesign/ruling-external-prior-art-659.md；S/redesign/ruling-p2-0-supplement.md。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入新舊 第三輪回報」：第一段寫結論與要主會話裁定的事；提交與完整 SHA；每條新測試修前紅的輸出；隨機歷史表；登記值差異；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
