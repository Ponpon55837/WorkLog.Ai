# 知識頁更新請求改成有 ID 的列：可重跑的實驗

#659 出口、#609 的根因。起始 SHA：`08266c76c53cb6ac4bc4d51221c9b667dc0d1022`。這一輪沒有改產品：`product.patch` 只套在暫存資料夾的產品複本上，複本裡的 migration 編號是「最新 + 1」的佔位，正式編號另外分配。全部是合成資料。

## 問題

`knowledge_pages.update_requested_at` 只有一格。兩個請求並存時只剩後面那個；而且 `writeVersion`（`packages/storage/src/knowledge-page-service.ts:2677`）每次整頁儲存都把它清成 `NULL`，不管寫的人有沒有看過那個請求。

## 規則

```
請求(p)        = knowledge_page_update_requests 裡 page_id = p 的列：(id, page_id, project_id, requested_at, answered_by)
待處理(p)      ⟺ ∃ q ∈ 請求(p)：q.answered_by 為空
T              = 那次讀取顯示的待處理請求；和頁面在同一個 SELECT 讀出
儲存、仍然正確、作廢：∀ q ∈ T：q.answered_by := 這次（版本 ID，或 checked:<uuid>、cancelled:<uuid>）
合併           = 依 ID 聯集；answered_by = min(兩台非空的值)，都空才是空；不看策略、時鐘、頁面正文誰贏
舊格的 ID      = 'page:' || page_id || ':' || update_requested_at      （升級與匯入舊檔同一條）
新請求的 ID    = randomUUID
```

- 只有 `answerSeen` 會寫 `answered_by`，只有 `requestUpdate`、升級、匯入會新增列。
- Agent 的 T 放在 `reviewToken` 裡（欄位 `rq`，每個請求 11 字，最舊的 10 個）；網頁的 T 是 `seenRequestIds`。沒有 T 就什麼都不結。
- `updateRequestedAt` 保留為推導值：最新的待處理時間。

## 重跑

需要先 `pnpm install --frozen-lockfile`、`pnpm build`；`run-volume.mjs` 另外需要 `python3`（只用標準函式庫）。第一次會在系統暫存資料夾建置複本（約 22 秒，37 MB），之後沿用。結束碼 0 全綠、1 有紅、2 腳本自己壞了。

| 題 | 指令（前面都加 `node --no-warnings docs/experiments/p40-request-rows/`） | 真值怎麼來 |
| --- | --- | --- |
| A 遷移 | `run-migration.mjs` | 腳本呼叫當下自己記的「問過、看過」，不讀那一格 |
| B 流程 | `run-flows.mjs` | 腳本呼叫的先後位置，不讀 token，也不讀讀取的內容 |
| C 互匯 | `run-exchange.mjs`（`--count 4` 加長） | 集合：機器知道自己建的和收過的檔裡的請求；讀取顯示當時知道的；成功的回答結掉它 |
| D 量體 | `run-volume.mjs` | 腳本決定的列數；同一句 SQL 拿掉子查詢的對照 |
| E 相容 | `run-compat.mjs` | 兩個產品真的互相讀檔、開資料庫，比對前後內容 |
| 錯版 | `run-mutants.mjs` | 每個錯版替換複本裡的一段，跑同一支腳本 |

## A. 遷移

每種現況都由今天的產品用自己的操作做出來，再走三條路：資料庫升級、整檔匯入、串流匯入。三條路的列逐欄相同，升級不改 `data_revision`。

| 現況 | 真的在等 | 舊格 | 新列 | 說明 |
| --- | --- | --- | --- | --- |
| 沒寫過，請求一次 | 1 | 1 | 1 | |
| 沒寫過，請求兩次 | 2 | 1 | 1 | 先前那個早已被蓋掉，救不回來 |
| Agent 寫過，沒有請求 | 0 | 0 | 0 | |
| 網頁寫過，沒有請求 | 0 | 0 | 0 | |
| 寫過，之後請求一次 | 1 | 1 | 1 | |
| 寫過，之後請求兩次 | 2 | 1 | 1 | 同上，已經遺失 |
| 請求後只更新一節 | 1 | 1 | 1 | |
| 請求後標「仍然正確」 | 1 | 1 | 1 | 舊版不結，換算後仍在等 |
| 讀取和 Agent 儲存之間請求 | 1 | 0 | 0 | 舊版已清掉，救不回來 |
| 網頁編輯期間請求 | 1 | 0 | 0 | 同上 |
| 升級前 A 已儲存、B 的舊格還在 | 0 | 1 | 1 | 限制：互匯後兩台都再等一次，回答一次就結束 |

