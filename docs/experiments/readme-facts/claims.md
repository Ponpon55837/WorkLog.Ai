# 初稿每一句事實的依據

> 初稿已由正式的 README 取代，現行 README 的依據見 [readme-evidence.md](readme-evidence.md)。那份仍引用這裡的編號。

對應 [draft.zh-TW.md](draft.zh-TW.md) 與 [draft.en.md](draft.en.md)；兩份內容相同，句子以中文列出，順序和初稿一樣。表格的一列算一句，格子之間用「／」分開。產品的事實以提交 `cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb` 為準。「判斷」表示那一句是從事實整理的建議，不是查到的事實。

## 開頭

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 1 | WorkLog.Ai 把 Codex 和 Claude Code 做過的工作存在你的電腦裡：改了什麼、為什麼這樣改、驗證了什麼、還剩什麼。 | README.zh-TW.md（基準提交）：第 7 行、「如何運作」 | 2026-12-26 |
| 2 | 下次要改同一個地方，或換另一個 Agent 接手時，可以直接查。 | README.zh-TW.md（基準提交）：「如何運作」；`packages/agent-setup/src/adopt.ts:49` | 2026-12-26 |

## 它解決什麼問題

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 3 | 過了兩個月回來改同一個檔案，想不起當時為什麼這樣寫／查這個檔案的歷史，找到做決定的那筆工作 | README.zh-TW.md（基準提交）：「可以這樣問 Agent」第 1 列；MCP `work_get_file_history` | 2026-12-26 |
| 4 | 同一個測試又失敗了，記得以前修過／用錯誤訊息搜尋以前的工作，看當時試過什麼、結果如何 | README.zh-TW.md（基準提交）：「可以這樣問 Agent」第 2 列；MCP `work_search` | 2026-12-26 |
| 5 | 上一個 Agent 做到一半，換另一個接手／讀上一筆工作還沒驗證的範圍和未結項 | README.zh-TW.md（基準提交）：「換另一個 Agent 時，工作怎麼接下去？」 | 2026-12-26 |
| 6 | 週五要寫週報，想不起這週做了什麼／用已保存的工作產生週報，每一項都能點回來源 | README.zh-TW.md（基準提交）：「Dashboard 的頁面」工作報告列、「可以這樣問 Agent」第 3 列 | 2026-12-26 |
| 7 | 它不會自己記錄對話。 | README.zh-TW.md（基準提交）：「每段對話都會自動保存嗎？」 | 2026-12-26 |
| 8 | 每一筆工作都由 Agent 保存，通常是因為你開口要求。 | README.zh-TW.md（基準提交）：「每段對話都會自動保存嗎？」 | 2026-12-26 |

