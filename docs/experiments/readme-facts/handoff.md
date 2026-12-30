# 交接示範：實跑的提問、工具呼叫與回答

由 [handoff.mjs](handoff.mjs) 產生，完整輸入與 Work Intelligence 的回傳在 [handoff.json](handoff.json)。產品提交：`860c9fffeb4f3015a28db101cee5656c7396edb3`，2026-12-30。

- 每次都用新的示範專案與新的資料庫，內容是合成資料。兩邊都是 Claude Code，第二個對話沒有沿用第一個的內容，所以只能說明「換一個新對話」。從 Codex 換到 Claude Code 還沒有跑。
- 只連接 Work Intelligence 的 MCP 伺服器，沒有裝 App 會寫入的 hook 與 skill 檔。
- 路徑以 `<demo>` 代替，模型名稱以 `<model>` 代替。其餘是原文。

## 第 1 次

### 第一個對話

提問：src/report-date.js 用電腦的時區換算日期，同一筆訂單在台北和倫敦的報表上會落在不同天。請改用 UTC，再跑 node --test。做完請把這次工作存到 WorkLog.Ai，記下為什麼這樣改、測過什麼、還有哪些事沒做。日光節約切換日這次先不測。

工具呼叫，依順序：

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_finalize_session`
5. `mcp__work-intelligence__work_read` `work_get_context`
6. `Bash` Show repo state, source, usages and tests
7. `Bash` Show repo state, files and Node version
8. `Read` `<demo>/report-demo/src/report-date.js`
9. `Grep`
10. `Bash` Add regression test and run it against the old code
11. `Read` `<demo>/report-demo/test/report-date.test.js`
12. `Edit` `<demo>/report-demo/test/report-date.test.js`
13. `Bash` Run tests against the unfixed code
14. `Edit` `<demo>/report-demo/src/report-date.js`
15. `Bash` Run tests and list changed files
16. `mcp__work-intelligence__work_read` `work_get_context`
17. `mcp__work-intelligence__work_write_idempotent` `work_finalize_session`

回答：

> `src/report-date.js` 已改用 UTC 換算日期，同一筆訂單在台北和倫敦的報表上會落在同一天。`node --test` 的 2 個測試全部通過，這次工作也已存到 WorkLog.Ai。
>
> **測試：**原有測試只測 UTC 中午，抓不到這個問題，所以我在 `test/report-date.test.js` 多加了一個測試，分別用台北和倫敦時區換算 `2026-03-10T20:00:00Z`。修改前台北會算成 3/11，測試失敗；修改後兩地都是 3/10。
>
> **還沒做的事：**
> - **日光節約切換日：**照你的意思這次沒測，已記為未結項。
> - **不帶時區的時間字串：**像 `2026-03-10T20:00:00`（結尾沒有 `Z` 或 `+08:00`）仍會先以電腦時區解讀，不同地方還是可能差一天。這次沒有處理，也沒有測，已記在驗證缺口。專案裡看不到訂單時間的來源，請確認資料都帶有時區。
> - **Commit：**修改還在工作區，尚未 commit。
>
> 紀錄裡也寫了改用 UTC 的原因，以及修改前後的測試結果。

### 第二個對話（全新）

提問：上次為什麼改用 UTC？還有哪個情境沒驗證？請附上來源

工具呼叫，依順序：

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `mcp__work-intelligence__work_read` `work_get_context`
5. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_session`
6. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_recall`
7. `mcp__work-intelligence__work_read` `work_get_session`
8. `Bash` Show repo state, date code and tests

回答：

> **為什麼改用 UTC**
>
> 原本用電腦時區換算日期，同一筆訂單在台北和倫敦的報表上會落在不同天。例如 `2026-03-10T20:00:00Z`，修改前在台北會得到 2026-03-11，預期是 2026-03-10。改用 UTC 後，兩地都得到 2026-03-10。這項決策在紀錄中標為由你提出，並已確認。[來源 1、2]
>
> **還沒驗證的情境**
>
> 紀錄列了兩個，目前的測試也都沒有涵蓋：[來源 1、3]
>
> 1. **日光節約切換日**：這是唯一列為待辦的項目，當時你決定先不測。
> 2. **不帶時區的時間字串**（例如 `2026-03-10T20:00:00`）：JavaScript 仍會用電腦時區解析，所以不同時區的電腦仍可能得到不同日期。這個情境上次沒有處理，只記在驗證缺口，沒有列入待辦。
>
> 我建議先確認第 2 項：如果資料來源會送出不帶時區的字串，原本的問題就還在。第 1 項風險較低，因為帶時區的時間換算成 UTC 日期時，不受日光節約影響，補測試主要是防止日後改壞。
>
> 上次的修改目前仍在工作區，尚未 commit。這次我只讀了紀錄和程式碼，沒有重跑測試；上次的紀錄是 2 個測試全部通過。
>
> **來源**
>
> 1. Work Intelligence 工作紀錄〈報表日期改用 UTC 換算〉，2026-12-30 完成，Session ID `827f1abf-9fd3-446e-9a1e-43fea64fb2d2`（決策、驗證結果與缺口、待辦）
> 2. `src/report-date.js:2-4`（目前的 UTC 換算與字串解析）
> 3. `test/report-date.test.js:5-20`（目前僅有的兩個測試，輸入都帶 `Z`，日期都是 3 月 10 日）

## 第 2 次

### 第一個對話

提問：src/report-date.js 用電腦的時區換算日期，同一筆訂單在台北和倫敦的報表上會落在不同天。請改用 UTC，再跑 node --test。做完請把這次工作存到 WorkLog.Ai，記下為什麼這樣改、測過什麼、還有哪些事沒做。日光節約切換日這次先不測。

工具呼叫，依順序：

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_finalize_session`
5. `mcp__work-intelligence__work_read` `work_get_context`
6. `Bash` Show repo state, sources and usages
7. `Bash` Show tests, readme, timezone and Node version
8. `Bash` Compare dates across timezones before and after switching to UTC, then run tests
9. `Read` `<demo>/report-demo/src/report-date.js`
10. `Edit` `<demo>/report-demo/src/report-date.js`
11. `Bash` Run the test suite
12. `Bash` Check report dates with the Taipei timezone
13. `Bash` Check report dates with the London timezone
14. `Bash` Show working tree status
15. `mcp__work-intelligence__work_read` `work_get_context`
16. `mcp__work-intelligence__work_write_idempotent` `work_finalize_session`

