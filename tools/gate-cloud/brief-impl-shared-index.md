# 任務：一次開工只建一份「之後改了哪些檔案」的索引（雲端）

輪次：shared-index 第 1 輪｜產品改動：有

不變式範圍：單點（理由：只改同一次讀取裡索引的重複建立，答案逐位元組不變；不改判斷規則）

共用狀態：無（理由：索引只活在一次讀取內，不寫資料庫、不跨請求保留）

欄位讀者：不增減欄位；`git grep -nE "withKnowledgeTrustMany|getKnowledgeWithTrustMany|loadLaterSessions|LaterChangeIndex|SELECT \*" -- packages/storage/src` 列出每個會觸發建索引的入口。

S/ 開頭的檔案你讀不到，需要的都在本檔。

基準：19d426c230323702ca540357f544da676205209d
分支：claude/shared-index（從基準開，只推這個分支；基準在 GitHub 分支 claude/b9b 上）
盤點處置：W1、W2、W4、W6、W8、W9、N1、T1、C2、E1 都不碰；本任務沒有寫入。
前例與研究：S/redesign/research-context-omission-cost.md；顧問 S/redesign/cloud/rep-context-omission-cost.md（量到一次開工重建 2 次索引，占全部比對單位 96%；共用約可省 48%，沒做原型）。專案內前例：`knowledge-page-service.ts` 的 `withSharedReads`，在一次開工脈絡內共用讀取結果，結束就清掉。先前 WI：S/wi-q/q-shared-index.out。

## 白話
開工時要判斷「這條知識引用的檔案，後來有沒有被改過」。每次判斷前都把專案後來的工作整批讀一遍、建一份索引。一次開工會分幾批問，每批都從頭建，做了 2–4 次一樣的工。

## 式子
```
索引(專案, 起點) = 起點之後的有效 Session ∪ 最新 N 筆聚焦 Session
同一次讀取（同一個讀取交易、同一份資料）內：
  起點₂ ≥ 起點₁ ⟹ 索引(p, 起點₁) ⊇ 索引(p, 起點₂)，每條知識仍用自己的起點 firstAfter(since) 判斷 ⟹ 答案相同
  起點₂ < 起點₁ ⟹ 用較早的起點重建一次，之後共用
最新 N 筆聚焦 Session 的視窗與起點無關 ⟹ 寬度判斷相同
成本：Σ(每批各建一次) → 每個專案 1 次（起點往前移時多一次）
```

## 先前讀程式的三個觀察（沒跑過，請先驗）
- 開工脈絡沒有包在讀取交易裡，中段讀待處理請求時可能寫入。所以不能只靠「同一個範圍」，要用資料版本（`DataRevisionCache` 已經在讀的那個）判斷能不能沿用。
- 較早起點的索引是超集合，同一個比對會多花單位，原本算得出的可能變成 `unchecked`。沿用索引而結果不完整時，照現行方式重算一次。
- 起點連續往前移三次以上時，會建超過兩次。先量各批的順序；若能一開始就知道最早的起點，就只建一次。

## 要做的事
1. 先量現況：開工脈絡（相關、依檔案、只給任務）、回顧、搜尋、Agent 審查、Session 詳情各建幾次索引、各花多少單位與毫秒；1,000、5,000、20,000 筆。用計數，不用時間當判準。
2. 在 `packages/storage/src/knowledge-service.ts` 讓同一次讀取共用索引。沿用 `withSharedReads` 的範圍寫法，能併成一個就併成一個，不要兩套。沒有範圍時行為與現在完全相同。
3. **三件不可弄錯**：
   - 預算：讀歷史的額度是每份索引各算一次。共用之後，額度用完時的答案（`unchecked`）與可不可以記住（`cacheable`）要寫清楚規則。資料在上限內的答案必須逐位元組不變；原本會用完、共用後能算出來的，列出來。
   - 資料變了：範圍內不可跨越寫入。同一個連線在範圍裡寫入時怎麼辦，要有測試。
   - 記憶體：索引活得比較久，量開工脈絡的記憶體高點，前後各一次。
4. 隨機比對 300 組以上：同一個資料庫，新舊兩種讀法的完整答案逐位元組相同，含多個專案、起點由晚到早與由早到晚、寬範圍 Session、作廢、大量檔案、額度很小。
5. 工作量測試：一次開工的建索引次數依實測順序定出上限並寫成式子；數次數，不用時間；Node 24.24.0 與 26.15.1 都成立。
6. 錯版至少 6 種，逐一看到紅：起點較早時沒重建、不分專案、跨請求沒清、寫入後沿用、額度用完的答案被記住、寬度視窗跟著起點變。
7. CHANGELOG 與 docs/releases/1.8.0-notes.md 各一句，中英文、白話。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 都 0；相關測試（context、recall、staleness、knowledge、agent-review）過；storage 的 `test:coverage` 放背景跑一次，不要等它才繼續寫。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 在基準與改後各一次；`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check --report=<檔>` 各一次。**不可更新任何登記值或上限**，列出每個不同的格子（變少的也列）。
- 只用合成資料；不開 PR、不在 GitHub 留言、不建立工作階段；提交說明與註解不寫模型名稱、其他專案名稱、個人資料。
- 資源：可跑測試：這是獨立容器。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？（同一次讀取裡還有哪些東西重複讀或重複算）
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 退路
同一處修兩次還錯，或需要改判斷規則才能共用，就停下寫進報告。

## 原則與證據
照 S/redesign/brief-principles.md。外部裁定：S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md。先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。提交結尾：`Co-Authored-By: Claude Code <noreply@anthropic.com>`，下一行 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`，不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 共用索引 第一輪回報」：結論；提交 SHA；每個入口建索引次數前後表；單位與毫秒前後表；記憶體；登記值差異；隨機比對；錯版表；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