## 怎麼開始

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 9 | 建議安裝 Work Intelligence 桌面 App。它支援 Windows 11（x64）與 macOS，可以從 [GitHub Releases](https://github.com/Ponpon55837/WorkLog.Ai/releases/latest) 下載，不必另外安裝 Node.js。 | `885bddc3b14435740a5b57dd269ca471704ad77a`：README.zh-TW.md:13、docs/standalone.md:3；`apps/desktop/electron-builder.config.mjs:26-32` | 2026-12-30 |
| 10 | **選專案。** 開啟 App，按「使用預設設定開始」。Dashboard 開啟後，到「管理 → 專案」按「加入專案」選擇資料夾，再把「要不要記錄」設為「記錄中」。 | `885bddc3b14435740a5b57dd269ca471704ad77a`：README.zh-TW.md:27、87、docs/user-guide.md:20；README.zh-TW.md（基準提交）：「三步驟保存第一筆 Session」1；`packages/desktop-core/src/shell/setup-i18n.ts`、`apps/web/src/i18n/locales/zh-TW.json` | 2026-12-30 |
| 11 | **連接 Agent。** 在 App 的「Agent」分頁選 Codex 或 Claude Code，按「預覽變更」，核對後按「套用變更」，再按「測試連線」。然後在這個專案開一個新的 Agent 對話。 | README.zh-TW.md（基準提交）：「三步驟保存第一筆 Session」2；`packages/desktop-core/src/shell/setup-i18n.ts` | 2026-12-26 |
| 12 | **保存第一筆工作。** 做完一件事後告訴 Agent：「請把這次工作存到 WorkLog.Ai，記下測過什麼、還有哪些事沒做。」 | README.zh-TW.md（基準提交）：「三步驟保存第一筆 Session」3 | 2026-12-26 |
| 13 | 到 Dashboard 的「歷程」就能看到這筆工作的成果、決策、驗證結果和未結項。 | `885bddc3b14435740a5b57dd269ca471704ad77a`：README.zh-TW.md:82、83、`apps/web/src/i18n/locales/zh-TW.json:978` | 2026-12-30 |
| 13a | **給開發者**：也可以從原始碼啟動。在專案目錄執行 `pnpm bootstrap`，完成後執行 `pnpm start`。 | `885bddc3b14435740a5b57dd269ca471704ad77a`：README.zh-TW.md:240 | 2026-12-30 |

## 記了什麼、怎麼查

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 14 | Session／一次工作的成果、範圍、決策、驗證結果與未結項 | README.zh-TW.md（基準提交）：「如何運作」表 | 2026-12-26 |
| 15 | Knowledge／從 Session 整理出來、經過接受的做法。Agent 在之後的工作可以查到 | README.zh-TW.md（基準提交）：「如何運作」表 | 2026-12-26 |
| 16 | 知識頁／每個專案的說明頁，每段標示來源 Session | README.zh-TW.md（基準提交）：「如何運作」表 | 2026-12-26 |
| 17 | 你可以直接問 Agent，例如「之前為什麼在報表格式化時轉換時間戳記？」 | README.zh-TW.md（基準提交）：「可以這樣問 Agent」 | 2026-12-26 |
| 18 | 也可以在 Dashboard 按 `Ctrl+K`（macOS 為 `⌘K`）搜尋。 | README.zh-TW.md（基準提交）：「Dashboard 的頁面」 | 2026-12-26 |
| 19 | 後續工作改到某筆 Knowledge 適用的檔案時，它會標示為「可能過時」。 | README.zh-TW.md（基準提交）：「做法怎麼變成 Knowledge」 | 2026-12-26 |
| 20 | 是否真的過時，由你或你請來審查的 Agent 決定。 | README.zh-TW.md（基準提交）：「做法怎麼變成 Knowledge」 | 2026-12-26 |

## 1.8.0 改好的事

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 21 | 下表的每一列，都是把同一份合成資料交給 1.7.36 和 1.8.0 發行前的開發版本，問同樣的問題，記下兩邊的實際回答。 | `answers.mjs`、`answers.json`（兩版提交在 `builds`） | 2026-12-26 |
| 22 | 接手的 Agent 搜尋「日光節約」，這個詞只寫在上一筆工作「還沒驗證」的說明裡／找不到／找到那筆工作，並指出是寫在還沒驗證的範圍 | `answers.mjs` 實跑，見 `answers.json`：第 1 題（中文資料，查詢詞「日光節約」） | 2026-12-26 |
| 23 | 改 `src/oauth.ts` 前查適用的規則，專案裡只有一條給 `auth.ts` 的規則／把 `auth.ts` 的規則當成適用／回答沒有適用的規則 | `answers.mjs` 實跑，見 `answers.json`：第 2 題 | 2026-12-26 |
| 24 | 在報告裡用檔名篩選來源證據，那個檔案是該筆工作的第 5 個變更檔／0 筆／找到那個檔案 | `answers.mjs` 實跑，見 `answers.json`：第 3 題 | 2026-12-26 |
| 25 | 一條規則改寫過兩次，你又把第一版還原。Agent 問重試上限是幾次／第一版的 5 次和第三版的 3 次都說有效／只回第三版的 3 次 | `answers.mjs` 實跑，見 `answers.json`：第 4 題 | 2026-12-26 |
| 26 | 一個知識頁改了 60 版，你想看最早的那版／清單只到第 11 版／可以一路讀到第 1 版 | `answers.mjs` 實跑，見 `answers.json`：第 5 題 | 2026-12-26 |
| 27 | 問兩個檔案有沒有關聯，關聯在專案最早的一筆工作裡，後面還有 50 筆／回答沒有／回答有 | `answers.mjs` 實跑，見 `answers.json`：第 6 題 | 2026-12-26 |
| 28 | 有 230 筆候選等你確認／列出 200 筆，沒有說還有更多／列出 230 筆，並顯示總數 | `answers.mjs` 實跑，見 `answers.json`：第 7 題 | 2026-12-26 |
| 29 | Agent 重送一份已經作廢的證據／回答已附加，實際上仍是作廢／回答這份證據已作廢 | `answers.mjs` 實跑，見 `answers.json`：第 8 題 | 2026-12-26 |

## 性能

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 30 | 1.8.0 有些地方變快，有些變慢。 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）；50 項裡只有 4 項相差達 100 ms | 2026-12-26 |
| 31 | 下表是 7 次的中位數，單位是毫秒，左邊是 1.7.36，右邊是 1.8.0 發行前的開發版本。 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`） | 2026-12-26 |
| 32 | 「小」是 5,010 筆 Session，「中」是 20,020 筆。 | `results-*.json` 的 `rows` | 2026-12-26 |
| 33 | 平常啟動／397 → 535／411 → 550／變慢，約 0.14 秒 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「平常啟動」 | 2026-12-26 |
| 34 | 開啟總覽，全部資料到齊／912 → 937／3008 → 3108／差不多。資料多時兩版都要約 3 秒 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「開啟總覽，全部資料到齊」 | 2026-12-26 |
| 35 | 點開一筆工作／63 → 70／77 → 99／變慢 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「點開一筆工作」 | 2026-12-26 |
| 36 | 翻到歷程下一頁／37 → 71／89 → 74／小型變慢、中型變快 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「翻到歷程下一頁」 | 2026-12-26 |
| 37 | Ctrl+K 搜尋／303 → 315／583 → 641／差不多 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「Ctrl+K 搜尋」 | 2026-12-26 |
| 38 | 歷程搜尋常見字／92 → 97／364 → 437／中型變慢 20% | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「歷程搜尋常見字」 | 2026-12-26 |
| 39 | 歷程第 40 頁（伺服器時間）／45 → 6／107 → 8／變快 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「歷程第 40 頁（伺服器時間）」 | 2026-12-26 |
| 40 | 檔案熱點（伺服器時間）／34 → 16／162 → 40／變快 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「檔案熱點（伺服器時間）」 | 2026-12-26 |
| 41 | 月時間軸（伺服器時間）／4 → 11／10 → 22／變慢 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「月時間軸（伺服器時間）」 | 2026-12-26 |
| 42 | Agent 開工取得脈絡／130 → 82／905 → 967／小型變快、中型差不多 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「Agent 開工取得脈絡」 | 2026-12-26 |
| 43 | Agent 查常改檔案的歷史／13 → 13／43 → 22／中型變快 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「Agent 查常改檔案的歷史」 | 2026-12-26 |
| 44 | Agent 讀一筆工作／7 → 9／6 → 10／變慢 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「Agent 讀一筆工作」 | 2026-12-26 |
| 45 | Agent 保存一筆工作／65 → 54／858 → 862／小型變快、中型差不多 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「Agent 保存一筆工作」 | 2026-12-26 |
| 46 | 升級後第一次啟動比較久：小型約 2.3 秒，中型約 7.3 秒。 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`） 的 `start.upgrade` | 2026-12-26 |
| 47 | 之後搜尋索引在背景重建，小型約 34 秒，中型約 3 分鐘；這段時間搜尋沒有結果。 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`） 的 `start.searchIndexed`；`apps/web/src/i18n/locales/zh-TW.json:120` | 2026-12-26 |
| 48 | 資料庫檔案也會變大，小型從 91 MB 到 153 MB，中型從 385 MB 到 611 MB，另外會留一份升級前的備份。 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`） 的 `sizes` | 2026-12-26 |
| 49 | 這些數字來自一台 4 CPU 的 Linux 雲端機器和合成資料，沒有量 Windows、macOS 或桌面 App，你的電腦會不同。 | `results-*.json` 的 `machine`；`README.md`「限制」 | 2026-12-26 |
| 50 | 給開發者的重跑命令 | `/home/user/perf.sh` 同一組參數實跑兩級八個階段都成功；見 `README.md`「重跑」 | 2026-12-26 |

## 和同類專案比較

專案後面的檔案與行號指 `peers.md`「來源」表的提交；本產品在這兩節以 `885bddc3b14435740a5b57dd269ca471704ad77a` 為準。

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 51 | WorkLog.Ai 是給人和 Agent 一起看的工作紀錄：Agent 保存做過的工作，你在 Dashboard 查看和修改，下一個 Agent 從同一份紀錄接手。 | README.zh-TW.md:82、204、218 | 2026-12-30 |
| 52 | 一筆工作放在一起：結果、決策、變更檔案、提交、驗證和未結項都在同一筆 Session。 | packages/core/src/index.ts:335、402、643、647、650 | 2026-12-30 |
| 53 | 報告可以選日、週、月、季、年或自訂期間，從已保存的工作產生。 | README.zh-TW.md:84；packages/core/src/index.ts:1816 | 2026-12-30 |
| 54 | 未結項有自己的清單，可以逐筆回看來源工作，再標記完成。 | README.zh-TW.md:83 | 2026-12-30 |
| 55 | 兩台電腦各自用新規則取代同一條舊規則時，匯入後兩條都保留，由你決定留下哪些。其他資料預設以較新的為準，寫入前先給你看預覽。 | docs/user-guide.md:366、348；README.zh-TW.md:196；apps/web/src/stores/project-data-transfer.ts:51。**1.8.0 要再核對**：`885bddc3` 只有規則會列出來由人選；較新的核心分支另外列出「兩台各自改過」的一般資料並保留本機內容，還沒併入 | 2026-12-30 |
| 56 | Windows 11（x64）和 macOS 有桌面 App。 | README.zh-TW.md:13 | 2026-12-30 |
| 57 | [Memorix](https://github.com/AVIDS2/memorix) 和我們很接近：它也記下任務的決策與驗證、連到 Git 提交，並在程式碼改動後標示可疑的內容。 | `peers.md`「和我們最像的」；Memorix src/knowledge/task-continuity.ts:7、src/types.ts:214、src/codegraph/freshness.ts:23 | 2026-12-30 |
| 58 | 它支援 21 種工具，能自動擷取，也有選用的多機同步。 | Memorix README:55、docs/CONFIGURATION.md:877 | 2026-12-30 |
| 59 | WorkLog.Ai 只支援 Codex 和 Claude Code，不擷取對話，要由 Agent 明確保存。 | packages/agent-setup/src/adopt.ts:49；README.zh-TW.md:218 | 2026-12-30 |
| 60 | Memorix 把任務紀錄、記憶和提交記憶分開放，我們放在同一筆；日到年的工作報告和桌面安裝檔，這次在 Memorix 沒有查到。 | `peers.md`「實際不同的地方」；Memorix src/knowledge/task-continuity.ts:7、docs/GIT_MEMORY.md:14 | 2026-12-30 |
| 61 | [Loom](https://github.com/ClickHouse/loom) 也很接近：它的工作階段摘要有決策、驗證、檔案和下一步，記憶還會跟著函式搬移。 | `peers.md`「和我們最像的」；Loom server/memory/domain/session_brief.py:178、179、183、184、README:69 | 2026-12-30 |
| 62 | 下表每一類列一到三個代表，不是排名。 | `peers-inventory.md`「選法」 | 2026-12-30 |
| 63 | 內容取自各專案的官方儲存庫或文件，查證日期是 2026-12-30。 | `peers.md`「來源」 | 2026-12-30 |
| 64 | 「沒有查到」表示這次讀的檔案裡沒有，不表示它沒有這項功能。 | `peers.md` 開頭 | 2026-12-30 |
| 65 | 本機記憶：[Memorix](https://github.com/AVIDS2/memorix)、[Basic Memory](https://github.com/basicmachines-co/basic-memory)、[MemPalace](https://github.com/MemPalace/mempalace)／記憶、任務紀錄與 Git 提交（Memorix），Markdown 筆記（Basic Memory），對話原文（MemPalace）／三者都能由 Agent 寫入，也都有掛鉤可以自動保存／Memorix 在引用的程式碼改了時標示可疑。Basic Memory 有整理用的技能，MemPalace 可以把事實標為已結束 | `peers.md` 同名列；Memorix docs/API_REFERENCE.md:325、docs/GIT_MEMORY.md:14、README:55、src/codegraph/freshness.ts:23；Basic Memory README:34、plugins/claude-code/README.md:22、skills/memory-defrag/SKILL.md:3；MemPalace README:28、360、website/reference/mcp-tools.md:124、website/concepts/knowledge-graph.md:13 | 2026-12-30 |
| 66 | 自動擷取：[claude-mem](https://github.com/thedotmack/claude-mem)、[ai-memory](https://github.com/akitaonrails/ai-memory)／從 Agent 的動作整理出的筆記；ai-memory 另有交接／掛鉤自動記錄。claude-mem 由另一個 Agent 整理，ai-memory 預設不用模型／claude-mem：沒有查到。ai-memory：記憶隨時間淡出，並標出可能的矛盾 | `peers.md` 同名列；claude-mem README:383、384；ai-memory README:31、67、71、74、79 | 2026-12-30 |
| 67 | Agent 內建：[Claude Code](https://code.claude.com/docs/en/memory)、[Codex](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/memories/README.md)／Claude Code：CLAUDE.md 的規則與自動記憶。Codex：從以前對話整理出的記憶／Claude Code：人寫規則，Claude 寫自動記憶。Codex：開啟後由模型在背景整理／Claude Code：可能任選其一，有指令可以檢查。Codex：由模型在整理時處理 | `peers.md` 同名列；Claude Code 官方文件「Auto memory」「Consistency」「Audit your instruction files」；Codex codex-rs/memories/README.md:31、38、codex-rs/features/src/lib.rs:1747、codex-rs/memories/write/templates/memories/consolidation.md:334 | 2026-12-30 |
| 68 | 任務與交接：[beads](https://github.com/gastownhall/beads)、[Storybloq](https://github.com/Storybloq/storybloq)、[Backlog.md](https://github.com/MrLesk/Backlog.md)／任務與相依關係；Storybloq 另有交接與經驗，Backlog.md 另有決策與文件／Agent 或人用指令建立；Storybloq 也能由 Agent 經 MCP 寫入／都能標示被哪一筆取代：beads 的任務、Storybloq 的經驗、Backlog.md 的決策 | `peers.md` 同名列；beads README:74、76、docs/CLI_REFERENCE.md:2656；Storybloq README:37、39、40、46、src/models/lesson.ts:18；Backlog.md README:44、90、198、CLI-INSTRUCTIONS.md:54 | 2026-12-30 |
| 69 | 對話檢視：[agentsview](https://github.com/kenn-io/agentsview)、[Omnilogue](https://github.com/jhlee0409/omnilogue)／不另外寫紀錄；讀取 Agent 已經存在電腦上的對話／自動讀取對話檔／agentsview：抽取出的知識可以核准或封存（實驗功能）。Omnilogue：沒有查到 | `peers.md` 同名列；agentsview README:22、58；Omnilogue README:35 | 2026-12-30 |
| 70 | 記憶函式庫：[mem0](https://github.com/mem0ai/mem0)、[Graphiti](https://github.com/getzep/graphiti)／mem0：從訊息抽取出的記憶。Graphiti：有時間的事實與關係／你的程式呼叫，由模型抽取／mem0：只新增、不覆寫，可設到期日。Graphiti：舊的事實標為失效，不刪除 | `peers.md` 同名列；mem0 README:58、mem0/memory/main.py:760、770、788；Graphiti README:81、125、graphiti_core/graphiti.py:1397 | 2026-12-30 |
| 71 | 決策與來由：[Entire CLI](https://github.com/entireio/cli)、[cogit](https://github.com/erensrtky/cogit)、[Selvedge](https://github.com/masondelan/selvedge)／提交背後的對話（Entire CLI），或決策、理由與否決的選項（cogit、Selvedge）／Entire CLI 與 cogit 自動記錄。Selvedge 由你或 Agent 明確保存／cogit 的決策文件可以標為已被取代，Selvedge 列出該重新檢視的決策。Entire CLI：沒有查到 | `peers.md` 同名列；Entire CLI README:137；cogit README:81、82、docs/guide/adr.md:22；Selvedge README:139、140、569 | 2026-12-30 |
| 72 | 連到程式碼：[Loom](https://github.com/ClickHouse/loom)／連到函式與檔案的記憶，以及工作階段摘要／Agent 保存記憶。外掛在對話壓縮前與結束時自動存摘要／函式或檔案改了就標示，並指出是哪個提交 | `peers.md` 同名列；Loom README:54、93、94、integrations/claude-code-plugin/hooks/loom-session-brief.mjs:4、5、server/memory/domain/session_brief.py:170 | 2026-12-30 |
| 73 | WorkLog.Ai／一筆工作：結果、決策、變更檔案、提交、驗證與未結項；另有可重複使用的 Knowledge／Agent 依你的要求保存；你也可以在 Dashboard 編輯／Knowledge 適用的檔案後來改了，就標示可能過時，由你或 Agent 審查 | `peers.md` 同名列；packages/core/src/index.ts:335、402、643、647、650、1217；README.zh-TW.md:60、62、82、218 | 2026-12-30 |
| 74 | 安裝方式各不相同，有幾個要先裝 Node.js 或 Python；WorkLog.Ai 建議用桌面 App，不必另外裝執行環境，但沒有 Linux 桌面安裝檔，安裝檔也沒有發行者簽章。 | `peers.md`「怎麼安裝」；docs/standalone.md:3；README.zh-TW.md:21、232 | 2026-12-30 |
| 75 | 每個專案的安裝方式、授權、資料位置、金鑰、支援的 Agent、匯出和畫面在[完整的事實表](peers.md)，全部名單和選法在[盤點](peers-inventory.md)。 | 兩個檔案都在同一個資料夾 | 2026-12-30 |
| 76 | 主要用 Codex 和 Claude Code 以外的 Agent：選別的工具，例如 Memorix、claude-mem 或 ai-memory。WorkLog.Ai 目前只支援 Codex 和 Claude Code。 | 判斷，依據：Memorix README:55；claude-mem README:138；ai-memory README:29；packages/agent-setup/src/adopt.ts:49 | 2026-12-30 |
| 77 | 常換用很多種 Agent，或想自動擷取，又想把記憶留在本機：Memorix。想把筆記留成自己能編輯的檔案，或要跨裝置使用：Basic Memory。想找回一字不差的對話：MemPalace。 | 判斷，依據：Memorix README:49、55；Basic Memory README:34、46；MemPalace README:28 | 2026-12-30 |
| 78 | 不想每次提醒 Agent 保存：claude-mem 或 ai-memory。兩者都會自動記錄，支援的 Agent 也比較多；ai-memory 還能讓團隊共用。 | 判斷，依據：claude-mem README:138、383；ai-memory README:29、56、67 | 2026-12-30 |
| 79 | 只用 Claude Code 或只用 Codex，需要的是規則和少量偏好：它們內建的記憶。不必另外安裝；Codex 的要先開啟。 | 判斷，依據：Claude Code 官方文件「Auto memory」；Codex codex-rs/features/src/lib.rs:1747 | 2026-12-30 |
| 80 | 要先安排任務，再讓 Agent 動手：beads 適合多個 Agent 分工處理有先後相依的長任務，Storybloq 有從計畫、審查到交接的流程，Backlog.md 有看板和驗收條件。 | 判斷，依據：beads README:73、76；Storybloq README:37、46、83；Backlog.md README:90、204 | 2026-12-30 |
| 81 | 只想找回以前的對話，不想改變工作方式：agentsview 或 Omnilogue。兩者直接讀現有的對話檔；agentsview 也統計用量和費用。 | 判斷，依據：agentsview README:22、43；Omnilogue README:35 | 2026-12-30 |
| 82 | 正在開發自己的 Agent 或應用：mem0 或 Graphiti。兩者可以嵌入你的程式；需要查某個時間點的事實時選 Graphiti。 | 判斷，依據：mem0 README:110；Graphiti README:81、125 | 2026-12-30 |
| 83 | 想從提交或一行程式碼找回當時的理由：Entire CLI 保存整段對話，cogit 自動記下決策和否決的選項。只想明確保存決策，並寫明何時重新檢視：Selvedge。 | 判斷，依據：Entire CLI README:137、141；cogit README:19、81、86；Selvedge README:76、569 | 2026-12-30 |
| 84 | 程式碼常重構，希望記憶跟著函式搬移，或要讓團隊共用：Loom。 | 判斷，依據：Loom README:69、78 | 2026-12-30 |
| 85 | 用 Codex 或 Claude Code，想在自己的電腦查做過什麼、為什麼、驗證過沒有、還剩什麼：WorkLog.Ai。 | 判斷，依據：README.zh-TW.md「如何運作」 | 2026-12-30 |

## 已經在用筆記、議題或 Git

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 86 | 下面這些不是同類專案，但也有人用它們記錄 Agent 的工作，或讓 Agent 直接讀寫。 | `peers.md`「不是同類，但常拿來做這件事的工具」 | 2026-12-30 |
| 87 | 「多了什麼」和「少了什麼」是和 WorkLog.Ai 相比的判斷；用範本或外掛可以補上一部分。 | 同上 | 2026-12-30 |
| 88 | 筆記：[Obsidian](https://github.com/obsidianmd/obsidian-skills)、[Notion](https://github.com/makenotion/notion-mcp-server)／什麼內容都能記；Notion 有託管服務／驗證、變更檔案和未結項沒有固定欄位；檔案改了，筆記不會自己標示／已經習慣自己整理筆記／可以把 Session 複製成 Markdown、把知識頁或報告下載成 Markdown，再自己貼上；不會自動同步 | `peers.md` 筆記列；obsidian-skills README:3、113；notion-mcp-server README:6、12；SessionPanel.vue:59、useKnowledgePageDownload.ts:47、docs/user-guide.md:103 | 2026-12-30 |
| 89 | 議題追蹤：[GitHub Issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/learning-about-issues/about-issues)、[Linear](https://docs.github.com/en/copilot/how-tos/copilot-integrations/integrate-cloud-agent-with-linear)、[Jira](https://github.com/atlassian/atlassian-mcp-server)／團隊共用與分派；GitHub 合併 PR 時可以自動關閉 issue／重點是要做的事；做完後的決策和驗證要自己寫進去／每件工作都有 issue，結果也寫在裡面／可以把 Session 的 Markdown 貼進 issue；不會自動建立或同步 | `peers.md` 議題追蹤列；GitHub 官方文件「About issues」「Linking a pull request to an issue」與 Linear 整合說明；github-mcp-server README:9；atlassian-mcp-server README:47 | 2026-12-30 |
| 90 | Git 歷史加 [ADR](https://github.com/adr/madr)（架構決策紀錄）／跟著專案走；`git blame` 能查某一行來自哪個提交／沒寫進提交說明的事查不到；ADR 的狀態要自己更新／提交說明寫得完整，重要決策都有 ADR／Session 會記下提交代碼，可以互相對照；不會替你寫 ADR | `peers.md` git 列；MADR README:14、template/adr-template.md:3；git-blame 官方文件:21；packages/core/src/index.ts:643 | 2026-12-30 |
| 91 | 專案裡的 Markdown：[CLAUDE.md](https://code.claude.com/docs/en/memory)、[AGENTS.md](https://github.com/agentsmd/agents.md)、[計畫檔](https://github.com/OthmanAdi/planning-with-files)／不必安裝；Claude Code 開場會讀 CLAUDE.md／檔案變長要自己整理；不能依日期或驗證結果篩選／只要幾條規則，或只追蹤手上這一件工作／規則留在這些檔案；Session 可以複製成 Markdown，自己存進專案 | `peers.md` Markdown 列；Claude Code 官方文件「CLAUDE.md files」；planning-with-files README:15；SessionPanel.vue:59 | 2026-12-30 |

## 不適合的情況

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 92 | 你希望完全自動記錄。Agent 沒有保存，就沒有那一筆；提醒只會提醒，不會代為保存。 | README.zh-TW.md（基準提交）：「每段對話都會自動保存嗎？」 | 2026-12-26 |
| 93 | 你需要團隊共用或跨裝置同步。服務只在這台電腦上提供，兩台電腦之間要用匯出和匯入。 | `apps/server/src/start-api.ts:307`；README.zh-TW.md（基準提交）：「資料與備份」表 | 2026-12-26 |
| 94 | 你主要用 Codex 和 Claude Code 以外的 Agent。 | `packages/agent-setup/src/adopt.ts:49` | 2026-12-26 |
| 95 | 你用 Linux，又需要桌面安裝檔。 | README.zh-TW.md（基準提交）：「有 Linux 安裝檔嗎？」 | 2026-12-26 |
| 96 | 你需要有發行者簽章的安裝檔，或加密的備份。目前兩者都沒有。 | README.zh-TW.md（基準提交）：「下載與安裝」「資料與備份」；`docs/user-guide.md:333` | 2026-12-26 |
| 97 | 你只需要幾條固定規則。寫在 CLAUDE.md 或 AGENTS.md 就夠了。 | 判斷，依據：Claude Code 官方文件 | 2026-12-26 |

## 安裝與隱私

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 98 | Windows 11（x64）／`win-x64-setup.exe` | README.zh-TW.md（基準提交）：「下載與安裝」表 | 2026-12-26 |
| 99 | Apple Silicon Mac／`mac-arm64.dmg` | README.zh-TW.md（基準提交）：「下載與安裝」表 | 2026-12-26 |
| 100 | Intel Mac／`mac-x64.dmg` | README.zh-TW.md（基準提交）：「下載與安裝」表 | 2026-12-26 |
| 101 | 安裝檔沒有發行者簽章，Windows SmartScreen 或 macOS Gatekeeper 可能會顯示提示。 | README.zh-TW.md（基準提交）：「下載與安裝」；`apps/desktop/electron-builder.config.mjs:92` | 2026-12-26 |
| 102 | 可以用同一個發行頁面的 `SHA256SUMS.txt` 核對檔案。 | README.zh-TW.md（基準提交）：「下載與安裝」 | 2026-12-26 |
| 103 | 只有你設為「記錄中」的專案才會被記錄，Agent 不能更改這個狀態。 | README.zh-TW.md（基準提交）：「Agent 可以自己開始記錄某個專案嗎？」 | 2026-12-26 |
| 104 | 紀錄存在這台電腦的 SQLite 資料庫，服務只監聽 `127.0.0.1`。 | README.zh-TW.md（基準提交）：「工作紀錄會離開這台電腦嗎？」；`apps/server/src/start-api.ts:307` | 2026-12-26 |
| 105 | WorkLog.Ai 不會上傳你的紀錄。Codex 或 Claude Code 讀到的內容，可能依它們自己的政策送往遠端模型。 | `SECURITY.md:9` | 2026-12-26 |
| 106 | App 只有在你按「檢查更新」時才會連線到 GitHub。 | README.zh-TW.md（基準提交）：「下載與安裝」 | 2026-12-26 |
| 107 | 每天自動備份一次，預設保留最近 3 份。備份和匯出檔沒有加密，請留意存放位置。 | README.zh-TW.md（基準提交）：「資料與備份」 | 2026-12-26 |
| 108 | 要還原時，在 App 的「資料」分頁按「從備份還原」。 | README.zh-TW.md（基準提交）：「資料與備份」表；`packages/desktop-core/src/shell/maintenance-i18n.ts` | 2026-12-26 |
| 109 | 更多說明見[使用手冊](../../user-guide.md)、[設定 Agent](../../agent-setup.md)與[安全設計](../../../SECURITY.md)。 | 檔案存在於基準提交 | 2026-12-26 |
| 110 | 授權是 [MIT](../../../LICENSE)。 | `LICENSE` | 2026-12-26 |
