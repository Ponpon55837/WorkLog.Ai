# 實作任務書：瀏覽器小修（對話框、提醒列換行、清單鍵、兩支測試）

輪次：瀏覽器小修 第 1 輪｜產品改動：有

不變式範圍：單點（四個互不相依的畫面錯誤，各有自己的最小反例；查詢觀察者另案處理）

本任務不屬 Phase 2–4，只動網頁與它的測試，不碰 packages/ 與 apps/server、apps/mcp，工作量帳本不變。欄位讀者：不新增欄位，沒有新的 SELECT *。

## 原則與證據
S/redesign/brief-principles.md 的重點：從第一性原理找根因，不疊床架屋；能用資料不變式就用，其次已知演算法，最後才寫一般程式碼。四問：是不是根因、同類有沒有一起找、能不能改成公式、有沒有為了過關動測試。（S 開頭的檔案在主會話的機器，你讀不到，需要的內容都在本檔。）
裁定：S/redesign/ruling-e2e-flaky.md，全部要點已寫在下面。
WI：S/wi-q/s-web-dialog.out、S/wi-q/s-web-focus.out（沒有相同的修正；確認視窗疊在對話框上方是 #584，不要改壞）。
不做前例研究：理由是儲存庫裡的 `docs/experiments/exit-e2e-flaky/` 已附前例與重現，每項都是既有元件的局部修正。
基準：024c4c8cf9d1719ad2cc6928290204e31489df85

## 改什麼
1. **對話框**：`背景關閉 ⟺ 按下與放開都落在背景`。現在只看放開的位置，所以在輸入框按下、拖到背景放開會關掉對話框並丟掉未存的文字。`apps/web/src/components/ui/UiDialog.vue:38` 與 `apps/web/src/components/domain/CommandPalette.vue:149` 都用 `@click.self`，共用一份判斷。先再搜一次同類：`grep -rnE "click\.self|event\.target === event\.currentTarget" apps/web/src`（目前 2 處）。忙碌時不可關閉的既有行為不變。
2. **提醒列**：英文、寬 375 時操作區在列內換行，按鈕不超出方框，與文字長度無關（重現：attention-restore.spec.mjs）。
3. **清單鍵**：未結項清單以項目 id 當 key，不用位置，否則重新載入後焦點會跳到別列（重現：focus-intent.spec.mjs）。同類清單一起搜尋，回報列出每一處的判斷。
4. **測試**：knowledge-reading 不拆攔截，處理函式看旗標後原樣放行；dashboard-insights 斷言恢復後的狀態，按鈕還在才點。斷言的內容不放寬。
5. **素材**：`docs/experiments/exit-e2e-flaky/` 只更新已修好的宣告與 README 的現況，不改重現本身。
查詢沒有觀察者那一項（knowledge-decision-review）不在這裡，維持原樣。

## 測試與錯版
- 第 1、2、3 項各有一個 web 單元測試或 e2e 案例；素材的 session-editor-order `repro`、attention-restore、focus-intent 第二個測試轉綠。
- 錯版逐一放進去確認各自變紅，貼輸出：只看放開的位置；拿掉換行；鍵改回位置。
- 鍵盤 Esc、關閉鈕、在背景單擊仍會關閉。

## 停止條件
既有測試變紅而斷言沒有和上面矛盾；要改清單以外的產品檔；同一處修兩次不過。遇到就停下回報，不自行改設計。

## 雲端環境與固定規則
- 你在獨立的雲端機器。儲存庫 Ponpon55837/WorkLog.Ai。`node --version` 必須是 24.24.0 以上的 24 版，或 26.15.1 以上；`git fetch origin claude/exit-material-2`，`git switch -c claude/exit-web-small 024c4c8cf9d1719ad2cc6928290204e31489df85`，`git rev-parse HEAD` 要等於 024c4c8cf9d1719ad2cc6928290204e31489df85。不符就停下回報。依賴用 `pnpm install --frozen-lockfile`，不改 lockfile，再 `pnpm build`。
- 動手前讀儲存庫的 AGENTS.md 與 `.agents/skills/` 裡的 worklog-ui、worklog-web-code-style、worklog-code-layout。
- **只准動這些路徑**：`apps/web/src/components/ui/`、`apps/web/src/components/domain/`、`apps/web/src/composables/`、`apps/web/src/styles/`、`apps/web/src/views/`、`tests/web/`、`tests/e2e/`、`docs/experiments/exit-e2e-flaky/`、`.agents/skills/worklog-ui/references/components.md`。其中 `BackupSection.vue` 與 `apps/web/src/i18n/` 不可動（另一條線在改）。不改 packages/、apps/server、apps/mcp、package.json、CI、任何基準或帳本。合併前有程式逐個 commit 檢查，動到範圍外（改了再還原也算）整條擋下。
- 只跑直接相關的測試，以及 apps/web 的 typecheck、`tsc -p tsconfig.e2e.json --noEmit`、lint、格式檢查。Chromium 已預裝，不要另外安裝瀏覽器。完整套件與三瀏覽器由主會話交給 CI。
- 每個腳本 60 秒內跑完，要更久就拆開。不用固定 sleep 當同步。只結束自己啟動的行程。
- 只推 claude/exit-web-small；不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence 記錄。記憶筆記裡推送、合併、派工的授權是給主會話的，對你不適用。
- 只用合成資料。外部查詢不得含專案名稱或使用者資訊。發現安全問題只寫在回覆，不寫進 repo。
- 做完就結束，不自己找新題目。

## 完成條件
- 一項一個 commit，每個都能單獨通過 typecheck；訊息用英文，寫不變式與錯版，不寫模型名稱；結尾兩行 `Co-Authored-By: Claude Code <noreply@anthropic.com>`、`Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。工作樹乾淨並已推送。
- 最後一則回覆以「# 瀏覽器小修 實作結果」開頭，用繁體中文寫：起始與結束 SHA、每個 commit 改了什麼、測試指令與實際輸出、錯版各自變紅的輸出、`## 根因`、同類搜尋的可重跑指令與每處判斷、`## 主張分級`（實測／讀碼／推論）、`## 反例嘗試`、`## 前例搜尋紀錄`（每行 `- 查詢：…｜領域：…`，沒查就寫理由）、`## 四問`、`## 未查`。