- 兩台在不同時間升級，同一個請求的 ID 相同；時間寫成 `+00:00` 的舊檔也相同（匯入先正規化時間）。
- 回答之後再匯入舊檔，不會復活。
- **踩到的缺陷**：第一版只有整檔匯入會換算，串流匯入把舊格漏掉，因為規劃用的欄位（`plannerColumns`）只從現有匯出欄位挑；舊格裡不是時間的文字也沒有被檢查。兩處都要讀 `PROJECT_DATA_LEGACY_COLUMNS` 和退役的時間欄。這兩處都沒有型別錯誤。
- **踩到的缺陷：較早的遷移用現行查詢讀頁面。** 遷移 57 重寫時間拼法時，會經 `stored-time-hashes.ts` 用現行的 `attentionPages` 重算「已隱藏的提醒」的雜湊，那時新表還沒建立。schema 56 以下、有任何一個知識頁提醒被隱藏或延後的資料庫，第一版**整個升級失敗**（`no such table: knowledge_page_update_requests`）。修正：舊格對應哪些列只寫一次（`LEGACY_UPDATE_REQUEST_ROWS_SQL`），新遷移照它寫入，較早的遷移把它當暫時的檢視讀。雜湊含請求時間，所以不能只給一張空表：那樣升級會過，但隱藏的提醒會重新出現。
- **同一處的另一個缺陷**：舊檔的請求時間用別種拼法（`+00:00`）而且帶著提醒偏好時，匯入會把檔案的拼法寫回已經不存在的欄位（`no such column: update_requested_at`）。修正：寫到換算後那一列的 `requested_at`。
- 儲存庫裡 16 份已發行版本的資料庫（schema 31 到 46）全部升級成功，各一個等待中的請求、一列。

## B. 流程

一個資料庫檔，MCP 伺服器和 REST 伺服器各開一個連線。請求出現的位置（讀取前、讀取和回答之間、回答後）取所有子集 × 頁面寫過或沒寫過 × 從 MCP 或網頁請求 = 每種回答 32 例。

| 回答 | 例 | 結錯 | 今天：有等待中的請求不見 | 今天：看過的仍在等 |
| --- | --- | --- | --- | --- |
| MCP 儲存 | 32 | 0 | 16 | 0 |
| MCP 仍然正確 | 32 | 0 | 8（單格蓋掉） | 6 |
| 網頁儲存 | 32 | 0 | 16 | 0 |
| 網頁仍然正確（新） | 32 | 0 | 沒有這個操作 | |
| 網頁作廢請求（新） | 32 | 0 | 沒有這個操作 | |

最小反例（今天）：讀頁 → 有人請求 → 用那次讀取儲存 → 請求消失。

另外驗過：只讀部分段落的 token 不結任何請求；更新一節不結，但它回的 token 帶著第一次讀到的 T；版本衝突不結，重試的 token 不會多結後來的；13 個請求一次 Agent 儲存結最舊的 10 個、下一次結完；網頁一次結完 13 個；沒帶 token、沒帶 `seenRequestIds` 都不結；同一個 `idempotencyKey` 重送不多結；作廢再還原被引用的 Session 不影響請求；拿別頁的請求 ID 來回答無效。

## C. 兩台互匯

兩台從同一頁、一個待處理請求開始，做完操作後互匯到不再改變。操作：請求、讀取、儲存、仍然正確、作廢請求、匯入對方的檔。