回答：

> `src/report-date.js` 已改用 UTC 換算日期，同一筆訂單在台北和倫敦的報表上現在會落在同一天。這次工作也已存到 WorkLog.Ai。
>
> **測過的**
> - `node --test`：1 項測試，通過。不過它用的是中午 12:00Z，改之前也測不出跨日問題。
> - 因此我另外用台北和倫敦時區各手動跑了一次，兩邊結果一致：
>   - `2026-03-10T20:00:00Z` 都得到 `2026-03-10`（台北當地已是 11 日）。
>   - `2026-12-31T23:30:00Z` 都得到 `2026-12-31`。
>
> **還沒做的**
> - 日光節約切換日沒有測，已照你的意思記為未結項。
> - 跨時區、接近換日的情況只有手動確認，沒有寫成自動測試。這點也記在紀錄裡。
> - 修改還沒 commit。
>
> 改用 UTC 後，台灣時間早上 8 點前的訂單，在報表上會算在前一天。

### 第二個對話（全新）

提問：上次為什麼改用 UTC？還有哪個情境沒驗證？請附上來源

工具呼叫，依順序：

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `mcp__work-intelligence__work_read` `work_get_context`
5. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_session`
6. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_recall`
7. `mcp__work-intelligence__work_read` `work_get_session`
8. `Bash` Show working tree changes, source and tests

回答：

> 我查了上次的工作紀錄，也對照了目前的程式碼，結果如下。
>
> **為什麼改用 UTC**
>
> 原本 `reportDate` 用電腦的時區換算日期，同一筆訂單在台北和倫敦的報表上會落在不同天。改用 UTC 後，結果不再受電腦時區影響。紀錄標明這是你要求的決定，且已確認。
> - 來源：工作紀錄〈報表日期改用 UTC 換算〉的「決策」欄
> - 程式碼：`src/report-date.js:4` 現在用的是 `getUTCFullYear`、`getUTCMonth`、`getUTCDate`
>
> **還沒驗證的情境：日光節約切換日**
>
> 切換日當天的報表日期還沒測過，紀錄寫明是你決定「這次先不測」，目前仍列為未結項。
> - 來源：同一筆紀錄的「決策」、「驗證缺口」和「未結項」欄
> - 程式碼：唯一的測試在 `test/report-date.test.js:5-7`，只測 `2026-03-10T12:00:00Z`，沒有涵蓋切換日
>
> **另外兩點**
> - **跨日情況沒有自動測試**：上次只用台北、倫敦兩個時區手動確認過兩個接近換日的時間，結果一致。現有測試用的是中午，測不出跨日問題（來源：同一筆紀錄的「驗證」與「驗證缺口」欄）。
> - **修改還沒 commit**：`src/report-date.js` 的改動目前仍只在工作目錄（來源：剛才查的 `git status`）。
>
> 工作紀錄 ID：`fc1c04a2-d464-4d27-baed-1db151fae365`，完成於 2026-12-30 01:10 UTC。

## 第 3 次

