# 任務：結案提醒：分得出「還沒測」和「已經補測」（#528，雲端）

輪次：w1-gap-hint 第 1 輪｜產品改動：有

不變式範圍：單點（一支純函式的判斷；只影響一句提醒）

共用狀態：無（純函式，不讀寫任何狀態）

欄位讀者：不增減欄位；用 `git grep -nE "findVerificationGapsHint|verificationGapsHint|SELECT \\*" -- packages apps tests` 核對

基準：2f5c64f963bdede52e8a00074f71c10a40d1add1
分支：claude/w1-gap-hint（從 origin/claude/exit-p2-b3-r1 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務不改這些寫入點，都不影響。

## 開工第一步
先在基準上逐條重現 issue 的現象；重現不了就停下回報。設計原文寫在較早的版本上，和現在的程式或下面的裁定不一致時，以現在的程式與裁定為準，並在回報列出每一處不一致。

### #528 驗收清單
- [ ] 建立可公開的合成案例。正反例涵蓋時序、否定、平台交錯與數量；同一句分別放在驗證摘要、工作摘要的驗證段落。保留一組撰寫規則時未使用的案例。
- [ ] 在相同案例分別跑 v1.7.0 與候選規則，按語言與類別列出正確提醒、誤報、漏報數。上述六例符合預期，保留組漏報減少且誤報不增加才採用。
- [ ] 通過既有 Storage 與 MCP 回條大小測試。確認明列空陣列、已填缺口、非 passed、重送等既有行為。提示只能提醒，不能改 status、建立待辦或重寫歷史資料。

### #528 的設計（issue 上的顧問設計原文；行號是舊版的，以現在的程式為準）
~~~text
#### 設計建議：結案驗證缺口提醒的判讀（#528）

盤點基準：`2ab4231d`（1.7.28）。`packages/storage/src/verification-gaps-hint.ts` 的 `findVerificationGapsHint` 與 v1.7.0 的邏輯相同：一條正規表示式 `未執行|未驗證|沒有執行|not run|not verified`，對整段文字比對，不看否定、時序與範圍。

##### 建議做法

**1. 先建案例，再寫規則**

- 新增 `tests/storage/verification-gaps-cases.ts`，表格式資料：`text`、`lang`（zh／en）、`category`、`placement`（`verification.summary` 或 `workSummary.verification`）、`expectHint`、`set`（dev／holdout）。
- 類別沿用 issue 的四種並補兩種：`still_unverified`、`later_verified_same_scope`、`no_gap`（含否定句「沒有未驗證的項目」）、`partial`（一個範圍補驗、另一範圍仍未測）、`counts`（`0 skipped`、`120 passed`）、`mention_only`（談論狀態名稱，如既有測試的 `not_run`）。
- 借用 CheckList 的三種測試：最小功能（每類的基本句）、不變性（把平台名或測試種類換成同類詞，結果不變）、方向性（在「已補驗」句後再加一句另一平台未測，結果必須由否轉是）。中英文成對。
- 每類中英各至少 6 句 dev、4 句 holdout。**holdout 先 commit，再開始寫規則**；撰寫規則的人不看 holdout。全部為可公開的合成句。

**2. 候選規則：分句、三步判定，仍是純函式**

- 分句：以 `。；;.!?\n` 切句，再以逗號切子句。
- 步驟 A 找缺口標記（放寬詞彙）：`尚未測試|未測試|未測|未實測|沒測|未執行|未驗證|沒有執行|not (yet )?(run|tested|verified)|untested|wasn't (run|tested)`。保留 `\b`，避免命中 `not_run` 這類識別字。
- 步驟 B 否定：同一子句中標記前有 `沒有|無|並無|no|none|without|0` 時，該標記不算（處理「沒有未驗證的項目」「no untested paths」「0 skipped」）。
- 步驟 C 補驗：之後的句子含補驗標記（`補跑|補驗|已補|重跑|rerun|re-?ran|later (passed|verified)`）時，依範圍詞（平台、瀏覽器、實機、e2e、unit 等一張小詞表）決定是否清除先前的缺口：
  - 補驗句含全稱詞（`所有|全部|均|all`）或沒有自己的範圍詞（代名詞承接）：清除先前全部缺口。
  - 補驗句有範圍詞：只清除範圍詞相同的缺口。
  - 補驗句之後又出現新的缺口標記：新缺口成立。
- 還有未被清除的缺口就回傳現有的 `MISSING_GAPS_HINT`，文字不變，所以回條大小不變。
- 既有的前置條件完全保留：只在 `status === "passed"` 且 `gaps === undefined` 時判定；`gaps: []`、已填 gaps、非 passed、重送都維持現行行為。

**3. 比較與決策規則**

