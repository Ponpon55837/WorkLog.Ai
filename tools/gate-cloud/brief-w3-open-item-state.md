# 任務：Session 詳情與複製的 Markdown 顯示未結項目前狀態，沒有持續時間就不顯示「耗時」（#627、#670，雲端）

輪次：w3-open-item-state 第 1 輪｜產品改動：有

不變式範圍：單點（只讓一筆 Session 的詳情多回答每個後續事項現在的狀態；清單與其他讀取不變）

共用狀態：無（不新增存下的狀態；狀態在讀取時從既有的未結項紀錄算出）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/w3-open-item-state（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：不改資料表欄位；用 `git grep -nE "nextSteps|outstanding_items|SELECT \*" -- packages apps tests` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 目的
### #627 驗收清單
- [ ] 同一筆 Session 同時有待處理、已完成和不再需要的項目時，詳情與複製出的 Markdown 都能辨識各項的目前狀態，並保留原始文字。
- [ ] 將已結束的項目重新開啟後，再打開來源 Session 並複製 Markdown，兩處都顯示它已回到待處理。
- [ ] 舊資料若無法對應到目前狀態，仍可讀到原文，並清楚標示狀態未知。

### #670 驗收清單
- 側欄在沒有持續時間時不顯示「花了」（時間軸那一半已在基準裡修好，不要重做）。

## 設計（三個提交）
重現素材：`git fetch origin claude/w2-census`，docs/experiments/w2-census/ 的 #627 與 #670 腳本；修好後兩個腳本都要變綠。

1. storage 與詳情：對 `workSummary.nextSteps` 的每一項，用既有的「未結項屬於哪一段文字」判定（outstanding-item-membership、outstanding-item-matching）找出它的目前狀態：待處理、已完成、不再需要、已被取代；找不到就是「狀態未知」。
   - 不寫第二套比對規則；既有函式不夠用時先說明為什麼。
   - 原文與順序不變。相同文字出現兩次時，兩項各自對應，不能都指到同一筆。
   - 一次查詢讀完這筆 Session 的未結項，走既有索引，不逐項查。
   - REST 詳情多一個並列欄位（依位置對應），不改 `nextSteps` 的形狀。MCP 的回應不改：閱讀預算不能增加。
2. 網頁詳情與複製 Markdown：每項後面標目前狀態；已完成與不再需要的保留原文。中英文字沿用未結項頁已有的字串。狀態不能只靠顏色表示。
3. 側欄：持續時間算得出來才顯示標籤（SessionPanelSummary.vue 兩處），同一個判斷只寫一次。

新介面正在另外做，這裡只改資料與最小的顯示，不調整版面。


## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；storage、server、web 相關測試全過；body-differences 若因新欄位變紅，列出要登記的項目與原因，不要自己改凍結檔；詳情讀取的 executions、rows、bytes、vmSteps 前後對照（1、50、200 項）。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與基準比，有差異就逐項列出原因，不登記。
- 錯版至少 8 個，每個實際改壞一次（不提交），`timeout 120` 包起來單獨跑，附變紅的斷言。新測試要能在 Node 24 與 Windows 跑。
- `docs/rest-api.md`、`docs/releases/1.8.0-notes.md`（中英）與 `CHANGELOG.md` 更新；文字不用敬語。
- 每個提交都能單獨建置與過型別；訊息用英文，寫根因、式子與成本，寫「Not to be released on its own.」，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 不做前例研究：理由：設計已對照過前例，這輪只實作。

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
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/w3-open-item-state`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 未結項狀態 實作回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
