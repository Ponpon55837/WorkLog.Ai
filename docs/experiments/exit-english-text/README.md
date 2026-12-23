# 英文使用者會看到的中文：出口盤點

#659 發版前盤點，第 1 輪。這一輪沒有改產品，基準是 `d2ce3ec3fc16532226d05a0cde47805d1a52944a`。

## 先看這四件事

1. **「由資料算語言」有解不掉的反例。** 知識頁是中文、來源 Session 是英文時，可能是「Agent 用英文寫記錄的中文使用者」，也可能是「頁面被今天的預設寫成中文的英文使用者」。兩人的資料一個位元組都不差，任何只看資料的公式必定錯一邊。所以只能先保中文，由使用者這次說的語言改變它（`language.mjs` 最後一項）。
2. **英文設定救不了後端。** 網頁與桌面 App 的翻譯齊全，但報告摘要、風險、熱點、知識頁預設標題、系統狀態、匯入失敗在英文網頁仍是中文；hook、agent-setup 與診斷完全不問語言，命令列只有 `usage` 會問。
3. **「資料不足」是值，不是顯示文字。** 四個讀者用全等比對，還有一份獨立的複本。改字會讓既有頁面存不回去。
4. **用量命令列現在的語言規則不能直接搬去別處。** 它只看 `LANG`：`LC_ALL=zh_TW` 或完全沒設（從 macOS 圖形介面啟動、Windows）都會變英文。照搬會讓中文使用者看到英文。

## 怎麼跑

先 `pnpm install --frozen-lockfile && pnpm build`，在 repo 根目錄執行。資料全是合成的英文字母與數字，暫存檔在系統暫存區，結束時刪除。

| 指令（`node docs/experiments/exit-english-text/…`） | 證明什麼 | 時間 |
| --- | --- | --- |
| `collect.mjs` | 以英文環境走六類出口，把每段中文對回來源行，寫出 `exits.json` | 約 30 秒 |
| `collect.mjs --check` | 重跑後與 `exits.json` 逐行相同 | 約 30 秒 |
| `controls.mjs` | 已有英文的出口是 0 筆；改要中文時大於 0；放回一條中文會被抓到並指出來源 | 約 15 秒 |
| `check.mjs` | 擋住再犯的三種做法各誤擋多少，並重播 600 個 commit | 約 6 秒 |
| `language.mjs` | 語言能從哪裡來、公式與反例 | 約 3 秒 |

其他檔案：`literals.mjs` 用語法樹列出全部含中文的固定文字（註解不算），是分母；`match.mjs` 把輸出對回來源；`classify.mjs` 是封閉的出口分類表；`world.mjs` 是隔離環境；`surfaces/` 是六類出口的走法。

**為什麼不會漏看**：測試資料沒有中文，所以輸出裡的每個中文字都一定是產品固定文字，必須能被來源蓋滿；蓋不滿就失敗。每段固定文字也必須有分類，沒有就失敗。目前兩者都是 0。

## 數量

4453 段含中文的固定文字：

| 種類 | 段數 | 實跑看到 | 意思 |
| --- | ---: | ---: | --- |
| `display` | 1236 | 396 | 只供顯示，可以換語言 |
| `directive` | 39 | 25 | 告訴 Agent 用什麼語言寫、寫什麼標記；多數是英文文件引用的中文 |
| `stored` | 29 | 12 | 寫入時存進資料庫，既有資料不會跟著變 |
| `compared` | 29 | 2 | 程式會比對 |
| `matcher` | 80 | 0 | 辨認使用者輸入，不是輸出，不該翻譯 |
| `localized` | 3004 | 0 | 已有兩種語言 |
| `bilingual` | 18 | 9 | 本來就該有中文，例如語言自己的名字 |
| `developer` | 18 | 0 | 只有開發者會跑 |

前四種共 1333 段，實跑看到 435 段，其餘 898 段是讀碼。

## 出口總表

「語言」是今天怎麼知道語言。每段文字的行號在 `exits.json`。

