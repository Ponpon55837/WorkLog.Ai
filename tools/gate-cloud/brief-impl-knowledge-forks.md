# 任務：同一條規則被兩邊各自改寫時，讓使用者看到並裁決（雲端，#722 後端）

輪次：knowledge-forks 第 1 輪｜產品改動：有

不變式範圍：全部（每一個取代、匯入、作廢、還原 Knowledge 的入口，以及每一個把規則交給 Agent 或畫面的讀者）

共用狀態：有（取代關係 supersedes_id 與歷程裡的裁決）。入口對照表 S/redesign/p4-fork-state.md；模型 S/redesign/p4-fork-branches.model.out（定案的活分支規則：48,178 種狀態反例 0，13 種錯版全紅；程式在 `git show origin/claude/exit-gate-scripts:tools/gate-cloud/p4-fork-branches.model.mjs`，和同資料夾的 p4-fork-model.mjs 一起用）。

欄位讀者：`git grep -nE "supersedes_id|supersededKnowledge|knowledge_audit|withKnowledgeTrust|SELECT \*" -- packages apps` 逐一列出讀者與寫入者並寫處置。

基準：0c1a802cfbc95d834b0de2952a8afa8bc3e7316d（GitHub 分支 claude/arrival-check）
分支：claude/knowledge-forks（從基準開，只推這個分支）
設計：S/redesign/rt-p4-fork-design-disposition.md；研究與前例：S/redesign/research-p4-fork-evidence.md；盤點：S/redesign/research-p2-prestart-inventory.md、S/redesign/research-p3-derived-inventory.md；裁定：S/redesign/ruling-p4-whole.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；先前 WI：S/wi-q/p4-fork-evidence-1225.out、S/wi-q/p4-fork-redteam-1225.out。
盤點處置：A6（作廢證據的回應已由 #615 改掉）、A10（證據更正多一處 UPDATE）是 #615 的變動，不影響本任務。W1、W2、W4、W6、W8、W9、N1、T1、C2、E1 已在基準裡，不影響。整合線上另外多出的 APPLIES-IN、PROJECT-WRITE、TRUST-CALC、TRUST-STORED、FEEDBACK-LIVE、SESSION-WRITE、ATTN-CALC、ATTN-HUMAN、ATTN-SOURCE-WRITE、PAGE-HUMAN、IMPORT-DYNAMIC：提醒與匯入兩類（ATTN-CALC、IMPORT-DYNAMIC）會碰到同一批檔案，報告列出疊上去時要改的位置；其餘不影響。
S/ 開頭的檔案你讀不到。素材在 `git fetch origin claude/p4-fork-evidence`：先完整讀 `docs/experiments/p4-fork-evidence/README.md`、`fork-model.mjs`、`model.out`、`0001-knowledge-forks.patch`、`0002-forked-in-recall.patch`。補丁基準較舊，而且用的是舊的「有效直接後繼」規則，**照下面的式子重做，不可硬套**。0003、0004 屬 #615，不做。

### #722 驗收清單
- [ ] 兩台各自取代同一條並雙向匯入後，兩台都看得到這組衝突，內容與狀態相同
- [ ] 沒有任何路徑會依時間自動封存其中一條
- [ ] 使用者裁決後不再提示；之後出現新的分岔才再提示
- [ ] Agent 讀到其中一條時，知道另有一條取代同一來源、尚未裁決

## 使用者裁決（逐字，不能打破）
「兩條新規則都保留有效，原規則維持封存。不得依建立時間自動封存其中一條。若兩條規則互相矛盾，應呈現衝突，交由使用者裁決。」

