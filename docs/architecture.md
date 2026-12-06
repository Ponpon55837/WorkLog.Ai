# 架構、資料契約與設計原則

Work Intelligence 的資料模型、Session metadata 契約、一致性保證、Project Recording Policy 與設計驗收基準。欄位格式與報告粒度的正式定義見 [Work record and report format v1](work-record-and-report-format.md)。

> 回到 [README](../README.zh-TW.md)（[English](../README.md)）

## 功能範圍

- Vue 3 + TypeScript + Vite Dashboard
- Node.js + TypeScript REST API
- Node.js 內建的 `node:sqlite` SQLite 儲存，避免額外 native binding；搜尋索引需要內建 SQLite 的 FTS5，查詢使用 `?NNN` 位置參數，`node:sqlite` 從 Node.js 24.7.0 起支援。最低版本為 Node.js 24.22.3：它是桌面 App 內建的版本，內建 SQLite 3.54.1 已修正 WAL-reset 問題；到了這個版本，store 用到的 `node:sqlite` 能力都一定存在，所以開庫只比對版本，不逐項探測能力。版本檢查（`assertNodeSqliteSupported`）把 `process.versions.node` 與 `MINIMUM_NODE_VERSION` 比較（約 1 µs，不讀磁碟、不執行 SQL），低於下限時以 `NODE_SQLITE_UNSUPPORTED` 拒絕並寫出最低版本；先行版本（例如 `24.22.3-rc.1`、nightly）依 semver 視為早於正式版，所以下限本身的先行版本也會被拒絕。它只放在資料庫存取的起點，而且都在任何副作用之前：一是 `WorkIntelligenceStore` constructor 的第一行，早於路徑檢查、建立資料夾或檔案與開連線，所以被拒絕時不會留下資料夾、0 byte 檔或 -wal/-shm，既有資料庫的內容與 mtime 不變，確認過的資料庫不見時也先回報版本而不是 `DATABASE_FILE_MISSING`；二是 checkout 的 `db:*`、`track`、`usage:report` 指令分派（`runDatabaseCli`），在任何指令執行之前，因此自己開 `node:sqlite` 的 redact、restore、maintain、repair-instants 都不會先寫備份、checkpoint、取鎖或寫 staging 檔；只有說明文字（頂層或子指令帶 `--help`／`-h`，與各指令解析器判定說明的規則相同）不檢查；三是 `pnpm eval:recall` 的 `evaluateRecallQuestions` 第一行，早於唯讀開啟來源、`backup()` 複製與建立暫存資料夾。背景服務另有兩處：`pnpm service:install` 在建立計畫、資料夾或服務設定之前檢查目前的 Node.js（服務會固定使用安裝時的 `process.execPath`）；`scripts/service-runner.mjs` 在啟動 `pnpm start` 之前用 `engines.node` 檢查它所在的 Node.js，不符時寫一行日誌後以結束碼 0 結束。選 0 是因為它是所有服務管理器都不會重啟的狀態：systemd 的 `Restart=on-failure`（包含 1.7 安裝、沒有新設定的 unit）、launchd 的 `KeepAlive` → `SuccessfulExit=false`（1.8 起寫入）、以及不會重啟工作的 Task Scheduler；非 0 會讓服務每 5 到 10 秒重啟一次、永不停止。1.8 以前安裝的 LaunchAgent 用 `KeepAlive true`，仍會每 10 秒重啟一次，直到重新執行 `pnpm service:install`。`pnpm service:restart` 會讀服務設定裡的 Node.js 並執行 `--version`，低於下限時拒絕重啟；doctor 與 `pnpm service:status` 也列出這個 Node.js，低於下限或無法執行時 doctor 列為錯誤並提示重新安裝服務。比較函式只有一份：`scripts/standalone/node-range.mjs` 的 `satisfiesNodeRange`，`pnpm bootstrap`（Node.js 與 pnpm 的下限）、standalone launcher、上述檢查點（服務設定與 runner 也在內）與 doctor 都用它（它只用 Node.js 內建模組，才能在 `pnpm install` 之前執行；server、MCP 與桌面的打包會把它併進 bundle；checkout 的 MCP build identity 也把它算進雜湊，改它會觸發重新連線提示）。所以 server、`pnpm start`、背景服務、桌面後端、MCP（含 plugin 的 `launch.mjs` 與 `.mcpb`）都會在 24.22.3 以前拒絕開庫；MCP 不會在啟動時結束，而是每次工具呼叫回報 `NODE_SQLITE_UNSUPPORTED`。例外是沒有 `node:sqlite` 的 Node.js（20.x，以及要加 `--experimental-sqlite` 旗標的 22.5–22.12）：CLI、server 與 MCP 在載入時就以 `ERR_UNKNOWN_BUILTIN_MODULE` 結束，到不了版本檢查，所以拿不到 `NODE_SQLITE_UNSUPPORTED`，MCP 也不會啟動；這時同樣沒有任何副作用。不經過檢查點的只有不在這些起點之後的程式：備份 worker 的匯出 store 由已通過檢查的 API server 以同一個 Node.js fork；App 的還原、維護、preflight 與 database-copy 只在桌面後端執行（Electron 內建 Node.js 24.22.3）；redaction 只能從 `db:redact` 進入；inspection（doctor 與首次設定的唯讀檢查）與 finalize-reminder 只唯讀開檔。doctor 把低於 `MINIMUM_NODE_VERSION` 的 Node.js 列為錯誤；版本夠新但 SQLite 受 WAL-reset 影響時（Node.js 連結舊版系統 SQLite）列為警告，判定與 `/api/health`、`/api/system/status` 用同一個 `getSqliteRuntimeStatus`。`engines.node` 是版本下限的來源；`MINIMUM_NODE_VERSION` 是第二份，因為 shared 會被打包、執行期讀不到根目錄 `package.json`，由測試確認與 `engines.node` 相同
- MCP stdio server：4 個依安全語義分類的 dispatcher 對應 55 個 operation，並提供 2 個 prompts（`finalize-work`、`synthesize-report`）；精簡 MCP resource 提供 operation index，每個 operation 的完整 schema、行為與原始 annotations 由對應 resource template 提供，詳見 [mcp-tools.md](mcp-tools.md)
- Reports：日報／週報／月報／季報／年報（日曆日期依請求的 `timeZone`，不帶時依 server 所在系統時區，回應附 `timezone`），包含期間摘要、上一期比較、主要完成事項、Verification、風險／決策、活動趨勢與來源證據；季報／年報以月份聚合趨勢
- 報告匯出：唯讀 dispatcher `work_read` 的 operation `work_export_report` 與 REST `/api/reports/export`，可輸出 Markdown 或 JSON
- 工作圖譜提供 tracked project 篩選、節點類型／預覽量／資料載入上限控制、節點詳細資料，以及依 viewport 渲染的 SVG virtualization
- 工作歷程可依關鍵字、專案與完成日期區間（系統時區）篩選；Session 面板可就地編輯主摘要與五段 workSummary
- 工作歷程、Knowledge 與報告來源證據支援 10／20／50／100／All；All 仍由 server cap（Session／證據 100、Knowledge 200），回應會以 `pageInfo.truncated` 明確標示並保留分頁導覽，前端清單則以 `VirtualList` 限制 DOM 渲染量
- 歷史 handoff 可先 preview/dry-run，再由使用者明確選取套用；pending、blocked、planning-only 不會自動匯入
- 中央 project registry：不往任何專案 repo 寫設定檔
- 永久刪除由獨立 `project-deletion-service.ts` 負責：先建立整份 checked snapshot，再以單一 SQLite transaction 刪除中央資料與搜尋索引；`store.ts` 只轉接，不提供 MCP 刪除工具
- 資料庫維護由獨立 `database-maintenance.ts` 與 CLI 執行：取得 SQLite 獨佔鎖、檢查 integrity、建立快照、`VACUUM`、`ANALYZE` 並重建檢索索引；結果只記錄維護時間、備份檔名、索引計數與安全錯誤分類
- Explicit opt-in / default deny：`unregistered`、`tracked`、`paused`、`ignored`
- policy gate 先於 handoff、Git、source 讀取
- raw handoff snapshot、events、changed-files metadata、changed-file lifecycle history、verification metadata
- explicit Knowledge：decision、pattern、gotcha、procedure、skill；可連結來源 Session、tags 與 references
- Knowledge audit history：保存 Knowledge 建立、更新、封存、恢復的不可變前後狀態快照與變更欄位
- deterministic Graph read model：Project、Session、Knowledge、Evidence、Changed File 節點與可追溯關聯
- Knowledge 維護：可編輯內容、標籤、references、類型，並可封存／恢復；封存不刪除資料，只從預設搜尋與 Graph 隱藏
- Graph UI：以關係圖、節點分布與關係類型呈現 tracked-only graph，並可從 Session／Knowledge 節點回到來源
- `idempotencyKey` 保證 finalize retry 不會重複建立 session
- 常駐知識頁（`knowledge-page-service.ts`）：每頁的每段引用來源 Session，保存為版本；新 Session 顯示為有新資料，可用不建立新版本的已檢查游標標記已評估內容；引用來源在儲存後修改、作廢或還原時以批次查詢獨立標示需要核對。檢查游標只保存同專案 Session id，隨知識頁匯出／匯入並在來源 Session 刪除時設為空；完成時間早於游標、但晚於頁面審查才進到本機的 Session（匯入、補登）以本機專用的收到修訂（`sessions.receipt_revision`）對照頁面的已審查修訂（`knowledge_pages.reviewed_through_revision`）找出，兩者都不匯出；它不是可搜尋文字，不納入 FTS 索引。版本清單（`knowledge-page-versions.ts`）只回這一頁的版本摘要（ID、版號、標題、作者、時間），以 `(version, walk_seq)` 游標分頁，只讀覆蓋索引 `idx_knowledge_page_versions_list`（migration 58），不讀任何版本的段落，也不推導頁面的新鮮度；頁面紀錄與新 Session 數只來自知識頁清單。單一版本的段落與它引用的來源由依 ID 的讀取（`getVersion`）提供，Web 顯示的每個版本（含目前版本）都走這個讀取。依 ID 的讀取另帶上一版的 ID（`previousVersionId`，版號比它小的最新一版，在同一個索引上 seek 一次），所以「與上一版比較」不依賴已載入的清單。清單與上一版的 seek 在 SQL 裡以 `INDEXED BY idx_knowledge_page_versions_list` 指定索引，計畫不取決於統計資料：同一張表上兩個以 `page_id` 開頭的索引，規劃器會依 `sqlite_stat1` 的估計選列數較少的那個；統計年齡不一（較新的索引在頁面長大後才分析，或較新的索引沒有統計而舊的有）時，它改走非覆蓋的 `(page_id, version)` 索引並回表讀段落，讀到的位元組約為 100 倍，VM 步數只多約 10%。`tests/storage/knowledge-page-version-plans.test.ts` 在六種統計狀態下驗證三條讀取的計畫，並量冷連線讀到的檔案位元組。讀取指定的索引都列在 `database-schema.ts` 的 `NAMED_READ_INDEXES`（表名與 migration 之後的定義；表的主鍵索引記 `origin: "pk"`），SQL 只能經 `throughIndex(索引, 別名)` 指定，名稱不在清單內就無法編譯；開啟資料庫時檢查 base schema 物件的同一次 `sqlite_master` 讀取也比對這些索引的名稱與定義（主鍵索引比對 `pragma_index_list` 的 origin），建立的索引缺少或形式不同時，在 migration 流程最後刪掉重建；主鍵索引不能重建，缺少時升級失敗。依 ID 清單讀列的語句（Agent 審查的 Knowledge 列、Knowledge 信任計數）以 `json_each(?) ids CROSS JOIN … INDEXED BY …` 由清單驅動，每個 ID 一次 seek，計畫不受 `sqlite_stat1` 影響；這個 SQLite 沒有編入 STAT4，`sqlite_stat1` 是規劃器唯一讀的統計。續頁的游標檢查與清單在同一個讀交易內，第一頁不開交易。清單不帶版本總數：`COUNT` 隨該頁歷史成長，只有刪除確認需要，由 `countVersions`（`GET /api/knowledge-pages/:id/version-count`）在確認前另外讀，刪除請求帶著這個數字（`expectedVersionCount`），刪除交易內重數不符時不刪除（409 `knowledge_page_changed`）；它數的是版本列，不是頁面的版號（匯入的歷史可以跳號，兩者不一定相等）。游標只檢查它所在那一列的版號：匯入撞號重新編號而改到那一列時回 `invalid_cursor`；Web 在任何資料變動後都重讀第一頁並丟掉已載入的較舊頁面，所以不會沿用匯入前的游標
- Knowledge 證據強度：`knowledge_feedback` 保存 Session 確認、推翻與手動確認，檢索排序會納入
- 洞察讀取路徑：熱點（`hotspot-repository.ts`）、檔案歷史（`file-history-service.ts`，以 `search_paths` 的檔名索引查出記錄過該路徑的 Session）、時間軸（`timeline-repository.ts`），以及推導的「一起修改」邊與最短關聯路徑（`graph-derivation.ts`，BFS）；推導結果只在讀取時計算，不寫回資料庫
- Session 圖表（`diagram-service.ts`）：Mermaid 原始碼寫入前遮蔽敏感資料，可作廢、不可刪除。Web 以 strict 模式延遲載入 Mermaid，渲染到 Shadow DOM 並套用 constructable stylesheet，所以不必放寬 CSP
- 預留 reports、evidence、knowledge、graph extension interfaces
- Production 模式由單一本機 HTTP server 在同一個 port 提供 REST API 與 build 後的 Web UI；開發模式仍分開使用 Vite 與 API。
- 根目錄 `package.json` 是唯一應用程式版本來源；REST health、MCP metadata 與 Web UI 共用該版本，並另回報資料庫 schema 版本。