| 出口（`exits.json` 的 id） | 讀者 | 語言 | 種類 | 段數／看到 | 主要來源 |
| --- | --- | --- | --- | ---: | --- |
| hook 提醒 `hook-reminders` | 兩者 | 不知道 | 顯示 | 12／12 | `apps/mcp/src/finalize-reminder-core.ts:46-421`、`codex-finalize-reminder-core.ts:253` |
| Node 太舊 `hook-old-node` | 兩者 | 不知道 | 顯示 | 7／3 | `plugins/work-intelligence/scripts/node-range.mjs:74-134` |
| MCP prompts `mcp-prompts` | 兩者 | 不知道 | 顯示 | 11／11 | `apps/mcp/src/server.ts:1846-1873` |
| 語言指令 `mcp-language-directives` | Agent | 不知道 | 指令 | 5／5 | `apps/mcp/src/contracts.ts:9,34,43`、`server.ts:243,1490` |
| MCP 說明引用中文 `mcp-instructions` | Agent | 不知道 | 顯示 | 6／6 | 英文說明裡的觸發語，保留 |
| `workSummary` 欄位說明 `work-summary-schema` | Agent | 不知道 | 顯示 | 5／4 | `packages/schema/src/index.ts:400-407` |
| MCP 回覆的指引 `mcp-guidance` | Agent | 不知道 | 顯示 | 25／6 | `packages/storage/src/agent-review-*.ts`、`outstanding-*.ts` 等 |
| 回想的省略原因 `recall-omission-reasons` | Agent | 不知道 | 比對 | 26／1 | `packages/storage/src/context-recall-service.ts:115-2054` |
| MCP 連線狀態 `mcp-connection` | 兩者 | 不知道 | 顯示 | 15／2 | `packages/shared/src/mcp-runtime.ts:89-92,710-711` 等 |
| MCP launcher `mcp-launcher` | 兩者 | 不知道 | 顯示 | 4／0 | `apps/mcp/src/launcher.ts:67-71` |
| MCP 送出的文件 `served-documents` | Agent | 不知道 | 指令 | 34／20 | `.agents/skills/work-intelligence/`、外掛複本、`docs/work-record-and-report-format.md` |
| 記錄的錯誤 `record-errors` | 兩者 | REST 有瀏覽器標頭但沒讀；MCP 不知道 | 顯示 | 23／6 | `session-record-service.ts`、`report-synthesis-service.ts` 等 |
| 事件摘要 `session-events` | 兩者 | 不知道 | 存入 | 17／4 | `session-record-service.ts:295-1138`、`store.ts:2894-2895` 等 |
| 請求失敗原因 `request-failure-reasons` | 兩者 | 不知道 | 存入 | 6／2 | `agent-review-service.ts:1831`、`knowledge-candidates.ts:906` 等 |
| 知識頁預設標題 `default-page-titles` | 兩者 | 不知道 | 存入 | 6／6 | `packages/core/src/index.ts:2976-2987` |
| 「資料不足」`insufficient-marker` | 兩者 | 不知道 | 比對 | 2／1 | `packages/core/src/index.ts:2998`、`SynthesisBlock.vue:14` |
| 知識頁來源標題 `page-source-heading` | 兩者 | 不知道 | 顯示 | 1／0 | `knowledge-page-service.ts:892` |
| 報告 `report-text` | 兩者 | 有瀏覽器標頭但沒讀 | 顯示 | 89／72 | `report-service.ts:379-466`、`report-builder.ts:20-262`、`store.ts:1526-1530` |
| 關係圖原因 `graph-reasons` | 兩者 | 同上 | 顯示 | 14／3 | `graph-derivation.ts:48-70`、`graph-path-search.ts:138-268` |
| REST 錯誤 `rest-errors` | 人 | 同上 | 顯示 | 37／16 | `apps/server/src/routes/`、`http.ts`、`server.ts` |
| 匯入失敗 `import-errors` | 兩者 | 同上 | 顯示 | 94／5 | `project-data-transfer.ts:236-3404` 等 |
| 資料庫錯誤 `database-errors` | 兩者 | 不知道 | 顯示 | 68／2 | `database-initialization.ts`、`sqlite-errors.ts:17-21` 等 |
| 資料庫維護 `database-maintenance` | 人 | 不知道 | 顯示 | 26／7 | `database-maintenance.ts`、`database-redaction.ts` |
| 命令列 `cli` | 人 | 只有 `usage` 讀 `LANG` | 顯示 | 211／110 | `cli-core.ts`、`track-cli.ts`、`usage-cli.ts` 等 |
| 服務、啟動、安裝 `service-and-start` | 人 | 不知道 | 顯示 | 141／34 | `user-service.ts`、`scripts/bootstrap-core.mjs` 等 |
| 診斷 `doctor` | 人 | 不知道 | 顯示 | 186／44 | `apps/server/src/doctor-core.ts:349-1291` |
| Agent 設定 `agent-setup` | 人 | 命令列不知道；App 知道但原文照放 | 顯示 | 160／53 | `packages/agent-setup/src/`、`apps/server/src/agent-setup.ts` |
| 桌面 runtime `desktop-runtime` | 人 | App 設定存在，沒傳進來 | 顯示 | 100／0 | `packages/desktop-core/src/runtime/`、`agents/status.ts:47-54` |
| 獨立套件說明 `standalone-readme` | 人 | 不知道 | 顯示 | 1／0 | `scripts/build-standalone.mjs:93` |
| 英文翻譯檔裡的標記 `web-marker-in-english` | 人 | 瀏覽器或 App | 比對 | 1／0 | `apps/web/src/i18n/locales/en-US.json:542` |

