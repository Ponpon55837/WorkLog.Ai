# 任務：搜尋與回想找得到只寫在未驗證範圍的內容（#527、#659，P2-8 8.2，雲端）

輪次：p28-gaps 第 1 輪｜產品改動：有

不變式範圍：全部（任何寫入順序下：搜尋索引 = 由事實衍生的區塊集合，`verificationGaps` 是其中一欄）

共用狀態：無（只在既有的搜尋投影多衍生一欄；寫入、佇列、讀者狀態都用已完成的框架）
欄位讀者：`RecallField` 多一個值 `verificationGaps`。用 `git grep -nE "RecallField|matchedIn|FIELD_WEIGHT|SELECT \*" -- packages apps tests docs plugins .agents` 逐一核對，每個讀者（MCP 說明、網頁顯示、評測工具、文件）都要處理或寫明不用處理。

**同時進行中**：另一位實作者在同一個基準上改 `hotspotHints`；再另一位做熱點成員清單。你不要動 hotspot-repository.ts。

基準：2a32c5504193f65852c8465f6ca1b65e9f5ddc1c
分支：claude/p28-gaps（從 origin/claude/exit-search-r7 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（已在基準裡）。本任務只多衍生一欄，不改寫入點，都不影響。

## 背景與根因
Session 的 `verification.gaps`（沒有驗證到的範圍）存在 `sessions.verification_json`，但沒有進搜尋索引，所以只寫在那裡的內容搜尋、回想都找不到（#527「讓 Session 搜尋與召回找得到只寫在 verification.gaps 的未驗證範圍」）。索引由 `packages/storage/src/projector/search.ts` 的衍生函式決定，少的就是衍生函式裡的一欄。

## 規格
```
C(session) 多一組區塊：field = 'verificationGaps'，內容 = verification_json.gaps 的每一項，寫法、切塊、正規化、遮蔽照既有的工作摘要欄位（同一支函式）
gaps 不存在、不是陣列、項目不是字串 ⟹ 該項不產生區塊，不丟錯
投影 search 的版本 1 → 2；舊版本的列由框架既有的「清空重建」換掉，不加任何分支
權重 = 工作摘要的 verification 段相同的那一級（先看既有的權重表；若該表把它當結構化欄位，confidence 的規則隨之相同）
```
- **不加 migration**：帶投影表的 migration 77 還沒發行，且投影版本自己會觸發重建。若你發現不加就有錯，停下回報。
- `matchedIn` 回新值；網頁要有對應的中英文標示；MCP 說明若列舉了欄位名就補上，字數在預算內。
- 先確認寫入觸發：只改 `verification_json` 時 Session 會進變更佇列（用測試證明，不要假設）。
- 不索引其他欄位，不改排名規則。

### 必測（每項後面是抓它的錯版）
- 只在 gaps 出現的詞：搜尋、回想、給 Agent 的搜尋都找得到，`matchedIn` 正確；作廢後找不到、還原後找得到、永久刪除後索引裡沒有殘留 ← 衍生函式不含 gaps。
- 只更新 verification 時索引跟著變，舊詞找不到 ← 只加不刪。
- 版本 1 建好的檔案由新程式開啟：讀取回「整理中」，重建後 = 從零建；重建中斷再續 ← 不升版本。
- gaps 是空陣列、字串、含非字串項、含內嵌 NUL 與不成對代理字元 ← 直接 map。
- 機密遮蔽：gaps 裡的測試用假機密（執行時組成）存入後索引裡沒有原文。
- 隨機歷史對獨立真值（既有的搜尋投影隨機測試把這一欄納入），增量 = 從零重建。
- 文件：`docs/1.8.0-notes` 照格式加一條；提到可搜尋欄位的文件一起改。


## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs` 通過；新測試與相關 storage 測試；apps/server、apps/web、apps/mcp 測試各一次（MCP 說明文字的閱讀預算 36,900 字不可放寬）；`packages/core` 覆蓋率 100%。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work`、`TMPDIR=/tmp node packages/storage/bench/scale.bench.mjs --tier=S,M --check`、`TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M` 各一次：**不改帳本與登記檔**，列「案例、欄位、基準 → 新」。基準本身的帳本與規模就紅（等核准），先在基準跑一次，只報你造成的差。
- 新測試要能在 Node 24 跑（步數用 `it.skipIf(!vmStepsAvailable())`）與 Windows 跑；自己開的 store 要先 `buildProjections(store)`。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 提交訊息說明式子與成本，寫「不得單獨發行」，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
設計紅隊：S/redesign/rt-p28-design-disposition.md；搜尋的裁定 S/redesign/ruling-p28-search.md（設計結論：H 0 M 0）。
依據：S/redesign/ruling-p28-search.md、S/redesign/advice-p28-search.md、S/redesign/advice-p2-design-v2.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；前例 S/redesign/research-prior-art-gaps.md；盤點 S/redesign/research-p2-prestart-inventory.md；工作記錄查詢 S/wi-q/s-p28.out。
第二階段對照：
- 投影 = 從事實重建：已覆蓋（search-projection 測試）
- 讀者狀態與試追：已覆蓋（projector-read-gate 測試）
- 未驗證範圍的欄位：缺（本批）

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`（用到才讀）。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/p28-gaps`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 未驗證範圍可搜尋 回報」：起訖 SHA；做了什麼；介面改動全文；帳本與等價「基準 → 新」；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