## Web 資料流

- **狀態分兩種**：
  - 前端自己的狀態（篩選條件、選取中的 Session、對話框）放在 `apps/web/src/stores/` 的 Pinia setup store，一個領域一個 store。
  - 從 API 取得的資料由 Pinia Colada 的 query 管理：快取、同一個 key 的請求去重、`AbortSignal` 取消。
- **query key**：前綴集中在 `stores/query-keys.ts`。key 包含查詢讀取的所有參數（見 `worklog-web-code-style` skill §4），參數改變就是新的查詢，不手動 `refetch`。
- **對話框與表單狀態**：編輯器、作廢、確認框與 Toast 等狀態也放在 Pinia store，並提供 `$reset`；模組層級的 ref 只保留 `worklog-code-layout` skill 列出的例外。離開頁面時以 Pinia Colada 的 `cancelQueries()` 取消進行中的查詢。
- **寫入後的失效**：每個 mutation 宣告會影響哪些 key 前綴，成功後讓它們失效。Pinia Colada 只會重新載入目前有畫面在使用的 query。
- **即時更新**：schema 31 的 `change_revisions` 保存資料庫識別、專案資料 revision 與 Agent 讀取稽核 revision。`/api/events` 的 `changed` 與 `agent-reads-changed` 都不帶資料；前者讓使用中的查詢更新，後者只讓 `queryKeys.agentReads` 更新。分頁回到前景或 API 從離線恢復時，Web 會讓使用中的查詢更新，涵蓋資料庫維護、遮蔽及還原後的重新啟動。
- **網址是篩選條件的唯一來源**：`useRouteQuery` 讓網址與篩選 ref 雙向同步；`useListReload` 處理「篩選改變回到第 1 頁、搜尋 debounce」。
- **API 呼叫**：只有 `api/transport.ts` 會呼叫 `fetch()`；各領域的 API 模組（`api/projects.ts`、`api/sessions.ts`…）由 `api/client.ts` 組合。錯誤帶有機器可讀的 `code`，前端依 `code` 顯示目前介面語言的訊息。
- **離線判斷**：只有網路錯誤或不是 API 自己回的 5xx（例如開發模式的 proxy）才顯示「無法連線」；API 回傳的 JSON 5xx（包含 `database_busy`）不算離線。

## Web 介面語言與主題

- **i18n**：介面文字全部放在 `apps/web/src/i18n/locales/` 的 JSON 目錄，每種語系一份（`zh-TW.json`、`en-US.json`），依區域巢狀分組，以語意 key（例如 `common.refresh`、`projects.deletedBackup`）查詢；程式碼不寫介面文字。`t()` 只接受 `MessageKey`（`zh-TW.json` 的所有路徑），打錯或缺少的 key 在型別檢查就會失敗；目前語系缺字時退回繁中，再退回 key 本身。英文翻譯可寫成 `單數|複數`，依第一個數字參數選擇；同字異義用不同 key（`common.week` 是分頁 Week，`reports.unit.weeks` 是單位）。模組層級的標籤表與狀態對照（`utils/labels.ts`、`utils/status.ts`、路由 meta）保存 key 並在讀取時翻譯，所以切換語言不必重新載入頁面；`App.vue` 以語系作為頁面與 overlay 的 key，讓元件 setup 時產生的文字也一起更新。日期、星期與相對時間用 `Intl` 依目前語系格式化。語系以 BCP 47 代碼命名（`zh-TW`、`en-US`），直接用於 `Intl` 與 `<html lang>`。
- **不翻譯的資料**：Session、報告、Knowledge、Agent 輸出與 API 回傳的 `reason` 原樣顯示；`資料不足` 等資料標記以原文比對。後端與 MCP 的契約不受語系影響。
- **主題**：`packages/ui-tokens/tokens.css` 在 `:root` 定義深色色票，在 `:root[data-theme="light"]` 以同名 token 定義淺色色票（冷灰底、頁面約 87% 亮度而非純白，降低長時間使用的刺眼感）；元件只引用 token，不判斷主題。`composables/useAppearance.ts` 依偏好（跟隨系統／淺色／深色）設定 `<html data-theme>` 與 `lang`。`public/theme-init.js` 在 Vue 載入前先套用已儲存的主題，避免淺色使用者看到深色閃爍；它是同源檔案，因為正式模式的 CSP 不允許 inline script。Mermaid 圖表在主題改變時以對應的 Mermaid 主題重新繪製。
- **載入狀態**：`index.html` 在 Vue 掛載前顯示啟動畫面（樣式在 `base.css`，同源載入）。資料載入中時 `UiSkeleton` 顯示「正在載入…」與佔位列；分頁數量、清單標題與分頁列在資料第一次回來前不顯示，避免把「尚未載入」顯示成 0 筆。各 store 以 `xxxLoaded`（query 已有資料）判斷。
- **偏好設定**：主題、語言與編輯器選擇都由 `stores/preferences.ts` 存在瀏覽器 localStorage；儲存空間無法使用時只在本次瀏覽有效。

## 效能設計

- **門檻**：讀取路徑以工作量判定（1.8.0，#659）：`pnpm run test:work` 在 5,000 筆合成 Session 上量每個讀取案例的語句數、列數、位元組與 SQLite VM steps，對照 `packages/storage/bench/work-baseline.json`；規模基準以 S／M／L 三級的語句數與 VM steps 判定讀取是否隨資料量成長。毫秒門檻只留給成本不在 SQL 裡的操作（重操作、finalize 寫入交易、MCP runtime、重疊評分）。探針看不到的工作（`exec` 執行的 SQL、不是這個探針準備的語句、tag store、changeset、`serialize`／`deserialize`）判失敗，所以讀取路徑上的 SQL 都要經過 `prepare()`；FTS5 的內部寫入以寫入列數（`total_changes`）計入，合併策略以寫入後的 FTS5 段數計入。細節見 [testing.md](testing.md)「讀取工作量」。新增讀取路徑時要加上情境並寫進基準。
- **全文搜尋**：`search_fts` 與 `search_chunks` 用 `CROSS JOIN`，固定由 FTS 當外層迴圈。Raw handoff chunk 在 `search_chunks.content_hash` 保存正規化內容的 SHA-256，同一專案內重複片段只讓最早引用保留完整分數，其他引用降權。若用一般 `JOIN` 並加上可走索引的條件（例如 `doc_type IN (…)`），SQLite 會改以 `search_chunks` 為外層、對每一筆 chunk 重跑全文搜尋，在 5,000 筆 Session 時從約 5 ms 變成約 2 秒。
- **批次計算**：清單需要衍生資料時，依專案分組、一個群組查詢一次，再在記憶體中計算，不可以逐筆查詢（例如 Knowledge 的「可能過時」）。
- **一次分組**：報告趨勢等分桶計算用 `Map` 一次完成，不對每個時間桶重新掃描全部 Session。
- 更多規則見 [`worklog-backend` skill](../.agents/skills/worklog-backend/SKILL.md) §5。

### 儲存文字上的有界工作（1.6.27 盤點）

Agent 或 REST 觸發、工作量隨「儲存文字長度」或「呼叫端詞／路徑」成長的路徑，都限制「每一筆」的成本，而不是用固定總量截斷合法資料：每筆記錄（或每組樣式 × 檔案）能花的工作有上限，總量隨合法筆數線性成長；只有本來就有筆數上限的掃描（最新 2,000 筆 Knowledge、2,000 筆待辦）保留固定總量。超過單筆上限的記錄不讀、不比對，並告知呼叫端。上限的程式位置與理由寫在各常數旁（`list-search-scan.ts`、`applies-to-match.ts`、`outstanding-item-relevance.ts`）。在 20,000 個合成 Session、2,000 筆 Knowledge 的合法資料上，一般輸入沒有任何路徑截斷或警告，有固定總量的路徑最多用掉 20%。

| 路徑 | 呼叫端上限 | 儲存端上限 | 計費與停止訊號 |
| --- | --- | --- | --- |
| Knowledge／Session 列表 `q`（REST 列表、`work_search_knowledge` 嚴格搜尋與其他狀態計數、`work_list_sessions`） | 8 詞 × 200 字元 | 每筆被搜尋欄位最多 256 KiB（Knowledge）／4 MiB（Session），高於寫入上限允許的最大列 | `instr()` 取代 `LIKE`，每詞每位元組成本固定；總量隨筆數線性。超過單筆上限的列不讀，`warnings` 與 `searchSkippedRecords`（Web 列表顯示提示） |
| `work_recall`／`work_get_context` 路徑、寬鬆搜尋的路徑詞（`search_paths`） | 20 個 × 1,000 字元（寬鬆搜尋 5 個） | 每筆儲存路徑最多 4 KiB | `instr()`；超過的路徑不比對，recall `warnings`、寬鬆搜尋 `appliesToScanTruncated` |
| `appliesTo` 比對（寬鬆搜尋、檔案歷史、`knowledgeToReview` 第一階段） | 20 路徑 × 1,000 字元 | 最新 2,000 筆；讀入前 SQL 擋掉超過 `MAX_STORED_APPLIES_TO_JSON_BYTES` 的列；30 項 × 1,000 字元進入比對 | 每個字元操作計費，固定 20M 單位（有筆數上限）；JSON 解析 4 單位／字元；`appliesToScanTruncated`／`knowledgeToReviewTruncated` |
| `knowledgeToReview` 第二階段（之後的 Session） | 本次 changed files | 同專案之後的 Session；每筆 changed files 讀入上限約 1.2 MB | 所有候選共用一次掃描，每個不同樣式對每個 Session 比一次；每讀一筆先授予 3 倍一般成本（每 Session 最多 32 個不同樣式），總量隨 Session 數線性；`knowledgeToReviewTruncated` |
| 過時判斷讀取之後的 Session（1.6.28 起以索引解析） | —（儲存資料對儲存資料） | 同上 | 每次呼叫、每個專案建一次「之後改過的不同路徑」索引（重複的儲存路徑只正規化一次；要解析超過兩個樣式時再依路徑段歸檔），每個 `appliesTo` 項目每次呼叫只解析一次：一般路徑只測試含其最少見路徑段的路徑與其尾段本身，glob 只測試含其前綴或後綴完整路徑段的路徑（沒有時才測試所有不同路徑），判斷仍用原本的比對規則。兩個固定上限：讀入索引 2,200,000,000 單位（合法最大 5,000 × 50 個不同路徑用 7.1 億，開發機到上限最多約 2.4 秒、380 MB；1.6.29 實測最長的 1,000 字元路徑：每個 Session 200 個不同路徑，約 800 個 Session 到上限，1.6 秒、行程峰值 RSS 330 MB）、解析樣式 300,000,000 單位（一般約 1M；含大量候選的目錄項目，一頁 50 筆在 2,000 × 50 個不同路徑上需要 5,000 萬到 1.5 億；以每單位約 4 ns 估計到上限約 1.2 秒）；到上限時受影響的項目標 `stalenessUnchecked` |
| 送出 Knowledge 候選時的重疊提示（`work_submit_knowledge_candidates`、REST 候選送出） | 本次送出的候選 | 同專案最新 1,000 筆 Knowledge 與 1,000 筆候選，內文各取前 4,000 字元 | 每筆既有記錄只斷詞一次；筆數與每筆長度都有上限，不另設預算；只寫提示，不改其他資料 |
| finalize／context 的相關未結項（`relatedPending`） | 24 詞、20 路徑 | 最多 2,000 筆候選；changed files 每個來源 Session 讀一次 | 每筆候選評分前計費（50M 單位）；`truncated` |
| FTS `MATCH`（recall、search、寬鬆搜尋） | 32 個 token | 索引驅動 | 與符合文件數成正比，不隨儲存文字長度重試 |
| 回傳記錄的 JSON 欄位解析、metadata backfill 預覽、圖譜、時間軸、熱點 | 分頁或日期範圍 | 與合法歷史筆數成正比 | 未另設預算；見 1.6.27 發行說明「未納入」 |

