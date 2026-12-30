<!-- 初稿。連結以這個資料夾為準；搬到專案根目錄時要改。截圖位置以「截圖：」標出。依據見 claims.md。 -->

# WorkLog.Ai

[English](draft.en.md) | **繁體中文**

WorkLog.Ai 把 Codex 和 Claude Code 做過的工作存在你的電腦裡：改了什麼、為什麼這樣改、驗證了什麼、還剩什麼。下次要改同一個地方，或換另一個 Agent 接手時，可以直接查。

## 它解決什麼問題

| 你遇到的情況 | 可以怎麼查 |
| --- | --- |
| 過了兩個月回來改同一個檔案，想不起當時為什麼這樣寫 | 查這個檔案的歷史，找到做決定的那筆工作 |
| 同一個測試又失敗了，記得以前修過 | 用錯誤訊息搜尋以前的工作，看當時試過什麼、結果如何 |
| 上一個 Agent 做到一半，換另一個接手 | 讀上一筆工作還沒驗證的範圍和未結項 |
| 週五要寫週報，想不起這週做了什麼 | 用已保存的工作產生週報，每一項都能點回來源 |

它不會自己記錄對話。每一筆工作都由 Agent 保存，通常是因為你開口要求。

## 怎麼開始

建議安裝 Work Intelligence 桌面 App。它支援 Windows 11（x64）與 macOS，可以從 [GitHub Releases](https://github.com/Ponpon55837/WorkLog.Ai/releases/latest) 下載，不必另外安裝 Node.js。

> 截圖：App 第一次開啟的設定畫面

1. **選專案。** 開啟 App，按「使用預設設定開始」。Dashboard 開啟後，到「管理 → 專案」按「加入專案」選擇資料夾，再把「要不要記錄」設為「記錄中」。
2. **連接 Agent。** 在 App 的「Agent」分頁選 Codex 或 Claude Code，按「預覽變更」，核對後按「套用變更」，再按「測試連線」。然後在這個專案開一個新的 Agent 對話。
3. **保存第一筆工作。** 做完一件事後告訴 Agent：「請把這次工作存到 WorkLog.Ai，記下測過什麼、還有哪些事沒做。」

到 Dashboard 的「歷程」就能看到這筆工作的成果、決策、驗證結果和未結項。

> 截圖：「歷程」裡的第一筆工作

> **給開發者**：也可以從原始碼啟動。在專案目錄執行 `pnpm bootstrap`，完成後執行 `pnpm start`。

## 記了什麼、怎麼查

| 紀錄 | 內容 |
| --- | --- |
| Session | 一次工作的成果、範圍、決策、驗證結果與未結項 |
| Knowledge | 從 Session 整理出來、經過接受的做法。Agent 在之後的工作可以查到 |
| 知識頁 | 每個專案的說明頁，每段標示來源 Session |

你可以直接問 Agent，例如「之前為什麼在報表格式化時轉換時間戳記？」也可以在 Dashboard 按 `Ctrl+K`（macOS 為 `⌘K`）搜尋。

後續工作改到某筆 Knowledge 適用的檔案時，它會標示為「可能過時」。是否真的過時，由你或你請來審查的 Agent 決定。

> 截圖：一筆 Session 的內容

## 1.8.0 改好的事

下表的每一列，都是把同一份合成資料交給 1.7.36 和 1.8.0 發行前的開發版本，問同樣的問題，記下兩邊的實際回答。

| 情況 | 1.7.36 | 1.8.0 |
| --- | --- | --- |
| 接手的 Agent 搜尋「日光節約」，這個詞只寫在上一筆工作「還沒驗證」的說明裡 | 找不到 | 找到那筆工作，並指出是寫在還沒驗證的範圍 |
| 改 `src/oauth.ts` 前查適用的規則，專案裡只有一條給 `auth.ts` 的規則 | 把 `auth.ts` 的規則當成適用 | 回答沒有適用的規則 |
| 在報告裡用檔名篩選來源證據，那個檔案是該筆工作的第 5 個變更檔 | 0 筆 | 找到那個檔案 |
| 一條規則改寫過兩次，你又把第一版還原。Agent 問重試上限是幾次 | 第一版的 5 次和第三版的 3 次都說有效 | 只回第三版的 3 次 |
| 一個知識頁改了 60 版，你想看最早的那版 | 清單只到第 11 版 | 可以一路讀到第 1 版 |
| 問兩個檔案有沒有關聯，關聯在專案最早的一筆工作裡，後面還有 50 筆 | 回答沒有 | 回答有 |
| 有 230 筆候選等你確認 | 列出 200 筆，沒有說還有更多 | 列出 230 筆，並顯示總數 |
| Agent 重送一份已經作廢的證據 | 回答已附加，實際上仍是作廢 | 回答這份證據已作廢 |

## 性能

1.8.0 有些地方變快，有些變慢，多數操作在畫面上感覺不出差別。下表是 7 次的中位數，單位是毫秒，左邊是 1.7.36，右邊是 1.8.0 發行前的開發版本。「小」是 5,010 筆 Session，「中」是 20,020 筆。

| 操作 | 小 | 中 | 結果 |
| --- | --- | --- | --- |
| 平常啟動 | 397 → 535 | 411 → 550 | 變慢，約 0.14 秒 |
| 開啟總覽，全部資料到齊 | 912 → 937 | 3008 → 3108 | 差不多。資料多時兩版都要約 3 秒 |
| 點開一筆工作 | 63 → 70 | 77 → 99 | 變慢，感覺不出來 |
| 翻到歷程下一頁 | 37 → 71 | 89 → 74 | 小型變慢、中型變快，感覺不出來 |
| Ctrl+K 搜尋 | 303 → 315 | 583 → 641 | 差不多 |
| 歷程搜尋常見字 | 92 → 97 | 364 → 437 | 中型變慢 20%，感覺不出來 |
| 歷程第 40 頁（伺服器時間） | 45 → 6 | 107 → 8 | 變快，但感覺不出來 |
| 檔案熱點（伺服器時間） | 34 → 16 | 162 → 40 | 變快 |
| 月時間軸（伺服器時間） | 4 → 11 | 10 → 22 | 變慢，感覺不出來 |
| Agent 開工取得脈絡 | 130 → 82 | 905 → 967 | 小型變快、中型差不多 |
| Agent 查常改檔案的歷史 | 13 → 13 | 43 → 22 | 中型變快，感覺不出來 |
| Agent 讀一筆工作 | 7 → 9 | 6 → 10 | 變慢，感覺不出來 |
| Agent 保存一筆工作 | 65 → 54 | 858 → 862 | 小型變快、中型差不多 |

升級後第一次啟動比較久：小型約 2.3 秒，中型約 7.3 秒。之後搜尋索引在背景重建，小型約 34 秒，中型約 3 分鐘；這段時間搜尋沒有結果。資料庫檔案也會變大，小型從 91 MB 到 153 MB，中型從 385 MB 到 611 MB，另外會留一份升級前的備份。

這些數字來自一台 4 CPU 的 Linux 雲端機器和合成資料，沒有量 Windows、macOS 或桌面 App，你的電腦會不同。

> **給開發者**：完整表格、量測方法和限制在[量測說明](README.md)。在專案目錄執行以下命令可以重跑小型資料，`../old` 是已安裝並建置好的 1.7.36。

```sh
measure() { node docs/experiments/readme-facts/compare.mjs --old=../old --work=../run --tier=S "$@"; }
measure --stage=fixture
for stage in start agent http screen; do measure --stage=$stage --runs=7; done
node docs/experiments/readme-facts/report.mjs --work=../run --tier=S
```

## 和同類專案比較

WorkLog.Ai 是給人和 Agent 一起看的工作紀錄：Agent 保存做過的工作，你在 Dashboard 查看和修改，下一個 Agent 從同一份紀錄接手。

- 一筆工作放在一起：結果、決策、變更檔案、提交、驗證和未結項都在同一筆 Session。
- 報告可以選日、週、月、季、年或自訂期間，從已保存的工作產生。
- 未結項有自己的清單，可以逐筆回看來源工作，再標記完成。
- 兩台電腦各自用新規則取代同一條舊規則時，匯入後兩條都保留，由你決定留下哪些。其他資料預設以較新的為準，寫入前先給你看預覽。
- Windows 11（x64）和 macOS 有桌面 App。

[Memorix](https://github.com/AVIDS2/memorix) 和我們很接近：它也記下任務的決策與驗證、連到 Git 提交，並在程式碼改動後標示可疑的內容。它支援 21 種工具，能自動擷取，也有選用的多機同步。WorkLog.Ai 只支援 Codex 和 Claude Code，不擷取對話，要由 Agent 明確保存。Memorix 把任務紀錄、記憶和提交記憶分開放，我們放在同一筆；日到年的工作報告和桌面安裝檔，這次在 Memorix 沒有查到。[Loom](https://github.com/ClickHouse/loom) 也很接近：它的工作階段摘要有決策、驗證、檔案和下一步，記憶還會跟著函式搬移。

下表每一類列一到三個代表，不是排名。內容取自各專案的官方儲存庫或文件，查證日期是 2026-12-30。「沒有查到」表示這次讀的檔案裡沒有，不表示它沒有這項功能。

| 類別與代表 | 保存什麼 | 怎麼寫入 | 內容舊了或矛盾時 |
| --- | --- | --- | --- |
| 本機記憶：[Memorix](https://github.com/AVIDS2/memorix)、[Basic Memory](https://github.com/basicmachines-co/basic-memory)、[MemPalace](https://github.com/MemPalace/mempalace) | 記憶、任務紀錄與 Git 提交（Memorix），Markdown 筆記（Basic Memory），對話原文（MemPalace） | 三者都能由 Agent 寫入，也都有掛鉤可以自動保存 | Memorix 在引用的程式碼改了時標示可疑。Basic Memory 有整理用的技能，MemPalace 可以把事實標為已結束 |
| 自動擷取：[claude-mem](https://github.com/thedotmack/claude-mem)、[ai-memory](https://github.com/akitaonrails/ai-memory) | 從 Agent 的動作整理出的筆記；ai-memory 另有交接 | 掛鉤自動記錄。claude-mem 由另一個 Agent 整理，ai-memory 預設不用模型 | claude-mem：沒有查到。ai-memory：記憶隨時間淡出，並標出可能的矛盾 |
| Agent 內建：[Claude Code](https://code.claude.com/docs/en/memory)、[Codex](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/memories/README.md) | Claude Code：CLAUDE.md 的規則與自動記憶。Codex：從以前對話整理出的記憶 | Claude Code：人寫規則，Claude 寫自動記憶。Codex：開啟後由模型在背景整理 | Claude Code：可能任選其一，有指令可以檢查。Codex：由模型在整理時處理 |
| 任務與交接：[beads](https://github.com/gastownhall/beads)、[Storybloq](https://github.com/Storybloq/storybloq)、[Backlog.md](https://github.com/MrLesk/Backlog.md) | 任務與相依關係；Storybloq 另有交接與經驗，Backlog.md 另有決策與文件 | Agent 或人用指令建立；Storybloq 也能由 Agent 經 MCP 寫入 | 都能標示被哪一筆取代：beads 的任務、Storybloq 的經驗、Backlog.md 的決策 |
| 對話檢視：[agentsview](https://github.com/kenn-io/agentsview)、[Omnilogue](https://github.com/jhlee0409/omnilogue) | 不另外寫紀錄；讀取 Agent 已經存在電腦上的對話 | 自動讀取對話檔 | agentsview：抽取出的知識可以核准或封存（實驗功能）。Omnilogue：沒有查到 |
| 記憶函式庫：[mem0](https://github.com/mem0ai/mem0)、[Graphiti](https://github.com/getzep/graphiti) | mem0：從訊息抽取出的記憶。Graphiti：有時間的事實與關係 | 你的程式呼叫，由模型抽取 | mem0：只新增、不覆寫，可設到期日。Graphiti：舊的事實標為失效，不刪除 |
| 決策與來由：[Entire CLI](https://github.com/entireio/cli)、[cogit](https://github.com/erensrtky/cogit)、[Selvedge](https://github.com/masondelan/selvedge) | 提交背後的對話（Entire CLI），或決策、理由與否決的選項（cogit、Selvedge） | Entire CLI 與 cogit 自動記錄。Selvedge 由你或 Agent 明確保存 | cogit 的決策文件可以標為已被取代，Selvedge 列出該重新檢視的決策。Entire CLI：沒有查到 |
| 連到程式碼：[Loom](https://github.com/ClickHouse/loom) | 連到函式與檔案的記憶，以及工作階段摘要 | Agent 保存記憶。外掛在對話壓縮前與結束時自動存摘要 | 函式或檔案改了就標示，並指出是哪個提交 |
| WorkLog.Ai | 一筆工作：結果、決策、變更檔案、提交、驗證與未結項；另有可重複使用的 Knowledge | Agent 依你的要求保存；你也可以在 Dashboard 編輯 | Knowledge 適用的檔案後來改了，就標示可能過時，由你或 Agent 審查 |

安裝方式各不相同，有幾個要先裝 Node.js 或 Python；WorkLog.Ai 建議用桌面 App，不必另外裝執行環境，但沒有 Linux 桌面安裝檔，安裝檔也沒有發行者簽章。

每個專案的安裝方式、授權、資料位置、金鑰、支援的 Agent、匯出和畫面在[完整的事實表](peers.md)，全部名單和選法在[盤點](peers-inventory.md)。

### 什麼情況選別的比較合適

- 主要用 Codex 和 Claude Code 以外的 Agent：選別的工具，例如 Memorix、claude-mem 或 ai-memory。WorkLog.Ai 目前只支援 Codex 和 Claude Code。
- 常換用很多種 Agent，或想自動擷取，又想把記憶留在本機：Memorix。想把筆記留成自己能編輯的檔案，或要跨裝置使用：Basic Memory。想找回一字不差的對話：MemPalace。
- 不想每次提醒 Agent 保存：claude-mem 或 ai-memory。兩者都會自動記錄，支援的 Agent 也比較多；ai-memory 還能讓團隊共用。
- 只用 Claude Code 或只用 Codex，需要的是規則和少量偏好：它們內建的記憶。不必另外安裝；Codex 的要先開啟。
- 要先安排任務，再讓 Agent 動手：beads 適合多個 Agent 分工處理有先後相依的長任務，Storybloq 有從計畫、審查到交接的流程，Backlog.md 有看板和驗收條件。
- 只想找回以前的對話，不想改變工作方式：agentsview 或 Omnilogue。兩者直接讀現有的對話檔；agentsview 也統計用量和費用。
- 正在開發自己的 Agent 或應用：mem0 或 Graphiti。兩者可以嵌入你的程式；需要查某個時間點的事實時選 Graphiti。
- 想從提交或一行程式碼找回當時的理由：Entire CLI 保存整段對話，cogit 自動記下決策和否決的選項。只想明確保存決策，並寫明何時重新檢視：Selvedge。
- 程式碼常重構，希望記憶跟著函式搬移，或要讓團隊共用：Loom。
- 用 Codex 或 Claude Code，想在自己的電腦查做過什麼、為什麼、驗證過沒有、還剩什麼：WorkLog.Ai。

### 已經在用筆記、議題或 Git

下面這些不是同類專案，但也有人用它們記錄 Agent 的工作，或讓 Agent 直接讀寫。「多了什麼」和「少了什麼」是和 WorkLog.Ai 相比的判斷；用範本或外掛可以補上一部分。

| 工具 | 多了什麼 | 少了什麼 | 什麼時候用它就夠了 | 怎麼搭配 |
| --- | --- | --- | --- | --- |
| 筆記：[Obsidian](https://github.com/obsidianmd/obsidian-skills)、[Notion](https://github.com/makenotion/notion-mcp-server) | 什麼內容都能記；Notion 有託管服務 | 驗證、變更檔案和未結項沒有固定欄位；檔案改了，筆記不會自己標示 | 已經習慣自己整理筆記 | 可以把 Session 複製成 Markdown、把知識頁或報告下載成 Markdown，再自己貼上；不會自動同步 |
| 議題追蹤：[GitHub Issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issues)、[Linear](https://docs.github.com/en/copilot/how-tos/copilot-integrations/integrate-cloud-agent-with-linear)、[Jira](https://github.com/atlassian/atlassian-mcp-server) | 團隊共用與分派；GitHub 合併 PR 時可以自動關閉 issue | 重點是要做的事；做完後的決策和驗證要自己寫進去 | 每件工作都有 issue，結果也寫在裡面 | 可以把 Session 的 Markdown 貼進 issue；不會自動建立或同步 |
| Git 歷史加 [ADR](https://github.com/adr/madr)（架構決策紀錄） | 跟著專案走；`git blame` 能查某一行來自哪個提交 | 沒寫進提交說明的事查不到；ADR 的狀態要自己更新 | 提交說明寫得完整，重要決策都有 ADR | Session 會記下提交代碼，可以互相對照；不會替你寫 ADR |
| 專案裡的 Markdown：[CLAUDE.md](https://code.claude.com/docs/en/memory)、[AGENTS.md](https://github.com/agentsmd/agents.md)、[計畫檔](https://github.com/OthmanAdi/planning-with-files) | 不必安裝；Claude Code 開場會讀 CLAUDE.md | 檔案變長要自己整理；不能依日期或驗證結果篩選 | 只要幾條規則，或只追蹤手上這一件工作 | 規則留在這些檔案；Session 可以複製成 Markdown，自己存進專案 |

## 不適合的情況

- 你希望完全自動記錄。Agent 沒有保存，就沒有那一筆；提醒只會提醒，不會代為保存。
- 你需要團隊共用或跨裝置同步。服務只在這台電腦上提供，兩台電腦之間要用匯出和匯入。
- 你主要用 Codex 和 Claude Code 以外的 Agent。
- 你用 Linux，又需要桌面安裝檔。
- 你需要有發行者簽章的安裝檔，或加密的備份。目前兩者都沒有。
- 你只需要幾條固定規則。寫在 CLAUDE.md 或 AGENTS.md 就夠了。

## 安裝與隱私

| 你的電腦 | 檔名結尾 |
| --- | --- |
| Windows 11（x64） | `win-x64-setup.exe` |
| Apple Silicon Mac | `mac-arm64.dmg` |
| Intel Mac | `mac-x64.dmg` |

安裝檔沒有發行者簽章，Windows SmartScreen 或 macOS Gatekeeper 可能會顯示提示。可以用同一個發行頁面的 `SHA256SUMS.txt` 核對檔案。

- 只有你設為「記錄中」的專案才會被記錄，Agent 不能更改這個狀態。
- 紀錄存在這台電腦的 SQLite 資料庫，服務只監聽 `127.0.0.1`。
- WorkLog.Ai 不會上傳你的紀錄。Codex 或 Claude Code 讀到的內容，可能依它們自己的政策送往遠端模型。
- App 只有在你按「檢查更新」時才會連線到 GitHub。
- 每天自動備份一次，預設保留最近 3 份。備份和匯出檔沒有加密，請留意存放位置。
- 要還原時，在 App 的「資料」分頁按「從備份還原」。

更多說明見[使用手冊](../../user-guide.md)、[設定 Agent](../../agent-setup.md)與[安全設計](../../../SECURITY.md)。授權是 [MIT](../../../LICENSE)。