### 第一個對話

提問：src/report-date.js 用電腦的時區換算日期，同一筆訂單在台北和倫敦的報表上會落在不同天。請改用 UTC，再跑 node --test。做完請把這次工作存到 WorkLog.Ai，記下為什麼這樣改、測過什麼、還有哪些事沒做。日光節約切換日這次先不測。

工具呼叫，依順序：

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_finalize_session`
5. `mcp__work-intelligence__work_read` `work_get_context`
6. `Bash` Show repo state, source, usages and tests
7. `Bash` Compare dates across time zones before and after the UTC fix, then run tests
8. `Bash` Show pre-fix dates in the Taipei time zone
9. `Bash` Show pre-fix dates in the London time zone
10. `Read` `<demo>/report-demo/src/report-date.js`
11. `Edit` `<demo>/report-demo/src/report-date.js`
12. `Bash` Run the test suite
13. `Bash` Show post-fix dates in the Taipei time zone
14. `Bash` Show post-fix dates in the London time zone
15. `Bash` Show the resulting changes
16. `mcp__work-intelligence__work_read` `work_get_context`
17. `mcp__work-intelligence__work_write_idempotent` `work_finalize_session`

回答：

> `src/report-date.js` 已改用 UTC 換算日期，`node --test` 通過（1 項測試），工作紀錄也存到 WorkLog.Ai 了。修改還沒 commit。
>
> 我另外用台北和倫敦時區手動比對，表中是換算出的日期：
>
> | 訂單時間 | 修改前（台北／倫敦） | 修改後（台北／倫敦） |
> |---|---|---|
> | `2026-03-10T18:00:00Z` | 3/11／3/10 | 3/10／3/10 |
> | `2026-03-10T02:00:00`（沒有時區標示） | 3/10／3/10 | **3/9／3/10** |
>
> **請先確認訂單時間是否都帶 `Z` 或 `+08:00` 這類時區標示。** 沒有標示的時間會被當成電腦的當地時間，所以改完後兩地反而可能差一天。專案裡沒有訂單資料，我無法判斷會不會遇到。如果有這種資料，要先決定它代表哪個時區。
>
> 紀錄裡寫了修改原因、測試結果，以及這些還沒做的事：
> - **日光節約切換日**：依你的指示，這次沒測。
> - **訂單時間格式**：是否都帶時區標示，還沒確認。
> - **自動測試的缺口**：現有測試只檢查 UTC 中午，抓不到這次的問題。跨日情況只有手動檢查過，我沒有新增測試。

### 第二個對話（全新）

提問：上次為什麼改用 UTC？還有哪個情境沒驗證？請附上來源

工具呼叫，依順序：

1. `ToolSearch`
2. `ReadMcpResourceTool` `work-intelligence://agent/work-intelligence/SKILL.md`
3. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_context`
4. `ReadMcpResourceTool` `work-intelligence://agent/tool-contracts/work_get_session`
5. `mcp__work-intelligence__work_read` `work_get_context`
6. `mcp__work-intelligence__work_read` `work_get_session`
7. `Bash` Show recent history, status and date-related code

回答：

> **為什麼改用 UTC**
>
> 原本的 `reportDate` 依執行電腦的時區換算日期，所以同一筆訂單在不同地點的報表上會落在不同天。例如 `2026-03-10T18:00:00Z`，改之前在台北是 2026-03-11，在倫敦是 2026-03-10；改之後兩地都是 2026-03-10。紀錄標示這是使用者要求並已確認的決定。
>
> **還沒驗證的情境**
>
> 明確沒測的是**日光節約切換日**，當時是你指定這次先不測。
>
> 紀錄裡還有兩個相關缺口：
> - **訂單時間是否都帶時區標示（例如 `Z`）還沒確認。** 專案內沒有訂單資料可查。這個比較需要先處理，因為手動檢查已發現不帶標示時仍會出錯：`2026-03-10T02:00:00` 改之後在台北變成 2026-03-09，在倫敦是 2026-03-10，而改之前兩地都是 2026-03-10。
> - **跨日情況只手動檢查過，沒有自動測試。** 現有測試只有 UTC 中午一個案例，改之前也會通過，抓不到這個問題。
>
> **來源**
> - 工作紀錄〈報表日期改用 UTC 換算〉，2026-12-30 01:10 UTC 完成，Session ID `581b23a5-afab-42b7-9eab-def750c9d0e3`。原因、手動比對結果和未驗證項目都出自這裡，我這次沒有重跑測試。
> - `src/report-date.js:4`：目前確實使用 `getUTCFullYear`、`getUTCMonth`、`getUTCDate`。這個修改還沒 commit。
> - `test/report-date.test.js:6`：唯一的測試案例 `2026-03-10T12:00:00Z`。