### 有界查詢：固定視窗一覽

有些讀取只看「最新 N 筆」，再在 Node.js 裡過濾。這類固定視窗已逐一列在 `packages/storage/src/query/window-registry.ts`，下表由 `tests/storage/window-registry.test.ts` 與該登錄表逐列比對。後端重新設計（1.8.0，issue #659）以這張表追蹤每個視窗的停止訊號、是否能續讀，以及哪一個階段移除。階段 3 結束時，表中只留下附理由、刻意保留的項目。

「現行停止訊號」為「精確」的視窗只限制工作量，不限制答案：例如 `search.continuation` 只在前 100 筆排序結果內依接續關係調整順序，其後的結果照原排序全部回傳。「無」表示讀取被截斷時回應沒有任何訊號；階段 1 結束時只剩 `search.weightedReferences`（階段 2 處理）。

<!-- window-registry:start -->
| 視窗 | 位置 | 上限 | 現行停止訊號 | 可續讀 | 移除階段 |
| --- | --- | ---: | --- | --- | --- |
| `attention.sources` | `attention-service.ts` `SOURCE_LIMIT` | 200 | 舊旗標 | 否 | 階段 3 |
| `report.sessions` | `report-service.ts` `REPORT_SESSION_LIMIT` | 200 | 舊旗標 | 否 | 階段 3 |
| `page.lateSessions` | `knowledge-page-service.ts` `LATE_CANDIDATE_LIMIT` | 200 | 舊旗標 | 是 | 階段 3 |
| `knowledge.appliesTo.scan` | `applies-to-match.ts` `APPLIES_TO_SCAN_LIMIT` | 2,000 | completeness | 否 | 階段 3，階段 1 加標記 |
| `outstanding.relatedPending` | `outstanding-item-service.ts` `RELATED_PENDING_CANDIDATE_LIMIT` | 2,000 | 舊旗標 | 否 | 階段 3 |
| `candidates.overlap` | `knowledge-candidate-overlap.ts` `OVERLAP_SCAN_LIMIT` | 1,000 | completeness | 否 | 階段 3，階段 1 加標記 |
| `relatedWork.postings` | `related-work-service.ts` `POSTING_LIMIT` | 1,000 | 舊旗標 | 否 | 階段 2 |
| `knowledge.breadth` | `knowledge-breadth.ts` `BREADTH_SCAN_LIMIT` | 200 | 舊旗標 | 否 | 階段 3 |
| `agentReview.snapshot` | `agent-review-service.ts` `MAX_SNAPSHOT_ITEMS` | 500 | 舊旗標 | 否 | 保留 |
| `cleanup.snapshot` | `outstanding-cleanup-service.ts` `MAX_SNAPSHOT_ITEMS` | 10,000 | 舊旗標 | 否 | 保留 |
| `search.weightedReferences` | `search-repository.ts` `WEIGHTED_REFERENCE_ROW_LIMIT` | 2,000 / 100 | 無 | 否 | 階段 2，階段 1 加標記 |
| `search.continuation` | `search-repository.ts` `CONTINUATION_WINDOW` | 100 | 精確 | 否 | 保留 |
| `graph.pathSearch` | `graph-path-search.ts` `PATH_SEARCH_BUDGET` | 1,000 | completeness | 否 | 保留 |
| `graph.pathSearch.scan` | `graph-path-search.ts` `PATH_SEARCH_BUDGET` | 20,000 | completeness | 否 | 階段 2 |
| `graph.pathDerived` | `graph-builder.ts` `PATH_SEARCH_LIMITS` | 500 / 200 | completeness | 否 | 階段 2 |
| `context.supplementLinks` | `context-recall-service.ts` `CONTEXT_SUPPLEMENT_ITEMS_PER_SOURCE` | 2 | completeness | 否 | 階段 2 |
| `candidates.existingTitles` | `knowledge-candidates.ts` `EXISTING_KNOWLEDGE_CHAR_CAP` | 12,000 | 舊旗標 | 否 | 保留 |
| `attention.pages` | `knowledge-page-service.ts` `newest 200 Knowledge pages (attentionPages)` | 200 | 舊旗標 | 否 | 階段 3 |
| `cleanup.completedAfterRequest` | `outstanding-cleanup-service.ts` `COMPLETED_AFTER_REQUEST_LIMIT` | 10 | 舊旗標 | 否 | 保留 |
| `candidates.existingTitleLists` | `knowledge-candidates.ts` `EXISTING_KNOWLEDGE_LIMITS` | 300 / 100 / 50 / 30 | 舊旗標 | 否 | 階段 3，階段 1 加標記 |
| `page.contextSessions` | `knowledge-page-service.ts` `CONTEXT_SESSION_LIMIT` | 60 | 舊旗標 | 否 | 階段 3 |
| `report.inProgress` | `report-service.ts` `REPORT_IN_PROGRESS_LIMIT` | 20 | 舊旗標 | 否 | 保留 |
| `sessions.searchRowBytes` | `list-search-scan.ts` `SESSION_SEARCH_ROW_BYTES` | 4,194,304 | completeness | 否 | 保留 |
| `search.pathRowBytes` | `list-search-scan.ts` `PATH_SEARCH_ROW_BYTES` | 4,096 | completeness | 否 | 保留 |
<!-- window-registry:end -->

欄位說明：

- **現行停止訊號**：視窗被打到時，呼叫端現在會看到什麼。「舊旗標」是各路徑原有的欄位（`truncated`、`coverage.partial`、`omitted`、`existingKnowledgeOmitted` 等）；「無」表示視窗被打到時結果沒有任何標示。
- **可續讀**：呼叫端能否從視窗之後繼續讀。目前只有改用游標的圖譜與知識頁的「之後的 Session」可以。
- **階段 1 加標記**：視窗在階段 1 先加上 `completeness: partial`，讓「找不到」不再被誤讀成「不存在」；視窗本身在後續階段才移除。
- **保留**：`agentReview.snapshot`、`cleanup.snapshot`、`cleanup.completedAfterRequest`、`report.presentationHistory`、`search.continuation`、`candidates.existingTitles` 是刻意的批次大小、取樣或排序視窗，不會漏掉未列入的資料，或已用明確欄位回報，理由寫在登錄表。

沒有列入登錄表的上限有三類：

- 純顯示上限（`context-recall-service.ts` 的 `RECENT_DECISION_LIMIT`、`report-service.ts` 的 `REPORT_PENDING_DECISION_LIMIT`）只決定一個區塊最多顯示幾筆，已在 `tests/storage/fixtures/query-contract-allowlist.json` 標明並附理由；其餘每一個查詢上限都必須對應登錄表的一列，由 `tests/storage/window-registry.test.ts` 交叉檢查。
- 寫入端上限（例如 `MAX_PARSED_CHANGED_FILES` 200、`MAX_STORED_APPLIES_TO_ENTRIES` 100、`MAX_MENTIONS` 50）限制的是輸入，不是讀取。

### 讀取計量（meter）：三種形式

有些讀取必須在 Node.js 裡逐筆決定候選（例如關聯的另一端是否已作廢、是否屬於追蹤中的專案），SQL 無法只回傳合格的列。這類讀取以 `ReadMeter` 限制讀入的原始列數（`query/link-candidates.ts` 的 `readBounded`：每決定一列扣一，接受或略過都算），計量值一律由呼叫端已有的上限推得，不另設常數。只有下面三種形式，其他地方不得新增計量：

| 讀取種類 | 計量 | 用完時 | 存續 |
| --- | --- | --- | --- |
| 游標清單的一頁（Session 關聯頁、時間軸的關聯列、圖譜的關聯候選與作廢 Session） | 這一頁的列數上限（`limit`；圖譜是節點上限 `pageSize`） | `partial`、`work_budget`，帶 cursor；頁面可能很短或是空的 | 關聯：到階段 2 的有效鄰接投影。圖譜的作廢 Session：不移除，空頁只會出現在範圍內連續超過一頁計量的作廢 Session 都沒有有效 Knowledge 時 |
| 自帶列數上限的單次讀取（context 補充的 parent／related） | 該上限，加上呼叫端讀取前就能指名的列：每個 Session 區段裡的 Session ID（已顯示或已省略，fit 之後可能改變是否排除），以及同一次 context 中先前讀取取得的候選，每個索引範圍一次。這些候選照樣保留，但不計入上限：只有 id 不在這個集合裡的列才算一筆，算過後加入集合，所以同一鄰居的第二列不占名額；選擇與計數只在 fit 之後的單一挑選迴圈進行；Knowledge ID 不是關聯端點，不計 | `partial`、不可續讀，獨立視窗 `context.supplementLinks` | 同上 |
| 證明搜尋（最短路徑） | 登錄表中的預算，數值經實測 | `partial`、不可續讀，列出每個用完的預算 | 保留 |

時間軸的關聯列：串流（Session 依完成時間、Knowledge 事件依發生時間，鍵為 `(at, source_rank, walk_seq)`）每送出一個 Session x，就取 x 的四個關聯索引範圍（`all`）的候選，接受另一端是串流中較早出現的 Session（未作廢、在範圍與讀取的專案內）的關聯，列在 x 之後，排序子鍵是關聯的 `walk_seq`。所以每條關聯只在它較舊的一端出現一次。`continues` 通常由較新的 Session 指向較舊的，但沒有規則禁止反向，所以四個範圍都讀，而不只讀「子 Session」範圍。整頁共用一個計量（`limit`）；x 的下一條合格關聯還沒找到就用完時，這一頁停在最後決定的位置 `(x 的鍵, 子鍵)`，串流中排在後面的列都不送出。cursor 指向 Session 時，下一頁先接著讀 x 的關聯；x 已不在串流中（作廢、改了完成時間）時略過。整頁的候選由一次讀取取得（`anchoredLinkCandidates`，`query/link-candidates.ts`）：頁面可能列出的 Session 依頁面順序以 `json_each` 帶入，四個範圍各一條語句（`INDEXED BY` 固定索引），依（Session 在清單的序位, 關聯 `walk_seq`）合併，隨頁面消耗逐列拉取，每條語句以 `LIMIT 計量剩餘 + 1` 為上限。所以每頁讀關聯的執行次數是 0、4 或 8（cursor 指向 Session 時，那個 Session 另讀一次），與頁面上的 Session 數無關；每頁最多比逐一讀取多讀三列（另外三個範圍各一個頭）。語句只宣告 `ORDER BY a.rowid`：加上 `l.walk_seq` 會讓 SQLite 把所有 Session 的關聯放進暫存 B-tree 排序，所以序位內的順序來自索引範圍，讀取時逐列檢查，順序不對就丟出錯誤。

時間軸是 live paging：每一頁讀資料庫當下的內容，不保留快照（SQLite 不能在 HTTP 請求之間保留快照，唯一的變更訊號是全域資料版本，用它拒絕 cursor 等於任何無關寫入都讓時間軸重讀）。契約：一列關聯的兩個 Session 是讀這一頁時串流中的 Session，兩者都排在這一列之前；讀者邊分頁邊遇到寫入時，可能沒拿到較新的一端（新增、恢復作廢或更正完成時間後，進入讀者已經過的位置），這表示副本已過期。Web 的時間軸 store 把 server 的 `changed` 事件當成「已累積的頁過期」：第一頁的 query 被 invalidate，新的第一頁讓 `useCursorPages` 從頭開始。

Web 的游標列表（`useCursorPages`：時間軸、Session 關聯、Knowledge 候選、Agent 審核過的候選與 Knowledge）一個動作只送一個請求：server 已限定一個請求的工作量（最多列出 `limit` 列、檢查 `limit` 個候選，並回傳原因與 cursor），client 不再迴圈。cursor 只在回應到達時前進，所以進行中被中止的請求不改變 cursor，下一次動作重送同一個 cursor；沒有取消鈕、次數上限或 `examined` 欄位。一頁沒有列但有 cursor 時（第一頁也一樣），列表顯示「這次檢查的資料列沒有可列出的項目」並提供同一個「載入更多」，不會自動再送請求。時間軸一頁的列是 Session、Knowledge 事件與關聯列，store 把它們攤成一列一個項目，所以只有關聯列的一頁也算有進度。代價：階段 2 之前，一個有 20,000 個不合格鄰居的 hub 要按 40 次才能經過；階段 2 的鄰接範圍會移除這些空頁。