| 組 | 序列 | 遺失 | 復活 | 兩台列不同 | 不收斂 | 最多來回 |
| --- | --- | --- | --- | --- | --- | --- |
| 長度 1 到 4，`newer-wins`，B 的時鐘慢一小時 | 680 | 0 | 0 | 0 | 0 | 2 |
| 長度 1 到 3，兩台都已開著頁面，`merge` | 639 | 0 | 0 | 0 | 0 | 2 |
| 長度 1 到 4，兩台都已開著頁面，`merge`（`--count 4`，約 5 分鐘） | 6,983 | 0 | 0 | 0 | 0 | 2 |
| 今天的產品，長度 1 到 3，`newer-wins` | 338 | 76 | 156 | 0 | 0 | 2 |

- 去掉的序列只有三種，結果和留下的某一個相同：由 B 開頭的（兩台起點相同，對調名字）、沒有回答用到的讀取、讀取和另一台操作對調順序的（讀取不寫入）。
- 今天的最小反例。遺失：A 請求（原本那個被蓋掉）。復活：A 讀取、A 儲存、互匯，B 的舊格把已結掉的請求帶回來。
- `merge` 時頁面正文本來就可以兩台不同（長度 3 是 301 個序列，長度 4 是 4,001 個），請求列仍然相同。
- 為了速度，資料庫用 SQLite 備份 API 還原而不重開；抽樣與全新開啟的資料庫比對，全部相同。
- **踩到的缺陷**：第一版讓「已回答」的列在頁面衝突時不帶入，`merge` 下 B 就永遠在等。刪掉這個條件後只剩公式本身；它留在錯版裡。

## D. 量體

| 頁 | 每頁已回答 | 每頁待處理 | 列 | 匯出檔位元組 | 列表 VM 步數 | 沒有子查詢 |
| --- | --- | --- | --- | --- | --- | --- |
| 5 | 0 | 0 | 0 | 4,469 | 335 | 218 |
| 5 | 0 | 1 | 5 | 5,508 | 389 | 218 |
| 5 | 1,000 | 1 | 5,005 | 1,215,508 | 390 | 218 |
| 50 | 0 | 0 | 0 | 23,049 | 3,125 | 2,018 |
| 50 | 0 | 1 | 50 | 33,449 | 3,674 | 2,018 |
| 50 | 0 | 3 | 150 | 54,249 | 4,774 | 2,018 |
| 50 | 10 | 1 | 550 | 154,449 | 3,675 | 2,018 |
| 50 | 100 | 1 | 5,050 | 1,243,449 | 3,675 | 2,018 |

- 一個請求一列。待處理每列 208 位元組，已回答 242 位元組。列表每頁多約 22 步，每個待處理再多約 11 步；已回答的列整張列表最多多 1 步（最後一次搜尋停在下一列，而不是索引尾端）。
- `reviewToken` 帶 10 個請求時是 616 字，上限 1,000。
- 步數由 Python 的 SQLite 3.55.0 數，產品在 Node 裡用 3.54.1。

**保留規則：頁面在，已回答的列就在；刪頁或刪專案時一起刪。沒有期限。** 對照組：把已回答的列刪掉再匯入舊檔，請求就復活，不論刪的時候多舊，因為沒有任何一台知道別台或舊檔是否還有「待處理」的那份。這和 OR-Set 的墓碑相同：要等所有副本都確認看過才能回收，這裡沒有那個確認。一萬個請求約 2.4 MB。

## E. 相容

- **舊版讀新檔**：整檔、串流 × `merge`、`newer-wins` 都拒絕，本機資料不變。**限制**：訊息是「Unknown field(s) in bundle.tables: knowledge_page_update_requests」，沒有叫使用者更新，因為格式檢查排在 schema 版本檢查之前。已發行的舊版改不了。
- **舊版開新資料庫**：拒絕，訊息有請使用者更新。
- **升級前拿到的 token**：仍可儲存，不結任何請求；下一次讀取的 token 才會結。
- **回應欄位**：網頁的頁面和 MCP 讀取的 `page` 各多 `updateRequests: [{ id, requestedAt }]`；沒有欄位被移除；MCP 收據不變。
- **輸入**：`PATCH /api/knowledge-pages/:pageId` 多選填的 `seenRequestIds`；新增 `POST /api/knowledge-pages/:pageId/request-answers`（`answer`: `checked`、`cancelled`；`requestIds`）。
- **MCP 分派**：重複呼叫 `work_request_knowledge_page_update` 會多一列，標註改成不冪等後，它從 `work_write_idempotent` 移到 `work_write_additive`。

