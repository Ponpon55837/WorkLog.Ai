# 任務：新介面清單要的篩選：驗證結果、可能過時的知識（雲端）

輪次：ui-list-reads 第 1 輪｜產品改動：有

不變式範圍：單點（只新增篩選條件；沒帶條件時的結果、排序與續頁不變）

共用狀態：無（純讀取，不寫任何狀態）

基準：581a809a7bd2f1a0fd77f4a771fd2d180cbec0a9
分支：claude/ui-list-reads（從 origin/claude/backend-redesign-1.8-sync35 的上述提交開）。
欄位讀者：不改資料表欄位；用 `git grep -nE "listSessionsPage|adjacentSessions|sessionsQuerySchema|SELECT \*" -- packages apps tests` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
使用者定案的新介面，歷程清單可以依驗證結果篩選，知識清單可以只看「可能過時」與「沒有回報」的。後端現在沒有這些條件，前端自己篩會跨頁失真。這次做儲存層、輸入驗證、REST，與網頁 store 的參數；不改畫面、不改 MCP。
施工圖：`git fetch origin claude/ui-plan`，`66c34558d416311436aad87524bc82921e55374a` 的 docs/experiments/ui-plan/features.md 最後一節。定案畫面在 origin/claude/exit-gate-scripts 的 tools/ui-preview/workbench.html。

## 規格
```text
清單(條件) = { s ∈ 清單(無此條件) | 狀態(s) ∈ 所選 }，排序與續頁規則不變
total(條件) = |清單(條件)|；上一筆／下一筆用同一組條件
```
- 歷程：驗證結果的條件，取值與畫面上的標籤一一對應（通過、部分驗證、失敗、未執行、進行中），先列出基準實際存的值；認不得的值要拒絕，不能當成沒有條件。
- 歷程日曆帶：定案畫面有一週每天的筆數。先確認 `/api/insights/activity` 夠不夠用，夠就不加。
- 知識：「可能過時」沿用現有的判定（待注意清單同一條式子），「沒有回報」＝使用中且從沒有任何使用回報。兩者能和現有的類型、專案、狀態條件一起用。
- 選單上的筆數：定案畫面在下拉選項後面顯示。現有 API 已有的直接用；沒有的，量過成本再決定要不要給，超過就不給。
- 不新增表、欄位、索引或投影；量過不夠快才提，附數字給主會話決定，不自己加。

## 開工第一步
在基準上確認狀態存在哪裡、清單怎麼分頁、同一組條件有哪些讀者（清單、上一筆／下一筆、跨頁全選、匯出）。漏一個就會不一致，逐一列表。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；相關 storage 測試、apps/server、apps/web 全過；另寫一份不依賴產品新程式的真值函式，隨機歷史至少 200 段零不符，逐頁接起來等於真值，上一筆／下一筆和清單一致。成本：1,000 與 20,000 筆，條件命中多與命中極少各一組的 executions、rows、bytes、vmSteps。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與基準比，有差異就逐項列出原因，不登記。
- 錯版至少 8 個，每個實際改壞一次（不提交），`timeout 120` 包起來單獨跑，附變紅的斷言。新測試要能在 Node 24 與 Windows 跑。
- `docs/rest-api.md`、`docs/releases/1.8.0-notes.md`（中英）與 `CHANGELOG.md` 更新；文字不用敬語。
- 每個提交都能單獨建置與過型別；訊息用英文，寫根因、式子與成本，寫「Not to be released on its own.」，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 不做前例研究：理由：設計已對照過大廠規範與前例，這輪只實作。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：上面的規格與施工圖；不屬 Phase 2–4。
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/ui-list-reads`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 清單篩選 實作回報」：一句結論；「基準：581a809a7bd2f1a0fd77f4a771fd2d180cbec0a9」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