已有兩種語言：`web-catalog`、`desktop-shell`、`usage-report`、`report-presentation-export`。不用處理：`search-words`、`text-patterns`、`transient-step-patterns`（辨認輸入）、`web-bilingual`、`served-guide-chinese`、`developer-scripts`。

### 改字會壞什麼

| 文字 | 讀者 | 後果 |
| --- | --- | --- |
| 資料不足 | `packages/schema/src/index.ts:1319`、`knowledge-page-service.ts:735`、`KnowledgePageEditorDialog.vue:309`、`KnowledgePagePanel.vue:216`、`SynthesisBlock.vue:14`（獨立複本） | 沒有來源的段落存不進去；既有頁面與報告的提示樣式消失。實測：寫 `insufficient data` 會被拒絕 |
| 「待結項省略 」 | `context-recall-service.ts:2054` 用開頭文字找回自己寫的那行 | 省略原因重複出現；兩處要一起改 |
| 「Verification 進行中」 | `packages/storage/bench/read-paths.bench.mjs:1782` | 只壞效能測試 |
| 命令列與診斷文字 | `scripts/smoke-standalone.mjs:196,346,354,369,373,392-393` | 獨立套件的 smoke 變紅 |
| `launcher.ts` 任何字 | `tests/mcp/launcher-identity.test.ts` | 檔案雜湊改變，每個受監督的 MCP 連線要重連一次 |
| 事件摘要 | 沒有程式比對；會進搜尋文件（`schema-migrations.ts:502`、`search-repository.ts:105`） | 用中文查得到的舊事件，新資料改英文後就查不到 |
| `failure_reason`、預設頁標題 | 沒有程式比對；會匯出匯入 | 舊資料保持原文，畫面會兩種語言並存 |
| 停用詞、交接檔與暫時步驟的樣式 | 各自的檔案 | 中文查詢與中文交接檔失效，不要動 |

## 語言從哪裡來

| 來源 | 存在哪裡 | 伺服器 | hook 與 MCP |
| --- | --- | --- | --- |
| 瀏覽器 | `localStorage` 的 `work-intelligence:locale`；標頭 `Accept-Language` 是瀏覽器的語言，不是頁面選的 | 只有用量路由讀標頭（`routes/usage.ts:43`） | 讀不到 |
| 桌面 App | App 資料夾的 `preferences.json`，選「跟隨系統」時**檔案會被刪掉** | App 啟動的伺服器收得到 `desktop.language`；自己啟動的收不到 | 今天沒有讀。經 App launcher 啟動的可以：launcher 根目錄的 `desktop-settings-path` 指到同一個資料夾，已實測讀得到 |
| 環境變數 | `LC_ALL`、`LC_MESSAGES`、`LANG` | 只有 `usage` 命令讀 `LANG` | 今天沒有讀，中英環境輸出完全相同（實測） |

能，但要分三段，前一段有答案就停：

```
語言 = App 的 preferences.json
     ?? 第一個非空的 (LC_ALL, LC_MESSAGES, LANG)，C 與 POSIX 視為沒有
     ?? 繁體中文
```

「不知道就是中文」不能省。`preferences.json` 不存在代表跟隨系統，不代表英文；圖形介面啟動的程式常常沒有 `LANG`。不要直接用 Node 的 `Intl`：`C.UTF-8` 會回報 `en-US`。

## 輸出語言

