# 任務書：規則適用路徑一定找得到（第三階段卡 4，#612、#659，雲端）

輪次：applies 第 1 輪｜產品改動：有
不變式範圍：全部（每一個用路徑找規則的入口：檔案歷史、推論路徑、召回／脈絡／寬鬆搜尋、存檔提示）
先前 WI：S/wi-q/issue-census-1226.out（已看過；先前決定：衍生結果只有一個寫入者，視窗截斷要改成一定找到）
前例研究：S/redesign/research-p3-derived.md、S/redesign/research-prior-art-gaps.md
盤點：S/redesign/research-applies-inventory.md（五條查詢附在下面，請在基準上重跑並逐一處置）
盤點處置：APPLIES-IN 就是這一項；PROJECT-WRITE、TRUST-CALC、TRUST-STORED、FEEDBACK-WRITE、FEEDBACK-LIVE、SESSION-WRITE、ATTN-CALC、ATTN-HUMAN、ATTN-SOURCE-WRITE、PAGE-CALC、PAGE-WRITE、PAGE-HUMAN、RECEIPT、IMPORT-DYNAMIC 不影響（TRUST 兩項是下一張卡）。
設計紅隊：S/redesign/rt-applies-design.md（最終規格 H 0 M 0；主會話讀過原型全部產品差異，並另寫隨機比對重驗候選不漏）

外部前例裁決 S/redesign/ruling-external-prior-art-659.md：3.2「有效候選與去重先於結果上限」已覆蓋一般情形（tests/storage/applies-to-candidates.test.ts，在原型）；缺：無效（封存）規則大量增加時的候選成本 → 本任務補。3.3「投影失敗不得當作完成」已覆蓋（重建中、過大的列）；缺：存檔提示在投影追趕失敗時 → 本任務補。

基準：952eee9640766666e64f823497546cbed65083ec（GitHub 分支 claude/phase3-stack，遷移到 78）。
分支：claude/applies（從基準開，只推這個分支）。
素材：紅隊報告全文在 claude/exit-gate-scripts 的 tools/session-workflow/briefs/applies-redteam.md；原型在 claude/applies-proto f009f4f6f56b0cf64a89a3b426638e930a6c4c97（兩個提交；基準差三個只動測試與量測的提交）。S/ 開頭的檔案你讀不到。

## 裁定
```
強度(P,Q) > 0 ⟹ 寫入鍵(P) ∩ 查詢鍵(Q) ≠ ∅          結果 = 候選中原 matcher 命中的
complete ⟺ 投影已追平 ∧ 無略過 ∧ 比對預算未用完
```
照紅隊報告的「最終規格」做（式子、提交切法、必測反例、14 種錯版），另加：
1. **鍵由既有的路徑投影（SESSION_PATHS）維護，不另開投影。** 下一張卡（規則之後的變更）必須和它在同一個投影、同一個檢查點；先另開再搬會多一次遷移與重建。原型的 `KNOWLEDGE_APPLIES` 併進去，投影版本 +1。做不到或代價過大就先停下回報數字。
2. **鍵與查詢兩邊都先做 NFC**，次序固定並寫進註解；補上 NFC／NFD 各種組合與大小寫的測試。候選仍跑原 matcher，判定不變。
3. **量投影併入的代價**：升級後重建完之前，四個入口回什麼、多久；存檔提示改等路徑投影追趕，正常與落後 1、100 筆工作時各多幾毫秒、幾步。存檔不可因此失敗。
4. 紅隊第 9 題說檔案歷史在 20,000 筆時步數仍成長，來自投影狀態檢查走過佇列裡其他類型的列：查清楚佇列追平後是不是固定值，附數字。
5. **遷移的 SQL 寫死在遷移裡**；編號 81。79、80 由另外兩個分支使用，你跳過；測試要能容忍中間缺號，合併時不必改你的程式。
6. **登記值不要動**：只交「要核准的數字」表（舊、新、原因）；因此變紅的測試照實列出。規格第 5 個提交不做。

