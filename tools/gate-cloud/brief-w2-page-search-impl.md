# 任務：命令選單找得到知識頁內文（#582，雲端）

輪次：w2-page-search-impl 第 1 輪｜產品改動：有

不變式範圍：單點（只多一條讀取與選單一組結果；現有兩組搜尋的結果與順序不變）

共用狀態：無（純讀取：掃描知識頁一次、有預算，不寫任何狀態；網頁只多一個查詢快取鍵）

基準：6132d54dc06164c3b3de9e9937503ad32c00eedb
分支：claude/w2-page-search-impl（從 origin/claude/exit-p2-b4-r1 的上述提交開）。
欄位讀者：不改資料表欄位；用 `git grep -nE "parseQueryWords|commandPalette|FROM knowledge_pages|SELECT \*" -- packages apps tests` 核對讀者。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2 的變動是第一階段出口、變更佇列、投影框架與搜尋投影造成的，已全部在基準裡；本任務不改這些寫入點，都不影響。

## 開工第一步
先在基準上重現現象；重現不了就停下回報。設計寫的行號與現況不合時，以現在的程式為準並列出。

### #582 驗收清單
- [ ] 用合成頁面覆蓋只出現在正文的詞、頁名命中、中英文、同名頁分屬不同專案、同頁多段命中，以及只存在於歷史版的詞。核對排序、摘錄、專案標示和點開的位置。至少要有一個關鍵詞在現行命令選單找不到，在新流程可直達正確段落。
- [ ] 以鍵盤完成開啟、選取與讀取；快速輸入兩個查詢時，只顯示後一次結果。覆蓋查詢期間改名、段落移動、重名、刪頁、暫停專案等情況，確認結果不會落在錯誤頁面或段落。
- [ ] 用固定的中英文查找情境記錄找到正確段落所需的操作與耗時，另比較 Session／Knowledge 的搜尋延遲。若段落結果不比頁名查詢加頁內搜尋更快定位，先收斂為頁級結果。若額外搜尋影響其他結果的回應速度，先調整查詢，之後再決定是否預設顯示。
- [ ] 1.7.15 基準已跑完命令選單、知識頁面板／store、儲存層知識頁共 84 項現有測試。新流程另外以 Playwright 覆蓋從正文詞搜尋到段落定位。[現有逐頁關鍵詞測試] · [現有命令選單導覽測試]

## 設計（照做，五個提交）
規格、式子、讀取路徑、REST 與網頁改動、中英文字、邊界清單與提交切法：`git fetch origin claude/w2-page-search && git show d17cb0c6:docs/experiments/w2-page-search/README.md`（真值與錯版腳本在同目錄）。

主會話裁定：
1. 頁面搜尋等 Session 與 Knowledge 兩組回來才送；頁面查詢失敗不影響另外兩組。
2. 預算 12,000,000，未查完要說出來。
3. 網址不帶段落；重新整理從頁首開。
4. 深連結找不到頁時要通知，三處入口（待審、作廢影響、提醒）一起修，和提交 4 同一個提交。
5. 命令選單沿用現有元件，不新增元件；MCP 不改。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；知識頁與搜尋相關 storage 測試、apps/server、apps/web 全過；命令選單與知識頁相關 e2e（`--trace off`）通過，含鍵盤操作。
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
- 不改任何凍結檔（work-baseline.json、scale-known-violations.json、expected-differences.json、body-differences.json）。只推 `claude/w2-page-search-impl`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。提交訊息不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 知識頁搜尋 實作回報」：一句結論；「基準：6132d54dc06164c3b3de9e9937503ad32c00eedb」與一個 ```inv 區塊（每列：ID<TAB>預期筆數<TAB>查詢指令，列出這份設計依賴的現有程式位置）；要主會話裁定的（每項附建議）；實際輸出；每個錯版的變紅證據；介面文字全文；「## 四問」；「## 同類」（附 git grep 指令）；「## 主張分級」；「## 反例嘗試」；「## 與前例的差異」；「## 前例搜尋紀錄」（`- 查詢：…｜領域：…`）；「## 未查」。