把 `contracts.ts:34,43` 的「write Traditional Chinese by default」改成依序決定，前一項有答案就停：

1. 使用者這次用的語言或明說的語言。Agent 看得到對話，資料庫看不到。
2. 要改的那一頁或那一份報告現有的內容。
3. 來源 Session 的標題、摘要與 `workSummary`。
4. 繁體中文。

中文使用者的保證來自第 1、2、4 項：用中文提出、已有中文頁面、或什麼都不知道，三種都是中文。只剩「用英文提出、沒有既有內容、Session 也是英文」才會變英文。

- 請求列沒有語言。從網頁按下的請求，之後由 Agent 處理時只剩第 2 到 4 項；那時如果使用者只說「處理一下」，就看不出他在網頁選了什麼。
- 第 2、3 項若要由程式算，只能數 Agent 寫的文字。令 H 為中文字數、W 為英文單字數，`W ≥ 20 且 H ÷ (H + W) < 0.1` 才是英文，其他都是中文。**產品自己寫的中文要先排除**：預設頁標題、伺服器寫的事件、「資料不足」。英文頁面只要混進預設標題就會被算成中文（已實測）。門檻是用六段合成文字定的，沒有真實資料佐證。
- 交給 Agent 判斷就不需要這個公式，先不要做。

## 建議順序

1. **先改指令**（5 段加外掛與 `.agents` 的複本）：語言規則如上，「資料不足」照舊。英文使用者的報告與知識頁立刻變英文，不需要語言來源，也不動資料。
2. **網頁**：報告、關係圖、匯入失敗、系統狀態。讓網頁把目前的語言送給伺服器，照 `report-presentation-export.ts` 已有的 `locale` 做法。REST 錯誤不能只靠 `code` 翻譯：這次看到 12 種不同的訊息共用 `invalid_input`，要先分細或同樣傳 `locale`。系統狀態改成優先用網頁自己的翻譯。
3. **hook 與 MCP**：加上面的三段規則。只給 Agent 看的說明可以只留英文；hook 的停止原因可能顯示給人看，要兩種語言。
4. **命令列、診斷、agent-setup、桌面 runtime**：段數最多（約 800 段），共用同一個語言來源，用現成的兩份翻譯表寫法。
5. **存入的文字不改舊資料**。預設頁標題由畫面依 `slug` 顯示；`slug` 才是身分，標題只是說明。
6. `launcher.ts` 併進下一次本來就要改它的版本，避免多一次重連。

## 擋住再犯

| 做法 | 今天會擋 | 誤擋 | 600 個 commit（406 個改到產品） |
| --- | ---: | ---: | --- |
| 整行有中文 | 1437 行 | 201 | 停 152 個 |
| 語法樹裡的文字，註解不算 | 1399 段 | 129 | — |
| 同上，但只擋不在基準裡的新文字 | 0 | 0 | 停 112 個，其中 10 個整批誤擋、10 個部分誤擋 |

建議第三種：一支腳本加一份既有文字的基準，像 `knip` 的做法。基準只准變短。約 406 個產品 commit 誤擋 10 個（2.5%），多半是新增搜尋詞或辨認樣式，更新基準即可。

它抓不到「用英文命令寫中文」，例如 `Write Traditional Chinese by default`（`check.mjs` 列為已知漏洞）。這類句子要另外用 `git grep` 找，目前只有兩處。

## 已知限制

- 只在 Linux 跑過。沒有啟動桌面 App 本體、互動式終端、macOS 與 Windows；`desktop-runtime` 100 段全部是讀碼。
- 「沒看到」不等於不會出現，只代表這次的輸入沒走到。分類靠 `classify.mjs`，不靠看不看得到。
- 同一句話出現在多個檔案時，`exits.json` 用 ` = ` 列出全部候選。只有一兩個字的詞（例如「資料庫」「日」）可能對到同出口的另一處。
- `exits.json` 記的是行號，來源一改就會過期；`collect.mjs --check` 會指出來。
- 英文翻譯檔原始檔案有一行中文（`en-US.json:542`，要使用者輸入「資料不足」）。「網頁翻譯 0 筆」指空資料庫的 16 頁畫面，不是整份檔案。
- 「多少段」數的是程式裡的文字，不是使用者看到的句數。
- 測試裡也有大量中文期望值，換文字時要一起改；沒有逐一盤點。
