# 任務：報告 Markdown 與固定文字跟隨介面語言（#626，雲端）

輪次：w2-report-text 第 1 輪｜產品改動：有

不變式範圍：單點（只決定固定文字用哪個語言；報告的內容、範圍與 JSON 匯出不變）

共用狀態：無（純函式加一張文字表；沒有共用狀態）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/w2-report-text（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：不改資料表欄位；用 `git grep -nE "toMarkdown\(|risks.push\(|reportPresentationMarkdown\(|SELECT \*" -- packages apps tests` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 開工第一步
先在基準上重現現象；重現不了就停下回報。設計寫的行號與現況不合時，以現在的程式為準並列出。

### #626 驗收清單
- 基本報告的 Markdown 固定文字跟隨 Dashboard 語言。English 顯示英文標題、欄位和狀態文字，繁體中文維持現有用語。
- **Copy basic report** 的預覽、複製及下載，和 **Export → Download Markdown** 使用相同的語言與報告範圍。切換介面語言後，重新開啟或匯出的報告使用新語言。
- Session 標題、摘要、專案名稱、檔案路徑及來源引用保留原有內容。現有 JSON 匯出和未指定語言的呼叫維持相容。
- 用同一份合成報告驗證兩種語言，確認日期、統計和來源在兩版一致。

## 設計（照做）
完整規格、邊界清單、提交切法與中英文字表：`git fetch origin claude/w2-report-language && git show 2a8e26e6:docs/experiments/w2-report-language/README.md`（文字表在同目錄 `text.mjs`，真值與錯版腳本也在）。五個提交都做。

主會話裁定：
1. 報告頁的風險、熱點與證據文字一起跟隨語言（提交 4）；JSON 匯出逐位元組不變。
2. 用量「複製給 Agent」改看介面語言（提交 5）。
3. 沒帶語言的 REST 呼叫沿用現在的順序。
4. MCP 的 `work_export_report` 維持現狀，不動。
5. 來源編號集中到一個函式，但這次照樣輸出，不拿掉。
中文輸出必須逐位元組相同。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；apps/server、apps/web、報告相關 storage 測試全過；相關 e2e（`--trace off`）。
- `node packages/storage/bench/read-paths.bench.mjs 5000 --work --check` 與基準比，有差異就逐項列出原因，不登記。
- 每個錯版實際改壞一次（不提交），`timeout 120` 包起來單獨跑，附變紅的斷言。新測試要能在 Node 24 與 Windows 跑。
- 使用者文件、`docs/releases/1.8.0-notes.md`（中英）與 `CHANGELOG.md` 更新；文字不用敬語。
- 每個提交都能單獨建置與過型別；訊息用英文，寫根因、式子與成本，寫「Not to be released on its own.」，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。
- 不做前例研究：理由：設計已對照過前例，這輪只實作。

## 四個自查問題（逐題回答，附證據：檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、罕見又複雜的列為限制、結果如實）。
依據：設計報告（在分支上，見上）；不屬 Phase 2–4。
工作記錄查詢 S/wi-q/s-p210.out；盤點 S/redesign/research-p2-prestart-inventory.md；前例 S/redesign/research-prior-art-gaps.md。

## 資源與固定規則
- 資源：可跑測試：要實跑才能下結論。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景並分段；用 `timeout` 包起來，結束後確認沒有留下行程。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`。
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/w2-report-text`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 報告語言 實作回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
