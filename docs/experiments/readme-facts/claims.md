# 初稿每一句事實的依據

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
| 9 | Work Intelligence 桌面 App 支援 Windows 11（x64）與 macOS，可以從 [GitHub Releases](https://github.com/Ponpon55837/WorkLog.Ai/releases/latest) 下載。 | README.zh-TW.md（基準提交）：「下載與安裝」；`apps/desktop/electron-builder.config.mjs:26-32` | 2026-12-26 |
| 10 | **選專案。** 開啟 App，按「使用預設設定開始」。Dashboard 開啟後，到「專案 → 加入專案」選擇資料夾，把狀態設為「記錄中」。 | README.zh-TW.md（基準提交）：「三步驟保存第一筆 Session」1；`packages/desktop-core/src/shell/setup-i18n.ts`、`apps/web/src/i18n/locales/zh-TW.json` | 2026-12-26 |
| 11 | **連接 Agent。** 在 App 的「Agent」分頁選 Codex 或 Claude Code，按「預覽變更」，核對後按「套用變更」，再按「測試連線」。然後在這個專案開一個新的 Agent 對話。 | README.zh-TW.md（基準提交）：「三步驟保存第一筆 Session」2；`packages/desktop-core/src/shell/setup-i18n.ts` | 2026-12-26 |
| 12 | **保存第一筆工作。** 做完一件事後告訴 Agent：「請把這次工作存到 WorkLog.Ai，記下測過什麼、還有哪些事沒做。」 | README.zh-TW.md（基準提交）：「三步驟保存第一筆 Session」3 | 2026-12-26 |
| 13 | 到 Dashboard 的「工作歷程」就能看到這筆工作的成果、決策、驗證結果和未結項。 | README.zh-TW.md（基準提交）：「應該看到的結果」 | 2026-12-26 |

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
| 30 | 1.8.0 有些地方變快，有些變慢，多數操作在畫面上感覺不出差別。 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）；50 項裡只有 4 項相差達 100 ms | 2026-12-26 |
| 31 | 下表是 7 次的中位數，單位是毫秒，左邊是 1.7.36，右邊是 1.8.0 發行前的開發版本。 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`） | 2026-12-26 |
| 32 | 「小」是 5,010 筆 Session，「中」是 20,020 筆。 | `results-*.json` 的 `rows` | 2026-12-26 |
| 33 | 平常啟動／397 → 535／411 → 550／變慢，約 0.14 秒 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「平常啟動」 | 2026-12-26 |
| 34 | 開啟總覽，全部資料到齊／912 → 937／3008 → 3108／差不多。資料多時兩版都要約 3 秒 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「開啟總覽，全部資料到齊」 | 2026-12-26 |
| 35 | 點開一筆工作／63 → 70／77 → 99／變慢，感覺不出來 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「點開一筆工作」 | 2026-12-26 |
| 36 | 翻到歷程下一頁／37 → 71／89 → 74／小型變慢、中型變快，感覺不出來 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「翻到歷程下一頁」 | 2026-12-26 |
| 37 | Ctrl+K 搜尋／303 → 315／583 → 641／差不多 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「Ctrl+K 搜尋」 | 2026-12-26 |
| 38 | 歷程搜尋常見字／92 → 97／364 → 437／中型變慢 20%，感覺不出來 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「歷程搜尋常見字」 | 2026-12-26 |
| 39 | 歷程第 40 頁（伺服器時間）／45 → 6／107 → 8／變快，但感覺不出來 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「歷程第 40 頁（伺服器時間）」 | 2026-12-26 |
| 40 | 檔案熱點（伺服器時間）／34 → 16／162 → 40／變快 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「檔案熱點（伺服器時間）」 | 2026-12-26 |
| 41 | 月時間軸（伺服器時間）／4 → 11／10 → 22／變慢，感覺不出來 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「月時間軸（伺服器時間）」 | 2026-12-26 |
| 42 | Agent 開工取得脈絡／130 → 82／905 → 967／小型變快、中型差不多 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「Agent 開工取得脈絡」 | 2026-12-26 |
| 43 | Agent 查常改檔案的歷史／13 → 13／43 → 22／中型變快，感覺不出來 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「Agent 查常改檔案的歷史」 | 2026-12-26 |
| 44 | Agent 讀一筆工作／7 → 9／6 → 10／變慢，感覺不出來 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「Agent 讀一筆工作」 | 2026-12-26 |
| 45 | Agent 保存一筆工作／65 → 54／858 → 862／小型變快、中型差不多 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`）「Agent 保存一筆工作」 | 2026-12-26 |
| 46 | 升級後第一次啟動比較久：小型約 2.3 秒，中型約 7.3 秒。 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`） 的 `start.upgrade` | 2026-12-26 |
| 47 | 之後搜尋索引在背景重建，小型約 34 秒，中型約 3 分鐘；這段時間搜尋沒有結果。 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`） 的 `start.searchIndexed`；`apps/web/src/i18n/locales/zh-TW.json:120` | 2026-12-26 |
| 48 | 資料庫檔案也會變大，小型從 91 MB 到 153 MB，中型從 385 MB 到 611 MB，另外會留一份升級前的備份。 | `results-S.json`、`results-M.json`（`compare.mjs`、`report.mjs`） 的 `sizes` | 2026-12-26 |
| 49 | 這些數字來自一台 4 CPU 的 Linux 雲端機器和合成資料，沒有量 Windows、macOS 或桌面 App，你的電腦會不同。 | `results-*.json` 的 `machine`；`README.md`「限制」 | 2026-12-26 |
| 50 | 給開發者的重跑命令 | `/home/user/perf.sh` 同一組參數實跑兩級八個階段都成功；見 `README.md`「重跑」 | 2026-12-26 |

## 和同類專案比較

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 51 | 下表用同一組問題看幾個為編碼 Agent 保存記憶或工作的專案，依名稱排序，不是排名。 | `peers.md`「選法」 | 2026-12-26 |
| 52 | 內容取自各專案的官方頁面或套件，查證日期是 2026-12-26。 | `peers.md` 的來源連結 | 2026-12-26 |
| 53 | 「沒有查到」表示這次沒有讀到原始資料，不表示它沒有這項功能。 | `peers.md`「選法」 | 2026-12-26 |
| 54 | [Basic Memory](https://pypi.org/project/basic-memory/1.1.0/) 1.1.0／本機 Markdown 檔與索引；雲端選用／AI 和人／本機版不需要／有整理矛盾與過時內容的技能，先列計畫／Claude、Codex、Cursor、ChatGPT 等 | `peers.md` 同名列；PyPI 1.1.0 README:34、130、462、skills/memory-defrag | 2026-12-26 |
| 55 | [beads](https://pkg.go.dev/github.com/gastownhall/beads@v1.4.2) 1.4.2／專案裡的 Dolt 資料庫，或 Dolt 伺服器／Agent 或人用指令建立／不需要；選用的 AI 功能要金鑰／可標示被哪一筆取代，並列出久未更新的項目／Claude Code、Codex、Cursor 等 | `peers.md` 同名列；v1.4.2 README:45、148、CLI_REFERENCE:2139、2653、6216 | 2026-12-26 |
| 56 | [Claude Code 內建記憶](https://code.claude.com/docs/en/memory)／專案裡的 CLAUDE.md；自動記憶在使用者資料夾／人寫 CLAUDE.md，Claude 寫自動記憶／需要能使用 Claude 的帳號或供應商／指示矛盾時可能任選其一；有指令可以檢查／Claude Code | `peers.md` 同名列；官方文件「Auto memory」「Consistency」「Audit your instruction files」 | 2026-12-26 |
| 57 | [claude-mem](https://www.npmjs.com/package/claude-mem/v/17.20.8) 17.20.8／本機資料夾，SQLite；雲端同步選用／自動擷取，由另一個 Agent 整理／不需要雲端帳號；整理時會用所選的模型／沒有查到／Claude Code、Codex、Cursor、OpenCode 等 | `peers.md` 同名列；npm 17.20.8 README:132、151、251、376、390、391 | 2026-12-26 |
| 58 | [Codex 內建記憶](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/memories/README.md) 0.180.0／使用者的 `~/.codex/memories`，加上本機狀態資料庫／開啟後，新對話開始時由模型在背景整理以前的對話／需要能使用 Codex 的帳號或供應商／由模型在整理時處理；使用記憶時會提醒可能過時／Codex | `peers.md` 同名列；openai/codex 標籤 rust-v0.180.0（cc8ab2ea）：codex-rs/memories/README.md「When it runs」「Phase 1」「Phase 2」、memories/write/src/lib.rs:121、memories/write/templates/memories/consolidation.md:334、ext/memories/templates/memories/read_path.md:65、features/src/lib.rs:1743 | 2026-12-26 |
| 59 | [mem0](https://pypi.org/project/mem0ai/2.2.1/) 2.2.1／預設是本機向量庫；可自架或用雲端／你的程式呼叫，預設由模型抽取／預設要 OpenAI 金鑰，可換供應商／抽取時只新增、不覆寫；可設到期日／以函式庫或服務接入，不限編碼 Agent | `peers.md` 同名列；PyPI 2.2.1 README:57、109-113、main.py:769-770、qdrant.py:16、llms/openai.py:40、embeddings/openai.py:15 | 2026-12-26 |
| 60 | WorkLog.Ai／本機 SQLite／Agent 依你的要求保存；你也可以在 Dashboard 編輯／不需要／標示可能過時，由你或 Agent 審查／Codex、Claude Code | `peers.md` 同名列；`packages/core/src/index.ts:1050`、`packages/agent-setup/src/adopt.ts:49`、README.zh-TW.md「常見問題」 | 2026-12-26 |
| 61 | 授權、匯出、刪除和畫面的對照在[完整的事實表](peers.md)。 | `peers.md`「帶走、授權與畫面」 | 2026-12-26 |
| 62 | 想把筆記留成自己能編輯的檔案，或要跨裝置使用：Basic Memory。它的資料就是 Markdown，也有雲端版。 | 判斷，依據：Basic Memory README:34、60-66、462 | 2026-12-26 |
| 63 | 多個 Agent 分工處理有先後相依的長任務：beads。它能記錄任務的相依關係，並用 Git remote 同步。 | 判斷，依據：beads README:148-155 與指令表 | 2026-12-26 |
| 64 | 只用 Claude Code，需要的是規則和少量偏好：它內建的記憶。不必另外安裝，開場會自動載入。 | 判斷，依據：官方文件「Auto memory」「How it works」 | 2026-12-26 |
| 65 | 只用 Codex，想讓它自己記住以前的對話：它內建的記憶。預設是關閉的，要先開啟。 | 判斷，依據：同名列的來源；features/src/lib.rs:1743 `default_enabled: false` | 2026-12-26 |
| 66 | 不想每次提醒 Agent 保存：claude-mem。它會自動擷取，支援的 Agent 也比較多。 | 判斷，依據：claude-mem README:145、324、579 | 2026-12-26 |
| 67 | 正在開發自己的 Agent 或應用：mem0。它是可以嵌入的函式庫，模型和向量庫都能換。 | 判斷，依據：mem0 README:109-117、mem0/configs | 2026-12-26 |
| 68 | 用 Codex 或 Claude Code，想在自己的電腦查做過什麼、為什麼、驗證過沒有、還剩什麼：WorkLog.Ai。 | 判斷，依據：README.zh-TW.md「如何運作」 | 2026-12-26 |

## 不適合的情況

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 69 | 你希望完全自動記錄。Agent 沒有保存，就沒有那一筆；提醒只會提醒，不會代為保存。 | README.zh-TW.md（基準提交）：「每段對話都會自動保存嗎？」 | 2026-12-26 |
| 70 | 你需要團隊共用或跨裝置同步。服務只在這台電腦上提供，兩台電腦之間要用匯出和匯入。 | `apps/server/src/start-api.ts:307`；README.zh-TW.md（基準提交）：「資料與備份」表 | 2026-12-26 |
| 71 | 你主要用 Codex 和 Claude Code 以外的 Agent。 | `packages/agent-setup/src/adopt.ts:49` | 2026-12-26 |
| 72 | 你用 Linux，又需要桌面安裝檔。 | README.zh-TW.md（基準提交）：「有 Linux 安裝檔嗎？」 | 2026-12-26 |
| 73 | 你需要有發行者簽章的安裝檔，或加密的備份。目前兩者都沒有。 | README.zh-TW.md（基準提交）：「下載與安裝」「資料與備份」；`docs/user-guide.md:333` | 2026-12-26 |
| 74 | 你只需要幾條固定規則。寫在 CLAUDE.md 或 AGENTS.md 就夠了。 | 判斷，依據：Claude Code 官方文件 | 2026-12-26 |

## 安裝與隱私

| # | 句子 | 依據 | 日期 |
| --- | --- | --- | --- |
| 75 | Windows 11（x64）／`win-x64-setup.exe` | README.zh-TW.md（基準提交）：「下載與安裝」表 | 2026-12-26 |
| 76 | Apple Silicon Mac／`mac-arm64.dmg` | README.zh-TW.md（基準提交）：「下載與安裝」表 | 2026-12-26 |
| 77 | Intel Mac／`mac-x64.dmg` | README.zh-TW.md（基準提交）：「下載與安裝」表 | 2026-12-26 |
| 78 | 安裝檔沒有發行者簽章，Windows SmartScreen 或 macOS Gatekeeper 可能會顯示提示。 | README.zh-TW.md（基準提交）：「下載與安裝」；`apps/desktop/electron-builder.config.mjs:92` | 2026-12-26 |
| 79 | 可以用同一個發行頁面的 `SHA256SUMS.txt` 核對檔案。 | README.zh-TW.md（基準提交）：「下載與安裝」 | 2026-12-26 |
| 80 | 只有你設為「記錄中」的專案才會被記錄，Agent 不能更改這個狀態。 | README.zh-TW.md（基準提交）：「Agent 可以自己開始記錄某個專案嗎？」 | 2026-12-26 |
| 81 | 紀錄存在這台電腦的 SQLite 資料庫，服務只監聽 `127.0.0.1`。 | README.zh-TW.md（基準提交）：「工作紀錄會離開這台電腦嗎？」；`apps/server/src/start-api.ts:307` | 2026-12-26 |
| 82 | WorkLog.Ai 不會上傳你的紀錄。Codex 或 Claude Code 讀到的內容，可能依它們自己的政策送往遠端模型。 | `SECURITY.md:9` | 2026-12-26 |
| 83 | App 只有在你按「檢查更新」時才會連線到 GitHub。 | README.zh-TW.md（基準提交）：「下載與安裝」 | 2026-12-26 |
| 84 | 每天自動備份一次，預設保留最近 3 份。備份和匯出檔沒有加密，請留意存放位置。 | README.zh-TW.md（基準提交）：「資料與備份」 | 2026-12-26 |
| 85 | 要還原時，在 App 的「資料」分頁按「從備份還原」。 | README.zh-TW.md（基準提交）：「資料與備份」表；`packages/desktop-core/src/shell/maintenance-i18n.ts` | 2026-12-26 |
| 86 | 更多說明見[使用手冊](../../user-guide.md)、[設定 Agent](../../agent-setup.md)與[安全設計](../../../SECURITY.md)。 | 檔案存在於基準提交 | 2026-12-26 |
| 87 | 授權是 [MIT](../../../LICENSE)。 | `LICENSE` | 2026-12-26 |
