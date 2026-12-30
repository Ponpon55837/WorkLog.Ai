# README 的依據

對應 [README.zh-TW.md](../../../README.zh-TW.md) 與 [README.md](../../../README.md)。兩份逐節相同，這裡依中文版的順序列出。

- 產品的事實以提交 `860c9fffeb4f3015a28db101cee5656c7396edb3` 為準，查證日期 2026-12-30。
- 「新版手冊」指 `docs/user-guide.md` 在 `e448891d647174034c52a452873e0b7f8ce86977` 的內容，還沒併入這個分支。
- 「#51」這種編號指 [claims.md](claims.md) 的列；「peers」指 [peers.md](peers.md)。
- 依據分四種。**實測**：執行後看到的結果。**讀碼**：在原始碼或文件讀到。**前例**：沿用先前查證過的紀錄。**判斷**：從事實整理的建議。
- `zh-TW.json` 指 `apps/web/src/i18n/locales/zh-TW.json`；`shell/` 指 `packages/desktop-core/src/shell/`。

## 開頭與示範

| 內容 | 依據 | 種類 |
| --- | --- | --- |
| 專案叫 WorkLog.Ai，安裝後的 App 叫 Work Intelligence | `apps/desktop/electron-builder.config.mjs` 的 `productName` | 讀碼 |
| 記錄改了什麼、為什麼、驗證了什麼、還剩什麼；存在本機；不自動收錄對話 | #1、#7、#8、#104 | 前例 |
| 第二個對話的提問、節錄的回答、來源欄位 | [handoff.md](handoff.md) 第 2 次「第二個對話」 | 實測 |
| 問題沒有提到日光節約，三次都查到 | [handoff.md](handoff.md) 三次的提問與回答 | 實測 |
| 先查紀錄，再對照程式碼和測試 | [handoff.md](handoff.md) 第 2 次第二個對話的工具呼叫 7、8 | 實測 |
| 「驗證缺口」與「未結項」的區別 | [handoff.md](handoff.md) 第 2 次的回答分開引用兩欄；`zh-TW.json:1859` | 讀碼 |
| 兩邊都是 Claude Code；Codex → Claude Code 沒有跑 | [handoff.md](handoff.md) 開頭 | 實測 |
| 開頭「請 Codex 修正、隔天開 Claude Code」 | 情境說明，不是實跑紀錄；示意圖也標明是示意 | 判斷 |

## 下載、安裝與設定

| 內容 | 依據 | 種類 |
| --- | --- | --- |
| 設定 Agent、檢查更新、還原在 App 裡操作；「立即備份」在 Dashboard，新版由你自己安裝 | `shell/setup-i18n.ts:329`、`shell/update-i18n.ts:32`、`shell/restore-i18n.ts:115`；`docs/user-guide.md` 的「桌面 App 檢查更新」 | 讀碼 |
| `win-x64-setup.exe`、`mac-arm64.dmg`、`mac-x64.dmg` | `apps/desktop/electron-builder.config.mjs:74`、`:94`；#98–#100 | 讀碼 |
| 沒有發行者簽章、`SHA256SUMS.txt` | #101、#102；`docs/user-guide.md:481` | 讀碼 |
| 沒有 Linux 桌面安裝檔 | #95 | 前例 |
| 紀錄不上傳；Agent 可能送往遠端模型；備份與匯出檔沒有加密 | `SECURITY.md:9`；`docs/user-guide.md:390` | 讀碼 |
| 「使用預設設定開始」「沿用這份資料」「已可以開始使用」 | `shell/setup-i18n.ts:164`、`:167`、`:278` | 第一、三個實測，第二個讀碼 |
| 「測試連線」只測工具伺服器；「已連線」要等 Agent 用過工具 | `docs/agent-setup.md:17`；走查第 3、4 步 | 實測 |
| 「預覽變更」「套用變更」「測試連線」「連線正常」 | `shell/setup-i18n.ts:329`、`:334`、`:337`、`:338` | 實測 |
| 「已設定，待確認」「已連線」 | `shell/setup-i18n.ts:286`、`:285` | 實測 |
| 「加入專案」「選擇資料夾」「要不要記錄」「記錄中」「開始記錄」 | `zh-TW.json:17`、`:1136`、`:2644`、`:2670`、`:1315` | 實測，「選擇資料夾」只讀碼 |