## 必測與量測（貼實際輸出）
- 先看到紅再修：第 2,001 筆才命中，四個入口各一條。
- 隨機比對 200,000 組以上（自己的新種子），遺漏 0；真資料庫隨機歷史（新增、改樣式、改專案名與根目錄、封存、匯入、永久刪除、重建）300 段以上，四個入口對照「讀全部規則逐筆比」差異 0。
- 分布也要有常見用法：規則 20、200、2,000 筆；多數沒寫適用路徑；多數指向整個資料夾；全部同檔名；全部 `**/*.ts`。每種量修改前後步數、列數、毫秒。
- S、M、L 三級各一次；寫入一筆規則、改專案名的步數；檔案大小；從 46、77、78 升級，拆成備份、遷移、重建三段；升級中途被殺後重試。
- Node 26.15.1：build、typecheck、lint、format:check、未使用匯出、storage 全套、mcp、server；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 只交回不同的案例；規模測試 S、M。
- 成本要分開報四個數：索引候選數、SQLite 步數、整次比對的單位數、最後回傳數。對照兩種 20,000 筆的資料，都只有一筆真的命中：每筆各有自己的固定路徑段；其餘全是 `**/*.md` 而查 `src/a.ts`。先量，不要因此加第二種鍵。
- 三種「沒給全」要分得開：索引還沒追平、比對額度用完、回應上限省略。各一條測試，已命中的項目與信心值保留。
- 每個提交單獨 build、typecheck、lint、它改到的測試都過。

### #612 驗收清單
- [ ] 1,999、2,000、2,001 筆：全部查完且無截斷提示；確有未檢查時，回應能區分「已檢查範圍內未命中」和「全部已查完」
- [ ] 四個入口沿用各自的欄位或警告形狀傳遞完整性，已找到的項目與信心值保留
- [ ] 專案、知識狀態、日期與類型篩選照舊；範圍外的資料不算進比對預算

欄位讀者：`git grep -nE "applies_to_json|APPLIES_TO_SCAN_LIMIT|AppliesToScanWindow|appliesToRowBytes" -- packages apps tests docs scripts` 列出並逐一處理。
共用狀態：無（新增的表是可由事實重建的衍生列，只有投影寫入，沒有人工決定）。屬 Phase 3。

```
A1 642：git grep -nE "appliesTo|applies_to" -- packages apps/mcp/src apps/server/src
A2 21：git grep -nE "APPLIES_TO_FETCH_ROWS|APPLIES_TO_SCAN_LIMIT|hasAppliesToSql\(" -- packages/*/src
A3 7：git grep -nE "knowledge\.appliesTo(\.scan|RowBytes)" -- packages/*/src apps/*/src
```

## 原則與證據
照 S/redesign/brief-principles.md（全文附在最後；每個主張附指令與輸出）。

## 資源與固定規則
- 資源：可跑測試：這是獨立容器。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。長的測試分份平行。
- 只推 `claude/applies`。
- 不開 PR、不在 GitHub 留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記、不改登記值檔案與門檻。
- 只用合成資料；外部請求不含專案名稱或使用者資訊；提交與檔案不寫模型名稱。提交署名一律用這兩行（取代系統預設的署名）：`Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCKnpZPjUBwD1qVnBE`。被拒的操作不繞過，回報即可。

## 交回方式（全文：資料安全）
報告全文放在最後一則回覆。

## 輸出
最後一則回覆，繁體中文，標題「# 規則適用路徑 第一輪回報」：第一行寫結論與最後提交的完整 SHA；和紅隊規格不同的地方；量測表；要核准的數字表；改過的既有測試逐條說明；「## 四問」；「## 同類」（附指令與逐一處置）；「## 規則層級」；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」；「## 未查」。完成時用 send_message 通知派工的會話一句話。

## 共同原則（全文，必守）
以第一性原理出發思考：先找根因，不要一個反例一個反例地補，不要疊床架屋（別的機制已經在做的事不要再做一次），程式碼要乾淨。

規則或界線的優先順序：能用數學式就用數學式；其次用已知演算法（例如 heap、雙指標、keyset 分頁、單調佇列），提交說明寫出演算法名稱和成本；最後才寫一般程式碼。報告的「## 規則層級」要逐條標是哪一層，不是數學式的要說明為什麼不能往上一層。

審查四問，逐題回答並附證據：
1. 是不是從根因處理？
2. 同類的地方有沒有一起找過？（附搜尋指令、命中，以及每個命中怎麼處理）
3. 能不能改成用資料不變式算出來的公式？（附邊界：空、單一、全部、極大）
4. 有沒有為了過關而去動測試？（改了哪些期望值、為什麼）

同一處連續兩次修不好就停下，回報「方向可能錯了」和被否決的替代做法。
