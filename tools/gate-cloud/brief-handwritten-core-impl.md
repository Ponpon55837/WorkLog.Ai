# 任務：修正自己寫的後端與桌面功能找到的錯（雲端）

輪次：handwritten-core-impl 第 1 輪｜產品改動：有

不變式範圍：單點（十個彼此獨立的小修正，各自一條規則；沒有共同的不變式）

共用狀態：無（不加欄位、不改資料格式）

欄位讀者：`git grep -nE "readingZone|localTimeZone|canonicalTimeZone|viewerTimeZone|tokenizeAppliesToGlob|truncateText|SELECT \*" -- packages apps` 列全。

基準：78e9411f5cd86fe752312747dc6e4c706585c9a2（GitHub 分支 claude/backend-redesign-1.8）。從它開分支 claude/handwritten-core，只推這個分支。
S/ 與 redesign/ 的檔案你讀不到，需要的都寫在這裡。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡，和這些修正無關。

第三階段前置（S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md）：不加機制。來源是獨立巡查：和常用套件跑相同隨機輸入比對後找到的錯，每一項都有反例。

## 提交（依序，每個都能單獨建置、過型別與相關測試；一項一個提交）
1. **本機時區名稱（最先做，發行前必修）**
   反例：`TZ=GMT` 時 Node 回報 `+00:00`，`TZ=EST5EDT` 回報 `EST5EDT`；packages/core/src/day-boundaries.ts 的 IANA_NAME 都不接受，migration 50 丟錯，升級取消、後端起不來。1.7.36 正常。瀏覽器在 GMT 時帶時區的查詢回 400；時區設定無效時依日期的頁面回 500。
   式子：本機時區(x) 一定被自己的檢查接受。只留一個「本機時區」函式，`+00:00`、空值、`Etc/Unknown` → `UTC`；readingZone、migration 50、packages/shared 的 localTimeZone、apps/web/src/utils/time-zone.ts 都用它。名稱檢查接受執行環境認得的無斜線名稱；`+08:00` 這類其他固定時差照舊拒絕，現有測試不改。
   驗收：系統所有時區名稱逐一開新庫、升級 1.7.36 舊庫、讀一次報告與時間軸，全部成功；`CST-8`、`UTC0` 這類無效設定也不能讓服務起不來。
2. **`**/` 的比對**：packages/core/src/applies-to.ts。`src/**/index.ts` 現在會比中 `src/myindex.ts`，`**/auth.ts` 會比中 `oauth.ts`。式子：`**/`＝零個或多個完整資料夾，前面必須是開頭或 `/`。同檔兩份 tokenize 併成一份。隨機 20,000 組和 picomatch 一致（套件只在專案外比對）。tests/storage/applies-to-glob.test.ts 的參考答案跟著規格改，逐條寫理由。
3. **檔案歷程的根目錄長度**：packages/storage/src/file-history-paths.ts。小寫後長度會變的文字（例如 `İ`）讓它多切一個字，回答「0 筆」。式子：切掉的長度＝原本根目錄（與專案名稱）的長度。
4. **程式碼區塊的結尾**：packages/storage/src/search-text.ts、handoff-parser.ts。兩處共用一個函式：記住開頭的符號與長度，結尾要同符號且至少一樣長。
5. **截斷文字切壞表情符號**：packages/storage/src/search-text.ts、packages/shared/src/index.ts、packages/desktop-core/src/backend/ring-buffer.ts。共用一個截斷函式（packages/shared 已有 truncateAtCodeUnitLimit，先看能不能直接用）。
6. **日文長音與組合記號的切詞**：search-text.ts 的 CJK_CLASS 納入 `ー`，字詞包含組合記號。1.8 本來就會重建搜尋索引，不另外升投影版本；說明為什麼現有的重建會涵蓋。
7. **日期超出可表示範圍**：packages/core/src/calendar-range.ts。`from=0000-01-01` 在東八區回 500，改回現有的 not_a_date；年報的前一期間同樣處理。
8. **改名遇到短暫鎖定**：packages/desktop-core/src/internal/atomic-file.ts 沒有重試；packages/storage/src/rename-retry.ts、packages/agent-setup/src/files.ts、packages/desktop-core/src/runtime/bundled-install.ts 已各有一份。合成一份放 packages/shared，其他改名處一起用，總程式碼要變少。
9. **TOML 的合法跳脫鍵**：packages/agent-setup/src/toml.ts 的 parseTomlKeyPath。單一鍵改用已有的 smol-toml 解析。
10. **Windows 提醒命令的路徑**：packages/agent-setup/src/commands.ts。路徑含特殊字元時命令啟動不了；PowerShell 改用單引號字串，單引號寫兩次，解析端一起改。已安裝的舊命令仍要認得，能移除、能更新。

## 完成條件
- 每一項先在基準看到紅，再修；每一項至少一個錯版變紅。
- 測試不依賴網路，隨機比對縮到幾秒內；和套件的完整比對結果貼進回報。
- `pnpm test:work` 有變的案例列表回報，不改帳本、上限與基準檔。
- `pnpm build`、`typecheck`、`lint`、`format:check`、`node scripts/check-unused-exports.mjs` 都是 0；core、storage、server、mcp、agent-setup、desktop-core 整套通過；Node 24.24.0 跑新測試。
- docs/releases/1.8.0-notes.md 與 CHANGELOG 補使用者看得到的幾項（1、2、3、6），中英文，不用敬語與行話。第 1、3 項是 1.8 開發期間造成的，不寫成已發行版本的錯。

## 四個自查問題（逐題回答，附檔案與行號、指令與命中處、式子、改了哪個測試）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md 的內容（重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、不動測試求過關）。主會話依據：S/redesign/cloud/rep-handwritten-core.md、S/redesign/ruling-handwritten.md、S/redesign/research-p2-prestart-inventory.md、S/wi-q/p3-reminder-upgrade-1225.out。
先讀工作樹的 `.claude/skills/worklog-backend`、`worklog-code-layout`。

## 資源與固定規則
- 資源：可跑測試：從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，整套放背景。
- 只推 claude/handwritten-core；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。被拒的操作不繞過，回報即可。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。
- 提交訊息英文，寫根因、式子、成本，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 自製功能修正 後端 實作回報」：起訖 SHA 與每個提交；修前紅；錯版表；讀者表；字數；改過的既有期望值與理由；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