圖譜（`work_get_graph`、`GET /api/graph`、`graph-builder.ts`）是一條 keyset 走訪（`graph.walk` 游標，版本 4；第八輪對調作廢與未引用兩步的階段編號，所以從沒發佈過的版本 3 升到 4，開發版留下的版本 3 cursor 回 `invalid_cursor`，不會被解成別的階段）：位置是 `[階段, 專案序位, at, seq, 段, 子 at, 子 seq]`。階段依序是專案節點（依專案 ID 順序）、Session（各專案依 `(completed_at, walk_seq)` 由新到舊，以 `mergedInKeyOrder` 惰性合併）、沒有有效 Session 的 Knowledge（掛在專案下）。最後這一段分兩步，各自由一個部分索引精確回答，讀到的每一列都會列出：先依作廢 Session 的 `walk_seq` 由新到舊（`idx_sessions_project_voided_walk`）列出仍掛在作廢 Session 下的有效 Knowledge（批次讀取，同 Session 階段），再列沒有引用 Session 的 Knowledge（`idx_knowledge_project_unattached`，依 `(updated_at, walk_seq)` 由新到舊，各專案惰性合併）。Knowledge 是否在範圍內只看它自己的專案，每個階段與 totals 都用這一條規則，所以 totals 的 Knowledge 數等於整條走訪列出的數目，每筆只列一次。父節點只有一條規則，任何範圍都相同：它引用的 Session 是有效 Session 時掛在那個 Session 下，否則掛在自己的專案節點下。**Knowledge 只會引用自己專案的 Session 或不引用（migration 61 `knowledge-own-session`）**，引用有兩欄：`session_id`（它來自的 Session）與 `last_confirmed_session_id`（最後確認它的 Session）。1.7 起的寫入不會寫入其他專案的 Session，但 1.4–1.6 的匯入沒有檢查，`knowledge.session_id` 只是單欄外鍵、`last_confirmed_session_id` 沒有外鍵，1.7.x 既不清理也照樣匯出，所以 1.4 到 1.7.x 的資料庫與它們的匯出檔都可能有這種列，也可能有引用不存在 Session 的懸空引用（外鍵關閉時寫入）。**升級到 1.8 時兩欄的這兩種引用都會被移除：`session_id` 變成 NULL；`last_confirmed_session_id` 變成 NULL，`last_confirmed_at` 也一起變成 NULL，所以這筆讀起來是「之後沒有確認過」，而不是「那個時間手動確認過」（只有時間、沒有 Session，正是手動確認的存法）。Knowledge 本身、它的專案與內容、取代它的 Knowledge 與稽核紀錄都保留，被移除的值無法復原**（升級前自動備份的檔案仍有，直到備份保留規則把它刪掉）。有引用被移除的 Knowledge 筆數記在 `schema_migrations.report`（`knowledgeSessionCleared`，兩欄合計一個數）。**規則只寫一次**：`knowledge-own-session.ts` 的 `FOREIGN_SESSION_CITATIONS_SQL` 是一段查詢，對 `knowledge` 表中引用其他專案或不存在 Session 的每一列，回傳 `id` 與三個欄位清除後的值；判斷式與觸發器是同一段文字（`citesForeignSessionSql`）。migration 61 以一個 `UPDATE … FROM` 把這段查詢的結果寫回，耗時與第十輪的單一 UPDATE 相同（合成資料 50 個專案，交易內執行後還原、7 次中位數：10 萬 Session／2 萬 Knowledge（L 級）12 ms，100 萬／20 萬 146 ms），記憶體固定（+4 MB）（第九輪的共用 JS 函式把全部 Session 讀進 Map：L 級 340 ms、+59 MB，10 倍 L 約 4 秒、+712 MB）。**匯入 1.4 到 1.7.x 的匯出檔時執行同一段查詢**（`clearFileForeignSessionCitations`）：檔案的 Session 以一個 prepared INSERT 逐列放進一個暫存表（寫完再建索引），WITH 子句把它命名為 `sessions`；每筆 Knowledge 則以參數綁成一列名為 `knowledge` 的 VALUES，執行同一段查詢。沒有批次，也不用位置把結果對回檔案的列，所以不會有批次邊界漏列或對錯列（graph 紅隊第十一輪 M1）。查詢清空哪些欄位，就只把檔案那一列的這些欄位設成 NULL；其他欄位維持檔案原本的文字，不換成經過 SQLite 往返的值（第十一輪 L1：Session id 含孤立代理字元時，往返後的值對不上檔案的 Session，原本可以匯入的列變成衝突）。暫存表用完即刪。App 與 CLI 用串流方式讀檔，列上只留匯入計畫用到的欄位，其餘放進暫存檔；規則讀寫的四個欄位（`KNOWLEDGE_CITATION_RULE_COLUMNS`）由規則自己列入這份清單，不依賴其他用途的欄位清單（第十一輪 L2），等價矩陣也走這條串流路徑。這一步的成本（合成、匯出檔形狀的列，第十一輪的分批寫法對本輪）：L 級 125–134 ms 對 110–144 ms，峰值記憶體 +17 MB 對 +10 MB；10 倍 L 1.37–1.41 秒對 1.26–1.34 秒，峰值記憶體 +102–103 MB 對 +75–78 MB。所以升級與匯入不可能對同一列有不同判斷；空字串、大小寫不同或前後有空白的 id 都依 SQLite 的文字比較，不等於任何 Session。依檔案自己的 Session 判斷，引用其他專案或檔案中不存在的 Session 時以相同方式移除，Knowledge 與取代它的 Knowledge、稽核紀錄照常匯入。preview 與匯入結果以 `knowledgeSessionCleared` 回報這次匯入會從本機拿走引用的 Knowledge 筆數：新增的列都算（檔案帶來的引用被移除）；以較新者覆蓋的列，只在本機那一列原本在被清除的欄位有引用時才算；略過、保留本機或衝突的列不算（同一份檔案再匯入一次不寫入，也不回報；graph 紅隊第十輪 L4）。專案的匯出檔包含該專案全部 Session，所以檔案中找不到的 Session 一定是其他專案的或不存在。檔案中屬於自己專案、但本機資料庫把同一個 Session ID 記在另一個專案下時，是 ID 衝突而不是舊資料，照舊列為衝突（「上層資料屬於另一個專案。」）。**Session 永久刪除用同一個原則**：刪除最後確認某筆 Knowledge 的 Session 時，`last_confirmed_session_id` 與 `last_confirmed_at` 一起清除（1.7.31 到第十輪只清前者，留下的時間會被當成手動確認；graph 紅隊第十輪 L1）；匯入時檔案中引用本機已永久刪除 Session 的列也一樣，撤回手動確認而要還原的 Session 確認，其 Session 已不存在時同樣不還原時間。手動確認的列本來就沒有 `last_confirmed_session_id`，不受影響。之後判斷這筆 Knowledge 是否可能過時，從 `created_at` 算起（`knowledge-review-hint.ts`），所以完成時間落在建立與原確認之間的 Session 也可能讓它需要重新確認；Web 的刪除對話框（zh-TW／en-US）與使用手冊都寫明這點（第十一輪 L3）。這個版本以前刪除 Session 時留下的「只有時間」的列，與手動確認無法區分，維持原樣。第十輪以前規則只涵蓋 `session_id`，由 1.7.x 升級的 1.8 資料庫，它自己的匯出檔無法完整匯入另一台 1.8（graph 紅隊第九輪 M1）。之後由兩個 trigger（`trg_knowledge_session_project_insert`、`_update`）在資料庫層拒絕任何寫入路徑在任一欄再產生這種引用，插入 Knowledge 或改 `session_id`、`last_confirmed_session_id`、`project_id` 時每個有值的引用欄多一次主鍵查找。所以走訪不需要為這種列另設一步。第二到第七輪紅隊每一輪都在那一步找到沉默漏列或重複（它依其他專案的 Session 與 tracked 狀態決定一筆 Knowledge 的位置；第七輪：被引用的專案中途暫停，4 筆全漏；中途開始追蹤，4 筆各列兩次），這一輪連同它的語句、續頁的錨點查詢（`ANCHOR_PROJECT_SQL`、reason `anchor_deleted`）、計數器（`FOREIGN_STEP`、`FOREIGN_FROM`）與只有它用到的兩個 `NAMED_READ_INDEXES` 項目一起刪掉，它每條走訪檢查範圍內全部已掛 Session 的 Knowledge 一次的成本也一起消失。**頁與頁之間資料改變時的保證：**整條走訪都 tracked 的專案，它的 Knowledge 只要自己那一列與引用的 Session 都沒被改動，就會列出，不論其他專案被暫停、忽略、開始追蹤或永久刪除。引用的 Session 被作廢或永久刪除時，這筆移到後面的步驟，仍會列出；走訪已經列過它時會再列一次，節點 ID 相同。每次移動都可能再列一次，所以 Session 先被作廢、再被永久刪除時，同一筆在一條走訪中最多列三次（Session、作廢 Session、未引用 Session 各一次）。這只影響顯示，Web 依 id 合併。只有一種改動會讓它不出現：作廢的 Session 在 Session 階段走過它的位置之後被還原，這個 Session 與它的 Knowledge 都不在這條走訪裡，和任何在 cursor 之前出現的列一樣。步驟的順序（Session、作廢 Session、未引用 Session）就是為了讓作廢與刪除都往後移；後兩步順序相反時，刪除一個走訪還沒走到的作廢 Session 會讓它的 Knowledge 沉默漏列（合成資料：8 筆漏 2 筆，最後一頁仍是 complete；graph 第八輪）。專案節點那一段的位置是 ID 順序中的序位。走訪途中每有一個 ID 排在目前位置之前的專案離開或加入 tracked 集合，就少列或重列一個專案節點（一次暫停 3 個就少 3 個）。有 Session 或 Knowledge 的專案會在後面以 context 補回；沒有內容的專案節點可能整條走訪都不出現。專案依 ID 而不是 `listTrackedProjects` 的順序（`updated_at` 由新到舊），因為每次寫入都會更新專案的 `updated_at`，頁間的一般寫入就會重排清單（第六輪以前依 `updated_at` 順序，沒有內容的專案節點在 160 次走訪中 68–71 次整條走訪都不出現；graph 紅隊第六輪 L1）。Session 關聯邊的另一端可能不在這條走訪裡（另一個專案中途被暫停），依 id 合併時忽略端點不存在的邊；Web 只畫兩端都在的邊。1.8 第一輪曾逐列讀專案的全部有效 Knowledge 再判斷是不是孤兒，掛在有效 Session 下的那些也扣計量，走訪結尾因此出現約「有效 Knowledge 數 ÷ 節點上限」頁的空頁（graph 紅隊 H2）。一個 Session 內依序是變更檔案、有效 Knowledge（`idx_knowledge_session_active`，由新到舊）、未作廢 Evidence（`idx_evidence_session_live`，`(captured_at, walk_seq)` 由舊到新；Evidence 的 `walk_seq` 由 migration 59 加上）與 Session 連結（時間軸共用的 `anchoredLinkCandidates`）。四條規則：Session 只在放得下它的專案節點的那一頁開始（所以每個 Session 的 `contains` 邊、每個專案層 Knowledge 的 `has_knowledge` 邊都會送到）；只有送出東西或決定了一個連結候選之後，cursor 才移進 Session 內；節點上限至少 3、邊上限至少 2，所以頁面永遠有進度；連結邊不算在邊上限內，連結候選與走過的作廢 Session 共用一個計量（節點上限），用完時 `partial`、`work_budget`。Session 的本體、Knowledge、Evidence 與連結以批次讀取（第一批 4 個 Session，之後每批加倍），每批每種一次讀取，所以一頁的執行次數隨頁面 Session 數對數成長，不隨歷史成長。沒有 cursor 就是走訪的第一頁；totals 只在第一頁計算（首頁的不重複檔案數仍掃描每個 Session 的變更檔案，階段 2 的 `session_paths` 取代）。`truncation` 的兩個旗標最多一個為真，且恰好在 `completeness` 為 partial 時有一個為真。`includeDerived` 的「一起修改」邊只由這一頁的 Session 推導，不另外讀取。

檔案歷史（`work_get_file_history`）的 `recent` 是內嵌的 `Page`：一個路徑的 Session 依 `(completed_at, walk_seq)` 由新到舊排序（display 類，`fileHistory.sessions` 游標綁定專案與正規化路徑）。第一次讀取同時算出整段歷史的 `totals` 與 `attention`，仍讀入該路徑的全部 Session（階段 2 以 `session_paths` 的聚合取代，已列為已知違規）；帶 cursor 的呼叫是一次 keyset 查詢，只回傳 `file_history_page` 這一頁，不重算 totals 與 attention。列出的每個 Session 的待處理未結項只讀它顯示得到的列：每個 Session 一次 `ORDER BY position, id LIMIT n` 的索引查找（n 是文字層級表裡最多顯示的項目數，目前 2），加上同一批 Session 一次 `GROUP BY source_session_id` 的 `COUNT(*)`，只用 `idx_outstanding_items_project_status` 回答（不讀資料表）；`pendingItemsOmitted` 是計數減去顯示數，路徑的 `totals.pendingItems` 也讀同一個計數。回傳的列數最多是「Session 數 × n」加上每個 Session 一列計數；計數的工作量是這些 Session 的索引項目數（和時間軸的 totals 一樣），若 C4 顯示它超過門檻，改存計數是階段 2 的事，不在這裡設上限。