### 既有測試

在複本上原封不動跑完既有測試（沒有改儲存庫裡的任何測試），再逐一分類。

**斷言單格語意，要改寫期望值**

| 測試 | 它斷言的 | 新規則 |
| --- | --- | --- |
| `tests/storage/retrieval-quality.test.ts:1181` | 看過請求再標「仍然正確」，請求還在 | 這次就結掉（定案的改變） |
| `tests/storage/knowledge-page-review-token.test.ts:234` | 沒帶 token 的第一次儲存後，請求已經不在 | 沒有 T，仍待處理 |
| `tests/storage/knowledge-page-limits.test.ts:79` | 同上：之後的讀取是一般讀取 | 頁面仍在等，讀取回完整模式 |
| `tests/mcp/server.test.ts`（空頁提示） | 同上：儲存後有 `emptyPageHint` | 頁面仍在等，沒有提示 |
| `tests/mcp/write-receipt-bounds.test.ts`（`work_mark_knowledge_page_checked`） | 同上：沒帶 token 的儲存後讀取大小 | 同上 |
| `tests/storage/knowledge-pages.test.ts:1467` | 直接讀 `update_requested_at` 欄 | 讀列；語意不變（更新一節不結） |
| `tests/storage/agent-review-pages.test.ts:218` | 直接把欄位清成 `NULL` | 改成回答那一列 |
| `tests/storage/knowledge-page-read-baseline.test.ts:264` | 以查詢文字 `FROM knowledge_pages WHERE project_id` 認出頁面讀取 | 查詢多了別名，換認出的文字 |
| `tests/storage/upgrade-samples.test.ts`（17 個案例） | `tests/fixtures/upgrade/fingerprint.mjs` 依欄名取值 | 指紋排除移除的欄，另比對新列 |
| `tests/storage/schema-33-upgrade.test.ts:212` | 同上 | 同上 |

**登記檔與計數，新增表時本來就要補**

- `tests/storage/project-data-coverage.test.ts:77`（`REDACTED_TEXT_FIELDS` 或 `NO_FREE_TEXT`）、`project-deletion.test.ts:840`、`project-data-cross-project.test.ts:69` 與 `:537`、`stored-times.test.ts:741`、`:1078`、`:1492`、`:1760`（時間數、表數、觸發器數）、`session-list-plans.test.ts:215`（索引清單）。
- `tests/storage/window-registry.test.ts:190`、`query-contract-inventory.test.ts:48`：新常數 `REVIEW_TOKEN_REQUEST_LIMIT`。
- `tests/schema/project-data-transfer.test.ts` 的 12 項：`requiredColumns` 缺新表。
- `tests/server/rest-docs-parity.test.ts`、`tests/server/routes.test.ts`：路由 120 變 121，REST 文件要補。
- `tests/mcp/server.test.ts`（冪等分派的操作數 19 變 18）、`tools-list-budget.test.ts` 的 3 項。

**把資料庫倒回舊版的測試工具**

- `tests/helpers/schema-migration-fixture.ts` 的 `undoSchemaMigration` 只會倒回「新增」；新遷移移除一欄，要在這裡加上還原。只在暫存複本補上這一段（和 `schema-migrations.test.ts` 的一列樁），storage 的失敗由 153 項降為 44 項，剩下的都在這一節的清單裡。
- 各檔自己列出「之後的遷移」的樁要加一個版本：`git-checkout-root.test.ts:82`、`schema-migration-67.test.ts:223`、`checkout-migration.test.ts:258`。
- `stored-times.test.ts:461`、`project-data-cross-project.test.ts` 的 5 項：拿現行的表清單去讀倒回的舊資料庫，要略過還不存在的表。

`tests/storage/sqlite-timing.test.ts` 有 2 項一度失敗，原因是直接叫 vitest 沒經過 pnpm，找不到 `tsx/esm`；補上模組路徑後在複本上全過，和這次改動無關，不計入上面的數字。

網頁單元測試 816 項全過。端對端（Playwright）沒有跑；讀碼看到 `tests/e2e/work-intelligence.spec.ts` 會按「要求更新」。

## 錯版

