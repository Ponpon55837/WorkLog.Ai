<!-- 版本標示備用：若這份 README 先於 1.8.0 上線，把下一行的註解拿掉。
> 這份說明以 1.8.0 為準。1.8.0 還沒發行時，下載頁提供的是較早的版本，部分畫面與按鈕會不同。
-->
# WorkLog.Ai

[English](README.md) | **繁體中文**

**換一個新對話，或換另一個 Agent 接手時，上次為什麼這樣改、還有什麼沒測，都查得到。**

你請 Codex 修正報表日期，改用 UTC，日光節約切換日還沒測。隔天開 Claude Code 接手，它看不到昨天的對話，不知道為什麼用 UTC，也不知道還有一個情境沒測。

WorkLog.Ai 把每次工作存成一筆紀錄：**改了什麼、為什麼這樣改、驗證了什麼、還剩什麼**。紀錄存在你的電腦，下一個 Agent 可以直接查，你也可以在 Dashboard 閱讀和修改。它不會自動收錄整段對話；每一筆都由 Agent 保存，通常是因為你開口要求。

**[下載桌面 App](#下載與安裝)**（Windows 11 x64 選 `win-x64-setup.exe`，Apple Silicon Mac 選 `mac-arm64.dmg`，Intel Mac 選 `mac-x64.dmg`） · **[快速開始](#快速開始)** · **[資料與隱私](#資料與備份)**

### 實際跑一次

我們在一個示範專案跑了這個案例。第一個對話把日期改成 UTC，並請 Agent 保存。第二個是全新的對話，只問一句：

> 上次為什麼改用 UTC？還有哪個情境沒驗證？請附上來源

Agent 查到上次的紀錄後回答（節錄原文）：

> 原本 `reportDate` 用電腦的時區換算日期，同一筆訂單在台北和倫敦的報表上會落在不同天。改用 UTC 後，結果不再受電腦時區影響。紀錄標明這是你要求的決定，且已確認。
> - 來源：工作紀錄〈報表日期改用 UTC 換算〉的「決策」欄
>
> **還沒驗證的情境：日光節約切換日**
>
> 切換日當天的報表日期還沒測過，紀錄寫明是你決定「這次先不測」，目前仍列為未結項。
> - 來源：同一筆紀錄的「決策」、「驗證缺口」和「未結項」欄

問題裡沒有提到日光節約，三次實跑都查到了。[兩段對話的完整回答與工具呼叫](docs/experiments/readme-facts/handoff.md)

這次兩邊都是 Claude Code，示範的是換一個新對話。從 Codex 換到 Claude Code 的實跑結果還沒放上。
<!-- 待補：從 Codex 換到 Claude Code 的回答與截圖。在有 Codex 的電腦上跑過後，放在這裡並改寫上一句。 -->

![示意圖：Codex 保存專案 Session，Claude Code 從同一份本機紀錄查到決策、驗證結果與未結項。](docs/images/zh-TW/agent-handoff.svg)

## 下載與安裝

建議安裝 Work Intelligence 桌面 App，不必另外安裝 Node.js。到 [GitHub Releases](https://github.com/Ponpon55837/WorkLog.Ai/releases/latest) 下載符合你電腦的檔案；安裝後顯示的名稱是 **Work Intelligence**。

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
2. **連接 Agent。** 在 App 的「Agent」分頁按「預覽變更」，核對要修改的檔案，再按「套用變更」。接著按右上角的三個點，選「測試連線」。成功後會看到「連線正常」，Agent 卡片是「已設定，待確認」。
3. **選專案。** 在 Dashboard 按「管理 → 專案」，再按「加入專案」，填專案名稱並選擇資料夾。加入後在「要不要記錄」選「記錄中」，按「開始記錄」。專案旁邊會顯示「記錄中」。Agent 不能替你做這一步。

<a id="三步驟保存第一筆-session"></a>

## 快速開始

1. **保存第一筆工作。** 在記錄中的專案開一個新的 Agent 對話。做完一件事後說：「請把這次工作存到 WorkLog.Ai，記下測過什麼、還有哪些事沒做。」
   成功後，Dashboard 的「歷程」會出現這筆工作，App 裡該 Agent 的卡片變成「已連線」。
2. **開新對話，換一個 Agent 查。** 在同一個專案開新對話，用 Codex 或 Claude Code 都可以。問：「上次為什麼這樣改？還有哪個情境沒驗證？請附上來源」
   成功後，回答會寫出原因、還沒驗證的情境，以及來源 Session 的標題或 ID。
3. **核對來源。** 在「歷程」點開那筆工作，對照「決策」和「驗證」。
   每項決策會標示是「使用者要求」還是「Agent 自主決定」；沒測的情境列在「驗證」下方的「還沒驗的」。

Agent 說專案沒有註冊，或卡片不是「已連線」時，見[設定 Agent](docs/agent-setup.md#卡片狀態)與[疑難排解](docs/troubleshooting.md)。

## 如何運作

Work Intelligence 為每個記錄中的專案保存四種紀錄。

| 紀錄 | 內容 |
| --- | --- |
| Session | 一次工作的成果、範圍、決策、驗證結果與未結項。你請 Agent 保存時寫入。 |
| Knowledge 候選 | Agent 從某筆 Session 提出的做法，並附上來源 Session。 |
| Knowledge | 已接受的候選。Agent 在之後的工作可以查到。 |
| 知識頁 | 每個專案的說明頁，例如「架構與慣例」「常見陷阱」。Agent 依已保存的 Session 改寫，每段標示來源。 |

### 下一次工作能從 Session 得到什麼？

修改檔案前，可以請 Agent 查它過去改過什麼。下次任務碰到同一個檔案時，Agent 可以回到來源 Session，查清楚哪些情況已經測過、哪些還需要確認。

![保存 Session、審查可重用的 Knowledge、按需查閱來源，再記錄後續工作是否驗證了這項做法。](docs/images/zh-TW/experience-loop.svg)

### 換另一個 Agent 時，工作怎麼接下去？

Codex 修正報表後，記下 UTC 測試已通過，日光節約時間的案例還沒測。你可以在同一個記錄中的專案開啟 Claude Code，請它透過 MCP 讀取這筆 Session，接著驗證剩下的案例並保存結果。

![Codex 保存專案 Session，Claude Code 從同一份本機紀錄查到決策、驗證結果與未結項。](docs/images/zh-TW/agent-handoff.svg)

### 做法怎麼變成 Knowledge，之後又怎麼維護？

一筆 Session 記下單次改動。若這次的做法也適用於其他工作，Agent 可以提出 Knowledge 候選，並附上來源 Session。在「知識」的「待確認」分頁核對證據後，按「接受」「修改後接受」或「拒絕」。也可以明確請 Agent 審查待確認項目。

後續 Session 改了某筆 Knowledge 適用的檔案，或回報內容已不成立時，它會標示為「可能過時」或「需要檢視」。過時檢查還沒跟上時，列表上方會說明；沒有標示不代表它仍然有效。你可以按「確認仍有效」、更新內容或封存。請 Agent 審查時，它也可以改寫出一筆新的 Knowledge 來取代，舊的那筆會封存。封存不會刪除資料，每筆 Knowledge 都保留變更紀錄。[知識操作說明](docs/user-guide.md#知識)

![候選附有來源 Session，接受後成為 Knowledge。標示為可能過時或需要檢視時，可以確認仍有效、改寫後取代或封存。](docs/images/zh-TW/knowledge-lifecycle.svg)

## 日常使用

### 可以這樣問 Agent

| 使用時機 | 可以這樣問 Agent |
| --- | --- |
| 改檔案前想了解原先的決定 | 「之前為什麼在報表格式化時轉換時間戳記？請找出當時做決定的 Session。」 |
| 又遇到相同的測試失敗 | 「以前碰過這個時區測試失敗嗎？當時試過哪個修法，結果怎麼樣？」 |
| 整理本週工作報告 | 「這週完成了哪些工作？請整理成報告並附上來源 Session。」 |
| 換另一個 Agent 接手 | 「找出 Codex 保存的報表修正紀錄，還有哪個情況沒測？」 |

### Dashboard 的頁面

| 頁面 | 用途 |
| --- | --- |
| 今天 | 查看「待處理」清單與今天完成的工作。 |
| 歷程 | 依關鍵字、專案與日期搜尋 Session，點開後可以閱讀或編輯。 |
| 未結項 | 在「歷程」的「未結項」分頁查看後續事項、回看來源 Session，並將已處理的項目標記為完成。 |
| 報告 | 依日、週、月、季、年或自訂區間，從已保存的 Session 產生報告，可下載 Markdown 或 JSON。 |
| 知識 | 在「待確認」處理決策與候選，在「條目」與「知識頁」查閱已確認的內容。 |
| 關聯 | 「脈絡」把用「接續」串起的工作排成一條線並寫出還欠什麼，「時間軸」依驗證結果顯示每天的工作，「常改的檔案」列出被最多 Session 修改的檔案。 |
| 管理 | 加入專案、設定要不要記錄。備份、匯出與匯入在「備份與還原」，語言與編輯器在「偏好設定」。 |
| 用量 | 在「管理」裡。讀取這台電腦上 Claude Code 與 Codex 的紀錄，統計 Token 與工具呼叫次數。 |
| 系統狀態 | 在「管理」裡。查看要處理的事、程式版本、資料庫與備份狀況。 |

任何頁面按 `Ctrl+K`（macOS 為 `⌘K`）開啟搜尋，可以找 Session、Knowledge、知識頁內文與功能頁面。選知識頁的結果會直接開在命中的段落。

### Dashboard 操作示範

展開想看的頁面，跟著畫面上的高亮提示操作。

<details open>
<summary>今天 · 從提醒找到待辦事項</summary>

從「待處理」選一筆，右邊會列出原因與來源，處理完可以直接標記完成。

![從待處理的提醒開啟未結項](docs/images/zh-TW/walkthroughs/overview.gif)

</details>

<details>
<summary>歷程 · 搜尋並查看 Session</summary>

在「更多篩選」輸入關鍵字，點開符合的 Session，查看完成的事、驗證結果和證據。標記為「部分驗證」的 Session 會列出尚未驗證的範圍。

![在歷程搜尋，再開啟 Session 查看驗證結果與未結項](docs/images/zh-TW/walkthroughs/history.gif)

</details>

<details>
<summary>未結項 · 回看來源並標記完成</summary>

選一筆未結項，從「從哪次工作留下」點開來源 Session。完成後續事項後，按「標記完成」。

![開啟未結項的來源 Session，並將該項目標記為完成](docs/images/zh-TW/walkthroughs/open-items.gif)

</details>

<details>
<summary>報告 · 下載 Markdown 週報</summary>

選擇「週」，再從「匯出」選單點選「下載 Markdown」。

![切換到週報並從匯出選單下載 Markdown](docs/images/zh-TW/walkthroughs/reports.gif)

</details>

<details>
<summary>知識 · 從知識頁追溯來源</summary>

切到「知識頁」選取一頁，點選段落的來源就能回到原始 Session。

![開啟知識頁，從段落引用回到來源 Session](docs/images/zh-TW/walkthroughs/knowledge.gif)

</details>

<details>
<summary>管理 · 查看記錄狀態與備份</summary>

選一個專案查看記錄狀態，再開啟「備份與還原」找到備份、匯出與匯入。

![查看專案的記錄狀態並開啟備份與還原](docs/images/zh-TW/walkthroughs/projects.gif)

</details>

<details>
<summary>用量 · 選擇範圍並掃描用量</summary>

選擇要統計的專案與日期範圍，頁面開啟時會自動掃描；改過選擇後點「重新掃描」查看這個範圍的 Token 統計。

![選擇統計期間、執行掃描並查看 Token 用量](docs/images/zh-TW/walkthroughs/usage.gif)

</details>

<details>
<summary>系統狀態 · 查看 Agent 連線</summary>

開啟「管理 → Agent 連線」，查看 Codex 和 Claude Code。

![重新整理系統狀態並找到 Agent 連線區塊](docs/images/zh-TW/walkthroughs/system-status.gif)

</details>

### App 視窗的分頁

分頁在視窗左側。每一頁的主要按鈕固定在上方工具列，不常用的操作收在工具列右邊的三個點。

| 分頁 | 用途 |
| --- | --- |
| 「狀態」 | 確認服務與資料庫是否正常。 |
| 「Agent」 | 連接 Codex 或 Claude Code。三個點裡的「復原上次變更」會把 Agent 的設定檔還原。 |
| 「設定」 | 語言、連接埠、「登入時自動啟動」「檢查更新」與「更換備份位置…」。 |
| 「資料」 | 「從備份還原」「整理資料庫…」與「檢查完整性」。 |
| 「診斷」 | 先看預覽，再按「匯出診斷資訊…」。個人路徑、授權碼與電子郵件會被遮蔽，App 不會上傳這個檔案。 |

## 資料與備份

只有你明確設為「記錄中」的專案才會被讀取與保存。Dashboard 連到只監聽 `127.0.0.1` 的本機服務。Codex 和 Claude Code 透過本機 MCP 伺服器查詢同一份 SQLite 資料庫。

![Dashboard、MCP 伺服器與 SQLite 工作紀錄都在本機。Agent host 可能把工具結果傳給遠端模型。](docs/images/zh-TW/local-privacy.svg)

Agent host 可能依自身政策將工具結果傳給遠端模型。備份與匯出檔案**沒有加密**，請留意保存位置與分享對象。[安全設計與漏洞通報](SECURITY.md) · [備份與還原](docs/user-guide.md#換電腦與還原)

| 想做的事 | 做法 |
| --- | --- |
| 立刻備份 | 在 Dashboard 到「管理 → 備份與還原」按「立即備份」。另外每天會自動備份一次，預設保留最近 3 份。 |
| 還原備份 | 在 App 視窗的「資料」分頁按「從備份還原」。App 會先備份目前的資料。目前的資料庫在雲端同步資料夾、網路或卸除式磁碟，或檔案有其他硬連結時，舊版備份不能還原到那裡；App 會提供「複製到本機資料夾後更新」，把備份還原成本機的新資料庫。 |
| 升級前資料庫不在本機磁碟 | 先把資料庫搬到本機磁碟。在雲端同步資料夾、網路磁碟、外接磁碟，或檔案有其他硬連結時，桌面 App 不會在原地更新它；但如果是 Agent 或指令先用新版打開它，會直接更新。 |
| 複製到本機後啟動失敗 | 複製出來的檔案會留下，每試一次多一份。確認不需要後自行刪除。 |
| 換新電腦 | 在新電腦還原備份。備份記錄的專案資料夾不在這台電腦上時，App 會問你它們現在在哪裡。 |
| 合併兩台電腦的紀錄 | 在一台到「備份與還原」勾選專案後匯出，另一台在同一頁的「匯入」選擇這個檔案。寫入前會先顯示預覽。工作報告留在原本的電腦。 |
| 把備份放到別的資料夾 | 在「設定」分頁按「更換備份位置…」。已有的備份留在原來的資料夾。 |

## 常見問題

<details>
<summary>工作紀錄會離開這台電腦嗎？</summary>

Work Intelligence 把紀錄存在本機的 SQLite 資料庫，服務只監聽 `127.0.0.1`。Agent host 是另一回事：它可能依自身政策，把工具結果（包含讀到的紀錄）傳給遠端模型。

</details>

<details>
<summary>Agent 可以自己開始記錄某個專案嗎？</summary>

不行。專案要由你在「管理 → 專案」設為「記錄中」才會開始記錄，Agent 不能更改這個狀態。

</details>

<details>
<summary>每段對話都會自動保存嗎？</summary>

不會。Session 由 Agent 保存，通常是因為你開口要求。設定 Agent 時也會加入保存提醒。Agent 的 hook 有啟用時，它在記錄中的專案改了檔案、這一輪結束時還沒保存，會收到一次提醒。

</details>

<details>
<summary>支援哪些 Agent？</summary>

「Agent」分頁可以設定 Codex 與 Claude Code。Claude Desktop 的 Code 分頁讀 Claude Code 的設定；一般對話要改它自己的設定檔，見[設定 Agent](docs/agent-setup.md#claude-desktop)。

</details>

<details>
<summary>有 Linux 安裝檔嗎？</summary>

沒有。發行頁面只提供 Windows 與 macOS 的安裝檔。CLI 使用者可以改用[獨立套件](docs/standalone.md)，需要 Node.js 24.24.0 以上的 24.x，或 26.15.1 以上。

</details>

遇到問題時，請看[疑難排解](docs/troubleshooting.md)。

## 給開發者與 CLI 使用者

從原始碼啟動：在專案目錄執行 `pnpm bootstrap`，完成後以 `pnpm start` 啟動本機 Dashboard。環境需求與測試指令見 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 文件

| 文件 | 什麼時候讀 |
| --- | --- |
| [使用手冊](docs/user-guide.md) | 想了解 Dashboard 每一頁與 App 每個分頁，包含[用量](docs/user-guide.md#用量)、[報告](docs/user-guide.md#報告)與[關聯](docs/user-guide.md#關聯)。 |
| [設定 Agent](docs/agent-setup.md) | Agent 卡片不是「已連線」，或想知道 App 寫入了什麼。 |
| [疑難排解](docs/troubleshooting.md) | App、連線或匯入出現錯誤。 |
| [獨立套件](docs/standalone.md) · [登入自動啟動](docs/service.md) | 用命令列執行 Work Intelligence。 |
| [架構與資料契約](docs/architecture.md) · [MCP 工具](docs/mcp-tools.md) · [REST API](docs/rest-api.md) | 要在它上面開發，或想確認 Agent 能呼叫什麼。 |
| [版本紀錄](CHANGELOG.md) · [各版說明](docs/releases/) · [專案現況](docs/status.md) | 想知道某一版改了什麼。 |
| [安全設計與漏洞通報](SECURITY.md) · [開發環境與測試](CONTRIBUTING.md) · [發行流程](docs/release.md) | 要通報漏洞或參與開發。 |

## 授權

[MIT](LICENSE)