### 游標分頁：範圍與游標是同一個界線（1.8.0，#659 查詢契約第 1 點）

keyset 清單的一頁只讀索引上的一段範圍。清單同時有「第一個排序欄位的範圍」（例如 Sessions 的 `from`／`to` 是 `completed_at` 的 `[開始, 結束)`）與 cursor 時，兩者都在限制同一段範圍：在由新到舊的清單裡，範圍的結束與 cursor 都是「從某個位置之後的列」，兩個條件的交集就是較後面那個位置之後的列。所以讀取端不自己寫範圍條件，而是交給共用的 keyset helper（`packages/storage/src/query/keyset.ts` 的 `keyBoundsSql`；`planKeyset` 從 `KeysetRequest.range` 取範圍），由它在每一側只寫一個條件：cursor 在範圍內時只寫 cursor 的 row value（`(completed_at, walk_seq) < (?, ?)`），範圍的結束已被它蘊含；cursor 在範圍的結束或之後（例如被竄改）時只寫範圍的結束，cursor 已被它蘊含。另一側（由新到舊時是範圍的開始）只有一個條件，照常是純量。兩個位置的先後在 Node.js 裡比較；helper 只接受符合欄位種類的界線值（`cursor-codec.ts` 的 `assertKeyValue`：`timestamp` 是標準時刻文字、`integer` 是安全整數），其他值直接丟出錯誤。同一種類的值屬於同一個儲存類別，而且是 ASCII 文字或整數，這時 JavaScript 的 `<` 就是 SQLite 的 BINARY 順序。跨類別（SQLite 把所有數字排在文字之前）或非 ASCII 文字（SQLite 比 UTF-8 位元組，JavaScript 比 UTF-16 碼元：SQLite 認為 U+FFFF 在 U+1F600 之前，JavaScript 相反）時兩邊順序不同，比錯會靜默選錯列，所以不接受。不做「與 SQLite 完全相同的比較函式」：參數和欄位比較時還會套用欄位的親和性（affinity）與定序（collation），Node.js 端拿不到這些資訊，限定種類才是能保證的前提。

範圍也是 cursor 身分的一部分：`KeysetQuery`（`filter` 與 `range`）整個雜湊進 cursor，讀 cursor 時用同一個查詢比對（`readKeysetCursor`、`resumeCursor`；`planKeyset` 與 `finishKeyset` 直接拿 request），所以帶範圍 A 取得的 cursor 用在範圍 B 會回 `invalid_cursor`（`other_query`），讀取端不必、也不再把範圍另外寫進 `filter`。沒有端點的範圍與沒有範圍相同。Sessions 游標清單的三個完成時間條件因此不在 `filter` 裡（它們就是 `range`）；時間軸的 `filter` 只剩專案，範圍以時刻（`start`、`end`）綁定，同一組時刻在不同時區寫法下是同一個清單。

為什麼必須如此：同一側有兩個條件時，SQLite 只拿其中一個界定索引範圍，另一個逐列檢查。每頁的成本和深度（範圍結束到 cursor 的距離）成正比，和資料總量無關。合成資料實測（2 個專案各 20,000 筆，共 40,000 筆 Sessions；頁大小 5；Sessions 全專案游標清單帶 `from`／`to`）：第 500 列之後的一頁 5,289 VM 步，第 10,000 列之後 100,288 步，第 30,000 列之後 300,288 步（約每列 10 步）；同一深度（第 500 列之後）在 2,000 筆 Sessions 的資料裡是 5,290 步。整條走訪因此是平方級；查詢計畫、回傳列數與暫存 B-tree 檢查都看不出來。合成一個界線後任何深度都是約 300 步。專案範圍的 Sessions 以前不退化只是規劃器自己選了 cursor；現在同一側只剩一個條件，沒有選擇。

- 沒有範圍的清單：多欄同方向的 cursor 條件與修改前逐字相同（`AND (a, b) < (?, ?)`）。單欄的 walk 清單（Sessions 與 Knowledge 的 walk、outstanding ids、Session 關聯）從一個值的 row value `AND (c) < (?)` 改寫成純量 `AND c < ?`：SQLite 把一個值的括號讀成同一個純量比較，語意與計畫相同；`key-range-bounds.test.ts` 對這 4 個清單在 store 統計與 `ANALYZE` 後比對兩種寫法的 `EXPLAIN QUERY PLAN`。
- 時間軸的每個來源（`timeline-repository.ts` 的 `sourceSql`）的鍵是 `(時間, 來源排序, walk_seq)`，來源排序在一個來源內是常數，不是索引欄位。helper 讀 cursor 時把常數先比較掉：來源排序比 cursor 的低，表示這個來源在 cursor 那一刻的列都在它之後（`時間 <= ?`）；比 cursor 的高，表示都在它之前（`時間 < ?`）；相同時才比 `(時間, walk_seq)`。所以每個來源都只拿索引欄位界定範圍。
- Session 來源的範圍是「完成於開始之後、開始於結束之前」（重疊），結束寫在 `COALESCE(started_at, completed_at)` 上，不是排序欄位的界線；它的排序欄位只有範圍的開始與 cursor。
- Sessions 清單的三個完成時間條件（`completedIn`、`completedAfter`、`completedBefore`）先合成一個範圍（`calendar-range.ts` 的 `intersectInstants`：最晚的開始、最早的結束），頁碼清單與走訪也用它，所以 `completed_at` 每一側只有一個條件。
- 驗收一律包含「日期範圍＋深頁游標」：`tests/storage/keyset.test.ts`（helper 選出的列與分開寫的範圍＋cursor 條件逐一相同，含空範圍、開放的一端、cursor 在範圍外、等值邊界、同一時刻的列與常數欄位）與 `tests/storage/key-range-bounds.test.ts`（Sessions 與時間軸的逐頁結果、每一側一個條件、索引範圍由 cursor 界定）。

## 設計原則與驗收基準

以下需求來自實際用 MCP 回填既有 handoff 的使用經驗，作為目前版本的設計與驗收基準：

1. **分離執行與驗證狀態**：Session 以 `executionStatus: "completed"` 表示 finalize 已完成；它與 verification 分開。changedFiles 非空代表工作曾產生檔案變動，不能因此把驗證誤標成 `not_run`；`not_run` 只表示沒有執行驗證。「部分驗證」不是新的狀態值：它是 `passed` 加上非空的選填 `verification.gaps`（存於既有的 `verification_json`，不需 migration），只影響顯示、報表的 `passedWithGaps` 子計數與風險，不改變召回排序，也不會自動建立未結項。
2. **保留證據來源**：MVP 已保存每筆 changedFiles 的 `changedFilesProvenance`，可追溯到 Agent、handoff、Git 或 worktree/diff；多 stage／多次 metadata 回報可用 `changedFilesMode: "merge"` 安全 union、dedupe，且不會把目前平行工作的未提交變更自動算進歷史 Session。
3. **固定路徑語意**：MVP 寫入時會把檔案路徑正規化為 tracked project root 的相對 POSIX 路徑，拒絕越界路徑；`changedFileChanges` 另外保存 `added`、`modified`、`deleted` 與 `renamed` 語意，重新命名會保存 `previousPath`。
4. **回填要可預覽**：批次 backfill 應先提供 preview／dry-run，顯示 session、來源、檔案數、狀態與排除原因，再以明確操作寫入；metadata 更新不可改變原本的 idempotencyKey、summary 或 events，也不可建立重複 Session。若 finalized Session 的主摘要需要修正，必須使用獨立且具 idempotency 的 `work_update_session_summary`。
5. **歷史匯入要支援排除**：pending、blocked、planning-only 或使用者明確排除的 handoff 不得只因日期符合就匯入。排除路徑與原因應保留在匯入結果中。
6. **維持 default-deny**：任何 handoff、Git、worktree 或 source 讀取，以及 metadata 回填，都必須先通過 project policy；unregistered、paused、ignored 專案應安靜略過。
7. **穩定的 MCP 回應**：含 Session 的 finalize／metadata update 必須同時提供文字 content（相容既有 client）與 structuredContent，至少包含 outcome、sessionId、changedFilesCount、verification，讓 Agent 能立即檢查寫入結果。
8. **報表要區分缺漏**：報表與 Session detail 必須分開呈現「changed-files metadata 缺漏」、「verification 尚未回報」與「verification 明確 not_run」，並標示歷史回填與證據來源。

本批已先落地 execution status、changed-file provenance、root-relative normalization、向後相容的 SQLite 欄位 migration，以及 MCP response contract tests；reports export、metadata batch backfill、explicit evidence、explicit knowledge、Knowledge audit history 與 deterministic graph read model 已落地。

## Session metadata contract

每筆 finalized Session 都會回傳 `executionStatus: "completed"`。這只表示既有 planning → execution → verification → closing 流程已完成並呼叫 finalize，不代表一定有 Git commit，也不代表 verification 一定通過。

`changedFiles` 會在通過 project policy 後正規化為 project root 相對路徑、使用 `/` 分隔並去除重複項。絕對路徑若位於 tracked project root 內可以使用；越界或空白路徑會被拒絕。可選的 `changedFilesProvenance` 會保存每個檔案的 `sources`（`agent`、`handoff`、`git`、`worktree`）與參考字串。沒有提供 provenance 時，系統只在這次明確提交的路徑上標記為 `agent`；既有 legacy row 會保留空 provenance，不會假造來源。

`changedFileChanges` 用來保存檔案生命週期，不取代 `changedFiles` 的彙總清單，也不代表 Git commit。格式如下；`renamed` 必須提供 `previousPath`。重新命名會把新舊路徑都納入 `changedFiles`，方便報表與 Graph 追溯。

```json
[
  { "path": "src/new-name.ts", "status": "renamed", "previousPath": "src/old-name.ts" },
  { "path": "src/removed.ts", "status": "deleted" }
]
```

