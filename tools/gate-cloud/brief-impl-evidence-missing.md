# 任務：更正證據時本機沒有原件，要拒絕而不是新建（#615，雲端）

輪次：evidence-correction-missing 第 1 輪｜產品改動：有

不變式範圍：單點（理由：同一個入口裡「查無原件」這一個分支；同類入口另外盤點）

共用狀態：無（不加欄位、表或進度，只在既有查詢之後多一個判斷）；不屬 Phase 2–4

### #615 驗收清單
- [ ] 帶更正條件、但這台電腦沒有原件時明確拒絕，證據、作廢稽核、事件、Session、專案五張表都不變
- [ ] 之後匯入另一台的更正，兩台只有同一筆證據、同一個 ID，沒有衝突；另一台再作廢後，這台的報告與圖譜不再採用它
- [ ] 同機成功更正後重送仍回 duplicate；一般新增、舊的作廢時間拒絕都不變
- [ ] REST 與 MCP 的回覆不會說已建立，並告訴 Agent 先同步或用一般方式附加

基準：cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb
分支：claude/evidence-missing-original（從基準開，只推這個分支）
欄位讀者：不增減欄位；`git grep -nE "correctsVoidedAt|SELECT \*" -- packages/storage/src/store.ts packages/storage/src/session-record-service.ts` 核對。
盤點處置：research-p2-prestart 的 W1、W2、W6、W8、W9、N1、T1、C2、E1 變動都已在基準裡，不影響。
前例與研究：S/redesign/research-evidence-missing-original.md（RFC 9110 的 If-Match：對象不存在時條件不成立，不建立）。外部紅隊的處置：S/redesign/ruling-external-codex-1226.md。先前 WI：S/wi-q/export-row-limit-1226.out。你讀不到 S/，需要的都在本檔。

## 式子
```
查得到原件：行為完全不變
查無原件 ∧ 有 correctsVoidedAt ⟹ 拒絕（沿用 idempotency_conflict，附明確原因）∧ 零寫入
查無原件 ∧ 沒有 correctsVoidedAt ⟹ 一般新增，行為不變
```
位置：packages/storage/src/store.ts 的 attachEvidence，在既有 SELECT 之後、INSERT 之前。額外 SQL 0 句，時間空間 O(1)。

## 要做的事
1. 上面的判斷。原因用白話寫：這台電腦沒有這筆證據，所以沒有寫入；請先匯入另一台的資料再更正，或這是新的觀察就拿掉 correctsVoidedAt。中英文規則照既有同類訊息。
2. 核對 REST 的狀態碼、MCP 的回條（是否標成錯誤或衝突）、CLI。MCP 工具說明只在不說就會誤導時才改，改了要重跑整套 MCP 與閱讀預算（36,900 字，不可超）。
3. tests/storage/evidence-void-history.test.ts 的隨機模型在沒有原件時直接 return，正是漏抓的原因。改成照樣送出並斷言拒絕與零寫入；歷史要涵蓋：B 只有 Session、B 收到更正、之後匯入、A 再作廢、再匯入；兩條匯入路徑、兩種策略。先在沒有修正時看到紅。
4. 固定反例一份（A 建立→同步→附加→作廢→更正→同機重送；B 直接收到更正→匯入→A 再作廢→匯入），檢查報告與圖譜。
5. 同類盤點：列出每一個「帶條件或指名既有對象，但查不到時會改做新增」的寫入（圖表、Knowledge 的取代、未結項、知識頁、連結、作廢、結案的 baseVersion 等），各給一個實跑結果。有同樣問題就寫進報告，不要自行擴大修改。
6. docs/mcp-tools.md、docs/rest-api.md、docs/releases/1.8.0-notes.md（中英）、CHANGELOG 各補一句。

不要做：把兩筆已存在、不同 ID 的證據自動合併；加欄位或新的結果種類。

## 驗收
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit` 都 0；storage、server、mcp 的 `test:coverage` 依序跑；Node 24.24.0 跑新測試。
- 官方量測：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`（登記值一格都不能變）。
- 錯版至少 4 種（不判斷、判斷放在 INSERT 之後、只在有摘要時判斷、連一般新增也拒絕），逐一看到紅。
- 不可放寬既有測試；隨機模型的改動逐行說明理由。

## 四問（逐題有根據地回答）
根因、同類、公式、有沒有為了過關動測試。

## 限制
- 只推 claude/evidence-missing-original；不開 PR、不在 GitHub 留言、不改登記帳本、不建立工作階段。只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料。提交寫明式子與成本，結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）；S/redesign/ruling-external-prior-art-659.md；S/redesign/ruling-p2-0-supplement.md。

## 輸出
最後一則回覆，繁體中文，標題「# 更正缺原件 第一輪回報」：第一段寫結論；提交與完整 SHA；修前紅的輸出；REST 與 MCP 的實際回覆；錯版表；隨機歷史次數；同類盤點表；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
