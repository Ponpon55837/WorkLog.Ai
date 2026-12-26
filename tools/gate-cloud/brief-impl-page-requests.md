# 任務：有更新請求的知識頁不再被 200 張較新的頁擠出待處理（雲端，#654）

輪次：page-requests 第 1 輪｜產品改動：有

不變式範圍：單點（理由：只改待處理清單挑知識頁候選的那一個查詢；同類的截斷先列清單，不在這裡改）

共用狀態：無（理由：只讀 update_requested_at，不寫任何列、不加欄位；索引只影響讀法）

欄位讀者：`git grep -nE "update_requested_at|attentionPages|SELECT \*" -- packages apps` 列出每個讀者與寫入者。

基準：0c1a802cfbc95d834b0de2952a8afa8bc3e7316d（GitHub 分支 claude/arrival-check）
分支：claude/page-requests（從基準開，只推這個分支）
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動都已在基準裡，不影響。
前例與研究：S/redesign/cloud/rep-issue-census-core.md（#654 重現與最小修法，已試過）；S/redesign/research-arrival-check.md。前例是資料庫佇列的常見做法：待處理子集合用部分索引，先篩合格再套上限（SQLite 官方文件 partialindex）。裁定：S/redesign/ruling-issue-census-1226.md。先前 WI：S/wi-q/q-654.out。S/ 開頭的檔案你讀不到，需要的都在本檔與議題 #654 本文（`gh api repos/Ponpon55837/WorkLog.Ai/issues/654`）。

### #654 驗收清單
- [ ] 總頁數 200、201 時都看得到同一筆更新請求，跨專案與單一專案各測
- [ ] 請求本身跨頁、相同請求時間、未追蹤專案；同一頁同時有請求與來源複查時只出現一次
- [ ] 隱藏、延後仍依來源 ID 與修訂驗證，可處理原窗口外的請求；沒查完的衍生來源維持 partial
- [ ] 比較跨專案與單專案的查詢計畫；大量正常頁、少量請求時確認讀取量與時間

## 白話
待處理清單先拿最近更新的 200 張頁，再看哪些需要處理。使用者或 Agent 明確要求更新的頁只要比較舊，就會無聲消失。

## 式子
```
候選 = {頁 : 有更新請求 ∧ 專案有追蹤} ∪ 最新 200 張（依頁 ID 去重）
請求已存在資料庫裡，是事實，不必推導 ⟹ 先篩再取，永遠不因頁數截斷
其餘兩種（來源需核對、新 Session ≥ 3）是推導的，維持 200 張的預算與 partial
coverage：partial ⟺ 有追蹤的頁數 > 200（請求的部分一定完整）
成本：O(請求數 + 200)，與總頁數無關
```

## 要做的事
1. 先寫重現測試，在基準上看到紅（199 張看得到、200 張消失；跨專案與單一專案）。
2. 照式子改 `packages/storage/src/knowledge-page-service.ts` 的 `attentionPages`。合併寫成一個查詢或兩個有名稱的語句，選讀取量較低的，附兩種實測。
3. **先量再決定要不要索引。** 候選是部分索引 `(project_id, id) WHERE update_requested_at IS NOT NULL` 或議題寫的排序。沒有明顯降低讀取量就不加。要加的話併入既有的遷移 78，並同步會刪欄位或還原遷移的測試工具；說明匯入、升級、重建時由誰維護。
4. 請求超過 200 筆：全部都能翻到，不重複、不漏。內文只為當頁讀，不為全部請求讀；量 0、1、200、2,000 筆請求在 20,000 張頁上的列數與位元組。
5. 去重、排序、分組與數量：同一頁只算一次；徽章數、清單、Agent 讀到的三處一致。
6. 更新視窗登記 `packages/storage/src/query/window-registry.ts` 的說明，讓它說真話。
7. 列出同類：其他「先截斷再篩選，而且篩選條件已經存在欄位裡」的地方。只列檔案、行、會不會漏，不修。
8. CHANGELOG 與 docs/releases/1.8.0-notes.md 各一句，中英文，白話。

## 驗收
- 隨機資料 300 組以上，和「讀全部頁再篩」的真值比：有請求的頁一張不少，其餘照 200 張預算。
- 錯版至少 6 種：請求也套 200 上限、忘了追蹤條件、沒去重、把 partial 拿掉、請求被處理後仍留著、隱藏的請求照樣顯示。每種都要紅。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 都 0；storage、server、mcp 的 `test:coverage`；storage 用約 50 字元的 TMPDIR 再跑一次；Node 24.24.0 跑新測試。
- 量測（只報告，**不可更新任何登記值或上限**）：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check --report=<檔>`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S`，基準與改後各一次，只列兩邊不同的格子。

## 四問（逐題有根據地回答）
根因、同類、公式、有沒有為了過關動測試。

## 限制
- 不開 PR、不在 GitHub 留言、不建立工作階段；只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料。提交寫明演算法名稱與成本，結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 同一處修兩次還錯就停下寫報告。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）；S/redesign/ruling-external-prior-art-659.md；S/redesign/ruling-p2-0-supplement.md。

## 輸出
最後一則回覆，繁體中文，標題「# 知識頁更新請求 第一輪回報」：第一段寫結論；提交與完整 SHA；修前紅與修後綠；兩種查詢寫法與索引的實測；登記值差異表；錯版表；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