## 快速開始

| 內容 | 依據 | 種類 |
| --- | --- | --- |
| 保存後出現在「歷程」 | 下面的「實際走過的步驟」 | 實測 |
| 保存與查回的兩句話 | 和手冊共用的句子，沒有用這兩句原文實跑；示範的提問見 [handoff.md](handoff.md) | 判斷 |
| 新對話能附上來源，答出決策與驗證缺口 | [handoff.md](handoff.md)；連線由 `handoff.mjs` 設定，不是 App 寫入的設定 | 實測 |
| 「使用者要求」「Agent 自主決定」「還沒驗的」 | `zh-TW.json:1757`、`:1686`、`:1859` | 實測 |

### 實際走過的步驟

在 Linux 上啟動開發版 App 與 Dashboard，用全新的資料夾和合成專案，中文與英文介面各走一次：

1. 使用預設設定開始 → 「已可以開始使用。Dashboard 已開啟。」
2. 管理 → 專案 → 加入專案 → 記錄中 → 開始記錄。
3. App 的「Agent」分頁：預覽變更 → 套用變更 → 三個點 → 測試連線 → 「連線正常」，卡片是「已設定，待確認」。
4. Claude Code 經由 App 寫入的啟動器保存一筆 Session → 出現在「歷程」，卡片變成「已連線」。
5. 點開那筆 Session，看到「決策」與「驗證」的標示。

README 的順序和走的時候相同：先加專案，再連接 Agent。

沒有走過：Windows 與 macOS 的安裝檔、Codex、系統的資料夾選擇視窗，以及用 App 寫入的設定做快速開始第 2 步。

## 日常使用與適不適合

| 內容 | 依據 | 種類 |
| --- | --- | --- |
| 四種情況 | #3–#6；問句是例子，沒有逐句實跑 | 前例 |
| `Ctrl+K`、`⌘K`；報告的期間 | #18、#53 | 前例 |
| Session、Knowledge、知識頁 | #14–#16 | 前例 |
| 「待確認」「接受」「修改後接受」「拒絕」 | `zh-TW.json:800`、`:381`、`:468`、`:543` | 讀碼 |
| 「可能過時」由人或審查的 Agent 決定；沒有標示不代表仍然有效 | #19、#20；`zh-TW.json:2016`、`:377` | 讀碼 |
| Git 加 AGENTS.md 或 CLAUDE.md | #90、#91、#97 | 判斷 |
| 自動保存完整對話 | #92 | 前例 |
| 只支援 Codex 與 Claude Code | #94；`packages/agent-setup/src/adopt.ts:49` | 讀碼 |
| 多人共用、跨裝置同步 | #93；`apps/server/src/start-api.ts:318` | 讀碼 |
| Obsidian、Notion；複製成 Markdown | #88；`docs/user-guide.md:152` | 讀碼 |

## 和同類專案比較

| 內容 | 依據 | 種類 |
| --- | --- | --- |
| 一筆工作放在同一筆 Session | #52；peers「實際不同的地方」第 1 列 | 讀碼 |
| Agent 明確保存、不需要模型金鑰 | #59；peers「誰寫入」「要不要模型」 | 讀碼 |
| 未結項清單 | #54 | 前例 |
| 日到年的報告、桌面 App | #53、#56；peers 最後兩列 | 讀碼 |
| Memorix 的五項說法 | #57、#58、#60 | 前例，讀它的文件與原始碼 |
| Loom 的四項說法 | #61；peers「和 Loom 比」與「兩台電腦」 | 前例，讀它的文件與原始碼 |
| 另外 16 個專案的名稱與類別 | peers「來源」表 | 前例 |
| 18 個專案、查證日期、「沒有查到」的意思 | peers 開頭 | 前例 |

## 資料、隱私與備份