## 式子
```
分支(p) = p 的直接後繼 c，而且 c 自己或 c 的任何後代有效
分岔(p) ⟺ |分支(p)| ≥ 2 ∧ 沒有一次「都保留」的裁決涵蓋整個分支集合
有效規則(p) = 各分支上現在有效的規則（一支可能不只一條）
接受「都保留」⟺ 送來的 ID 集合 = 有效規則(p)；歷程存的是分支 ID
提醒的點名與版本值 = 有效規則(p) 的集合 ⟹ 只有集合變了才重新出現
都保留之後某一支再改版：分支 ID 不變 ⟹ 不再問；出現新的分支才再問
成本：只從「直接後繼 ≥ 2」的來源往下走；一頁標示一次查詢，與總筆數無關
```
分岔不存成狀態，全部由取代關係與歷程算出，不加欄位、表或投影。

## 要做的事
1. 先寫重現：兩台匯入後看不出來；同一台取代兩次；活分支的最短反例（其中一條再被取代，提示不可消失）；紅隊 M1（用舊清單按「都保留」會蓋過沒看過的規則，提醒版本值不變）。全部先看到紅。**模型沒涵蓋紅隊 M1**：先在模型加上「使用者看到的有效規則集合」與「拿舊清單按都保留」，重跑反例 0，再寫產品。
2. 一個函式 `forkMarks`（檢查專案）供所有讀者呼叫：完整讀取、回顧、搜尋（含精簡）、開工脈絡、Agent 審查、記錄回條、檔案歷史、圖、圖路徑、候選清單。沒有分岔時不增加欄位。
3. 待處理多一種提醒，沿用現有的隱藏、延後規則與 `inDoubt` 的資料版本快取。
4. 裁決三種：都保留、封存其中一條、寫一條新的取代兩者。後兩種沿用現有操作，只新增「都保留」。集合不符回明確衝突，零寫入。走 REST；Agent 不能替使用者按「都保留」。
5. 匯入、匯出：裁決跟著歷程走，匯入後不再問；匯入預覽的衝突說明點出會形成分岔（L3）。匯入永不自動封存。
6. 作廢、還原、永久刪除、封存、取消封存任一條之後，答案立刻正確。遮蔽後的文字比較用遮蔽後的值（L1）。長鏈與多次取代用迭代，不可遞迴爆掉（L4）；資料裡有環也要停。
7. 網頁不在這次做（介面正在收尾）。交回 REST 形狀與建議文字，中英文。
8. 文件：docs/rest-api.md、docs/mcp-tools.md、docs/releases/1.8.0-notes.md、CHANGELOG，中英文、白話。

提交切法：①標示與讀者 ②提醒與裁決 ③匯入匯出。每個提交單獨可建置、過型別與相關測試。

## 驗收
- 三台電腦、真的資料庫、兩條匯入路徑，隨機歷史 300 段以上，真值自己寫，不引用產品；模型的 12 種錯版與紅隊提到模型漏掉的 6 種都做成產品錯版，都要紅。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 都 0；storage、server、mcp、schema 的 `test:coverage`；storage 用約 50 字元的 TMPDIR 再跑一次；Node 24.24.0 跑新測試；MCP 閱讀預算維持 36,900。
- 量測（只報告，**不可更新任何登記值或上限**）：`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check --report=<檔>`，基準與改後各一次，列出不同的格子；另量 0、10、1,000 組分岔在 20,000 筆 Knowledge 的列數與毫秒。

## 四問（逐題有根據地回答）
根因、同類（圖表、知識頁有沒有同樣的「兩邊各改一次」）、公式、有沒有為了過關動測試。

## 限制
- 不開 PR、不在 GitHub 留言、不建立工作階段；只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料。提交寫明式子、演算法與成本，結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 需要新欄位、新表或改現有匯出格式就先停下寫報告。同一處修兩次還錯也停。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）。

## 輸出
最後一則回覆，繁體中文，標題「# 規則分岔 第一輪回報」：第一段寫結論；提交與完整 SHA；修前紅與修後綠；讀者與寫入者處置表；隨機歷史次數；錯版表；成本表與登記值差異；REST 形狀與文字；疊上整合線時要改的位置；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