Agent 回報的狀態永遠優先。`changedFiles` 中沒有狀態的路徑，finalize 可由伺服器向 Git 查詢補上（只限 tracked 專案且呼叫沒有 `completedAt`；同一 `idempotencyKey` 的重試不查），每次補上都以 `note` 事件記錄（`field: "changedFileChanges"`、`source: "server_observed_git"`）。仍缺狀態的路徑會以 `changedFileChangesFollowUp` 回傳，請 Agent 以 `work_update_session_metadata` 的 `changedFilesMode: "merge"` 補回；Git 查詢失敗只略過觀察，保存仍會成功。細節見 [mcp-tools.md](mcp-tools.md#work_finalize_session)。

既有 SQLite 在下次啟動時只會補上新欄位並套用安全預設值，不會重寫歷史 summary、events、idempotencyKey 或既有檔案清單；歷史資料的來源補齊要透過後續明確的 backfill 流程。

## 一致性與輸入邊界

REST Server 與 MCP stdio 會共用中央 SQLite。Finalize、Knowledge、Evidence、Report synthesis、Metadata backfill 與 Session summary update 的查重及寫入會在 `BEGIN IMMEDIATE` transaction 內完成；跨程序同時重試時會等待既有寫入，再回傳 `duplicate: true`，不會把 SQLite UNIQUE constraint 例外當成一般 500 錯誤。Metadata backfill 的 schema rebuild migration 也在 transaction 內執行。

新的 schema 變更改用版本化 migration（`packages/storage/src/schema-migrations.ts`）：套用過的版本記在 `schema_migrations`，每個 migration 只在啟動時的 transaction 內執行一次。若既有檔案資料庫有待套用的 migration，初始化程序先確認資料庫不是目前版本（這一步不取鎖），再開一個 `BEGIN IMMEDIATE` transaction：在鎖內重讀遷移狀態，若已被另一個程序升級完就直接返回、不寫備份；否則用另開的唯讀短連線對交易前的內容做 `VACUUM INTO` 與 quick_check，寫出帶目標版本標記的 `pre-migration-vN-...` 快照，再在同一個 transaction 內升級（`PRAGMA journal_mode = WAL` 不能在交易內執行，所以在取鎖前先設定）。檔案已有規劃器統計（`sqlite_stat1`，資料庫維護的 `ANALYZE` 留下）時，升級最後對這次 migration 建立或重建、因此沒有統計的每個索引執行 `ANALYZE <索引>`（`applySchemaMigrations` 的共用步驟，之後的 migration 不必自己做）：只讀那一個索引，不讀資料表；否則新索引要等下次維護才有統計，規劃器拿它跟有統計的舊索引比較時，可能改走要讀資料列的窄索引。升級前就沒有統計的索引（上次 ANALYZE 時資料表是空的）維持原狀；沒有統計的檔案也不會多出統計。同時開啟的 App 與 Agent 因此只會有搶到鎖的那一個程序寫備份，不會產生 `-2` 的重複檔占用保留額度。持鎖時間包含備份，所以只有在有待套用 migration 時，取鎖的等待上限暫時提高為 30 秒（`MIGRATION_LOCK_BUSY_TIMEOUT_MS`），逾時仍回 `DATABASE_BUSY`；新資料庫與記憶體資料庫不需要這份升級前快照。若資料庫 schema 版本比目前程式支援的新，初始化會拒絕開啟並要求更新 Work Intelligence，不會嘗試降級或部分啟動。若 migration 前備份失敗，初始化也會停止，以免沒有安全備份仍繼續升級。取鎖與備份之前先算升級會寫多少（`planUpgradeSpace`，`upgrade-space.ts`），都從檔案的頁數算，在連線上讀，所以被中斷的升級留下、沒有提交的 WAL 不算。升級寫到三個地方：

- 備份資料夾：一份備份，大小是已提交的頁（`page_count − freelist_count`）。
- 資料庫旁：交易的 WAL（每一頁最多寫一次，加上 commit frame）、WAL index，以及 checkpoint 時主檔的成長（`journalBytesFor`）。
- SQLite 的暫存資料夾（B32 第 5 輪 MF-C）：升級裡大量改列的陳述式都不寫 statement journal（migration 47 的 `UPDATE OR ROLLBACK`、migration 54 與 55 在表上沒有 update trigger 時編 `walk_seq`、migration 57 一次寫一列，用 `UPDATE OR ROLLBACK`：Session 與 Knowledge 表上的暫時複本 trigger 讓單列 `UPDATE` 也會寫多列，trigger 裡的 NOT NULL 檢查又可能 abort，原本每一列各寫一份 statement journal，M-W 規模累計寫了 3.1 GiB；`OR ROLLBACK` 連 trigger 內的陳述式一起套用，沒有會 abort 的陳述式，就不開 statement journal，B32 第 6 輪 S-h），但 SQLite 對每個 `CREATE INDEX` 與 `DROP INDEX` 都開 statement journal（build.c 寫明所有 `CREATE INDEX` 都呼叫 `sqlite3MayAbort()`），內容是新索引重用的空閒頁的原內容；表比 cache 大時，`CREATE INDEX` 的排序也寫暫存檔。statement journal 的檔案留到交易結束，大小是單一陳述式寫過的最大量；排序檔在陳述式結束時刪除。兩者都不超過一個索引的大小，所以算成檔案裡最大 b-tree 的兩倍（`temporaryBytesFor`，用 `dbstat` 讀每一頁一次）。暫存資料夾用 SQLite 自己的找法（Unix：`SQLITE_TMPDIR`、`TMPDIR`、`/var/tmp`、`/usr/tmp`、`/tmp`；Windows：`TMP`、`TEMP`、`USERPROFILE`）。

同一個磁碟上的項目相加，每個磁碟另留 64 MiB；依序檢查備份資料夾、暫存資料夾、資料庫所在的磁碟，任一個不夠就回 `DATABASE_DISK_FULL`，訊息寫出是哪個資料夾，檔案沒有任何變更。放得下時，資料庫磁碟扣掉備份、暫存與保留量後剩下的空間換算成頁數，設成交易的 `PRAGMA max_page_count`；交易要超過時 SQLite 回 SQLITE_FULL，在磁碟真的滿之前整個 rollback，檔案逐位元組不變，這次寫出的備份刪除、WAL 清空。暫存資料夾的寫入不受這個上限約束，所以它靠的是上面的估算：估算是上界，但很保守（S 規模實測最多 1.43 MiB，估 39 MiB；M 實測 3.12 MiB，估 157 MiB；L 實測 16 MB，估 1.05 GiB）。第 6 輪評估過改用「待套用 migration 會建索引的表」來算：M 與 L 最大的 b-tree（`sessions`、`knowledge_page_versions`）本身就是 migration 54／55 建索引的表，結果相同，沒有收緊；要精確就得算每個新索引的 key 大小，而索引欄位（例如 `walk_seq`）在前面的 migration 執行之前還不存在，只能模擬 migration 或逐一手寫宣告，所以維持現在的上界。升級中途磁碟寫滿時，SQLITE_FULL 不會說是頁數上限、資料庫的磁碟、備份還是暫存檔：三個資料夾在同一個磁碟時訊息說資料庫所在磁碟（並寫出暫存資料夾的路徑），不在同一個磁碟時逐一列出每個磁碟、它的資料夾與現在的可用空間（`upgradeVolumes`，B32 第 6 輪 S-i）。磁碟以 `st_dev` 區分：macOS 同一個 APFS 容器裡的卷宗共用可用空間，卻會被當成不同磁碟分開計算，這個情況沒有處理，寫在 troubleshooting。升級提交後才失敗的步驟（rollback-journal 檔切換到 WAL）不刪備份，訊息說資料庫已是新版本（S-f）。桌面子行程把這些都轉成 `DB_DISK_FULL`。

桌面 App 核准的升級另有一道圍欄（B32 M-1）：管理的啟動在 operation journal 記下這次升級的 run（`{ id, databasePath, revoked }`），並把 journal 路徑與 run id 交給子行程；子行程在 `BEGIN IMMEDIATE` 之內、備份之前讀 journal，journal 沒有這個 run 或已撤回時 rollback 並回 `DATABASE_UPGRADE_REVOKED`；journal 讀不到或無法解析時回 `DATABASE_UPGRADE_UNCONFIRMED`（App 顯示為可重試，不說成未核准），兩者都不改任何東西。App 被結束後留下的升級，由下次啟動的復原先把撤回寫進 journal（不論設定檔存不存在，例如第一次執行還沒寫出設定就中斷），再對 run 記錄的那個檔案以持寫入鎖的讀取（`settled` 預檢，等待沒有上限，結束 App 就停止）讀版本。子行程的「檢查圍欄＋升級」都在它的寫入鎖內：如果它在復原讀取之前拿到鎖，復原讀到的是它的結果（committed 或 rolled-back）；如果之後才拿到鎖，撤回已經寫進 journal，它什麼都不改。所以不需要等子行程的 pid，也沒有時間窗。一般的唯讀預檢（啟動、首次執行預覽、核准升級前的預覽、提交前重驗）等其他連線的鎖最多 5 秒，和 store 的連線一樣；最後一條連線關閉時以獨占鎖做 checkpoint，就落在這段等待裡。超過仍被鎖住時回 `busy`（desktop `DB_BUSY`），App 自動重試、不進修復；啟動復原的一般讀取遇到 `busy` 則改用持寫入鎖的讀取等待。run 記錄的路徑讓中斷的「複製到本機磁碟並改用」讀副本而不是設定裡的原資料庫。舊的登入服務仍在執行時，rolled-back 的升級不由 App 接管：紀錄結為需要處理、暫停自動啟動，通知說明舊服務還在用這個資料庫。檢索索引由 `search_chunks`、FTS5 `search_fts`、`search_paths`、`search_dirty` 與 trigger 維護；schema 20 新增的 `content_hash` 是衍生索引資料，既有 Session 會惰性重建。讀取前若有待更新文件，`syncIndex()` 在同一個寫入交易內先以集合式 SQL 移除所有待更新文件的舊索引列，再逐筆重新寫入；讀取與寫入 statement 每次同步只準備一次，專案路徑脈絡也只讀一次，寫入的列、順序與 chunk rowid 都與逐筆處理相同。線上專案資料匯入（1.6.29 起由 API 的背景 worker 執行：主執行緒只轉交 request body，worker 解析並驗證一次、寫入匯入前備份、在讀取快照上計算計畫，再以 `existing` 模式的寫入連線開交易套用；交易開頭的 `data_revision` 與計畫時不同就在交易內重新計算）在 commit 後立即由同一個 worker 同步索引，`db:redact --apply`（資料庫已是目前 schema 時）與 `db:restore` 也在結束前同步，所以大量變更後的第一次讀取不必在請求內重建數千筆文件；一般 finalize 後只有一筆待更新文件，仍由下一次讀取同步，讓剛寫入的 Session 立即可搜尋。檢索邏輯在 `search-repository.ts`，tokenizer 與路徑正規化在 `search-text.ts`，詳見 [MCP tools 的 `work_recall`](mcp-tools.md#work_recall)。

Schema 31 的 `change_revisions` 保存隨機資料庫識別與 `data_revision`／`audit_revision`。Migration 31 固定建立時 `PROJECT_DATA_TABLES` 的資料表清單，為這些表建立 insert、update、delete revision triggers；日後新增的 project-data tables 要在各自的 migration 建立 triggers。`agent_read_audit` 的三種 trigger 只遞增稽核 revision；`search_*` 不加 revision trigger。兩種 revision 即使下降也視為變動，讓從較舊快照替換資料庫時能發出更新。`work_get_context` 每次都需要的 metadata follow-up 計數會掃描範圍內所有 Session，因此以 `DataRevisionCache`（`data-revision-cache.ts`）在每個連線上依專案範圍保留結果：key 是同一個 statement 讀出的資料庫識別、`data_revision` 與 SQLite `schema_version`，任何程序的 project-data 寫入、替換資料庫或 schema 變更都會讓下一次讀取重新計算；交易進行中不讀也不寫快取，policy 檢查每次照常執行。`db:restore` 會拒絕正在使用中的資料庫，先把 staging snapshot 升級到目前 schema，再設定新的資料庫識別，並將兩個 revision 設為高於舊資料庫與快照的值；CLI 先備份被替換資料，完成後要求重新啟動 API server 與 Agent。舊版 MCP 的相容性識別包含 schema 版本，因此升級後會回報 `restartRequired`，使用者需要重新連線。

Schema 33 只新增可為空的欄位與索引，不改寫既有資料列。`knowledge_candidates.overlaps_json` 保存送出候選時算出的重疊提示（以 Zod schema 驗證後寫入；只有 relation、對象 type 與 id、送出時的 status 與 score，不含文字，所以沒有需要遮罩的內容），讀取時無效或缺少的值一律當作沒有提示；對象標題在讀取時只從候選所屬專案查詢，不會讀到其他專案的記錄。舊候選維持 NULL，重送時照舊重新計算。這個欄位隨可攜式匯出／匯入，是本機衍生值：與本機副本不同不會造成衝突，也不會覆寫本機值；schema 32 的匯出檔沒有這個欄位，匯入時為空。它不納入搜尋索引；專案永久刪除時隨候選列一起刪除。`idx_sessions_commit_sha` 支援 `work_list_sessions` 的 `commitSha` 前綴查詢（以範圍比較 seek 索引），部分索引 `idx_sessions_live_project ON sessions(project_id) WHERE voided_at IS NULL` 讓只看未作廢 Session 的專案計數與列表不必讀作廢列。

永久刪除會先用 `VACUUM INTO` 建立並驗證整份資料庫快照，備份建立失敗時拒絕操作；備份列為手動備份，依相同保留額度管理。之後在一個 `BEGIN IMMEDIATE` transaction 中清理 project、Session、衍生資料、跨專案 Session 關聯、引用目標 Session 的全域請求／報告與搜尋索引。刪除失敗會 rollback 並保留備份。migration v11 的 `project_deletion_audit` 僅保存刪除時間、project id 與刪除筆數，不保存名稱、路徑或內容。API 允許使用者在 Web UI 或 REST 以名稱確認，MCP 刻意不提供此破壞性操作；workspace 原始檔案不會被刪除。

單筆 Session 的永久刪除（`session-deletion-service.ts`）只接受已作廢的 Session，且同樣只開放 Web UI 與 REST。刪除前寫入 `pre-session-delete-...` 快照，這類快照獨立保留 3 份，不佔用手動備份的額度。交易內重新確認仍為作廢、且沒有其他 Session 的待審清理建議引用它作為證據，接著先以一般 `UPDATE` 解除 Knowledge、Knowledge 候選與知識頁檢查游標對它的指向（FK 的 `SET NULL` 動作會讓搜尋 trigger 的 `OR IGNORE` 失效），刪除未結項，再刪除 Session 讓事件、Evidence、圖表、修改紀錄、關聯與清理快照依 FK 連帶刪除。migration v26 讓 `outstanding_item_events` 只在所屬未結項仍存在時維持 append-only，所以歷史會隨未結項一起刪除。報告、請求來源清單、Agent 讀取摘要與它解決過的未結項事件只保留 id；知識頁引用它時會標為來源缺失、需要核對。`session_deletion_audit` 只保存時間、Session id、project id 與筆數。

自訂知識頁的刪除（`knowledge-page-deletion-service.ts`，1.6.75 起）同樣只開放 Web UI 與 REST，預設的三頁不能刪除。單一交易內重新確認頁面存在且不是預設頁，計算版本與注意事項偏好的筆數，刪除全部版本，再刪除頁面；更新請求存在頁面列上，跟著消失，`attention_page_deleted` trigger 刪除這一頁的注意事項偏好。`knowledge_page_deletion_audit`（migration v37）只保存時間、頁面 id、project id 與筆數，不匯出，專案刪除後也保留。可攜式匯入用它辨識本機刪除過的頁面：匯入檔裡同一個 id 的頁面、版本與注意事項偏好列為 `deleted` 衝突，不寫入，所以較早的匯出檔不會把頁面加回。刪除前不建立備份，與移除報告歷史版本相同。

`pnpm db:maintain` 是明確的離線維護操作。執行前以 `BEGIN EXCLUSIVE` 檢查 SQLite 寫入鎖，完整性檢查與資料庫升級成功後先建立 `pre-maintenance-...` 驗證快照，再執行 `VACUUM`、`ANALYZE` 與完整搜尋索引重建。migration v12 的 `database_maintenance_runs` 只保留開始／完成時間、狀態、備份檔名、索引筆數與安全錯誤分類；`pnpm check` 以唯讀方式讀取最近結果，並以 `PRAGMA page_size × freelist_count` 計算可回收空間；達門檻（至少 1 MiB，且 5 MiB 或檔案 20%）時只提示執行 `pnpm db:maintain`。維護失敗時會保留備份，並將執行標為失敗或未完成。

既有 SQLite 檔案若仍有歷史 `commit_required` 欄位，Work Intelligence 啟動時會以 idempotent migration 移除；公開 Session contract 與新寫入流程不使用此欄位。Git commit 仍是可選的獨立流程。

Processing 中的 report synthesis 與 metadata backfill 請求超過 30 分鐘會標記為 `failed`，保留原始資料並允許後續 Agent／UI 重新處理。更新 Session metadata、verification 與 summary 時，Session 與 Project timestamp 會一起原子更新。

REST API 只接受 loopback `Host`（`127.0.0.1`、`localhost`、`[::1]`）加上 server 實際監聽的 port，以及 `WORK_INTELLIGENCE_ALLOWED_ORIGINS` 內 origin 完全相同的主機與 port，其他一律回 421，避免 DNS rebinding 的網頁在同源情況下讀取資料；帶 `Origin` 的請求還必須在 origin 白名單內。

REST 路由依領域分成 `apps/server/src/routes/` 下的路由表（system、reports、projects、knowledge、insights、sessions、backfill）。固定路徑以雜湊表比對，帶參數的路徑依序比對；`validatedRoute` 統一處理 Zod 驗證與錯誤回應。

正式模式由 `pnpm start` 啟動單一 API server，預設綁定 `127.0.0.1:3210`，同時提供 `apps/web/dist` 與 `/api/*`。SPA 路由 fallback 回 `index.html`；HTML 不快取、Vite 雜湊 assets 長期快取。靜態請求先用 Zod 驗證路徑，再拒絕 dot-segment、百分比解碼後 traversal、反斜線與控制字元；解析 symlink 後還會再次確認真實路徑仍位於 Web 根目錄內。正式 Web 回應附 CSP（script 只允許同源，style attribute 依 Vue 版面需求允許 inline）、`X-Content-Type-Options`、`Referrer-Policy` 與禁止 frame 嵌入的標頭。開發模式 `pnpm dev` 維持 Vite 與 API 分開。

應用程式 semver 取自根目錄 `package.json`；`/api/health` 回傳 `version` 與 `schemaVersion`，MCP server metadata/instructions 與 UI 側欄使用相同版本來源。`pnpm check` 以只讀方式檢查環境與資料庫 metadata，並顯示最近一次維護結果；hook 診斷只檢查全域 `~/.claude/settings.json` 與 `~/.codex/hooks.json`、以及目前 repo 的 hook dist 檔，不讀取或修改 repo 內的 Agent 設定。診斷命令是 `pnpm check`（舊名稱 `pnpm run doctor` 仍可使用）；不要用 `pnpm doctor`，pnpm 11 的它是套件管理器自身命令。

MCP runtime identity 以根目錄版本與 MCP、core、project-policy、schema、shared、storage 的 JavaScript dist 雜湊組成；MCP entry 在載入時已帶有 build finalizer 注入的 fingerprint，不會在 static imports 載入後才推測啟動版本。根目錄 `.work-intelligence-build-in-progress` 在整個 workspace build 期間存在；缺檔、更新標記或讀取不穩定時，MCP、doctor 與 API 都回報未知。直接重建 runtime package 也會在清理 dist 前建立同一標記，完成 fingerprint 注入才移除。編譯或 finalize 失敗時，build 只移除內容仍與自己寫入相同的標記，不會刪掉其他 build 的標記；失敗後的 dist 沒有注入相符 fingerprint，MCP 仍回報未知。若 build 被中斷（行程被終止），標記會保留，確認標記所記 PID 已退出後，只移除 `.work-intelligence-build-in-progress` 再重跑完整 `pnpm build`。

每個 MCP process 在設定目錄（`configDirectory()`，與 `agent-observations.json` 同一處）的 `mcp-runtime/<scope>/` 下，以安裝根目錄雜湊（真實路徑，Windows 不分大小寫與分隔符、8.3 短名）作 scope，原子更新一份獨立 heartbeat lease；正常退出刪除自己的 lease，崩潰或強制終止的 lease 由 TTL 忽略。MCP read operations 直接比較該程序的 startup fingerprint 與磁碟建置；`pnpm check` 與 `/api/system/status` 則掃描並彙總同一組 leases，再與磁碟建置比對。registry 不可讀寫或建置身份未知時都回報未知；任一活躍舊 lease 都要求重新連線。舊版（1.6.59 以前）放在 OS 暫存目錄的 lease 在過渡期仍會被讀取（1.8.0 移除）。MCP 把自己的 lease scope、目錄是否可寫與失敗原因寫進 `agent-observations.json` 的選用欄位 `lease`（不含路徑，版本仍為 1，舊版 App 讀取不受影響）；Web 系統狀態與診斷摘要據此說明連線數為 0 的原因（範圍不同、目錄不可寫、Agent 已斷線）。projectRoot 只用於查詢專案 policy，不用來定位 MCP 安裝。

報告完成規則：報告、趨勢、時段、期間比較、報告來源快照（`report_synthesis_requests.source_session_ids_json`）與 Agent 自主決策統計只計 verification 不是 `in_progress` 的 Session，條件由 `session-repository.ts` 的 `SESSION_NOT_IN_PROGRESS_SQL` 在 SQL 內套用（缺少或無法解析的 verification 視為未進行中）。開工記錄另列在報告的 `inProgress`。已保存的舊請求不改寫來源清單，讀取 context 與儲存摘要時排除仍在進行中、或請求建立後才原地完成（`completed_at` 與 `updated_at` 都晚於 `requested_at`）的來源，並以 `coverage.unavailableSessions` 回報。

日期邊界：timestamp 一律以 UTC ISO 保存；日曆日期屬於一個 IANA 時區：Web 送瀏覽器的 `timeZone`，Agent 不送時用 server 所在機器的時區。core 的 `dayBoundaries(timeZone, from, to)` 依 IANA 規則算出每天開始的時刻（日光節約那天是 23 或 25 小時），報告區間、趨勢與時段分桶、時間軸與熱度的每日計數及 `from`／`to` 篩選都用這份日界，所以凌晨完成的工作會算在使用者看到的那一天，列表與計數也一致。1.8.0 起，日期區間只由 core 的 `resolveCalendarRange(input, zone, rule, now?)` 轉成時刻：依讀取的規則（`CALENDAR_RANGE_RULES`：時間軸兩端必有、預設今天往前 30 天、最長 366 天；熱度兩端必填、最長 400 天；報告最長 366 天；列表、搜尋與計數的篩選兩端可省、不限長度）先檢查每一端是真實日期，再補預設值，然後檢查順序與長度，最後算出兩端的時刻；不合規則時回傳 `{ outcome: "invalid_range", issue, field, reason }`，從不丟例外。storage 的讀取函式只接受它產生的 `CalendarRange`（型別上帶品牌，傳日期字串不能編譯），zod schema 與 store 套用同一條規則，REST 一律回 400、MCP 回 invalid input。補預設值需要時鐘；續頁（帶 `cursor`）不給時鐘，所以必須送回第一頁的 `from`、`to`，換日也不會移動已開始的分頁。年份照字面讀取：0001 到 0099 年不會被當成 1900 年代，結束於 9999-12-31 的開放區間沒有上界。報告的期間（`report-utils.ts`）也以 core 的日期規則讀取日期。

時間欄位只保存一種固定寬度的形式：UTC 的 `YYYY-MM-DDTHH:mm:ss.SSSZ`（`INSTANT_LAYOUT`），年份 0000 到 9999，所以文字順序就是時間順序。哪些欄位是時間，只在 core 的 `TIME_COLUMNS`（`time-columns.ts`）列一次：40 張表的 79 個欄位；名稱像時間但不是時刻的欄位（報表的日曆日期、時區名稱、`schema_migrations` 與維護紀錄這類檔案層級的契約）列在 `NOT_TIME_COLUMNS` 並寫明原因；衍生索引對來源時間的複本（`search_chunks`、`search_paths` 的 `doc_date` 對 Session 的 `completed_at` 與 Knowledge 的 `updated_at`，`related_work_paths` 的 `doc_date` 對 Session 的 `completed_at`）只在 `TIME_COLUMN_COPIES` 宣告一次。測試要求 schema 中每個像時間的欄位都在這三者之一，並在完整重建索引後確認每個複本都等於來源。JSON 欄位裡的時間列在 `TIME_JSON_FIELDS`：目前只有知識頁 `sections_json` 每個段落的 `sourcedThrough`，它與欄位走同一套讀取、preflight、改寫與 trigger。文字轉成時刻只有一個函式：core 的 `readInstant`（`instant.ts`），結果有三種：範圍內的時刻（`instant`，毫秒以下捨去、不進位）、範圍外但有效的時刻（`outside`，連同它代表的確切時間與在哪一側）、不是時刻（`unreadable`）。範圍外的值從不搬進範圍內；1.7 對「0000 年、正時差」存下的 `-000001-…` 就是這一類。寫入邊界（`workTimestampSchema`）、匯入（列檢查收集所有拒絕成一份分類清單，`canonicalizeStoredTimes` 改寫其他寫法）、migration 57、交接匯入（`handoffCompletedAt`）、提醒的開始時間、知識頁 review token 的 `at` 與游標的 `timestamp` 類型都呼叫它。每張表有兩個由清單產生的 trigger（`trg_instant_<表>_insert`、`_update`），用產生出來的 SQL 辨識式（`instantRecognizerSql`，不用 SQLite 日期函式，含位元組長度檢查以擋住 NUL 結尾）拒絕其他值；測試以語料與隨機文字證明它等於 `readInstant(x)` 給回 `x`。空字串只在知識頁的 `covered_through_completed_at` 是保存值（「每個 Session 都是新的」，r7m）；`knowledge.convention_confirmed_at` 的空字串在升級與匯入時存成 NULL。開啟資料庫時先確認檔案文字是 UTF-8（新建的 UTF-16 檔也拒絕，`DATABASE_TEXT_ENCODING_UNSUPPORTED`）。migration 57 在建立升級前備份之前先做 preflight（`StoredTimePreflight`）：每個欄位與每個 JSON 時間欄位一次 `GROUP BY` 掃描，找出辨識式不接受、`readInstant` 也讀不成範圍內時刻的值；有的話升級停止（`DATABASE_UNREADABLE_TIMES`），訊息逐行列出欄位、原文、筆數與類別。每個入口（一般開啟、獨占開啟、`db:repair-instants`、`db:maintain`）只掃一次：獨占的入口把讀到的結果交給升級，不再重掃。preflight 之前不寫任何東西：切換到 WAL 放在升級交易之後，所以停下時檔案逐位元組不變，1.7 的 rollback-journal 檔也一樣。migration 57 已套用但產生的 trigger 少了或被改過時（`storedTimesPending`），下一次開啟照同樣的 preflight 與備份重建它們。`db:repair-instants`（`repairStoredTimes`）列出這些原文；用 `--read=<原文> --as=<時間>`（或 `--read-hex=<UTF-8 十六進位>`）為每段原文指定範圍內的時間後，執行同一個升級，同一段原文在每個欄位得到同一個值；同一段原文給兩個不同時間時拒絕（`TIME_READING_CONFLICT`），不改檔。給定的時間讓 Session 的開始晚於完成或完成早於建立時，升級照樣完成並回傳警告（r7k 決定 6）。印出的命令每個參數都加雙引號；含 shell 會改寫的字元（引號、`$`、`` ` ``、`\`、`!`、`%`、智慧引號、控制與格式字元）的原文改用 `--read-hex`，所以在 POSIX sh、cmd.exe 與 PowerShell 都能原樣貼上。BLOB 或數字值沒有原文可指定，訊息改說明以 SQLite 工具修改或還原備份。migration 57 本身只改寫法：先拿掉清單中各表的 trigger 與所有名稱以 `trg_instant_` 開頭的 trigger（存下前者的原文；後者由清單重新產生，所以舊分支留在索引表上的也一併拿掉），找出事件順序會改變的 Session（見下文），再為 `TIME_COLUMN_COPIES` 的每個來源欄位建立一個暫時 trigger（`CREATE TEMP TRIGGER … AFTER UPDATE OF <欄位> ON main.<表> WHEN NEW.<欄位> IS NOT OLD.<欄位>`），讓改寫來源時以文件索引就地更新三張索引表的複本。改寫由 `respellStoredTimes` 一列一列做：每次讀 1,024 列含不合格式值的列，在 JavaScript 用 `readStoredTime` 算出保存形式，再以 `UPDATE OR ROLLBACK … WHERE rowid = ?` 寫回那一列。之後刪掉暫時 trigger，建立產生的 trigger，最後放回原本的 trigger。暫時 trigger 只存在於這個連線，交易 rollback 時一起消失。一列一列寫的原因是 SQLite 的暫存資料夾（B32 第 5 輪 MF-C）：一個會改很多列、又可能中途失敗的陳述式，SQLite 會把它改到的每一頁原內容寫進暫存資料夾的 statement journal，大小接近整張表，不受 `max_page_count` 限制，也不在空間檢查裡；只改一列、表上又沒有會觸發的 trigger 的 `UPDATE` 不寫 statement journal；Session 與 Knowledge 表上有暫時複本 trigger，單列 `UPDATE` 也會寫多列，所以用 `OR ROLLBACK`，讓陳述式不可能中途 abort（B32 第 6 輪 S-h）。`schema_migrations.report` 記下每欄改寫的筆數（`rewritten`）與在升級交易裡重建索引的 Session 數（`reindexedSessions`）。所以升級後的索引列與 `rebuildIndex()` 完整重建的結果相同（三張表與 FTS 字彙的 SHA 相同）。事件順序改變的 Session 要另外處理：索引照 `TIME_ORDERED_INDEX_SOURCES`（`work_events.occurred_at`、`raw_snapshots.captured_at`，同時刻以 rowid 排）的順序寫入文件內容，改寫前後的文字順序可能不同（例如 `…10:00:00Z` 與 `…10:00:00.500Z`）。改寫前先唯讀檢查（`reorderedSessions`）：來源有要改寫的值時，依 `(session, 欄位, rowid)` 讀一次所有列，在 JavaScript 算出改寫後的值，相鄰兩列改寫後順序顛倒的 Session 列入清單。改寫後這些 Session 在同一個交易內由索引器重建（`SearchRepository.reindexSessions`，與 `syncIndex` 用同一段載入與寫入程式），不留給第一次讀取；只有寫法改了、順序沒變的 Session 不重建。migration 57 與重建 trigger 的路徑共用這些步驟（`beforeStoredTimes`、`instantTriggersSql`、`afterStoredTimes`）。三種存下的雜湊是對時間文字算的：Attention 偏好的 `source_revision`、整理快照的 `source_fingerprint`、Agent 審查項目的 `fingerprint`。改寫前仍是最新的那些，改寫後在同一個交易內換成來源改寫後的值（`stored-time-hashes.ts`）；本來就過期的不動。讀這些雜湊時任何錯誤都丟出、整個升級 rollback，缺表或缺欄也一樣：SQLITE_FULL、IOERR 這類錯誤發生在讀取時，SQLite 已經 rollback 整個交易，再往下執行的陳述式會各自 autocommit，檔案會變成新舊混合（B32 第 6 輪 S-g）。雜湊由這個版本的 service 計算，SQL 是寫給最新 schema 的，在 migration 57 裡卻跑在 schema 56 上；以後的 migration 如果加了這些讀取會用到的欄位，從 57 以前的版本升級會因缺欄而失敗，不會被略過、讓隱藏的項目無聲地重新出現（B32 第 7 輪 M-1）。開發時抓得到這種落差，是因為 `tests/storage/upgrade-fingerprints.test.ts` 的「every Attention kind」測試在 schema 56 上把 `ATTENTION_KINDS` 的每一種各藏一個項目（並斷言藏起來的種類就是 `ATTENTION_KINDS`，新增種類時這個測試會要求補上），也讓一個 Agent 審查請求含 core 的 `AGENT_REVIEW_ITEM_KINDS` 每一種項目（種類由這份清單列舉，測試並斷言 `agent_review_request_items.item_kind` 的 CHECK 正好是它，新增種類時同樣會要求補上；B32 第 9 輪之前是寫死的三種），升級後檢查全部仍隱藏、仍是 open；雜湊 SQL 讀到 schema 56 沒有的欄位時，這個測試會失敗（B32 第 8 輪；之前只涵蓋部分種類，synthesis、backfill、knowledge_page 與審查的 candidate 在開發時抓不到）。整理快照只有 outstanding 一種，由同檔的整理快照測試涵蓋。到那時要把這一步移到所有 migration 之後；改寫前的雜湊只能把舊寫法寫回去才算得出來：在 savepoint 裡寫回，M-W 會在暫存資料夾寫 239 MiB（原本 15 MiB）；不用 savepoint、寫回後再寫回新寫法，M-W 多 74.8 萬次單列寫入、慢 3–4 秒（B32 第 7 輪量測），L-W 改寫 204 萬個值，約多 408 萬次寫入，所以這一輪沒有搬。另一個選項是把時間改寫連同雜湊的 carry 一起移到所有 migration 之後，這樣不必寫回舊寫法，代價是之後的 migration 會看到還沒正規化的時間，違反 migration 依序執行、每一步看到前一步結果的前提。原本的 catch-all 也藏住了另一個問題：Knowledge 的過時檢查要用 `getProjectById`，讀取器把它設成不可用，所以隱藏的 Knowledge Attention 項目從來沒有被帶過去，時間改寫後會重新出現；Agent 審查也一樣，只要有一筆開著的審查項目指向有 `appliesTo` 的 Knowledge，整個檔案的審查項目都沒有被帶過去，這類 Knowledge 項目升級後變成 stale。現在讀取器用 `ProjectRepository` 提供它。這一步不是選項：`initializeWorkIntelligenceDatabase` 一律帶上 `STORED_TIME_HASHES`，所以原地升級、還原時的 staging 檔與 `db:restore` 走同一條路；低階的 `applySchemaMigrations` 要求呼叫端明寫 carrier 或 `null`。匯入把 bundle 的時間改成固定寫法時，用同一組 `current`／`carry`：先在 savepoint 內把剛寫入的列暫時改回 bundle 的寫法算出哪些雜湊是最新的，rollback 後再換成新寫法的值（`carryTimeHashesOverRespelling`）。所以被隱藏的 Attention 項目不會因為升級重新出現，進行中的整理與審查也不會因此變成 stale。升級備份有自己的保留數（`MIGRATION_BACKUP_KEEP`，2 份），重試的升級不會把手動、刪除前或維護前的備份擠掉（#667）。升級在提交前失敗、而且看得出檔案和這次寫出的升級前備份相同時，刪掉這份備份（和磁碟不足時一樣）：留著會讓每次啟動都失敗的升級把較早的升級前備份擠掉（B32 第 8 輪）。「相同」依看得到的事實判斷，不看連線的交易旗標（B32 第 9 輪 M-1）：SQLite 在 I/O 錯誤後會自己結束交易，刪不掉 journal 時 ROLLBACK 甚至回成功，`isTransaction` 一樣是 false，但旁邊還留著 hot journal。所以要同時符合：連線上沒有開著的交易；在同一個連線上讀一次 `schema_migrations`，結果和升級前相同（SQLite 讀之前會先回放 hot journal，回放不了時這次讀取會失敗）；WAL 檔的升級沒有走到 COMMIT（WAL 的 COMMIT 回錯時，commit frame 可能已經寫到磁碟、之後 recovery 會回放，這個連線看不到）。其他情況一律保留備份，訊息說無法確認檔案仍是升級前的版本。磁碟滿（`SQLITE_FULL`）走同一個判定（`settleBackup`），錯誤種類只決定訊息與要不要回收 WAL：WAL 檔在 COMMIT 寫 frame 時磁碟滿，就屬於無法確認，備份保留（外部紅隊在第 9 輪指出磁碟滿原本直接刪備份）；無法確認時也不碰旁邊的 journal，留給 SQLite 下次開啟時處理。這是刻意的取捨：保留的備份和資料庫一樣大，就占在已經滿的磁碟上，所以第 4 輪 MF-A「空間不足時歸還 App 占用的空間、備份資料夾維持原狀」在這種情況不成立；下一次啟動會在寫任何東西之前以 `DATABASE_DISK_FULL` 停下，空間不會越用越少；資料庫可以正常開啟後，使用者可以刪掉這份備份。刪不掉的備份（例如防毒軟體正在讀）照常保留，錯誤仍是 `DATABASE_MIGRATION_FAILED`。沒有刪掉的備份只是留著，`settleBackup` 不 prune 較早的升級前備份（B32 第 10 輪 L-1）：留下的這份可能只是現在檔案的重複，不能為它擠掉一份內容不同的舊快照。磁碟 I/O 錯誤（`SQLITE_IOERR`、`SQLITE_CANTOPEN`）的訊息請使用者檢查資料庫所在的磁碟與 SQLite 的暫存資料夾，不叫人更新程式。寫新的升級前備份之前，仍先把升級前備份 prune 到 2 份：被中斷的升級不會走到 catch、無法確認的升級也不 prune，每次都會多留一份完整備份，這一步讓它們不會無限累積；平常資料夾裡只有 2 份，這一步不刪東西，只有之前有升級被中斷或無法確認時才會刪最舊的一份。每次啟動仍會先寫一份完整備份再刪掉。Session 列表與 Knowledge 搜尋的關鍵字中，`%`、`_`、`\` 照字面比對。

標題、主摘要、五段 workSummary 與 verification 可以由 Agent（MCP）或 Web UI（Session 面板「編輯 Session」）就地更新，都會留下紀錄（標題的原值記成 `note` 事件，verification 的前後值與來源記在 `session_verification_updates`）；Session 與 Evidence 可作廢／還原（`void_audit`），已作廢的 Session 可由使用者在 Web 永久刪除；changed files、events 與 evidence 內容在 UI 維持唯讀。

REST JSON 寫入要求 `Content-Type: application/json`，HTTP body 與 MCP stdio payload 都限制為 1.5 MB；單次 finalize 或 metadata update 的 changed-files、provenance 與 lifecycle change 陣列最多 200 筆。所有即將讀取的既有 source、handoff 或 Git path 都會在 policy gate 後再次解析 real path，避免透過 symlink 逃離 tracked project root；metadata 中的 deleted／尚未建立路徑仍只做 lexical normalization，不會被當成檔案讀取。

## Project Recording Policy

1. 在 UI 的「專案」頁按「加入專案」。加入後一定是 `unregistered`。
2. 使用者明確把狀態切成 `tracked`，才授權 Work Intelligence ingest。
3. `paused`、`ignored`、`unregistered` 都會安靜回傳 `outcome: "skipped"`，不讀 handoff、Git、source，也不建立 session/events。
4. `tracked` 專案的 handoff path 會限制在 project root 內；越界 path 不會被讀取。同步 storage 流程使用既有 `createProjectPathResolver`；非同步檔案流程可使用 `createAsyncProjectPathResolver` 的保序批次 API，所有結果仍採相同 lexical／realpath boundary。
5. registry 位於中央 SQLite；side project 不會因 MCP 連線而自動被記錄。
6. Agent 可以透過唯讀 dispatcher `work_read` 執行 operation `work_get_project_status` 查詢記錄狀態，但沒有任何 MCP operation 能變更它；切換為 `tracked` 只能由使用者在 Web UI 確認。

任何需要專案檔案的程式路徑都必須先呼叫同一個 `ProjectPolicyGate`。`work_read` 的 `work_get_context`、`work_get_file_history`、project-scoped `work_recall`／`work_search` operations、Knowledge 的讀寫也會先檢查狀態，避免把未授權專案資料交給 Agent。

## 擴充邊界

`packages/core/src/index.ts` 提供 reports、evidence、knowledge、graph 的公開型別與契約；目前已落地報告整理、Knowledge 候選與常駐知識頁維護、deterministic graph read model、Graph 節點詳細面板、metadata backfill 的明確 replace／merge contract，以及 deleted／renamed path history。Graph 刻意維持 read-only，不做未確認的語意推論；原始 session/event/handoff snapshot、明確附加的 evidence 與 Agent 明確提交的 Knowledge 仍是可信來源，不讓 LLM 取代原始資料保存與 policy decision。新增自動化仍須使用明確請求、受限 context 與可追溯來源，並遵守既有 project policy。