- 新增 `docs/experiments/verification-gaps-hint-eval.mjs`：以 `git show v1.7.0:packages/storage/src/verification-gaps-hint.ts` 的規則與候選規則跑同一份案例，按 `lang × category × set` 輸出正確提醒、誤報、漏報。
- 採用：issue 的六例全部符合預期；holdout 的漏報數下降；holdout 的誤報數不增加；任一語言的任一類別都沒有比 v1.7.0 差。
- 部分採用：`partial` 類在 holdout 變差（不同平台的補驗被混為一談）時，拿掉步驟 C 的「無範圍詞即全部清除」，只保留步驟 A 的詞彙放寬與步驟 B 的否定，重新評估一次。
- 不採用：連部分採用也沒有改善時維持 v1.7.0，案例檔與前後數字仍然合併，作為日後的回歸基準。

##### 影響範圍

- `packages/storage/src/verification-gaps-hint.ts`（唯一的產品程式變更）。
- `tests/storage/verification-gaps.test.ts`（改為讀案例表，保留既有的行為測試）、新檔 `tests/storage/verification-gaps-cases.ts`。
- `docs/experiments/verification-gaps-hint-eval.mjs` 與結果說明。
- `docs/mcp-tools.md` 中 `verificationGapsHint` 的描述若提到觸發用詞，需同步；`apps/mcp/src/contracts.ts` 的 `workRecordContract` 只引用欄位名，不需改。
- 不動 schema、`store.ts` 的呼叫點（第 2289 行附近）、回條結構。

##### 驗證方式

- `pnpm --filter @work-intelligence/storage test`（案例表與既有測試）、`pnpm test:response-size`。
- 既有測試的每個斷言逐條保留：明列空陣列不提醒、非 passed 不提醒、`120 passed, 0 skipped` 不提醒、`not_run` 狀態名不提醒、重送不提醒。
- 確認函式仍無副作用：不改 `status`、不建未結項、不寫資料庫。提示只在結案當下計算，不回頭改歷史紀錄。

##### 與 #659 的關係

- #659 把本卡列為範圍外的獨立功能。這是一個純函式的判讀調整，不涉及 schema、投影或查詢契約，與階段 0–4 沒有相依也沒有衝突。
- 唯一的交集是階段 5 的資料夾重整，`verification-gaps-hint.ts` 會被搬進 `work-record`。屬於單純的路徑搬移。
- 產品程式的變更屬於 main 凍結範圍：案例表、holdout 與評估腳本現在就可以在獨立分支準備好，`verification-gaps-hint.ts` 的修改等凍結解除後合併，或直接併入重新設計分支，在階段 5 之前都可以。不必等任何階段完成。

##### 風險或待決問題

- 範圍詞表是封閉清單，沒列到的平台名會被當成「沒有範圍詞」而觸發全部清除。保守做法是：補驗句若含有詞表外的專有名詞，視為有範圍、不清除。這會留下一些誤報，但不會新增漏報。
- 放寬 `未測` 可能命中「未測得」「未測量」等無關用詞，dev 集要放這類反例。
- 關鍵字規則有上限。若 holdout 上兩個版本都很差，結論應是「維持並記錄」，不要在這張卡引入模型判讀。
- 提示文字結尾已寫明「由關鍵字比對，可能誤判」，改善後仍應保留。
- 待決：holdout 由誰撰寫（須與規則作者不同）；`0` 作為否定詞是否只限於後接 `skipped`／`未` 類詞，以免誤吃版本號或數量。


~~~

## 主會話裁定（優先於設計原文）
- 先提交案例檔（含保留組），再寫規則：第一個提交只有案例與評估程式，第二個才是規則；寫規則時不得回頭改保留組。
- 照設計的採用標準決定採用、部分採用或不採用；三種結果都算完成，不得為了採用而調整標準。
- 詞表越短越好：每個詞都要有案例說明少了它會怎樣，沒有案例的詞刪掉。
- 案例只用合成句子。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；storage 的 verification-gaps 測試與 apps/mcp 測試全套（回條大小與閱讀預算 36,900 字不可放寬）。
- 新測試要能在 Node 24 與 Windows 跑；不用固定埠、不量牆鐘時間；路徑比對用既有工具。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 使用者文件、`docs/releases/1.8.0-notes.md`（中英各一條）與 `CHANGELOG.md` 照現有格式更新；介面文字中英都要，繁中不用敬語。
- 一個 issue 一個提交，每個都能建置並過型別。訊息說明根因、式子與成本，寫「不得單獨發行」，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：上面的設計原文（主會話的 issue 分類把這幾張列為獨立項目，不屬 Phase 2–4）；工作記錄查詢 S/wi-q/s-gaphint.out；盤點 S/redesign/research-p2-prestart-inventory.md。
不做前例研究：設計原文已由顧問對照過程式與前例，這輪只實作。

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/w1-gap-hint`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 驗證缺口提醒 回報」：起訖 SHA；逐張 issue 的重現與結果；驗收清單逐條對照；和設計原文不一致之處；介面改動全文；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