| 內容 | 依據 | 種類 |
| --- | --- | --- |
| 只記錄「記錄中」的專案，Agent 不能更改 | #103 | 前例 |
| 「用量」頁另外讀 Claude Code 與 Codex 的紀錄檔，只快取統計資料，不保存對話文字 | `docs/user-guide.md:266`；`packages/shared/src/agent-usage/claude.ts:41`、`cache.ts:61`：快取只存 Token 數、代號、工具名稱與資料夾路徑 | 讀碼 |
| SQLite、`127.0.0.1`、「檢查更新」時才連線 | #104、#106；`apps/server/src/start-api.ts:318` | 讀碼 |
| 服務執行時每天最多一份、保留 3 份、「立即備份」 | `docs/user-guide.md:331`；`zh-TW.json:1120`、`:1166` | 讀碼 |
| 「從備份還原」取代整份資料；先備份，讀不出來或有沒完成的變更時改名保留 | `shell/restore-i18n.ts:115`、`:117`；新版手冊「換電腦與還原」第 4 步 | 讀碼 |
| 新電腦沒有要保留的紀錄才整份還原；「匯出整個資料庫」；問專案資料夾的位置 | 新版手冊「備份與還原」；`zh-TW.json:1183`；`docs/user-guide.md:423` | 讀碼 |
| 匯入前先預覽；匯出檔不含工作報告 | #55；`docs/user-guide.md:351` | 讀碼 |
| 分不出先後時逐筆或整批選要留哪一邊 | 新版手冊「兩台都改過同一筆資料」；沒有實跑 | 讀碼 |

## 升級到 1.8

| 內容 | 依據 | 種類 |
| --- | --- | --- |
| 本機磁碟；「資料庫需要更新」「先備份再更新資料庫」 | `docs/user-guide.md:426`；`shell/i18n.ts:433`、`:318` | 讀碼 |
| 五題的回傳結果：0 筆、230／200 筆、第 11／1 版等 | [answers.json](answers.json)，2026-12-30 用 `860c9fff` 重問；走 MCP 或 REST，不是 Agent 寫的回答 | 實測 |
| 5,010、20,020 筆 | `results-S.json`、`results-M.json` 的 `rows` | 實測 |
| 啟動、索引與檔案大小 | 同上的 `start`、`sizes`；#46–#48 | 實測，待重測 |
| 速度有快有慢；共 25 項 | [README.md](README.md) 兩張表 | 實測，待重測 |

升級表沒有採用「使用者還原第一版」那一題，原因寫在 [README.md](README.md)「兩版的回答」。README 改用「重送已作廢的證據」。

## 待最後版本重測

這些數字量自 `cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb`（2026-12-26）。

README 裡標了 ＊：

1. 第一次啟動：2.3／7.3 秒
2. 搜尋索引：34 秒／約 3 分鐘
3. 資料庫大小：91 → 153 MB、385 → 611 MB

只在[量測說明](README.md)：S、M 兩張表各 25 項的毫秒數，以及「怎麼讀這些數字」引用的數字。

「兩個版本的工具實際回傳結果」量自 `860c9fffeb4f3015a28db101cee5656c7396edb3`，最後版本也要重跑 `answers.mjs`。

另外待補：從 Codex 換到 Claude Code 的實跑與截圖。README 裡用註解標出位置。

## 中英文逐句對照

2026-12-30 逐行讀過兩份 README。去掉空行與表格分隔線後各有 125 行，第 N 行都對到第 N 行，每一行的儲存格數相同。14 個小節的數字、連結數與表格列數也相同。

| 檢查 | 結果 |
| --- | --- |
| 事實、數字、檔名、查詢詞 | 沒有只出現在一邊的 |
| 斷句 | 有些中文長句在英文拆成兩三句，內容相同 |
| 畫面名稱 | 各用該語言介面的字串 |

刻意不同的地方：

- 英文版在連到中文文件的地方註明 Traditional Chinese，並在「Documentation」多一句「Most documents are in Traditional Chinese.」。
- 示範的對話是中文。英文版寫明是翻譯，查詢詞「日光節約」與標題「修正報表日期」保留原文並附英文。
- 圖片、動圖與保留給舊連結的錨點各用自己語言的版本。
