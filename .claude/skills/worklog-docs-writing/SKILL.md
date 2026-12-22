---
name: worklog-docs-writing
description: Use when you write or edit a user-facing document in Work Intelligence (README.md, README.zh-TW.md, and the pages under docs/ that users read), review a docs PR, or check a docs claim against the code. Covers the desktop-App-first structure, fixed terms for App tabs and features, App steps instead of commands, removing AI-sounding prose in zh-TW and English, and which historical records must not be rewritten.
---

# Work Intelligence 文件寫作

本 skill 規範「使用者會讀的文件」。它不規範程式碼註解、`docs/releases/`、`docs/desktop/` 的設計與審查文件，或 `docs/status.md` 的歷史段落；這些是紀錄，保留當時的用字。

## 1. 去 AI 腔（繁中與英文通用）

判斷原則：刪掉形容詞後句子還有資訊，才留下形容詞。其餘參考鄰近的 README 寫法。本專案要注意的幾點：

- 空泛形容詞（「強大」「無縫」「直覺」）改成可以驗證的事實，例如「備份保留最近 3 份」。
- 三段式排比只列真的有幾項的內容；「不是 A，而是 B」連續出現時改寫其中一兩句。
- 第一句就是內容，不寫「在本文中我們將介紹」；段落結束在事實上，不寫結尾套話。
- 中文的「進行……的動作」「對於……來說」改成直述；英文堆疊 hedging（「may potentially」）直接說明條件與結果。

## 2. 本專案用語

App 的實際字串以程式為準：寫文件前先在 `apps/desktop` 或 `packages/desktop-core` 的 i18n 檔（例如 `packages/desktop-core/src/shell/i18n.ts`）確認，不要憑印象寫。程式碼看不出來的用字決定：

- MCP、Agent、Session、Knowledge 不翻譯。「Agent」指 Codex、Claude Code 等 AI 助理。
- 分頁名稱保留 App 的寫法，加引號與「分頁」，例如「Agent」分頁。
- 系統工作列用「工作列」，不用「托盤」；App 視窗不寫「修復視窗」「工作列視窗」。
- 資料庫還原用「還原」，不用「復原」；「復原上次變更」是 Agent 設定的 undo，保留原名。
- 「租約」第一次出現時附英文 lease。「手動備份」「自動備份」分開說。
- 第一次提到桌面 App 時寫「Work Intelligence 桌面 App」。

## 3. App 內不要求輸入指令

使用者不該被要求開終端機，所以使用者操作一律寫成 App 步驟，例如「在『資料』分頁按『從備份還原』」。

- 使用者段落只寫視窗、分頁、按鈕的名稱，不出現 `pnpm`、`npm`、`node`、`終端機`、「複製指令」。`tests/desktop-core/no-command-copy.test.ts` 檢查 App 內字串，文件遵守同一原則。
- 需要命令列的內容（CLI、standalone、開發者流程）放在獨立段落，段首標示對象，例如：

  > **給開發者與 CLI 使用者**：以下命令在 checkout 目錄執行。

- 「手動註冊」「手寫 hook」只能出現在「舊版遺留設定」的說明裡，並告訴使用者改按「改由桌面 App 管理」或「設定 Agent」。
- 使用者必須做的事需要命令列時（例如 Linux 沒有 App），寫明原因，並把命令放在開發者段落。

## 4. 文件結構

README 與使用手冊以桌面 App 為主線：先說這是什麼、下載與安裝、第一次設定、用 App 設定 Agent、日常使用、資料與備份，命令列與 standalone 放在後面並標明對象。實際順序看 `README.zh-TW.md`。

## 5. 不改寫的歷史文件

以下檔案保留當時的字句，不做去 AI 腔或譯名修正：

- `docs/releases/*.md`、`CHANGELOG.md`
- `docs/desktop/` 下的設計、ADR、審查與票務矩陣
- `docs/status.md` 的歷史版本段落（只有當前版本段落與「未結項」段落隨發行更新）

若歷史文件的說法與現在不符，在當前文件寫現況，不回頭改歷史。

## 6. 核對事實

- App 行為（按鈕、分頁、狀態字串、預設路徑）必須對照程式碼。引用的檔案與行號寫在 PR body，不寫在使用者文件裡。
- 版本號與功能版本以 `package.json` 與 `docs/releases/` 為準。
- 站內連結用相對路徑，錨點與標題一致；目前沒有自動檢查連結，交件前自己點開確認。
- 範例一律使用合成值，例如 `C:\Users\example\Documents\my-project`、`/Users/example/work`。不放任何真實使用者路徑、帳號、資料或截圖。
