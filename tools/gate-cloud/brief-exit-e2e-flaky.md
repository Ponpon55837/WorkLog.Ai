# 任務：瀏覽器測試時好時壞的根因，獨立素材（#659 出口前的檢查穩定度）

輪次：瀏覽器測試不穩定調查 第 1 輪｜產品改動：無

不變式範圍：全部（tests/e2e 裡每一個曾經重試才過、或單獨在雲端失敗的測試）

本任務不屬 Phase 2–4。

## 原則與證據
原則見下方固定規則末段（S/redesign/brief-principles.md 的摘要）。依據：S/redesign/research-e2e-trace.md（兩個案例的根因摘在下面）。前例：同檔的前例段。WI：S/wi-q/s-receipt.out。
盤點：S/redesign/research-exit-batch-inventory.md。盤點變動的處置：RANK-tables（批次 A）、KEY-hash 與 KEY-retry（批次 B）、CHAIN-check（批次 A）、STOP-codes（批次 C）都是已合併批次的成果，讀現在的程式即可。
欄位讀者：不新增欄位，沒有新的 SELECT *。

## 背景
CI 設了 `retries: 2`，時好時壞的測試重試後會變綠，所以問題被蓋住，偶爾三次都失敗就整輪重跑。之後還有好幾次合併要等 CI，值得一次查清。已知曾不穩定：
- `attention.spec.ts` 的 en-US 375 案例（在雲端容器裡兩個版本都失敗，是既有問題）
- `knowledge-reading.spec.ts` light 375（Firefox）
- `session-editor-two-tabs.spec.ts`、`accessibility-states.spec.ts`、`knowledge-decision-review.spec.ts`
已查過的兩個根因：(1) 一次性的焦點意圖在清單換新前就被用掉；(2) SSE 失效中止了進行中的請求，沒有發出取代的請求，畫面停在骨架。(2) 是產品真的有錯，不是測試問題。先確認這兩個在現在的程式是否已修。

## 要回答的
1. 從公開的 CI 記錄（`gh api` 只讀，近 60 次 CI）整理每個「重試才過」與「失敗」的測試：次數、瀏覽器、版本、失敗訊息。列出查詢指令。
2. 對次數最多的前五個，各做到能**穩定重現**：關掉重試、重複執行、CPU 降速或延遲某個回應（用 Playwright 的 route 或 CDP），找出決定結果的先後順序。只說「慢」不算根因。
3. 每個分類：產品錯（使用者會遇到，寫出使用者看到什麼）／測試等錯東西／環境（字型、視窗、瀏覽器版本）。
4. 建議修法一句話，寫成「結果不再取決於順序」的形式。**不改產品也不改測試**；不建議加長逾時、加重試或跳過。

## 交付（docs/experiments/exit-e2e-flaky/）
- `history.json`（整理後的次數）、每個案例一支重現腳本或獨立的 spec 加自己的 playwright 設定（重試 0，放在同一資料夾，不接進 CI）、`README.md`（表：測試、根因、分類、重現指令與次數、建議）。
- 每支重現要有對照組：同樣的延遲放在不影響順序的地方時不會失敗。
- 瀏覽器用環境已裝的 Chromium（`/opt/pw-browsers/chromium`）；Firefox、WebKit 裝不起來就只看 CI 記錄並寫未查，不要硬裝。

## 先查前例（各一兩句：借什麼、不借什麼）
Playwright 官方對 flaky 的建議、TanStack Query 或 Pinia Colada 對「invalidate 中止進行中請求」的 issue、Google Testing Blog 的 flaky 分類。打不開寫未查。

## 雲端環境與固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案（S 開頭的路徑）；需要的內容都在本檔。讀不到就寫進「未查」，不要猜。
- 儲存庫 Ponpon55837/WorkLog.Ai。`node --version` 必須是 v24.24.0；`git fetch origin claude/exit-a5-r3`，`git switch -c claude/exit-e2e-flaky a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6`，`git rev-parse HEAD` 要等於 a32ce904b8f6ae713ba9b0f89b6b99eecbb9e7a6。不符就停下回報。依賴用 `pnpm install --frozen-lockfile`，不改 lockfile；要呼叫產品函式就先 `pnpm build`。
- **只准動這些路徑**：`docs/experiments/exit-e2e-flaky/`（新資料夾，不接進 vitest、既有 Playwright 設定與 CI）。不改產品程式、migration、共用 helper、package.json、CI、任何基準或帳本。合併前有程式逐個 commit 檢查，動到範圍外（改了再還原也算）整條擋下。
- 每個腳本 60 秒內跑完，要更久就拆開。不用固定 sleep 當同步；每個等待都有上限，逾時印出卡在哪一步並以非 0 結束。子行程收乾淨，暫存資料庫放系統暫存區並刪除。只結束自己啟動的行程。
- 只推 claude/exit-e2e-flaky；不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence 記錄。記憶筆記裡推送、合併、派工的授權是給主會話的，對你不適用。
- 只用自己造的合成資料。外部查詢不得含專案名稱或使用者資訊。發現會洩漏資料或讓本機服務停擺的安全問題，只寫在回覆，不寫進 repo。
- 用繁體中文回報；程式碼與註解用英文。commit 一到三個，英文訊息，寫出不變式、演算法、成本；推送的內容不寫模型名稱。`pnpm lint` 與格式檢查（以 package.json 實際名稱為準）要過。
- 從第一性原理想：根因、同類、能不能用公式、有沒有為了過關動測試。能用數學式就用數學式，其次已知演算法，最後才寫一般程式碼，不要疊床架屋。同一處連續兩次修不好就停下回報並附替代方案。做完就結束，不自己找新題目。

## 輸出
最後一則回覆寫完整報告：起始與結束 SHA、檔案清單與各自證明什麼、每個腳本的指令與實際輸出、錯版清單與各自變紅的輸出、`## 根因`、用到的公式或演算法、同類搜尋的可重跑 `git grep` 指令、`## 主張分級`（實測／讀碼／推論）、`## 反例嘗試`、`## 前例搜尋紀錄`（每行 `- 查詢：…｜領域：…`）、`## 四問`、`## 未查`。發現設計有漏洞，附最小反例寫在最前面，不要自行改設計。
