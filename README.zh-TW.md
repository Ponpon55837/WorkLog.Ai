<!-- 版本標示備用：若這份 README 先於 1.8.0 上線，把下一行的註解拿掉。
> 這份說明以 1.8.0 為準。1.8.0 還沒發行時，下載頁提供的是較早的版本，部分畫面與按鈕會不同。
-->
# WorkLog.Ai

[English](README.md) | **繁體中文**

**換一個新對話，或換另一個 Agent 接手時，上次為什麼這樣改、還有什麼沒測，都查得到。**

你請 Codex 修正報表日期，改用 UTC，日光節約切換日還沒測。隔天開 Claude Code 接手，它看不到昨天的對話，不知道為什麼用 UTC，也不知道還有一個情境沒測。

WorkLog.Ai 是這個專案的名稱，安裝後的桌面 App 叫 Work Intelligence。WorkLog.Ai 把每次工作存成一筆紀錄：**改了什麼、為什麼這樣改、驗證了什麼、還剩什麼**。紀錄存在你的電腦，下一個 Agent 可以直接查，你也可以在 Dashboard 閱讀和修改。它不會自動收錄整段對話；每一筆都由 Agent 保存，通常是因為你開口要求。

**[下載桌面 App](#下載與安裝)** · **[快速開始](#快速開始)**

### 實際跑一次

我們在一個示範專案跑了這個案例。第一個對話把日期改成 UTC，並請 Agent 保存。第二個是全新的對話，只問一句：

> 上次為什麼改用 UTC？還有哪個情境沒驗證？請附上來源

第二個對話先查到上一筆工作，再對照目前的程式碼和測試。下面節錄它從工作紀錄找回的決策與驗證缺口。

> 原本 `reportDate` 用電腦的時區換算日期，同一筆訂單在台北和倫敦的報表上會落在不同天。改用 UTC 後，結果不再受電腦時區影響。紀錄標明這是你要求的決定，且已確認。
> - 來源：工作紀錄〈報表日期改用 UTC 換算〉的「決策」欄
>
> **還沒驗證的情境：日光節約切換日**
>
> 切換日當天的報表日期還沒測過，紀錄寫明是你決定「這次先不測」，目前仍列為未結項。
> - 來源：同一筆紀錄的「決策」、「驗證缺口」和「未結項」欄

問題裡沒有提到日光節約，三次實跑都查到了。「驗證缺口」記的是那次完成當時還沒驗的，「未結項」是到現在還沒結案的。[兩段對話的完整回答與工具呼叫](docs/experiments/readme-facts/handoff.md)

這次兩邊都是 Claude Code，示範的是換一個新對話；從 Codex 換到 Claude Code 還沒有實跑過。
<!-- 待補：從 Codex 換到 Claude Code 的回答與截圖。在有 Codex 的電腦上跑過後，放在這裡並改寫上一句。 -->

![示意圖：Codex 保存專案 Session，Claude Code 從同一份本機紀錄查到決策、驗證結果與未結項。](docs/images/zh-TW/agent-handoff.svg)

## 下載與安裝

建議安裝桌面 App：設定 Agent、檢查更新和還原都在 App 裡操作，也不必另外安裝 Node.js。到 [GitHub Releases](https://github.com/Ponpon55837/WorkLog.Ai/releases/latest) 下載符合你電腦的檔案。

| 你的電腦 | 檔名結尾 |
| --- | --- |
| Windows 11（x64） | `win-x64-setup.exe` |
| Apple Silicon Mac | `mac-arm64.dmg` |
| Intel Mac | `mac-x64.dmg` |

沒有 Linux 桌面安裝檔，Linux 使用者見[給開發者與 CLI 使用者](#給開發者與-cli-使用者)。

安裝前先知道：

- **安裝檔沒有發行者簽章。** Windows SmartScreen 或 macOS Gatekeeper 可能會顯示提示。先用同一個發行頁面的 `SHA256SUMS.txt` 核對檔案，[核對與放行步驟](docs/user-guide.md#桌面-app-檢查更新)在使用手冊。
- **紀錄存在這台電腦**，WorkLog.Ai 不會上傳。Codex 或 Claude Code 讀到的內容，可能依它們自己的政策送往遠端模型。
- **備份與匯出檔沒有加密**，請留意存放位置。

### 安裝後設定一次

1. **開始使用。** 開啟 App，按「使用預設設定開始」。找到既有資料庫時，也可以選「沿用這份資料」。成功後 App 會顯示「已可以開始使用。Dashboard 已開啟。」
2. **加入專案並開始記錄。** 在 Dashboard 按「管理 → 專案」，再按「加入專案」，填專案名稱並選擇資料夾。加入後在「要不要記錄」選「記錄中」，按「開始記錄」。專案旁邊會顯示「記錄中」。Agent 不能替你做這一步。
3. **連接 Agent。** 在 App 的「Agent」分頁按「預覽變更」，核對要修改的檔案，再按「套用變更」。接著按右上角的三個點，選「測試連線」，成功時會看到「連線正常」。「測試連線」成功代表 Work Intelligence 的工具伺服器能啟動並回應。卡片會先顯示「已設定，待確認」。重新開啟 Agent，在剛才的專案請它使用一次 Work Intelligence 工具，卡片就會變成「已連線」。

<a id="三步驟保存第一筆-session"></a>

## 快速開始

1. **保存第一筆工作。** 在記錄中的專案開一個新的 Agent 對話。做完一件事後說：「請把這次工作存到 Work Intelligence，記下改了什麼、為什麼這樣改、測過什麼，以及還沒驗證或還沒做完的事。」
   成功後，Dashboard 的「歷程」會出現剛保存的這筆工作。
2. **開新對話查，也可以換一個 Agent。** 在同一個專案開新對話，用 Codex 或 Claude Code 都可以。說：「請查 Work Intelligence，找出上一筆工作的決策和驗證結果，附上來源紀錄。若有沒驗證的地方，請列出來。紀錄沒寫的部分，請明說。」
   成功後，回答會附上來源 Session 的標題或 ID。
3. **核對來源。** 到「歷程」打開來源，核對回答是否符合當時保存的內容。若紀錄沒有寫原因，Agent 應該說明查不到；若有列出未驗證項目，回答應該能指出是哪一項。
   每項決策會標示是「使用者要求」還是「Agent 自主決定」；沒測的情境列在「驗證」下方的「還沒驗的」。

Agent 說專案沒有註冊，或卡片不是「已連線」時，見[設定 Agent](docs/agent-setup.md#卡片狀態)與[疑難排解](docs/troubleshooting.md)。

## 日常使用

| 你遇到的情況 | 可以這樣問 Agent |
| --- | --- |
| 過了兩個月回來改同一個檔案，想不起當時為什麼這樣寫 | 「上次為什麼改用 UTC？請找出當時做決定的 Session。」 |
| 同一個測試又失敗了，記得以前修過 | 「以前碰過這個時區測試失敗嗎？當時試過哪個修法，結果怎麼樣？」 |
| 上一個 Agent 做到一半，換另一個接手 | 「找出上次修正報表日期的紀錄，還有哪個情境沒測？」 |
| 週五要寫週報，想不起這週做了什麼 | 「這週完成了哪些工作？請整理成報告並附上來源 Session。」 |

也可以自己在 Dashboard 查：任何頁面按 `Ctrl+K`（macOS 為 `⌘K`）搜尋，或在「報告」產生日、週、月、季、年與自訂期間的報告。

### Session、Knowledge 與知識頁

- **Session** 是一次工作的紀錄：成果、範圍、決策、驗證結果與未結項。例如「報表日期改用 UTC 換算」。
- **Knowledge** 是從 Session 整理出來、之後也適用的做法，例如「報表日期一律以 UTC 換算」。Agent 提出候選並附上來源 Session，由你在「知識 → 待確認」按「接受」「修改後接受」或「拒絕」，也可以請 Agent 審查。
- **知識頁** 是每個專案的說明頁，例如架構與慣例。Agent 依已保存的 Session 改寫，每段標示來源。

後續工作改到某筆 Knowledge 適用的檔案時，它會標示為「可能過時」。是否真的過時，由你或你請來審查的 Agent 決定；沒有標示不代表它仍然有效。

操作示範（動圖）：[今天](docs/images/zh-TW/walkthroughs/overview.gif) · [歷程](docs/images/zh-TW/walkthroughs/history.gif) · [未結項](docs/images/zh-TW/walkthroughs/open-items.gif) · [報告](docs/images/zh-TW/walkthroughs/reports.gif) · [知識](docs/images/zh-TW/walkthroughs/knowledge.gif) · [管理](docs/images/zh-TW/walkthroughs/projects.gif) · [用量](docs/images/zh-TW/walkthroughs/usage.gif) · [系統狀態](docs/images/zh-TW/walkthroughs/system-status.gif)

## 適不適合你

| 你的情況 | 建議 |
| --- | --- |
| 已經有 Git 加 AGENTS.md 或 CLAUDE.md | 只要幾條固定規則，或提交說明已寫清楚原因與測試，用它們就夠了。想依日期、檔案或驗證結果查以前的工作，再加上 WorkLog.Ai；規則仍留在原本的檔案。 |
| 想自動保存完整對話 | 不適合。Agent 沒有保存，就沒有那一筆；提醒只會提醒，不會代為保存。 |
| 在 Codex 與 Claude Code 之間切換 | 適合。兩邊讀寫這台電腦上的同一份紀錄。目前只支援這兩種 Agent。 |
| 要多人即時共用或跨裝置同步 | 不適合。服務只在這台電腦上提供，兩台電腦之間要用匯出和匯入。 |
| 想管理知識筆記 | 用 Obsidian、Notion 這類工具，什麼內容都能記。WorkLog.Ai 只記專案工作；Session 可以複製成 Markdown，再自己貼過去，不會自動同步。 |

### 和同類專案差在哪

- 一筆工作的結果、決策、變更檔案、提交、驗證和未結項放在同一筆 Session。
- 由 Agent 明確保存，不擷取對話，也不需要模型金鑰。
- 未結項有自己的清單，可以回看來源工作，再標記完成。
- 可以產生日到年的工作報告；Windows 11（x64）和 macOS 有桌面 App。

查過的 18 個專案裡，最接近的是這兩個：

- **[Memorix](https://github.com/AVIDS2/memorix)** 也記下任務的決策與驗證、連到 Git 提交，並在程式碼改動後標示可疑的內容。它支援 21 種工具，能自動擷取，也有選用的多機同步。它把任務紀錄、記憶和提交記憶分開放；日到年的工作報告和桌面安裝檔，這次沒有查到。
- **[Loom](https://github.com/ClickHouse/loom)** 的工作階段摘要也有決策、驗證、檔案和下一步，記憶會跟著函式搬移，團隊可以共用。它的摘要跟著一條工作線改寫並保留舊版，我們每次工作另存一筆。

另外 16 個：本機記憶有 Basic Memory、MemPalace；自動擷取有 claude-mem、ai-memory；Agent 內建的記憶有 Claude Code、Codex；任務與交接有 beads、Storybloq、Backlog.md；對話檢視有 agentsview、Omnilogue；記憶函式庫有 mem0、Graphiti；決策與來由有 Entire CLI、cogit、Selvedge。

內容取自各專案的官方儲存庫，查證日期是 2026-12-30，沒有安裝或執行它們。「沒有查到」不表示它沒有這項功能。逐格對照見[同類專案的事實對照](docs/experiments/readme-facts/peers.md)。

<a id="資料與備份"></a>

## 資料、隱私與備份

- **只記錄你選的專案。** 專案由你設為「記錄中」才會被讀取與保存，Agent 不能更改這個狀態。開啟「管理 → 用量」時，App 會另外讀取本機 Claude Code 與 Codex 的紀錄檔，統計工具呼叫與 Token 用量。它會快取部分統計資料，不保存對話文字。
- **資料在本機。** 紀錄存在這台電腦的 SQLite 資料庫，服務只監聽 `127.0.0.1`。App 只有在你按「檢查更新」時才會連線到 GitHub。
- **Agent 另有政策。** Codex 或 Claude Code 讀到的紀錄，可能依它們自己的政策送往遠端模型。
- **沒有加密。** 資料庫、備份與匯出檔都沒有加密。

| 想做的事 | 做法 |
| --- | --- |
| 備份 | 本機服務執行時，每天最多自動備份一次，預設保留最近 3 份。需要立刻備份時，請按「立即備份」。按鈕在 Dashboard 的「管理 → 備份與還原」。 |
| 還原 | 在 App 的「資料」分頁按「從備份還原」。**它會取代目前的整份資料庫。** App 會先備份目前的資料；資料庫讀不出來，或旁邊有寫到一半的變更時，改成把原檔改名保留。細節見[中斷，或原資料庫讀不出來](docs/user-guide.md#4-中斷或原資料庫讀不出來)。 |
| 換到新電腦，而且新電腦還沒有要保留的紀錄 | 在舊電腦的「備份與還原」按「匯出整個資料庫」，在新電腦的 App 從這個檔案還原。專案資料夾位置不同時，App 會問你它們現在在哪裡。 |
| 兩台電腦都有要保留的紀錄 | 在一台的「備份與還原」勾選專案後匯出，到另一台的同一頁匯入。寫入前會先顯示預覽。兩邊改過同一筆、分不出先後時，可以逐筆或整批選要留哪一邊。工作報告留在原本的電腦。 |

[備份與還原的完整說明](docs/user-guide.md#備份與還原) · [安全設計與漏洞通報](SECURITY.md)

## 升級到 1.8

<!-- 待最後版本重測：這一節標 ＊ 的數字量自 cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb（2026-12-26），發行前要用最後版本重跑 compare.mjs 再更新。清單：
  1. 第一次啟動 2.3／7.3 秒
  2. 搜尋索引 34 秒／約 3 分鐘
  3. 資料庫大小 91 → 153 MB、385 → 611 MB
  速度的數字只放在量測說明，同一次重跑一起更新。
  「兩個版本的工具實際回傳結果」量自 860c9fffeb4f3015a28db101cee5656c7396edb3（2026-12-30），也要用最後版本重跑 answers.mjs。
-->

**升級前**，先確認資料庫在本機磁碟，不在雲端同步資料夾、網路磁碟或外接磁碟。**升級時**，App 的「狀態」分頁會顯示「資料庫需要更新」，按「先備份再更新資料庫」。**升級後**，把原本開著的 Agent 對話關掉再重新開啟。

| 升級時會遇到什麼 | 5,010 筆 Session | 20,020 筆 Session |
| --- | --- | --- |
| 第一次啟動要等 | 約 2.3 秒＊ | 約 7.3 秒＊ |
| 搜尋索引在背景重建，這段時間搜尋沒有結果 | 約 34 秒＊ | 約 3 分鐘＊ |
| 資料庫檔案變大 | 91 → 153 MB＊ | 385 → 611 MB＊ |

另外會留一份升級前的備份。

### 兩個版本的工具實際回傳結果

同一份合成資料，問 1.7.36 和 1.8.0 發行前的開發版本同樣的問題：

| 查什麼 | 1.7.36 | 1.8.0 |
| --- | --- | --- |
| 搜尋「日光節約」。這個詞只寫在一筆工作的未驗證範圍 | 0 筆 | 找到「修正報表日期」，命中欄位是未驗證範圍（`verificationGaps`） |
| 查 `src/oauth.ts` 適用的規則。唯一的規則只適用 `**/auth.ts` | 回傳那條規則 | 沒有適用的規則 |
| 列出待確認的候選，共 230 筆 | 列出 200 筆，沒有說還有更多 | 列出 230 筆，並回報總數 230 |
| 讀一個改了 60 版的知識頁的版本紀錄 | 最早讀到第 11 版 | 讀到第 1 版 |
| 重送一份已經作廢的證據 | 回答已附加，那份證據仍是作廢 | 回答這份證據已作廢 |

＊ 發行前的數字，會用最後版本重測。數字來自一台 4 CPU 的 Linux 雲端機器和合成資料，沒有量 Windows、macOS 或桌面 App。

速度有快有慢，見[全部 25 項、量測方法與限制](docs/experiments/readme-facts/README.md)。

## 給開發者與 CLI 使用者

一般使用請用桌面 App，以下給開發者與沒有安裝檔的系統（例如 Linux）。

從原始碼啟動：在專案目錄執行 `pnpm bootstrap`，完成後執行 `pnpm start`。需要 Node.js 24.24.0 以上的 24.x，或 26.15.1 以上；環境需求與測試指令見 [CONTRIBUTING.md](CONTRIBUTING.md)。不想自己編譯時，可以用[獨立套件](docs/standalone.md)。

## 文件

| 想做的事 | 文件 |
| --- | --- |
| 了解每一頁怎麼用 | [使用手冊](docs/user-guide.md) |
| 設定 Agent、處理錯誤 | [設定 Agent](docs/agent-setup.md) · [疑難排解](docs/troubleshooting.md) |
| 比較同類專案、看量測方法 | [同類專案的事實對照](docs/experiments/readme-facts/peers.md) · [量測說明](docs/experiments/readme-facts/README.md) · [這份 README 的依據](docs/experiments/readme-facts/readme-evidence.md) |
| 看某一版改了什麼 | [版本紀錄](CHANGELOG.md) · [各版說明](docs/releases/) · [專案現況](docs/status.md) |
| 用命令列執行或在它上面開發 | [獨立套件](docs/standalone.md) · [登入自動啟動](docs/service.md) · [架構](docs/architecture.md) · [MCP 工具](docs/mcp-tools.md) · [REST API](docs/rest-api.md) · [發行流程](docs/release.md) |

授權：[MIT](LICENSE)