| 錯版 | 變紅的腳本 |
| --- | --- |
| A 升級給隨機 ID | `run-migration`（11 項） |
| A 舊檔的 ID 和升級的不同 | `run-migration`（10 項） |
| A 串流匯入沒留舊格 | `run-migration`（8 項） |
| A 較早的遷移在列建立前讀頁面 | `run-migration`（2 項） |
| A 檔案的拼法寫回已移除的欄位 | `run-migration`（2 項） |
| B 儲存結掉所有待處理 | `run-flows`（6 項） |
| B 「仍然正確」不結 | `run-flows`（2 項） |
| C 檔案的狀態蓋過本機的回答 | `run-exchange`（2 項） |
| C 兩個回答時各留各的 | `run-exchange`（1 項） |
| C 回答要等頁面正文 | `run-exchange`（1 項） |
| D 列表不走索引 | `run-volume`（2 項） |
| E 沒寫請求的 token 當成全部看過 | `run-compat`（1 項） |

## 未證明

- 三台以上、兩台以上輪流帶舊檔的組合沒有窮舉；聯集與 `min` 都滿足交換、結合、冪等，所以應該成立，這是推論。
- 兩個請求 ID 的 8 位元組雜湊相撞時，回答會多結一個；沒有處理，只看待處理的列。
- 沒有做網頁畫面；網頁入口只驗 REST。編輯器必須送出它打開時的 `seenRequestIds`，不是送出當下的。
- 兩個行程同時寫入沒有另外壓力測試；`answerSeen` 都在寫入交易裡。
- 沒有量大型真實資料庫的升級時間。

## 給實作者的清單

1. `packages/core/src`：`index.ts`（`PROJECT_DATA_TABLES`、頁面與輸入型別）、`project-data-columns.ts`、`time-columns.ts`（移除舊欄，另列退役的時間欄）。
2. `packages/schema/src/index.ts`：資料表形狀、必填欄、預設值、`PROJECT_DATA_LEGACY_COLUMNS`、`createProjectDataRowChecker`（退役時間欄要檢查）、`TIME_GROUP_POSITION`、`updateKnowledgePageInputSchema`、新的回答輸入。
3. `packages/storage/src`：
   - `schema-migrations.ts`：新 migration；`MIGRATION_57_TIME_COLUMNS` 要含退役欄，`storedTimeTriggersCurrent` 用現行清單；先寫列再建 revision 觸發器。
   - `knowledge-page-service.ts`：`PAGE_COLUMNS`、`requestUpdate`、`answerSeen`、`answerRequests`、`writeVersion`、`markChecked`、token 編解碼與衝突重試、`sessionContext`。
   - `project-data-transfer.ts`：`TABLE_ORDER`、`PARENT_REFERENCES`、`EXTRA_PLANNER_COLUMNS`、`plannerColumns`、`knowledgePageIdOf`、`dependencyIssue`、`legacyUpdateRequestRow`、`planUpdateRequest`；刪掉 `mergedUpdateRequest`。
   - `stored-time-hashes.ts`（較早的遷移讀頁面）、`database-redaction.ts`（登記新表沒有自由文字）。
   - `database-schema.ts`、`project-data-export.ts`、`project-data-stored-lists.ts`、`project-deletion-service.ts`、`knowledge-page-deletion-service.ts`、`store.ts`。
4. `apps/server/src/routes/knowledge.ts`、`apps/mcp/src/server.ts`。
5. `apps/web/src`：`api/knowledge-pages.ts`、`stores/knowledge-pages.ts`、`KnowledgePagePanel.vue`、`KnowledgePagesBox.vue`、`KnowledgePageEditorDialog.vue`。
6. `docs/mcp-tools.md`、`docs/rest-api.md`、`docs/architecture.md`。

7. 測試與登記檔：E 段「既有測試」的表。

必測：A 表每一列 × 升級、整檔、串流；兩台不同時間升級；回答後匯入舊檔；schema 56 以下有隱藏提醒的資料庫；拼法不同又帶提醒偏好的舊檔；讀取和回答之間的請求 × 五種回答；重試 token；超過 10 個請求；`merge` 與 `newer-wins`；時鐘慢的一台；沒有 token 的儲存。
