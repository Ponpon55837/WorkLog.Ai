# 測試與驗證

各層測試指令、覆蓋率門檻與 E2E 範圍。

> 回到 [README](../README.zh-TW.md)（[English](../README.md)）

## 測試檔案位置

所有單元、整合與端對端測試集中放在根目錄 `tests/`，依工作區套件分資料夾；`apps/` 與 `packages/` 只放產品程式碼、建置與測試設定，不在 `src/` 旁混放測試檔。`tests/e2e/` 專放瀏覽器端對端測試。

```powershell
pnpm test         # ESLint、全專案格式檢查，以及 core、政策、shared、schema、storage、server、MCP、Web 測試
pnpm format       # 格式化全專案（文件與 Agent 技能除外）
pnpm test:coverage # core、政策、shared、schema、storage、server、MCP、Web 覆蓋率與最低門檻
pnpm test:performance # 合成資料的匯入與關鍵讀取路徑效能門檻（需先 build）
pnpm run verify:backup-worker-build # 檢查 production build 的 worker entry（CI 三平台皆執行）
pnpm test:retrieval-quality # 只執行合成資料的 work_recall 檢索品質評估
pnpm eval:recall <題目.json> # 在指定資料庫唯讀評估 recall/context
pnpm run test:recall-eval:example # 以暫存合成資料庫跑 CLI 範例與排名 smoke gate
pnpm bench:recall-scale [規模] # 在逐級增加的合成干擾資料中量測 recall/context 排序（需先 build，只在本機手動執行）
pnpm typecheck    # 套件、Vue 樣板、單元測試與 E2E 設定型別
pnpm build        # 工作區套件、server／MCP 與 Vite 正式版
pnpm test:e2e     # 使用隔離資料庫的 Playwright 瀏覽器回歸測試
```

**時間與速度**：測試不得依賴真實日曆或機器的絕對速度。資料或 fixture 裡寫死的時間（暫停期限、7 天提示、租約）要在固定的時鐘下讀：vitest 用 `vi.useFakeTimers({ now, toFake: ["Date"] })`，bench 與子行程用 `lib/work-baseline.mjs` 的 `pinClock`，時間點取自 fixture 本身（例如 `tests/fixtures/time-hashes/facts.json` 的 `readAt`）。「夠快」的主張要寫成真正的主張：線性用輸入加倍的時間比（`tests/helpers/timing.ts` 的 `doublingGrowth`），工作量用語句、列數或 VM 步數，重操作用同一輪量到的參考工作的倍數。新的毫秒上限只用在至少是平常 10 倍的「不會卡住」防護；`read-paths.bench.mjs` 其餘重案例（`exportTo`、專案資料匯出、匯入預覽與匯入）、MCP 執行狀態與候選重疊，以及同一個 bench 的事件迴圈阻塞（100 ms）上限，仍是絕對毫秒預算，尚待改寫（#659）。

**沒有斷言就是紅**：每份 vitest 設定都開 `expect.requireAssertions`，一條測試跑完沒有執行任何 `expect` 就失敗。「不會丟錯」寫成 `expect(...).resolves.toBeUndefined()` 這類斷言；等待與輪詢不算斷言；平台不符時用 `it.skipIf`，不要在測試裡直接 `return`；純量測放在 `bench/`。並行的測試（`describe.concurrent`、`it.concurrent`）要用測試參數給的 `{ expect }`，用全域的會把斷言算到別條測試上；參數化時用 `it.for`，因為 `it.each` 不給這個參數。Playwright 沒有對應的設定，由 `tests/scripts/playwright-assertions.test.ts` 讀語法樹守住：測試本身要有 `expect`，或呼叫名稱以 `expect` 開頭、裡面真的有斷言的輔助函式，否則紅；開頁用的輔助函式裡的斷言不算。例外寫在該檔的清單並附理由。

`pnpm db:redact` 的 dry-run 與 `--apply` 測試只使用暫存目錄內的合成 SQLite 資料庫；不會讀寫使用者的實際資料庫。測試中的憑證字串由執行期片段組合，不在原始碼保存完整假 token。

## 介面契約與錯誤路徑

- **文件與實作一致**：`tests/mcp/docs-parity.test.ts` 確認每個已註冊的 MCP operation 都在 `docs/mcp-tools.md` 出現，文件也沒有提到不存在的 operation 或 dispatcher；`tests/server/rest-docs-parity.test.ts` 對 `docs/rest-api.md` 與 REST 路由表做同樣檢查（路徑參數名稱與查詢字串不影響比對）。新增或移除工具與路由時，兩邊要一起更新。
- **REST 嚴格輸入**：`tests/server/rest-strict-input.test.ts` 對每個寫入路由送出帶未知欄位的 body，要求 400 並點名該欄位；沒有 body 的路由必須列在測試內並寫明原因。另檢查所有路由都經 `parseRequestInput` 驗證，不直接呼叫 `safeParse`。
- **資料庫無法寫入**：`tests/storage/sqlite-errors.test.ts` 以建構的錯誤涵蓋 busy、唯讀與磁碟已滿的分類（磁碟已滿無法在測試中可攜地重現）；唯讀情境在 storage、server 與 MCP 測試中以 `PRAGMA query_only` 或唯讀連線重現，不依賴 chmod（root 與 Windows 的行為不同）。
- **破壞性與維護操作的錯誤路徑**：`tests/storage/project-deletion.test.ts` 涵蓋找不到專案、名稱不符、備份目錄不可用、寫入鎖被占用與唯讀資料庫，每種都確認專案與 Session 仍在；`tests/storage/database-maintenance.test.ts` 涵蓋缺少資料庫、非 SQLite 檔案、外來資料庫、完整性檢查失敗（以 `writable_schema` 讓索引指向錯誤頁面，各平台一致）、備份失敗與 schema 過新，並確認檔案未被修改；`tests/storage/handoff-importer.test.ts` 涵蓋排除不讀取、`maxFiles` 上限、超出專案根目錄的路徑與符號連結。
- **鎖定下開啟**：`tests/storage/database-initialization.test.ts` 與 `tests/mcp/server.test.ts` 以第二條連線明確持有、再釋放寫入鎖，確認目前 schema 的資料庫在鎖定時仍可讀取、待 migration 時回傳 `DATABASE_BUSY` 且不寫出備份，釋放後下一次呼叫即恢復；`tests/mcp/store-access.test.ts` 以手動時鐘確認重試次數有上限，不依賴實際時間。

## 介面語言

- **訊息目錄**：`tests/web/i18n/catalog.test.ts` 確認 `zh-TW.json` 與 `en-US.json` 的 key 與 `{placeholder}` 完全一致、沒有空字串、沒有已不再使用的 key，且 `apps/web/src` 裡沒有寫死的中文字串（只允許 `資料不足` 這類資料標記）。不存在的 key 由型別檢查擋下（`t()` 只接受 `MessageKey`）。同一檔案也測試插值、單複數與常數標籤表隨語系切換。
- **測試也不寫死介面文字**：單元測試以 `t("key", 參數)` 取得預期文字；E2E 以 `tests/e2e/helpers/i18n.ts` 的 `tt()`、`ttPattern()`、`textIn()` 從同一份 JSON 取字。`tests/web/i18n/e2e-copy.test.ts` 會在 spec 把中文直接傳給 locator 或文字斷言時失敗（伺服器與 fixture 寫入的資料除外）。
- **時序問題用攔截固定順序**：要測「請求還在進行時又發生寫入事件」、「面板程式碼還沒載入就先選了一列」這類時序時，用 `page.route` 把那個請求擋住，等觸發條件發生後再放行，不要靠固定的等待時間碰運氣。例如 `tests/e2e/knowledge-palette-identity.spec.ts` 擋住每個專案清單請求，`tests/e2e/session-panel-sequence.spec.ts` 擋住 `AppOverlays` 的程式碼。這樣舊版每次都會失敗，修好後每次都會通過。
- **virtual list 的列不一定在 DOM**：多個 spec 共用同一個資料庫，目標列可能在可視範圍外而未被渲染。依文字找 virtual list 的列時，使用 `tests/e2e/helpers/virtual-list.ts` 的 `scrollVirtualListToRow()`，不要直接對列做 `filter({ hasText })`。
- **長清單的位置**：`tests/e2e/virtual-list-position.spec.ts` 在三個瀏覽器量每一格畫面裡的第一列與清單總高：設定捲動位置後不輸入、一小步一小步往上捲、轉滾輪，以及重讀後列數或順序改變。公式在 `tests/web/utils/row-layout.test.ts`。讀位置要在該格畫完之後，`requestAnimationFrame` 的回呼早於排版。
- **指令面板與選單的 axe 只掃開啟的元件**：整頁 axe 由主要頁面的測試負責。`accessibility-states.spec.ts` 的指令面板與「open menus」測試以 `seriousViolations(page, label, scope)`（`AxeBuilder.include()`）限定在開啟時加入或改變的部分：指令面板是背景遮罩與其中的 dialog；選單與日期選擇是 Teleport 到 `<body>` 的面板，加上變成 `aria-expanded="true"` 的觸發按鈕。這兩項測試原本在每個狀態都掃描整頁。總覽頁有約 370 個工作熱度日期按鈕，axe 檢查的節點約為指令面板的 20 倍，所以指令面板測試的四次整頁掃描占了大部分時間（Firefox 約 17 秒，慢的 runner 會逾時）。axe 解析 `aria-controls`、`aria-activedescendant` 等 ID 參照與色彩對比時仍查整份文件，在面板、選單與觸發按鈕注入的缺陷，限定範圍與整頁掃描抓到的項目相同。同檔其他對話框測試仍掃整頁，因為所在頁面較輕，每項只要 2–4 秒。
- **偏好設定**：`tests/web/stores/preferences-store.test.ts` 涵蓋編輯器與語言的保存與還原，以及無法使用 localStorage 時的退回行為。
- **E2E 預設**：Playwright 以 `locale: "zh-TW"`、`colorScheme: "dark"` 執行，所以既有測試維持以繁體中文文案斷言。介面只有深色：「stays dark when the system and an earlier saved preference ask for light」測試在系統設成淺色、瀏覽器存著舊的淺色偏好時確認畫面仍是深色，桌面修復頁由 `tests/desktop-core/renderer-tokens.test.ts` 確認；「switches the interface language」測試從頁首切換英文並確認重新整理後保留；另有英文版在 640／390px 的水平溢位檢查，因為英文文案較長。

## CI

`.github/workflows/ci.yml` 在每個 PR 與 `main` push 執行：

- **Quality**（`ubuntu-latest`、`windows-latest`、`macos-latest`）：每個 OS 在多台 runner 上平行執行：storage 套件（最長的一組）分成幾片，每片一台（見「儲存測試的分片」）；`rest` 腿是其餘套件；Ubuntu 另有 `performance` 腿執行效能門檻與檢索品質回歸。`pnpm test` 等於 `pnpm test:rest` 加 `pnpm test:storage`，每個測試檔在每個 OS 只在一台執行。每台都先 `pnpm install --frozen-lockfile` → `pnpm build`（workspace 套件透過 `dist/` 互相引用，要先 build）。與作業系統無關的靜態檢查只在 Ubuntu 的 rest 腿、測試之前各執行一次：`pnpm lint`、`pnpm format:check`、`pnpm check:unused-exports`、`pnpm typecheck`，壞掉的推送幾分鐘內就看得到是哪一步紅；Windows 與 macOS 的 rest 腿只再跑 `pnpm format:check`。覆蓋率版本與一般版本執行相同的測試檔，所以每個檔案在每個 OS 只跑一次：Ubuntu 跑覆蓋率版本（含覆蓋率門檻），Windows 與 macOS 跑一般版本。rest 腿另外執行 `pnpm run verify:backup-worker-build`（用 production build 和合成資料啟動 worker）、獨立套件與 `pnpm start` 的 smoke test、script 單元測試。分支保護與發行檢查使用的 `Quality (<OS>)` 是彙總檢查：每個 OS 的腿是一個 job（`quality-part-<OS>`），storage 的分片是另一個（`storage-part-<OS>`），三個 OS 各用 YAML anchor 共用同一組步驟；彙總從 `needs` 讀這兩個 job 的結果，該 OS 的每條腿與每一片都 success 才是 success，Ubuntu 另外要求 `storage-coverage`（各片合併後的覆蓋率門檻）；失敗、取消或略過都判失敗，其他 OS 照各自的結果回報。`needs` 帶的是每個 job 最新一次嘗試的結果：重跑失敗的腿時彙總跟著重跑、讀新的結果；只重跑彙總時讀各條腿現有的結果，不會因為等不到狀態而失敗。第六輪之前彙總從 jobs API（`filter=latest`）讀腿：只重跑彙總時，沿用的腿還沒出現在新嘗試的列表裡，必定判 `missing`；腿剛結束時 API 也可能仍回 `in_progress`（第六輪紅隊 M2）。三個 `Quality (<OS>)` 另外要求 `Storage (Node 26)` 是 success：它彙總唯一檢查 VM steps、讀取工作量基準與基準變更紀錄的幾個 job（`storage-node-next-tests` 的各片與 `storage-node-next-work`；見「讀取工作量」），這樣這些門檻成為必要檢查，不必改分支保護，也不增加 runner 時間（彙總 job 只是等它）。`Read work cold and stable` 與三個系統的 `SQLite stress` 也同樣要求 success：GitHub 把略過的必要檢查當成通過，所以只有彙總逐一比對 `needs` 的結果，才能確定壓力測試真的跑完（#703）。目前沒有任何 job 可以略過；要允許時，逐項列進 `tests/scripts/check-aggregates.test.ts` 的 `MAY_BE_SKIPPED`，同一個測試也會擋下沒有接進彙總的新 job。發行仍要等三個名稱都通過。維護者主要使用 macOS；Windows 與 Linux 守住不同的路徑處理（大小寫、分隔符號、8.3 短檔名）與 shell 行為。
- **一項紅，其餘照跑**（#659）：一個作業裡的檢查各自執行，前面的檢查紅了，後面的仍然跑完，作業整體還是紅。每一步以 `steps.<id>.outcome` 寫明它真正需要的那一步（安裝或建置），再加 `!cancelled()`；安裝或建置失敗時，需要它的檢查不跑。指令鏈也一樣：`test:rest` 與 `test:coverage:rest` 用 `pnpm -r --no-bail --no-sort` 跑完 storage 以外的每個套件（少了 `--no-sort`，pnpm 會略過相依於失敗套件的那些），`test`、`test:coverage`、`lint`、`typecheck`、`test:performance`、`test:equivalence` 用 `pnpm run --no-bail` 跑完自己的每一段。步驟本身有先後的作業（打包後開啟、建置後試跑、發行）維持遇紅就停，名單與理由在 `tests/scripts/independent-checks.test.ts`；新增的檢查若會被前一項擋住，同一個測試會紅。
- **lint 與格式檢查的快取**：`pnpm lint` 的 ESLint 與 `pnpm format:check` 的 Prettier 用內建的 `--cache`，把每個檔的結果放在 `node_modules/.cache`，內容沒變的檔第二次不再讀。設定、Node.js、ESLint、Prettier 或外掛的版本一變就全部重算；ESLint 的快取不認得本 repo 自己寫的規則（`scripts/eslint-script-path.mjs`）和 TypeScript 的版本，所以 `eslint.config.js` 把這支規則與 `pnpm-lock.yaml` 的雜湊放進設定。`tests/scripts/check-cache.test.ts` 確認有快取時改壞的檔仍然紅。GitHub 每次都是全新結帳，沒有快取可用。
- **儲存測試的分片**：storage 套件用 vitest 內建的 `--shard=i/n` 分到 n 台，總數取自 `strategy.job-total`，所以改片數只改 `ci.yml` 的 `shard` 清單。Ubuntu 3、Windows 3、Node 26 3 是「最長一片不比其他工作裡最長的一條久」的最小值。Node 26 每次都從頭建資料庫（見下一條），分 2 片時實測 49 與 52 分，是整輪最久的一段；2027-01-02 依那一輪的各檔時間估算，分 3 片最長約 37 分，比 Windows 的 rest（實測 40 分）短。Ubuntu 與 Windows 用下一條的範本，最長一片估計約 27、29 分。macOS 只有 1 片：macOS 的機器少（免費額度同時最多 5 台，全部 20 台），分多片容易排不到，分 4 片時有一片等了 18 分鐘仍沒有機器，被 GitHub 取消；改用下一條的範本後，1 片估計 40 到 69 分。再多片不會讓整輪更早結束，多出來的只會排隊。片由檔案路徑的雜湊決定，不維護各檔時間的清單。`tests/scripts/storage-shards.test.ts` 真的列出每一片的檔案，聯集必須等於整個套件、兩兩不重複，少一片、重複一片或總數寫錯都會紅。Ubuntu 的每一片只記錄覆蓋率（`vitest.coverage-shard.config.ts`，不判門檻），`storage-coverage` 確認每一片都送到後合併，再以原本的 `vitest.coverage.config.ts` 判全部門檻。有測試紅時，那一片照樣上傳，門檻也照判（每個 `vitest.coverage.config.ts` 都設 `reportOnFailure`，`rest` 腿的套件也一樣）：紅的測試仍讓該片與合併的作業紅，少一片也紅。每台各自安裝與建置：建置只要 14 到 38 秒，共用一份要先等一台建完再上傳、下載，反而比較慢。
- **測試資料庫的範本**：storage、server 與 MCP 的測試開新資料庫時，不從第一個 migration 跑起（約半秒），而是複製一份開跑前先建好的（幾毫秒）。範本由 `tests/helpers/database-template-build.ts` 在每次執行開始時用當下的產品碼建一次，watch 模式重跑時重建，執行結束就刪，所以不會用到舊結構；產品沒有為此加任何開關，換掉的只有「把空資料庫填滿」那一步（`tests/helpers/database-template.ts`），建檔、發布與開啟仍是產品自己的。每份複本重新產生資料庫代號、版本作者與 migration 的套用時間。`tests/storage/database-template.test.ts` 逐表逐欄（含全文索引的內部表、頁面位置與連線設定）比對複本和從頭建的資料庫，只允許這三欄不同，這三欄就是兩次從頭建之間會不同的全部。測升級、舊版檔、建立與連線的測試檔一律從頭建，名單與理由在 `tests/helpers/database-template-files.ts`，用到相關函式卻沒列進去時 `tests/scripts/database-template-files.test.ts` 會紅。測試啟動的子行程也是從頭建。CI 各有一條全部從頭建：storage 是 Node 26 的各片，server 與 MCP 是 macOS 的 rest 腿；本機設 `TEST_DATABASES_FROM_NOTHING=1`。
- **最低 Node.js 版本**：Quality 的三個系統都用 `engines.node` 的下限 24.24.0（桌面 App 內建的版本）執行 `check-sqlite-version.mjs` 與全部測試；所有用 24 的作業都固定在 24.24.0（runner 映像快取的較舊 24.x 會讓 store 拒絕開啟）。Ubuntu 帶覆蓋率插樁，Windows 與 macOS 不帶；兩種設定跑同一批測試檔、載入同一批 setup 檔（見下方「覆蓋率」）。`Storage (Node 26)` 用最新的 26.x。storage 的 VM steps 案例與工作量基準只在 Node 26 檢查。
- **撥快的時鐘**：`Storage (Node 26)` 的 storage 測試把時鐘撥到現在往後 5,200 天，寫死的日期在到期之前就會紅；其他作業都用真實時鐘，只有真實時鐘才出現的錯由它們守。`tests/storage/clock-ahead.test.ts` 確認測試行程、子行程與 worker 的時鐘真的在未來，也確認只有那一步撥快。檔案與行程的時間仍是真實的，拿它們和 `Date` 相減的測試不能這樣跑。本機重現（在 repo 根目錄）：`TEST_CLOCK_AHEAD_DAYS=5200 NODE_OPTIONS="--require=$PWD/tests/helpers/clock-ahead.mjs" pnpm --filter @work-intelligence/storage test`。
- **生產依賴安全稽核**：Ubuntu 的 Quality rest 腿執行 `pnpm audit --prod --audit-level high`；生產依賴出現 high 或 critical 級別漏洞時，檢查會失敗。
- **效能門檻**：Ubuntu 另有一條 `performance` 腿，在自己的 runner 上執行 `pnpm test:performance` 與檢索品質回歸，不排在 storage 測試之後；某個案例第一次量測超過門檻時，會只針對該案例再量一次，第二次仍超標才判定失敗；門檻不變，結果表以 `remeasured` 與 `firstPassP90Ms` 標示。效能基準只跑一次，避免在 OS matrix 重複佔用 CI 時間。5,000 Sessions 匯入 50,000 events 的 20 秒上限則在 `pnpm test` 中跨平台執行。最近一次本機量測中，5,000 Sessions／1,000 個合成未結項的清單 p90 為 2.09 ms（上限 250 ms）；100 筆 Session digest 的 pending-items 批次查詢 p90 為 4.61 ms（上限 100 ms，先前量測為 8.11 ms）。
- **可攜式匯入／匯出記憶體門檻**（1.6.48 起，取代匯入結構預檢門檻）：`pnpm test:performance` 在讀取路徑 gate 之後執行 `apps/server/bench/project-transfer.bench.mjs --check`（讀 `apps/server/dist`，需先 build）。它以合成資料產生 10、40、100 MiB 的匯出檔，每個操作（匯入預覽、匯入、匯出）在新的 Node 行程以桌面後端的 heap 旗標執行，量 `process.resourceUsage().maxRSS`。門檻：最大檔與最小檔的峰值 RSS 差距不超過 140 MiB（`WI_TRANSFER_RSS_GROWTH_MIB`），任何一次不超過 400 MiB（`WI_TRANSFER_RSS_LIMIT_MIB`）。本機（Linux、Node 22）量測：10 MiB 預覽／匯入／匯出峰值 96／114／98 MiB，40 MiB 127／154／121 MiB，100 MiB 199／220／128 MiB；記憶體隨列數增加（約每列 0.6 KiB），不隨文字量增加。桌面 smoke workflow 在 Windows、macOS、Linux 另以 `--sizes=10,40` 執行同一 gate，並以 `packages/storage/bench/worker-cold-start.bench.mjs 15 --check` 量背景子行程的冷啟動（fork 到第一次匯出完成；本機中位數 104 ms、p90 132 ms，上限 p90 400 ms）。
- **Recall evaluator 效能門檻**：同一個 `pnpm test:performance` 另以 5,000 筆合成 Sessions、MCP in-memory transport 與真實 snapshot 流程量測 recall/context evaluator，15 次執行的 p90 上限為 1,000 ms。此數字涵蓋唯讀來源備份、scratch store 啟動、必要的 scratch 索引同步與兩個 MCP 呼叫；不使用使用者資料庫。最近一次本機量測 p90 為 259.19 ms（median 250.06 ms、max 263.91 ms），整體讀取效能 gate 23/23 通過。
- **Knowledge 信任狀態批次查詢**：`recall (20 Knowledge hits with staleness)` 以 20 筆帶 `appliesTo` 的過時 Knowledge 作為 recall 命中，p90 上限 250 ms。recall 與 `work_get_context` 會替每筆 Knowledge 命中標示過時與確認／推翻次數，這些資訊必須一次批次讀取；逐筆讀取時，每筆都要重新掃描之後的 Session。本機 Windows 量測（5,000 Sessions）：改為批次前 p90 1,414 ms（median 1,217 ms），改為批次後 p90 113 ms（median 88 ms）。
- **Session 條件式重讀**：`getSessionDetailForAgent (full + revision, 200 nodes)` 量測完整讀取並計算內容 revision，`getSessionDetailForAgent (unchanged knownRevision, 200 nodes)` 量測帶回相同 revision 時只回傳識別資料的路徑，p90 上限各 250 ms。精準讀取也由完整詳情計算 revision；本機 5,000 Sessions 單次量測，三個 `getSessionProjection` 案例 median 由 0.75–1.36 ms 變為 3.19–3.84 ms，完整讀取＋revision 3.2 ms、unchanged 3.54 ms（量測時機器負載高，僅供參考）。
- **Recall evaluator CI smoke**：Quality 的 Ubuntu、Windows、macOS 三個 rest 腿都執行 `pnpm run test:recall-eval:example`，在暫存目錄建立合成 SQLite，結構化代入臨時 project root 與本次 seed 的 Session／Knowledge ids，再直接用目前 Node 執行 evaluator，避免 shell 路徑與 `pnpm` shim 差異。recall 與 context 正例必須都達 hit@1、hit@5、MRR = 1；負例預期為 `confidence: "none"`，任何不符都以非零結束。CI 明確傳入暫存 `--db`，不讀取 `data/`。
- **檢索品質門檻**：`pnpm test` 在三個 OS 都包含虛構合成資料的 storage 評估；Ubuntu 另以 `pnpm test:retrieval-quality` 明確顯示 hit@5／MRR 門檻結果。
- **MCP 回應大小門檻**：`pnpm test` 在三個 OS 都執行合成資料的回應大小測試；Ubuntu 另以 `pnpm test:response-size` 顯示各工具序列化字元數並檢查上限。
- **E2E**（`ubuntu-latest`，與 Quality 同時開始）：每個瀏覽器一個 job，在 Playwright 官方映像裡以 `E2E_PROJECTS=<瀏覽器>` 執行 `pnpm test:e2e`；必要檢查 `E2E (Chromium + Firefox + WebKit)` 會等三個瀏覽器 job 全部通過。本機不設 `E2E_PROJECTS` 時依序跑三個瀏覽器。Chromium 執行完整回歸，Firefox 執行 `@cross-browser` 與 `@accessibility` 流程，WebKit 執行 `@cross-browser` 核心流程。Chromium 與 Firefox 會在六個主要頁面、系統狀態與備份管理頁執行 axe，critical／serious impact 的違規（包含色彩對比）會使測試失敗；第一次使用清單另在無專案狀態執行 axe，並在 1440／960／375px 檢查水平溢位。備份刪除確認也有鍵盤操作 E2E。三個瀏覽器分開執行，使用各自的暫存 SQLite 與隔離的 Agent home/config 路徑；失敗的測試由 Playwright 原地重試（CI 上 `retries: 2`），不再把整個瀏覽器專案從頭重跑：過去整個重跑沒有救回過任何一次，只把真正的失敗延後 5–10 分鐘才變紅。失敗，或原地重試後才通過時，以 `playwright-results-<瀏覽器>` 上傳 `test-results/`（含失敗那次的 trace）供除錯。測試伺服器載入正式建置的 Web 與 API，並共用一個 port；登入服務與 Agent 診斷使用注入的虛構狀態，不查詢主機設定或排程器。正式啟動程序不由此 E2E 涵蓋。CI 上的 WebKit 是 Ubuntu Playwright 執行環境，不等於 macOS Safari 實機驗證。
- **紅了看哪裡**：`ci.yml` 設 `WI_TEST_REPORT_DIR=test-reports`，每個 vitest 設定在這個變數存在時多寫一份 JUnit 報告（每個測試的耗時、失敗訊息與堆疊、測試印出的內容；`tests/helpers/ci-test-report.ts`，本機不設就沒有任何改變），效能門檻與讀取工作量這些不是 vitest 的步驟把輸出 `tee` 到同一個資料夾。作業失敗時上傳成 `test-report-*` artifact（保留 14 天）；Windows 的 Quality 腿綠的時候也上傳，並在工作記錄列出超過 2 秒的測試（`tests/helpers/slow-test-report.mjs`）。SQLite 壓力測試併在原本的 `sqlite-stress-<OS>`、E2E 仍是 `playwright-results-<瀏覽器>`。測試資料都是合成的，測試步驟的環境沒有任何 secret。
- **重跑才通過**：同一次執行的第 2 次以後嘗試（`run_attempt > 1`）通過時，該作業在摘要寫一行並發一則警告，先前哪裡失敗要看前幾次嘗試；不改紅綠結果，也不擋合併。CI、規模、等價性與桌面 workflow 的每個作業都以這一步結尾（`tests/scripts/check-settings.test.ts`）。
- **桌面 workflow 何時要跑**：`desktop-runtime-spike.yml` 的 `RELEVANT` 與 `desktop-smoke.yml`、`desktop-package.yml` 的 `paths` 要涵蓋 runtime 打包的所有輸入。`tests/scripts/desktop-runtime-inputs.test.ts` 從 server、MCP、Web、desktop-core 的 workspace 相依與建置腳本的 import 推導這些輸入，漏掉一個就失敗。三個桌面流程的檢查都不是分支保護的必要檢查。

`.github/workflows/release.yml`（推送 `v*` tag，或在 `main` 手動觸發並輸入版本時執行）使用相同結構：Quality 矩陣與三個瀏覽器的 E2E job 同時開始，每個 OS 的測試只跑一次，`Publish GitHub Release` 需等全部成功；發行 workflow 的 E2E 失敗時改以 `release-playwright-results-<瀏覽器>` 上傳 `test-results/`。

**瀏覽器映像**：會開瀏覽器的三個 job（`ci.yml` 與 `release.yml` 的 E2E、`equivalence.yml` 的 Equivalence）在 Playwright 官方映像 `mcr.microsoft.com/playwright` 裡執行，瀏覽器與它們的系統套件都在映像裡，沒有安裝步驟。以前每個 job 跑 `playwright install --with-deps`，它的 apt 步驟會卡在沒回應的鏡像（log 停在 `Get:… archive.ubuntu.com`，不是瀏覽器下載），所以曾設 8 分鐘上限；上限只能讓它早點失敗，12-23 一夜仍逾時三次。映像版本必須等於 `pnpm-lock.yaml` 的 `@playwright/test` 版本，並以 digest 釘住；升級 Playwright 時兩處一起改，`tests/scripts/playwright-image.test.ts` 會檢查。系統版本選 `resolute`，與 `ubuntu-latest` 相同。job 以 `--user 1001`（runner 的使用者）執行，不用 root，Chromium 的沙箱與檔案權限測試才和以前一樣。

Coverage 使用模組局部門檻；各套件分開量測，因此沒有設定跨套件合併總門檻。core、project-policy、shared 於 2026-09-26 的 macOS 基線分別為 100%／100%／100%／100%、99.27%／98.55%／100%／99.26%、95.45%／81.25%／100%／95.45%（statements／branches／functions／lines）；project-policy 的 Windows branches 為 92.75%，因平台路徑分隔符走不同條件。

A1 新增合成 runtime 的 `getMcpRuntimeStatus (cached identity)` p90 ≤ 50 ms，以及 `MCP guarded finalize (schema check)` p90 ≤ 250 ms。前者複製建置檔到測試目錄再量測暖快取狀態讀取，後者在同一 write transaction 核對 schema 後 finalize；不使用實際資料庫或 Agent 設定。

`tests/mcp/server.test.ts` 的報告回歸透過真實 MCP in-memory transport 與 dispatcher 儲存、冪等重送及重試報告，確認內層服務共用 schema 保護交易。另在隔離 SQLite 注入 INSERT 失敗，驗證先前目前版本與未完成請求均保留，移除失敗條件後可重新提交；不使用使用者報告。

Windows CI 的 coverage 曾讓 recall evaluator 誤判案例與未結項 supersession 稽核案例各耗時約 6 秒，超過 Vitest 預設 5 秒。這兩個包含檔案 SQLite 建置／快照或多次寫入的整合案例各使用 15 秒 timeout；保留所有斷言、其他測試的預設時間與獨立效能門檻。

Server 測試同樣會開啟真實 SQLite 檔案、建立備份並執行 CLI；Windows CI 上新建檔案可能短暫被鎖住，SQLite 會等到 5 秒的 busy_timeout，剛好碰到 Vitest 預設的 5 秒上限（2026-10-07 曾在刪除專案備份、CLI 列出備份等不同案例輪流逾時）。因此 server 的一般與 coverage 設定都比照 storage 使用 20 秒 `testTimeout`，斷言不變。`testTimeout` 只用來偵測卡住的測試，速度由工作量斷言與 Ubuntu 的效能門檻判定；同一批檔案在 Windows runner 約需兩倍時間（storage 1,017 s 對 Linux 504 s），曾因此在 20 秒上限逾時，所以 storage、server、MCP 在 Windows 的上限是 60 秒。

A2 另以 286 個合成過期 lease／tmp（每次計時前重建，建置資料不計時）量測狀態讀取及 MCP 註冊清理，兩者 p90 上限各為 100 ms。測試涵蓋 TTL＋60 秒邊界、每次 64 次刪除嘗試上限、重複讀取收斂、刪除失敗、非 UUID 檔案、符號連結及 scope 隔離；runtime 單元測試 mock `tmpdir()`，其餘本機驗證使用隔離 HOME／TMPDIR。

### Schema 33 升級與舊匯出檔匯入

- `tests/storage/database-initialization.test.ts` 檢查 migration 前備份與寫入鎖的關係（#618）：2 個與 3 個真實子行程同時開啟舊 schema 資料庫時，只會有一份 `pre-migration-vN` 備份、沒有 `-2` 檔，事先放在備份資料夾的手動與 `pre-delete` 備份都保留，所有行程都成功；備份在鎖內寫出，所以另一個程序在未鎖定檢查與取鎖之間完成升級時，這個程序不再寫備份；贏家持鎖超過等待上限時，輸家得到 `DATABASE_BUSY`（不是 `DATABASE_MIGRATION_BACKUP_FAILED`），等待上限在失敗後還原為 5 秒，贏家結束後重試成功且只有一份備份；舊的 rollback-journal 檔在持鎖時也能備份；備份失敗時 schema 不變、鎖已釋放。測試用的等待上限由 `initializeWorkIntelligenceDatabase` 的第四個參數注入，所以不必真的等 30 秒。`tests/storage/migration-interruption.test.ts` 的 kill 點測試涵蓋鎖內備份與遷移被中斷的情形。同一個檔案也檢查升級在提交前失敗時備份的去留（B32 第 9、10 輪）：確認檔案未變才刪；rollback 留下 hot journal、COMMIT 回 I/O 錯誤、WAL 的 COMMIT 失敗、交易仍開著（ROLLBACK 失敗，拿掉 `isTransaction` 條件時這個測試會失敗）都保留；無法確認而保留時不 prune，事先放的 v40、v44 兩份在第一次失敗後都在，第二次失敗時只有寫備份前的 prune 把資料夾減到 2 份再加這次的 1 份。
- `tests/storage/schema-33-upgrade.test.ts` 以 store API 寫入代表性資料（Session、changed files、決策、evidence、連結、Knowledge、知識頁與版本、各狀態候選、未結項、報告請求），倒回 schema 31 後重新開啟：只建立一份 `pre-migration-v32` 備份、每張資料表（含搜尋索引）在舊欄位上的列數與內容雜湊不變、FTS 有結果、第二次開啟不再遷移也不再備份；備份失敗時不遷移，資料庫維持 schema 31。`tests/storage/schema-migrations.test.ts` 檢查 32 → 33 的 DDL、可為空欄位與兩個索引被查詢計畫採用。
- 時間欄位只有一個讀取函式 `readInstant`（三種結果：範圍內、範圍外、不是時刻）與一份欄位清單 `TIME_COLUMNS`（plan K2，migration 57）。`tests/core/instant.test.ts`：語料與 6 萬段隨機文字（年份 −200000 到 200000、無效的月日時分秒與時差、1 到 9 位小數、擴充年份）的類別與值都等於以 JavaScript `Date` 逐欄推算的結果（B18）；2 萬對隨機時刻讀回自己、文字順序等於時間順序（B33）；SQL 辨識式在語料、隨機文字與它們的值上等於 `readInstant(x)` 給回 `x`，並拒絕 NUL 結尾、全形數字、非文字值。`tests/schema/instant-contract.test.ts` 對凍結的 1.7 寫入驗證做差異測試：它接受與存下的每段文字都讀成同一個時刻（範圍外的讀成 `outside` 與確切時間，不搬進範圍）；寫入邊界以範圍拒絕 `0000-01-01T00:00:00+01:00`，時鐘設在 10001 年時也以範圍拒絕 `9999-12-31T23:59:59-14:00`。`tests/storage/stored-times.test.ts`：1.7.9 存下的四個 `-000001-…` 值讓升級在 preflight 停止，0 份備份、檔案 sha256 不變，逐行列出類別、筆數與確切時間，訊息不說是誰寫的（B3b）；範圍前、範圍後、不是時間三類同列（B3c）；`db:repair-instants` 拒絕清單外的原文與範圍外的時間，讀數不全時不改檔，四個讀數讓升級完成，值相異且照給定順序，事件與搜尋資料等於所屬 Session（B3d）；空字串只在覆蓋時間保留、在 `snoozed_until` 列出、在 convention 旗標變 NULL（B19）；只含合格值的資料庫經 migration 57 後資料列、stamp、data revision、`sqlite_stat1` 與 schema 文字都不變，report 為 `{}`，trigger 集合等於產生的集合，第二次改寫不寫任何列（B28）；欄位清單涵蓋 schema 中每個像時間的欄位、沒有預設值、沒有只測 NULL 以外的 CHECK 或唯一索引，產生的 SQL 對 `order`、`to`、`ended at`、`a"b` 也能編譯並拒絕（B18）；匯入以同一行文字拒絕兩類值、`.9999Z` 捨去成 `.999Z`（B20）；1.7 的 token 以時差寫同一時刻時被接受、讀不懂或範圍外的時間是無效 token，覆蓋時間的四種 1.7 狀態升級後只改寫法，列表與 context 從同一個位置計算新 Session（B31）。`tests/storage/handoff-importer-dates.test.ts`：日曆上不存在的記錄日期或 9999 年後的修改時間會略過並引用該日期，已匯入的交接先查到、仍是「已匯入」。提醒（`tests/mcp/*finalize-reminder.test.ts`）只在時間是範圍內時刻時寫出開始時間；一段工作的第一則使用者訊息沒有時區時不寫開始時間，不改用後面的訊息（Claude Code 與 Codex 兩版都測）。red team 對 K2 的修正（`stored-times.test.ts`）：preflight 停止時 WAL 檔與 1.7 rollback-journal 檔都逐位元組不變，新建的 UTF-16 檔在開啟時拒絕；以攔截 `prepare` 計算 `GROUP BY` 掃描，一般開啟、獨占開啟、只列出的 repair、帶讀數的 repair 與 `db:maintain` 各只掃一輪；同一段原文給兩個不同時間時拒絕且不改檔、相同時間合併；給定時間造成開始晚於完成或完成早於建立時照樣套用並回傳警告；知識頁 `sections_json[].sourcedThrough` 在升級、匯入與 preflight 都經 `readInstant`；刪掉或改掉一個產生的 trigger 後下一次開啟會發現並重建。`tests/server/cli.test.ts` 對 POSIX sh 實際執行印出的 repair 命令，並以 cmd.exe 與 PowerShell 的引號規則模型檢查同一個命令（含需要 `--read-hex` 的原文）；BLOB 值的訊息說明怎麼處理，不印沒有參數的命令。`tests/storage/baseline-reattribution.test.ts`：基準指紋的 `capturedAt` 經 `readInstant` 讀成保存的寫法，不是時刻的指紋不採用。
- 匯入欄位的格式（#659）：`tests/mcp/import-shape-enumeration.test.ts` 由格式表產生每個 JSON 欄位的邊界值，兩條匯入路徑匯入後走全部 REST 與 MCP 讀取，再匯出、再匯入；新欄位、新路由、新操作會自動納入，或在說明怎麼讀之前失敗。`tests/storage/import-release-export.test.ts` 匯入 `tests/fixtures/release-export/` 裡由舊版自己寫入並匯出的檔案；重產方法寫在同資料夾 `seed.mjs` 開頭。網頁的工作紀錄列、知識列與變更檔案清單由 `tests/web/components/imported-values-render.test.ts` 用同一批邊界值與沒有對應名稱的值渲染一次。
- `tests/storage/project-data-import-floor.test.ts` 把 schema 倒回匯入下限（31），確認每個之後新增的匯出欄位都有匯入預設值、舊匯出缺少的資料表可視為空，且每個 project-data 欄位都在可攜式格式中；`tests/fixtures/project-data-export-schema-31.json` 與 `-32.json` 是 v1.6.8 與 v1.6.21 build 以自己的 store API 匯出的合成資料，兩種策略下預覽與匯入都 0 衝突、各表筆數相同、再次匯入全部略過。

### Schema 31 revision 通知量測（2026-11-03，Windows）

依 backend skill 第 5 節，以獨立 Node 行程、同一份 5,000 Sessions 合成基準資料的全新 SQLite 副本，比較基準與 revision-trigger 分支；順序輪替三輪，每個 `read-paths.bench.mjs` 行程對 finalize 案例跑 15 次並取 p90，再取三個行程 p90 的中位數：

| `finalizeSession (related pending reminder)` | 三個行程 p90 | 中位數 |
| --- | --- | ---: |
| 基準 `c041388` | 122.48、78.55、87.27 ms | 87.27 ms |
| schema 31 分支 | 89.99、30.83、166.94 ms | 89.99 ms |

中位數差為 +2.72 ms（+3.1%）；兩者低於既有 250 ms p90 上限。大量匯入則以同一個合成 fixture（5,000 Sessions、50,000 events）比較 revision triggers 關閉與開啟；每輪是獨立測試行程與新資料庫，輪替順序五輪。trigger 關閉／開啟時間依序為：3,135.5／1,826.0 ms、4,358.1／8,982.1 ms、4,631.8／5,084.0 ms、5,375.4／5,026.1 ms、4,344.5／4,649.2 ms。配對增量中位數為 +304.7 ms；各組中位數為 4,344.5／5,026.1 ms，差 +681.6 ms（+15.7%）。每次都通過既有 20 秒斷言，門檻未調整。

這是單機診斷量測，兩組耗時分布重疊，須把增量視為粗略估計。機器為 Windows 11 build 26200、Node 24.16.0、Intel Core 5 120U、12 邏輯核心、31.6 GiB RAM；量測前可用 RAM 約 7.9 GiB。CPU 計數器在此執行環境不可讀，程序快照只顯示目前 shell、conhost 與 Idle，無法完整判定背景負載。完整 PR gates 仍以原有門檻執行。

## 檢索品質評估

先執行 `pnpm build`，再用 `pnpm eval:recall <題目.json> [--db <資料庫.sqlite>] [--out <結果.json>]`。需要 Node.js 24.24.0 以上的 24.x，或 26.15.1 以上；版本不符時在開啟或複製資料庫之前就結束，資料庫旁不會留下 `-wal`／`-shm`。未指定 `--db` 時使用 `WORK_INTELLIGENCE_DB`，否則使用 repo 的 `data/work-intelligence.sqlite`。題庫支援 JSON 陣列或 `{ "version": 1, "questions": [...] }`；最多 200 題、輸入檔最多 1 MB。每題必填 `mode`（`recall`／`context`）、`query` 和一項預期：`expectedIds`（最多 20 個 Session／Knowledge id）或 `expectedNoHit: true`。可選 `id`、`projectRoot`、最多 20 個 `paths`、`expectedConfidence`（`none`／`low`／`high`）；只有 recall 可用 `from`／`to`，兩端皆為有效的 `YYYY-MM-DD`，且日期端點包含在範圍內。Recall 固定取 MCP 回傳前 30 名；正例 hit@1／hit@5／MRR 的分母只算已評估的正例，負例另計，MRR 定義為 MRR@30。`expectedConfidence` 未指定時，報告會留空符合狀態，不從預期 id 推定 confidence。

Context 每題呼叫 `work_get_context` 的實際 MCP handler；排名只看 `relevant.sessions` 與 `relevant.knowledge`，各自依型別從 1 排到最多 5，不使用 recent 區段。Context 的 hit@1／hit@5 與 MRR 使用命中預期 id 的最佳型別內排名。Recall 對 Session 與 Knowledge 使用 MCP `work_recall` 的合併排序。若 scoped project 回傳 `skipped`（例如專案未追蹤），問題狀態會標為 `skipped`、不加入 no-hit 分母，並使整份評估失敗。

每題和整份報告的 `passed`（因此 CLI exit 0）表示：每個正例至少一個預期 id 出現在 MCP 回傳名單、明確指定的 `expectedConfidence` 符合、沒有 skipped，且預期 no-hit 沒有 `high` 信心。它不代表 hit@1／hit@5／MRR 達到品質門檻；CI 範例另要求兩個正例都排名第 1 並達 hit@1、hit@5、MRR = 1。

每題記錄 MCP text payload 的 JavaScript `.length` 與 `Client.callTool()` 耗時、MCP 回傳 hit 數；confidence 比對只在題目明確填入 `expectedConfidence` 時執行。`expectedNoHit` 以 MCP confidence 作為通過判準：`high` 會使該題及整份報告失敗並列於 `expectedNoHitWithHighConfidence`；`low` 即使有弱候選仍通過，但每題 `unexpectedHits`、`returnedHitCount` 與頂層 `expectedNoHitWithHits` 會顯示候選數量。`--out` 只在使用者明確指定時寫報告，省略則把 JSON 報告寫到終端；為避免意外覆寫，既有目標一律拒絕，請另選新檔名。也拒絕輸出到題目檔、SQLite 主檔、其 `-wal`、`-shm` 或 `-journal` sidecar，並以 exclusive-create 再防一次路徑競態。

唯讀保證來自 `DatabaseSync(source, { readOnly: true })`：先透過 `node:sqlite backup()` 對來源做一致快照，再由正式 `WorkIntelligenceStore` 和 linked in-memory MCP Client/Server 在 OS 暫存副本執行相同 recall/context 路徑。由此產生的索引追平只寫 scratch copy，確保尚未同步的來源索引不會漏掉新記錄。SQLite 為讀取 WAL 資料可能使用或建立來源旁的 `-wal`／`-shm` sidecars；這是 SQLite 正常唯讀 WAL 行為，評估器不會刪除它們。測試會逐位元組比對來源主檔和既有 WAL，並確認 records、search chunks/paths/FTS 與 dirty rows 不變、scratch 清理完成。

合成題目模板在 [`tests/fixtures/recall-eval-example.json`](../tests/fixtures/recall-eval-example.json)；`scripts/run-recall-eval-example.mjs` 在 OS 暫存位置建立資料庫並代入本次 seed ids，故範例不含固定的隨機 UUID，也不會碰使用者的 DB。CI 也嘗試把 `--out` 指向 SQLite 主檔與各 sidecar，確認命令失敗且檔案位元組不變。MCP evaluator 的 source/WAL 保持不變與 scratch dirty-index 命中由 `tests/mcp/recall-evaluation.test.ts` 驗證。

### 實驗紀律

檢索與知識類實驗遵守以下規則，避免數字看起來好看卻不可靠：

- 不同目標分開量測（例如找回舊工作、避免誤報、相關提示），不以單一 Hit@5 代表全部。
- 題目使用問題發生當時的歷史快照，不得洩漏之後才出現的知識。
- 門檻與 Go/No-Go 條件在實驗前寫下，實驗後不得調整。
- 私有資料只在本機唯讀副本上執行；repo 只保留合成資料與彙總數字。

## Agent MCP 回應大小

`pnpm test:response-size` 以虛構合成資料透過 in-memory MCP transport 呼叫工具，計算 Agent 實際收到的文字長度（JavaScript 字元數，不是 UTF-8 位元組或 token）。所有工具的文字結果都是緊湊 JSON。資料包含 20 筆 Session、10 筆共用同一段舊規劃的 handoff、完成工作的決策與陷阱、4 筆 Knowledge、3 頁 Knowledge page，以及 9 筆未結項；資料庫只在記憶體中建立，不讀取 `data/` 或使用者資料。一般未結項頁面為 2,183 字元；另透過合法的舊格式匯入資料建立超過 4,000 字元的全文，確認 storage 與匯出／匯入保留全文，而 MCP 單筆最多回傳 4,000 字元並以 `textTruncated: true` 標示截短。另一個邊界案例以合法的 4,000 字元項目文字作為輸入，同時把合成專案名稱與 Session title 設成含引號、反斜線及換行的超長已存 metadata；測試量完整序列化後的 MCP JSON，確認未結項頁面不超過 30,000 UTF-16 code units，且縮短欄位均帶對應的 `Truncated` 標記。最近一次本機測試中，這個最長頁面為 22,270 UTF-16 code units；MCP 專用 `pageSize` 預設及上限為 5、傳入 6 會被拒絕。REST 仍使用共用的 100 筆上限並保留完整文字。

`work_get_context` 的預算（帶焦點 9,800、不帶 15,800 字元）量的是 storage 回傳物件的完整緊湊 JSON，也就是 REST 回應；MCP 的 Agent 形式只會少掉完整的 `completeness`，所以不會更長。專案根目錄路徑也在回應裡，長度依機器而不同（Windows 與 macOS 的暫存目錄比 Linux 長），`tests/storage/context-budget.test.ts` 因此另以 200 與 240 字元的專案根目錄、加上專案慣例區塊執行兩種預算，讓 Linux 也能抓到只在長路徑超出的情形。量測預算內容的測試（例如 `context-inferred-paths.test.ts`）則用固定的專案根目錄，不用暫存目錄，結果才不會隨平台改變。

MCP 清單 regression test（`tests/mcp/tools-list-budget.test.ts`）以 MCP SDK 的 `Client` 和 linked in-memory transport 連接真實 server，對 `JSON.stringify(await client.listTools()).length` 直接量測完整序列化 tools/list 結果。這是 JavaScript UTF-16 code units（`.length`），不是只量 descriptions，也不是 UTF-8 bytes 或 token。A1 merge 的 44-tool 基線為 **81,487 code units**；把所有 description 設為空仍有 **46,474 code units**，所以必須縮減重複 schema/tool metadata。A2 的四 dispatcher 結果為 **3,769 code units**（比 A1 減少 95.4%），低於 **30,000 code units** 上限；A2 當時涵蓋 44 個 operation，第八輪 C1 新增唯讀未結項列表後為 45 個；第九輪 B3 新增整理請求／context／提交三項後為 48 個。測試逐一透過 `Client.callTool()` 路由所有 operation，確認操作索引 resource（上限 6,000 code units）列出每個 operation 與 dispatcher，且每個 `tool-contracts/{operation}` resource（單一上限 12,500）提供完整 schema、behavior、runtime validation 規則及 annotations，涵蓋錯誤回應與各安全分類；另測試任何層級的未知參數鍵都會被拒絕而非靜默丟棄。測試只使用 `:memory:` storage，不讀取使用者資料庫或任意本機路徑。

| MCP 工具與情境 | 第七輪開始前（字元） | 目前（字元） | CI 上限（字元） |
| --- | ---: | ---: | ---: |
| `work_get_context`，無 task | 16,175 | 14,689 | 16,000 |
| `work_get_context`，有 task | 26,247 | 9,038 | 10,000 |
| `work_recall`，預設 8 筆 | 6,807 | 2,605 | 3,500 |
| `work_recall`，5 筆 | 4,741 | 1,733 | 2,400 |
| `work_search`，預設 20 筆 | 15,896 | 7,128 | 8,000 |

- 第七輪開始前的數字是縮排 JSON；目前欄位取自第九輪 B3 最終合成回應大小測試，保留未結項脈絡；差距同時來自內容調整與移除縮排。兩列 `work_recall` 是 1.8.0 重量的數字：hit 不再帶關聯 `related`，大小不隨 hit 的關聯數增加（UTF-8 位元組：預設 2,613、5 筆 1,739）；5 筆的上限回到 2,400。`tests/mcp/recall-links-flow.test.ts` 另量測高關聯數、中英混合、emoji 與 JSON 跳脫字元的 hit：5 筆 2,038 字元（2,268 位元組）、8 筆 3,166 字元（3,534 位元組），同樣守住 2,400／3,500，並確認刪掉 hit 的全部關聯後回應長度不變。待審整理請求另有獨立的 context 預算情境。
- context 的上限以緊湊 JSON 計算；省略清單只計數已在其他區出現的項目，預算省略每區最多列 5 個 id，所以省略資訊不會擠掉相關內容。
- 來源核對壓力情境（20 個已引用 Session 全部更正）另有測試：無 task 15,638、有 task 9,517 字元，同樣守住上限並保留核對旗標。
- 檢索品質門檻獨立執行，避免靠移除正確結果縮小回應。

完整度（#659）：`tests/storage/completeness-agreement.test.ts` 對每個會截斷的視窗各讀「剛好到上限」與「多一筆」兩次，上限取自 `WINDOW_REGISTRY`（`window-registry.test.ts` 會核對原始碼中的常數），不另寫一份數字；確認 `windowCut` 找到的截斷與上限一致，被取代的舊旗標（`appliesToScanTruncated`、`truncated`）不再出現；上限太大或太慢、不適合在這裡建資料的視窗，指向另一個以視窗 ID 命名它的測試檔（推論路徑的三處截斷在 `weighted-path-knowledge.test.ts`，比對預算以少一個單位測試；`context-inferred-paths.test.ts` 經由完整的 `work_get_context` 找出用完預算的那筆 Knowledge，確認前一筆仍是 complete、這筆起是 `work_budget`；同一檔另確認寫入上限以外的 `appliesTo`（100 項清單中一項 4,096 字元、其餘為短路徑，超過萬用字元上限的 glob，以及寫入時遮蔽或小寫變長的項目）在 context、檔案歷史與召回（帶與不帶 `projectRoot`）都會比對而且回 complete，finalize 也不設 `knowledgeToReviewTruncated`；手動改過資料庫、大於讀入上限的列在 `stored-text-bounds.test.ts` 確認不讀、各路徑讀取回 `pending`（`skipped`）；接近匯入上限的大清單不影響別筆：`applies-to-budget.test.ts` 與 `tests/redesign/fixed/issue-659-applies-to-budget.test.ts` 固定。依路徑找 Knowledge（#612）另由 `applies-to-candidates.test.ts`（唯一符合的是第 2,001 筆時各讀取入口都找得到、封存與略過不互相干擾、finalize 追趕失敗仍成功）與 `applies-to-keys.test.ts`（比對命中必有共同鍵：固定反例、NFC／NFD 與大小寫組合、隨機樣式與路徑）確認）。匯入的清單（#659 mcp-a 第五、六輪）：`import-stored-lists.test.ts` 確認整份匯入與串流匯入都把 `appliesTo` 與 `changed_files_json` 存成同一個緊湊拼法、來源摘要相同、重複匯入不改任何列、只差空白的本機列與匯入列視為同一列、含非文字項目的清單照原樣保存，以及每條寫入路徑存下的清單本來就是緊湊拼法；大於讀入上限的變更檔清單（產品 merge 寫出的、v1.7.28 形狀的匯出檔）兩條路徑都照常匯入、資料相同；遮蔽讓 `appliesTo` 項目超過 4,096 字元的檔案在第一次匯入就整份拒絕並指出列，非空資料庫的 `dataRevision`、匯入稽核與既有列都不變；匯入存下的值是遮蔽的不動點（遮蔽本身不冪等：種子固定的 20,000 份憑證樣式清單，加上已知第二次遮蔽會再改變的清單），種子固定的 30 份清單匯入、匯出、再匯入得到相同資料；每個值超過 2,000,000 字元時訊息指出表、列與欄；`applies-to-scan-reads.test.ts` 確認依路徑找 Knowledge 的查詢以長度判斷清單是否為空、查詢計畫不變，並在 Linux 以冷連線的 `rchar` 確認不讀大於讀入上限的列；`staleness-budget-order.test.ts` 固定過時判定共用比對預算時三個消費者（Web 列表、in-doubt 清單、Agent 審查）的現況：每一列有結果或標示未檢查、未檢查的結果不留快取、重讀相同、每份預算用的單位不超過上限，只有一般列時單位是固定值，40 筆一般 Knowledge 都算出由 `tests/redesign/fixed/issue-659-staleness-order.test.ts` 固定。`tests/mcp/completeness-contract.test.ts` 確認 MCP 的讀取與 finalize 回條都不帶 `state: "complete"`、事件 `details` 裡名為 `completeness` 的欄位原樣讀回、ID 對不上的結果帶 `idRule`（各種結果見 `tests/mcp/agent-form.test.ts`）、`work-intelligence://agent/completeness` 涵蓋 `WINDOW_REGISTRY` 中訊號為 `completeness` 的每個視窗且不超過 3,000 字元，並禁止 operation 說明重新加回已集中到索引的完整度句子。`tests/storage/window-registry.test.ts` 的 `MAX_SILENT_WINDOWS` 為 0。

清單的總數（#659）：`tests/storage/response-list-totals.test.ts` 從 `WorkIntelligenceStore` 公開方法與 `UsageScanResponse` 的回應型別找出每個記錄清單。旁邊沒有總數、省略數或續讀的，要列在 `tests/storage/fixtures/response-lists-without-total.json`：`countedBy` 是被截短、由另一個欄位交代還有多少的，`picked` 是只挑幾筆、寫明為什麼不必有總數的，`whole` 是沒有截斷的。新的清單沒有登記、登記的清單已經有總數或不存在、指到的欄位不存在，都會紅。加上限的清單要移出 `whole`。字串清單與 `apps/mcp` 自己組的回條不在範圍。同一檔也要求 `WINDOW_REGISTRY` 裡會截斷清單的每個上限，都有一條資料比上限多的測試，確認列出數與總數。

匯入的往返（#659）：`tests/storage/import-stored-lists.test.ts` 對兩條匯入路徑驗證「匯入存下的每一列匯出後都能再匯入」，包含遮蔽讓值超過 2,000,000 字元、讓報告排版設定失效的兩個反例；`tests/storage/import-masks-once.test.ts` 驗證匯入只遮蔽一次（#675 起遮蔽本身就是不動點，原本「最多 8 輪、沒有穩定就整份拒絕」的迴圈已刪）：每張表、每個欄位（含架構圖）遮蔽過的列再遮蔽一次回傳同一列且計數為 0，以及需要數百輪才穩定的文字在兩條匯入路徑都匯入成功、匯出與再匯入相同。`tests/storage/stored-times.test.ts` 的匯入測試都跑兩條匯入路徑：清單中每個匯出的時間欄位與頁面 JSON 裡的 `sourcedThrough` 寫成 `+08:00` 後都存成標準寫法、標準寫法的檔案匯入再匯出逐位元組相同，以及改寫後才超過 2,000,000 字元的頁面在第一次匯入就被拒、資料版本、稽核與既有資料不變。寫入、匯出、匯入共用的上限（#735）：`tests/storage/write-bounds.test.ts` 驗證寫入拒絕與匯出清單，`tests/storage/write-bounds-history.test.ts` 用隨機寫入歷史與隨機匯入檔跑真的資料庫與兩條匯入路徑（預設約一分鐘；`RT_HISTORIES`、`RT_FILES` 加大，`RT_SHARD`／`RT_SHARDS` 分片），原本登記的反例在 `tests/redesign/fixed/issue-659-write-bounds.test.ts`。

Agent 固定閱讀量（`tests/mcp/agent-reading-budget.test.ts`：instructions、tools/list、核心 skill、操作索引、`work_get_context` 與 `work_finalize_session` 契約）的上限是量測值無條件進位到百位；量測值比上限少 100 以上時測試失敗，要求一起調低。#659 之後為 32,366（上限 32,400，之前 32,794）。

## MCP runtime 更新偵測

`tests/shared/mcp-runtime.test.ts` 與 `tests/mcp/server.test.ts` 以暫存 runtime installation 模擬 MCP dist、workspace dependency dist 在連線啟動後更新，並檢查 incomplete build、缺少 dist、多個 heartbeat、過期／損毀 lease、正常退出只清自己的 lease，以及 build finalizer 注入 fingerprint 後再讀取 identity 一致。`tests/server/doctor.test.ts` 與 `tests/server/server.test.ts` 以暫存 repository、HOME、Codex／Claude config roots 和 lease 驗證 Doctor/API 共用唯讀 Agent 診斷；涵蓋 registered／missing／unknown、skill hash drift、malformed JSON、malformed Codex TOML（MCP 表內外與 EOF comment）及不可讀 hook 設定，並比對設定檔檢查前後位元組相同。兩者的「無法確認 lease 目錄」案例把 registry 目錄換成同名空檔案、結束時還原，不依賴權限位元，所以 Windows 與以 root 執行的環境也會跑到。`tests/server/user-service.test.ts` 只在 OS 暫存目錄比對 macOS、Windows、Linux 服務設定內容，使用假服務管理器確認先預覽再確認、取消時沒有寫入、移除時保留資料與未支援平台不執行服務命令；CI 不安裝或操作實際服務。例外是 `tests/server/windows-task-expansion.test.ts`：Windows CI（`CI` 有值）先把產生的 Task XML 原樣登錄，確認 `schtasks` 接受；再換掉觸發條件與執行身分（SYSTEM 只寫 SID `S-1-5-18` 與 `RunLevel`，Task Scheduler 的 schema 沒有給 SYSTEM 用的 `LogonType`），登錄成暫時的排程工作並執行，由假的 runner 回報 argv 與工作目錄，確認拒絕規則依據的行為（`%OS%` 展開、單獨的 `%` 與不存在的變數保留、`$(Arg0)` 在 `schtasks /Run` 時保留、經 Task Scheduler API 帶參數啟動時被替換），結束時刪除工作；CI 上無法登錄或執行時失敗，不略過。`tests/agent-setup/checkout-hook-path.test.ts` 在 Windows 用真的 PowerShell 確認 `"`、`“`、`”`、`„` 都會結束雙引號字串。`tests/scripts/service-runner.test.ts`（`pnpm test:scripts`）在三個平台從含 `& ( ) @ % ^ ! ' ’` 的資料夾實際啟動 `scripts/service-runner.mjs`。E2E 以隔離 Agent home 驗證系統狀態頁（含服務狀態）、重新整理、首次使用四步與零 API 寫入。這些測試不讀寫實際資料庫或 Agent 設定。

`tests/server/desktop-launcher.test.ts` 在暫存 HOME 以假的桌面 App 驗證獨立版 `mcp` 轉給 App 啟動器、整合紀錄不可用時的拒絕規則，以及 `scripts/dashboard.mjs` 轉給 App；`tests/server/reminder-entries.test.ts` 以獨立版的打包方式建出兩個提醒入口，確認各自只執行自己的提醒、在跟隨的 worktree 也會回答；`tests/server/standalone-mcp-bundle.test.ts` 確認打包後的 MCP 不需要 checkout 就能啟動並提供參考文件，也限制三個入口啟動時載入的模組與大小；`tests/shared/database-location.test.ts` 確認 repo build 的資料庫路徑不受 `plugin-link.json` 影響。`pnpm test:standalone`（`scripts/smoke-standalone.mjs`，需先 `pnpm build`）在暫存目錄建置獨立套件、解開 tarball，以假的 HOME 與空閒 port 跑 `start`／`track`／`db backups`／`check`／MCP stdio，細節見 [standalone.md](standalone.md)。`pnpm test:start-smoke`（`scripts/smoke-start.mjs`，需先 `pnpm build`，約 1 秒）因 E2E 改用注入狀態的測試 server、不再涵蓋正式的 `pnpm start` 入口，所以直接啟動 `scripts/start.mjs`：HOME／USERPROFILE／APPDATA、config 目錄、`WORK_INTELLIGENCE_DB`、備份目錄都指向暫存目錄，使用空閒 port，等待 `/api/health` 正常（上限 30 秒）、確認 `/` 回傳 Web UI 的 HTML，再送 SIGTERM，確認程序結束且 port 已釋放；不會碰 `data/` 或預設 port。CI 的三個作業系統 Quality 作業都在 `pnpm build` 後執行，因此也涵蓋真實 Windows 的啟動入口。`tests/server/dashboard.test.ts` 以暫存 port 驗證 `pnpm dashboard`：server 已在執行時只印出網址、未執行時在背景啟動並等待 `/api/health`、port 被其他程式占用或未 build 時說明原因。

Root `pnpm build` 在任何 runtime dist 清理前建立排他的進行標記，完成所有 workspace builds 與 MCP entry fingerprint 注入後才移除；直接 runtime package build 使用相同標記。失敗時標記保留，狀態以 unknown 呈現。

## SQLite 多程序壓力測試（DT-07）

`pnpm test:sqlite-stress`（不在 `pnpm test` 內；`WI_SQLITE_STRESS_SECONDS` 設負載秒數，預設 45，`WI_SQLITE_STRESS_SEED` 重用種子）。三個平台與打包 smoke 跑同一份 `tests/stress/`。角色：4 個寫入行程（0、1 同時跑投影掃動，2、3 像命令列一樣不跑）、1 個只跑掃動的 `sweeper`、2 個讀取行程、1 個 checkpoint 行程（輪流跑四種模式；和產品的 `emptyWalInTime` 一樣從不等待，被占住就放手、每 50 ms 再試，最多 5 秒，因為會等讀者的 checkpoint 等待時占著寫入鎖，門檻量到的會是它）、快照行程、1 個 `api`（掃動之外每 20 ms 有一個列表請求到期）、1 個 `observer`（只讀佇列與檢查點）、1 個 `churner`（不跑掃動；刪除 Session，並每三輪用一個交易改 600 個 Session，超過掃動一片的 500）；寫入行程與 `sweeper` 會被 SIGKILL 後重開。掃動的清單是產品的 `PROJECTIONS` 加一個測試投影（`tests/stress/stress-projection.ts`：每個 Session 一列，`seen` 是 derive 讀到的佇列 revision；聚合是每專案列數）。測試投影在建立任何 Session 前先追平，所以負載期間沒有 walk。

c 是測試投影的 `last_revision`，rev(e) 是 e 的佇列列 revision。每個完成的快照、每次 SIGKILL 之後、最終檔，在一個讀交易裡各用一句 SQL 檢查（檢查到的 `rev ≤ c` Session 總數必須大於 0）：

- I1 前綴：沒有 Session e 滿足 rev(e) ≤ c 且它的列不等於 derive(e)。
- I2 不超前：沒有列的 `seen` 大於 c。
- I3 聚合：每個專案的計數等於該專案的列數。
- I4 說完成：只有在沒有 Session 滿足 rev(e) > c 時，投影才能說自己是最新的。

寫入行程、讀者、checkpointer、snapshotter、`churner` 停止後，只剩 `sweeper`。測試先提交一次刪除與 600 列的積壓，再握住寫入鎖 3 秒後回滾：之後沒有任何提交會叫醒掃動，待處理列數（含已刪除實體還沒回收的佇列列）仍必須在 30 秒內變成 0（以唯讀連線輪詢）。全部行程結束後，清單的表與聚合必須等於重設再重建的結果；最後依序停用測試投影、停用全部投影（沒有狀態列），各刪一個 Session，剩下的掃動必須仍能回收那一列。還原比對排除 `DERIVED_TABLES` 與清單的表、聚合，還原後 `projection_state` 是 0 列。結果檔的 `projection.advancedDuringLoad` 是停止時與開始時的 c 之差（以 revision 計），`projection.pendingAtStop` 是停止時的待處理列數；兩者只報告。`sweeper` 的掃動會吞下忙碌與 SQLite 錯誤，`busyGate` 只數它丟出的部分（開啟資料庫時）。

除了資料正確性，`busyGate` 也是門檻：寫入行程在 5 秒 `busy_timeout` 之後丟出的 `SQLITE_BUSY` 不得超過 max(5, 寫入次數的 2%)，其他角色一次也不行；checkpoint 的 `busy` 旗標只報告。

**量測（只記錄，不設毫秒門檻）。** 主測試的結果檔 `measuredMs` 有事件迴圈延遲、請求延遲（從到期時刻算起）、前景寫入、含 COMMIT 的持鎖時間（寫入與推進分開）、最舊等待、提交到所有投影追上的時間，各列 p50、p95、p99 與最大值。第二條測試用同一個種子、同一個寫入排程跑兩次：一次照產品推進，一次完全沒有投影，寫進 `perf-results/sqlite-stress-placement-<平台>.json`。它在 p95、p99 與最大值各算一次「推進讓請求多等的時間 ≤ 沒有推進時一次前景寫入的時間」，回答推進能不能留在回應請求的執行緒；只記錄，不判定紅綠。

## 桌面版打包與煙霧測試（1.6.45）

- `pnpm test:desktop-packaged` 對打包後的 App 做黑箱測試：含空白與中文字元的沙盒 userData 路徑、無 Node 的 PATH、第二個實例、缺少資料庫時開啟修復視窗、`--quit`、runtime 重用與竄改偵測、被拒絕的除錯開關，以及 macOS 的 codesign 與 DMG 掛載檢查（Windows 另有靜默安裝與解除安裝）。除非測的是互動行為（修復視窗、開啟 Dashboard），App 一律以 `--background` 啟動，避免開出外部瀏覽器；一個互動測試確認 `[shell] dashboard opened`，背景啟動確認沒有這行。清理沙盒前會等待並結束所有使用沙盒的程序，刪不掉時列出佔用者。Linux 本機通過 15 項，連跑 2 次。
  - 「安裝程式覆蓋執行中的 App」測試（Windows）必須使用真實的使用者 profile：安裝程式以不帶參數的 `--quit` 關閉 App，只找得到使用預設 userData 的實例。這會碰到真實的設定、資料庫、日誌與單一執行個體鎖，也可能關掉使用者正在用的 App，因此只在 `CI=true`（GitHub Actions 會自動設定）或明確設定 `WI_PACKAGED_STRICT=1` 時執行；在開發者本機預設略過，並在報告中印出原因。即使在 CI 上，只要真實 profile 下已有 `Work Intelligence`（或 `work-intelligence-desktop`）資料夾，測試會在建立任何東西之前中止，不覆寫也不刪除。判斷邏輯在 `apps/desktop/tests/packaged-smoke/installer-profile.ts`，由 `tests/desktop-core/desktop-installer-profile.test.ts` 涵蓋。 打包 smoke 對 OS 為 Dashboard 在 App 程序樹外開啟的瀏覽器（macOS Safari、Windows Edge），同樣只在 `CI=true` 或 `WI_PACKAGED_STRICT=1` 時結束；開發者本機只以警告列出，不結束。只用 `--background`／`--quit` 啟動的測試若出現新瀏覽器即判定失敗。結束程序時一律保護測試自身行程及其上層行程；上層鏈沿著 `ppid` 往上走，遇到比任一下層行程晚 1 秒以上建立的 pid（容許 `ps` 秒級時間的誤差；Windows 會重用已結束父行程的 pid，例如 App 新開的 Edge）即停止，已知建立時間的行程比對整條鏈中最早的時間，未知時間的行程不會中斷這項比對。這條規則與 Firefox 背景工作的歸屬判斷共用 `browser-process.ts` 的同一個走訪函式。
- Windows 測試目錄的鎖定方式與正式的 `%LOCALAPPDATA%` 根目錄相同（`icacls /inheritance:r`，只留目前使用者、SYSTEM 與 Administrators）。負向測試：`BUILTIN\Users` 可寫的根目錄，spike 以 exit code 78 與 `RUNTIME_UNSAFE_PERMISSIONS` 拒絕；packaged App 在沒有後端的情況下顯示修復視窗。Windows 的行為只能由 CI 驗證。
- 煙霧測試的 helper 遇到已穩定的 `NEEDS_REPAIR` 時立即失敗，不再等到逾時。
- `tests/agent-setup/hook-real-shell.test.ts`（只在 Windows）把產生器寫出的 launcher hook 指令依各 Agent 的解析方式實際啟動：Codex 用 `cmd /c`，Claude Code 分別用 Windows PowerShell 與 `pwsh`（CI 上找不到 `pwsh` 算失敗）。從含中文、空白、括號、`@` 與撇號的資料夾比對參數、stdin 與 stdout 的位元組和結束碼，並記錄每格的執行時間。它沒有執行 Claude Code 或 Codex 本身。2026-12-24 的 Windows CI（`110cbc5b`，`windows-2025` 映像）13 個測試全部通過，中文位元組與結束碼原樣傳遞；單次啟動 `cmd /c` 105–121 ms、Windows PowerShell 428–513 ms、`pwsh` 456–535 ms（只記錄，不是門檻）。`windows-hook.test.ts` 以注入的平台在任何系統上檢查寫入內容與舊格式的升級。
- desktop-core 的 Windows 測試每個測試行程只鎖定一個共用的上層目錄，子目錄繼承其 ACL。除非測試本身的對象是 ACL，否則使用 `fixtureAcl`：每個行程只對該上層目錄做一次真實的 ACL 讀取。
- 使用真實讀取器的 Windows ACL 測試會印出 `ACL steps:`，列出各步驟的耗時，並有 60 秒逾時。
- 備份 worker 記憶體不足（`backup_worker_out_of_memory`）的測試，以許多小物件強制 worker 上限為 64 MiB。
- `tests/desktop-core/desktop-builder-config.test.ts` 檢查每個打包變體的 electron-builder 設定都沒有 `null` 的檔案集項目，並重現重用設定時的失敗。
- 真實 Windows ACL 讀取、NSIS 安裝與升級、macOS 簽章與 Gatekeeper 行為，以及打包與記憶體數字，只有 CI 或實機能驗證，見 [1.6.45 更新說明](releases/1.6.45.md)。

## 效能回歸門檻

```powershell
pnpm build
pnpm test:performance
```

1.8.0（#659）起，讀取路徑以工作量判定，不以毫秒判定：每個讀取案例的語句數、列數、位元組與 VM steps 對照已提交的基準（見下一節「讀取工作量」）。`test:performance` 仍量每個案例的 median 與 p90 並印出，但只有下列項目仍以毫秒為門檻，因為它們的成本不在可計數的 SQL 裡：

- 五個重操作（備份、整庫匯出、專案資料匯出、匯入預覽、線上匯入）的操作總時間、health p90 與 event loop 阻塞。這些操作大多在 SQLite 備份 API 或子行程裡，沒有語句可數；有行程內的量測方式之前保留時間門檻（後續工作）。其中備份、專案資料匯出、匯入預覽與線上匯入的操作總時間不看毫秒，看它和同一輪固定工作的時間比值（見下表）。
- 三個 MCP runtime 案例（`getMcpRuntimeStatus` 兩種、`registerMcpProcess`）：成本在檔案與 lease 處理。
- `knowledgeCandidateOverlaps`：成本在 JavaScript 的重疊評分。

兩個 `finalizeSession` 案例的寫入交易 p90 仍會量並印出（`transactionMedianMs`、`transactionP90Ms`），但從 #659 Phase 1 D3 起不再是門檻：交易的工作由工作量基準（寫入列數精確、VM steps、下述握著寫入鎖的三個量，#680）與 scale bench 的寫入門檻判定（見「Scale 基準」的「寫入成本」）。

vitest 裡也是同一條規則：**量工作量，不量毫秒**（#678）。用時間證明演算法是線性的斷言會因 runner 負載、GC 或覆蓋率模式而偶發失敗，比值加重量也只是用重試蓋住不確定性。改成：SQL 的一半用 `withReadProbe` 斷言語句數、列數與 `unbounded`（Node 26.8 起加 VM steps）；JavaScript 的一半讓演算法回報自己的步數或預算單位，斷言精確的閉式，在兩個大小都成立就是線性；計時器的行為用假時鐘（`vi.useFakeTimers({ toFake: [..., "performance"] })`）斷言確切的值。目前的例子：

- `tests/storage/report-versions.test.ts`：`unreplaced` 回傳 `steps`（走訪每轉一次、關閉元件時每個成員與每條邊各加 1），chain、star、cycle、dense-20 與經過已刪除 ID 的形狀在 2,500 與 5,000 個版本都等於 `2 × (節點數 + 邊數)`。head 讀取（`reportGroupUnreplaced`）在同一個專案另有 20,000 個版本的組旁邊，是 2 次執行、列數正好是版本數加紀錄數、兩句的計畫都是以五個組欄位為鍵的 `SEARCH`（`ORDER BY created_at DESC, id DESC` 走 `idx_report_summaries_group` 的索引順序，沒有暫存 B-tree）；Node 26.8 起每句的 VM steps 是「每列固定步數 ＋ 50 以內的固定成本」（實測每個版本 4、每筆紀錄 6，各加 13）。取代了 2,500／5,000 的牆鐘倍增比（< 3，最多重量 3 輪）。
- `tests/storage/applies-to-glob.test.ts` 的星號模式：預算單位等於閉式（`12 + 1 + (字元數 + 1) + 每層 (32 + 3 × 該層起點之後的字元數)`，500 與 1,000 個字元），實際迴圈計數（`setAppliesToWorkCounter`）不超過單位。取代 200 ms 的固定上限。
- 寫入端的比對沒有預算，所以由比對器本身的成本限制：分層可達，一對樣式與路徑最多 `(層數 + 1) × 路徑長` 個字元的常數倍，層是兩段萬用字元之間的一段文字。`tests/storage/knowledge-waiting.test.ts` 的「compares the costliest patterns a write accepts…」以 12 條 16 個星號的樣式對 100 條近 1,000 字元的路徑，量記錄規則與存一個 Session 時實際的比對步數。這個上限會隨資料變大，不是固定時間：規則與歷史都是刻意做出來的（例如上萬條近 1,000 字元、彼此不同的路徑，加上每條樣式都接近上限）時，改一次規則仍可能花很久，期間其他寫入要等。一般資料（30 條樣式 × 20,000 條路徑）約 0.1 秒。
- `tests/desktop-core/runtime-windows-acl-prewarm.test.ts`：啟動 40 ms、80 ms 後才讀取，`prewarmMs` 正好是 40。取代真實計時器下 30～80 ms 的窗口。

**最弱的一環（照實說明）**：步數是被測的程式自己加的，所以 `2 × (節點數 + 邊數)` 只證明「有計數的迴圈」是線性的。沒有計數的工作（展開複製、`for…of` 線性搜尋、`findLast`、`filter`、`Array.from`、`new Set(stack).has`、關閉元件時重掃）不會反映在 `steps` 上；紅隊的 9 個這類突變裡有 6 個實測是二次方，而原本「本體不含 `.includes(`、`.find(` 等寫法」的禁用清單一個也沒擋下。不計時就量不到 JavaScript 裡沒有計數的工作，所以改成把 `unreplaced` 的本體釘住：測試把本體去掉註解、空白與結尾逗號後取 SHA-256 前 16 碼，必須等於記錄的值。任何改動，不論寫法，都會讓這個測試紅，直到改的人重新推導步數閉式（也確認沒有排序與線性搜尋）並更新指紋；只改排版或註解不會紅。紅隊的 9 個突變全部會紅；計算迴圈構造數量的指紋擋不住的 `order.join(",")`、`JSON.stringify(stack)` 也會紅。它保證的是「跑的就是推導過步數的那份程式」，線性本身仍靠推導時的審查，不是自動證明；本體外的函式不在範圍內（目前本體只呼叫內建方法與自己的 `node`）。

仍是牆鐘、尚未改的線性時間斷言：`transient-next-steps`、`handoff-parser-linear-time`、`schema/project-data-transfer` 的 500 萬字元 2 秒；正規表示式回溯（`secret-redaction*`、`diagnostics-linear-time`）JavaScript 數不到引擎內部的步數，保留校正後的上限。`runtime-install-prewarm.test.ts` 與 `applies-to-glob.test.ts` 的 store 層案例已改成精確值：前者只假 `performance`，由測試在改名時推進；後者比較兩種路徑長度的額度單位、語句數與列數。

匯入「已存在」資料與匯入預覽的工作量（`tests/storage/project-data-import-work.test.ts`）：同一份匯出檔以 N 與約 2N 列各匯入一次，語句數必須相同，讀取列數的增量不超過 `3 × 檔案列數 ＋ Session 數` 的增量，會隨檔案長大的資料表只准為了列出 ID 而整表走訪，握著寫入鎖的工作與檔案大小無關；Node 26.8 起另限制 VM steps 的增量不超過每列 33（實測 31.3）。這些都是次數，與機器快慢無關。它只看得到 SQL：解析、驗證、逐欄比對等 JavaScript 成本仍由 `test:performance` 的時間門檻看守。

Storage 的匯入測試（`tests/storage/project-data-transfer.test.ts`）以虛構資料組成 5,000 個 Session 與 50,000 筆 events，改以讀取探針限制語句數不超過「每列 3 個 ＋ 1,000」，Node 26.8 以上另限制 VM steps 不超過每列 600（實測約 2.7 與 300）；不再要求 20 秒。讀取基準在暫存目錄建立 2 個 tracked 專案與 5,000 個 Session，預熱後各執行 15 次。下表是 1.8.0 以前各讀取路徑的 p90 上限，保留作為歷史量測參考；除了上面列出的項目，這些上限已不再判定成敗：

| 關鍵路徑 | p90 上限 |
| --- | ---: |
| Session 列表（預設第一頁） | 200 ms |
| Dashboard | 250 ms |
| 提醒聚合（八類混合來源，每類最多 200 筆） | 500 ms |
| 提醒聚合（600 筆帶 `appliesTo` 的 Knowledge × 5,000 個 Session，寫入後快取未命中：讀全部帶 `appliesTo` 的 active Knowledge、每專案建一次索引並共用預算，結果為 `complete` 且 `examined` 為 600；本機 p90 84 ms） | 250 ms |
| 週報 | 750 ms |
| 年報 | 1,500 ms |
| 報告 Agent context（年度固定來源請求；第 1 頁含報告區塊，第 2 頁只含該頁 Session 與 evidence；第 2 頁本機 p90 38.9 ms） | 各 1,500 ms |
| Agent context | 500 ms |
| 單一專案 Agent context（含 3 個常駐知識頁摘要） | 500 ms |
| metadata follow-up count（5,000 個 tracked Sessions；計數需與完整預覽總數一致） | 100 ms |
| metadata follow-up count（每次計時前由另一個連線寫入一筆 project data，必須重新掃描） | 100 ms |
| `requestKnowledgeCandidates selection`（5,000 Sessions 的獨立副本，含已確認決策、延續連結、驗證修復與重讀訊號；每次計時前清掉候選請求；為未涵蓋的 Session 計分、選出前 10 筆並寫入請求） | 250 ms |
| `getContext with knowledge backlog (cold token)`（同一份副本；每次計時前由另一個連線寫入一筆 project data 並清掉候選請求，必須重新計分；回應必須帶 `knowledgeBacklog`） | 500 ms |
| `getContext with knowledge backlog (warm token)`（資料未變，只讀資料變更序號，不再計分） | 500 ms |
| 大量變更後第一次讀取（另一份資料庫副本上 5,000 筆 Session 待更新索引，讀取前全部重建） | 1,500 ms |
| 知識頁列表含過時判斷（3 頁 × 一年的 Session） | 250 ms |
| finalize 知識頁維護提示（3 頁 × 5,000 個新 Session） | 250 ms |
| task context 相關未結項（5,000 Sessions／1,000 項，含文字與路徑排名） | 500 ms |
| finalize 相關未結項提示（5,000 Sessions／1,000 項；目標專案 500 項，唯一匹配加 23 個干擾詞） | 操作 p90 250 ms（交易 p90 只印出） |
| 知識頁 review context（涵蓋範圍後的一年 Session，最多 60 筆） | 250 ms |
| 知識頁只讀待核對段落（同一份資料，最多 60 筆新 Session 以關聯與改過的檔案對應段落） | 250 ms |
| 知識頁 not_found 診斷（列出專案 slug、比對 id 與編輯距離） | 50 ms |
| 知識搜尋寬鬆備援（嚴格零命中後的 FTS 排序、`appliesTo` 路徑比對與其他狀態計數） | 250 ms |
| finalize 的 `unreportedKnowledge`（同一用戶端 5,000 筆讀取 audit、每筆 50 筆 Knowledge，整段都在工作時間內；一次查詢；本機 p90 約 120 ms） | 250 ms |
| 知識搜尋精簡模式（`view: "compact"`；200 筆各帶 30 個 1,000 字元 `appliesTo` 的 Knowledge，一頁 100 筆，只讀短欄位與 SQL 計算的 `appliesTo` 數量；本機 p90 5.2 ms） | 250 ms |
| 未登錄路徑的相符專案提示（tracked 專案的子資料夾；一次查詢登錄表、一次掃描；本機 p90 0.07 ms） | 50 ms |
| 檔案歷史（3 個路徑、每個 28–125 筆 Session：整段歷史統計、摘要、驗證失敗／未執行提醒與 `appliesTo` Knowledge；本機 p90 2.98 ms） | 50 ms |
| `appliesTo` glob 比對（儲存的大量星號樣式對 3 個 500 字元路徑；不回溯的比對器，本機 p90 0.44 ms） | 20 ms |
| `appliesTo` glob 比對（30 筆 500 個星號的樣式對 20 個 1,000 字元路徑，跑到比對預算用完；超過 16 個萬用字元的已存樣式照常比對並計費） | 20 ms |
| `appliesTo` 掃描（16 個星號、字面片段都在路徑中的樣式，跑到比對預算用完；預算以字元操作計、約 100 ms 目標） | 250 ms |
| `appliesTo` 掃描（2 個星號夾約 600 字元近似重複的字面片段，2,000 筆 × 30 項 × 20 個 1,000 字元路徑，跑到預算用完；1.6.25 每組只計 1 步、約 50 秒；本機 p90 63.2 ms） | 250 ms |
| `appliesTo` 儲存項目（2 MB 的單一項目不解析即略過（1.6.27 起解析每字元計 4 單位，超過約 2.5 MB 的清單在 SQL 端就不載入，所以改用 2 MB），之後不重複的 1,000 字元項目逐一編譯直到預算用完；1.6.25 編譯 5 MB 項目約 1.7 秒、674 MB；本機 p90 89.9 ms） | 250 ms |
| Knowledge 候選重疊檢查（30 筆候選對同專案 500 筆 Knowledge，每筆既有記錄只斷詞一次；本機 p90 32.9 ms） | 150 ms |
| Agent 審查請求（單一 Session 的 500 筆待審 Agent 決策：一次批次建立快照、讀取第一頁 10 筆 context 並取消請求，讓下一輪重新建立快照；本機 p90 32.6 ms） | 250 ms |
| Agent 審查請求（200 筆過時的 Knowledge，各被之後一個聚焦的 Session 碰到：一次查詢讀取帶 `appliesTo` 的 active Knowledge 並批次檢查信任狀態、讀取第一頁 10 筆 context 與其之後的 Session 並取消請求；本機 p90 21.2 ms） | 250 ms |
| `listAgentReviewPending`（待處理審查項目的專案計數：決策與候選以一次 SQL 計數，Knowledge 以一批信任計算；10 個專案共 1,400 筆待確認決策，本機 p90 24 ms） | 100 ms |
| `listAgentReviewPending`（200 筆可能過時的 Knowledge，一批信任計算；本機 p90 3.2 ms） | 250 ms |
| `listAgentReviewedKnowledge`（200 筆仍有效的 Agent 審查結果：每筆 Knowledge 的最新結論、記錄與取代者各一次查詢，加一次信任批次；本機 p90 5.4 ms） | 100 ms |
| Session 列表依 commit 前綴（`work_list_sessions` 的 `commitSha`：歧義檢查、計數與一頁；合成 Session 沒有 commit，量的是索引 seek，本機 p90 0.2 ms） | 50 ms |
| 未結項清單（5,000 個 Session 中的 1,000 筆合成項目） | 250 ms |
| 未結項清單（來源 Session 完成日期區間） | 250 ms |
| 歷程搜尋（`search`） | 500 ms |
| 依月份範圍的排序檢索（`recall` 帶 `from`／`to`） | 500 ms |
| 同義詞擴展排序檢索（`q=endpoint performance`） | 500 ms |
| 帶 `paths` 的排序檢索（`recall (paths, appliesTo)`：兩個路徑比對 20 筆只靠 `appliesTo` 連到檔案的 Knowledge，資料未變時重複讀取會重用信任（過時）結果；本機 median 約 11 ms，改動前約 23 ms） | 100 ms |
| 帶 `task`/`paths` 的 Agent context（`getContext (paths, appliesTo-matched Knowledge)`：同一批 Knowledge 以 `appliesTo` 命中並放進 `relevant.knowledge`；本機 median 約 50 ms，改動前約 80 ms） | 250 ms |
| 只帶 `task` 的 Agent context，推論路徑關閉（`getContext (task only, no inference)`）與開啟（`getContext (task only, inferred-path Knowledge)`，多一次路徑排名與一次 trust 批次：以所有相似 Session 的檔案加權，做一次 `appliesTo` 掃描、一次 references 查詢與一次 trust 批次） | 各 250 ms |
| 加權路徑的 `appliesTo` 掃描（`weighted appliesTo scan (2,000 Knowledge x 10 globs, 100 files)`：2,000 筆各 10 個 glob 的 Knowledge 對 100 個加權檔案；檔案索引只測有機會命中的組合，比對預算不會用盡；索引前約 180 ms 並用盡預算、結果被截斷，現約 40–100 ms） | 250 ms |
| 熱點檔案（全部期間前 20 名；依目錄、單月） | 各 500 ms |
| 圖譜含推導關係、兩節點路徑（1,000 筆候選關係內的雙向 BFS） | 各 750 ms |
| 時間軸（單月；一整年，最多 2,000 筆 Session） | 250 ms；750 ms |
| 工作熱度日曆（一整年，每日 Session 計數，本地日於記憶體分桶） | 250 ms |
| Agent 讀取各工具耗時統計（`summarizeAgentReads`，5,000 筆稽核、12 個工具，含失敗與無耗時舊紀錄） | 100 ms |
| Knowledge 列表含過時判斷（20 筆 Knowledge × 一年的 Session） | 500 ms |
| Knowledge 列表搜尋最壞情況（另一份資料庫：200 筆 × 30 項 1,000 字元 `appliesTo`，8 個 200 字元近似詞；每筆成本固定、讀完全部且沒有 `warnings`，與筆數成正比；1.6.26 的 `LIKE` 約 15.7 秒，本機 p90 287 ms） | 1,000 ms |
| finalize `knowledgeToReview`（200 筆候選、5,000 個之後的 Session 各 20 × 100 字元檔案，最舊的一個碰到全部候選，所以都不是因這次才可能過時；讀寫入時存好的最近一次改動，不讀之後的 Session；1.6.26 每筆候選各掃一次約 2.9 秒，本機 p90 23 ms） | 250 ms |
| 寫入 Knowledge 時的 `appliesTo` 寬度檢查（`recordKnowledge`／`updateKnowledge` 提交後，只讀專案最新 200 個 1–20 檔的 Session 並以同一個索引解析；資料為上列的 5,000 個 Session 專案，確認讀滿 200 個且標示 truncated；本機 p90 約 27 ms（機器同時有其他工作），不隨歷史長度成長） | 250 ms |
| Knowledge 讀取的過時判斷（之後 5,000 個 Session 各 20 × 100 字元檔案；讀路徑投影存好的最近一次改動，不能帶 `completeness`；1.6.26 以 `.all()` 讀 50 × 100 字元約 433 ms、235 MB，本機 p90 188 ms） | 500 ms |
| Knowledge 讀取的過時判斷，Knowledge 建立在 5,000 個 Session 之後、只有一個之後的 Session 碰到（可能過時的寬度以專案最新 200 個 1–20 檔 Session 計算，同一次讀取多載入這 200 個較舊的 Session；結果須帶 `appliesToBreadth.sessions` 200 且不帶 `completeness`；另一案例每次執行前先寫入，量未命中快取的讀取） | 500 ms |
| Knowledge 讀取的過時判斷，1.6.27 審查的不同路徑資料（另一份資料庫：之後 2,000 個 Session 各 50 個不同的約 100 字元路徑，200 筆 Knowledge 各 5 項、其中 2 項為單星號 glob，第一頁 20 筆；1.6.27 逐一比對約 2.9 秒、1.6.14 約 1.0 秒，本機 p90 225 ms） | 1,000 ms |
| Knowledge 讀取的過時判斷遇到 15 星號 glob（同一份資料庫的另一個專案：10 個 Session × 200 個 1,000 字元路徑，20 筆 Knowledge 的 glob 沒有可縮小範圍的路徑段，比對在寫入時由投影完成；案例只限制讀取的耗時，寫入端的比對步數由 `knowledge-waiting.test.ts` 限制，見下） | 1,000 ms |
| 手動備份（`createBackup`，整個資料庫快照）：每一輪先後量備份與原始 SQLite 工作（以一般連線對同一個檔案 `VACUUM INTO`，再 `quick_check` 副本；兩者輪流先跑），門檻是逐輪比值（備份 ÷ 原始工作）的 p90；health 仍為 300 ms。Ubuntu CI 上備份 p90 在不同 runner 間為 85–276 ms，固定毫秒上限無法同時穩定通過又抓到加倍。本機逐輪比值 p90 為 1.11–1.17，四核全忙時 1.12；備份在 10 輪中 8 輪多花一倍時間為 2.11／2.17。比值看不到檔案變大（兩邊一起變慢），所以 `--work` 另檢查重案例資料庫不超過 32 MiB（種子資料 29,528,064 bytes；加倍為 61,796,352 bytes） | 逐輪比值 p90 1.5 |
| 整庫匯出（`exportTo`，`VACUUM INTO`） | 300 ms |
| 專案資料匯出（`exportProjectData`，全部專案；1.6.45 起量到回應最後一個位元組，上限由 400 ms 收緊為 360 ms：本機安靜時 10 次 p90 為 312–327 ms，機器忙碌時 394 ms；舊的含 client 解析指標在同一批執行為 403–507 ms，仍列在 `verifiedOperationP90Ms`。自 #659 起操作總時間改看它和固定工作的比值（見下段），360 ms 只套用 health） | 逐輪比值中位數 3.2（待使用者核准） |
| 匯入預覽（`previewProjectDataImport`，全部專案）：每一輪先後量預覽與固定工作（見下段）；health 仍為 1,500 ms | 逐輪比值中位數 17（待使用者核准） |
| 線上匯入（`importProjectData`，全部專案，資料已存在：驗證、計畫、寫入交易與索引同步都在 worker；1.6.29 新增，本機 p90 580–604 ms、事件迴圈阻塞 p90 約 14 ms；1.6.30 起沒有變更的匯入不寫匯入前備份，本機 p90 414 ms、事件迴圈阻塞 p90 約 12 ms）；量法同匯入預覽；health 仍為 1,500 ms | 逐輪比值中位數 17（待使用者核准） |

備份、整庫匯出、專案資料匯出、匯入預覽與線上匯入各跑 10 次。操作總時間單獨量測，不同時送出 health 請求；health p90 另以另一個 client pass 量測，在整個重操作期間每 10 ms 持續呼叫 `/api/health`。API 程序在操作 pass 期間用 `monitorEventLoopDelay`（10 ms resolution）連續量測主執行緒延遲。每個案例 p90 是 10 次中第 9 小的值（nearest-rank；先前只跑 5 次時等於最大值）。300／300／360／1,500 ms 門檻（專案資料匯出於 1.6.45 由 400 收緊為 360，其餘不變）套用到 health p90；HTTP 操作總時間 p90 只有整庫匯出套用（它還量到機器快慢；本次沒有改），其他四項看比值。

專案資料匯出、匯入預覽與再匯入的固定工作是兩萬個固定物件寫成 JSON、放進記憶體 SQLite、依鍵讀回、解析、再序列化並做 SHA-256，和產品程式與 fixture 無關；固定毫秒上限量到的是機器快慢（忙碌時匯入預覽由約 1.9 秒變 3.3 秒）。匯入的範圍只有「全部專案的預覽」與「資料都已存在的再匯入」，首次大量寫入沿用原本的驗收。

中位數的算法：同一次執行的 10 個逐輪比值由小到大排序，取第 6 個（上中位數）。CI 記錄的 `paired rounds` 那一行對每個案例分別列出 10 輪的操作耗時、固定工作耗時、比值與中位數。上限要滿足「正常樣本最高 < 上限 < 已知變慢樣本最低」，樣本指每次執行的中位數；單輪的值會重疊，不拿來判。CI 上的數字若讓兩邊重疊，先查原因，再談上限。

| 案例 | 正常（閒置與四核全忙） | 整個操作跑兩次／之後空轉一倍 | 上限 |
|---|---|---|---|
| 匯入預覽 | 10.3–11.2 | 20.0–21.8／19.4–20.3 | 17 |
| 再匯入 | 11.0–12.7 | 21.3–22.0／21.1–21.2 | 17 |
| 專案資料匯出 | 1.8–2.7 | 4.0–4.4／4.5 | 3.2 |

以上只在一台 4 核雲端容器量過；變慢的版本只在閒置時量。

5.3 的 focused case 可用 `--case=finalize-related-reminder` 單獨執行。Bench 以唯一合成候選項和 23 個不匹配詞確認提醒內容只回傳該候選，並另外量測最外層 `BEGIN IMMEDIATE` 到 `COMMIT` 的 p90。操作總時間維持原有 250 ms 上限；寫入交易當時另設 50 ms 上限（#659 Phase 1 D3 起改為只印出，交易由工作量判定），低於 main 的三次交易 p90（54.67、75.40、126.44 ms），並高於 branch 的三次交易 p90（23.14、31.06、46.88 ms）。交易量只含寫入鎖持有時間，不含 commit 後的提醒查詢。

2026-11-06 在 Windows／Node 24.16.0 使用同一份 5,000 Sessions 合成快取，兩個專案共 1,000 個待辦（目標專案 500 個）；每個獨立 bench 行程跑 15 次，三組都依序 main → branch。每組操作 p90／交易 p90 為：main 89.77／54.67 → branch 83.79／23.14 ms；main 114.06／75.40 → branch 112.98／31.06 ms；main 146.99／126.44 → branch 146.95／46.88 ms。所有操作 p90 都在原有 250 ms 上限內；三組交易 p90 分別降低 57.7%、58.8%、62.9%。最後一組以含 50 ms 交易門檻的 bench 執行，main 如預期因交易 p90 超標失敗，branch 通過。

1.6.48 起，重工作改在 fork 出的背景子行程執行（不是 worker thread），請求與回應經由檔案路徑與 IPC 傳遞，不再以 `postMessage` 轉移 ArrayBuffer；重操作後的閒置時間為 1 秒（1.6.47 起），以下描述 1.6.45–1.6.47 的 worker thread 設計，量測邊界不變。

`operationP90Ms` 從 client 開始送出重工作請求，到收到回應的最後一個位元組（response 的 `end` 事件，也就是使用者的 client 等待的時間），包含 worker `postMessage`、結構化複製的請求／回應資料、JSON 輸出和傳輸成本；之後的 `Buffer.concat`、`toString`、`JSON.parse` 與內容形狀檢查是驗證，仍會令失敗的回應使該次執行失敗，但不計入時間。1.6.45 前這些在計時內（本機同一批執行多 45–135 ms），所以量測邊界的改變不是為了通過門檻：結果表同時列出兩個指標，`operationMedianMs`／`operationP90Ms` 為有門檻的到最後一個位元組，`verifiedOperationMedianMs`／`verifiedOperationP90Ms` 為含 client 的 concat、toString、JSON.parse 與形狀檢查的舊指標；同一次改版也把重案例次數由 5 增為 10，使 p90 不再等於最大值。專案資料匯出在寫出 JSON 前，若 SQL 依 id 回傳的列已符合 `Intl.Collator` 順序就略過重新排序（輸出 bytes 不變）。專案匯出在 worker 將 JSON 編碼為 UTF-8 bytes，轉移 ArrayBuffer 回主執行緒，避免 structured-clone 複製大型字串；HTTP body 仍是相同 JSON bytes。匯入預覽會在 API 收到原始 bytes 後把 ArrayBuffer 轉移給 worker，由 worker 解析與驗證大型 JSON，避免主執行緒同步解析。worker 模式另列冷啟動操作時間：每筆請求建立新的 worker client，HTTP 計時包含 worker 啟動，回應後的 worker 關閉不計入；此欄只回報，不設門檻。bench 另以 10 ms 取樣列出各操作的程序 RSS 峰值，並在一次合成自動備份後等待 worker idle close 再列閒置 RSS；穩態 bench 與正式 server 使用相同的 idle 政策：輕量操作後 15 秒，匯出、匯入預覽與匯入等重操作後 5 秒（`HEAVY_IDLE_TIMEOUT_MS`；涵蓋預覽後接著匯入、或立即重試的匯出，避免約 500 ms 的 worker 冷啟動），閒置 RSS 量在一次輕量操作之後。四個重案例不讀共用 store，而是讀種子資料建好、任何案例執行前（WAL checkpoint 後）複製出的同一份資料庫檔：其他案例會寫入共用 store（finalize 案例新增 Session 與每輪的 Knowledge、未結項清理等），1.6.26 以前完整執行到重案例時共用檔已比只跑 `--backup-worker-only` 時大約 5%（26.5 → 27.9 MB），備份與匯出複製的檔案也跟著變大。結果表的 `databaseBytes` 是重案例看到的檔案大小，完整執行與 `--backup-worker-only`（同一份 `WI_BENCH_CACHE`）相同（26,484,736 bytes）。`createBackup` 寫入暫存根目錄下的 `backups/`，`exportTo` 寫入 `export/`，兩者在每次計時前清空（不計入時間）；匯入預覽與線上匯入使用計時前先匯出一次的全部專案資料，所以每筆 Session 都判定為已存在；線上匯入每次只寫入一筆匯入稽核，其餘資料不變；1.6.30 起它沒有任何變更，所以不寫 `pre-import-` 備份（bench 檢查回應 `changed: false` 且沒有 `backupFileName`），所以排在四個重案例之後。1.6.29 只驗證一次匯入檔並把匯出的遮蔽改為先找必要字面再跑規則：本機三次 `pnpm test:performance` 的匯入預覽 p90 由 897 ms 降為 347–402 ms，專案資料匯出由 334 ms 降為 245–300 ms，`exportTo` 程式未變（189–269 ms 之間的差異來自機器負載，三次為 211–247 ms）。其他讀取案例仍共用 store，會看到前面 finalize 案例新增的約 48 個 Session 與 16 筆 Knowledge（約 1%）；大量變更後第一次讀取、候選重疊與 1.6.27 的儲存文字最壞情況各用自己的資料庫。 這四個重工作案例排在所有其他案例之前執行：它們只讀自己的快照，不影響其他案例；排在最後時，量到的是作業系統還在寫出先前案例產物（待更新文件的副本、最壞情況的資料庫）時的 I/O，Ubuntu CI 曾因此讓 `createBackup` 由 133 ms 升到 193–213 ms、`exportTo` 由 225 ms 升到 262–305 ms，而所有 CPU 型案例不變。

經驗證的快照先寫進同一目錄內的私有 staging directory，quick check 成功後優先以 `linkSync` 原子建立正式目標。若 hard link 失敗且錯誤不是 `EEXIST`，程式以 `openSync(target, "wx")` 專有地建立目的檔佔位，再將 staging 檔 `renameSync` 到目的路徑；佔位會阻止另一個遵循相同 no-clobber 流程的程序發布同名檔。若佔位建立遇到 `EEXIST`，保留既有目標；若 rename 失敗，刪除本次佔位並回報原始 rename 錯誤。備份、匯出或 migration 前備份完成後，目標目錄只留下正式輸出，沒有 `.wi-publish-*` 鎖檔或 staging 目錄。

修改前後比對使用獨立行程、相同 5,000 Sessions 快取資料庫，各跑 3 輪並交錯 control／worker 順序，最後取每輪 p90 的中位數。只量這四項可執行：

```powershell
node packages/storage/bench/read-paths.bench.mjs 5000 --check --backup-worker-only --backup-worker-mode=sync
node packages/storage/bench/read-paths.bench.mjs 5000 --check --backup-worker-only --backup-worker-mode=worker
```

使用基準 checkout 的建置產物時，將 `WI_BACKUP_BENCH_BUILD_ROOT` 指向該獨立 checkout；`WI_BENCH_CACHE`、`WORK_INTELLIGENCE_DB`、`TEMP` 與 `HOME` 應全部指向暫存位置。沒有 `--backup-worker-only` 時，`pnpm test:performance` 仍會執行完整讀取路徑套件。

搜尋的上限原本是 10,000 ms。修正全文搜尋的 join 順序後（見 `search-repository.ts` 的 `CROSS JOIN` 註解），中位數從約 2,000 ms 降到約 13 ms，因此收緊到 500 ms，讓同樣數量級的退化會直接失敗。新增讀取路徑時，請在 `read-paths.bench.mjs` 加上對應情境，並以 `--work --update-baseline` 把它寫進工作量基準（新案例不需要理由）；只有成本不在 SQL 裡的情境才加毫秒上限。

`getGraph (default first page)` 量測預設 Graph 走訪的第一頁：一頁在先到的上限結束（180 個節點、Session 關聯以外的 360 條邊，或 50 個 Session），總數只在第一頁由 SQL 聚合；bench 在計時前驗證這一頁因上限而 partial、沒有超過上限，且總數大於這一頁的節點數。上限 250 ms 為寬鬆 CI 門檻。工作量基線另有範圍成本案例（graph 紅隊第三輪 H1）：`getGraph (10-Knowledge project beside 30,000 Knowledge, first page)`（小專案旁邊有 10,000 個 Session、30,000 筆 Knowledge 的大專案）只付自己專案的成本（Node 26.14.0：737 VM 步數；修正前在 `ANALYZE` 過的檔案上是 184,690；第七輪是 1,051，第八輪刪除引用其他專案 Session 的 Knowledge 那一步後少一次執行）。另有兩個專案數案例（graph 紅隊第四輪 M1，第八輪改寫）：`getGraph (200 tracked projects, 600 Knowledge citing no Session, first page)` 與 `… next page`（200 個 tracked 專案各 1 個專案節點，第一個專案有 1 個 Session 與它的 Knowledge，另有 600 筆沒有引用 Session 的 Knowledge；全部專案範圍，pageSize 500，首頁停在沒有引用 Session 的 Knowledge 那一步中間，下一頁至少列出 300 筆）。全部專案範圍每個 tracked 專案一條語句，每條的成本固定，所以這兩頁隨專案數線性成長：28,434／25,647 與 12,171 VM 步數（614 與 202 次執行）。1.8.0 的 migration 61 讓 Knowledge 只能引用同一專案的 Session，第七輪以前量「引用其他專案 Session 的 Knowledge」那一步的三個案例（`getGraph (600 Knowledge citing another project's Sessions, next page)`、`getGraph (600 out-of-scope Knowledge newer than 30,000 attached, every project, next page)` 與舊的 `getGraph (200 tracked projects, every project, …)` 兩頁）連同那一步一起移到 `retired`；`recall evaluator (snapshot + MCP recall/context)` 因 migration 61 多讀一列 `schema_migrations`（3 次開檔，+3 列，附 raised 記錄），也因 `NAMED_READ_INDEXES` 少了兩個索引定義而少 159 bytes。scale bench 的 `graph (smallest project, first page)` 與 `graph (smallest project, next page)` 量最小的專案，它在每一級都不比 S 大，所以成長閘門會擋下隨其他專案成長的範圍成本；但各級的最小專案大小不同（S 的首頁反而最大：40,190／19,216／6,543 VM 步數），M 約 2 倍、L 約 6 倍以內的成長擋不住，較小的洩漏靠 work bench 的固定案例。scale 資料只有 10–50 個專案，也沒有全部專案的圖譜案例，專案數的成長由上面兩個 work 案例把關。可用 `--case=<完整案例名稱>` 只跑該案例，例如 `node packages/storage/bench/read-paths.bench.mjs 5000 --check --case="getGraph (default first page)"`。`tests/storage/graph-candidates.test.ts` 以固定預期檔 `tests/storage/fixtures/graph-candidates.golden.json`（由舊的全量載入實作產生）比對節點、邊、總數、截斷旗標與排序，涵蓋 limit／maxNodes／maxEdges、單一專案、cursor 逐頁、作廢 Session、暫停專案、壞掉的舊 changed-files JSON 與 Session 連結。

`getReport year` 除了整期 totals 外，另以一條只讀 `completed_at` 與事件數的窄查詢取得每個 Session，趨勢與日報時段在 JS 以 `toLocalCalendarDate` 分桶，不依賴最新 200 筆明細；`tests/storage/report-counts.test.ts` 用 200、201、202 筆驗證各桶加總等於總數、最早的桶不為 0。`tests/storage/report-decision-plan.test.ts` 以 `EXPLAIN QUERY PLAN` 斷言決策總數與待處理決策兩條查詢以 `session_decisions` 為外層（不是 `sessions` 的 `completed_at` 範圍掃描）。`tests/storage/attention.test.ts` 的 fingerprint 案例涵蓋 outstanding 與 Knowledge page 來源的新增、更新、刪除、作廢，以及無變動時 `sourceRevision` 不變。

`summarizeAgentReads (5,000 rows)` 在 bench 資料庫寫入一個完整保留窗（5,000 筆合成 Agent 讀取稽核，12 個工具、3 個 Agent，每 50 筆一筆 `database_busy`、每 20 筆一筆沒有耗時），以一次 SELECT 讀出 tool／耗時／錯誤代碼，在記憶體依工具分組並各排序一次求 nearest-rank p50／p95。計時前檢查 12 個工具都有 p95。2026-11-07 macOS 本機量測 p90 13.99 ms（median 12.7 ms），上限 100 ms 只擋數量級退化。

`finalizeSession (changed files, Knowledge review)` 量測真實大小的收尾寫入：20 個變更路徑與待辦來源 Session 及 Knowledge `appliesTo` 重疊，相關未結項的路徑評分與 `knowledgeToReview` 掃描都實際執行；種子的模組 Knowledge 早已可能過時（提早結束），每次計時前另記錄一筆從未被改過、建立時間早於所有 Session 的 Knowledge，讓檢查走完所有後續 Session；計時前後檢查結果含相關未結項，且 `knowledgeToReview` 只列這筆。這是少見的情況：剛新增的 Knowledge 還沒套用到路徑索引，收尾也要補它。`finalizeSession (changed files, no Knowledge waiting)` 是平常的存檔，同樣 20 個變更路徑，但除了這次的 Session 沒有別的改動在等，提醒讀 `knowledge_waiting`，所以收尾要補的只有這次的 Session。操作 p90 上限 250 ms；寫入交易 p90 與 `finalizeSession (related pending reminder)` 一樣量並印出，不設門檻。相關未結項逐列讀出範圍內全部 pending 項目、在 JavaScript 評分（`tests/storage/related-pending-truth.test.ts` 以隨機歷史對獨立真值比對）；`tests/storage/outstanding-item-relevance.test.ts` 是改寫前以原 SQL 評分固定下來的特性測試，涵蓋同分依完成時間／Session id／位置排序、大小寫與反斜線、改名、目錄前綴與後綴、段落邊界及只折疊 ASCII 的大小寫規則。

`metadata follow-up count` 獨立量測 `work_get_context` 使用的 SQL 聚合，不建立完整預覽 DTO；bench 在計時前用 JavaScript 預覽 totals 驗證 SQL 結果完全相同。5,000 筆完整預覽的既有本機 p90 約 58 ms，因此 count-only 路徑設 100 ms 上限；完整明細預覽仍保留原本路徑與回傳內容。

`metadata follow-up count` 的結果依資料庫識別、`data_revision` 與 `schema_version` 快取在每個連線上，所以毫秒案例量的是重複讀取；快取失效後的完整掃描由工作量基準量（每個案例都在 `data_revision` 前進之後量，見「讀取工作量」），不再有另一個「after a write」孿生案例。`first read after 5,000 dirty documents` 在 VACUUM INTO 的獨立副本上每次計時前改寫 5,000 筆 Session 的標題，計時內先讓搜尋投影追平（一次建好那 5,000 份文件的索引），再量 `search`；放在副本上是為了不讓反覆重建 FTS 影響之後的備份與匯出案例。本機 5,000 Sessions、三輪交錯的中位數：重建由 839 ms 降到 572 ms（20,000 Sessions 時 935 → 602 ms），上限 1,500 ms 只擋數量級退化；Dashboard 與 Agent context 的上限依修改後本機 p90（約 5.4 ms、26 ms）收緊為 250 ms 與 500 ms。`tests/storage/read-path-equivalence.test.ts` 以修改前的實作作為 oracle，比對 recall／寬鬆 Knowledge 搜尋／focused context 的排序輸出、逐筆與整批重建索引後的 chunks、rowid、paths 與 FTS 分數、文字查詢 Session 列表（含超出最後一頁與 `pageSize: 0`），以及改用 `CROSS JOIN` 的列表、Dashboard 事件數與熱點期間查詢；`tests/storage/data-revision-cache.test.ts` 用第二個 store 與原始連線模擬另一個程序，涵蓋跨連線寫入、專案範圍與 policy、交易中與 rollback 後同一個 revision 數字、DDL 與資料庫識別變更。

第九輪 B1 在相同 5,000 Sessions／1,000 合成未結項中新增來源完成日期的月份篩選，p90 為 1.62 ms（上限 250 ms）；既有未結項列表 p90 為 7.89 ms。28 組讀取門檻全部通過。批次測試涵蓋 100／101 項、重複／無效 ID、作廢來源、停用專案、狀態衝突、無變更不追加稽核與稽核失敗整批回滾；瀏覽器測試涵蓋跨頁復原、日期 URL／reload，以及 1440／960／375px 的區塊內捲動。

效能基準使用合成 SQLite，寫在系統暫存目錄；不讀寫 `data/` 下的使用中資料庫。若要列出所有讀取路徑的 median、p90 與 max（不套用失敗門檻），可執行：

```powershell
$env:WI_BENCH_CACHE = "$env:TEMP\wi-bench"; pnpm exec node packages/storage/bench/read-paths.bench.mjs 5000
```

設定 `WI_BENCH_CACHE` 會保留合成資料庫供修改前後比較；不設定時資料庫會在執行後移除。

## 讀取工作量

```powershell
pnpm build
pnpm run test:work          # 需要 Node 26.15.1（基準的 measuredWith）；CI 在 `storage-node-next-work` 執行；`test:work:cold` 與 `test:work:stable` 在獨立的 `Read work cold and stable (Node 26.15.1)` 工作（`work-cold-stable`）執行，納入 `Quality` 彙總的 `needs`，所以仍是必要檢查的一部分
```

`read-paths.bench.mjs 5000 --work` 量每個讀取案例**冷**的一次：先把案例做一次暖機，再讓 `data_revision` 加一（`UPDATE change_revisions SET data_revision = data_revision + 1 WHERE singleton = 1`，與產品自己的 trigger 做的事相同），然後在行程層級的讀取探針（`withProcessReadProbe`，`packages/storage/src/query/read-probe.ts`）下量一次。快取失效靠產品自己的鍵（`DataRevisionCache` 的 `[database_id, data_revision, schema_version]`），量測不按名稱清任何快取，所以新增快取不必改量測（連線一生不變的常數不是資料的快取，不由 revision 清，見「冷等於新實例」）。量的是：執行的語句數（`executions`）、回到 Node.js 的列數與位元組、SQLite 的 VM steps（Node 26.8 起的 `StatementSync.stat('vmStep')`，每次執行前 `resetStats()`，trigger 的步數算在觸發它的語句上），寫入的列數（`changes`，SQLite 的 `total_changes`），`appliesTo` 比對預算用掉的單位，寫入過的資料庫在案例結束後的 FTS5 段數（`ftsSegments`，見下），以及 `result`（回傳內容的正規化雜湊，見「`result` 與 `(fixture)`」）。`--check` 拿結果對照已提交的 `packages/storage/bench/work-baseline.json`。

- **暖機、前進、量測**（`lib/work-baseline.mjs` 的 `measureCaseWork`）：暖機之前也讓 revision 前進一次。沒有這一次，重複上一個案例呼叫的案例會被上一個案例留在行程內的快取回答，暖機沒有真的計算，glob 與片段的編譯快取也是空的，量到的 `appliesToUnits` 多出數百到數千。兩次前進是公式，不是依案例排順序的補丁：量測的起點永遠是「資料剛變動」，與前一個案例無關。
- **冷等於新實例**：`--verify-cold` 對每個案例另外量一次「關掉 store、開新實例」（新實例沒有任何跟著資料走的行程內快取），要求與「前進 revision」量到的值在容差內相同（`coldDifferences`，以工作量基準的帶寬 `toleranceBand` 判定；`changes` 不比，因為連線本地的 `temp.page_anchors` 暫存列在新連線不存在）。**連線常數是第三類，不屬於資料的快取：** 資料庫身分（`readConnectionDatabaseId`，不變式 I_id；游標檢查、Session 的 `writeRevision`、決策順序誰先需要誰填）一個連線只讀一次、不隨資料變動；測試從連線開啟起算總數（讀過就是 1，沒人需要就是 0），不只量某個視窗的增量，原實例前進 revision 後仍留著它，新實例要讀一次，那是連線的一次性成本，不是資料的工作。所以 `coldDifferences` 把那一句的工作（`CONNECTION_IDENTITY_SQL`，用探針同一個鍵 `ReadProbeTotals.forSql` 取出）從兩邊都扣掉再比：`W_new − K_new = W_adv − K_adv`；另有一條上限，兩邊同一條式子、沒有逐案例例外，而且逐條連線判定：這次執行用到的每一條連線 c，在前進 revision 之後才開的（`connectionMark`，以連線第一次 prepare 的先後判定，`read-probe.ts`）`K_c ≤ 1`，之前就開著的 `K_c = 0`。只比總數不夠：一條連線讀兩次、另一條沒讀，總數仍等於新連線數。原實例沿用舊連線，所以不得再讀（身分快取壞掉就紅）；新實例每條新連線至多讀一次；每次呼叫都開新連線的案例（recall evaluator）原實例的新連線也各能讀一次。兩邊都扣，資料快取少讀一句卻改讀身分的錯版仍會在資料自己的工作上顯示；一次性成本另印一行（哪些案例在新實例讀了身分、各幾次）。目前這一類只有身分一個成員，要加第二個必須改產品常數，會經過審查。`pnpm run test:work:cold` 執行，CI 的 `Storage (Node 26)` 在 `test:work` 之後跑它與 `test:work:stable`（兩者都用固定的 Node 26.15.1）。八個案例的執行會改變它們自己讀的資料（三個 finalize、MCP guarded finalize、`requestKnowledgeCandidates selection`、`first read after 5,000 dirty documents`、兩個 agentReview），第二次不是同一個案例，不比。`tests/storage/work-cold.test.ts` 對七個 `DataRevisionCache` 各一條斷言，觀察的是重算次數：對每個快取實例攔截 `get`／`getMany`，數 `compute` 被呼叫幾次，並把每次回傳的值和當下重算的值比對。每個快取依序要求：這次讀取走到它（至少算一次）、同一個 revision 與完整快取鍵讀第二次算 0 次、一次會改變它所存的值的寫入之後算至少一次並回傳新值、再讀一次又是 0 次。因此「停用命中（永遠重算）」與「回傳舊值」兩個錯版對七個快取都會變紅（`requestInfos`、`backlogSnapshots` 之前兩個錯版下仍是綠的）；測試另外要求從 store 找到的 `DataRevisionCache` 剛好是這七個，第八個要補自己的一列。前進與新實例量到相同工作的斷言、植入「不以 data_revision 為鍵的備忘」的測試維持不變。
- **握著寫入鎖做了多少事**（#680）：探針另記一份寫入交易內的工作（`ReadProbeTotals.writeLock`），基準多三個量：`lockTransactions`（寫入交易的個數）、`lockExecutions`（鎖內執行的語句次數）、`lockVmSteps`（鎖內的 VM steps）。`鎖內工作 = Σ 工作(語句)`，語句執行期間任一時刻有一段未關閉的寫入交易就算；`BEGIN IMMEDIATE`／`BEGIN EXCLUSIVE` 成功之後開段（`SQLITE_BUSY` 丟錯不算），該連線離開交易時關段（`COMMIT`、`END`、`ROLLBACK`，不含 `ROLLBACK TO`；SQLite 自行 rollback 或關閉連線也算）。判斷以整個行程為準，不分連線。容差不另立：兩個個數和 `executions` 一樣是 0，`lockVmSteps` 和 `vmSteps` 相同。沒有寫入交易的案例不記這三個量。交易前後的讀取搬進交易、或交易被拆成兩個，總工作量不變但這三個量會變。**看不到的**：鎖內不執行語句的 JavaScript（和下述「純 JavaScript 的工作」同一個缺口）、磁碟變慢、每次提交寫了幾頁；`BEGIN`（deferred）之後才寫入而取得的寫入鎖不算段（產品的寫入路徑用 `runImmediateTransaction`）；經 `prepare()` 開交易也不算（產品只用 `exec`）。
- **只留兩個編譯快取的清除**：`clearAppliesToCaches` 仍在量測前執行。它清的是 appliesTo 的 glob 與片段編譯快取：與資料無關、有上限（512 項）、行程層級、不以 revision 為鍵，所以前進 revision 清不掉，不清會讓量到的未命中數取決於行程裡之前做過的事（同一個 SHA 的 CI 曾多 272 個單位）。這是量測裝置，不是產品快取的繞路。
- **`result` 與 `(fixture)`**：見下一條。**穩定性**：`pnpm run test:work:stable`（`packages/storage/bench/work-stability.mjs`）在同一個提交上跑兩次完整案例（第二次換 `TMPDIR`），要求 `(fixture)` 與每個案例的 `result` 與每個量值完全相同，不同就列出 `UNSTABLE` 並失敗。
- **`result` 與 `(fixture)`**：`result` 是案例回傳內容的 sha256（取前 32 個十六進位字元），先正規化再雜湊：物件鍵排序的 canonical JSON；隨機的夾具路徑換成佔位符（`<root>`、`<fixture>`，較長的 `root` 先換）；ISO 時間戳換成它在該回傳內容所有相異時間戳裡的排名（座標壓縮：排序 O(k log k)，取代 O(文字長度)），所以保留事件順序、不保留毫秒值；字串值的 `cursor`、`nextCursor`、`reviewToken` 換成 `@token`，因為它們的位元組內含 revision 與時鐘。`(fixture)` 是夾具資料庫內容的雜湊（兩遍：先列表，再依固定列順序走每個資料表，WITHOUT ROWID 用主鍵、其他用 rowid，略過虛擬資料表，時間戳同樣排名壓縮，`knowledge_waiting` 存的專案名稱與根目錄的雜湊換成專案編號，因為根目錄是隨機的），隨量值一起輸出：夾具變了，量值變動就能歸因於夾具，不必猜。`:memory:` 的加權 store 不在其中。
- **看不到的工作判失敗**：探針同時包住 `prepare` 與 `exec`。`exec` 執行的 SQL 沒有語句物件，計數器看不到；探針期間除了單一條交易控制語句（`BEGIN`、`COMMIT`、`END`、`ROLLBACK`、`SAVEPOINT`、`RELEASE`），任何 `exec` 都記成 `uncounted`。在探針開始前就準備好的語句也一樣（它不經過探針的包裝），記成 `prepared outside the probe`。探針結束時只要有 `uncounted` 就丟出 `ReadProbeUncountedError`，`--work` 列出每個案例的每一筆後失敗，所以看不到的工作不可能以 0 通過。storage 讀取路徑會走到的 `exec`（搜尋索引同步的四處刪除與 `withFtsWrites`、連線的 PRAGMA、recall 評估器的 `query_only`）都改成 `prepare()`。
  第三輪（紅隊 M1）補上另外五條會量成 0 的路，各有測試（`tests/storage/read-probe-escapes.test.ts`）：
  - 語句屬於「這一個」探針：探針準備過的語句集合每個探針各一份，上一個探針準備、被快取下來的語句在下一個探針執行時記成 `prepared outside the probe`。
  - 手動 `.next()`、沒有 `return()` 的 `iterate()`：取到的列與 VM steps 在迭代結束、同一個語句再次執行、或探針結束時（三者取先）記錄，不再只靠 generator 的 `finally`。
  - 以 `Symbol.dispose`（`using`）關閉的連線，和 `close()` 一樣先結算 `changes`。
  - `exec` 改在 `DatabaseSync.prototype` 上檢查，所以 `withReadProbe(db)` 期間別條連線的 `exec` 也記成 `uncounted`。
  - node:sqlite 其他不經過語句的路：tag store（`createTagStore`，在 node:sqlite 內部準備並快取語句）、`applyChangeset`、Session 的 `changeset`／`patchset`、`serialize`／`deserialize`，在探針期間呼叫就記成 `uncounted`。Node 24 每個 tag store 有自己的原型，所以在探針之前建立的 tag store 只有 Node 26 看得到（工作量門檻在 Node 26 執行）。Node 26 的 `Database`／`Statement` 與 `DatabaseSync`／`StatementSync` 是同一個類別。測試列出 node:sqlite 每個類別的每個方法並分類，新版 Node 多出方法或類別時測試先失敗。
  模組函式 `backup()` 仍不計（recall 評估器需要它），用 `function()`／`aggregate()` 註冊的 JavaScript 回呼也只算到呼叫它的語句的 VM steps（見下「純 JavaScript 的工作」）。
  經過 `prepare()` 的語句都有計數，但有幾種的 VM steps 與它實際做的工作**不成比例**（第三輪紅隊 L3，1,000 列與 4,000 列各量一次）：`VACUUM` 4 → 4、`ANALYZE` 187 → 215、`REINDEX` 211 → 247、`PRAGMA optimize` 12 → 12、沒有條件的 `SELECT COUNT(*)`（`OP_Count`）9 → 9，FTS5 的 `'rebuild'`、`'optimize'`、`'merge'` 11 → 11。這些語句的工作在 B-tree 層或 FTS5 內部，不經過 VDBE 的逐列步驟。FTS5 那三種的寫入由 `changes` 計到（`'rebuild'` 2,049 → 8,078）。正式程式碼裡它們只出現在 CLI 維護（`database-maintenance.ts`）與 `backup.ts` 的 `VACUUM INTO`，量測的案例都沒有用到；新的讀取路徑如果用到沒有條件的 `COUNT(*)`，它的掃描不會反映在 VM steps，要靠查詢計畫測試。
  `backup()` 可以精確計頁（`progress` 回呼給 `totalPages`），但沒有改成量值：它是模組函式，探針要攔截得改寫 node:sqlite 的匯出（`syncBuiltinESMExports`），而它量到的是整個資料庫的頁數（夾具大小），不是呼叫它的程式碼的工作；唯一呼叫它的是 recall 評估器建立快照，每次執行一次。
- **FTS5 內部的工作**：FTS5 對 shadow table 的段寫入與合併使用它自己準備的語句，語句數與 VM steps 都看不到。可計數的痕跡是寫入的列：`changes` 是連線的 `total_changes` 差值，包含 FTS5 寫進 `search_fts_data`、`search_fts_idx`、`search_fts_docsize` 的列。每個連線在探針第一次於其上準備語句時讀一次，探針結束或連線關閉時再讀一次。`changes` 在基準裡必須完全相同；`tests/storage/search-sync-work.test.ts` 另外斷言 150 與 600 份 dirty 文件的同步，語句數、VM steps 與 `changes` 都是線性的。紅隊的植入退化 A（在 `search_paths` 刪除的子查詢加一次相關全掃描）在 `--work --check` 是 VM steps 4,320,858 → 254,290,788，在這個 vitest 是 VM steps 超出線性上限；逐份交錯刪除與寫入在 5,000 份文件時 `changes` 多 14%（274,224 → 312,788），耗時 2.4 倍。`search_fts_data` 留下的位元組不能當代理量：合併會讓它變小，同一種做法的兩次執行也會一增一減。
- **FTS5 段數（第三輪，紅隊 M5）**：`MATCH` 在 FTS5 內部讀每個段的 doclist，對外層語句只是每列一次 `VFilter`／`VNext`，所以語句數、列數與 VM steps 都看不到。少做合併時寫入變少（`changes` 下降，看起來像改善），之後每次讀取卻要走更多段：紅隊在 4,000 筆插入上關掉 automerge，段數 10 → 94、讀取慢 10 倍，計數完全相同。代理量是段數：案例寫入過的每個資料庫（探針的 `writers`，每個檔案一次），案例結束後 `search_fts_idx` 的 `COUNT(DISTINCT segid)` 加總，記為 `ftsSegments`，容差 0、雙向失敗；只有寫入過搜尋索引的案例有這個量值。`tests/storage/work-gates.test.ts` 用 600 筆、每筆一個交易的插入重現：關掉 automerge 時 `changes` 變少、段數變多，基準比對判為 `ftsSegments` 的回歸。**明文接受**：prefix 索引與查詢形狀（例如改用沒有 prefix 索引的 `w*` 前綴查詢，紅隊量到讀取 4.5 倍）沒有可計數的代理，段數與計數都不變；這一類只靠 `tests/storage/` 的搜尋行為測試與 review，#659 列為已知缺口。

- **一種統計狀態**：資料庫沒有規劃器統計（docs/architecture.md「資料庫沒有規劃器統計」），每個工作量門檻只量一次。1.8.0 開發期間曾在「沒有統計」與「`ANALYZE` 之後」各量一次（基準每個案例另有一個 ANALYZE 之後的版本），開啟時清除統計後，第二輪量的是產品不會出現的狀態，那 108 個案例與 `getReport year (after ANALYZE)` 經 `retired` 退場。`--case` 仍照完整順序跑每個案例，只回報（與寫入）選中的那一個（`lib/work-baseline.mjs` 的 `measureWork`）：一個案例的工作取決於前面的案例寫了什麼（四個 finalize 案例新增的 Session），所以 `--case` 量到的數字與完整執行在構造上相同。第二輪之前 `--case` 只跑選中的案例，`--update-baseline --case` 寫入的值之後讓完整檢查失敗（紅隊 M3）。

- **夾具路徑的長度**：夾具專案的路徑出現在回傳的列（`bytes`）與 appliesTo 比對（`appliesToUnits`，按字元計）裡，所以夾具的根目錄不論 `os.tmpdir()` 多長都補到 128 個字元（`lib/work-baseline.mjs` 的 `fixtureRoot`，在暫存目錄下多一層填充目錄；read-paths 與規模基準共用同一個函式）。根目錄經過 store 的正規化（`resolve` 與 `normalize`）之後要不變，而且只能是可列印的 ASCII、不含引號、控制字元與反斜線（Windows 的路徑分隔除外），所以 UTF-8 位元組數等於字元數。JSON 序列化的長度在 Linux 與 macOS 也相同；Windows 的反斜線在 JSON 要跳脫，所以那裡較長，逐值比對的門檻只在 Linux 執行。不符合就失敗並說明要設哪個變數（`os.tmpdir()` 在 Linux 與 macOS 讀 `TMPDIR`，在 Windows 讀 `TEMP`／`TMP`），不會靜默填充。讀取預算測試（`tests/helpers/read-budget-fixture.ts`）的資料庫在記憶體裡，不需要真的目錄，所以它的根目錄是固定的合成路徑 `<磁碟根>wi-read-budget-fixture/ppp…`（96 個字元；Windows 上是工作目錄所在的磁碟，例如 `C:\`，長度相同），不經過暫存目錄：使用者名稱不是 ASCII 的 Windows（`TEMP` 是 `C:\Users\<中文>\AppData\Local\Temp`）在第五輪會讓 `pnpm test` 的讀取預算測試直接失敗（第五輪紅隊 L2）。store 只在根目錄下找 git checkout，找不到就和空的暫存目錄一樣。之前根目錄是 `/tmp/wi-bench-XXXXXX`（20 個字元），`TMPDIR` 較長時（macOS 的 `/var/folders/…/T/`）144 個 `bytes` 與 36 個 `appliesToUnits` 不同，`--work --check` 一定失敗（第三輪紅隊 L4）。實測 `/tmp` 與多 8 層、長約 100 個字元的 `TMPDIR`，兩次的 208 個案例逐值相同；目錄層數不影響任何量值。暫存目錄長到放不下 128 個字元時直接失敗，請把 `TMPDIR`（Windows 是 `TEMP` 與 `TMP`）設短。規模基準（`scale.bench.mjs`）第四輪之前直接在 `mkdtemp(os.tmpdir()/work-intelligence-scale-)` 底下產生專案，預算項目的位元組上限因此隨暫存目錄長度改變（第四輪紅隊 L5）；現在用同一個根目錄，專案目錄名稱補到同樣位數（`project-9-` 與 `project-10`，補的 `-` 排在所有數字前面，專案的排序不變），產生資料後再查 `projects` 表存下的 `root_path`，每個專案的字元數與位元組數都要等於預期，不等就失敗。
- **夾具變更的記錄**：夾具變更造成的提高，和產品變更分開提交（帶 `[scale-l]`，讓規模 L 級也量一次），記錄的理由寫 `fixture-root: root <舊長度> -> <新長度> characters; difference = <k> x <長度差>.`。這個前綴只是給 review 看的標籤，沒有自動檢查：記錄本身就是授權，帶不帶前綴都一樣。第五輪曾有一個測試驗算前綴裡的數字，但數字全都來自理由文字本身，任意大小的 `bytes` 提高只要把理由寫得自洽就能通過，改成大寫就完全不檢查（第五輪紅隊 L1），所以刪掉了。夾具提高的證據是那個提交的規模報告與短、長暫存目錄的逐值對照。
- **確定性**：工作模式在 store 載入前把 `crypto.randomUUID` 換成固定種子的產生器（ID 仍是亂數順序，B-tree 形狀不變），把時鐘固定從 2026-12-01 12:00 UTC 起算，並用邏輯時鐘：每讀一次時鐘前進 1 ms，不隨實際經過時間前進（實時前進會讓內含時間戳的雜湊，例如 attention 的 `sourceRevision`，每次不同）。每個資料庫的 `database_id`（遷移用 `randomblob(16)` 產生，JS 種子碰不到）在建立 store 時立刻改成檔名的 sha256 前 32 位，所以游標的資料庫雜湊與 `knowledgeRevision` 的前綴穩定；必須在產生任何游標之前設定。資料列用來計算改動次數的 `change_revisions.author`（遷移用 `randomBytes(8)` 產生）在同一處改成檔名的 sha256 前 64 位：每次建立相同，同一套 fixture 的每個檔案各有自己的編號，不讓兩個檔案冒充同一台電腦。storage 的 SQL 不讀時鐘。recall 評估器的 `elapsedMs`（牆鐘）在案例裡移除。兩次完整執行、第二次換 `TMPDIR`，103 個案例的所有量值與 `result` 逐值相同（`test:work:stable`）。
- **容差**（基準檔裡的 `(tolerance)` 序列；放寬帶寬是追加一個帶 issue 與理由的事件，歷史保留它）：語句數、列數、位元組、寫入列數與 `appliesTo` 單位必須完全相同；VM steps 允許基準的 2%（最多 5,000）加 50，讓幾步的差異（不相關的 trigger、條件順序）不必記錄理由。上限讓帶寬不隨案例變大：在既有語句裡多一次 5,000 筆 Session 的全表掃描要 15,511～20,010 VM steps（紅隊 F4），大於最寬的帶寬 5,050。實測的執行間差異是 0，但這要靠每個案例從同一個狀態開始：appliesTo 的 glob 與片段編譯快取是行程層級、有上限（512 個項目）的狀態，命中與未命中扣的單位不同（未命中 `16 × 長度 + 1`，命中 1）。`getAttention (600 Knowledge …)` 有 600 個不同的 glob，超過上限，所以舊的量法量到的未命中數取決於行程裡之前做過的事：同一個 SHA 的 CI（run 47512262874 attempt 2）多了一次未命中，`appliesToUnits` 多 272（`16 × 17`）。#678 第二輪起 `measureCaseWork` 在暖機前清空這兩個快取（`clearAppliesToCaches`，test-only），量到的單位只由案例本身的輸入決定。實測（Node 26.14.0）：一般執行兩次、每個案例前先隨機編譯 0～900 個 glob 汙染快取（兩個種子）、把這個案例移到最前面與最後面，48 個帶 `appliesTo` 單位的值逐行相同，這個案例都是 84,821,997；同樣的擾動在沒有清空時會改變數值。`tests/storage/work-gates.test.ts` 以 600 個 glob、之前編譯 0／100／511／900 個不同 glob 斷言單位相同。
- **冷路徑**：量的就是冷路徑（資料剛變動後的第一次讀取），見上面「暖機、前進、量測」與下面「冷路徑」。
- **純 JavaScript 的工作（明文接受，紅隊 M6）**：計數器只看得到 SQL；`appliesToUnits` 是唯一的 JavaScript 計數器。對回傳列做的打分、組裝、去重與 JSON 處理沒有通用的可計數代理：紅隊在 `knowledgePagesForContext` 植入兩兩 `JSON.stringify` 比對的 O(n²) 運算，`getContext (project with pages)` 的 p50 從 12.5 ms 變成 19.0 ms（+52%），四個計數完全不變。紅隊建議的寬牆鐘上限（CI p90 的 5 倍）擋不住這個植入（+52% 遠低於 5 倍），只擋得住在夾具大小下就超過 5 倍的二次方，又把毫秒門檻加回 C6 刪掉的地方，所以沒有採用。這一類退化目前只靠 review 與規模基準的計時輸出（印出、不判定），#659 列為已知缺口。匯入的 JSON 解析、驗證與雜湊同樣不受計數把關（`project-data-transfer.test.ts` 的 20 秒上限已在第一輪換成每列的語句數與 VM steps）。
- **雙向失敗**：高於容差上界是回歸；低於下界是過期的基準（它會讓下一次回歸在舊值以下藏住），兩者都失敗。工作變少時，在同一個提交以 `--update-baseline --reason --issue` 追加一個事件降低基準（見「調整基準」）。
- **版本**：VM steps 跟著 Node 內建的 SQLite 走。基準記錄 `measuredWith`（Node 與 SQLite 版本），`--check` 在其他版本上直接失敗並說明；Node 26.8 以前沒有 `stat`，VM steps 記為無法量測（不是 0），工作檢查也失敗。CI 的工作檢查那一步固定 `node-version: 26.15.1`。**在本機重量前先看 `node --version`**：專案最低支援的 Node 24 也跑得完，但量不到 VM steps：紅字裡會有 `the ledger was measured with Node v26.15.1 …`，並多出一批 `missing: … vmSteps`／`lockVmSteps in the ledger but not measured`（不是退化），而真正的步數退化反而不會出現。看到這些就換成 Node 26.15.1 重跑，不要拿那次的紅字去比對或改登記。
- **待重新記錄**：帶 `pending` 的案例可以低於容差（過期的基準不必馬上重新記錄，要等它等待的工作落地），但不能高於容差：回歸照樣失敗，這是基準唯一的豁免。`pending` 是 `{ reason, issue, until }`，`until` 只能是版本，而且不晚於 `package.json` 版本的下一個 minor（1.7.28 → 最晚 1.8.0），`package.json` 到達該版本時結束；所以一個 pending 最多活到下一個 minor 發行。結束的 pending 讓 `--check`、`--update-baseline` 與 CI 的基準檢查都失敗。pending 也不豁免提高：超出容差仍要追加事件。第二輪之前 pending 完全略過比對、`until` 可以寫 `2099-12-31`，紅隊用它讓 3.4 倍的 VM steps 退化通過（M2）。`getTimeline (month)` 與 `getTimeline (year)` 目前是 pending；當時 `getTimeline (year)` 在 `ANALYZE` 過的檔案上的 VM steps 是沒有統計時的 20 倍（672 萬對 33 萬），正是每日分桶取錯界線的那一面，由時間軸工作流修正：F3 讓時間軸每個專案各讀一次來源（語句數 17 → 441／515），時間軸工作流修正後在整合時重新記錄，不把 F3 的數字當成預期值。

### 帳本：定義與規則

三個檔案（`work-baseline.json`、`scale-known-violations.json`、`read-budget-known-growth.json`）都是**帳本**：一張序列表，每個序列是一份有順序、只能追加的事件記錄。事件是 `{ to: { <量值>: <數值> }, issue, reason }`（可帶 `pending: { until }`），或退場的墓碑 `{ retired: true, issue, reason }`。沒有 `from`、沒有「目前值」欄位、沒有 `renamedTo`。序列 s 的**基準值** `B(s, m)` 是最後一個墓碑之後，最後一個帶 `to[m]` 的事件的值。程式不需要的輸入也是序列：`(tolerance)`（每個量值的帶寬，改帶寬就是一個事件）、`(measuredWith)`（Node 與 SQLite 版本）、`(fixture)`（夾具雜湊與 Session 數）；`pending` 是事件上的欄位，最後一個事件決定它，之後不帶 `pending` 的事件就結束它；對 R2b 它是一個量值（虛擬量值 `(pending)`）：每個有效事件都表態（自己的標記連同它的 issue 與 reason，或沒有；墓碑沒有），所以一邊帶標記、一邊不帶的 merge，標記由排法決定的情形也要一筆新事件寫下。規模與讀取預算的上限檔是 `{ 案例: [{ gate, excuse: [事件], at: { 層級: [事件] } }] }`，每個層級一份記錄，規則相同；所有層級的記錄都以墓碑結尾，這一項就退場。一項的 `phase` 與 `onlyAt?`（只在哪一層判它過期；`null` 是每一層）是 `excuse` 序列（名稱 `<案例> (<gate>)`）的量值，事件的 `issue` 與 `reason` 就是這一項豁免該門檻的理由，所以搬動階段、改層級或改理由都是一個事件，不是改欄位（I-L2）；`gate` 在每個序列的名稱裡，改它等於讓原序列消失。**事件有效性** `valid(s, e)` 是序列 s 與事件內容的純函數：有 issue 與 reason、沒有不認得的欄位、量值是 s 這一種序列放得下的（案例放計數與 `result`，`(tolerance)` 放帶寬，`excuse` 放 `phase` 與 `onlyAt`，上限檔的層級放它的門檻比對的量值；`pending` 只有案例可以帶，而且是物件）。R3（新事件）、B（`fold`）與 R2b（`valueConflicts`）問的是同一個述詞（`lib/work-gates.mjs` 的 `baselineValueProblem`、`excuseValueProblem`、`tierValueProblem`，由 `LEDGER_FILES[i].valid(file)` 交給檢查與寫入工具）；任何地方都沒有第二套判定。無效的事件留在檔案與歷史裡，但不參與 B（惰性），一筆有效的新事件才能更正它：在 `(tolerance)` 放一個計數，或在案例放一個帶寬，進了祖先之後仍是無效，帶寬與 R1 不受影響（紅隊帳本第二輪 H1：以前 B 與 R2b 把所有序列的量值合起來判，R3 逐序列判，這樣的事件進了祖先就生效，vmSteps 的帶寬變成 NaN，R1 形同虛設）。

三條規則，各有一個執行的地方：

- **R1（公式，量測那一步）**：`|量到的 − B| ≤ w(m, B)`，兩個方向都檢查。`w` 來自 `(tolerance)`：語句數、列數、位元組、寫入列數、`appliesTo` 單位、FTS5 段數、計數列數必須完全相同；VM steps 允許 `min(2% × B, 5,000) + 50`。上限讓帶寬不隨案例變大：在既有語句裡多一次 5,000 筆 Session 的全表掃描要 15,511～20,010 VM steps，大於最寬的帶寬 5,050。`result` 與 `(fixture)` 只比相等。高於上界是回歸；低於下界是過期的基準（它會讓下一次回歸在舊值以下藏住），都失敗。上限檔以同一個公式判定，也是兩個方向（`knownCeilingProblems`）。由 `read-paths.bench.mjs --work --check`、規模基準與 `read-budgets.test.ts` 執行。
- **R2（歷史，兩條式子）**：歷史是一張 DAG，不是一條線；兩個分支各自追加的事件之間本來沒有先後，把它們排成一條線時，排法不該決定值。有約束力的只有「誰寫的時候已經看得到誰」：每個版本的每個序列先取相異事件的投影（留第一次出現）；`K(e)` 是所有含 e 的祖先版本與 HEAD 中、排在 e 之前的事件的交集，e 寫下時「已知」的事件；r ∈ K(e) 時 e 蓋過 r。
  - **R2a（保存，集合包含）**：`∀ 祖先 A, ∀ s：事件集合(log_A(s)) ⊆ 事件集合(log_HEAD(s))`（事件以 canonical JSON 相等）。事件不能被刪、被換，序列不能消失（退場的序列留著它的墓碑）。每個版本一個雜湊集合，O(|A|)。
  - **R2b（定論，極大元同值）**：`E_m` 是 HEAD 中有效且帶量值 m（或是墓碑，值記為「退場」）的事件；`pending` 標記是多出來的一個量值，`E_(pending)` 是全部有效事件，值是事件自己的標記或「沒有」；對每個 s、m，`E_m` 中沒有被 `E_m` 的任何事件蓋過的事件（極大的），值都等於 `B(s, m)`。K 用已知演算法：位元集的前綴交集，每個版本掃一遍，`known[e] &= prefix; prefix |= bit(e)`；成本 O(D × S × ⌈n/64⌉)（n 是一個序列的事件數，小於 64 時就是 O(D × S)）。版本取檔案的相異 blob（`git rev-list --full-history`，一次 `git cat-file --batch`）。不選基準，所以提交怎麼切、merge 怎麼解、squash 或分次 push 都不改變判定。
  - **證明（授權）**：HEAD 綠，且某祖先 A 的 `B_A(m) ≠ B_HEAD(m)`，則存在 HEAD 的有效事件 e\*，它不在 A 裡、值等於 `B_HEAD(m)`，而且 A 最後一個帶 m 的事件 r_A ∈ K(e\*)。因為 r_A 的值不等於 B，R2b 要求它不是極大的，沿「蓋過」往上到某個極大事件 e\*（值等於 B）；若 e\* 在 A 裡，A 中 r_A 就排在 e\* 之前，與「r_A 是 A 最後一個 m 事件」矛盾。意思是：值和任何祖先不同時，授權它的是祖先沒有的事件，而且它每一次出現都排在祖先的定論之後；貼舊事件、對調舊事件都做不出這樣的事件。由 `scripts/check-work-baseline.mjs` 執行，`valueConflicts`（`lib/ledger.mjs`）是檢查腳本與寫入工具共用的同一個函式。
  - 兩個分支把同一個量值動到不同的值，merge 之後不管事件排成哪個順序，兩筆事件都沒有蓋過對方，R2b 就是紅的；補一筆新事件寫下這個值（`--update-baseline` 會寫），它在 HEAD 之前的全部事件都是已知，成為唯一的極大事件，即綠。只有一邊改、兩邊末態相同、一邊包含另一邊、或兩邊動不同的量值，都不需要多餘的事件。
- **R3（形狀）**：HEAD 是合法 JSON，表的形狀正確；每份記錄是非空、事件兩兩相異的清單，所以舊事件的複本不能再授權同一個值；每個有帶寬的量值都有 B；**任何祖先都沒有的事件必須有效**（量值有型別：計數是非負整數、`result` 與 `fixture` 是 32 位十六進位雜湊、Node 與 SQLite 是字串、帶寬是 `{ factor, cap, slack }`，每個事件有 issue 與 reason）。已經進了歷史的格式錯誤事件不再被判（它惰性，不參與 B），更正一律是追加一個有效事件，不是原地改正。bench 端的 `readLedger` 與 `readKnownViolations` 只判檔案層級的形狀與完整度，不因單筆無效事件拒讀。一趟 O(事件數)。

### 保證的範圍與前提

保證：HEAD 的每個基準值，要嘛等於某個祖先版本裡就有的值，要嘛是一個帶 issue 與理由、而且沒有任何祖先有過的新事件。不保證理由是對的，也不保證量測程式本身沒有被放寬（容差帶寬是帳本裡的事件，但 `CEILING_MEASURES`、`GROWTH`、`CURRENT_PHASE`、`LAST_PHASE`、量值的單位、`package.json` 的 `test:work` 參數、夾具根目錄長度不是，改它們要靠 review）。前提：

- **不是淺 clone**。`git rev-parse --is-shallow-repository` 為真時檢查直接失敗（祖先不在，無法判定）；CI 的 `storage-node-next-work` 用 `fetch-depth: 0`。
- **`main` 與整合分支不 force push**。歷史被改寫，R2 能比對的祖先就少了。
- **`valid` 是帳本語意的一部分**：放寬它會讓原本惰性的事件生效，收緊它會讓事件變成惰性，B 與完整度檢查隨之改變。改 `valid`（`lib/work-gates.mjs` 的 `baselineValueProblem`、`excuseValueProblem`、`tierValueProblem` 與 `lib/ledger.mjs` 的 `eventProblems`）要當成帳本變更審。`tests/storage/ledger.test.ts` 對每種序列、一組量值與事件，要求 R3、B、R2b 三處的答案一致。
- **PR 檢查是必要檢查**（包含 `Storage (Node 26)`）。
- 帳本檔衝突的 PR 沒有 GitHub 的合成 merge，所以不會跑 CI：這是盲點，衝突解掉之後才有檢查。
- 規模基準的上限：M 級（約 3 分鐘，單一 runner，比 PR 上最長的腿短）在 PR 與分支 push 跑；L 級（約 20 分鐘，比 PR 的最長腿長）只在整合分支的 push 與每晚排程跑（取捨 b 只對 L 級成立）；讀取預算的上限由 vitest 跑，PR 上有。

### 調整基準

```powershell
# 新案例，或量到的值超出帶寬（工作變多或變少）：追加一個事件，必須附理由與 issue
pnpm exec node packages/storage/bench/read-paths.bench.mjs 5000 --work --update-baseline --reason="<為什麼這份工作是必要的>" --issue=#<n>
# 案例改名或刪除：追加墓碑（改名時新案例是新序列，拿舊值寫第一個事件）
pnpm exec node packages/storage/bench/read-paths.bench.mjs 5000 --work --update-baseline --retire="<名稱>" --reason="<為什麼>" --issue=#<n>
```

`--update-baseline`（`lib/work-gates.mjs` 的 `updateLedger`）只追加檔案缺的事件：量值在帶寬內不寫，所以小幅變動不會累積成漂移；超出帶寬的量值寫成 `{ to: { 量值: 新值 }, issue, reason }`。`--case` 照完整順序跑所有案例，只寫入選中的案例。上限用 `scale-compare.mjs --record-ceilings <報告>` 追加（`recordCeilingMoves`），規則相同；上限項要退場時手動在每個層級的記錄結尾追加 `{ "retired": true, "issue": "...", "reason": "..." }`。

**失敗時的救法**：只能追加，不能改或刪事件；任何紅燈都能用追加的提交修回綠。構造法只有一個：把祖先有而 HEAD 沒有的事件補回去（位置不限）、刪掉 HEAD 裡後面的重複、再對每個仍紅的序列追加一筆新事件寫下實測值（要退場就寫墓碑）。R2a 的訊息指出哪個序列的哪個事件在 HEAD 不見了，R2b 的訊息指出哪個序列的哪個量值有互不知道對方的事件。`git revert` 一個新增了記錄的提交會讓檢查變紅（記錄被拿掉了），要把記錄補回去。一個**貼了重複事件**的版本、一筆**格式錯誤**的事件、或兩個祖先**排法相反**（`[x, y]` 與 `[y, x]`）進了歷史也一樣：重複只要刪掉後面那份；格式錯誤的事件留著（它惰性），追加一個有效的更正事件；排法相反的兩筆事件，追加一筆新事件寫下值（動不同量值時不必）。代價要明講：一筆推進整合線的錯字事件會永遠留在檔案裡。

**merge 衝突的固定解法**：兩邊的事件隨便排（兩邊的每一筆都要留著），然後跑一次 `--update-baseline`（或 `--record-ceilings`）：兩邊把同一個量值動到不同的值時，工具即使實測落在帶寬內也追加一筆事件寫下實測值；它和檢查腳本用同一個衝突函式，進行中的 merge 也把 `MERGE_HEAD` 的祖先算進去。淺 clone 不能跑這一步（祖先不在）：`read-paths.bench.mjs --update-baseline` 在開頭、量測之前就檢查，一行訊息後結束；`scale-compare.mjs --record-ceilings` 同樣。

衝突有三種形狀，工具各有出口：一、值不同的兩筆事件，寫下實測值（上面）；二、墓碑排在最後、另一邊動了值：用 `--retire="<案例>"`（上限檔的層級在同一次 `--record-ceilings` 自動追加）再追加一筆墓碑，它在兩邊之後，蓋過兩邊；案例其實還在量，就改量一次，它的事件列出每個量到的值，案例復活；三、`pending` 標記由排法決定：工具把這個案例重新記錄（列出每個量到的值、不帶標記），標記就此結束；要保留標記，手寫一筆帶標記的事件。工具對這次沒有寫任何事件的衝突（沒量到的案例、沒有寫入路徑的 `(tolerance)`）直接拒絕並指名衝突，不會靜默成功。

**換引擎的那一次**：同一次執行裡 `(measuredWith)` 要動（Node 或 SQLite 版本不同）時，`--update-baseline` 只准寫跟引擎有關的量值（`vmSteps`、`ftsSegments`）；語句數、列數、位元組、寫入列數、`appliesToUnits` 與 `result` 由語意決定，一起動了就拒絕並說明：先在不改產品碼的提交記錄引擎，再用該引擎記錄其餘，所以產品造成的退步不會混進「換引擎」的理由裡。

### 冷路徑的量測定義與真相來源

量測定義是冷一次（見上面「暖機、前進、量測」）；`result` 是案例回傳內容的雜湊，量到的值要先通過 `--verify-cold` 與 `tests/storage/work-cold.test.ts`，等於新實例的工作（連線的一次性讀取除外，見「冷等於新實例」），才寫進帳本。值的來源只有一個：案例的量測程式（`lib/work-baseline.mjs`）；帳本只記錄它量到的值與每次變動的理由，不是第二份真相。答案本身的真相不在這裡，而在獨立於產品的讀取（例如 `tests/storage/report-source-context.test.ts` 對資料表直接讀的報告來源）。`work-stability.mjs` 驗證同一個提交跑兩次完全相同。

### 帳本核心的型別與單一規則

- **checkJs 與 noImplicitAny 的範圍**：`pnpm typecheck` 跑兩份 bench 設定。`packages/storage/tsconfig.bench.json` 以 checkJs 檢查帳本核心與等價性測試的所有 `.mjs`（`lib/ledger`、`lib/ledger-history`、`lib/work-gates`、`lib/work-baseline`、`lib/work-result`、`lib/scale-gates`、`scale-compare`、`read-paths.bench`、`scale.bench`、`scripts/check-work-baseline.mjs`，`bench/equivalence` 的 `run`、`child`、`cases`、`classify`、`guards`、`printer`、`body`，與 `lib/finalize-call`、`lib/synthetic-scale`、`lib/wal-limit`，連同它們帶進來的 `prepare-base`、`format-check`、`lib/synthetic-window`），`noImplicitAny` 與 `noUncheckedIndexedAccess` 關閉。`tsconfig.bench-strict.json` 對其中已補完 JSDoc 的 12 檔另開 `noImplicitAny`：`lib/ledger`、`lib/ledger-history`、`lib/work-gates`、`lib/work-baseline`、`lib/work-result`、`lib/scale-gates`、`scale-compare`、`scripts/check-work-baseline.mjs`、`equivalence/classify`、`equivalence/guards`、`equivalence/printer`、`equivalence/body`。**尚未開 `noImplicitAny` 的檔案**（所以整體不是 strict）：`read-paths.bench`、`scale.bench`、`lib/finalize-call`、`lib/synthetic-scale`、`lib/synthetic-window`、`lib/wal-limit`，與 `equivalence` 的 `run`、`child`、`cases`、`truth`、`selectors`、`format-check`（合計仍約 700 處隱含 any）；補完一檔就把它加進 `tsconfig.bench-strict.json` 的 `files`，不得為過關而放寬。帳本核心 JSDoc 裡 `isObject` 與 `foldLog` 的 `Record<string, any>` 是更早就有的寫法，這一輪沒有新增 `any`。型別只有一份：實作自己的 JSDoc（`@param`、`@returns`、`@typedef`）。`bench` 底下沒有任何手寫的 `.d.mts`（`cases.mjs` 的 `EquivalenceCase` 也是 JSDoc：`compare` 寫成 `"bag"`、`pendingEntries` 改簽名，檢查都會紅）；`packages/storage/tsconfig.tests.json` 開 `allowJs`，測試從同一份 JSDoc 取型別。實作改簽名時，檢查實作的 `tsconfig.bench.json` 與檢查呼叫端的 `tsconfig.tests.json` 都會紅（參數對調、漏傳判定函式、改成 `foldLog(valueProblem, log)` 逐一驗證過），不必等執行期測試。第三輪紅隊的兩個事故（`fold(ledger[x])` 少傳名稱、`coldDifferences` 的引數錯位）都是編譯錯誤，不是等 CI 才發現。`valueConflicts`、`historyProblems`、`foldLog` 的 `valid` 判定函式是必填（缺少時丟 `TypeError`），不再預設「全部有效」；`toleranceBand` 以 `bandProblem` 把關，不是 `{ factor, cap, slack }` 的有限非負數就丟錯。
- **B 有定義**：對三個帳本檔的每個序列 s，`B(s)` 必須有定義（`definedProblems`，一條規則，不是各檔各寫）：meta 序列（`(tolerance)`、`(measuredWith)`、`(fixture)`）要有它全部的量值；excuse 要有 phase；案例與層級的 log 至少有一個有效事件，否則報「沒有有效事件，B 從它讀不到任何東西」。案例與層級的序列可以退役（最後一筆是墓碑）；必須有值的序列（三個 meta 序列與 excuse）不可以：一退役就是紅的（`must(s) ⇒ ¬retired(s) ∧ B(s) ⊇ defines(s)`），因為 B 讀不到值，要等 bench 跑到才會失敗，而 excuse 所在的檔 L 在 pull request 上不跑。`scale-known-violations.json` 與 `read-budget-known-growth.json` 的 `at` 鍵只能是 M、L 或正整數大小，`S`、`l`、`05`、`1e3` 都是紅的，避免兩個鍵指向同一個序列。「必須有值」只有一張表（`work-gates.mjs` 的 `MUST_HOLD`，一個 `Map`，鍵是三個 meta 序列的名稱，值是各自的量值；案例與層級不在表裡，可以退役；excuse 的 phase 依序列的種類（`ceilingLogs`）而不是依名稱查）：檔案檢查（`definedProblems`）與寫入工具的 `--retire`（`planLedgerUpdate`）都從這張表讀，`isMeta` 也是這張表的鍵集合，寫入工具不會寫出一個檔案檢查會判紅的墓碑，新增一種必須有值的序列只改這張表。案例名稱是自由文字，所以名稱空間不能和種類混用：叫 `excuse` 的案例是普通案例，可以退役；叫 `constructor`、`hasOwnProperty` 的案例不會從 `Object.prototype` 查到函式（`--retire` 與檔案檢查都不丟 `TypeError`），以名稱查帳本與量測結果的地方一律用 `Object.hasOwn`（`own()`、`Object.hasOwn(measured, name)`）。反例在 `tests/storage/work-gates.test.ts`（名稱 `excuse`、`constructor`、`hasOwnProperty`、`toString`、`__proto__`）。
- **等價性 harness 不會因為少比而通過**：每個被選中的案例，在跑過的每一邊都必須有結果。`child.mjs` 只有 `truth` 角色可以缺函式（沒有自己 SQL 答案的案例不問 truth），`base` 或 `branch` 缺函式就丟錯；`compareRuns` 遇到任一邊缺少該案例，計入 `errors` 並印出 `missing base`、`missing branch` 或 `missing truth`，不再略過。`tests/storage/equivalence-classify.test.ts` 的 `compareRuns fails closed` 逐邊驗證（改回略過，兩項會紅）。選案例也是集合判定：`TRUTH`、`WRITE_CASES` 與 `expected-differences.json` 的鍵都必須是案例名稱的子集（`assertKnownCases`：案例改名而它的 truth 或帳本項目留在原處，會在載入或比較時丟錯，不會讓那一項靜默消失），案例名稱不得重複；`--cases=` 給了不存在的名稱，或選到的集合是空的，丟錯而不是什麼都不比（`selectCases`，`run.mjs` 與 `child.mjs` 共用）；`--real-copy` 在所有被選中的案例都是空或略過時丟錯（真實資料沒有「每個層級都空」的檢查可以退而求其次），只有部分案例略過仍然通過，因為真實資料庫可以合理地缺某一類資料。反例在 `tests/storage/equivalence-classify.test.ts`。
- **舊格式的判定**：`legacyProblems` 與帳本用同一個 `valid(s, e)`，無效事件不能拿來「證明」舊記錄被保留。
- **行程逾時**：帳本與基準腳本的測試（`check-work-baseline`、`verify-issue-repros`、`scale-compare`、`scale-bench-triggers`、`entry-through-symlink`，共五個檔）啟動的子行程經 `tests/helpers/bounded-process.ts`（30 秒，逾時的錯誤訊息帶測試名稱與命令），帳本歷史的 `git` 呼叫有 120 秒上限且逾時會往外丟，不會被誤判成「不是 git 倉庫」。`spawnSync` 會擋住執行緒，vitest 自己的逾時打不到它，所以沒有這層就只會看到工作被取消、沒有日誌。其他測試檔（約四十個）仍直接呼叫 `spawnSync`／`execFileSync`，不在這層保護內。測試的逾時預算不得短於它依序等待的子行程上限的總和（RT9-M1、RT10-M1）：預算 = k × `PROCESS_TIMEOUT_MS`，k 是該測試依序啟動的子行程數。常數與宣告 helper 在 `tests/helpers/process-limit.ts`（不 import 測試執行器，所以 vitest 設定檔也讀得到）：`tests/scripts/vitest.config.ts` 的 `testTimeout` 就是它（k = 1，預設），storage 與 server 的 `testTimeout` 取「平台上限」與它的較大者（Linux 上由 20 秒變 30 秒），這樣先觸發的永遠是帶命令列的行程上限，而不是 vitest 事後判定的 5 秒逾時（Windows 上 doctor 經符號連結的測試曾因此在 6.5 秒結束後被判逾時）。啟動超過一個子行程的測試用 `it("…", commands(k), () => …)` 宣告 k（= `{ timeout: k × PROCESS_TIMEOUT_MS }`），`bounded-process.ts` 在執行時檢查：每個行程把自己的上限記到正在跑的測試上（預算取 vitest 的 `task.timeout`），總和超過預算就以測試名稱與命令列失敗，所以 k 不是單憑宣告：加了一個經 `bounded-process` 的子行程卻沒改 k 的測試會紅。k 只計 `bounded-process` 的命令，是量到的行程數（`check-work-baseline` 最長的一項是 104 個 git／node 行程，所以它的預算是 3,120 秒；那是各個行程上限的總和，不是它會跑那麼久），不得用比公式大的數字掩蓋慢。desktop-core 的 MCP 探測（`probeMcpHandshake`，上限 20 秒，一項跑兩次）是非同步行程，但同樣以 `chargeCommand` 記到測試上，預算 = 2 × 30 秒。**k 不計的**：`checkWorkLedgers`、`ledgerConflicts`、`planLedgerUpdate` 在測試行程內呼叫 `ledger-history.mjs` 的 `runGit`（每次上限 120 秒），沒有經過 `chargeCommand`，所以不在 k 裡：`check-work-baseline` 的 36 項中有 12 項有這類呼叫，其中預算 450 秒的那一項，未記帳的上限總和是 3,120 秒（實際耗時遠小於上限，`runGit` 逾時會丟出帶命令列的錯誤）。殘留項（審查已接受，數字是 RT11 的量測）：`runGit` 不記帳；`agents-handshake` 的 failure-mode 探測上限 10 秒，Linux 預設預算 5 秒，但它是非同步，vitest 會帶測試名稱逾時；子行程以外的非同步卡住要等到 52 分鐘才報（RT11-L7）。
- **epoch 與淺 clone**：缺 epoch 提交時豁免集合是空的（較嚴：所有舊格式版本都轉換後判定），淺 clone 直接報錯；兩者都有測試（`check-work-baseline.test.ts` 的「the epoch」與「shallow」）。
- **沒人用的旗標**：`read-paths.bench.mjs --base-only`（`docs/testing.md` 的階段開始前檢查）需要先建置 base 版本，CI 與測試都不跑；保留，沒有測試。`--update-baseline` 的引數解析是 `planLedgerUpdate`（`--reason`、`--issue`、`--retire=`），以命令列形式測；`verify-issue-repros.mjs --phase-end` 與 `equivalence/run.mjs --phase-end` 各以自建的清單與帳本測拒絕路徑。

### 成本、epoch 與舊格式

整個檢查的成本是 R2 的 O(D × S × ⌈n/64⌉) 加一次 JSON 解析，本機實測見實作報告；`fetch-depth: 0` 的 clone 成本是它的固定開銷。**epoch** 是寫死在 `scripts/check-work-baseline.mjs` 的一個提交（`LEDGER_EPOCH`，把三個檔案遷成帳本格式的那個），不是從歷史推導的：只有「A 是 epoch 的祖先」的舊格式版本（`git rev-list <epoch>`）才忽略。曾經的動態判定（任何「是帳本格式、父提交都不是」的提交）讓卡分支用一個先拿走整合線帳本檔的提交自造 epoch，把自己更早的記錄一併豁免（E3）。倉庫沒有這個提交（例如 squash 之後）時沒有任何版本被忽略，每個舊格式版本都走下面的轉換；這對 main 上已有的版本成立（遷移保留了每筆記錄），但遷移前分出去、之後才 merge 進來的分支會整批變紅（實測 7,459 個問題）：缺 epoch 物件時檢查是 fail-closed，不是放行。所以保存這條歷史需要兩個物件，缺一個都不行：遷移的前一個提交 `fa0737f5`（最後一個舊格式版本，轉換比對的來源）與 epoch 本身 `c34e4e9f`（`LEDGER_EPOCH`，豁免的界線）；squash、改寫歷史或換遠端之前，先確認兩個物件都還在 main 的可達歷史裡（`git cat-file -e` 各一次），或把 `LEDGER_EPOCH` 與這一段在同一個 reviewed 變更裡改成新的界線。其他舊格式版本（例如遷移前分出去、遷移後才 merge 的分支，N-M5）會被轉換：每一筆舊記錄的 issue、reason 與 `to[量值]` 必須是 HEAD 記錄裡的事件（`legacyProblems`），否則取走整合線的檔案就丟了那個分支的記錄。

### 冷路徑

2026-12-04 的一次冷暖對照（208 筆中 46 筆不同）顯示，暖機後再量會看不到延遲建立的狀態：`getRelatedWork (file overlap)` 補建相關工作索引（冷 5,008 個語句、寫入 7,503 列，暖 4 個語句）、`search` 與 `getContext` 第一次追搜尋索引、`searchKnowledge (staleness …)` 與 Agent 審核清單第一次建立過時判斷與信任批次的快取（冷多讀數百到 5,000 列）。基準現在量冷的一次（資料變動後的第一次讀取），這些成本都在基準裡；舊的暖量法只保證行程第一次呼叫的 prepare 與快取不計，新的量法因為暖機之後再前進 revision，仍不計 prepare。「冷」的定義以 `--verify-cold` 與 `tests/storage/work-cold.test.ts` 驗證等於新實例的工作（連線常數的一次性讀取另列），不是只靠約定。

### 門檻清單（#659 前後）

| 門檻 | 之前 | 之後 |
| --- | --- | --- |
| `read-paths` 讀取路徑 p90 上限 | 102 個案例 | 9 個（5 個重操作、3 個 MCP runtime、`knowledgeCandidateOverlaps`），另有 2 個 finalize 交易上限 |
| `read-paths` 工作量基準 | 無 | 107 個案例（4 個 pending，期限 1.8.0，只能低於、不能高於容差）；`exec`、探針外準備的語句與 node:sqlite 其他不經過語句的路判失敗；含寫入列數與 FTS5 段數；`--case` 與完整執行量到相同的數字 |
| 基準與上限的變更記錄 | 無 | 三個檔案都是帳本（只能追加的事件記錄）：HEAD 通過 R3 的形狀檢查，每個祖先版本的每筆事件都留在 HEAD（R2a，集合包含），且沒有被後來的事件蓋過的事件同值（R2b，位元集前綴交集，O(D × S × ⌈n/64⌉)；`check-work-baseline.mjs`）；量到的值對基準值判兩個方向（R1） |
| 規模基準成長比 | p90 毫秒比（M/S 2 倍、L/S 3 倍、2 ms 下限） | 語句數 ≤ S ＋ 2，VM steps ≤ 1.25 × S ＋ 500 |
| 規模基準已知違規 | 以名稱豁免 | 名稱加階段（階段結束即失敗）加最大層級的記錄上限（基準容差） |
| `scale-compare` 前後比較 | p90 ≤ 1.25 × max(前, 2 ms) | 同一層級是同一份資料，用基準容差：語句數與列數相同、VM steps ≤ 前 ＋ min(2%, 5,000) ＋ 50（finalize 仍比 p90） |
| 讀取預算測試的成長 | 只比列數 | 另比 40 → 400 筆歷史的語句數，Node 26 腿再比 VM steps（任一超出就失敗）；答案本身會變多的語句改判每一筆的步數（`scale-answer-costs.json`，見「每筆固定步數」），其餘照同一條公式。`read-budget-known-growth.json` 的例外在階段 3 結束時全部退役，只留記錄，不再豁免任何路徑 |
| 搜尋投影追平 | 1,500 ms | 語句數、VM steps 與寫入列數（含 FTS5 內部）對 N 與 4N 線性（`search-sync-work.test.ts`），寫入列數在基準裡完全相同 |
| 查詢計畫測試 | 各測試自訂 | `expectBoundedPlan`；資料庫沒有規劃器統計（`no-planner-statistics.test.ts`） |
| vitest 內的毫秒斷言 | 匯入 20 s、報告版本 100 ms、啟動復原 250 ms、內建 runtime 250 ms、星號模式 200 ms、ACL 預熱 30～80 ms 窗口 | 匯入改語句數與 VM steps 每列上限；報告版本先改倍增比，#678 再改成步數等式 `2 × (節點數 + 邊數)` 與 head 讀取的探針斷言；星號模式改預算單位閉式；ACL 預熱改假時鐘；其餘兩個刪除（行為斷言已涵蓋工作） |
| 還剩的速度斷言（#680） | 每次 hook 讀設定與建立租約各 5 ms、JSON 深度掃描 2 s、開寫入鎖的連線 100 ms、選取 200 個節點的架構圖 2 s | hook 兩項改成檔案操作逐項相同，且中位數小於同一輪只做這些操作的 5 倍；深度掃描改倍增比，太深時只讀到上限加一個字元；開連線改成小於鎖等待時間的一半；選取改數頁面變動次數（第一次少於節點數加連線數，之後每次少於 100），2 s 只留作頁面卡住 |
| Windows PowerShell 的引號往返 | 30 s 內要跑完（冷啟動量到過 65.8 s） | 引號規則由窮舉 22,621 個字串的解碼器證明，在每個系統都跑；真的 PowerShell 只比輸出，132 s（最長冷啟動的兩倍）是 `execFileSync` 自己的卡住上限 |

## 每一句查詢都有情境

兩條規則讓新的白工變紅。工具在 `packages/storage/bench/`，名單在 `bench/call-sites/`。

- **規則一**：`Sites(原始碼) − Measured ⊆ PointRead ∪ Maintenance ∪ Ledger`。每個把 SQL 交給 SQLite 的呼叫處，不是有情境量它，就要登記原因。
- **規則二**：`repeats(要求) = Σ(n − 1)`，問題 =（句子、參數、快照、這個要求到目前的寫入次數），只算讀取。大於 0 的呼叫處都要登記。只有 `SELECT total_changes() AS changes` 這一句（逐字相同）不算：它讀連線的計數，不讀任何資料表，用來判斷留著的結果還能不能用。

名單只能變短：`ledger.json` 與 `repeats.json` 各寫著自己的大小（`most`），多一筆就要連 `most` 一起改，diff 看得到。

| 類別 | 誰決定 | 檔案 |
| --- | --- | --- |
| 有量（Measured） | 規模基準 S 級或工作量基準執行過它 | `measured.json`（工具寫） |
| 單列讀取（PointRead） | 在只有 schema 的空資料庫上問 `EXPLAIN QUERY PLAN`，每一步都是整把主鍵或唯一索引的等值；寫入一律不算（計畫不列 INSERT 與 trigger 的工作） | 無，每次重算 |
| 維護（Maintenance） | 整個模組只在升級、匯入匯出、備份還原、永久刪除、修復時執行 | `maintenance.json`（手寫，每個模組一句理由） |
| 帳本（Ledger） | 其餘，寫明哪個公開入口會走到 | `ledger.json` |

**呼叫處的鍵**是檔案、函式、句子形狀的雜湊，沒有行號。搬行、換行、大小寫、註解、別名、`IN` 的個數都不改變它；多一個條件或欄位會。句子中間由函式組出的片段只記函式名稱，片段函式裡面的改動看不到（工作量基準會看到）。SQL 來自參數的函式是 wrapper，呼叫處往外一層；新的 wrapper 要登記在 `wrappers.json`。

**要求**是最外層的一次 store 方法呼叫，不是一個 bench 案例。交易裡同一個快照重複問才擋；交易外每一句各有自己的快照，跨快照的重讀只在 `--sites` 的輸出裡報數。不經 store 方法執行的 SQL 歸給 bench 呼叫的那個函式（名稱帶 `()`），一次量測裡的多次呼叫算同一個要求，所以可能多算。

**在哪裡跑**：掃描與名單在 `tests/storage/call-sites.test.ts`；走到哪些處與重複讀在 `test:work` 與 `test:performance:scale` 的 `--check`（帶 `--case` 時不判）。紅字與處理：

- `query without a scenario or an entry`：先加情境，確定是冷門入口才登記帳本。日常的寫入情境在 `lib/daily-cases.mjs`，在停住的 `performance.now()` 下跑：讀取前追上投影有一段實際時間的額度，時鐘若照走，忙碌的機器會少追一段，走到的呼叫處就不同；它們的資料量小，擋得住多出來的查詢，擋不住隨資料成長的工作，後者要規模基準的案例。
- `asks the same question … again`：把第一次的答案傳下去，不要登記。
- `no … scenario reaches it any more`、`reached by …, not in measured.json`、`lower the …`：照下面更新名單。

```powershell
node packages/storage/bench/call-sites.mjs                    # 四類的數目與問題；--list=ledger 等列出一類
node packages/storage/bench/read-paths.bench.mjs 5000 --work --sites=work-sites.json
node packages/storage/bench/scale.bench.mjs --tier=S --report=scale.json
node packages/storage/bench/call-sites.mjs --update --work=work-sites.json --scale=scale.json
```

`--update` 重寫 `measured.json`，並從帳本與重複清單拿掉不再欠的；它從不往這兩份清單加東西。

## 規模基準（S／M／L）

`pnpm run test:performance` 只在 5,000 筆 Session、2 個專案上量 p90 延遲。後端重新設計（1.8.0，issue #659）另外用 `packages/storage/bench/scale.bench.mjs` 量三種資料量，每種都由同一個產生器（`packages/storage/bench/lib/synthetic-scale.mjs`）以固定亂數種子建出，只有筆數不同：

| 項目 | S | M | L |
| --- | ---: | ---: | ---: |
| 追蹤中的專案 | 10 | 20 | 50 |
| Session（全部／最大專案） | 5,000／1,000 | 20,000／4,000 | 100,000／20,000 |
| 每個 Session 的 changed files／事件 | 20／10 | 20／10 | 20／10 |
| 寬 Session（最大專案最早的一筆，`session.detail` 讀的就是它）的 changed files／事件 | 20／10 | 100／100 | 500／1,000 |
| Knowledge（全部／最大專案） | 1,000／250 | 4,000／1,000 | 20,000／5,000 |
| 知識頁 × 每頁版本 | 100 × 10 | 400 × 50 | 2,000 × 200 |
| 未結項 | 2,500 | 10,000 | 50,000 |
| Session 連結 | 500 | 2,000 | 10,000 |
| Agent 讀取稽核 | 500 | 2,000 | 5,000 |

L 級是約十年使用量的設計目標。專案大小有固定偏斜（最大的專案占 20%，其餘依等比數列分配）；路徑取自固定的合成目錄樹，熱門檔案有數千個 Session、長尾檔案只有一個；每 100 筆 Session 有 1 筆與前一筆同一個 `completed_at`，讓同時間排序的問題會露出來。資料經真實的 `finalizeSession` 寫入一份範本，再以 SQL 複製成目標筆數，最後追完搜尋索引與相關工作索引。L 級資料庫不快取，每次執行重新產生。每個 Session 的檔案數與事件數在三級都一樣，所以另外有一個寬 Session 隨層級變寬：讀取量若隨單一 Session 的事件或檔案成長，會在 S 到 M 或 L 的成長門檻露出來。它用自己的亂數產生器，其餘 Session 不受影響；選最早的一筆，圖譜由新到舊的前幾頁就不受它影響。量測的子行程與 `read-paths --work` 一樣固定 ID 的種子與時鐘，所以同一級每次都是同一份資料，已知違規的上限與 `scale-compare` 才能用基準的容差。

### 怎麼跑

```powershell
pnpm build
pnpm run test:performance:scale -- --tier=S,M          # 本機約 2 分鐘；CI 在每個 PR、整合線（含 claude/backend-redesign-1.8-*）的每次推送與手動執行時跑，其他分支只推送不會跑
pnpm run test:performance:scale -- --tier=S,L          # 本機約 12 分鐘、暫存約 2.3 GiB；整合線每次推送、其他分支在 head commit 標題含 [scale-l] 時於 CI 跑
```

`--report=<路徑>` 寫出 JSON 報告（CI 以 artifact 上傳）；`--case=<子字串>` 只跑符合名稱的案例（CI 的 `scale-m`／`scale-l` 工作不接受：它們欠 `scale-cases.json` 的每個案例，帶 `--case` 會把 236 個判定縮成 13 個還綠，`jobCaseProblems` 在啟動時直接報錯，`scale-bench-triggers.test.ts` 斷言 workflow 的引數集合恰為 `--tier`、`--report`）；`--runs=<N>` 改變每個案例的次數（預設 15，超過 1 秒的案例用 5 次）。

### 門檻

每個案例先暖機一次，再量 median 與 p90；另外在一次不計時的執行中用讀取探針（`packages/storage/src/query/read-probe.ts`）記錄從 SQLite 回到 Node.js 的列數與位元組。以 `LIMIT` 結尾、查詢計畫卻要先把所有符合的列放進暫存 B-tree 排序（`USE TEMP B-TREE FOR ORDER BY`）的頁面讀取，探針會不帶 `LIMIT` 再數一次符合的列，把超出頁面的部分（`sortedRows`）也算進列數，因為 SQLite 為了找出這一頁讀過它們；`COUNT(*) OVER ()` 這類視窗總數也屬此類。外層查詢有一個結果欄正好是 `COUNT(*)` 或 `COUNT(1)` 的讀取（精確總數，或 GROUP BY 每組一列；別名可以不加引號，或用 SQLite 的四種引號），探針把這一欄的值記成 `aggregatedRows`，和列數分開：這個值就是 SQLite 為它讀出並聚合的列數，所以總數雖然只回傳一列，計數的工作仍確定地隨它數的列成長，也不必再執行一次。只有動詞是 `SELECT` 的語句才找計數欄：`INSERT … SELECT` 的 SELECT 與 `RETURNING` 不算，寫入也絕不會為了讀計數而再執行一次。計數欄的名稱和另一個結果欄相同時，物件列只留得下一個值，探針會把同一個讀取以陣列模式再執行一次，按位置讀計數（這份副本由探針擁有，不算探針數不到的工作）；欄位清單有 `*` 或 `t.*`，結果欄數和文字列出的欄數不同時，計數的位置無法對應，探針直接拋出錯誤，要求寫出欄名；讀到的值不是非負整數時也拋出錯誤，不讓列數變成 NaN 後讓每道門檻都通過。探針看不到的計數工作列在下方「探針的盲點」。只排序索引前綴相同列的計畫（`RIGHT PART OF`、`LAST n TERMS OF`）會在 `LIMIT` 停下，不計入；相關子查詢裡的排序（例如每個項目取一筆最新判決的 `ORDER BY … LIMIT 1`）每列外層執行一次，排的是那一項的列，也不計入（1.8.0 versions 第 5 輪起；之前會把整條語句的符合列都算成排序列，版本第 4 輪「升級後單專案 147→414 列」就是這樣高估出來的，實際分頁語句是 652→652 步）。沒有 `LIMIT` 的掃描與探針認不出的聚合只算回傳的列，靠工作成長門檻把關；探針另外依查詢計畫列出沒有索引界定的步驟（`unbounded`：步驟只有在是索引 `SEARCH`，或所在語句以 `LIMIT` 結尾且沒有完整排序的 `SCAN` 時才算有界；其餘的 `SCAN`（走不走索引都一樣），以及 GROUP BY、DISTINCT 或完整 ORDER BY 的暫存 B-tree 都列入；只排序同值列的形式不算），`tests/storage/read-budgets.test.ts` 要求每條預算路徑的這類步驟都列在 `UNBOUNDED_PLAN_ALLOWANCES`（`read-budget.ts`）並附理由，沒有路徑用到的項目也會失敗；目前有 commit 前綴的 Session 排序（以同前綴的 Session 數為界；`sortedRows` 只對列入允許的排序計數，量它的成長）、知識頁版本引用的 Session 依時間排序，以及 Knowledge 信任計數依 ID 分組（每個 ID 的有效回饋由 ID 清單在 `idx_knowledge_feedback_knowledge_occurred_walk` 上 seek，以這些 ID 的回饋數為界）。這項查詢計畫檢查只在讀取預算測試的預算路徑上執行，規模基準不做計畫檢查：規模基準的案例由下列門檻與 VM 步數把關。`--check` 套用下列門檻，失敗的案例會重量一次：

1. **列數與位元組**：有 `READ_BUDGETS` 項目的路徑（`packages/storage/src/query/read-budget.ts`），列數與位元組不得超過「頁面大小 × 常數 ＋ 常數」；合併多個分割區（每個追蹤中的專案，時間軸再乘四個來源）的路徑另加「分割區數 × 常數」（`rowsPerPartition`，惰性合併從每個分割區最多多讀一列）。常數取 S 級實測值的 1.5 倍。預算算的列數是回傳與排序的列，加上路徑上每個 `COUNT(*)` 聚合的列，只扣掉清單的精確總數（`budgetRows`）。顯示精確總數的清單（`sessions.list`、`outstanding.list`、`agentReads.list`，以及第一頁附總數的 `knowledge.search.compact`）在 `READ_BUDGETS` 以 SQL 指定總數那一條語句（`exactTotal`），總數的 `COUNT(*)` 隨符合的列成長，由每筆固定步數判定（見下）；只有剛好一條語句符合、而且只執行一次時才扣掉，沒有符合、兩條符合或總數讀了兩次都不扣，預算因此偏嚴而不會放過。不以數值比對：另一個 `COUNT(*)` 的值剛好等於總數時，也不會被當成總數扣掉。所以頁面多跑一個 O(歷史) 的 `COUNT(*)` 會超出預算（`read-budgets.test.ts` 有這兩個案例）。沒有預算的 `knowledge.list` 與 `knowledgePages.list` 列在測試的 `UNBUDGETED_PATHS`，只由每筆固定步數與成長公式判定。讀取預算測試（`tests/storage/read-budgets.test.ts`）的資料除了主專案，還有四個固定大小的追蹤中專案，`candidates.list (all projects)`、`agentReview.reviewedKnowledge (all projects)` 與 `timeline` 因此量的是跨專案的合併。
2. **工作成長**（1.8.0，#659 起；之前是 p90 毫秒比）：較大一級的語句數不得超過 S 級加 2，VM steps 不得超過 S 級的 1.25 倍加 500（`lib/work-gates.mjs` 的 `GROWTH`）。有界的讀取在兩級執行同樣的語句、走同樣多的索引步數；每列多一次讀取（F3）讓語句數成長，沒有界限的聚合或掃描讓 VM steps 成長。CI 的規模基準固定 Node 26.15.1 並要求 VM steps；在沒有 `StatementSync.stat` 的 Node 上只比語句數並印出「VM steps not checked」。每一級量一次計時與工作（資料庫沒有規劃器統計）；1.8.0 開發期間另有 `ANALYZE` 後的第二輪（報告的 `analyzed` 欄位），開啟時清除統計後刪除，L 級少約 200 秒。
3. **列數成長**：沒有 `READ_BUDGETS` 項目的案例，L（或 M）的列數（回傳與排序的列，也就是頁面本身的工作，不含 `aggregatedRows`）不得超過 S 的 1.2 倍加 10。
   **計數列數成長**（`aggregated`，1.8.0 起）：每個案例（有預算的也算）的 `aggregatedRows`（精確 `COUNT(*)` 聚合的列）同樣不得超過 S 的 1.2 倍加 10。兩種工作各有一道門檻、一個已知違規的鍵與一個上限：登記的 `aggregated` 項目只蓋住計數，上限是它記錄的 `aggregatedRows`；頁面仍由 `rows` 門檻與它的上限把關，所以登記一個總數不會讓同一案例的頁面回歸只被回報。
4. **寫入成本**（#659 Phase 1 D3 起是工作量；之前是 L 級交易 p90 不超過 50 ms）：`finalizeSession` 的寫入交易，從 `BEGIN IMMEDIATE` 到 `COMMIT`，在最大一級寫入的列數（SQLite 的 `total_changes`）與執行的 VM steps（含觸發器）都必須和 S 級完全相同（`lib/work-gates.mjs` 的 `finalizeWorkGrowth`）。公式：列數 `rows(N) = rows(S)`；VM steps `steps(N) = c(輸入) + 0 × depth(N)`。交易讀寫的每個 B-tree 都經一次 seek 或 insert 到達，不論樹多深都是一個 VM step；隨 log(N) 增加的深度只多讀頁面、多寫 WAL frame，不多 VM step，所以任何成長都是掃描。沒有 `StatementSync.stat` 的 Node（26.8 之前）只比列數。bench 檢查每次 finalize 剛好一筆寫入交易，而且同一輸入的每個樣本工作相同（不同就失敗）。報告的 `finalize` 記錄 `rows`、`vmSteps`，以及每個樣本的五段時間（等鎖、交易本體、COMMIT、提交後、整個呼叫）、COMMIT 附加的 WAL frame 數與該次 COMMIT 內是否跑了自動 checkpoint（讀 `-shm` 的 WAL-index header 的 `mxFrame` 與 `nBackfill`）；時間只印出，不判定，所以也不再重量。`scale-compare.mjs` 用工作量基準的容差比較兩份報告同一級的 finalize 工作，不比 p90。
   **輸入**（#659 Phase 1 statfree 任務 C 起）：finalize 的輸入填滿 `finalizeSessionInputSchema` 的每個選填欄位，含 `workSummary`、`git`、`verification`、事件與檔案來源的內層欄位（`lib/finalize-call.mjs` 的 `finalizeInput`）。`tests/storage/finalize-call.test.ts` 逐層走 zod schema，任何一欄沒有值（缺、空字串、空陣列、空物件，或 union 有一種寫法沒用到）就失敗，所以 schema 加欄位時輸入要跟上。輸入引用的列，也就是連結的上一個與相關 Session、要完成、取代與延續的未結項、套用與牴觸的 Knowledge，以及放在沒有 Session 改過的檔案上、會被這次改動列入待複查的 Knowledge，都在該次呼叫之前以 store API 用同一個形狀寫入（`prepareFinalizeReferences`）。待複查的 Knowledge 寫入後只把 `created_at` 改成 `KNOWLEDGE_IN_DOUBT_CREATED_AT`（`lib/synthetic-scale.mjs` 的 `backdateKnowledgeCreation`，早於每個合成專案最舊的 Session，也就是樣板 Session 的 `TEMPLATE_COMPLETED_AT`），和真實檔案一樣是改動之前很久寫的；read-paths 的 `finalizeSession (changed files, Knowledge review)` 用同一個函式。兩個時間各管一件事：複查往回走的起點是 `max(created_at, 最後確認時間)`，所以 `created_at` 早於最舊的 Session 時，往回走的語句讀專案的全部 Session，它在 S、M、L 的成長才量得到；`updated_at` 保留寫入時間，決定這筆 Knowledge 在 `findKnowledgeToReview` 依 `updated_at` 讀的最新 2,000 筆窗口內（真實檔案裡最近改過、還沒確認的 Knowledge 也在窗口內）。兩個都改舊時，L 級的大專案有 5,000 筆 Knowledge，它落到窗口外，提醒是空的。之前剛寫入的 Knowledge 讓往回走只碰到 bench 剛寫的 2 個 Session，成長看不到（statfree 第二輪紅隊 M-1）。bench 每一級都檢查這個資料狀態（`reviewDataState`）：這筆 Knowledge 的 `created_at` 早於大專案最舊 Session 的 `completed_at`，而且量測的呼叫列出了它（所以它在窗口內，往回走也為它執行了）；不成立就失敗。`finalize-call.test.ts` 測這兩項，並各用一個錯誤狀態（`created_at` 等於寫入時間、回傳沒有列出它）確認檢查會失敗。每個樣本因此做同樣的交易工作，也不受 `--runs` 影響。合成資料裡已完成的未結項另有一筆「由後一個 Session 從待辦改成完成」的轉換，和真實檔案一樣。這讓部分索引 `idx_outstanding_item_events_actor` 有內容：一段範圍掃描若剛好走到索引的最後一個鍵，`Next` 直接結束，比後面還有鍵時少 1 個 VM step。只有 bench 自己的轉換時，這 1 步取決於新 Session 的 UUID 排在哪裡。
   **整個呼叫**（同上起）：從進入 `finalizeSession` 到回傳，含提交後的提醒，依語句拆成規模案例，依執行它的呼叫處（`lib/call-sites.mjs` 的鍵，見「每一句查詢都有情境」）歸類；探針按文字計數，所以同一句文字若有別處也執行，就算進其餘（`splitCall`）。會隨資料成長的語句各自一個案例 `finalizeSession (call): <名稱>`，清單在 `CALL_STATEMENTS`，每條在 `scale-known-violations.json` 有自己的 growth 項目（列數成長的另有 rows 項目），帶階段、`#659` 與 M、L 上限。交易外的其餘語句合成 `finalizeSession (call)`，不登記，必須通過一般的工作成長與列數成長門檻。交易不算在任何一個呼叫案例裡：探針在 `BEGIN IMMEDIATE` 與 `COMMIT` 各記一份逐語句的累計，兩者的差就是交易的工作，整個呼叫減去它才拆成案例（`statementsSince`，每條語句每個計數一次減法）。交易已由寫入門檻在各級精確比對；留在案例裡時，它的定額（約 10,255 步）在成長規則的 1.25 倍裡會讓其餘語句多長約 3,200 步也看不出來（statfree 第二輪紅隊 L-1：在提交後加一條走過專案全部知識頁的語句，S、M 都通過）。`finalize-call.test.ts` 用同一組數字確認：交易外 800 → 2,800 步會失敗，含交易的 10,800 → 12,800 步會通過。清單裡的語句這次沒有執行（SQL 改寫或讀取移除）時 bench 失敗，要求更新清單；登記的語句不再成長時走一般的過期檢查。整個呼叫的工作每個樣本不同（每次 finalize 都多一個位置之後的 Session），所以固定取暖機後的第 1 個樣本（`CALL_SAMPLE`），與 `--runs` 無關。這次呼叫的回傳必須四個提醒都有內容（`knowledgePageMaintenanceHint`、`relatedOutstandingItems`、`continuedOutstandingItems`、`knowledgeToReview`）：探針只看得到這次同步呼叫內的語句，把提醒移到回傳之後（延後執行、worker）時會少欄位，由這項檢查擋下。每次 finalize 多一條固定成本的語句由 `test:work` 的三個 finalize 案例（N=5000，語句數精確）擋，這裡不重複。補登（帶 `completedAt`）不跑 `unreportedKnowledge`，bench 也沒有連線脈絡，所以這段不在量測內。
   **提交後成長的語句**（2026-12-09，本機 Node 26.14.0，S／M／L）：見下表；未結項的兩條（`relatedOutstanding`）現在由每筆固定步數判定（見下）。原本另有三條知識頁的語句（每頁讀一次審查後收到的 Session、讀最早位置之後的 Session、讀專案的知識頁），已不存在：每頁的狀態在寫入時存好（`knowledge_page_state`），提醒只讀那些列。還有兩條 Knowledge 複查的語句：讀專案帶 appliesTo 的 Knowledge，以及從最新的 Session 往回走到它最後確認的時間。這兩條已不存在：每筆 Knowledge 最近一次改動在寫入時存好（`knowledge_waiting`），提示只讀因這個 Session 才可能過時的列，直接點名的湊滿 3 筆就停，成本不隨確認之後的 Session 數成長。寫入這一側是另外兩條：路徑投影先找出涵蓋這次改動檔案的 Knowledge，再把這個 Session 記成它們最近一次的改動，成本是相符的筆數。

   | 案例 | S | M | L | 階段 |
   |---|---|---|---|---|
   | `finalizeSession (call)`（其餘，交易以外，不登記） | 14／15／476 | 14／15／536 | 14／15／716 | — |
   | related pending items | 1／404／25,957 | 1／1,604／102,757 | 1／8,004／360,275 | 3 |
   | related pending items' Session files | 1／404／4,860 | 1／1,604／19,260 | 1／2,000／24,012 | 3 |
   | Knowledge that covers the changed files | 1／124／5,012 | 1／490／15,260 | 1／2,451／70,218 | 3 |
   | latest change of that Knowledge | 1／0／6,877 | 1／0／27,727 | 1／0／139,639 | 3 |

   最後兩列是 `knowledge_waiting` 的寫入成本（Node 26.15.1）：涵蓋改動檔案的規則在 S、M、L 是 124、490、2,451 筆，每筆約 40 與 56 步。加上這兩條之後，「其餘」在 S 與 M 是 132／117／6,085 與 132／127／6,485。

   格式是語句數／列數／VM steps，取第 1 個樣本。交易在三級都是 82 列、10,255 VM steps（另有 57 條語句、回傳 18 列）；「其餘」從 L batch 1 起不含交易（`statementsSince`），之前的 71／33／10,731、10,791、10,971 是含交易的數字，減去交易正好是上面這一列（L 由此推得，CI 的 L 級量測核對）。
   **量測（2026-12-08，本機 Node 26.14.0，S 與 M 各 8 個樣本）**：改前 S 10,851、M 33,381 VM steps（M 約 3.1 倍，列數都是 29）。成長來自 `notNeededByActorSession`：它找本 Session 自己做過的未結項轉換，`outstanding_item_events.actor_session_id` 沒有索引，交易內掃整張表。migration 63 加上部分索引 `idx_outstanding_item_events_actor`（只含 Agent 從 `pending` 移出的轉換，`NAMED_READ_INDEXES` 指名），兩條讀取改由它驅動後，S 與 M 都是 3,307 VM steps、29 列，WAL frame 31–48，交易 p90 5.23／6.67 ms。同一輪的「提交後」時間 S 約 45 ms、M 約 500 ms，不在交易內，也不在這道門檻內。同一次修改的 migration 63 也刪掉 `sessions` 的兩個前綴索引（`tests/storage/index-prefix-redundancy.test.ts`）：Session 的 INSERT 由 904 降到 890 VM steps（每個索引一次插入約 7 步），每筆 finalize 的 WAL frame 在相同樣本上都少 2 個（S 平均 38.9 → 36.9，M 39.3 → 36.9；頁面 4,096 位元組，每個 frame 4,120 位元組，每次少 8,240 位元組），寫入列數不變（索引項目不算 `total_changes`）。
   **慢尾定性（2026-12-08，結論 c，門檻不變）**：CI 上 L 級交易 p90 偶爾到 102／118 ms（run 47347843155，`874961ee`），中位數仍約 9 ms。Scale bench 歷來約 120 次 L 執行中，L 超過 50 ms 的有 2 次（另一次 81.7 ms），S 級（中位數約 3 ms）也有 5 次（63–184 ms），其中一次在 Phase 1 剛開始的 `40fec88a`。本機 Node 26.14.0 上，base（`2fb14061`，本節 CI 基準）與 head（`1e44fa33`）的 L 級配對量測各 2 輪、順序交替、每輪 40 次：沒有任何樣本超過 19 ms，自動 checkpoint 在 COMMIT 內只多 2–4 ms；而且 S 級（含讀取案例）的 15 個計時樣本從 WAL frame 90 寫到 709，L 級第一次 checkpoint 落在第 19（head）或第 28（base）個樣本，計時窗內都沒有 checkpoint，所以 checkpoint 不是慢尾的原因。同一台機器上另開一個持續寫大檔並 fsync 的行程時，S 級 COMMIT 的 p90 從約 1 ms 變成 104–304 ms，最慢 1.2 s，交易本體不變，中位數幾乎不動，與 CI 上的形狀相同：慢尾是 COMMIT 的 fsync 卡在執行器的磁碟競爭，不是 finalize 的工作量。工作量方面，head 比 base 每次多寫 1 列（戳記觸發器）、VM 步數多 1.1 %（151,723 → 153,472）、WAL 位元組多約 29 %（`sessions` 由 8 個索引增為 14 個），交易中位數約 1.3 倍（6.3–7.1 → 8.4–9.0 ms）。原因明確，也不是慢尾的來源。50 ms 門檻與失敗後重量一次的規則都不變；改成配對比值需要另開議題。（兩條規則後來都由上面的工作量門檻取代。）提交後的提示掃描在 L 級每次約 8–10 秒（base 與 head 相同），不在這個門檻內，留給階段 3 的 `page_freshness`。
5. **已知違規**：`packages/storage/bench/scale-known-violations.json` 列出今天就會違反某個門檻的案例，每項帶階段（`excuse` 序列）與 issue。名單內的案例只回報、不失敗；不在名單內的案例違反門檻會失敗；名單內的案例已經通過該門檻時也會失敗，要求同一個提交在該項每個層級的記錄結尾追加墓碑事件（`retired: true`，見「調整基準」），不是把它從檔案刪掉。列數、計數列數、預算與工作成長門檻都是確定的，一次通過就算過期；成長項目也不因同一案例還有列數或計數列數項目而略過過期檢查（countwork 串流原本在計時成長門檻上加的這個略過，整合時隨確定的工作成長門檻移除，所以沒有需要界定的略過範圍）；寫入門檻（#659 Phase 1 D3 起）也是工作量，同樣一次通過就算過期。名單的 `excuse` 帶 `onlyAt: "L"` 的項目只在 L 級檢查是否過期（M 級不判它過期）。改成工作成長時新露出的案例（Session 列表三種、`agentReads.list`、`knowledge.list`、`candidates.context`、`timeline (year)`）已列入名單，階段 3。名單目前沒有還有效的項目，都改由每筆固定步數判定（見下）。最後一項是 `session.detail` 的預算：預算是給隨資料庫變長的清單用的，這裡變長的是這筆工作自己的事件與檔案，所以事件列數等於它的事件數、位元組不超過這些事件存的內容，工作本身那一列不超過每個檔案 92 位元組加 600，其餘（每一級都是 12 列）仍在 `READ_BUDGETS` 之內。資料庫多大不在任何一條式子裡，多讀別筆工作的列就會失敗。名單內的成長、列數與預算項目仍有上限：`at[層級]` 記錄該案例在 M 與 L 的工作，只記它的門檻比對的量值（成長：語句數與 VM steps；列數：列數；計數列數：`aggregatedRows`；預算：列數與位元組；預算的計數由計數列數門檻與它的上限約束），同一級的執行超出基準容差就失敗（`lib/work-gates.mjs` 的 `knownCeilingProblems`），所以名單內的案例不能再多成長一倍而仍判為 `known`。上限用 `node packages/storage/bench/scale-compare.mjs --record-ceilings <報告>` 寫入：容差內的變動不寫，超出容差的提高或降低都要 `--reason` 與 `--issue`，追加成該項該層級的事件；CI 用與工作量基準相同的歷史檢查比對上限，手改上限而不是追加事件就失敗（R2）（見「讀取工作量」的「調整基準」）。每項的 `phase`（`excuse` 序列的 B）若早於目前階段（`lib/work-gates.mjs` 的 `CURRENT_PHASE`，目前是 4）就失敗，結束一個階段的提交要調高它；`phase` 必須是不超過 `LAST_PHASE`（5，重新設計的最後一個階段）的整數，否則那個事件無效（惰性），這一項沒有階段而失敗：寫了更大的階段，這一項永遠不會到期。
6. **衍生資料的大小**（`lib/derived-storage.mjs`，登記在 `packages/storage/bench/scale-derived-storage.json`）：衍生資料不可以再存一份別處已有的內容。冷建完成後、任何讀取之前，每張衍生表（`DERIVED_TABLES` 與全文索引底下的表）的欄位與索引欄位要和登記的完全相同，多一欄、多一個索引或少一張表都失敗；每棵 B-tree 的位元組要等於該級登記的實測值，沒有容許差：時鐘與隨機來源固定時，S 與 M 各冷建 5 次，每棵 B-tree 每次都相同（變動 0 位元組，2026-12-27，Node 26.15.1）。換引擎時和每筆固定步數一起重登記。改了衍生表的結構時，把報告裡 `results.<級>.derived` 的值登記回去，並在提交說明寫明多存了什麼、為什麼不能從別處算出來。欄位與索引名單另由 `tests/storage/derived-storage.test.ts` 在空資料庫上檢查，不必等規模檢查。

#### 每筆固定步數

上面的成長公式假設答案的大小固定。有些讀取的答案就是一個總數（一個字詞有多少筆符合、一段期間改過多少檔案），資料變多，要數的東西就變多，1.25 倍的公式不可能成立，也不該放寬到成立。這些讀取改判「每一筆答案花多少步」（`lib/answer-costs.mjs`，係數在 `packages/storage/bench/scale-answer-costs.json`）。Aᵢ 是答案由幾筆第 i 種東西組成，κᵢ 是每一筆的步數，c 是固定步數：

```text
步數：| 步數 − (Σ κᵢ × Aᵢ + c) | ≤ 50                                      （帳本容差 vmSteps 的固定部分，上下都管，不隨答案變大）
列數：讀到的列 = Σ Aᵢ，聚合的列 = Σ Aⱼ                                     （`counted` 標出的那幾種，完全相等）
次數：語句執行 1 次，或 `executions` 指名的那個 A                            （只有全部 A 都是 0 時可以不執行）
位元組：讀到的位元組 ≤ Σ βᵢ × Aᵢ + d                                      （只有寫了 `bytes` 的語句；這是上限，不是等式。d 是 `fixedBytes`，沒寫就是 0）
```

- **只套用在登記的語句**。`match` 的片段要剛好符合一條語句，符合兩條就報錯。同一案例的其他語句照原本的成長公式判（報告的 `answerRests`），1.25、500、1.2、10 不變。
- **一個數量要離開成長公式，同一個數量必須已被等式釘在事實上**（`withoutAnswer`）。語句數與步數由上面的次數與步數兩式釘住；列數與聚合列數只扣有 `counted` 的語句，沒有等式的列留在其餘部分，照 1.2 × S + 10 判。預算門檻（`budget`）同理：扣掉有 `counted` 的列與有 `bytes` 上限的位元組，其餘照 `READ_BUDGETS` 判。目前只有 `knowledge.history` 用到：它要比對上次確認後改過的每個路徑，那些列由等式釘住，頁面本身仍在預算內。
- **κᵢ 與 c 都是整數**。VM 步數是整數，每個迴圈每轉一圈跑固定幾個指令，所以係數出現小數就是少列了一種東西，被平均掉了。產品查詢改變而配不出整數式時，用 `EXPLAIN` 找出少列的是什麼，不要改用平均值，也不要放寬容差。
- **量到的形狀要能決定每一個係數**（`answerCostProblems`，每一級各判一次）：語句有執行的那些形狀裡，不同的事實組合要比係數多，而且事實矩陣（加上固定的那一欄）要滿秩。兩種東西永遠一起變多時，步數可以在它們之間任意分配，這時檢查失敗，要補一種把它們分開的形狀。某一級的每個形狀都沒有要數的東西時（例如 S 級的專案小到不必計數），那一級沒有係數要決定，由有東西的那幾級決定。
- **A 從事實表算**（`lib/answer-facts.mjs`：`sessions`、`knowledge`、`knowledge_feedback`、`outstanding_items`、`session_links`、`evidence` 與 `changed_files_json`），不讀被量的投影表或全文索引，所以讀錯的查詢不能連帶改掉判它的數字。讀取自己回報的數字（`answered`）也要和 A 相等。唯一的例外是 `attention` 那一頁列出的項目數，它取自答案本身：一頁最多列固定幾項，所以只可能比頁大小少。
- **每個讀取量好幾種形狀**（`lib/answer-shapes.mjs`；各組讀取的事實與形狀在 `lib/answers/`）：規模案例本身、其他大小、A 不到可選範圍 1% 的，以及 A = 0 的。多掃整個專案的查詢在 A 很小時一定超出容差。合成資料沒有的情況由對照專案補上（`lib/answer-controls.mjs`）：作廢的 Session 與 Evidence、封存的 Knowledge、失敗的 Session、改動超過 20 個檔案的 Session、同一個檔案的兩種寫法、有 3 筆回饋（其中一筆反駁）的 Knowledge、只有一筆已撤回回饋的 Knowledge，以及只和被查的檔案同名、不適用的規則。它們在其他量測都結束後才寫入。讀全部專案的案例沒有參數可換，改變的是哪些專案受追蹤：量完其他形狀後，一步一步把專案改成不追蹤，每一步量一次（`storeStates`）。
- **寫入後的查詢也用同一套**：`finalizeSession (call): …` 的四條語句各是一個案例，規模案例取寫入門檻固定的那一次呼叫（`CALL_SAMPLE`），其他形狀是在別的專案各寫一次。事實在那次呼叫返回時立刻計算。
- **一筆超過 4 步或固定超過 100 步的語句**，`reason` 要寫出多的步數花在哪裡（例如待處理項目要核對來源 Session 是否作廢）。
- **同一種東西最多的時候**：另外三個對照專案。一個在同一週放 500 個 Session，全部有同一個字詞、同一個檔案（兩種寫法各半）與少數幾段相同的原始內容；另一個有 20 個 Session，各帶一份上限 200,000 字元的交接內容，每一節都符合；第三個在一週內放 20,000 個都有同一個字詞的 Session，只給 `sessions.list (query)` 用：第一頁讀的是頁大小加上最後一週內的符合筆數，這是最貴的一頁。第一個是 `sessions.list (query)`、`fileHistory (hot file)`、`graph (path search)` 的一種形狀，以及案例 `recall (same text)`；第二個是案例 `recall (largest documents)`。這兩個案例的資料在每一級都相同，所以成長公式判的是「和資料庫其他部分的大小無關」，每筆固定步數判的是「隨份數線性成長」與「每份文件只讀符合的那一欄一次」。兩個案例都只查一個字詞；`recall` 只在字詞有兩個以上時才計算索引的段數與每個字詞的符合數，所以這兩個案例的計數列數也是 0。
- **式子和實測之間還剩的差**都有上限，不隨資料變大：答案是空的時少 4 步（沒有任何一組要輸出），檔案歷史的兩條語句少 18 步以內；檔案同時有改動多檔的 Session 時多 11 步（路徑搜尋要合併兩份清單）；專案沒有連結時少 13 步（不建立專案 ID 的清單），沒有檔案時多 1 步；讀到索引最後一個鍵時少 1 步。有兩次確認與一次反駁的 Knowledge 多 39 步，作廢 Session 的反駁算成一般反駁，少 15 步以內；這兩種 Knowledge 在量測的資料裡各只有一條，資料裡有更多條時要列成一種東西。它們留在固定的 50 步裡，不列成一種東西。
- **recall 的字詞**：A 只數標題、摘要與 Knowledge 內容。量測用的字詞不可出現在索引的其他欄位（例如只在 `workSummary` 的「pending」），否則會誤紅。
- **檔案的規則**：合成資料的每條規則只有一個 `appliesTo` 項目（一個路徑，或一個資料夾的全部）。多個項目同時命中一個路徑的規則沒有量過，式子不涵蓋。
- **綁定引擎**：檔案開頭的 `(measuredWith)` 記錄這些步數是用哪一版 Node 與 SQLite 量的，寫法與判定（`engineProblem`）和工作量基準相同。版本不合時，`--check` 在產生資料之前就失敗並說明；不帶 `--check` 的執行照樣量測並列出差異，供重數時使用。**換引擎的提交只准重數數值**（`steps` 與 `fixedSteps`）並在 `(measuredWith)` 追加一筆事件；東西的種類、等式（`counted`）、執行次數（`executions`）與理由都不變。新引擎配不出整數式時，先在不換引擎的提交裡查清楚。

- **讀取預算測試用同一份登記**（`tests/storage/read-budgets.test.ts`、`tests/helpers/read-budget-answers.ts`）：每條路徑在 40 與 400 筆歷史各量一次。有式子的語句在兩個大小都要符合式子，扣掉它們之後，其餘的語句數、步數照原本的成長公式（1.25 倍、500 步、次數 +2），整體判一次，也逐條語句各判一次（步數多的讀取，整體的餘裕會蓋住其中一條語句的整段掃描）；列數最多多 2 列。沒有「列出來就放行」的名單。讀取條件和規模案例是同一條語句時共用案例的式子；不同時用 `read budget: <路徑名>` 自己的一項（目前是 `agentReads.list`、`knowledge.list` 與 `knowledge.history`），係數由 40、100、400 筆歷史乘上每頁 5、10、20 筆的形狀決定，同樣要通過 `answerCostProblems`。這幾項只涵蓋由人確認過的 Knowledge；資料裡出現其他回饋時測試直接報錯，不會拿不適用的式子去判。引擎和 `(measuredWith)` 不同時只略過式子的步數並印出警告，列數與次數照判；Node 24 沒有步數，也是如此。每條路徑都有錯版：式子的語句多跑一次、多一列、每筆多一步，以及其餘部分隨歷史多做事，都必須失敗。

**這道檢查看不到的工作**：一、全文索引（FTS5）內部：讀符合清單、解壓縮、計算 `bm25` 都在一個虛擬表指令裡，不算 VM 步數，字詞越常見、索引越大，這部分越多，而登記的步數看不出來。二、程式在記憶體裡的運算：排序、合併、去重、比對路徑樣式都在 JavaScript 裡，只由案例的時間中位數間接看到，沒有門檻。所以登記的步數只說明 SQLite 執行了多少指令，不等於整個讀取的成本。

**和已知違規的關係**：某道門檻還登記在 `scale-known-violations.json` 時，`evaluateScale` 看到的是完整的工作量，記錄的上限照樣有效。登記追加墓碑後，登記的語句自動從那道門檻扣掉，只剩其餘部分套用成長公式（`casesWithoutAnswers`）。兩種情況下每筆固定步數都會判，不符就失敗；報告的 `answerVerdicts` 列出每個形狀用的式子、算出來和量到的步數。

每個案例每條門檻的判定與所依規則寫在 JSON 報告的 `verdicts`（`pass`、`fail`、`known` 列在名單內、`not-applied`、`exempt`），結尾印出各判定的數量。列數成長公式不套用在有 `READ_BUDGETS` 的案例（由預算門檻判定）；公式在這種案例上不成立時判為 `exempt`，列在報告的 `exempted` 並印出 `exempt by budget:`，不算通過。名單裡的列數違規因為案例加了預算而不再出現時，失敗訊息寫的是「被預算豁免，不是修好」，`scale-compare` 也把它列成 `exempted, not fixed`，與真正通過規則的 `fixed` 分開計數。工作成長門檻與工作量基準沒有預算豁免；基準唯一的例外是 `pending`。

**探針的盲點**（1.8.0）：探針認得計數的方式是 SQL 文字：把註解、引號內文字與括號內文字遮成空白，只看外層查詢的結果欄。這是刻意保持很小的啟發式，不會擴充成 SQL parser。下列計數工作它看不到，只算回傳的列：

- 計數包在運算式裡：`COUNT(*) + 0`、`COUNT(*) > 0`、`CASE WHEN COUNT(*) …`、`COUNT(*) FILTER (WHERE …)`。
- 不在外層查詢的計數：子查詢（`SELECT n FROM (SELECT COUNT(*) …)`）、複合查詢的各段，以及純量子查詢。產品程式碼裡有 6 處純量子查詢計數：`report-service.ts` 1 處、`agent-review-service.ts` 2 處、`outstanding-cleanup-service.ts` 2 處、`metadata-backfill-service.ts` 1 處。
- 其他聚合的輸入：`COUNT(x)`、`COUNT(DISTINCT x)`、`SUM`、`MAX` 等。
- 用 `.get()` 讀 GROUP BY 計數時只看到第一組；HAVING 濾掉的組也算不到。
- `WHERE` 或 JOIN 濾掉的列：SQLite 讀過，但不在計數裡。例如條件在沒有索引的欄上，計數是 1，實際掃了整張表。查詢計畫檢查會列出這種 `SCAN`，但它只在讀取預算測試的預算路徑上執行；規模基準不做計畫檢查，那裡由 VM 步數看見（見下段）。
- 沒有排序的視窗總數。

確切的量測是 SQLite 的 VM 步數：Node 26 的 `StatementSync` 有 `stat()` 與 `resetStats()`，`withReadProbe` 在有它的 Node 上逐條語句讀 `stat("vmStep")`（`vmStepsAvailable()`），上面每一種工作都會反映在步數裡。Node 24 沒有：v24.24.0 的 `StatementSync` 只有 `iterate`、`all`、`get`、`run`、`columns`、`set*` 與 `close`。產品最低版本是 24.24.0，不為探針升到 Node 26。CI 的規模基準與 `test:work` 固定在 Node 26.15.1 並要求 VM 步數，所以上面的盲點在那裡由工作成長門檻與已知違規上限的 VM 步數看見；在 Node 24 上執行的探針（storage 測試的最低版本腿、本機用 Node 24 跑的規模基準）沒有 VM 步數，這些盲點接受，不另外補。SQL 文字的計數辨識仍保留：`aggregatedRows` 是與 Node 版本無關的確定列數，有自己的門檻與上限，Node 24 上也成立。

「範圍＋深頁游標」（#659 查詢契約第 1 點）：列數、位元組與查詢計畫都看不出同一欄位的範圍上界與 cursor 並列時的退化，只有 VM 步數看得出來。`tests/storage/key-range-bounds.test.ts` 檢查 Sessions 清單（全專案與專案範圍）與時間軸每個來源在深頁時：排序欄位的上界只有一個、沒有綁定已被 cursor 蘊含的範圍結束、計畫的索引範圍含 `(completed_at,walk_seq)<(?,?)`；並以頁大小 1、4、7、37、200 走完範圍在歷史中間的清單，與頁碼讀取或單一大頁逐列相同。`tests/storage/keyset.test.ts` 以隨機範圍與 cursor（含範圍外的偽造值）比對 `keyBoundsSql` 與分開寫的條件選出的列；並檢查不符欄位種類的界線值（非 ASCII 文字，例如 U+FFFF 對 U+1F600、數字與文字交錯、非標準時刻、非整數）一律被拒絕，同一種類內 SQLite 與 JavaScript 的順序一致；帶範圍 A 取得的 cursor 在範圍 B 被拒絕。`key-range-bounds.test.ts` 另對 4 個單欄 walk 清單比對純量 cursor 條件與修改前一個值的 row value 寫法的 `EXPLAIN QUERY PLAN`。VM 步數的回歸斷言與 `READ_BUDGETS`、scale 的「範圍＋深頁」案例，在 `withReadProbe` 有 Node 26 的 `vmStep` 之後加入。

既有的 `test:performance` 門檻與上限沒有改動。

`knowledgePage.versions`（1.8.0 起，Gate A3／A4）在每一級都以 `READ_BUDGETS["knowledgePage.versions"]` 判定，不再套用第 3 條的列數成長公式；它的探針呼叫與資料（S、M、L 每頁 10、50、200 版）都沒有改。`tests/storage/knowledge-page-versions.test.ts` 另外證明工作量不躲在回傳列數後面：專案有 40 與 400 筆 Session 時執行次數與列數相同、沒有語句讀 `sessions`；12 與 200 版、`limit` 10 時清單語句都回 11 列；每版 7,900 字時仍在預算內；清單與上一版的 seek 以 `INDEXED BY idx_knowledge_page_versions_list` 指定索引。`tests/storage/knowledge-page-version-plans.test.ts` 驗證第一頁、續頁與上一版 seek 的計畫都是 `SEARCH v USING COVERING INDEX idx_knowledge_page_versions_list`、沒有暫存 B-tree，語句文字不含 `sections_json`。同一檔在 Linux 另以子程序開冷的唯讀連線（`mmap_size = 0`），用 `/proc/self/io` 的 `rchar` 量第一頁讀到的檔案位元組：長頁 200 版、每版 24,000 字時，覆蓋索引與強制走 `(page_id, version)` 索引的差距（1.8.0 開發期間實測 12,391 B 對 1,269,867 B）；門檻是前者小於 64 KiB、後者大於 512 KiB。VM 步數看不出這個差異（521 對 573 步），所以位元組另外量。讀取指定的索引都列在 `NAMED_READ_INDEXES`，只能經 `throughIndex` 寫進 SQL；清單也收表的主鍵與 `UNIQUE` 約束索引（`origin: "pk"`，例如 `sqlite_autoindex_knowledge_1`；`origin: "u"`，例如 `sqlite_autoindex_attention_preferences_2`），開檔時以 `pragma_index_list` 確認它的 origin。`tests/storage/session-list-plans.test.ts` 掃所有產品原始碼（每個 `packages/*/src` 與 `apps/*/src`，含 `.vue`、`.mjs`），要求 `database-schema.ts` 以外沒有符合 `/\bINDEXED\s+BY\b/i` 的文字（大小寫、多個空白、換行都算），清單每個名稱都以字串字面值出現在某處（名稱可以先放進變數再交給 `throughIndex`）；新建與從 schema 46 升級的資料庫都有清單上的定義與主鍵 origin，並逐一手動刪除每個建立的索引後重開，確認它以目前的定義補回，而且指定它的讀取確實準備了指名它的語句並正常回應（部分索引的條件若寫成綁定參數，準備時就丟 `no query solution`；壓成一個 migration 後仍須建立它）。字串拼接躲得過原始碼掃描，所以 storage、server、MCP 的測試設定另載入 `tests/helpers/named-index-guard.ts`：它包住 `DatabaseSync.prototype.prepare`，產品程式碼（呼叫端的堆疊在 `packages/*/src` 或 `apps/*/src`）準備的語句只要指定清單外的索引，就丟錯並讓該測試失敗；測試自己準備的 SQL 不受限。`tests/storage/read-budgets.test.ts` 的「Agent-reviewed Knowledge first pages」讀單專案與跨專案第一頁，各在 400 與 1,200 筆 Session。Node 26 上以 VM 步數判定：去掉精確總數後，第一頁的步數在兩種大小必須相同（實測單專案 1,027 步、跨專案 1,252 步）；精確總數（`COUNT(*)`）讀專案中每筆 applied 且未推翻的判定，每筆不得超過 45 步（`COUNT_STEPS_PER_APPLIED_DECISION`；實測 37.0–37.4 步，單專案 133 筆 4,935 步、400 筆 14,814 步）。沒有 VM 步數計數器的 Node 改查每條語句的計畫：除了 ID 清單（`json_each`）、專案表與單列的修訂表，不得出現 `SCAN`；`knowledge` 只能以主鍵 seek；不得有 `ORDER BY` 或 `DISTINCT` 的暫存 B-tree。只量列數不夠：版本第 4 輪的列數測試在每表 1 列的統計下通過，但第一頁的 count 是二次方成長（110,673→973,616 步）。scale bench 的 `knowledgePage.versionCount` 量刪除確認的版本數（S、M、L 每頁 10、50、200 版）：它只回一列，列數門檻看不到它走過的版本，成長由時間門檻與 VM 步數呈現。這個 case 的 rows 已知違規離開清單是因為它改以 budget 判定，不是列數公式成立（L 的 56 列大於公式的 28）；證明工作量不再隨歷史成長的是三組獨立數字：50 項時 M 55 列、L 56 列；與 Session 數無關（L 由 19,659 列降到 56 列，40 與 400 筆 Session 的執行次數與列數相同）；清單語句的 VM 步數在 M、L 相同（`limit` 10 第一頁 121 步、續頁 181 步）。同一檔的「VM steps」測試在 Node 26.8 以上用 `StatementSync` 的 `stat("vmStep")` 量清單語句：第一頁在 12 與 200 版、續頁在游標靠近最新與最舊時，較大者不得多於較小者加一列的步數（一列的步數由 `limit` 10 與 9 相減量得）；較舊的 Node 沒有這個計數器，測試以「VM steps unavailable」略過，CI 的 `Storage (Node 26)` job 會執行它。清單不再讀版本總數：`COUNT(*)` 隨該頁版本數成長（每版約 3 步），只有刪除確認需要，改由 `GET /api/knowledge-pages/:id/version-count` 在確認前另外讀，清單的判定因此不需要例外。這個計數本身（`knowledgePage.versionCount`）在整合線的 VM 步數成長門檻下是 S 93 步、L 663 步，超過 1.25 倍加 500，所以由每筆固定步數判定：3 × 版本數 + 12 步（`scale-answer-costs.json`）；`knowledgePage.versions` 預算的 `rowsFixed` 由 9 降為 8（實測 15 列、1,368／1,379 bytes）。單版讀取另有 `READ_BUDGETS["knowledgePage.version"]`，項目數是該版引用的 Session。

**已知限制（階段 3 沒有做，仍是現況）：已審核 Knowledge 的清單與總數隨被取代的判定成長。** 成本模型：一頁的成本是頁大小加上該頁時間範圍內被取代的判定數（每個專案各算；分頁語句沿 `idx_agent_review_items_project_kind_decided` 走，略過不是該項目有效判定的列）；第一頁的精確總數是專案中 applied 且未推翻的判定數，被取代的也算（讀部分索引 `idx_agent_review_items_effective`，再由有效判定的 seek 剔除）。`read-budgets.test.ts` 的「a fixed result and a growing superseded history」固定 133 筆有效判定、每頁 20 筆，只加入被取代的判定，每筆都有自己的 request（`(request_id, item_kind, item_id)` 是唯一鍵），位置分三種：首頁範圍內、續頁範圍內、比所有有效判定都舊，各 1,000 與 4,000 筆。Node 26.14.0 實測每筆被取代的判定：首頁語句 40 步（1,070→41,070→161,070）、續頁語句 44 步（1,172→45,172→177,172，多出的是 keyset 比較）、總數 36 步（4,934→40,934→148,934，與位置無關）；比所有有效判定都舊的歷史不改變兩頁的步數。測試斷言：兩頁的 ID 與 total 與基準相同；頁面步數 ≤ 基準 + 60 × 該頁範圍內被取代筆數（`PAGE_STEPS_PER_SUPERSEDED_DECISION`：同一批語句與檔案在 SQLite 3.49.2 與 3.50.4 是首頁 42、續頁 46 步，比 3.54.1 多 2 步，上界留出 SQLite 版本的差距；二次方由下面的斜率斷言抓）；總數步數 ≤ 45 × applied 且未推翻的筆數 + 每專案 50；1,000 與 4,000 筆的每筆步數相差不超過 5 %。這把限制釘成一個量得到的斜率，變成二次方（第四輪發生過）就會紅。計畫形狀本身是合法的索引走訪，所以不登記在 `UNBOUNDED_PLAN_ALLOWANCES`，由這個步數測試守門。要移除時，讓清單與總數共用以項目為鍵的來源，驗收是固定有效結果、放大被取代或被推翻的歷史時，頁面與總數的 VM 步數不變；只加計數器會修好總數，但留下頁面的略過成本。

`scale.bench.mjs` 結束時也把完整 JSON 報告印在 stdout，前後以 `=====BEGIN SCALE REPORT JSON=====` 與 `=====END SCALE REPORT JSON=====` 標記，所以不能下載 artifact 時仍可從工作記錄取得。`parseReport` 只有在完全沒有標記時才退回舊記錄的表格；有開頭沒結尾（或反之）是被截斷的報告，直接丟錯，不拿表格湊一份看起來完整的報告。比較兩次執行（E1）：

```bash
node packages/storage/bench/scale-compare.mjs <before> <after> [--phase=<n>]
```

`<before>`、`<after>` 可以是 JSON 報告、含標記的工作記錄，或沒有標記的舊記錄（改讀案例表）。工作記錄裡 stderr 的行（例如基準的 `FAIL …`）會夾在標記之間：報告是 `JSON.stringify(report, null, 2)` 寫的，標記之間只取 `{`、`}` 與縮排兩格以上的行。每個層級各自判定，和規模基準一樣不只看最大的一級（只有 M 級有的案例也比），已知違規以（案例、門檻、層級）為項目。輸出每個案例在各層級的 p90、L 級的列數、位元組、語句數與 VM steps「前 → 後」，以及從違反變為通過的門檻；同一層級是同一份資料，所以用工作量基準的容差：任一案例在任一層級的語句數或列數增加、或 VM steps 超出前者的 min(2%, 5,000) 加 50（`finalizeSession` 仍比 p90 是否超過 `1.25 × max(前, 2 ms)`）、門檻從通過變為違反、後者的執行本身失敗，或（給 `--phase=<n>` 時）該階段以前的已知違規仍被回報或仍留在 `scale-known-violations.json`，就以非零結束。

### 舊資料庫升級（B32）

`packages/storage/bench/upgrade-scale.bench.mjs` 量 1.8 打開一份舊資料庫要多久。它用 `prepare-base.mjs` 的基準建置（schema 46）和同一個產生器寫出一份合成資料庫，再複製成兩種寫法：T 每 67 個時間值有 1 個改寫成同一時刻的 `+00:00` 寫法，W 全部改寫。每種在新的子行程、新的複本上用這個分支的 `WorkIntelligenceStore` 打開，走真正的升級（預檢、備份、migration 47 到 57、提交），`--runs=<N>` 次（預設 1，兩種量法輪流先跑），能清除系統的頁面快取時先清除：

- **plain**：只量整體時間，和 `readyMs`（`packages/desktop-core/src/backend/types.ts`）的一半比較。
- **staged**：在 `node:sqlite` 上掛探針，記錄每個語句的階段、時間與查詢計畫，報告每一段的時間、持鎖時間（`BEGIN IMMEDIATE` 到 `COMMIT`）、提交後的 WAL 大小、每個 migration 記錄完成時的 WAL 大小（`walBytesAfterMigration`；還在頁面快取、沒寫進 WAL 的頁不算），以及每一段整表掃描了哪些表幾次（計畫中的 `SCAN`、建索引、刪欄重寫、備份的複製與檢查；觸發器內的語句不在計畫中，不計）。
- **retry**（#676）：同一個檔案在備份完成後立刻失敗，再試一次，回報兩次備份階段（從 `VACUUM INTO` 到下一個語句）的讀寫位元組與時間。重試會先寫一份暫存副本再比對，所以寫入量和第一次相同；備份資料夾裡的那一份必須原封不動，否則量測失敗。位元組取自 `/proc/self/io`，Linux 以外是 null。
- **desktop**：每種寫法再用新的冷複本跑一次，方式和 App 相同：以 IPC 啟動這個建置的真正桌面子行程（`apps/server/dist/desktop-child.js`），預檢、`start`，等 `database-opened` 與 `ready`，再經 HTTP 做第一次一般搜尋（`/api/search`）。報告行程啟動到 `ready`（升級成本）、第一次搜尋與緊接的第二次搜尋（兩者的差是第一次讀取付的重建成本）、行程啟動到第一次搜尋結束（使用者的總等待），以及 `ready` 時和搜尋後搜尋投影是否仍未建好（`search`，1 表示未建好；第一次搜尋等它建好才送）。最後把同一個檔案的搜尋索引整個重建，再做同一個搜尋，結果必須和第一次搜尋相同，不同就失敗。

搜尋索引複製文件的時間（`doc_date`，宣告在 core 的 `TIME_COLUMN_COPIES`）。產生變體時，舊檔自己的複本（schema 46 的 `search_chunks`、`search_paths`，列在 `lib/upgrade-fixture.mjs` 的 `SCHEMA_46_TIME_COPIES`，不隨這一版的宣告改變）跟著來源的新寫法（`indexCopiesRespelled`；1.7 的索引在下一次讀取時就是這樣），升級時 migration 57 以暫時 trigger 把複本一起改寫。plain 量法升級後接著量第一次搜尋（`firstSearchMs`）與標記筆數（`dirtyAfterUpgrade`）。在 Linux 上，plain 量法另有一個子行程每 2 ms 讀一次升級行程的 `/proc/<pid>/fd`，記下同時開著、已刪除名稱的檔案（SQLite 的暫存檔：statement journal 與排序檔）總大小的峰值與檔案數（`temporaryFilePeakBytes`、`temporaryFilePeakFiles`），旁邊是升級前檢查替暫存資料夾算的量（`temporaryBytesCounted`，最大 b-tree 的兩倍）；峰值應該小於算的量（B32 第 5 輪 MF-C）。每種寫法在改寫時間之後、升級之前，由 base 建置寫入保存雜湊的資料（`addHashHolders`，B32 第 6 輪 S-g）：每個專案一個開著的整理請求與它的快照、一個開著的 Agent 審查請求，所以每個雜湊都是對檔案現有寫法算的，和 1.7 一樣。報告的 `hashHolders` 是兩種資料（整理快照列、審查項目）升級前的筆數 `held`，以及其中升級後應仍最新的筆數 `carried`：快照列全部，審查項目則扣掉「有後續 Session 改到涵蓋範圍的 Knowledge」（1.7 的雜湊存後續 Session 的數量，現在逐一存每個 Session，兩者只有在沒有後續時相同，這些項目會變成 stale）。`hashesCurrentAfterUpgrade` 是 plain 升級後仍是最新的筆數，任何一種不等於 `carried` 就失敗；`hashReadMs` 是在升級後的檔案上讀一次這些雜湊的時間。每種寫法另有一個 digest 子行程：升級、同步待更新文件後，對 `search_documents`、`search_paths`、`search_path_refs` 與 FTS 字彙（`fts5vocab`）取 SHA，再重建搜尋投影後重取，兩者不同就失敗；它也報告複本與來源不同的列數（每個 `TIME_COLUMN_COPIES` 一個數字，必須都是 0）。

```bash
pnpm build
pnpm run bench:upgrade-scale -- --tier=L --report=upgrade-report-l.json   # 兩種寫法合計約 80 分鐘（升級後的搜尋索引也重建完才算）、暫存約 10 GiB
```

CI 的 `storage-node-next-work` 每次另跑 `--tier=S --variants=W --runs=1`（約兩分鐘；該工作有完整歷史，基準建置不必另外抓取，由 `Storage (Node 26)` 彙總，三個 `Quality (<OS>)` 都要求它通過）。digest 子行程除了搜尋索引，也把其他每個投影（`PROJECTIONS`）的資料表與彙總整表取 SHA、重建後再取一次，不同或沒有任何列就失敗。

CI 在 L 級開關成立時（`scale-bench-l.yml`）（整合線 `claude/backend-redesign-1.8` 的每次推送，或其他分支推送的 head commit 標題含 `[scale-l]`，見下方 `wal-limit` 一段）以 `Upgrade of a schema 46 file at tier L (T)` 與 `(W)` 兩個工作同時執行（`--variants=`，一種寫法一個），報告以 `upgrade-report-l-T`、`upgrade-report-l-W` artifact 上傳，也印在工作記錄的 `=====BEGIN UPGRADE REPORT JSON=====` 與 `=====END UPGRADE REPORT JSON=====` 之間。這個量測只回報數字，不設門檻；會讓它失敗的檢查是第一次搜尋與完整重建的結果不同，以及 digest 與完整重建不同。

升級的正確性由下列測試把關（合成資料）：

- `tests/storage/stored-times.test.ts`「derived index copies of stored times across the upgrade (B32 S-1, F-1)」：79 個欄位、40 張表、80 個 instant 觸發器，索引表上沒有；樣本由 1.8 的索引器在 schema 56 寫好複本，所以複本是索引器自己寫的，不是由宣告產生的；升級後 `TIME_COLUMN_COPIES` 的每個複本都等於來源，三張索引表與 FTS 字彙的 SHA 等於搜尋投影重建與完整相關工作重建的結果；事件順序改變的 Session 由升級後的搜尋投影重建（migration 77 清空搜尋表），完整重建後所有複本比對查詢都是 0；T5 另確認複本表沒有清單以外的文件種類帶時間，衍生表也沒有清單以外的欄位存著時刻（植入的兩種情況都會被抓到）；觸發器被刪掉時（T2 路徑）也一樣；暫時 trigger 在交易 rollback 後不存在；舊分支留下的觸發器收斂到 80 個。突變檢查（`WHEN 0` 關掉複製、宣告少一種複本、不做順序檢查、比對時 rowid 反向、暫時 trigger 沒刪）都會讓這些測試失敗。
- `tests/desktop-core/upgrade-kill-process.test.ts`：以 SIGKILL 結束真正的桌面子行程，一次在升級交易提交前（檔案仍是完整的舊版本，`user_version` 不變；啟動復原不進入修復，再次核准時升級跑一次），一次在提交後、App 讀到 `ready` 前（檔案是完整的新版本；啟動復原接受它，不再升級，也不再備份）。另有 M-1 的升級圍欄（journal 裡的升級 run）兩種先後順序，都用真正的子行程：子行程先拿到寫入鎖、App 結束後它繼續提交，啟動復原撤回 run 後以持寫入鎖的讀取（`settled` 預檢）等它，結果是 committed；啟動復原先撤回 run（測試用的寫入者先占住鎖，子行程與復原都在排隊），子行程拿到鎖後看到撤回、什麼都不改就結束，檔案逐位元組不變、沒有升級備份，結果是 rolled-back。把圍欄改成永遠允許時，第二種會失敗。另一個程序（代表 MCP 的寫入）持寫入鎖 1.5 秒，啟動復原等它放開後照常結束，不進入修復，檔案不變。`tests/desktop-core/recovery-startup.test.ts`：中斷的「複製到本機磁碟並改用」由 run 記錄的副本路徑撤回與讀取，不讀設定裡的原資料庫，通知是「仍使用原本的資料庫」。
- `tests/desktop-core/startup-recovery.test.ts`「the M2 ending is classified the same for every operation (B32 S-2, S-5)」：會帶核准升級的兩種操作（takeover、change-db）× 三種原本擁有者 × 三種設定狀態（含沒有設定檔）× change-db 的目標在不在設定裡 × rolled-back／committed × 舊的登入服務是否仍在執行，共 96 個案例。每個案例都記錄 run，並跑 App 真正的 `recoverAtStartup`，斷言先撤回 run、再讀 run 記錄的檔案（第 4 輪 S-a、S-b；`restart` 與 restore 一樣從不帶 `allowSchemaMigration`，已移除）。沒有其他服務時都不進入修復、App 接管服務；舊服務仍在執行時都不接管、啟動暫停，rolled-back 的通知是 `upgrade-other-service`。restore 與 maintenance 的啟動從不帶 `allowSchemaMigration`，不會有等待升級結果的紀錄，所以第二輪的 36 個案例已移除。`tests/desktop-core/operations-recovery.test.ts`「the upgrade run and its fence」：記錄 run、撤回、重試記錄新的 run，以及 change-db 的目標不在設定裡時不論檔案版本都是「仍使用原本的資料庫」。`tests/server/database-preflight.test.ts`「the settled preflight」：等寫入者提交、讀到提交後的版本，主檔與 WAL 逐位元組不變；開檔時檔案被獨占鎖住，或孤兒提交後關閉時正在 checkpoint，都是等待而不是「無法讀取」。`tests/server/database-preflight-writer-open.test.ts`：兩個真的行程，另一個行程持有獨占鎖，settled 預檢在唯讀錨點等待時把檔案搬走或刪除，之後才通知持有者放開（不靠計時，慢的 runner 不會改變先後）；Windows 開著的資料庫不能被搬走或刪除，這組在 Windows 略過；DELETE 模式回 `missing`、原路徑沒有檔案（寫入者以可建檔的方式開路徑時回 `ok`、schema 0，並留下 0 byte 檔）。WAL 模式（持有者用獨佔鎖定模式）兩種情況也回 `missing`，但在 unix VFS 上錨點讀取被改名或刪除的 WAL 檔就先以 `SQLITE_IOERR_FSTAT` 失敗、到不了寫入者，所以這兩個案例是守住答案，不是重現。同一檔另有「寫入者等鎖期間原名被換成另一個庫」：兩個持有者都只拿寫入鎖（錨點讀得到、寫入者在等），第二個在新檔上留著一筆沒提交的 schema 列；換名之後放開第一個。鎖在離開的檔案上就讀新檔時，預檢在新檔提交前就回答（schema 50）；改成比對 fileId 後在新檔上重新等待，提交後才回答（schema 51），fileId 是新檔的。`tests/storage/database-connection.test.ts`：工廠（可寫與唯讀）與 `openWriteLock` 開不存在的路徑都回 14、不建檔，孤兒 `-journal` 位元組不變；檔名含空白、`#`、`%41`、`&=`、`+`、中文（非 Windows 另有 `?`、`;'`）的既有檔都開得到，三個平台的 storage leg 都跑；`databaseFileUri` 的 POSIX、macOS、Windows 磁碟機代號、UNC、`\\?\` 與 `\\?\UNC\` 形式；每種連線的等待、`foreign_keys`、`journal_size_limit`、`cache_size` 讀回值，`initializeWorkIntelligenceDatabase` 之後等待 0 仍是 0；`openWriteLock` 在另一個行程（子行程）持有獨占鎖時 100 ms 內開好、`acquire()` 回 `false`、通知持有者放開後回 `true`，hot journal（子行程在大交易中被 SIGKILL）開啟後 journal 位元組不變、`acquire()` 之後消失且內容等於寫入前。`tests/helpers/sqlite-no-flush.ts` 對只帶 `timeout` 選項的開啟（就是 `openWriteLock`）不加 `PRAGMA synchronous = OFF`，因為那個 PRAGMA 會讀 schema。「the plain preflight while another process holds the file's exclusive lock」（graph 紅隊 M1）：另一個行程持有檔案的獨占鎖 300 ms 時，一般預檢等到之後讀到提交的版本；超過等待上限時預檢與提交前重驗都回 `busy`，不是 `unreadable`。`tests/desktop-core/recovery-startup.test.ts`：啟動復原的一般讀取回 `busy` 時改以持寫入鎖的讀取等待，不進修復。
- 升級的起點版本有名字（`tests/helpers/schema-versions.ts`），不跟著最新版移動：`INTERRUPTED_UPGRADE_FROM = 56` 給所有中斷演練（`migration-interruption`、`upgrade-space`、`upgrade-kill-process`、`database-initialization` 與 desktop smoke 的 `migration-interruption.spec.ts`），從它升級會跑 `EXERCISED_MIGRATION` 57（改寫所有時間，1.8 migration 中 WAL 最大的一次）；`LAST_RELEASED_SCHEMA_VERSION = 46` 給「從上一個發行版升級」的測試（desktop smoke 的 `schema-update.spec.ts` 與 `storage-risk.spec.ts`、`backup`、`backup-worker`、`schema-write-gate`）；`migrationsAfter(from)` 依定義順序列出一次升級會套用的 migration（版號可以跳號，取自 `SCHEMA_MIGRATION_VERSIONS`），取代「最新版減 1」與「最新版一個」的寫法。`tests/storage/interrupted-upgrade-drill.test.ts` 檢查演練沒有變弱：57 在 `migrationsAfter(56)` 裡，而且在 `createOldSchemaDatabase` 的 fixture 上從 56 升級寫出的 WAL 不少於 `MIN_INTERRUPTED_UPGRADE_WAL_BYTES`（200,000；實測 350,232；從 57 升級只跑 58–61，其中 59 重建 `evidence` 表，共 53,592）。加了 58 之後以「最新版減 1」為起點的演練只剩建一個索引，`upgrade-space` 的真實磁碟滿測試因此不再失敗。`tests/storage/no-planner-statistics.test.ts`：分析過的 schema-46 樣本升級後沒有規劃器統計，升級它的連線也已重讀（見 docs/architecture.md「資料庫沒有規劃器統計」）。
- `tests/storage/upgrade-space.test.ts`（B32 第 4 輪 MF-A、第 5 輪 MF-C 與 S-f、第 6 輪 S-h 與 S-i）：升級前依頁數算空間：備份（已提交的頁）、改寫每一頁的 WAL 與 WAL index（`journalBytesFor`）、SQLite 暫存資料夾的暫存檔（`temporaryBytesFor`，最大 b-tree 的兩倍），同一個磁碟時相加，各磁碟再留 64 MiB；備份或暫存資料夾在另一個磁碟時分別檢查，暫存資料夾不夠時訊息寫出它的路徑。在 Linux 上，升級交易提交前列出行程開著的暫存檔：migration 57 改寫 4,000 個時間值時沒有任何有內容的暫存檔；從 schema 46 升級、`sessions` 與 `knowledge_audit` 各約 2 MiB 時，最大的暫存檔小於一張表的四分之一，總量不超過算的量（舊程式各約一整張表，兩個修正分別還原時都會失敗）。Session 帶著索引複本被改寫時，升級交易裡寫出的位元組（Linux 的 `/proc/self/io` `wchar`；WAL 模式在 commit 前不寫資料庫本身）小於 `sessions` 表的四分之一：舊程式每一列各寫一份 statement journal，約一整張表，會失敗（第 6 輪 S-h）。暫存資料夾在另一個磁碟時，升級中途寫滿的訊息逐一列出每個磁碟、它的資料夾與可用空間；三者在同一個磁碟時訊息說資料庫所在磁碟並寫出暫存資料夾（第 6 輪 S-i）。升級提交後才失敗（rollback-journal 檔切換到 WAL 時磁碟滿）時保留備份，訊息說資料庫已是新版本，下一次開啟只做切換。被中斷的升級留下的 WAL 不會讓要求變大。放不下時在備份與任何變更之前以 `DATABASE_DISK_FULL` 停止，訊息分開寫 App 暫時占用與使用者要再釋放的空間。放得下時以 `PRAGMA max_page_count` 限制交易的頁數，超過就 SQLITE_FULL，在磁碟真的滿之前整個 rollback：刪掉這次寫出的備份（測試事先放的 2 份升級前備份都還在）、`wal_checkpoint(TRUNCATE)` 清空 WAL。在 Linux 能掛 tmpfs 時，用真實檔案系統驗證頁數上限擋下的失敗（沒有其他連線、閒置的唯讀連線）：可用空間不少於失敗前，沒有留下備份。謊報可用空間、WAL 在 COMMIT 寫 frame 時真的寫滿磁碟的情況，無法確認 commit frame 有沒有寫到磁碟，測試斷言的是：`DATABASE_DISK_FULL`，訊息說無法確認、不說沒有任何變更，檔案逐位元組不變、仍是升級前的 schema，這次寫出的備份保留 1 份；這個情況不驗證可用空間，因為保留的備份就占著和資料庫一樣大的空間（B32 第 9 輪）。有讀取交易擋住 TRUNCATE 時，訊息說暫存還沒歸還與原因，讀取結束後下一次嘗試先收回。
- `tests/server/upgrade-stop-display.test.ts`（#677）：升級停下時的整條路徑放在一張表裡，每列從 storage 的錯誤開始（含 `upgrade` 事實：資料庫 `unchanged`／`unconfirmed`／`upgraded`、備份 `none`／`kept`），經 `DesktopChild` 送出的 `failed` 訊息（以 protocol schema 解析，不含路徑），到 App 的 zh-TW 與 en 標題、說明與 `databaseStatusFor`，最後檢查 `buildRepairState` 有沒有「先備份再更新資料庫」。表中涵蓋未同意更新、備份失敗、失敗後確認已還原／無法確認／已提交、讀不懂的時間、文字編碼、撤回、無法確認意圖、`DATABASE_BUSY`、磁碟滿的三種狀態與既有的版本過新。另外斷言：資料庫不是 `unchanged` 時，任何一種語言都不說資料沒有被改動；不提供更新的列不提到更新按鈕；同一個代碼在不同的資料庫狀態下標題不同；沒有事實的停止視為 `unconfirmed`。`tests/server/desktop-child.test.ts` 逐一列出 14 個 storage 代碼對應的桌面代碼，並以型別檢查確認表格沒有漏列。第二輪：每個代碼在沒有事實、`unconfirmed`、`upgraded` 時，兩種語言的標題與說明都不說資料沒有被改動、更新沒有開始，也不說「在改動任何資料之前」；升級等不到鎖的 `DB_BUSY` 不說「App 會自動再試」並提供更新，沒有事實的 `DB_BUSY` 維持原文；位置不能直接更新時，說明改提「複製到本機資料夾後更新」；`SCHEMA_TIMES_UNREADABLE` 引用的疑難排解標題確實存在。`tests/server/database-preflight.test.ts`「a hot rollback journal beside the database」：以 `VACUUM INTO` 從 schema-46 fixture 做出 rollback-journal 檔（等同從備份還原），子行程在交易中途被 SIGKILL，留下 hot journal。第四輪（issue 677）：一般與 `quickCheck` 預檢回 `needs-recovery`（固定的 detail），資料庫與 journal 逐位元組不變，資料夾裡沒有多出任何檔案；持寫入鎖的預檢（`settled`）讓 SQLite 撤銷那次寫入，讀到 46、journal 與被中斷寫入的資料表都不在、integrity ok、沒有留下任何副本，提交前重驗通過，接著的更新升到最新版本。`tests/storage/restore-safety.test.ts`：目前的資料庫旁有 hot journal 時，「從備份還原」不對它開寫入連線，主檔與 journal 原樣改名為 `.replaced-<時間>-<8 碼>`（逐位元組相同），結果帶 `previousKeptAs`、沒有 `safetyBackup`；目前的資料庫在中段、第一頁或檔頭損壞時同樣成功並改名保留；被另一個連線鎖住時仍回 `RESTORE_DATABASE_IN_USE`，不改名任何東西；資料庫檔案不見、只剩 journal 時，journal 改名保留，`previousKeptAs` 指的是那個 journal（檔案確實存在，名稱以 `-journal` 結尾），還原後的檔案 integrity ok。第五輪：整組改名後還原的檔案放不上去（mock 讓還原私有暫存資料夾裡那份副本的改名一直失敗）時，主檔與 journal 逐位元組回到原名，資料夾沒有 `.replaced-`，也沒有留下暫存資料夾；連改回原名也失敗時，錯誤是 `RESTORE_FILES_LOCKED`、帶 `previousKeptAs` 且訊息寫出它，那組檔案逐位元組在那個名稱下、原位沒有主檔也沒有 journal，下一次還原成功、那組檔案不動。第六輪：只有主檔改不回去（journal 改回去了）時，journal 再改回保留名稱，整組逐位元組留在 `{kept}`，原位什麼都沒有（全部或全部不動）；連 journal 也改不回保留名稱時，錯誤訊息說整組被拆開，寫出主檔名稱與留在原名的 journal。讀得到版本、備份時才發現損壞的檔案，在 staging 複製期間被另一個連線開啟並持寫入鎖時回 `RESTORE_DATABASE_IN_USE`，檔案逐位元組不變、沒有改名。672g L1：staging 複製期間目前的檔案被寫成非資料庫、換成資料夾或留下 hot journal 時，第二次使用中檢查拋出的錯誤原樣回報（SQLite 主要錯誤碼 26、14〔Windows 對資料夾回延伸碼 526〕、`DATABASE_NEEDS_RECOVERY`，不是 `RestoreDatabaseError`），資料夾裡沒有留下暫存資料夾，其他檔案逐位元組與注入後相同，下一次還原成功；拋出的錯誤和直接以同樣方式開檔得到的錯誤是同一個類別、同樣的訊息與代碼（被包一層會失敗）。第 2 輪：目前的檔案留著 hot journal、交換被拒（`EIO`）、暫存資料夾又刪不掉（`EBUSY`）時，拋出的就是交換的那個錯誤物件（`toBe`），主檔與 journal 逐位元組回到原名，資料夾裡除了刪不掉的暫存資料夾之外沒有 `.replaced-*` 或其他檔案，那個行程視為已結束後（spy `process.kill` 回 `ESRCH`），下一次還原先刪掉那個資料夾、把那組檔案改名保留並回報 `previousKeptAs`。第 3 輪（外部紅隊第 2 點）：資料夾裡另有一個行程還在的暫存資料夾與一個行程已不在的，還原後前者原樣留著，後者被刪掉（取代原本「另一個寫入者占住共用暫存名稱」的案例：每次還原有自己的資料夾，名稱不會被占）。反例：還原好的檔案放上去之後，暫存資料夾刪不掉時還原仍回成功、檔案還在，資料夾裡的副本是同一個 inode，行程視為已結束後下一次還原先刪掉它。`tests/storage/restore-ownership.test.ts`：備份 A 有 2 個專案、備份 B 有 3 個，在同一行程（B 在 A 的 `initializeStaging` 裡執行）與兩個子行程（`migration-interruption-worker.ts` 的 `pause-restore`，以訊號檔在區段裡停住）各跑三種交錯：B 在 A 的區段裡跑到交換（A 接著回 `RESTORE_DATABASE_IN_USE`，資料庫維持 B 的內容；同一行程的案例再還原一次 A，安全備份是 B 的內容）、B 在 A 的區段裡失敗並清理、A 在 B 的區段裡失敗並清理；另有「B 交換後又有程式寫入、A 被擋下、寫入留在資料庫」的變體（#659 M-r2）。每個成功回答的專案數與交換後資料庫的專案名稱都是它自己的來源，結束後沒有暫存資料夾或 `.restoring`。改回共用暫存名稱、清理時不看 pid、不刪自己的資料夾，或把 revision 比對移到安全備份之前，都會讓它失敗。`tests/storage/restore-revision-check.test.ts`（#659 M-r2）：還原建立副本期間（安全備份之後），同一行程的另一個 store 寫入並關閉、另一個行程寫入並結束，或資料庫被換成 revision 相同、`database_id` 不同的另一個資料庫時，還原回 `RESTORE_DATABASE_IN_USE`，資料庫保留那筆寫入，沒有留下暫存資料夾。比對放在安全備份之前，或只比 `data_revision`（最後一案；本程式的還原一定讓 revision 變大，所以只有外部換檔能分辨），都會讓它失敗。`tests/storage/backup-schema-version.test.ts`：每個保留群組各留一份、已滿時，另一個連線把資料庫升到 LATEST+1 後，手動備份、自動備份、刪除專案、刪除 Session 與匯入前的備份都回 `DATABASE_SCHEMA_CHANGED`，備份資料夾的檔案與內容前後相同（後三者由寫入閘門在寫入鎖內擋下，備份還沒開始）；手動備份的升級落在備份開始之後、`VACUUM INTO` 之前（以清理無主暫存資料夾時的 `process.kill` 定在那一刻）也一樣被拒。手動與自動備份的判斷放在刪舊備份之後，或改成複製前檢查目前的檔案，都會讓它失敗。`tests/storage/pre-write-backup-lock.test.ts`（#659 M-r1）：匯入、刪除專案、刪除 Session 的備份放上名稱的那一刻（mock `linkSync`），另一條連線嘗試升級資料庫，被寫入鎖擋下（`database is locked`），寫入照常提交；並斷言規則本身：寫入若被拒，備份資料夾前後相同。把備份移到 `BEGIN IMMEDIATE` 之前，三案都會失敗（升級落地、寫入被拒、備份資料夾多一份並刪掉舊的）。`tests/storage/maintenance-lock-order.test.ts`（gate L-g1）：維護指令的版本判斷讀已套用版本時，連線已是 `locking_mode = exclusive`，另一條連線讀不到檔案；判斷移到取鎖之前會讓它失敗。`project-deletion.test.ts` 與 `project-data-import-safety.test.ts`：寫入鎖被占住時刪除不寫備份；寫入在交易中被拒並回滾時，刪掉與資料庫相同的那份備份（照升級前備份的語意），永不刪除會讓它們失敗；`tests/server/old-writer-barrier.test.ts` 案例 6b（匯入）與 6c（手動備份）以真實 worker 斷言同一件事。`tests/server/database-preflight.test.ts`（第五輪）：資料庫旁有 hot journal 與 `-wal` 時，App 的「整理資料庫」與「檢查完整性」（`maintainForApp`）都回 `needs-recovery`，主檔、journal、`-wal` 逐位元組不變，沒有建立備份資料夾；預檢 `ok` 之後才被中斷的寫入者留下 hot journal 時，提交前重驗回 `needs-recovery`（不是 `denied`）。`tests/server/backup-restore.test.ts`：只剩 journal 時 `restoreFromBackup` 回的 `previousKeptAs` 以 `-journal` 結尾，指向存在的檔案。`tests/storage/database-initialization.test.ts`「writers stop at an unfinished change…」（第六輪）：store（一般與 `existing` 模式）、`maintainDatabase`、`repairStoredTimes`、`redactDatabase --apply` 遇到 hot journal 都回 `DATABASE_NEEDS_RECOVERY`，資料夾裡的檔案逐位元組不變；主檔不存在、旁邊留著 journal 或還原保留的 `.replaced-`／`.restoring` 檔案時不建立資料庫；WAL 資料庫的寫入者在交易中被 SIGKILL 後沒有 `-journal`，store 照常開啟、已提交的資料都在。第七輪：是不是 hot journal 只交給 SQLite 判斷。空檔旁邊的 journal 照常開啟；名稱下已有空檔、另一個行程正在寫它（空檔＋活著的 journal）時，第二個寫入者等它的鎖之後照常開啟。第八輪：新資料庫在暫存資料夾裡建好才放到名稱上，第一次 migration 進行時資料庫的名稱下沒有任何檔案，放上去之後檔頭是 WAL（第 18、19 位元組為 2），資料夾裡只剩資料庫檔；另一個行程在建立途中先放上自己的資料庫時，輸的一方開啟那一份，那個檔案的 inode 和內容都不變；被殺掉的行程留下的暫存資料夾（pid 已不存在）由下一次建立清掉。停下的訊息把停下的資料庫與最新一份更新前備份的完整路徑各放一行、後面沒有標點，不組 `db:restore "…"` 這種指令，並提到 `WORK_INTELLIGENCE_DB`；沒有這種備份時只有資料庫那一行。`tests/storage/recovery-message.test.ts`：備份資料夾列不出來（模擬 EACCES）時仍是 `DATABASE_NEEDS_RECOVERY`，只是少了備份那一行。`tests/storage/restore-safety.test.ts`「fills the place a kept set left empty」：還原保留的那組檔案占著空出來的位置時 store 不建立資料庫，還原照常放上新檔、那組檔案逐位元組不變。`tests/shared/sqlite-side-files.test.ts`：`leftoversWithoutDatabase` 的各種情況。`tests/server/cli.test.ts`「lists and deletes backups from the folder alone」：`db:backups` 與 `db:backups --delete` 不開資料庫（`withStore` 丟 `DATABASE_NEEDS_RECOVERY` 時照常成功）。`tests/server/database-create.test.ts`：`-journal`、`-wal`、`-shm` 任一個殘留，或還原保留的檔案在時，`createDatabaseIfMissing` 回 `EEXIST`，不建立任何檔案、殘留的檔案不變。`tests/mcp/store-access.test.ts`：`DATABASE_NEEDS_RECOVERY` 和 `DATABASE_BUSY` 一樣在之後的呼叫重試。`tests/desktop-core/maintenance-controller.test.ts`：子行程回 `needs-recovery` 時兩種模式都以 `needs-recovery` 結束、`dataIntact` 為真。`tests/desktop-core/restore-controller.test.ts` 與 `restore-i18n.test.ts`：被拒絕的還原帶 `previousKeptAs` 時，結果 `dataIntact` 為假，文字寫出名稱、不說原本的資料庫沒有任何變更；只剩側檔時（名稱以側檔後綴結尾）用「殘留的檔案」的句子，主檔名稱用一般的句子；還原沒能改回時不說資料庫的位置沒有檔案；還原說明、確認對話框與無結果的文字不再對讀不出來的資料庫承諾自動備份。`tests/server/database-copy.test.ts`：來源旁有 hot journal 時「複製到本機」回 `needs-recovery`，來源兩個檔案不變、沒有建立目標。`tests/shared/storage-policy.test.ts`「settleVerdict」：6 種儲存風險 × `-wal` 有無，網路磁碟與雲端同步一律 `location`，其餘有非空 `-wal` 時 `wal`，否則 `allowed`。`tests/desktop-core/recovery-startup.test.ts`：App 自己的更新中斷後（首次執行沒有設定、或更新的是另一個檔案），一般讀取回 `needs-recovery` 時改走持寫入鎖的讀取並得到更新前的版本；舊版服務停用中斷時持鎖讀取也帶 `quickCheck`；網路磁碟與雲端同步不送持鎖讀取。`tests/desktop-core/local-copy.test.ts`：只殘留 `-journal` 的檔名不會被選為複本名稱。`tests/schema/desktop-child-protocol.test.ts`：預檢請求帶 `recover` 或 `backupDirectory` 會被拒絕。`tests/server/upgrade-stop-display.test.ts`：`DB_NEEDS_RECOVERY` 的標題、說明與三種卡片說明（zh-TW、en）都不說資料沒有被改動、不提 `before-recovery`；三種情況各有自己的句子，只有 `allowed` 有「撤銷沒有完成的變更」，狀態不是 `needs-recovery` 時沒有這個動作。桌面 smoke `schema-update.spec.ts`：設定中的資料庫旁有 hot journal 時，啟動停在 `DB_NEEDS_RECOVERY` 且兩個檔案不變，「狀態」分頁的卡片顯示說明與按鈕，「資料」分頁的整理卡片顯示停用說明、兩個按鈕停用，按下後 journal 消失、服務啟動。`tests/storage/database-initialization.test.ts`：已是最新版本、只差切換 WAL 的檔案遇到鎖時回 `DATABASE_BUSY` 但沒有升級事實，有待更新的檔案則有；`upgrade-stop-display.test.ts` 以同樣的檔案走完 storage → child → App，顯示一般的「另一個程式正在使用資料庫」、不提供更新；並斷言升級停止的 `unchanged` 標題都不說「沒有開始」，「狀態」分頁的紅色橫幅與狀態名稱都不說資料沒有被改動。`tests/storage/upgrade-space.test.ts`「a current rollback-journal file whose switch to WAL fails…」：已是最新版本的檔案只差切換 WAL 時，訊息說不需要更新，不說已更新，也沒有備份。`tests/desktop-core/copy-to-local.test.ts`：複本啟動失敗時，事實描述的是原本的檔案（`unchanged`）。
- 名稱鎖測試在 Windows 上的寫法（#659 M-r2）：`tests/storage/name-lock-killed.test.ts` 由測試在子行程回報「到了第幾個點」後以 `child.kill("SIGKILL")` 結束它，並斷言到達的點與訊號；行程自己 `process.kill(process.pid, "SIGKILL")` 時，Windows 只回結束代碼、沒有訊號。子行程以 `--input-type=module -e` 匯入模組時，路徑一律轉成 `file://` URL（`pathToFileURL`），Windows 的 ESM 載入器不接受 `D:\…` 這種絕對路徑。`name-lock-lifecycle.test.ts` 不再依平台分支（p1x6）：連線在開檔之前就持有名稱鎖的 S，還原在取 X 時就被拒，各平台都回 `RESTORE_DATABASE_IN_USE`；每一格被拒的結果都斷言沒有 `previousKeptAs`、名稱旁沒有保留檔組，連線讀到完整的舊資料庫。
- `tests/storage/time-hashes-from-1-7.test.ts` 與 `tests/server/backup-restore.test.ts`（MF-B）：用 1.7.28 實際寫出的檔案（`tests/fixtures/time-hashes/`，以 `generate.mjs` 手動產生）驗證原地升級、還原 1.7 備份、匯入 1.7 匯出後，1.7 以帶時區偏移的時間算出的儲存雜湊仍然有效：隱藏的關注項目不重新出現、清理請求不變 stale、Agent 審查不變 stale。第 7 輪起 fixture 的 Knowledge 有 `appliesTo`，反駁它的 Session 改動了該檔案，三條路徑都會走到 Knowledge 的過時檢查；審查的 decision 與 Knowledge 項目都要是 open（M-2，第 6 輪以前的讀取器會讓 Knowledge 項目變成 stale）。
- `tests/storage/backup-identity.test.ts`（#676、#667）：同一個狀態重試升級（WAL 與 rollback journal）只有一份備份、備份資料夾逐檔相同；資料改掉又改回時沿用原來那一份；較大的資料庫不需要更多記憶體；只寫在 WAL 的變更會寫新備份；備份被改、截短或清空時寫新的；提交後保留 2 份且含用到的那一份；每次寫入後都失敗的升級連做 12 次只留 2 份，損壞的、別的資料庫的、別的版本的備份不算在內也不刪，鎖被占用或另一個行程已升級完時不收回；另一個行程在鎖內寫入得到 `database is locked`；兩個行程同時升級不丟資料（用建置後的 `packages/storage/dist`）。超過 1 GiB 的案例只在 Windows 或設 `WI_LARGE_DATABASE=1` 時執行，需要約 3.3 GiB 暫存空間，並印出重試一次的秒數。
- `tests/storage/backup-identity-histories.test.ts`（#676）：少量的隨機歷史，和故障矩陣的一小份。完整的另外手動跑（先 `pnpm build`）：`tests/backup-identity/histories.mjs` 是隨機歷史；`tests/backup-identity/matrix.mjs` 逐一列舉升級的每一步 × 出錯或行程被結束 × 日誌的三種狀態 × 備份資料夾的四種狀態，沒有提交的案例不得刪除或改動任何備份、也不得改動資料。`histories.mjs --covered=<檔案>` 會寫出隨機歷史走過的組合，矩陣讀那個檔案就跳過它們。`run-mutants.mjs` 確認改壞的版本會被抓到。
- `tests/storage/live-file-handles.test.ts`：列出 `packages/storage`、`apps/server`、`apps/mcp` 的產品程式裡每一處以 `node:fs` 開檔的地方與次數。在持有 SQLite 連線的行程裡另外開啟再關閉資料庫主檔，POSIX 會丟掉該行程的所有鎖，其他程式寫入成功的資料可能消失、索引可能損壞；新增開檔處會讓這個測試失敗，要先確認開的不是現用主檔。同一個檔案也掃描 `packages/storage` 等產品程式，不得出現 `.serialize(`（會把整個資料庫讀進記憶體）。
- `tests/storage/backup-live-file.test.ts`（#676）：資料庫的檔案同時以備份的名字出現在備份資料夾時（符號連結或硬連結），不列出、不沿用、不清理、不能手動刪除，也不算今天的自動備份。
- `tests/storage/upgrade-space.test.ts`（#676）：升級前後兩次空間檢查的每一種情況（備份資料夾有沒有更新前備份、和資料庫同不同磁碟、比對後不夠時資料夾不變、磁碟說不出剩多少、寫備份時磁碟真的滿了），以及放得下一份備份加升級的磁碟，同一個狀態重試三次都能開始升級。
- `tests/storage/upgrade-fingerprints.test.ts`：1.7 以帶時差的寫法存的時間，經 migration 57 改寫後，被隱藏或延後的 Attention 項目仍然隱藏、整理快照仍然不是 stale、Agent 審查項目仍然是 open；每一種提醒各隱藏一筆，知識頁那筆已寫過內容，所以它的來源讀取也在 schema 56 上跑過；改寫前就過期的雜湊不會被改成最新。被隱藏的 Knowledge 項目（它的過時檢查要讀專案）在時間改寫後仍然隱藏，舊程式的讀取器沒有 `getProjectById`、錯誤又被略過，會讓它重新出現。Agent 審查的 Knowledge 項目指向有 `appliesTo`、之後有 Session 改動該檔案的 Knowledge 時，升級後每個審查項目（Knowledge 與 decision）仍是 open；第 6 輪以前的讀取器會讓這個 Knowledge 項目變成 stale（第 7 輪 M-2）。讀雜湊時發生任何錯誤（測試讓 `json_array` 第一次呼叫丟錯），整個升級 rollback：仍是 schema 56，時間仍是原本的寫法，舊程式會略過錯誤並提交（第 6 輪 S-g）。缺欄也不例外：測試讓 Attention 的 revision 多讀一個 migration 57 才加的欄位（代表以後的 migration 加、雜湊又會讀的欄位），以及一個不存在的欄位，兩者都讓升級失敗、檔案留在 schema 56；第 6 輪的程式會略過，前者讓隱藏的項目重新出現（第 7 輪 M-1）。
- `tests/desktop-core/backend-supervisor.test.ts`「while an approved upgrade runs (G1)」：升級進行時不計時；`database-opened` 之後，到 `ready` 的步驟又受 `readyMs` 限制，卡住時以 `CHILD_START_TIMEOUT` 結束並停止子行程。
- `tests/desktop-core/startup-recovery.test.ts`（M2）、`tests/storage/backup.test.ts` 與 `tests/storage/migration-interruption.test.ts`（升級備份自己的保留數 `MIGRATION_BACKUP_KEEP`）。

### bench 在哪裡跑

`apps/*/bench` 與 `packages/*/bench` 的每個程式檔，都要由某個 workflow 的步驟執行（直接、經 `package.json` 的指令或 `scripts/`，或由這樣的檔案載入、啟動），否則就要列在 `tests/scripts/manual-benches.test.ts` 的 `MANUAL`，寫明為什麼只手動跑、什麼時候跑。沒列的檔案、列了卻不存在的檔案、列了卻已由 workflow 執行的檔案都會讓這個測試失敗。`pnpm run evidence:real` 是已在 CI 的 `equivalence/run.mjs` 的另一種用法，需要真實資料副本，所以只在本機執行。

### 衍生資料的空間與讀者（前後比較）

`packages/storage/bench/derived-data/measure.mjs` 用同一份合成事實比較兩個建置：升級的時間與磁碟峰值、每個投影的建立時間與最長切片、收進一筆工作的時間、冷建與大量改寫後每個 B-tree 的位元組，以及每個讀取衍生資料的查詢（答案是否相同、VM steps、列數、冷熱毫秒，兩個建置交錯執行）。`histories.mjs` 在兩個建置上跑同一段隨機歷史，每一步逐筆比對所有讀者的答案，有差異就以 1 結束。兩者都不設門檻，執行時不要同時跑別的工作。

```bash
node packages/storage/bench/derived-data/measure.mjs --old=<另一個已建置的 checkout> --tier=S,M,L --report=derived.json
node packages/storage/bench/derived-data/histories.mjs --old=<另一個已建置的 checkout> --seed=1 --histories=4 --steps=150
```

### WAL 大小上限（#672）

`packages/storage/bench/wal-limit.bench.mjs`（`pnpm run bench:wal-limit -- --check`，`--part=routine` 是預設，`--part=large` 是驗收，`--tier=` 選合成資料等級）只用合成資料，分兩部分：

- **routine**：在合成資料庫上把每條例行寫入路徑重複執行（finalize 加索引同步 `--runs=` 次，預設 400；知識頁更新與一批 100 個未結項各 100 次；匯入一個不超過 1,001 筆 Session 的專案 3 次，每次用新的資料庫）。量的期間關掉自動 checkpoint，攔截 BEGIN／COMMIT 讀 `-wal` 大小差；每次執行記最大一筆交易與整次的 WAL 增長（含交易外的 autocommit 寫入），報告 p50、p99 與最大。上限依「自動 checkpoint 門檻＋最大一筆交易」檢查。刪除一個 Session 另外跑 20 次，只報告資料庫大小與結束時的 `-wal`：它重寫整個檔，不參與上限推導。大小隨專案或資料庫增長的寫入列在 `large`，只記錄不檢查：匯入最大的專案（大於 1,001 筆時）與匯入全部（M 級起超過匯入檔的項目上限，記為 refused）。再以正式設定（自動 checkpoint 1,000 頁、`WAL_SIZE_LIMIT_BYTES`）跑兩段工作，另一個行程在每次寫入之間讀取：200 次 finalize（含同步）、每 20 次夾一次知識頁更新、一批未結項與一筆 Session 刪除；以及空資料庫匯入那個專案後 50 次 finalize。每一步之後看 `-wal` 檔：非刪除的步驟檔案不得變小，且不超過上限；刪除的步驟結束時必須是 0。第一段之後另有「有讀者時刪除」：另一個行程握著讀取快照時刪除一個 Session（回應必須是 `fileRewritten: false`），放開後兩次寫入，`-wal` 要回到上限內。`--check` 另要求門檻加最大一筆交易不超過上限。
- **large**：#672 的驗收。兩個行程（另一個是 `bench/lib/wal-peer.mjs`），寫入端是正式的 `WorkIntelligenceStore`，寫入一筆 1,100 MiB 的交易（`--mib=` 可改）。甲：另一個行程只開著連線，下一次寫入（一次 finalize）後 `-wal` 不超過上限；乙：另一個行程握著讀取快照，放開後的第二次寫入後不超過上限。記錄 WAL 大小、checkpoint 的總 frame 與已回填 frame、`SQLITE_BUSY` 次數與每次寫入的耗時。

CI 分成三個 workflow，原因是必要檢查的名稱不能被 `if` 跳過（GitHub 把被跳過的 job 記成成功，必要檢查也一樣，等於放行）：`scale-bench.yml` 只有名稱必要的 `scale-m` 與 `wal-limit`（routine，S 級），沒有任何 job 層級的 `if`，在推送、pull request 與手動執行時都跑，手動執行沒有輸入；`scale-bench-l.yml` 放要看 L 級開關的 `switch`、`scale-l`、`upgrade-l` 與 `wal-limit-large`（名稱與必要檢查不重疊，被跳過不影響合併），觸發是推送、每日排程與手動執行，排程只跑 L，不再跑 routine WAL；`equivalence.yml` 放 `Equivalence against the base build`，同樣沒有 `if`。`scale-bench-triggers.test.ts` 對 `ci.yml`、`scale-bench.yml`、`equivalence.yml` 斷言「沒有任何 job 帶 `if`（除了 `always()`）」，並斷言所有 workflow 檔的 check 名稱集合兩兩不相交、同一檔內沒有重複（名稱是 `strategy.matrix` 展開後的字面值，用 `yaml` 套件解析，不是比對文字樣式；雙引號、單引號、含冒號的名稱與兩個必要檔改成同名都會紅，無法展開成字面值的名稱直接丟錯，不會放行）。`needs` 的 job 必須有 `always()`（`${{ always() }}` 也算）也是以解析結果判斷。三個必要檔不得有 `uses:` 的 job（被呼叫的 workflow 裡的 `if` 不是這個檔的條件，上面的規則看不到），matrix job 不得帶 `if`（`always()` 除外）。名稱模型照 GitHub 實際建立的 check run 名稱（對照 release.yml 在 main 上的一次實際 run）：一般 job 是 `name`，沒有 `name` 就是 id；matrix job 是展開後的名稱，沒有 `name` 時是 `<id> (<值>, <值>)`；呼叫 reusable workflow 的 job 是 `<caller 名稱> / <callee 的 job 名稱>`（callee 的 matrix 也展開）；可能被 `if` 或失敗的 `needs` 跳過的 matrix job，另外多一個未展開的樣板字串（`Release quality (${{ matrix.os }})`）作為它被跳過時的名稱。`name` 若被 YAML 讀成字串以外的型別（`name: 2024` 是數字）就丟錯。「兩兩不相交」的依據是 GitHub 文件原句：required status checks 只評估每個 workflow 最新的 check suite，成功的狀態包含 success、skipped 與 neutral（Troubleshooting required status checks）；文件沒有「ambiguous」這個說法，所以測試註解也改為引用原句。兩個觸發都沒有路徑篩選：每個 job 都建置整個 workspace，升級 bench 會啟動 apps/server 的 desktop child、讀 desktop-core，重現測試在瀏覽器裡跑建置好的 web 與 server，路徑清單一定會漏；GitHub 也只拿 diff 的前 300 個檔比對篩選。推送、排程與手動執行的 run 各自一個 concurrency group（`github.run_id`，與 `ci.yml` 在 main 上的寫法相同），後來的推送不會取消排隊中或執行中的 L；pull request 仍由新的 run 取代同一個 PR 的舊 run。large（暫存約 2.3 GiB）在 L 級開關成立、每日排程或手動選 S,L 時跑。推送的 L 級開關是 `switch` job：整合線 `refs/heads/claude/backend-redesign-1.8` 的每次推送都成立，涵蓋 S／L、L 級升級與大型 WAL 驗收；其他分支要 head commit 標題（第一行）含 `[scale-l]`，內文提到這個字樣不算。`scale-l` 與 `upgrade-l` 用同一個判斷。`tests/scripts/scale-bench-triggers.test.ts` 讀這個 workflow，檢查沒有 `paths`／`paths-ignore`、推送的 group 各不相同，並以 workflow 宣告的 env 執行 `switch` 的腳本。報告以 artifact 上傳。

**驗收是集合判定**（`lib/scale-gates.mjs`）：每個高於 S 的層級各自和 S 比較（跑 S,M,L 時 M 與 L 都判，不只最大的一級），判定結果是 (案例, 門檻, 層級, 量值) 的項目。一次執行應驗證的項目是「靜態案例定義 × 工作（事件類型）對應的層級表」：案例清單是提交進來的 `packages/storage/bench/scale-cases.json`（名稱與預算，含 `finalizeSession (call)` 各案例），層級表是 `lib/scale-gates.mjs` 的 `JOB_TIERS`（`scale-m` 驗 S,M；`scale-l` 驗 S,L），runner 讀 `GITHUB_JOB` 取表，不用自己收到的 `--tier` 與自己量到的案例決定要驗什麼。`--tier` 沒涵蓋表裡的層級就判紅（`jobTierProblems`，O(層級數)），每個層級量到的案例與清單雙向相等、預算相同也判紅（`caseSetProblems`，O(案例數)）；`tests/scripts/scale-bench-triggers.test.ts` 從 workflow 讀每個工作的 `--tier=` 對表，並有「M 工作改成 `--tier=S`」的錯版案例。項目由案例清單與層級以公式列出（`requiredScaleItems`：預算在每個層級；成長、列數、計數列數與 finalize 寫入在每個高於 S 的層級；有預算的案例不適用列數門檻），必須全部在它判定為沒有失敗的集合裡（`acceptanceProblems`：應驗證 ⊆ 通過），少一項就失敗，不論是漏了一個層級還是漏了一個案例。事件各自應驗的層級由 workflow 決定，`tests/scripts/scale-bench-triggers.test.ts` 逐事件檢查：pull request 驗 M，整合線 push 驗 M 與 L，每晚驗 L，手動選的層級驗該層級。`onlyAt: "L"` 的項目只有 L 級的執行會判。pull request 的 M 級也跑，所以 PR 的合入前驗收含 M；L 級仍只在整合線與每晚。一般測試套件裡的快速版本是 `tests/storage/wal-size-limit.test.ts`：同樣兩個行程，交易只比上限大 24 MiB，在 Linux、Windows 與 macOS 的 storage leg 於每個 pull request 都會跑；另有一個對照案例把寫入連線的上限設成 -1，證明同樣的寫入在沒有上限時不會縮小。`tests/storage/sqlite-connection-boundary.test.ts` 以 TypeScript AST 檢查連線邊界：`packages/*/src`、`apps/*/src` 的 `.ts`、`.mts`、`.cts`、`.tsx`、`.js`、`.mjs`、`.cjs` 檔，只有工廠 `database-connection.ts` 能以值匯入 `node:sqlite`；列在測試 `ROLES` 的六個模組依角色只能開 `:memory:` 或以字面值 `{ readOnly: true }` 開檔，不得出現 `ATTACH`；讀取量測探針 `query/read-probe.ts` 只匯入型別，要包裝的 prototype 從工廠開的 `:memory:` 連線的實例取得，它以值匯入 `node:sqlite` 的寫法（轉型命名空間、讀 `prototype`、開 `:memory:`）各有一個被拒絕的案例；其他檔案只能匯入型別（含 `export type … from`），型別綁定只能用在型別位置；字面值包括反引號字串；`import()`、`require()`、`module.require()` 與 `createRequire(...)` 載入函式的參數必須是字面值，例外列在共用表 `COMPUTED_LOADS`（`tests/helpers/load-declarations.ts`，各附理由；產品原始碼範圍的列是 `launcher-entry.ts`、`standalone-cli.ts`），測試斷言「計算載入的檔案」與表中此範圍的列集合相等，過期的列也會紅；`process.getBuiltinModule` 一律拒絕。測試另含紅隊兩輪的繞過寫法與 `ROLES` 模組的誤用各一個被拒絕的案例、可接受寫法的案例，任何檔案讀 `constructor` 屬性（含字面值鍵）或使用 `Reflect.construct` 都拒絕，從工廠連線、prototype 與讀取量測探針取建構子的寫法各有一個被拒絕的案例。工廠本身的行為在 `tests/storage/database-connection.test.ts`（見上），包括另一條連線持有獨佔鎖時 `busyTimeoutMs: 0` 的開啟在 1 s 內以 `database is locked` 失敗（預設等待是 5 s）。檢查是語法層的，讀字面值、不執行程式、不追資料流；擋不住的寫法類型（eval 字串、解構的 `constructor`、`Reflect.get`、`Reflect` 別名、`Module._load`、字串相接的名稱）列在 architecture.md「檢查的界線」，不再追加語法條件。還原、維護與 redaction 在對方持有獨佔鎖或檔案不是資料庫時的回應，在 `restore-safety.test.ts`、`database-maintenance.test.ts`、`database-redaction.test.ts`。`tests/storage/unfinished-change-passthrough.test.ts`：以 `vi.mock` 在工廠可寫分支前加上 #677 的唯讀預檢（遇 776 拋 `DATABASE_NEEDS_RECOVERY`），檔案的 hot journal 是真的（子行程在交易中被 SIGKILL）；store、`maintainDatabase`、`repairStoredTimes`、`redactDatabase --apply` 與 `restoreDatabase` 都回同一個錯誤（名稱、代碼、訊息相同），journal 位元組不變；打不開的檔案（資料夾）仍回「檢查檔案權限」。這三個 catch 改寫所有錯誤時，四個指令分別回 `DATABASE_INVALID`「檢查檔案權限」、`DATABASE_INVALID` 與 `RESTORE_DATABASE_IN_USE`。`upgrade-scale.bench.mjs` 的 plain 模式另記 `walBytesAfterFirstWrite`：升級後建好搜尋投影（升級後第一次寫入）並做第一次搜尋之後的 WAL 大小。

### 大量資料試跑

`packages/storage/bench/scale-rig.bench.mjs` 產生一份指定大小的合成資料庫，在上面量一輪，輸出一份報告。它只量，不判斷產品快慢，也不在 CI 執行。

```bash
pnpm build
pnpm run bench:scale-rig -- --tier=S --out=scale-rig-S        # 約 2 分鐘
pnpm run bench:scale-rig -- --tier=L --out=scale-rig-L        # 100,000 筆
pnpm run bench:scale-rig -- --tier=XL --workspace=/大磁碟     # 500,000 筆；XXL 是 1,000,000 筆，也可以直接寫筆數（至少 500）
```

輸出資料夾有三種檔案：`summary.md`（一頁摘要，也印在畫面上）、`report.json`（摘要的全部數字與環境）、`operations.ndjson` 與 `resources.ndjson`（每個操作、每秒一次的取樣）。結束碼：0 是跑完；1 是量測本身有問題（答案筆數不對、操作數對不起來、資料庫裡的寫入與回覆不符）；2 是磁碟或記憶體快不夠，在用完之前停下，摘要第一行寫出停在哪一級的哪個階段。

| 選項 | 預設 | 作用 |
| --- | --- | --- |
| `--tier=` | `S` | `S`、`M`、`L`、`XL`、`XXL` 或 Session 筆數 |
| `--out=`、`--workspace=` | 系統暫存資料夾 | 報告放哪裡；資料庫、暫存檔與備份放哪裡（結束時刪除） |
| `--paths=` | `slash,backslash` | 路徑以 `/` 或 `\` 儲存的資料庫各跑一份；第二份只跑查詢 |
| `--runs=` | `100,first=20,saves=20` | 每項查詢的次數；`名稱=次數` 單獨指定一項，例如 `walk=20`。名稱寫錯時會列出全部名稱 |
| `--load-seconds=`、`--grace-seconds=` | `30`、`10` | 固定節奏送多久；之後再等多久就截止 |
| `--write-every=`、`--read-every=` | `250`、`100` | 每幾毫秒排一筆寫入、一筆查詢 |
| `--reserve-disk-gib=`、`--reserve-memory-gib=` | `5`、`1` | 剩不到這麼多就停 |

**階段**：產生資料 → 新行程的第一次操作 → 查詢 → 固定節奏的寫入與查詢 → 存檔到另一個行程找得到 → 備份；之後刪掉資料庫，換反斜線的那一份再產生一次、再查詢一次。量的時候不要同時跑別的工作。

**每張表怎麼變大**。S、M、L 的內容與 `scale.bench.mjs` 用的完全相同（逐位元組）；其他大小用同一條公式 `floor(Session 數 ÷ 除數)`：

| 資料 | 大小 | 理由 |
| --- | --- | --- |
| Session；最大專案的 Session | 指定的筆數；÷5 | 要放大的就是它；專案大小的偏斜不變 |
| 事件、changed files、決策 | 每個 Session 10、20、0.1 筆 | 同比：一筆工作的內容不因歷史變長而變多 |
| Knowledge；最大專案的 Knowledge | ÷5；÷20 | 同比：隨工作累積 |
| 證據、Knowledge 回饋 | 證據每 5 個 Session 一筆；回饋每個專案不到 120 筆 | 證據同比；回饋是抽樣，固定 |
| 知識頁 | ÷50 | 同比 |
| 知識頁版本 | 每頁 10（S）、50（M）、200（L 以上） | 固定在 L：一頁改 200 次已是十年的量，再乘上去，版本會蓋過要量的 Session |
| 未結項、Session 連結 | ÷2、÷10 | 同比 |
| 清理請求、報告與回填請求 | 各 ÷50 | 同比 |
| Knowledge 候選 | Knowledge ÷10，至少 400 | 同比；下限讓每一級都填滿固定的讀取視窗 |
| Agent 讀取稽核 | ÷10，最多 5,000 | 產品自己只留 5,000 筆 |
| 專案；寬 Session 的檔案與事件 | 不超過該大小的最大一級的值，L 以上固定 | 一個人的專案數、單一 Session 的寬度不隨總量變 |
| 對照組 | 202 個 Session，每一級相同 | 見下 |

**分批提交**：一個交易越大，WAL 檔就越大，交易結束前不能回收（[SQLite 的說明](https://www.sqlite.org/wal.html)）。所以產生資料時每批提交一次，每批從空的 WAL 開始。設 w 是 WAL 目前大小、C 是連線的頁快取、u 是最後一個單位（一個 Session 加上它的事件）寫的量，批的上限 B 是 64 MiB：

```text
這一批寫了的量 ≤ w + C；第一次 w ≥ B − C 時提交  ⇒  一批 < B + u
```

分批與不分批的資料逐表相同（`tests/storage/scale-rig-data.test.ts`）。建立衍生資料仍用產品自己的切片。

**對照組**：「歷史變多」與「命中變多」是兩件事。`lib/scale-targets.mjs` 在每一級放同樣的 202 個 Session，散在整段時間裡：罕見字 1 筆、只寫在驗證缺口的字 1 筆、固定 200 筆命中的字與檔案。問它們的查詢在任何大小都找到同樣多筆，所以變慢只可能來自周圍的歷史。`growing hits` 的命中則隨資料量增加，兩者對照著看。每個查詢的答案筆數都和預期比對，不符就以 1 結束。Session 清單的搜尋不讀驗證缺口，所以那一項在清單的預期是 0 筆，在 recall 是 1 筆。

**固定節奏**：第 i 筆排在「開始 + i × 間隔」，不管前一筆完成沒有，等待時間從排定的時刻算起。等前一筆完成才送下一筆的量法，會漏掉停頓期間本來會來的請求（coordinated omission，見 [wrk2](https://github.com/giltene/wrk2#readme)）。

- `wait` = 收到 − 排定，是使用者等的時間；`queue` = 送出 − 排定；`processing` = 收到 − 送出。三個時刻都由同一個行程的單調時鐘記。
- 遇到忙碌而重試的仍是同一筆，從原本排定的時刻算。寫入的時間不含任何查詢。
- 截止時，排定 = 未送出 + 結果不明 + 成功 + 失敗。結果不明的，等寫入的行程結束後用原編號查資料庫（`unknown, done`）。沒有回覆的以「到截止為止」計入等待，是下限。
- `delayed` 是下一筆都到期了才送出的筆數。

**存檔到找得到**：`committed` 從送出算到交易提交；其餘三項從提交算起：收到回條、另一個行程讀到那筆資料、背景工作追上（所有衍生資料都是最新的）。之後另一個行程用清單搜尋與 recall 各找一次，都必須剛好找到 1 筆。另一個行程每 1 ms 看一次，所以誤差約 1–2 ms。

**樣本數**：不到 20 筆不給 p95，不到 100 筆不給 p99，只給中位數與最大值。

**讀數字時要知道的**：取樣一秒一次，更短的高峰看不到。Linux 上已被 SQLite 刪名的暫存檔也算得到；macOS 與 Windows 只算得到還有名字的，Windows 另外量不到行程的記憶體（記為 0）。新行程的第一次操作是行程與連線的快取是空的，作業系統的檔案快取不是。

#### Trial with a large amount of data (English)

`packages/storage/bench/scale-rig.bench.mjs` generates a synthetic database of a given size, measures one round on it and writes a report. It measures; it does not judge how fast the product is, and CI does not run it.

```bash
pnpm build
pnpm run bench:scale-rig -- --tier=S --out=scale-rig-S        # about 2 minutes
pnpm run bench:scale-rig -- --tier=L --out=scale-rig-L        # 100,000 Sessions
pnpm run bench:scale-rig -- --tier=XL --workspace=/large-disk # 500,000; XXL is 1,000,000, or give a number of Sessions (at least 500)
```

The output folder holds `summary.md` (one page, also printed), `report.json` (every number of it and the environment), `operations.ndjson` and `resources.ndjson` (each operation, and one sample a second). Exit code 0: it ran to the end. 1: the measurement itself is wrong (a question found other rows than it has to, the operations do not add up, or the database does not hold the writes as they were answered). 2: the disk or the memory was about to run out, so it stopped before that; the first line of the page names the tier and the stage.

| Option | Default | What it does |
| --- | --- | --- |
| `--tier=` | `S` | `S`, `M`, `L`, `XL`, `XXL` or a number of Sessions |
| `--out=`, `--workspace=` | the system's temporary folder | where the report goes; where the database, temporary files and backup go (removed at the end) |
| `--paths=` | `slash,backslash` | one database with paths stored with `/` and one with `\`; the second runs the questions only |
| `--runs=` | `100,first=20,saves=20` | runs of each question; `name=count` sets one, such as `walk=20`. A wrong name lists them all |
| `--load-seconds=`, `--grace-seconds=` | `30`, `10` | how long the schedule lasts, and how long after it the cutoff comes |
| `--write-every=`, `--read-every=` | `250`, `100` | milliseconds between two planned writes, and two planned reads |
| `--reserve-disk-gib=`, `--reserve-memory-gib=` | `5`, `1` | it stops when less than this is free |

**Stages**: generate → first operation of a new process → questions → reads and writes on a fixed schedule → save until another process finds it → backup. Then the database is removed, and the one with backslashes is generated and asked. Run nothing else meanwhile.

**How each table grows.** S, M and L hold byte for byte what `scale.bench.mjs` uses. Any other size follows `floor(Sessions ÷ divisor)`:

| Data | Size | Reason |
| --- | --- | --- |
| Sessions; those of the largest project | the number asked for; ÷5 | this is what grows, with the same skew between projects |
| events, changed files, decisions | 10, 20 and 0.1 per Session | proportional: a longer history does not make one piece of work larger |
| Knowledge; that of the largest project | ÷5; ÷20 | proportional: it builds up with the work |
| evidence, Knowledge feedback | one per 5 Sessions; fewer than 120 per project | evidence is proportional; feedback is a fixed sample |
| Knowledge pages | ÷50 | proportional |
| page versions | 10 (S), 50 (M), 200 (L and up) per page | fixed from L: 200 edits of a page are ten years of use, and more would outweigh the Sessions |
| outstanding items, Session links | ÷2, ÷10 | proportional |
| cleanup, report and backfill requests | ÷50 each | proportional |
| Knowledge candidates | Knowledge ÷10, at least 400 | proportional; the floor fills the fixed read windows at every size |
| Agent read audit | ÷10, at most 5,000 | the product keeps 5,000 |
| projects; files and events of the wide Session | those of the largest tier not above the size, fixed from L | neither follows the total |
| control group | 202 Sessions, the same at every size | see below |

**Batches**: the WAL file grows with a transaction and cannot be reset before it ends ([SQLite](https://www.sqlite.org/wal.html)). The generator therefore commits in batches, each starting on an empty WAL. With w the WAL's size, C the connection's page cache, u what the last unit (a Session with its events) wrote and B = 64 MiB:

```text
written in this batch ≤ w + C, and it commits at the first w ≥ B − C  ⇒  batch < B + u
```

Batched and unbatched files are equal table by table (`tests/storage/scale-rig-data.test.ts`). The derived data is built in the product's own slices.

**Control group**: more history and more hits are two things. `lib/scale-targets.mjs` puts the same 202 Sessions in a file of any size, spread over the whole time: a rare word once, a word only in verification gaps once, and a word and a file with 200 hits. Their questions find the same rows at every size, so only the history around them can slow them down; the hits of `growing hits` follow the size. Every answer is compared with the hits it has to have, and another number exits 1. The Sessions list does not search verification gaps, so that word is expected 0 times there and once in recall.

**Fixed schedule**: operation i is due at start + i × interval whether or not the one before it is done, and its wait counts from then. Waiting for an answer before sending the next leaves out the requests that would have come during a stall (coordinated omission, see [wrk2](https://github.com/giltene/wrk2#readme)).

- `wait` = received − planned, what a user waits; `queue` = sent − planned; `processing` = received − sent. One process makes all three marks on one monotonic clock.
- An operation that met a lock and was sent again is the same one, from its first planned time. The time of a write holds no query.
- At the cutoff, planned = unsent + unknown + succeeded + failed. What is unknown is looked up by its own id once the writing process has ended (`unknown, done`). An operation without an answer counts with its wait until the cutoff, a lower bound.
- `delayed` counts the operations sent after the next one was due.

**Saved until found**: `committed` runs from the send to the commit. The other three run from the commit: the receipt arrives, another process reads the row, the background work has caught up (all derived data is current). That process then searches the list and recall, and each has to find exactly one. It looks every millisecond, so the error is about 1–2 ms.

**Samples**: no p95 below 20 samples and no p99 below 100, only the median and the maximum.

**Limits of the numbers**: one sample a second misses shorter peaks. On Linux the temporary files SQLite has already unlinked count; on macOS and Windows only those that still have a name do, and Windows gives no process memory (0). The first operation of a new process has empty caches in the process and its connection, not in the operating system.

### 問題重現（E4）

每個階段宣稱修好的問題，都要在 `tests/redesign/issue-repros.json` 有一筆重現：只用基準版（`3028c80a`）就存在的 API 寫成的 vitest 測試，在基準版必須「因斷言失敗」，修好之後在分支通過。測試檔可以在任何 vitest 專案裡（storage、Web、server、MCP…）：還沒修好的放在 `tests/redesign/open/`，不屬於任何套件的 `pnpm test`；修好的放在 `tests/redesign/fixed/`（storage 專案納入），或直接是某個專案自己的測試檔（例如 B10 的 `tests/web/stores/timeline-pages.test.ts`）。重現由下面的腳本執行：

```bash
pnpm run verify:repros                           # 全部階段：基準版失敗（斷言）且分支通過 → proven；CI 這樣跑
pnpm run verify:repros -- --phase 1              # 只跑一個階段
pnpm run verify:repros -- --phase 1 --base-only  # 只檢查基準版必須因斷言失敗（階段開始前）
```

腳本用 `prepare-base.mjs` 的基準建置，把測試檔（以及測試檔與其設定直接或間接引用、基準版沒有的 helper）複製進基準 worktree 單獨執行，並用 vitest 的 JSON 報告判斷：失敗訊息必須是 `AssertionError`；`TypeError`、找不到模組、型別錯誤都算「未證明」。每一筆 vitest 重現都在 `pnpm test` 執行它的那個專案設定下執行：腳本開始時對每個 `vitest.config.ts` 執行一次 `vitest list --filesOnly`，取得各專案納入哪些檔案；沒有專案納入的檔案歸根目錄的 `vitest.config.ts`（core、shared 等沒有 `--config` 的套件也是這樣跑），被兩個專案納入則拒絕。在基準版執行時，分支的那份設定以 `vitest.repro.config.ts` 放在基準版設定的旁邊，所以兩邊用同一套 plugin、環境、setup 與 alias，只有產品原始碼不同；執行完移除。重現的測試檔必須是基準版沒有的路徑（否則判為未證明），移除複製的檔案後基準 worktree 保持原狀。只用 storage 專案時用 storage 的部分建置；其他專案或瀏覽器重現會安裝並建置整個 workspace。`kind: "harness"` 的項目只列出，由審查者決定是否接受；`kind: "e2e"` 見下文。階段 1 的修正完成之前，分支一側會顯示「fails on base; not fixed on the branch yet」，這是預期的。

### 基準（CI 執行器）

量測環境：GitHub Actions `ubuntu-latest`（Ubuntu 26.04，映像 20261122.9.1）、Node.js 24。數字取自 run 46877220151、commit 2fb14061 的工作記錄：S 與 L 取自 `Scale tiers S and L`，M 取自 `Scale tiers S and M`；`knowledge.search.compact` 取自該工作的重測。CI 的 JSON artifact 無法在開發環境下載，所以基準以記錄中的案例表為準；之後的執行用 `scale-compare.mjs` 直接讀記錄檔（見下）。本機數字只作為排查時的對照。

| 項目 | S | M | L |
| --- | ---: | ---: | ---: |
| 產生資料庫（秒） | 1.9 | 5.3 | 48.1 |
| 索引追趕（秒） | 2.2 | 10.4 | 51.3 |
| 檔案大小（MiB） | 85.8 | 360.5 | 2226.5 |
| 行程 RSS（MiB） | 195 | 418 | 386 |
| `finalizeSession` 交易 p90（ms；當時上限 50，現在只印出） | 3.53 | 4.42 | 7.75 |

| 案例 | S p90 ms | M p90 ms | L p90 ms | L／S | S 列數 | L 列數 | S 位元組 | L 位元組 | 已知違規（階段、issue） |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `sessions.list` | 0.63 | 0.84 | 1.44 | 2.3× | 21 | 21 | 46,058 | 46,224 | — |
| `sessions.list (page 40)` | 1.69 | 1.91 | 2.41 | 1.4× | 21 | 21 | 45,976 | 46,172 | — |
| `sessions.list (all projects)` | 11.0 | 45.0 | 203 | 18.5× | 21 | 21 | 45,974 | 46,160 | 階段 3 #659 |
| `sessions.list (query)` | 72.8 | 274 | 1,474 | 20.2× | 837 | 16,387 | 51,573 | 178,419 | 階段 2 #659 |
| `session.detail` | 0.58 | 0.51 | 0.56 | 1.0× | 13 | 13 | 3,210 | 3,258 | — |
| `knowledge.list` | 0.82 | 0.86 | 1.67 | 2.0× | 39 | 74 | 7,366 | 14,545 | 階段 3 #612 |
| `knowledge.search.compact` | 0.89 | 1.46 | 6.77 | 7.6× | 74 | 905 | 5,347 | 18,910 | 階段 3 #612 |
| `knowledge.history` | 1.09 | 1.12 | 1.07 | 1.0× | 105 | 105 | 57,330 | 57,330 | — |
| `outstanding.list` | 1.33 | 5.04 | 38.2 | 28.7× | 23 | 23 | 5,096 | 5,217 | 階段 3 #659 |
| `agentReads.list` | 0.50 | 0.57 | 1.22 | 2.4× | 21 | 21 | 2,609 | 2,609 | — |
| `graph (first page)` | 20.1 | 94.1 | 444 | 22.1× | 1,987 | 38,650 | 145,968 | 2,295,327 | 階段 2 #649、階段 1 #649 |
| `graph (next page)` | 20.2 | 92.5 | 440 | 21.8× | 1,987 | 38,650 | 145,953 | 2,295,313 | 階段 2 #649、階段 1 #649 |
| `graph (path search)` | 24.4 | 101 | 496 | 20.4× | 1,987 | 38,650 | 145,968 | 2,295,327 | 階段 2 #649（成長；列數只在 L） |
| `fileHistory (hot file)` | 3.89 | 29.6 | 123 | 31.6× | 559 | 8,219 | 39,825 | 525,930 | 階段 2 #658 |
| `fileHistory (cold file)` | 1.68 | 3.74 | 7.04 | 4.2× | 255 | 2,004 | 23,112 | 186,826 | 階段 2 #658 |
| `hotspots (all time)` | 383 | 1,907 | 15,101 | 39.4× | 120 | 120 | 33,738 | 34,104 | 階段 2 #658 |
| `hotspots (date range)` | 7.11 | 25.8 | 215 | 30.2× | 70 | 116 | 20,853 | 31,415 | 階段 2 #658 |
| `timeline (month)` | 1.59 | 19.2 | 50.6 | 31.8× | 134 | 2,478 | 16,058 | 295,008 | 階段 3 #659 |
| `timeline (year)` | 6.23 | 23.1 | 68.6 | 11.0× | 1,364 | 4,051 | 157,452 | 469,992 | 階段 3 #659 |
| `attention` | 129 | 359 | 622 | 4.8× | 5,362 | 9,179 | 299,244 | 516,457 | 階段 3 #654 |
| `dashboard.summary` | 13.8 | 57.8 | 294 | 21.3× | 9 | 9 | 13,812 | 13,880 | 階段 3 #659 |
| `knowledgePages.list` | 70.0 | 937 | 34,928 | 498.8× | 5,048 | 100,240 | 266,036 | 5,356,270 | 階段 3 #620 |
| `knowledgePage.versions` | 2.37 | 20.4 | 92.1 | 38.9× | 998 | 19,658 | 41,874 | 687,373 | 階段 1 #655 |
| `knowledgePage.context` | 3.86 | 27.3 | 131 | 34.0× | 1,108 | 19,728 | 58,910 | 664,550 | 階段 3 #620 |
| `getContext (task)` | 79.9 | 690 | 12,851 | 160.8× | 6,248 | 111,366 | 369,408 | 3,669,135 | 階段 3 #659 |
| `recall` | 17.1 | 65.8 | 331 | 19.4× | 6,107 | 118,913 | 260,017 | 5,116,059 | 階段 2 #659 |
| `relatedWork` | 4.46 | 26.6 | 44.8 | 10.0× | 294 | 4,287 | 103,418 | 1,502,935 | 階段 2 #658 |
| `report (year)` | 142 | 706 | 4,704 | 33.2× | 3,450 | 24,793 | 724,584 | 1,422,213 | 階段 3 #659 |
| `candidates.context` | 2.70 | 3.86 | 7.68 | 2.8× | 346 | 395 | 19,374 | 22,153 | — |
| `agentReview.pending` | 4.57 | 17.4 | 116 | 25.3× | 594 | 18,052 | 139,666 | 4,435,015 | 階段 3 #659 |

讀表時注意三件事：

- 「已知違規」欄列出的案例就是後續階段要消除的成長：L／S 比值大、列數隨資料量成長，都是從 SQLite 讀回整批資料再於 Node.js 過濾的結果。比值小於 3 且沒有列入名單的案例，在 L 級仍然有界。
- `sessions.list`、`session.detail`、`agentReads.list`、`outstanding.list` 、`knowledge.history`（1.8.0 起兩份清單各自以游標分頁）、`candidates.list`、`agentReview.reviewedKnowledge`、`timeline`（1.8.0 起以游標分頁）、`knowledgePage.versions`（1.8.0 起只讀版本摘要，見「門檻」）與圖譜的後續頁（1.8.0 起是一條 keyset 走訪，`graph.page`、`graph.page (all projects)`）的列數不隨歷史成長，有 `READ_BUDGETS` 項目；`graph (first page)` 只剩首頁 totals 的不重複檔案數成長（階段 2）；`outstanding.list` 在 L 級的 p90 成長（頁面總數要計算全部待處理項目）已列入已知違規，階段 1 處理。
- `getContext (task)`、`knowledgePages.list`、`hotspots (all time)` 在 L 級分別需要約 10 秒、27 秒與 11 秒，是階段 2 與階段 3 的主要對象。

## 等價性與有效性證據（1.8.0 分支）

後端重新設計的每個階段都要證明讀取路徑「有界、正確、沒有變慢、問題真的修好」。證據由 `packages/storage/bench/equivalence/` 的 harness 產出，不在 `pnpm test` 或 `main` 的 CI 內，只在分支的 `scale-bench.yml` 工作 `equivalence` 執行。

「舊路徑」不是留在程式碼裡的舊 SQL，而是 `main` 上固定 commit 的建置（`base-ref.json`，目前是 `3028c80a`）。它在自己的子行程、自己的資料庫副本上執行；分支的建置在另一個子行程、另一份相同的副本上執行（並自行升級結構）；第三個子行程用暴力 SQL 算出獨立的「基準事實」。三方各自只回傳記錄 ID 與數字，由 `classify.mjs` 分類每一個差異，只有 `expected-differences.json` 列出的類別、且筆數完全相符才允許。

三個子行程在同一個「現在」讀取：`run.mjs` 以 `WI_EQ_NOW` 傳入，`child.mjs` 在載入任何建置之前把全域 `Date` 固定到這個時間點（`lib/work-baseline.mjs` 的 `pinClock`，之後隨實際經過的時間前進），舊版建置自己呼叫 `Date.now()` 或 `new Date()` 時也一樣。合成資料庫在固定的時間軸上，所以 `run.mjs` 產生資料前先把自己的時鐘固定在 `FIXTURE_NOW`（2026-12-01 12:00 UTC，與規模 bench 相同），子行程用產生完成當下的時間；結果不隨執行的日期改變。id 也是：`run.mjs` 在每一層產生資料前各呼叫一次 `seedRandomUuids(seedOf(層))`（`seedOf` ＝ 固定基數 `0x5eed` 加上該層在 `TIERS` 的位置，一般模式與端點模式共用），不變式是「一層的夾具只由該層的種子決定」：同一層單獨跑，或和其他層一起跑，ids、列序與所有量測輸出都相同；時間戳不在此列（一般模式的時鐘隨實際經過的時間前進，端點模式的邏輯時鐘整個行程共用一個），`database_id` 由 SQL 的 `randomblob` 產生、種子控制不到，也不在此列；`ORDER BY id` 的選取器（例如 `knowledgePageTarget`）因此每次選到同一筆。Scale bench 一層一個子行程、各設一次種子，本來就符合。案例可用 `daysAfterNow` 在同一條時間軸上晚幾天讀取：`getContext (task, a week after the last candidate request)` 在 `FIXTURE_NOW` 後 8 天讀，這時 7 天沒有要求 Knowledge 候選的提示會出現。真實資料副本的「現在」是複製當下的實際時間，三個子行程共用。

### 建置舊版

```powershell
node packages/storage/bench/equivalence/prepare-base.mjs     # 建到 node_modules/.cache/wi-base/<sha>/，已建好就直接回傳路徑
$env:WI_EQUIVALENCE_BASE_ROOT = "<已建好的 main 檢出路徑>"      # 改用現成的建置
```

### 合成資料庫的比對

```powershell
pnpm run test:equivalence                                              # W、S、M 三個層級，與 CI 的 equivalence job 相同
node packages/storage/bench/equivalence/run.mjs --check --tier=S,M     # 尚未轉換的分支：S、M 只有 ledger 內的列不是 equal
node packages/storage/bench/equivalence/run.mjs --tier=S --reveal <案例名稱>   # 只在合成資料庫可用，印出雜湊後的 ID 數量
```

`--tier` 可為 `W`（每個固定視窗都被超出一個已知數量的小型資料庫）、`S`、`M`。命令列是封閉集合（`parseRunArguments`）：每個參數都必須是已知的旗標、需要值的旗標都有值，否則在準備任何 build 之前就以 1 結束，不會退回預設值：`--tier=` 空值（沒有任何層級會被比對）、`--real-copy` 後面沒有路徑（會改跑合成資料並把它當成真實副本的證據）、`--cases=` 空值、不認得的旗標都是錯誤；封閉集合也含依賴：`--time` 要計時真實資料庫的副本，所以沒有 `--real-copy` 時同樣以 1 結束，不會被接受卻什麼都不做。`--time` 模式中，任何一個 build 試著計時但沒有取得時間的案例（讀取拋錯，三個 build 都要有值才能比）算一個失敗，並印出哪些 build 沒有；沒有任何案例被計時也算失敗。輸出每個案例一行，欄位是舊路徑／分支／基準事實的列數與各差異類別的筆數；`forbidden` 欄不為 0（`new_dropped`、`new_extra`、`order_changed`、`fact_wrong`、`truth_disagrees_base`、`new_duplicated`）或與 ledger 的筆數不符時，`--check` 以非零結束。`old_extra` 是 `old_dropped` 的反面：舊路徑回傳了基準事實裡不該有的 ID，分支不再回傳；它和 `old_dropped` 一樣要列在 ledger 才允許。有基準事實時，舊路徑有、分支沒有、事實也沒有的 ID 只算 `old_extra`，不算 `new_dropped` 或 `truth_disagrees_base`。有位元組預算的讀取（`getContext`）另標出每個 ID 所在的區段，並帶上回應能證明是預算刪掉的部分。預算從每個區段的尾端一筆筆刪，每刪一筆就把它的 ID 列進該區段的省略（前 3 個列在 `ids`，其餘只計入 `moreIds`）。省略的 `count` 不能當成預算刪的筆數：近況 Session 的 `count` 也算進因為已列在 `relevant.sessions` 而去重的筆數（記在 `duplicates`），待結項的省略筆數是「總數減顯示數」推算出來的，相關 Knowledge 的 `count` 還混了其他原因省略的筆數。分類規則分四點：

- **`relevant.sessions`、`recentSessions`、待結項（s／r／o）**：這三個區段的 `ids` 與 `moreIds` 只有預算刪除會寫入，投影直接取「列出的 ID 數加 `moreIds`」當預算刪除筆數。同一區段裡一方顯示的是另一方的開頭、多出的尾端它一筆都沒有顯示，而且它的預算刪除筆數正好多出尾端的筆數，才算 `budget_moved`。
- **相關 Knowledge（k）**：沒有這樣的數字，投影帶上省略列出的 ID（`ids` 與 `entries`）、`moreIds`，以及同一個回應 `conventions.items` 列出的 ID（`attachConventions` 把慣例從省略拿掉，但記錄仍在回應裡；拿掉的正好是 `conventions.items` 最後列出的那些）。尾端每一筆都列在其中之一、沒列出的筆數不超過 `moreIds`，才算 `budget_moved`。省略裡混入排名之外的路徑指標、被刪的近期路徑 Knowledge、被忘掉的指標，只發生在 `paths` 焦點，所以 `getContext (paths)` 的 Knowledge 不帶這項證明，少一筆就是 `new_dropped`。
- **`getContext (paths)` 的 `relevant.sessions`**：回應的省略數是「符合而沒顯示」的總數，不只預算刪的。符合的 Session 有幾個由 `select` 從資料表算出，省略數超過「符合數減清單長度（5）」的部分就是預算刪除筆數：少列一筆，省略數必須多一，否則算 `new_dropped`。
- **數字（facts）**：只比不受預算影響的量。總數，以及每個區段的「顯示加預算刪除」：待結項是預算刪除前列出的那一頁；近況 Session 是去重之後、預算刪除之前的清單（去重的筆數在 `duplicates`，不算進來）；相關 Session 是預算刪除之前的清單。所以一頁或一份清單少列一筆、多去重一筆，即使預算已經刪到它之下、顯示的記錄兩邊相同，也是 `fact_wrong`。
- **仍然禁止**：區段開頭或中間少了記錄、兩方各顯示對方沒有的記錄、尾端少了一筆而回應沒有證明是預算刪的（包括近況 Session 被去重、慣例既不在相關 Knowledge 也不在 `conventions.items`），仍算 `new_dropped`／`new_extra`；`budget_moved` 也要列在 ledger 才允許。

刪錯區段或多刪一筆時每個區段仍是合法的尾端，分類器看不出來，由 `tests/storage/context-budget-trim-order.test.ts` 固定刪除順序與停止點。分支在回應多一個欄位（例如 36 字元的 `completeness`）時，預算邊緣的最後一筆會被擠到省略清單，這是預算的正常行為，不是遺失。

合成資料庫跑完後（沒有給 `--cases` 時），harness 另外做一次格式檢查（E5 檢查 3(c)）：用分支建置匯出一份小檔（`formatVersion: 2`），再用舊版建置匯入一個新資料庫，舊版必須拒絕（`invalid_input`），資料庫檔案的位元組不變。輸出一行 `format check: export version 2, base refused 1, base unchanged 1`，任一項不符時 `--check` 以非零結束。程式在 `format-check.mjs`。

W 資料庫由 `packages/storage/bench/lib/synthetic-window.mjs` 以舊版建置產生：單一頁面 60 個版本、2,001 筆含 appliesTo 的 Knowledge（最舊一筆是唯一符合 `src/special/widget.ts` 的）、50 個 Session 共用同樣 18 個檔案加一條 Session 連結、51 個 Session 的專案（最舊的中繼 Session 連接兩個檔案）、兩個路徑與次數與時間完全相同的專案（hotspot 平手）、120 筆待辦、一份有 31 個呈現版本的報告、一個有三則 Agent 決策（兩則已審核）的 Session、一筆經 Agent 審核確認的 Knowledge、一筆各有 121 筆 audit 與 121 筆確認紀錄的 Knowledge（時間兩兩相同）、一個有 261 筆待審核與 211 筆已拒絕候選的專案（建立時間兩兩相同，拒絕時間與建立順序相反）、211 筆仍有效的 Agent 確認（處理時間兩兩相同）、一個專案的 3 個 Session 各缺驗證結果（未執行、未提供）或檔案清單（沒有確認），沒有任何檔案路徑，落在 2026-07，讓 `previewMetadataBackfill` 與 `countMetadataBackfillFollowUps` 有資料列；`timeline (window)` 讀這些規則所在的月份，Knowledge 事件超過 2,000 筆。最後三個案例會寫入副本：`decisions.rewrite` 改寫一則已審核決策並刪掉另一則（#661）；`feedback.withdrawThenImport` 與 `links.removeThenImport` 先匯出副本的專案，再撤回那次確認或移除連結，然後把剛才的匯出檔用「較新者優先」匯入回來，代表另一台電腦還保留著舊狀態（#662）。這三個案例不計時。`truth.mjs` 只用唯讀 SQL 從資料表算出「資料實際上有什麼」；分支與舊路徑都沒轉換時，這些列會顯示為 `both_missed`／`both_duplicated`（版本 10、appliesTo 1、overlap 1、圖邊 591、路徑 1、hotspot 重複 2、全選 1）。

基準事實另有兩個欄位，只有它能用。`ordered: true` 表示它的 `ids` 就是正確順序：順序由它單獨判定，分支放錯位置是 `order_changed`（禁止），兩個版本錯得一樣也算；舊路徑放錯而分支放對是 `order_corrected`。`covers` 列出它負責的段落；其他段落的列沒有基準事實，只和舊路徑比（例如開工脈絡裡依位元組預算截斷的清單，差異必須等於答案自己說的截掉筆數，才是 `budget_moved`）。提醒與可信度的基準事實在 `waiting-truth.mjs`：上次確認、質疑、最新變動、提醒的順序，以及合併後每一列代表哪幾則（每則提醒恰好在一列裡，各列筆數加總等於總數）。資料裡有這些規則沒涵蓋的情況（例如已收起的提醒）時它會丟錯，不會猜。

`expected-differences.json` 是 ledger：每個案例有 `issue`、`why`、`allowed`，以及 W／S／M 各層級必須「剛好」出現的筆數 `exact`（寫的是 Phase 1 修好之後的狀態）。分支尚未轉換時，這些列會顯示為 `both_missed`／`both_duplicated`，`--check` 因此以非零結束；失敗的列恰好是 Phase 1 要修的列，輸出就是 E2 的「前」。CI 的 `equivalence` job（`scale-bench.yml`）跑同一個指令；它每次都從 `base-ref.json` 的 commit 重新建置舊版（約 10 秒），沒有另外快取。

### 回應主體的比對

投影（`ids` 與少數 `facts`）只說回應有哪些列，列以外的欄位（標題、摘要、`projection.view`、匯出的 Markdown、`completeness`）是回應的主體。合成層級（W、S、M）另外比主體：`child.mjs` 帶 `--body` 時記下讀取期間 store 每個方法的回答（`endpoint.mjs` 的 `recordCalls`），讀取結束後才算成「欄」（`body.mjs` 的 `columnsOf`）。寫入案例（`WRITE_CASES`）、真實資料副本、`--endpoint` 與 `--time` 不比主體。

這個閘門保護的是「本版改到的回應欄位」：新增、移除、改值或改順序的欄位，都必須在 `body-differences.json` 有一條說明。它不保護遮罩（redaction）本身：合成資料裡沒有任何被遮罩過的文字（W、S、M 的回答裡 `[REDACTED:` 出現 0 次），遮罩的內容由產生遮罩的程式自己的測試負責。

- **欄**：路徑 `g` 把陣列索引寫成 `[]`（一個案例的主體是各次呼叫回答的陣列，所以路徑都以 `[]` 開頭）；鍵是識別字時寫 `.鍵`，其他鍵寫成 JSON 字串 `["a.b"]`，所以 `{a:{b:1}}` 與 `{a:{}, "a.b":1}` 不會共用路徑。`column(x, g)` 是 `x` 在 `g` 的所有節點依文件順序排列，每個節點記「父節點在父路徑的序號」加上「種類（物件、陣列）或值的正規化 JSON（`lib/work-result.mjs` 的 `canonicalJson`）」。含換行的字串是種類為「文字」的節點，它的欄位是各行 `#1`、`#2`…：一份 Markdown 只改一行時，差異落在那一行，其他行照樣比。兩份回答相等，等於每一欄都相等。子行程每欄只輸出一個加鹽的 16 位雜湊，輸出量跟欄位數有關，跟列數無關。
- **判定**：`D(a, b)` 是兩邊不同、而且沒有更上層的欄不同的路徑。`h_b(g) = sha256(canonicalJson(mask_P(本版回答在 g 的子樹)))`，實作是對 g 與 g 以下每一欄的（欄、欄雜湊）依欄排序後取 sha256；`E` 是 `body-differences.json` 裡這個案例列給這個層級的路徑，每條記每個層級的 `h`（`digests`）。每個案例、每個層級必須 `{(g, h_b(g)) : g ∈ D} = E`，而且易變路徑的值都符合形狀。所以列在 E 的路徑以下的任何一個字元改變，`h` 就變、閘門就紅。走訪回應一次，成本 O(回應大小)；每個 D 路徑再算一次 g 以下的欄，量到 M 層約 1 毫秒。
- **易變路徑**（`body.mjs` 的 `VOLATILE`，記作 P）：值跟著讀取當下的時鐘走的路徑，目前七條：四個 getContext 案例的 `clock.serverTime`、兩個 getKnowledgePageContext 案例的 `reviewToken.payload.t`、previewProjectDataImport 的 `planDigest`。遮罩之前先檢查值的形狀（例如「是這次讀取期間的時間點」），所以把一個不跟時鐘走的欄位列進來會因形狀不符而失敗。P 只遮最小的易變單位：review token 先由 `DECODERS` 拆成 `version` 與 `payload`，只有 `payload.t` 被遮，其餘欄位照比。這張表不放預期改變；P 的路徑可以同時是 E 的路徑（本版有這個欄位、舊版沒有）。
- **預期差異**（`body-differences.json`）：本版刻意與舊版不同的路徑，逐案例列出 `tiers`、`issue`、`why`。新增或移除欄位的改動要在同一個 commit 手動加上對應條目，審查時看這個檔案的 diff。

失敗訊息有五種：`body unlisted <路徑>`（有差異但沒列）、`body stale <路徑>`（列了但沒有差異）、`body digest <路徑>`（列了、有差異，但子樹的 `h` 與記錄的不同：差異的內容變了）、`body shape <路徑>`（易變路徑的值形狀不符，或 review token 拆不開）、`body unused <路徑>`（易變路徑在兩邊的回答都不存在）。

**審查 E 與 P。** E 的每一條要回答三件事：這個差異是哪個 commit、為什麼來的（`why`，要能用 `git log -S` 追到，追不到就寫搜尋了什麼）、對應哪張卡（`issue`；沒有 issue 的條目不能記 `h`）。P 的每一條要回答：值為什麼跟讀取當下有關、形狀是什麼（`SHAPES`）。改了本版的回應之後，先跑 `--check` 看哪些路徑紅（`unlisted`、`digest`），逐條確認差異是有意的，再用 `node packages/storage/bench/equivalence/run.mjs --record-digests --tier=W,S,M` 更新 `h`：它只改既有條目的 `digests`，不新增條目，遇到沒有 `issue` 的條目、或有 `digest` 以外的問題就什麼都不寫；它對每個改變的 `h` 印出舊值與新值的前 12 碼、`issue`、舊版與本版在該路徑的值樣本，審查時看這份輸出與 JSON 的 diff。不可為了讓閘門綠而加條目：新條目要有 `issue` 與可追的 `why`。

比不到的地方只有一處：被遮罩的 P 路徑的值（只守形狀；`reviewToken` 只遮 `payload.t`，其餘欄位照比）。E 的路徑與只有本版有的欄位，現在由子樹雜湊守住內容。遮罩內容本身（例如 `[REDACTED:`）不在這個閘門的範圍。P 的值靠讀取工作量帳本的 `result` 雜湊（見「讀取工作量」，它把本版整份回答固定在上次記錄的值），但只限它有的讀取與夾具實際產生的值：夾具沒產生的值（例如沒有時區紀錄時的日期行附註）兩邊都守不到。

#### 合成資料的確定性

主體比對的前提是：同一個建置、同一個生成器產出的回答逐位元相同，除了 P 的六條。合成資料原本每次執行都不同，有四個來源，都在根因處固定，沒有靠擴大 P：

| 來源 | 固定的方式 |
| --- | --- |
| 時鐘跟著真實經過時間走（每次的毫秒不同，`session.revision` 這類雜湊 `updated_at` 的值也跟著不同） | 每個層級用邏輯時鐘（`pinClock(FIXTURE_NOW, { logical: true })`，每讀一次時鐘前進 1 毫秒），從層級自己的起點開始；`child.mjs` 帶 `--body` 時也用邏輯時鐘 |
| `change_revisions.database_id`（遷移用 `randomblob` 寫入，cursor 綁著它） | 產生資料後改成常數（`run.mjs` 的 `SYNTHETIC_DATABASE_ID`） |
| 專案根目錄（每次是新的暫存目錄，隨機名稱；不論 `TMPDIR` 多長都補到 128 個字元，`fixtureRoot`，因為預算按存下的長度計） | 回答裡出現這個目錄的文字，在欄裡寫成 `@root`；回答本身與真實路徑不改 |
| 子行程的雜湊鹽（每次隨機） | 合成模式用固定鹽（`SYNTHETIC_SALT`）；真實副本模式維持每次隨機 |

只有合成模式（`--tier=W,S,M` 與 `--determinism`）改了；真實副本模式（`--real-copy`）、計時模式（`--time`）與端點模式（`--endpoint`）的程式路徑沒有改。

**確定性不變式（阻擋型）**：`node packages/storage/bench/equivalence/run.mjs --determinism --tier=W,S,M [--node=<Node 執行檔>,…]`。每個層級獨立產生兩份資料（各在新的暫存目錄），舊版與本版各讀每份資料一次（每個 Node 一次，每次用各自的副本），讀取案例在 P 以外的每一欄都必須相等，否則列出 `<build> <案例>: <路徑> differs between …` 並以非零結束；讀取案例數為 0 也是紅。`--node` 指定額外的 Node 執行檔：驗收時給 24.24.0 與 26.14.0，與目前執行的 26.15.1 一起比；CI 的 equivalence job 只有一個 Node，所以在 CI 只比兩份獨立資料。它是 `pnpm run test:equivalence` 的第二段（接在 `--check` 之後），放在 `.github/workflows/equivalence.yml` 的 `Equivalence on tiers W, S and M` 步驟裡。成本：每層 2 次產生資料，加 2 × (1 + Node 數) × 2 個子行程，見本卡報告的實測。

### 端點證明：冷讀工作量模式（`--endpoint`）

回答的問題是「在 Equivalence 的案例母體上，候選的冷讀工作量是否不劣於錨點（1.7.33）」。它是 Equivalence 的一種執行模式，用同一份案例表、同一份 `base`／`branch` 呼叫與同一份獨立真值，不是第二套機制；逐提交的驗證與大量星號 glob、30,000 筆 Knowledge 這類壓力夾具仍由讀取工作量帳本（`read-paths.bench.mjs --work`）把關，本模式不宣稱它們的端點數字。

```powershell
$env:WI_EQUIVALENCE_BASE_ROOT = "<已建好的 1.7.33 檢出路徑>"   # 錨點
node packages/storage/bench/equivalence/run.mjs --endpoint --tier=W,S,M [--check] [--cases=名稱|名稱]
```

**程序（每個層級）。** 錨點播種一份來源，checkpoint（TRUNCATE）後算 SHA-256 並設為唯讀，這就是封存。每次使用都是一份新副本，複製後驗 SHA-256，不相等就中止。候選拿一份與錨點逐位元組相等的副本（相等檢查在升級前）開庫一次，這就是正式升級；升級後的檔案再封存一次。每個「案例 × 層級 × 版本」用兩份新副本、兩個新行程，每個行程只跑一次完整案例，不預熱、不先跑別的案例。播種、升級、開庫、選取輸入、`prepare`、真值查詢與結果序列化都在量測窗外；窗內只有讀取，而且多頁案例讀到「沒有下一頁」為止（`context.exhaustive`，不受 `WALK_LIMIT`、頁數上限截斷，頁回傳零筆卻說還有下一頁則報錯而不是空轉）。只裝一個探針（HEAD 的 `withProcessReadProbe` 與該建置自己的 appliesTo 預算探針）；本模式不裝 `installReadProbe`，`--time` 不變。

**向量。** `executions`、`rows`（已扣掉 `sortedRows`）、`sortedRows`（計畫推算值，獨立成一個分量）、`aggregatedRows`、`bytes`、`vmSteps`（Node 26.8 起才有，沒有時兩端都沒有這個分量）、`changes`、`appliesToUnits`、`ftsSegments`。牆鐘在窗內另記，不進判定式。所有量到的分量都逐分量比較、都列出，包含 `appliesToUnits`；本模式不輸出比值，也不替 Up 歸因。

**決定性。** 宣稱的只有向量：同一版本、同一夾具跑兩次，向量的每個分量（牆鐘除外）逐位相等，沒有宣稱兩次執行的答案相同（只判定第一次執行的答案，記為已知限制）：`randomUUID` 用固定種子，每一層各設一次（id 的順序決定 B 樹形狀，也就決定 `vmSteps`；沒有固定時兩次執行的 `recall` 會差幾百步），時鐘用邏輯時鐘（每讀一次前進 1 毫秒，起點是 `FIXTURE_NOW`），所有行程讀同一個「現在」。冒煙測試連跑兩次比對。

**判定式。** 端點模式只回答一件事：同一請求、同一份資料，候選與錨點的冷讀工作向量各是多少，以及逐分量的差異。正確性一律交給 Equivalence，端點模式內沒有其他正確性判定。帶寬為 0：

`同一讀取範圍 ⇔ sorted(ids_錨點) = sorted(ids_候選) ∧ (open_錨點 = open_候選 ∨ (marker ∧ ¬open_錨點 ∧ open_候選))`，`marker ⇔ 帳本對該案例、該層的 exact 登記了 marker_added`

`可比較 ⇔ 同一讀取範圍 ∧ (∀r ∈ {a1, a2, h1, h2} : uncounted(r) = ∅ ∧ W(r) 存在) ∧ W(a1) = W(a2) ∧ W(h1) = W(h2)`，相等是 `COMPONENTS` 每個分量逐一相等（沒有值也要兩次都沒有）；報告的向量與被判定的答案都取 a1、h1。

`見證(c, t) ⇔ state_t = compared ∧ hit_t ∧ direction_t = down`，`已證明(c) ⇔ |{t : 見證(c, t)}| ≥ 2`，`宣稱(c) ⇔ ∃t : direction_t = down`，`未證明(c) ⇔ 宣稱(c) ∧ ¬已證明(c)`；`hit_t ⇔ |ids_候選| > 0`其中 `hit_t ⇔ |ids| > 0`，而 `ids` 是答案的列（不變式 I'，見下一段）。

- 每一格先跑 Equivalence 自己的 `compareRuns`（`classify` 與 `judge()` 對 `expected-differences.json` 的 exact／allowed 判定，用兩端各自第一次執行的結果與錨點的真值），一律先跑，沒有任何提早結束：該格的任何一筆問題（`forbidden:*`、`count:類別:帳本數:實測數`、有真值查詢卻沒有真值的 `missing:truth`）都是待補證據 `result` 並計入 red。窗內有 uncounted 時答案照樣取出並判定（`measureWindow` 把答案連同 uncounted 一起交回）。有答案而沒有判定結果是 harness 錯誤，也是 red。候選對某案例一律回 0 筆、少一列都是 `new_dropped`，不論工作量降了多少、也不論格上其他條件如何都是紅的。紅的格使整個執行的結束碼為 1，不論有沒有 `--check`（`--check` 在端點模式只被接受）。
- 同一讀取範圍由兩端的答案判定，不看呼叫簽名、參數名或分頁方法名：窗內投影的 id 多重集合相等，而且完整度旗標相等，或是帳本對這個案例、這一層的 `exact` 登記了 `marker_added`，且是候選加了標記（錨點沒說還有後續、候選說了）。完整度旗標是整次讀取的一個布林：任何一個方法的最後一次回應在任何深度仍說還有後續（`completeness` 為 partial、`pageInfo.hasNext`、游標）就是 true，不逐方法比較，因為頁碼讀法與游標讀法呼叫的是不同的方法，逐方法比較會把呼叫簽名帶回來。頁碼 API 與游標 API 讀到同樣的列就可比較。帳本登記了 `marker_added` 的案例與層級（資料來自帳本，程式裡沒有案例名稱），候選說「還有後續」而錨點沒說，只要列相同就進入比較；反過來（錨點說還有後續、候選沒說）不是加了標記，不接受，格上印出依據（`compared on the same rows although the completeness differs, because the ledger registers marker_added ... (#612)`）；候選的標記數量本身已由帳本的 exact 計數判定，不另開一道閘門。答案不同的格是 `no_equivalent / answers_differ`：兩端工作向量與 Equivalence 的分類（`old_dropped` 等）照樣列出，不判方向。兩端必須讀同一個值的輸入（上傳預覽）由錨點產生並封存。
- 有 `uncounted`（窗內的 `exec`、窗外預建而窗內執行的語句）就是不可比較，不拿下界判定。候選不穩定（W¹ ≠ W²）是紅的，錨點不穩定是待補證據。
- 方向：逐分量 Δ = W_候選 − W_錨點；令 K = 兩端都有值的分量，F = {k ∈ K : Δ_k < 0}，R = {k ∈ K : Δ_k > 0}：direction = same（F = ∅ ∧ R = ∅）｜down（F ≠ ∅ ∧ R = ∅）｜up（F = ∅ ∧ R ≠ ∅）｜mixed（F ≠ ∅ ∧ R ≠ ∅）。只有一端有值的分量不進 K，不影響方向，在向量表以 `-` 列出。mixed 的格不是 Down：下降的分量列在格上，由人追查。Up 只列「哪些分量上升、各上升多少」（`up on executions +5, rows +3`），不輸出比值、不歸因：每個建置只量一次，固定成本與每列成本是 4 個未知數、只有 2 個觀測點，任何由平均成本推出的上界都會在某個方向判錯；為什麼上升由人逐格追查。
- 欄位差異只是報告，不是閘門：每格列出錨點的回應有、候選沒有的欄位路徑（陣列索引寫成 `[]`，輸出的路徑標方法名；候選多出的欄位不列）。式子：`lacks = ∪_{m ∈ M_錨點} (P_錨點(m) ∖ Q(m))`，P(m) 是方法 m 的回應的欄位路徑集合，兩端都呼叫 m 時 `Q(m) = P_候選(m)`，否則（候選用別的方法讀同一件事）`Q(m) = ∪_{m' ∈ M_候選} P_候選(m')`。所以兩個共同方法裡只有一個少回 `items[].title`，會列出；候選換了方法而欄位相同，不列。少回欄位而降低的工作也算 Down，格上會註明「降低可能來自不再回傳的欄位」。
- Down 已證明：宣稱與見證用同一個述詞，都看方向是 `down`。只有方向為 `down` 的格宣稱 Down，方向是 `mixed` 或 `up` 的格不宣稱，既不進已證明也不進未證明清單（上升的分量列在格上）；一個層級要作證，必須自己已比較、有命中、而且方向是 down，方向是 mixed、up、same 的層級作證不了，但也不否決別層的證明（`down, same, down` 仍是已證明）。靠帳本 `marker_added` 進入比較的 down 格可以作證。輸出對每個已證明案例印出見證層（`proven: recall (S, W)`）、對未證明的案例印出有作證的層，格表有 hit 欄（`hit`、`empty`、`none`），末尾給兩個案例數。兩端答案逐筆相同（錨點是參照，不另要獨立真值），ledger 判定通過（沒通過的格是紅的、不算已比較），而且至少兩個層級作證（命中是答案非空）。兩端答案都空的格是已比較，但沒有命中，證明不了 Down。`appliesTo` 三案在 W 層（2,001 筆）兩端都漏掉視窗尾端那一列（`both_missed`），依 2026-12-16 的裁決接受為 #612 的階段性行為，命中仍算，格上逐格註明。這三格在 W 層錨點不說還有後續、候選說 partial（`marker_added`），靠帳本對 `marker_added` 的登記進入比較（印出依據），不再是 `answers_differ`；`both_missed` 的註記照印。兩版同錯時這個證明看不出來，那是 1.7.33 就有的問題。命中是 `|ids| > 0`，所以投影的 `ids` 必須是答案裡的列（不變式 I'）：固定輸入時，`ids` 不是資料庫內容的常數函數，而且 `ids` 為空 ⇔ 答案沒有任何依賴資料的列。列是清單的項目、單筆紀錄的 id，或彙總答案的非零群組（`{k : count_k > 0}`，計數 0 沒有列）；輸入、固定標籤、上傳的 bundle 都不是列。找不到紀錄的讀取丟錯，丟錯也算一個值。EP-HIT-1 已修：`getSessionDetailForAgent (unchanged revision)`、`previewMetadataBackfill`、`countMetadataBackfillFollowUps`、`previewProjectDataImport` 原本的 ids 是輸入或固定標籤（命中恆真），現在分別是答案的 `session.id`、`items` 的 `sessionId`、非零的計數項、各處置（`additions`、`skipped`、`conflicts`、`updates`、`keptLocal`）下非零的表（`處置:表`）；`getSessionDetail`、`getSessionDetailForAgent` 的 full、completion、handoff 與 `exportReportPresentation` 的 id 本來就從答案讀出，符合 I'，寫入案例也依同一條。I' 靠人審，另用假 store 的測試逐案鎖住（空資料庫與非空資料庫各呼叫一次，ids 必須不同；計數全為 0 的讀取沒有命中、證明不了 Down）。`appliesTo` 在漏掉該列的那一層，兩端都沒有命中。記錄類案例（`getSessionDetailForAgent (unchanged revision)`）在資料為空時對應的是錯誤（讀不到那筆紀錄），不是空集合。夾具已補（W 層）：`previewMetadataBackfill` 與 `countMetadataBackfillFollowUps` 在 W 有 3 筆與 4 個非零計數，所以一般模式的 `empty on every tier` 不會觸發；不變式是這兩案的 ids 非空 ⇔ 資料庫有依賴資料的列（驗證缺口的 Session），W 夾具的 3 個 Session 各補一種缺口（未執行、未提供、檔案未確認）。S、M、L 層暫緩：生成器要補同樣的缺口 Session 會改動 Scale 的已記錄上限（`attention` 與 `fileHistory (hot file)` 的 rows），待裁決；在那之前這兩案在 S、M 仍是 `empty`，只靠 W 層命中，Down 最多只能列為未證明。只比身分、沒比回應主體的案例是 Equivalence 強度的問題，另案處理。窗外的第二次讀取（例如 `knowledgePage.versions` 的 `later`）端點模式不做、不進投影（`windowed`），由一般 Equivalence 比較驗。
- 每格恰好落在四類之一，原因取下列順序中第一個成立的：`result → missing → error（或 anchor_lacks_method）→ no_data → uncounted → unstable → answers_differ → compared`。四類是：已比較、錨點無相同行為（`answers_differ`、`anchor_lacks_method`）、經裁決排除（壓力夾具，列在輸出末尾）、待補證據（`no_data`、`uncounted`、`uncalibrated`、`unstable`、`error`、`result`、`write_path`、`missing`、盤點表裡的缺夾具 `gap`）。紅的集合：`red ⇔ reason ∈ {missing, error, result, uncalibrated} ∨ (reason = unstable ∧ 候選不穩定)`（錨點缺方法的錯誤是 `anchor_lacks_method`，不是 `error`；探針不過時該層每一格是 `uncalibrated`，都是紅的）；其餘待補證據不使執行失敗，但不算證據。6 個寫入案例是 `write_path`：寫入路徑的工作量本輪沒有量。

**前置探針。** 每層每個建置跑一次，在任何案例之前：探針案例是一組（`PROBE_CASES`：`fileHistory (hot)`、`relatedWork`、`timeline`，每一層都讀 SQL），每個案例由沒有探針、只用自己的語句包裝與 `total_changes()` 計數的獨立計數器讀一次（不匯入探針、`measureWindow` 或 work-baseline 的任何東西，有測試讀它的原始碼確認），再由探針讀一次，各分量把這一組的值加總；`executions`、`rows`、`bytes`、`vmSteps`、`changes` 必須逐分量相等，而且 `executions`、`rows`、`bytes`、`vmSteps`（有的話）必須大於零：`ok ⇔ ∀c ∈ 計數分量：獨立計數_c = 探針_c ∧ ∀c ∈ 非零分量（探針有量到的）：探針_c > 0 ∧ 探針包裝的讀法 ⊆ 這組案例在兩個建置上實際走過的讀法的聯集`；式子是 `涵蓋(t) ⇔ wrapped ⊆ walked_錨點(t) ∪ walked_候選(t)`，每層算一次，計數相等與非零則每層每個建置各算一次。探針是兩個建置共用的同一份程式，所以一個建置的案例走過就算走過（1.7.33 在 S 層沒有會寫入的讀取，沒有 `run` 路徑，候選有）。包裝的讀法由探針自己的語句讀出（探針交回的方法不是引擎原本的 bound 函式者，`wrappedOf`），不手寫清單；走過的讀法由獨立計數器記錄（`all`、`get`、`iterate`、`run`）。探針新增一種包裝而這組案例沒有走過，該層就是紅的；單一案例（原本只有 `recall`，只走 `all` 與 `get`）驗不到 `iterate` 路徑少算一列。`changes` 只要求相等，因為探針案例是讀取，寫入為 0 是設計；`vmSteps` 與 `changes` 兩邊讀的是同一個 SQLite 計數器，所以這驗證的是探針包裝層的彙總，不是 SQLite 本身。不相等或為零，該層每一格都是紅的待補證據（`uncalibrated`），結束碼為 1。其餘的分量（`sortedRows`、`aggregatedRows`、`appliesToUnits`、`ftsSegments`）沒有探針之外的獨立計數來源，照樣量、列出、逐分量比較，這個限制記在這裡，不用「獨立來源」分類把它們從方向排除。

**prepare。** 需要事先準備的案例（匯出上傳、標一筆文件為待重建索引）在獨立的行程裡、在該建置快照的副本上執行；留下的副本重新封存，產物是一個以 SHA-256 封存的檔案，量測行程先驗再讀，所以量測行程的第一次業務讀取就是窗內的讀取。

**成本。** 量測行程 = 4·|{(案例, 層級) : 案例是讀取案例 ∧ 兩端選取器都有資料}|（行程在知道可不可比較之前就啟動，C 指這個集合，不是可比較的格數），即 4C 個量測子行程，加每層每建置 2|PROBE_CASES| 個前置探針行程（3 個案例，共 12），與同數量的封存快照複製，加每個層級 1 個升級子行程，以及每個有 prepare 的案例每個建置 1 個準備行程（兩端讀同一個值的只在錨點準備一次）；選取器沒找到資料或讀取丟錯的案例每個版本只啟動 1 個行程。另計每個案例在錨點側的 1 次真值查詢，以及每個層級的播種。

**結論範圍。** 「在 Equivalence 母體上不劣於 1.7.33」。母體是 `cases.mjs` 的讀取案例，不是整個讀取面：讀取工作量帳本的每一個案例名稱都在 `coverage.mjs` 的盤點表裡，對應到讀同一行為同一參數的案例、待補證據（`gap`，列出缺什麼夾具）、壓力夾具（`stress`，只限同一方法與參數已有案例以小尺寸讀的）、裁決排除（`excluded`，星號 glob 與 30,000 筆 Knowledge）、寫入（`write`）或不是讀取（`outside`）。名稱由語法樹取得（不依賴原始碼排版），做集合差（兩個方向），帳本新增或移除案例而盤點表沒跟上就失敗。名稱完整是計算證明的；表上每個對應讀的是哪些方法、哪些參數，是宣告並經人審的，不是算出來的（已移除以呼叫簽名計算的覆蓋驗證）。`vmSteps` 看不到 JS 端與 FTS5 內部的工作，`appliesToUnits` 是唯一看得到 appliesTo 比對的量值，所以工作量下降不等於「整體做得更少」，要與回傳筆數與 bytes 一起看。

測試在 `tests/storage/equivalence-endpoint.test.ts`：計數非零且等於獨立計數器；窗內 `exec` 與窗外預建兩個反例會紅，uncounted 的窗交回答案；前置探針的邊界表（逐分量減半或短少、漏掉 `changes`、計數為零、沒有 vmSteps、沒有探針向量、沒有計數器）與獨立計數器的原始碼不含探針與 `ftsSegments`；探針涵蓋的邊界表（包裝的讀法是否都被走過、探針新增包裝時由探針自己讀出而失敗、加總）；同一讀取範圍的邊界表（同樣的列、另一個順序、兩端皆空、少一列、多一列、同樣數量的其他列、同一列出現兩次、一端還有後續、兩端都還有後續），以及帳本登記 `marker_added` 時完整度不同仍可比較的邊界表（登記從帳本的案例與層級讀，不寫案例名稱）；ledger 判定先於一切的守門：真實的 `classify` 與 `judge()` 下候選回 0 筆、少一列、缺真值、真值案例回 0 筆都是紅，且 7 個條件（答案不同、兩端各自 uncounted、兩端各自不穩定、候選還有後續、候選少欄位）× 候選 0 或 2 筆全部以 ledger 的原因為紅；有答案而沒有判定結果是 harness 錯誤；方向（`risesOf`／`fallsOf` 的邊界表，`appliesToUnits` 與計畫推算值也決定方向）；欄位差異只是報告（邊界表與「候選少欄位的格照樣已比較、列出少的欄位」）；Down 已證明的邊界表（兩層、一層、同層兩次、S 與 M、沒有命中、答案不同、紅、未量測、both_missed、mixed、沒有 Down、各案例獨立，另有顧問的 13 列：down 搭 mixed／up／same 都不作證，same 不否決，沒有任何 down 命中則不證明，以及命中恆真的固定 ids、靠 marker 的 down、未比較但方向欄是 down 的格）；欄位差異的邊界表（同方法少一欄、兩個共同方法只有一個少、換方法欄位相同、換方法少一欄、候選多出的欄位）；marker 的邊界表每列都斷言兩個方向；窗外讀取不進投影；多頁讀到底；帳本案例名稱與盤點表的集合差為空；冒煙測試以錨點等於候選跑一次（兩個探針行都過、同一份資料同樣的工作）並連跑兩次比對向量逐位相等。

### 真實資料副本與計時（只輸出彙總）

```bash
# 先在別處複製一份已關閉服務的資料庫（不能有 -wal / -shm 檔），不要放進 repo
pnpm run evidence:real /path/to/copy.sqlite            # 等價性：案例名稱與整數
pnpm run evidence:real /path/to/copy.sqlite --time     # E3 計時：每案例 p90（微秒）、列數、位元組
```

這個模式只輸出案例名稱與整數，由結構保證：ID 與分組都用「每次執行才產生、不落地」的鹽做雜湊；印表機只接受登錄過的案例名稱與整數；`--reveal` 一律拒絕；子行程的 stderr 在這個模式被丟棄。以下情況在建置任何東西之前就拒絕：路徑是正在使用的資料庫位置（`WORK_INTELLIGENCE_DB`、`<repo>/data/work-intelligence.sqlite`）、檔案在 repo 或 `~/.work-intelligence`／`WORK_INTELLIGENCE_CONFIG_DIR` 之內、旁邊有 `-wal`／`-shm`／`-journal`、或副本的 schema 比舊版建置新。工具先把副本複製到權限 0700 的私有暫存資料夾（結束時刪除），分支與舊版各自在自己的複本上執行。

計時模式（`--time`，E3）：7 輪，三個建置輪流調換順序——舊版、分支，以及第二份舊版（A/A，用同一份程式碼量出這台機器的雜訊）；每個建置整個過程只用一份資料庫副本；每輪每個案例 5 次暖機、40 次計時，取該輪中位數，一個建置取各輪中位數的最小值。判定：決定性的門檻是每個讀取的列數與位元組不得多於舊版（ledger 允許 `old_dropped` 且已不在 pending 的案例例外）；計時門檻只在分支比舊版慢 30% 以上、慢超過 5 ms、且差距大於 A/A 差距的 2 倍時失敗；舊版時間低於 5 ms 的讀取只回報不判定（`gate` 欄為 2）；`finalizeSession`（在 40 次寫入中計時）同樣判定；原本另加的絕對上限 50 ms 已移除，它的工作由 scale bench 與工作量基準判定。表中另列 `aa_spread_us`（每個讀取的 A/A 差距）。結尾列出分支升級後副本的 `integrityOk`（1 為通過）與 `foreignKeyViolations`。會寫入的兩個案例（`candidates.overlap`、`outstanding.selectAll`）不計時；`finalizeSession` 的探針 Session 在所有建置寫入完全相同的資料。判定失敗時以非零結束（`gate` 為 1 的列數印在 `timingFailures`）。

### ledger 的 pending 與重現的 open 狀態

ledger 每個項目有 `phase`、`pending` 與 `before`（修正前每個層級「剛好」該出現的筆數）。`pending: true` 時 `--check` 比對 `before`；修正的那個 commit 刪除 `pending` 與 `before`，改由 `exact` 判定。真實副本模式把 `exact` 與 `before` 出現的類別都視為允許。`run.mjs --phase-end=<n>` 在還有該階段（或更早）的 pending 項目時拒絕結束。標記型項目（#612、#551）另有 `removedIn`，指出哪一階段移除該視窗。

「這個檔案是被啟動，還是只被 import」只有兩種答法，沒有第三種。未打包的腳本（`run.mjs`、`scale-compare.mjs`、`check-work-baseline.mjs`、`tests/helpers/sqlite-timing-report.mjs` 等）用 `isMainModule(import.meta)`（`scripts/main-module.mjs`，即 `import.meta.main`：realpath(argv[1]) = realpath(本模組)；Node 24.2 以前沒有這個值，直接丟錯，閘門不會因為沒執行而通過）。打包發佈的入口（`apps/server` 的 `doctor`、`cli`、`service-cli`，`apps/mcp` 的 `eval-recall` 與兩個 finalize-reminder，以及 `scripts/bootstrap.mjs`）是三行的薄入口，無條件呼叫同名 `*-core` 檔的 `run…Process()`：沒有「我是不是被啟動」這個判斷，就沒有判斷可以寫錯；打包後多個入口共用同一個 `import.meta.url`，所以主程式不能放在被共用的模組裡。因此檔名（`dist/doctor.js` 等）不變，library 程式碼在 `*-core`，`knip.json` 的入口清單也要列 `*-core`。「沒有函式庫載入薄入口」不是約定，是 `tests/scripts/thin-entry-imports.test.ts` 斷言的關係：薄入口 = 旁邊有 `X-core` 的檔案（不手寫清單），這七個檔案只含 import 與一次呼叫，而且沒有函式庫載入它們（被載入就會在載入者裡跑起來）；doctor 的必要 dist 清單（`REQUIRED_DIST_FILES`）列了入口就一定列它的 `-core`，缺少 `doctor-core.js` 時「Build 檔案」項是警告。`scripts/dashboard.mjs` 不需要任何判斷：沒有任何 import 它的程式，所以像薄入口一樣無條件執行。這也由同一個測試斷言，而且集合由式子算出，不手寫，也不靠檔案文字的樣子猜。載入即執行 E = 腳本（不含測試、型別宣告與 `.vue`）∧ 不 export 任何東西，由 TypeScript 語法樹判定（`tests/helpers/module-loads.ts`，O(檔案大小)；註解與字串裡提到載入或 export 不算，`/*` 出現在字串裡也吃不掉程式碼，RT9-L2）。E 內的檔案不 export，載入它就是啟動它。不變式有三條，每一條都是「式子 = 宣告表」的集合相等，宣告表在 `tests/helpers/load-declarations.ts`，每列附理由，過期的列和缺少的列一樣會紅：

- **啟動**：對每條載入邊 a→b，不分位置（頂層、函式內、沒人呼叫的函式、測試的 `it` 回呼都一樣），{(a, b) : b ∈ E ∧ a ∉ E} = Launch。Launch 目前 1 列：`apps/server/src/standalone-cli.ts` → `apps/mcp/src/index.ts`（standalone 套件的 `mcp` 指令在同一行程啟動 MCP 伺服器）。入口載入入口（`scripts/start.mjs` → `apps/server/dist/index.js`）不算，因為 a ∈ E。准入條件只有一種：多指令程式的某個指令必須在同一行程內啟動另一個程式，而且不能用子程序或 Worker；到第 3 列時要根治（從 core 匯出啟動函式，入口只留薄入口），那一列隨之消失。
- **計算出來的載入**：{(a, 原文) : a ∈ 腳本 ∖ E，a 有引數不是字串字面值的 `import()`／`require()`／`createRequire` 載入，或有一處載入器的用法不是直接呼叫} = Computed。宣告的單位是載入點（檔案，原文，空白折成一格），不是檔案：已列在表內的檔案再多一處計算載入就是新的一列，不會被舊的那列蓋住（RT12-M1；先前以檔案為單位，在已宣告的 10 個腳本裡是放寬）。這張表和 `tests/storage/sqlite-connection-boundary.test.ts` 用的是同一張 `COMPUTED_LOADS`（不並存）：兩個測試各自對自己的範圍做多重集合相等（排序後逐項相等，同一段原文出現兩次就要宣告兩列），連線邊界的範圍是產品原始碼 `packages/*/src`、`apps/*/src`，這裡是不是入口的腳本；每一列都必須屬於其中一個範圍，不屬於任何範圍的列沒有測試會讀它，永遠不會紅，所以另有一項測試要求它為空（RT12-L5）。目前 18 列（14 個檔案）：`launcher-entry.ts` 只在產品原始碼範圍，`standalone-cli.ts`、`backup-worker-client.ts`、`usage-worker-client.ts` 兩邊都在，其餘 14 列在腳本範圍。其中三列（兩個 worker client 與 `packages/desktop-core/vitest.config.ts`）只用 `createRequire(...)` 的 `.resolve(...)` 取路徑，不載入任何模組；它們是列，是因為規則是一條式子（載入器只能被直接呼叫），不是一份寫法清單，式子不替 `.resolve` 開例外（RT13-L-d）。入口與測試不判。
- **解析完全**：每個相對 specifier 與 workspace 套件名稱都要指到被追蹤的檔案或資產（json、css 等），否則列入 `unresolved`，必須等於 `UNRESOLVED_LOADS`（目前 1 列：測試載入套件自己安裝的 zod）。解析不到就丟掉會讓邊靜默消失。套件名稱由 workspace 各 `package.json` 的 `exports`（含巢狀條件、陣列與 `*` 樣式，除 `types` 外每個條件都算，邊取聯集）或 `main` 解析；不在 workspace 的套件是外部套件，不成邊。打包佈局用「路徑尾段 → 原始檔」的雜湊查表：每個被追蹤原始檔路徑的所有尾段（不含副檔名）建一次表，載入目標由長到短查它的尾段（`dist/` 讀成 `src/`），所以 `libexec/`、`server/` 這類前綴不需要特例；一個尾段指到多個檔案、而且沒有一個與它完全相同時有歧義，判為解析不到（同一個 stem 有兩個原始檔，例如 `e.mjs` 與 `e.ts`，載入 `./e` 或 `./e.js` 就是這種；帶副檔名、剛好指到其中一個檔案的路徑先查，是精確的；RT12-L2）。Unresolved 的單位同樣是載入點（檔案，specifier）。成本：建表 O(檔案數 × 路徑深度)，每個載入 O(路徑深度)。

載入邊涵蓋 static import 與 re-export、`import()`、`require()`、`createRequire` 的函式，在它們裡面以字面路徑組出的 `new URL(…, import.meta.url)`、`pathToFileURL(…)`（可經同檔案的 `const` 追到字面值；`dist/X.js` 視為 `src/X.ts`；在較大的運算式裡，只有相對的檔名才算目標，`"../.."` 這類目錄片段不算），以及套件名稱。

**語意收緊（RT11 選項 D）**：先前的「載入時邊」（RT9-L1 到 RT10-L1）已刪除，連同守衛分支、檔內呼叫圖的廣度優先搜尋與「有守衛 ⇒ 有 export」這條資料不變式（有守衛卻不 export 的腳本只會被算進 E，結果只會更嚴）。函式內載入入口曾被當作使用而放行，現在一律是啟動，除非列在 Launch；這推翻了 RT9 的裁決。理由是跨檔反例：函式庫 A 匯出 `() => import(entry)`，函式庫 B 在頂層呼叫它，B 沒有任何指向入口的邊，載入 B 卻啟動了入口；檔內呼叫圖跨不了檔，所以「載入時」這一層在原理上不 sound，不是還缺一種寫法。已知邊界：「有 export 又在頂層無條件開工」的檔案不在 E 內，E 不涵蓋它；已宣告的載入點，它載入的目標不被判定（同一個檔案的其他載入點照常判定，再多一處是新的一列）；「是不是計算出來的載入」只有一個偵測器，`module-loads.ts` 的 `moduleFacts().computed`，它是一條式子，不是寫法清單：載入器的值（`require`、綁到 `createRequire(...)` 結果的名稱、`createRequire(...)` 的結果本身、`x.require`（含 `module.require`）、vitest 的 `x.importActual`／`x.importMock`），以及造出載入器的函式（`createRequire`，含改名匯入與 `x.createRequire`），只能是一次直接呼叫的被呼叫者（`(a)(…)` 與 `(0, a)(…)` 也算），而 `createRequire(...)` 的結果可以綁到一個名稱，那個名稱從此也是載入器。其餘任何用法，`.call`、`.apply`、複製給別的名稱、解構、當引數傳出去、存進物件、`new`、`.resolve`，一律判為這個位置的一個載入點（fail closed），解構出名叫這幾個名字的屬性也是。名稱只看字面，不看作用域，被遮蔽的同名函式也算，只會多報、不會漏報；看不到的是不經過這些名字取得載入器的寫法，例如以計算出來的屬性名取出（`m[name]`）。連線邊界測試直接用它，並把自己已經解析好的語法樹交給它，同一段程式碼在兩個測試裡判定一致（有對照案例）。`moduleFacts` 以路徑為鍵記憶化（文字相同才命中）；連線邊界的主測試每個產品檔案只解析一次（RT13-L-b）。明示的啟動不在範圍內：`child_process` 的 `spawn`／`fork`、`new Worker(...)`、`eval`／`new Function` 由呼叫處以路徑點名程式，啟動的決定在呼叫處看得見，不是「載入即啟動」的隱性啟動；字串當程式碼執行也無法從語法判斷。解析全 repo 的成本是固有的（約 1,870 個檔，建圖本機約 2.3 秒），只在檔案頂層建一次；讀真實 manifest 的兩項測試只用 manifest、兩個 index 檔與合成檔案。

薄入口、`dashboard.mjs`，以及由 workflow、其他腳本或啟動器啟動的 `wal-peer.mjs`、`worker-cold-start.bench.mjs`、`service-runner.mjs` 都在集合內（先前的規則要求「頂層呼叫的 regex ∧ 某個 manifest 以檔名指到」，並非由 import 關係推導，漏掉了這些；RT8-L1）。反例測試示範函式庫以 static import、re-export、`import()`、`require()`、`createRequire`、`new URL`、`pathToFileURL`、套件名稱載入入口時都會被找出來，同樣的載入寫在函式內（IIFE、沒人呼叫的函式、`it` 回呼、類別的建構子與存取子）也一樣，並有上面的跨檔反例；巢狀 exports 與 `*` 樣式、打包前綴（`libexec/`、`server/`）、有歧義的尾段與解析不到的 specifier 各有案例。

路徑的比對只用 posix 路徑代數（節點是 git 的路徑，永遠是 `/`）：用 `path.win32` 模擬 Windows 時，建圖不得是空的（RT10-H1）。

以路徑字串比較在符號連結下（macOS 的暫存目錄 `/var` 是連結）會讓入口靜默不執行並以 0 結束，所以讀「腳本路徑」要受管制。管制是預設禁止的允許清單，不是黑名單：`eslint.config.js` 的 `worklog/script-path`（規則在 `scripts/eslint-script-path.mjs`）只放行幾種寫法，其餘一律報錯，新的拼法要經過人看過才會被放行。放行的有：`process` 的 `argv` 以外的屬性、`process.argv[n]`（n 為字面整數且 ≥ 2）、`process.argv.slice(n)`（同上）、`process.argv.length`、`process.argv.includes("字面字串")`、`typeof process`、解構 `process` 的非 `argv` 屬性、`process.argv = …`，以及把 `process` 整個傳給函式或當預設值。`argv` 不放行任何走訪（`find`、`some`、`indexOf`、`filter`、`map`、`forEach`、`findLast`……）：回呼看得到腳本路徑，依值比對路徑就是原本那個錯；要找旗標寫 `process.argv.slice(2).find(…)`。`globalThis` 與 `global` 也是 `process` 的另一種說法，只放行 `globalThis.名稱`（名稱不是 `process`）、`typeof globalThis`、解構非 `process` 的名稱、`Symbol` 鍵，以及 `Object.defineProperty(globalThis, "字面字串", …)`。其餘都擋：別名（`const p = process`）、`globalThis` 的別名、解構 `process`、當引數傳或 `Reflect.get`、`globalThis.process`、`Object.assign`／`structuredClone` 複製 `process`、計算屬性、`import { argv }`、`import * as`、`import("node:process")`、`require("node:process")`、`process.mainModule`，以及索引不是字面值的 `argv` 讀取。必須讀整個 `argv` 的檔案列在 `eslint.config.js` 的封閉表 `scriptPathReaders`，每項有理由，規則只對這幾個檔案關掉：`apps/mcp/src/launcher.ts`（launcher 的身分是 `tsc` 輸出檔的雜湊，多一個註解就會讓所有受監督的 MCP 要求重新連線，所以不能放豁免註解，也不能 import 別的檔案；`tests/mcp/launcher-identity.test.ts` 把「`tsc` 輸出的雜湊」與 `MCP_LAUNCHER_VERSION` 綁在一起，內容一變而版本沒升，測試就紅）（`launcher.ts` 裡 `MCP_LAUNCHER_VERSION` 上方的註解還寫著「只在 launcher 與子程序的協定改變時才升」，那是這個表之前的說法，現在的規則是輸出位元組一變就升；那句註解本身是 `launcher.ts` 的位元組，這一輪不能動，下一次因任何原因修改 `launcher.ts` 時，同一個 commit 一起改掉）、`apps/desktop/src/main/index.ts` 與 `legacy.ts`（把整個 `argv` 傳給只找旗標的 `isQuitLaunch`、`detectLaunchMode`）。沒有行內豁免，而且不靠列舉註解的寫法：`tests/scripts/entry-lint.test.ts` 把每個提到 `eslint` 的追蹤中檔案用 `allowInlineConfig: false`（忽略所有行內指令：`eslint-disable`、`eslint-enable`、`/* eslint 規則: off */` 設定註解）再 lint 一次，斷言這條規則沒有任何命中，所以任何一種註解藏住的命中都會讓測試紅；同一個測試用九種註解各驗一次「ESLint 會採用它，掃描看得穿它」，並斷言封閉表與 ESLint 設定一致。規則與掃描讀同一份副檔名清單（`eslint.config.js` 的 `lintedExtensions`：`js`、`mjs`、`cjs`、`jsx`、`ts`、`mts`、`cts`、`tsx`），每個副檔名都有測試。同一個測試以 `REWRITES` 表的寫法（紅隊用來繞過舊黑名單的 29 種，加上第一版允許清單被繞過的 `find`、`globalThis` 等；數量以表為準）斷言都被擋，並斷言上面那些放行寫法不被擋。lint 是輔助，不是證明，已知看不到的有：把 `process` 整個傳出去再讀（同一個檔案內也一樣：本地函式、預設參數、屬性值、`Array.of(process)`、`Promise.resolve(process)`、`f.call(process)`，這是刻意放行的設計，因為 `vi.spyOn(process, …)` 與 `host = process` 都在用）、經過另一個檔案的 helper 讀取、以執行期字串建出模組名的 `createRequire`。真正保證入口在符號連結下會執行的是結構（薄入口，或 `isMainModule`）與行為測試：`tests/scripts/entry-through-symlink.test.ts`、`tests/server/reminder-entries.test.ts` 與 `verify-issue-repros.test.ts` 以符號連結目錄或打包後的檔案啟動入口，斷言它們真的執行、且每個入口只跑自己的 reminder。

`tests/redesign/issue-repros.json` 的項目有 `status: "open"`：必須在舊版與分支「都因斷言失敗」；修正的 commit 把測試檔從 `tests/redesign/open/` 移到 `tests/redesign/fixed/`（由 storage 專案的 `pnpm test` 納入）或該問題所屬專案的測試目錄（例如 `tests/web/`），Playwright 檔移到 `tests/e2e/`（改成功能名稱，標上 `@cross-browser`，讓 CI 每次的 E2E 在三個瀏覽器都執行；名稱帶執行標記，因為重試與多個瀏覽器共用同一個伺服器資料庫）、刪除 `status`，從此要求舊版失敗、分支通過。open 的測試不在任何套件的 `pnpm test` 內。分支自己引入的問題（舊版沒有）以 `regression: true` 標示：舊版必須通過，open 時分支必須因斷言失敗，修好後分支通過（`proven (regression fixed)`）。外部審查 9c882931 的 F1–F4 以 issue 659 的 `review F…` 項目登記，其中 F1 的同一毫秒排序與 F2 的最短路徑是 regression；F1–F4 都已移到 `fixed/`。目前 `open/` 剩 4 個檔案的 7 項，全屬 phase 3（appliesTo 的讀取與寫入上限）。路徑搜尋的驗收在 `tests/storage/graph-path.test.ts` 的「acceptance (F2)」：以種子產生的 30 個小世界（作廢 Session、移除的關聯、暫停的專案、Knowledge、Evidence）與 30 個稀疏長鏈世界（每個 Session 自成專案、不改檔案，關聯成鏈加少數捷徑）對照測試內的無上限 BFS；兩種世界在 21 組小預算（候選 1–21 × 掃描 0／3／100）下只能是「complete 且等於對照」或「partial」（partial 的路徑有效且不比對照短）；同一層先遇到的交會比後遇到的長一步時回傳較短的並為 complete，候選預算剛好停在兩次交會之間時為 partial 並回傳那條真實的較長路徑；600 個作廢鄰居；專案範圍；5,000 個鄰居的中心讀的列數與 2,000 個相同；剛好足夠的候選預算為 complete、少一為 partial；一端被截斷、另一端走完時為 complete 的找不到；partial 回報實際截斷的預算（候選 meter 為 `graph.pathSearch`、`examined` 是已讀候選數，檔案掃描為 `graph.pathSearch.scan`，兩者都截斷時另有 `alsoUnresumable`）；未展開的鄰居不讀 `changed_files_json`；兩端共用一份 meter。預設預算下的對照、專案範圍、5,000 個鄰居與共用 meter 四項在 F2 之前的搜尋上也通過，不算 F2 的證據（測試內有註記）。預算可由 `GraphPathSearch` 的建構子注入。`pnpm run test:path-search-mutants` 把搜尋改成四個突變版本（證明規則放寬為 `+ 2`、被截斷的一端仍關閉該層、兩端都截斷且沒有交會時回答 complete、第一次交會就當成已證明）並各跑一次這些測試，任一突變只被小預算對照抓到或沒被抓到就失敗；目前每個突變都被至少兩項其他測試抓到。沒有截斷時，同一層的第一次交會一定是最短的（較短的交會會在更早一層出現），所以前一項與最後一項突變在無上限的對照中與正確版本等價，只有一端在層中被掃描預算截斷的案例才分得出來。修改搜尋後請手動執行；不在 CI。Agent 結果推翻的完整驗收在 `tests/storage/agent-review-reversal.test.ts`（同一毫秒、舊資料 sequence 0、升級編號、整條結果鏈逐一推翻、重送、清單讀取後有新結果或 Knowledge 被寫入、`change_seq` 觸發器、查詢計畫、匯出匯入）。只存在於分支的契約（例如 Session 關聯分頁）以 `branchOnly: true` 標示：不在舊版執行，open 時分支必須因斷言失敗，修好後分支通過；f4131f51 再審查（MF1）的五個反例以此登記；其中 Session 關聯的三個走訪反例（匯入改寫時間、Unicode 同時間、長 id）已移到 `fixed/review-mf1-link-walk.test.ts`，`walk_seq` 的驗收在 `tests/storage/session-link-walk-seq.test.ts`；候選工作量的反例已移到 `fixed/review-mf1-link-candidates.test.ts`，共用的候選讀取（`query/link-candidates.ts`）驗收在 `tests/storage/link-candidates.test.ts`（每頁原始列數 ≤ `limit + 1` 且 10 與 3,000 筆不列出的關聯時相同、空頁接續、各 limit 走訪等於完整查詢、cursor 不含 ID 與時間、換讀取規則 `other_query`、每個讀取（`all`、`parents`、`related`）的列數守恆與查詢計畫（每個 (端點, relation) 一個索引範圍、沒有暫存 B-tree）、共用 meter）。關聯頁（四個 (端點, relation) 索引範圍）與 related 讀取（兩個範圍）的 SQLite VM 步數由同一個測試檔量：10 與 3,000 筆暫停專案的關聯，各拉 6 列，步數必須相同；把專案狀態的判斷移到 `LIMIT` 之上的同一句，列數不變而步數超過 10 倍，測試也確認這一點。VM 步數由 `withReadProbe` 讀 `StatementSync.stat('vmStep')`（Node 26.8 起），只在 `Storage (Node 26)` 這條腿檢查（`WI_REQUIRE_VM_STEPS=1`，沒有 `stat` 時探針直接失敗，不會略過）；原本以 Python progress handler 量的 `bench:link-candidates-vmsteps` 已刪除。時間軸一頁一次讀取關聯（#659 規模目標 7）：`tests/storage/timeline-links.test.ts` 檢查每頁讀關聯的語句執行 4 次（3 個與 400 個 Session 時整頁 `executions` 相同、沒有逐一 Session 的關聯讀取）、cursor 停在某個 Session 的關聯中間時下一頁 8 次、沒有 Session 的頁 0 次；四條語句各自只用一個關聯索引、第一步是 `SCAN a`（頁面的錨點清單）、沒有暫存 B-tree，語句宣告完整的 `ORDER BY a.pos, l.walk_seq`（第一輪的 `json_each` 形式與逐列順序檢查已由第二輪取代，見下方「時間軸一頁的讀取」）；固定 `limit` 20，hub 掛 300 與 3,000 個不合格鄰居（其他專案、暫停的專案、範圍結束之後、比 hub 舊；各有「最後一條合格」的版本）時，cursor 頁的 `executions`、列數、位元組相同，第一頁相同，走完時 Session 與關聯等於完整查詢。`tests/storage/timeline-page-model.test.ts` 以 40 個種子世界（含 Knowledge 建立、取代與回饋事件）、`limit` 1／2／3／7／40、三種範圍，逐頁對照不用索引的模型（JS 排序串流、每個 Session 的全部有效關聯、模擬計量與頁尾規則）。`pnpm run bench:timeline-links-vmsteps` 以同樣的 Python 路線重放 cursor 頁的每條語句（不合格鄰居為一頁候選上限 `LINK_CANDIDATE_METER` 的 2 倍與 10 倍、三組），比對兩邊的查詢計畫，較大者的步數不得多於較小者加一列；期間總數那句另有登記的公式，不算進比較。CI 的 `Storage (Node 26)` 每次執行。戳記的不變量（每筆有 `walk_seq`、值 ≥ 1、`data_revision` 不小於任何值）由 `tests/helpers/stamp-invariant.ts` 依資料庫裡有 `walk_seq` 欄的表產生，在 schema 51 之後逐一套用每個 migration、還原、升級樣本與匯入之後檢查；`project-data-cross-project.test.ts` 檢查每個專案資料表的一次新增、修改、刪除都讓計數器正好前進一步；`session-link-walk-seq.test.ts` 的來源檢查確保只有 migration 建立的觸發器寫入 `walk_seq` 與 `change_seq`。`verify-issue-repros.mjs --phase-end <n>` 在還有 open 項目時拒絕。瀏覽器重現（`kind: "e2e"`）由本 checkout 以 `tests/redesign/playwright.config.ts` 執行（只比對 `tests/redesign/open/` 與 `tests/e2e/` 的 spec），伺服器指向舊版建置（`WI_REPRO_BUILD_ROOT`）；Playwright 找不到瀏覽器時用 `WI_PLAYWRIGHT_CHROMIUM` 指定 Chromium 路徑。CI 的 `equivalence` job 也會執行 `verify:repros`，不帶 `--phase`：清單裡每個階段的重現都跑（曾只跑階段 1，階段 3、4 的 7 項壞了兩項沒有人看到）。重現只以一次執行判定（`tests/redesign/playwright.config.ts` 設 `retries: 0`）：重試會在同一個伺服器資料庫再建一組同名資料，最後一次的錯誤（定位到多個元素，不是斷言）會決定結果。`scale-bench.yml` 以 `shell: bash` 執行，接到 `tee` 的指令失敗時步驟也會失敗；在此之前，#630、#647 的重現在 CI 上自 2026-12-02 起都是 NOT PROVEN，卻顯示綠燈。

單元測試：`tests/storage/equivalence-classify.test.ts`（分類器、ledger 判定、輸出器只接受案例名稱與整數）；`tests/storage/waiting-truth.test.ts`（提醒、可信度與開工脈絡的基準事實，答案是手寫的，並附每條規則改壞後會紅的反例）。

### 資料庫沒有規劃器統計

規則與理由見 docs/architecture.md「資料庫沒有規劃器統計」。兩條規則各有測試：

- **規則 1：產品寫過的連線關閉時沒有統計。** `tests/helpers/named-index-guard.ts`（storage、server、MCP 的測試設定都載入）包住 `DatabaseSync.prototype.close`：產品程式碼（呼叫端的堆疊在 `packages/*/src` 或 `apps/*/src`）關閉的連線，只要這條連線寫過資料（`total_changes()` 大於 0，或產品在這條連線上執行過 `ANALYZE` 或 `PRAGMA optimize`），`sqlite_stat1` 就必須不存在或沒有列，否則該測試失敗。這兩種語句寫進 `sqlite_stat1` 的列不計入 `total_changes()`（statfree 第二輪紅隊 L-4，實測三種寫法都是 0），所以改由語句文字辨認；其他寫入統計表的方式都是一般的列變更，`total_changes()` 看得到。`no-planner-statistics.test.ts` 的「rule 1's guard」用一個路徑像產品原始碼的模組在沒寫過資料的連線上執行這三種寫法，斷言守衛都有回報；只看 `total_changes()` 的舊判準三種都放過。沒寫過資料的連線（熱日誌檢查、備份驗證、要還原的檔案的檢查）照它看到的樣子離開檔案，由之後初始化檔案的連線清除。`db:maintain` 加回 `ANALYZE` 時，`database-maintenance.test.ts` 的兩個測試因此失敗。
- **規則 2：store 開啟後，每一條連線都沒有統計。** `tests/storage/no-planner-statistics.test.ts` 在帶統計的檔案上開啟 store，量 finalize 解析未結項的語句（`transitionPendingInTransaction` 的 `SELECT i.id FROM outstanding_items i …`）：計畫與 VM steps 必須和從未分析過的同一份資料相同。統計是只有 1 個 Session 時 `ANALYZE` 寫出的（1.8 之前 `db:maintain` 在新檔上會寫出這種統計），測試先確認它在載入統計的連線上確實讓這條語句換成另一個計畫（`SCAN i`）。開啟的那條連線上有三種檔案：目前 schema 帶統計；schema-46 夾具帶統計後由 store 升級，再由同一個 store 寫入資料；從帶統計的備份還原。清除前就已開啟的連線另有三個案例，都在目前 schema 帶統計的檔案上，用 finalize 綁定的同一組值執行同一條語句：
  - **T1**：唯讀連線（`openDatabaseConnection(path, { readOnly: true })`）先執行這條語句（此時用統計的計畫），store 開啟並清除後再執行一次。
  - **T2 起跑競爭**：一般的產品連線（`openDatabaseConnection(path)`）先執行一次，store 開啟並清除，再對這條連線呼叫 `initializeWorkIntelligenceDatabase`（它已無事可做），然後執行。
  - **T3 邊界**：唯讀連線 `BEGIN` 並執行一次，store 清除，交易內再執行一次，`COMMIT` 後再執行一次。交易內仍是統計的計畫（這是定義的邊界：舊快照到交易結束為止），`COMMIT` 之後才與參考值相同。

  參考值在從未分析過的孿生檔上用同樣的步驟量，store 開啟後再由另一條連線做一次改 schema cookie 的空操作（`CREATE TABLE cookie_change (a); DROP TABLE cookie_change;`）：cookie 改變後的第一句會多出被放棄那次嘗試的 2 個 VM 步，兩邊都付，所以可以精確相等，不寫容許值。同一檔另斷言 `db:maintain` 之後 `sqlite_stat1` 沒有列，以及這個 SQLite 沒有編入 `SQLITE_ENABLE_STAT4`（`pragma_compile_options`）。Node 26 腿設 `WI_REQUIRE_VM_STEPS=1`，沒有 VM steps 時失敗；Node 24 只比計畫與列數（計畫在語句執行之後才取，所以已開的連線比的也是重讀後的計畫）。

必須失敗的錯誤實作（1.8.0 實測，Node 24）：

| 錯誤實作 | 失敗的檢查 |
|---|---|
| `DELETE FROM sqlite_stat1; ANALYZE sqlite_schema`（不改 schema cookie） | T1、T2、T3 |
| 只 `DROP TABLE sqlite_stat1`，不 `ANALYZE sqlite_schema` | 規則 2 的目前 schema 與升級兩種檔案（開啟的那條連線仍用舊統計；還原的檔案由 staging 連線清除後關閉，之後的連線是新開的，所以還原案例不受影響） |
| 只 `DELETE FROM sqlite_stat1` | 目前 schema、升級、T1、T2、T3 |
| 清除仍用 `DELETE`，連線在初始化發現檔案已乾淨時自己 `ANALYZE sqlite_schema` | T1、T3（唯讀連線不能執行 `ANALYZE`，也不經過初始化） |
| `db:maintain` 加回 `ANALYZE` | 規則 1（`database-maintenance.test.ts` 兩個測試）與 `db:maintain` 的斷言 |
| 只在套用 migration 時清除 | 目前 schema、還原、T1、T2、T3 與 `db:maintain` |
| 開啟時完全不清 | 規則 2 全部與 `db:maintain` |

`DROP` 之後關閉並重開自己的連線來取代 `ANALYZE sqlite_schema` 不是錯，但多一條路徑，沒有採用。

1.8.0 開發期間曾以另一種方式處理統計：保留 `db:maintain` 的 `ANALYZE`，在二十多種統計狀態下逐條比對讀取的計畫與 VM steps（一份讀取清單、二十多種統計狀態、一份仍隨統計變動的語句帳本），工作量基準與規模基準各多量一輪 `ANALYZE` 之後。它只能涵蓋列出的讀取（finalize 交易內的讀取就不在裡面，red team statfree M-1），改成沒有統計後整套刪除。

`read-paths.bench.mjs` 新增 `getKnowledgePageContext (review, cursor near newest)`：beta 專案的 `pitfalls` 頁，游標在第 30 新的 Session、已審查到目前的資料版本，量游標接近最新時的晚到 Session 讀取（上限 50 ms）。這頁也讓 `getContext`、`getAttention (mixed sources)` 與 `listKnowledgePages` 多讀一頁。

## 檢索品質回歸門檻

`tests/storage/retrieval-quality.test.ts` 以 20 題虛構查詢和暫存目錄的合成專案資料，透過 `WorkIntelligenceStore.recall` 評估 `work_recall` 使用的排序路徑。評估包含 K（gotcha／pattern）、S（Session 主題）、R（答案只在 raw handoff）、N（自然語句）與 P（路徑查詢）五類，各 4 題；題目涵蓋中文雙字詞、原始交接文件與絕對／相對／Windows 形式路徑。每題都放入合成近似干擾紀錄，以檢查正確答案排名。額外的 B1 合成案例獨立驗證固定詞彙擴展與完成紀錄對舊規劃片段的排序，不計入這 20 題分類指標。

另有一個證據強度案例：三筆內容相同的 Knowledge 中，被 Session 確認兩次的排第一，被推翻的排在未回饋的之後。目前合成基線為整體 hit@5 1.00、MRR 0.90。門檻設定為整體 hit@5 ≥ 0.95、MRR ≥ 0.90；每一類 hit@5 ≥ 0.75，K／S／N／P 的 MRR ≥ 0.70，R 類 MRR ≥ 0.50。R 類答案只在 raw handoff，並刻意搭配共享部分查詢詞的標題干擾項；目前四題都排第 2，反映 raw 欄位較低的權重，因此以 0.50 作為該類不退化的基線。hit@5 表示正確 Session／Knowledge 是否進入前 5 筆，MRR 以正確項目的排名倒數取平均；沒有命中時計 0。測試不開啟 `data/work-intelligence.sqlite`，不使用私有的 36 題評估資料，也不將真實工作記錄寫入 repository。

B1 的固定軟體用語表只存在原始碼，不呼叫外部服務，也不由模型推測，包含 endpoint／API／路由／route、慣例／convention、效能／performance、測試／test、設定／config、遷移／migration。原詞照原權重計分；同義擴展另行計分，權重為 0.2，原詞已有分數時，擴展對單筆結果的加分最多為原詞文字分數的 25%；只有同義詞命中時，只取最強的單一 chunk 或 raw 片段，不累加多個片段。只靠同義詞找到的結果可作為 `low` 信心的線索；`termHits`、原詞命中比例與 `high` 判斷仍只看使用者原詞，因此同義詞不能把結果推成 `high`。合成案例確認「新增 REST endpoint 的慣例」能在前三名找到只寫「路由」的紀錄，同義詞命中不會改變原詞信心度與 `termHits`，而多個 alias-bearing chunks 不會累加放大 synonym-only 分數。另以「repositoryUrl、commit 與編輯器」查詢確認已完成紀錄排在重複舊規劃片段之前。

原詞命中仍依文件頻率估算 IDF；命中覆蓋低於 10% 且沒有路徑或同義詞候選時回傳空 hits 與 `none`，只有弱部分命中或同義詞線索時回傳 `low`，至少一筆以原詞在結構化欄位達 50% 覆蓋或命中路徑時回傳 `high`。B1 前後的定向測試直接鎖定既有分類指標：K hit@5／MRR=1.00／1.00、S=1.00／1.00、R=1.00／0.50、N=1.00／1.00、P=1.00／1.00。本次 `pnpm test:retrieval-quality` 24/24 通過，五類指標與基線一致；重新建置 storage 套件後，5,000 筆 Session 的 performance gate 含同義詞擴展 recall，19/19 通過。本次實測 p90：`search` 11.62 ms、月份範圍 recall 13.85 ms、同義詞擴展 recall 1.42 ms；三者上限皆為 500 ms。精確查詢的排序仍受上述 hit@5／MRR 門檻保護，`work_get_context`、`work_recall` 與 `work_search` 都檢查無命中訊號。

1.6.30 起，回傳的 hits 中 Knowledge 會排在自己來源 Session 的正上方（只調整順序，不改分數與回傳的記錄）；`pnpm test:retrieval-quality` 25/25 通過，五類指標在這條規則前後完全相同（K／S／R／N／P 同上）。`tests/storage/search-repository.test.ts` 以合成資料檢查這條規則：分數不變、同一 Session 的多筆 Knowledge 各自就位、limit 外的 Knowledge 不會被帶進來，以及不跨專案。

B2 加入重複規劃片段的反例：八筆合成 Session 共用舊 handoff 片段，分別以「新增 REST endpoint 的慣例」與「FTS 效能問題」查詢時，已完成的路由拆分與 FTS 修正 Session 必須排第一。Raw section 先做 NFKC、空白與大小寫正規化並存 SHA-256；同一專案最早的 Session 保留完整 raw 欄位權重，重複引用只計 10%，結構化 Session 欄位的權重高於 raw handoff。Schema 20 對既有索引加上衍生 `content_hash` 欄位並把舊 Session 標為待重建；`project-data-coverage` 確認此欄位留在可重建搜尋索引，不當作可匯出的專案資料。檢索品質案例另確認正確命中仍保留在結果內。

```powershell
pnpm test:retrieval-quality
```

一般 `pnpm test` 已包含此評估；Ubuntu CI 另有獨立步驟，方便直接看到檢索指標回歸。

`pnpm test:coverage` 使用 V8。有一般設定（`vitest.config.ts`）的套件，覆蓋率設定以 `mergeConfig` 取它的測試清單、setup 檔與逾時，只加上覆蓋率（agent-setup 另外併入兩個 CLI 回歸檔）；`tests/scripts/check-settings.test.ts` 比對兩邊的檔案集合與 setup 檔。core 的四項門檻皆為 100%；project-policy 為 95%／90%／100%／95%，branch 門檻依 Windows 92.75% 基線保留跨平台餘裕；shared 為 90%／80%／100%／90%。schema 的四項門檻為 90%（新增 schema，包括 MCP 專用 input schema，都要補測試才會過）；storage 以 `packages/storage/src/**/*.ts` 量測，對 27 個高風險檔案各設門檻（維持 handoff parser 85%／70%／90%／85% 不降）：政策與隱私邊界（`policy-helper`、`secret-redaction`、`diagram-source-redaction`、`path-safety`、`project-path-remap`、`agent-read-audit-service`）、報告與 Agent 投影（`report-synthesis-service`、`report-agent-view`、`report-service`、`report-builder`）、attention／related-work／未結項（`attention-service`、`related-work-service`、`outstanding-item-service`、`outstanding-cleanup-service`）、知識與檢索（`knowledge-page-service`、`knowledge-candidates`、`knowledge-service`、`context-recall-service`、`search-repository`）、資料搬移與刪除（`project-data-transfer`、`project-deletion-service`、`session-deletion-service`、`session-record-service`、`sqlite-transaction`、`sqlite-errors`、`schema-migrations`、`backup`）。各檔門檻為實測值往下取整再減約 2 個百分點，branches 多留 3–5 點（實測於 2026-11-07 macOS，CI 在 Ubuntu 執行，差異由緩衝吸收；若 Linux 實測更低，以 Linux 為準調整）。其餘檔案（`store.ts` facade、僅 CLI 使用的 `database-maintenance`、舊版 `handoff-importer` 等）共用 80%／65%／90%／80% 的底線。`policy-helper` 與 `report-agent-view` 原本只由 server／MCP 測試間接覆蓋，現在有 storage 自己的單元測試。Web 覆蓋率納入 `apps/web/src/stores/**`、`api/**`、`utils/**` 與 `useActiveRequestWatch`；總門檻為 80%／65%／82%／85%，API 各檔門檻為 95%／80%／95%／95%，store 各檔為 75%／55%／70%／80%，utils 各檔為 90%／90%／95%／90%（依序為 statements／branches／functions／lines）。各 store 測試在每個案例建立獨立 Pinia／Pinia Colada query cache，並以 stub fetch 隔離 API。server、MCP 維持既有門檻。Coverage 輸出只寫入被 `.gitignore` 排除的 `coverage/` 目錄。

`pnpm test:e2e` 會先建置 production packages，再以獨立的暫存 SQLite、單一 port `5967` 啟動正式模式測試服務，不會讀寫目前使用中的 `data/work-intelligence.sqlite` 或 `5966` 開發畫面。若 port 已被占用，可改用其他 port：

```powershell
$env:WORK_INTELLIGENCE_E2E_WEB_PORT = "5987"; pnpm exec playwright test
```

C1 的 E2E 另確認「歷程」的未結項可依專案與狀態篩選、開啟來源 Session、標記完成／不再需要／重新開啟，並覆蓋載入、空清單與錯誤狀態。

E2E 涵蓋：Knowledge 候選（網頁建立請求、以 storage 套件模擬 Agent 回寫後頁面自動出現並接受）、Knowledge 可信度（改到 appliesTo 檔案後標示可能過時、確認仍有效後清除）、metadata 回補請求在 Agent 回寫後自動更新、「管理 → 備份與還原」立即備份、永久刪除專案前輸入完整名稱確認並顯示備份檔名（workspace sentinel 檔案保留）及刪除後在專案頁檢視不含內容的 audit、AI 報告整理卡（來源 Session、歷史版本、重新整理、Agent 存入結果後頁面自動更新並提示）、報告總覽依區間切換內容、工作歷程與工作報告「原始記錄」列表在桌機／平板／手機撐滿可用高度、保留可見分頁並維持內部捲動、工作歷程／知識的每頁筆數與 virtual list、Graph 篩選、節點搜尋（`?q=`、Enter 選取第一筆、無結果狀態）與節點面板、390px 寬度的 Session 面板、640／390px 各頁無水平捲動、六個主要頁面的 axe 掃描（critical／serious impact 必須為零）、直接路由與 `/worklog` 轉址、`?session=` 深連結、側邊面板拖曳調整寬度並記住、切換為記錄中前的同意對話框、Ctrl／⌘ K 指令面板、Session 面板「編輯 Session」（改主摘要、一段 workSummary 與 verification，未改的段落保留，verification 留下修改紀錄）、Session 作廢／「只看已作廢」篩選／還原。報告日期以瀏覽器時區計算並送給 server；E2E 的瀏覽器與 server 在同一台機器，時區相同。

設定 `UI_SCREENSHOTS=<label>` 會額外把六頁 × 1440／960／375 的截圖寫到 `docs/ui-baseline/<label>/`（已被 `.gitignore` 排除），方便改版前後比對。報告一件工作一段的畫面另有自己的一組圖：`UI_SCREENSHOTS=<label> pnpm test:e2e report-works`。

資料庫維護測試只使用暫存 SQLite 與虛構 Session：確認搜尋索引可完整重建、維護前會建立並驗證快照、另一連線持有寫入鎖時會拒絕操作，以及 doctor 讀取維護結果時不會改變資料庫檔案雜湊。

Unit／integration 測試涵蓋：

- unknown/unregistered、paused、ignored 不會建立 session
- tracked 才能讀 handoff snapshot 與 Git metadata
- raw handoff、events、changed files、verification 會保存；缺少結構化欄位時會要求 Agent follow-up
- 同一 `idempotencyKey` finalize 不重複寫入
- 兩個 SQLite store connection 同時使用相同 finalize key 仍只保存一筆 Session
- metadata backfill processing timeout recovery、Session metadata／verification transaction 與 MCP payload boundary
- schema 的 changed-files／metadata backfill 陣列上限
- 專案永久刪除的精確名稱確認、in-memory 備份拒絕、備份快照、跨專案 Session 關聯與共享請求清理、搜尋索引清理及不含內容的 audit row
- REST 不接受非 JSON Content-Type，malformed JSON 會回傳安全的 4xx 錯誤
- Agent setup／doctor（`agent-setup.test.ts`、`doctor.test.ts`）只使用暫存 home、Codex／Claude config roots 與測試 repo；涵蓋預覽不寫入、精確備份、重複安裝、skill hash drift、Codex canonical／legacy path、v1 ownership migration、自訂 root 的解除安裝、missing dist、衝突拒寫、失敗 rollback、保留後加設定，以及含 Unicode、空白、引號與反斜線的路徑；doctor 的資料庫檔案權限檢查（0644／0755 時警告、0600／0700 時不警告，POSIX only）。`tests/storage/database-file-permissions.test.ts` 在 umask 022 下驗證新資料庫目錄為 0700（只含本次建立的層級，既有上層目錄不變）、資料庫與 -wal／-shm 為 0600、既有寬鬆檔案開啟時收緊，且 `:memory:` 不受影響（POSIX only）。
- project-scoped `work_get_context`／`work_recall` 只回傳指定 tracked 專案；未指定範圍時，以 project name／id 標示跨專案結果，paused 專案完全排除（`cross-project-context.test.ts`）
- tracked-only day/week/month/quarter/year 完整報告、上一期比較、趨勢、風險與 source evidence provenance
- changed-file lifecycle history 的新增／修改／刪除／重新命名、路徑正規化、merge dedupe 與 metadata follow-up
- Markdown／JSON 報告匯出與 paused/unregistered project skip
- metadata backfill preview、明確批次更新、duplicate sessionId protection 與 policy skip
- tracked session evidence 的保存、去重、Session Detail／報告呈現與 policy skip
- explicit Knowledge 的 Session provenance、idempotent record、搜尋、context／Session Detail／UI 呈現與 policy skip
- Knowledge update、封存／恢復、預設 active 搜尋與 policy skip
- Knowledge audit history 的 immutable before／after snapshots、changed fields、REST／MCP／UI 與 policy skip
- metadata backfill 的明確 replace／merge 模式、多 stage 路徑 union、provenance dedupe 與 legacy provenance 保留
- tracked-only deterministic graph 的節點／邊、Knowledge／Evidence／changed-file 關聯與 project policy skip
- 圖譜首頁總數（#659）：`tests/storage/graph-totals-history.test.ts` 跑隨機歷史（寫入、改寫、作廢、還原、換專案、匯入、永久刪除、暫停專案、投影重建到一半），每一步都把首頁總數與測試自己從資料列數出的值比較；CI 跑 30 段，本機以 `HISTORIES=300`（`FIRST_SEED` 換起點）跑完整的量。`tests/storage/graph-totals.test.ts` 對每一種清單造得出的略過原因，檢查略過 0 到全部 Session 時的總數，以及只讀被略過的清單。`tests/storage/graph-files-lifecycle.test.ts` 以真的行程檢查兩個行程同時寫入與整理，以及升級重建到一半被終止再開啟。
- 圖譜路徑搜尋（#659）：`tests/storage/graph-path.test.ts` 以沒有額度的對照搜尋比較隨機世界，並涵蓋額度剛好用完、索引落後、建立中、略過某筆與唯讀開啟；`tests/storage/graph-path-history.test.ts` 在隨機歷史上比較，也核對「一起修改」理由裡的次數（`HISTORIES`、`FIRST_SEED` 同上）。先展開較輕的一端：`tests/storage/end-weight.test.ts` 比對兩端輪流數出的先後，`tests/storage/graph-file-entries.test.ts` 限制選邊的成本不隨歷史成長。改動搜尋後執行 `pnpm run test:path-search-mutants`：它逐一植入錯誤，每一種都必須被測試抓到。
- 規則分岔（#722）：`tests/storage/knowledge-forks-random.test.ts` 讓三台電腦各自取代、封存、恢復、裁決並互相匯入，每一步都拿提醒、標示、匯入預覽和測試自己從資料列算出的答案比較。平常兩條匯入路徑各跑 4 段歷史，`FORK_HISTORIES=0-160` 各跑 160 段。模型、錯版與成本在 `docs/experiments/knowledge-forks/`。
- 圖譜走訪（#649 P1-4）：`tests/storage/graph-walk-equivalence.test.ts` 在隨機合成世界上把整條走訪與逐列讀取的對照模型比較（第一次出現順序的節點、非關聯邊、關聯集合、每頁 cursor 與 partial 一致、上限、totals 只在第一頁），CI 跑 40 個世界各 4 次走訪，本機以 `GRAPH_WORLDS=300` 跑完整 300 個世界；`tests/storage/graph-walk.test.ts` 涵蓋 `pageSize` 1／2、所有專案小頁仍送出每條 `contains` 與專案層 `has_knowledge`、舊版與其他範圍的 cursor 回 `invalid_cursor`、頁內推導邊不多讀、較舊歷史與不合格列（作廢 Session、封存 Knowledge、作廢 Evidence、移除的關聯）不增加列數與執行次數、新語句走新索引而 Session 詳細資料與路徑搜尋仍走保留的舊索引、走訪尾端（沒有有效 Session 的 Knowledge：先依作廢 Session 由新到舊，再列出未掛 Session 的；第八輪起作廢的在前，頁間作廢或刪除 Session 只會把它的 Knowledge 移到還沒走到的步驟）在 150 個 Session 的世界以 `pageSize` 30 沒有空頁、尾端順序在 `pageSize` 3／4／180 相同、30／330／630 個沒有 Knowledge 的作廢 Session 時頁數為 ⌈(v+1)/20⌉ 且空頁不超過 ⌊v/20⌋（graph 紅隊 H2）、migration 61（1.8.0）在 1.4–1.7.x 形狀的資料（先退回 migration 59，再寫入引用其他專案 Session 的 Knowledge）上只把這些列的 `session_id` 設為 NULL（其他表與其他欄位不變，回報 `knowledgeSessionCleared`；`tests/storage/project-data-cross-project.test.ts` 以同一種資料的匯出檔匯入全新資料庫，結果與原地升級相同：同樣的 Knowledge、引用、取代關係與稽核紀錄，0 衝突，preview 與結果回報同一個筆數，再匯入一次不寫入；含懸空引用、單一專案匯出檔，以及本機把同一個 Session ID 記在另一個專案下時仍列為衝突，graph 紅隊第八輪 M1；再匯入同一份檔案時不回報 `knowledgeSessionCleared`，第九輪 L1；`last_confirmed_session_id` 指向其他專案或不存在的 Session 時，1.7.x 檔案（全部專案與單一專案）匯入、原地升級，以及升級後資料庫自己的匯出檔匯入另一個全新資料庫都是 0 衝突，該欄與 `last_confirmed_at` 一起清除，第九輪 M1；升級與匯入執行同一段查詢（`FOREIGN_SESSION_CITATIONS_SQL`），測試以合成矩陣（每個專案 98 筆 Knowledge：兩欄各七種引用：自己專案、其他專案、不存在、沒有、空字串、大小寫不同、前後空白，乘上有或沒有確認時間，含「手動確認」：沒有 `last_confirmed_session_id`、有時間）對照測試中逐格寫出的預期值，原地升級、全部專案檔與各單一專案檔匯入三條路徑的三個欄位逐列等於預期，兩種匯入檔各經記憶體中的 bundle 與 App／CLI 的串流讀取（列上只留計畫欄位、其餘放進暫存檔）各匯入一次，筆數與 report 也等於預期；把 `last_confirmed_at` 從版本時間欄清單拿掉時，串流路徑仍通過，因為規則的欄位由 `KNOWLEDGE_CITATION_RULE_COLUMNS` 自己列入，第十一輪 L2；Session id 含孤立代理字元的手改檔案，規則只清 `session_id` 時，`last_confirmed_session_id` 保留檔案原文、仍對得上那個 Session，照常匯入，第十一輪 L1；紅隊第十輪的突變（跨專案時連手動確認時間一起清）與把空字串當成沒有引用，都會讓這個測試失敗，第十輪 M1、L3；以較新者覆蓋時，本機那一列原本沒有引用就不計入 `knowledgeSessionCleared`，第十輪 L4；`session-deletion.test.ts` 與 `session-deletion-two-databases.test.ts`：永久刪除 Session，以及匯入引用本機已刪除 Session 的列時，`last_confirmed_at` 隨 `last_confirmed_session_id` 一起清除，手動確認不受影響，撤回手動確認不會還原已刪除 Session 的確認時間，第十輪 L1；`schema-migrations.test.ts` 檢查 migration 版本嚴格遞增且 `LATEST_SCHEMA_VERSION` 是最大值，第八輪 L3）、清除後每筆在自己專案的範圍只列一次，兩個觸發器拒絕之後任何在 `session_id` 或 `last_confirmed_session_id` 引用其他專案或不存在 Session 的寫入（同專案 Session 與 NULL 照常寫入）、尾端計畫測試讓 cursor 停在作廢 Session 的 Knowledge 中間，檢查接續讀取走 `ux_sessions_walk_seq`、沒有任何語句含 `NOT EXISTS`，並以別名（`SCAN s`／`SCAN k`／`SCAN p`）檢查全表掃描、`tests/storage/graph-walk-tracked-set.test.ts` 檢查 tracked 集合在頁間改變時的保證（graph 紅隊第六輪 M1，第八輪改寫）：專案階段只列專案節點，所以 ID 排在前面的專案被暫停、開始追蹤或永久刪除時，整條走訪都 tracked 的專案的 Knowledge 每筆恰好列一次；四種隨機頁間變動（暫停、開始追蹤、刪除、混合加上一般寫入）各 4 個種子 × 3 種 pageSize，0 遺漏、0 重複、沒有任何拒絕；`tests/storage/graph-walk-session-changes.test.ts`（graph 紅隊第七輪顧問發現）在作廢 Session 那一步與 Session 那一步中間永久刪除作廢 Session 時，它的 Knowledge 仍全部列出（42e102b6 的順序漏 8 筆中的 2 筆），並以作廢、刪除、還原、改寫、混合五種頁間變動各 4 個種子 × 3 種 pageSize 檢查 0 遺漏（還原作廢 Session 與改寫自身列的 Knowledge 除外，這是顯示類清單的已知界線）；以及沒有內容的專案節點在頁間寫入改變 `updated_at` 順序時仍全部出現（graph 紅隊第六輪 L1）、尾端、第一頁（專案範圍與全部專案，首頁 totals 除外）與後續頁的查詢計畫沒有暫存 B-tree 與全表掃描（graph 紅隊第三輪 H1），以及 migration 59 的回填
- Graph UI 的 scope filter、節點類型切換、畫面預覽量、資料載入上限、節點／關係統計、可讀預覽與 Session／Knowledge source navigation
- Agent report synthesis request 的建立、bounded context、sourceSessionIds 驗證、摘要回寫、重試 idempotency 與歷史版本保留
- Agent report synthesis request 的逾時回收、舊 Agent 寫入隔離、失敗請求 retry 與 UI 恢復流程
- Reports 的 Evidence 類型／關鍵字篩選只更新證據區塊，不重新渲染整份報告；原始工作紀錄與來源證據提供 10／20／50／100／All 的局部分頁控制
- project root 之外的 source path 會被拒絕
- 日期邊界依讀取的 IANA 時區：storage 測試固定以 `TZ=UTC` 執行（`packages/storage/vitest.config.ts`），也就是 server 在 UTC；`tests/storage/calendar-zone.test.ts` 以 `Asia/Taipei` 的檢視者驗證 Sessions、熱度、熱點、未結項、日報（分桶與四小時時段）與 recall 都換成檢視者的日界，報告提煉請求存下建立者的時區、Agent 的 Context 取到與 Web 報告相同的 Session（含取消、重試與 migration 50 之前的請求），`tests/storage/timeline-cursor.test.ts` 驗證時間軸的列表與每日計數用同一組日界、不帶時區時在 `TZ=Asia/Taipei` 下走同一個函式，以及跨越紐約日光節約那天（23 小時）的分桶；`tests/core/day-boundaries.test.ts` 涵蓋 23／25 小時的日子與聖地牙哥跳過午夜的那天
- 時間軸的 live 契約與 Web 的游標列表：`tests/storage/timeline-live.test.ts`（B8、B9：`limit` 1 走到一半時新增、恢復作廢或更正完成時間的 Session N 連到 A，走訪照常結束，關聯列在 A 之後、N 不在手上，重新走訪兩端都有），`tests/web/stores/timeline-pages.test.ts`（B10：每次「載入更多」剛好一個請求，連續 40 個空頁要 40 次動作、40 個請求且 cursor 每次都前進，只有關聯列的頁算進度，中止的請求不移動 cursor，沒有列的第一頁不自動送請求；B8 的 Web 部分：變更事件後從第一頁重讀。B10 的五項登記在 `issue-repros.json`，由 Web 專案的設定執行：hub／空頁／較舊 Session 與沒有列的第一頁在基準版因斷言失敗；連續空頁、只有關聯列的頁與中止的請求用到基準版沒有的「載入更多」，登記為 `branchOnly`）
- 時間軸一頁的讀取（#659 規模目標 7，review F3b）：`tests/storage/timeline-links.test.ts`（每頁 0／7／14 次執行、四條關聯語句的計畫都是外層 `SCAN a`、內層 `_walk` 索引、沒有暫存 B-tree，`PRAGMA reverse_unordered_selects` 之下逐頁相同）；`tests/storage/page-anchors.test.ts`（錨點清單的所有權：範圍內第二份清單、逸出範圍的讀取、同一條 SQL 兩次讀取交錯、既有寫入交易、交易外；三種開啟模式的 store 連線 `query_only` 都是 0；表名只出現在 `page-anchors.ts`）；`tests/storage/timeline-lifecycle.test.ts`（WAL 檔案資料庫加一條寫入連線：正常、提早停止、五種注入的錯誤、唯讀 store、`query_only`，每個情境後檢查交易已結束、另一條連線可寫且 `TRUNCATE` 後 WAL 為 0、`data_version`、每個讀取都已收尾，以及再讀一次與乾淨讀取相同）；`tests/storage/timeline-totals.test.ts`（`totals` 與逐列計算相同：六種時區與範圍、毫秒級日界、暫停專案、作廢、五種驗證形狀、跨界與開始晚於完成的 Session；每條統計語句 `completed_at` 每側一個條件；開始晚於完成的 Session 在五種範圍都列在完成那一天）；`tests/storage/timeline-page-model.test.ts`（40 個世界對照不用索引的模型）。用 `PRAGMA query_only` 代替唯讀資料庫的測試不涵蓋用到錨點清單的讀取：`query_only` 拒絕暫存表，唯讀開啟的連線不拒絕，所以時間軸的唯讀情境以 `read-only` 模式開啟的 store 測。VM 步數的關係（hub 由候選上限的 2 倍增到 10 倍不變、錨點加倍時填表最多加倍；歷史中的一個月：五條讀取都不隨範圍之後的 Session 成長，其中兩條另讀範圍後一天內完成的 Session，每筆不超過 7 步）由 `pnpm bench:timeline-links-vmsteps` 與 `pnpm bench:timeline-range-in-history-vmsteps` 以 `withReadProbe` 的 `vmSteps` 量測，需要 Node 26.8 以上，在 CI 的 `Storage (Node 26)` 執行。
- 檔案歷史列出的 Session 的未結項：`tests/redesign/fixed/review-r7-outstanding-items.test.ts`（B16：經正式匯入有 1,000 筆待處理未結項的 Session，`limit` 1 的續頁最多讀兩列未結項與一列計數，`pendingItemsOmitted` 為 998，計數只走 covering index）
- Session 列表把 `%`、`_` 當字面字元（Knowledge 搜尋共用同一個跳脫函式）
- 檢索（`search-repository.test.ts`，全部使用虛構合成資料）：多關鍵字、兩字與較長中文詞、自然語句、raw handoff 切段與段落標題、路徑正規化與 changed files 異常降權、Knowledge references 的 commit SHA 分離、編輯／封存／專案狀態變更後索引同步、`termHits`、既有資料庫的索引回填，以及 context 的 `task`／`paths`
- REST 拒絕非 loopback 的 `Host`（421）與不在白名單的 `Origin`（403）
- MCP server 以 in-memory transport 端對端測試：工具清單、annotations、instructions 長度、contract 只掛在寫入工具、prompts、`work_get_project_status`、`work_list_sessions`／`work_get_session`、分頁讀取未結項及 paused 專案 skip、Agent 建立報告／metadata 請求並出現在 context 的 `pendingRequests`

模擬 Agent 的 E2E 會直接開啟 server 使用的暫存 SQLite（`WORK_INTELLIGENCE_E2E_DB`，由 `playwright.config.ts` 設定並傳給 worker），因為候選回寫只有 MCP 工具、沒有 REST。這些測試需要先 `pnpm build`（`pnpm test:e2e` 會自動執行）。

第九輪 B2 先以同一合成資料量測，完整 recall 加上相關未結項的 finalize 提示 p90 為 175.48 ms，原知識頁提示由 B1 的 12.92 ms 增至 139.06 ms。CPU profile 與 SQL plan 顯示完整文字檢索和重複 correlated scans 的成本；改成在收尾以 pending 項目、來源標題／摘要及路徑直接排名，並材料化查詢條件與每筆分數後，相關提示降為 22.59 ms、原提示 18.58 ms；task context 為 155.86 ms，30 組門檻全通過。關鍵字使用既有中英 tokenizer，單次最多 24 個不同詞，路徑最多 20 個；來源摘要評分讀前 2,000 字，task context 額外使用既有前 20 筆 Session 檢索順序，較新的無關項目不會遮掉直接文字／路徑命中的舊項目。所有值均來自隔離合成資料。後續完整檢查的 task context／finalize 相關提示 p90 分別為 128.53／22.73 ms。相關未結項的 SQL 比對涵蓋一般英文大小寫與中文詞；SQLite 內建 lower 不提供完整 Unicode case folding，全形 Latin 或非 ASCII 大寫文字可能漏掉直接命中，排名只作核對指引。

## 資料規模下的排序量測

`pnpm bench:recall-scale [規模] [--json <新檔案>]`（先 `pnpm build`）在 OS 暫存資料夾建立合成資料庫，量測 roadmap Phase 0 第 3 步：正確答案放進大量相似資料後是否還排得到前面。規模是以逗號分隔、遞增的 Session 數，預設 `1000,5000,10000`；同一個資料庫逐級長大，每一級保留前一級的資料。排名與信心由 `pnpm eval:recall` 同一個評估器計算，所以數字可以和私有真實資料基線比較。只寫合成資料，結束時刪除暫存資料夾；`--json` 拒絕覆寫既有檔案。

題目有 12 個正例（K Knowledge、S 結構化 Session、R 答案只在 raw handoff、N 自然語句問句、P 路徑，中英文都有）、2 個未結項題（O，看 `work_get_context` 的 `relevant.outstandingItems`）和 4 個無答案題（X，每個查詢詞都出現在干擾資料中，但沒有一筆回答它）。目標日期最舊，干擾資料較新，因此新舊加權不利於目標。

干擾資料用固定亂數種子產生，每筆都模仿一個目標，但在所有欄位都固定拿掉該目標的一個內容詞，所以沒有一筆真的能回答那題；另外只加入一個來自其他目標的詞，避免拼出第二個答案。每 10 筆有 1 筆是困難近似項，標題含有其餘全部內容詞。資料裡有未結項（約 30% 的 Session）、raw handoff（約 20%）、Evidence（約 20%）和 Knowledge（每 10 筆 Session 約 1 筆，困難近似項會帶一筆同樣用詞的 Gotcha）。Knowledge 的建立與更新時間會改到和 Session 相同的時間軸，否則每筆 Knowledge 都會拿到完整的新近加分。

輸出每一級的 recall／context hit@1、hit@5、MRR、各類別排名與信心分布、無答案題中 `high` 的題目、未結項排名，以及目標沒有排第一時搶到第一名的紀錄（合成標題與命中欄位），方便分辨是候選召回還是排序問題。延遲每題只量一次，而且包含快照與 MCP 往返，同一規模在不同次執行間可以差一倍，只能看趨勢；效能門檻仍以 `pnpm test:performance` 為準。寫入時間會隨資料量增加，在本機 Windows 上 10,000 筆約需 15 分鐘，所以這項量測不放進 CI。

## 第九輪 B3 整理建議驗證

新增整理 request list／5-item＋10-Session context／100-proposal page 的 5,000 Session 基準，各 p90 上限 250 ms；最新完整檢查的 15 次取樣分別為 0.47／3.32／3.86 ms。回應大小測試保護 24,000 字元整理 context、固定 item／Session ID 與截短旗標，以及一般 context 的 pending 整理請求。儲存層／MCP／REST 測試確認提案不改狀態、重試、同專案與時間範圍、source/evidence 更新／作廢、整批回滾、policy skip、錯誤遮罩、migration 22→23、轉移／遮蔽及永久刪除。

建議準確度採獨立 Agent 真正閱讀合成 context 與完整來源，沒有以 hardcoded classifier 測自己。20 個預先建立答案的項目中，12 個確認完成／取代、8 個失敗／部分／回退／草稿或缺證據；Agent 未讀答案，核對 8 頁後提交 12 項正確建議，精確率 12/12、確認案例覆蓋 12/12、證據不足保留 8/8。公開 schema 與實際 storage submit 驗證後 pending 仍 20→20，重試未新增提案。小樣本只是這組合成案例，不代表實際資料的整體準確度；詳細資料見 [B3 合成評估](experiments/outstanding-cleanup-accuracy-2026-10-01.md)。

B3 複檢補上活躍 pending／awaiting_review 快照的 Agent finalize 完成／取代與 nextSteps 移除防護，並確認取消後恢復正常收尾、Web 人工更新仍可用。背景刷新遭後續刷新取消時，批次更新／復原與整理審核保留實際寫入結果；同頁未結項與建議刷新保留仍符合條件的勾選，切換範圍仍清空。回歸案例分別以 AbortError 與實際瀏覽器刷新驗證。

整理面板的三個瀏覽器案例涵蓋逐筆與批次接受／拒絕、接受前原狀、來源與證據跳轉、URL 審核狀態與第二頁重載、1440／960／375px 內部滾輪與鍵盤捲動、axe、Esc 與焦點返回，以及過期建議與取消後唯讀／清除選取。兩種清單均驗證同頁刷新保留仍符合條件的勾選；批次復原案例先確認畫面呈現復原後的本頁成員再重新選取。


## 實驗資料

`docs/experiments/` 保存仍被決策引用的合成實測。腳本只用合成資料或其副本，不接觸正式資料庫；數字是當次機器的樣本，不是產品 SLO。

| 檔案 | 用途 |
| --- | --- |
| `attention-query-probe.mjs`／`.results.json` | 提醒聚合的 SQL 計畫與 CPU profile |
| `related-query-probe.mjs`／`.results.json` | 相關工作索引在 5k／50k Sessions 的首次同步與暖讀取 |
| `related-work-candidates.mjs`／`-2026-10-09.json` | 相關工作候選與全掃描 oracle 的比對 |
| `session-read-projection-2026-10-10.json` | MCP Session 精準讀取的任務成本、p90 與 peak RSS |
| `agent-data-source-audit-2026-09-30.md` | 第八輪工作記錄的來源與時間核對 |
| `outstanding-cleanup-accuracy-2026-10-01.md` | 未結項清理建議的合成準確度評估 |
| `standalone-distribution-spike-2026-10-15.md`／`.mjs` | 不需要 checkout 的發行方式研究與原型 |
| `knowledge-reuse-attribution.mjs` | Knowledge 重用歸因重播（唯讀），說明見下方 Knowledge reuse attribution |
| `task-path-replay.mjs`／`.md` | 只給 `task`、不給 `paths` 時，能否由相似 Session 改過的檔案找到以 `appliesTo` 綁檔案的 Knowledge：重播原有四種變體，比較 `off`／`product`（出貨的 `inferred_path` 指標）與 `merged` 大小模擬；分嚴格與寬鬆兩種命中定義，唯讀、只輸出彙總 JSON。問題、方法、真實資料彙總、決策與被否決的方案見 [task-path-replay.md](experiments/task-path-replay.md)。用法：`pnpm build` 後 `node docs/experiments/task-path-replay.mjs --self-check`，或加 `--db <資料庫> --project <專案 id 或根目錄>` |

### Knowledge reuse attribution

`docs/experiments/knowledge-reuse-attribution.mjs` is a read-only replay that asks why a Knowledge item that could have been reused in a Session was or was not reported as applied. Run `pnpm build` first, then:

```
node docs/experiments/knowledge-reuse-attribution.mjs --db <database path> [--limit 500] [--json <new file>]
node docs/experiments/knowledge-reuse-attribution.mjs --self-check
```

- Opportunity: a (Session, Knowledge) pair in the same tracked project where the Session is not voided, the Knowledge was created before the Session started, was active then (an unexplained archived row is counted as `excluded_not_active`), its appliesTo covers a changed file by the product's `appliesToStrength` rule, and the Session is not the Knowledge's own source. Reported means a `knowledge_feedback` row of kind `applied`; `contradicted` is counted separately.
- Denominator: opportunities are split by the Knowledge's current status. `active_now` (still active) is the denominator of every class, cause, check and diagnostic below; `inactive_now` (active at the Session's time, archived or superseded since) is reported as a separate block with its own full / pointer_only / absent classes per variant (all `absent` by construction, because recall, file history and context scan `status = 'active'` only, and the replay uses the current state). The report prints a `provision rate (active_now)` line with the full / pointer_only / absent percentage per variant. Any `not_in_scan_set` left on active_now Knowledge is a real scan-set bug to investigate.
- Replay: per Session (once, cached) `getContext` runs with `{task}`, `{paths}` and `{task, paths}` (task = Session title, paths = first 20 changed files). Each pair is `full`, `pointer_only` (id only inside `omitted`) or `absent`. For pairs absent from the combined variant, `recall` (limit 30) gives the cause: `budget_trimmed`, `ranked_behind` or `no_match` (`applies_to_only` when no changed file is among the Knowledge references), plus counts for default `recall` and `getFileHistory` presence. Every class is cross-tabbed by reported, unreported and contradicted.
- Safety: the database is opened read-only and copied with `VACUUM INTO` to a temp folder; the store runs on the copy only and the folder is removed afterwards. The output is aggregate numbers only (no ids, titles, paths or project names); `--json` writes the same object to a new file and refuses to overwrite. `--limit` takes a deterministic every-k-th sample of the opportunities.
- Diagnostics (aggregate counts only, each verified with the product's exported matching functions, first match wins): **A** splits `no_match/applies_to_only` into `beyond_replayed_paths` (no matched file within the 20 replayed paths), `applies_to_budget_or_scan` (recall carries the appliesTo warning: the matching was not complete), `product_matcher_mismatch` (the script's matcher matches a replayed path but `storedAppliesTo` + `appliesToStrength` on the normalized queried paths do not), `reserve_crowded` (present in a Knowledge-only recall at limit 30, absent from the mixed one) and `unknown`. **B** profiles `pointer_only` by omitted section, reason (budget, duplicate or `beyond_limit`: ranked past the five relevant slots), possiblyStale, pointer shape (`with_title_and_path` entry versus `id_only`) and whether it ranked in the recall@20 Knowledge top 5. **C** buckets replayed Sessions by opportunity Knowledge count (1, 2-3, 4-5, 6-10, >10) with full / pointer_only / absent totals. **D** splits absent Knowledge missing from `getFileHistory` of its first three matched files into `scan_truncated`, `matcher_mismatch`, `crowding_limit5` and `unknown`, with independent tallies of whether a single-file call (up to 10 matched files) finds it and of glob versus plain appliesTo. A shape table of the raw replayed changed-file paths (absolute, backslash, project-name prefix, changed by normalization and so on) shows what the product's path normalization has to absorb. `maybe hidden by moreIds` counts absent pairs whose Knowledge sections kept more omitted ids than the pointer lists (it can overlap any cause).
- `--self-check` (and no `--db`) builds a fictional database through the real store API and asserts the expected counts through the same `--db` path. It also constructs a Knowledge whose only matching file is the 21st changed file, a rule archived after its Session (the one `inactive_now` opportunity, asserted absent in every variant and absent from the scan-set counters) and fourteen confirmed (not possiblyStale) Knowledge on one file (file-history limit of five; the context keeps five records, five path entries and three plain ids, so one rule is left out), and asserts the diagnostic counters above. It constructs full (reported, unreported, contradicted), `pointer_only`, `ranked_behind`, both `no_match` kinds and the not-an-opportunity cases (Knowledge newer than the Session, archived before the Session, the Knowledge's own source Session).
- Known biases: the replay reads the current database, so Sessions and Knowledge created after the original Session compete in the ranking and recency differs; the Session itself is indexed (supplements sourced from its own applied Knowledge are discarded and counted as `selfSupplementLeak`). Context and recall match `paths` against Knowledge appliesTo (the replay passes the first 20 raw changed files), so appliesTo-only Knowledge beyond those paths or outside the scanned set reaches an Agent only through `getFileHistory().knowledge`, the relaxed Knowledge search or `recentKnowledge`.

## 五項整合 A1 提醒聚合

`tests/storage/attention.test.ts` 使用隔離合成 SQLite 驗證混合來源、原狀態不變、全域請求來源再閘門、paused／unknown／void 排除、最新請求優先、220 個決策逐頁列完、索引未追平時標示可能有缺，以及來源失敗不洩漏正文。`tests/storage/attention-walk.test.ts` 以隨機歷史比對「從事實直接算出的清單」：逐頁接起來的每一列（單則或一組，含筆數與前 3 則）、總數與已收起的數量都要相同，各列提醒數的總和等於總數，兩頁之間有寫入時恰好回 `data_changed`；預設 40 組歷史，`ATTENTION_HISTORIES` 與 `ATTENTION_SEED` 可以放大或換種子。另有同一毫秒 4,000 筆、最前面 5,000 筆全部收起、200 個專案、兩頁之間延後到期與專案暫停。`tests/storage/attention-groups.test.ts` 驗證一個專案 200 個決策只佔一列而其他種類都在第一頁、列頭收起後落到次新一則、只剩一則與全部收起、收起的成員重新出現、篩選，以及兩頁之間新增或審核決策。REST 測試涵蓋成功、400 參數上限／未知欄位、policy skip、Origin 與固定 500 遮蔽。前端 store 驗證完整 query keys、全域快取共用、報告 server date 及獨立錯誤。

`tests/e2e/attention.spec.ts` 在兩語系及 1440／960／375px 檢查框內鍵盤捲動、URL／reload、axe、無水平溢出，同名 Knowledge 的精確來源歷史與 Esc，載入更多、整頁都已收起時自動往下讀，以及整理中／失敗來源不呈現健康空清單。`tests/e2e/attention-groups.spec.ts` 用真的伺服器驗證合併列：暴增、單則、逐則收起到清空、只選專案、只選種類、同時選，以及按「載入更多」時資料已變更會重讀且每列只出現一次。這些案例標記 cross-browser，三個 Playwright 引擎都執行；不等於 macOS Safari 實機驗收。正式數量及 p90 測量結果待本階段完成後記錄。

## 五項整合 B1 相關工作提示

`tests/storage/related-work.test.ts` 覆蓋同專案／已有雙向關聯、重複與正規化檔名、作廢／停用、未確認／超檔案上限、排序 top-5、上千個 Session 共用同一檔案、專案改名與永久刪除；`tests/storage/related-work-history.test.ts` 以隨機歷史逐項比對「從事實全部讀出再排序」，含索引未建、落後與其他行程持有寫鎖。REST 驗證 scope、Origin、嚴格 query 與未知錯誤遮蔽。Web store 驗證晚回應不顯示上筆 Session，錯誤保留重試。E2E 包含 12 種語言／主題／視窗組合、axe、鍵盤切換與不溢出，以及錯誤／索引整理中的空結果。

38 項 5,000 Sessions read-path 基準通過；相關工作 p90 2.57ms，gate 250ms。另有 [5k/50k 首次同步、暖讀取、CPU 與 SQL 探測](experiments/related-query-probe.results.json)，明示 50k 初次同步 1.21 秒與 partial，僅使用合成資料庫副本，不接觸正式資料。


## 報告段落呈現回歸

`report-presentation` 的 core／schema／storage／server／store／E2E 測試涵蓋群組呈現與引用保留、版本 CAS／冪等、來源失效拒讀寫、遮蔽及匯入／刪除生命週期。瀏覽器驗證使用純合成資料，涵蓋 375／960／1440px、繁中／英文，包含隱藏／恢復、改稿、axe、頁面溢出與 409 保留草稿及明確比較；取消再開啟編輯後，前一次較慢的比較回應不改動新草稿（元件測試與三瀏覽器 E2E），以及有未保存改稿時的放棄確認顯示在編輯框上方、「繼續編輯」與「放棄改稿」都能點按。此處描述驗證範圍；本機與 CI 結果另記於整合研究文件。

首頁洞察回歸使用超過 200 筆的完整 totals、空前期、同筆數專案及五種 verification 狀態驗證推導；UI 涵蓋雙語、1440／960／375px、axe、範圍／專案 URL 及載入／錯誤／空結果。沒有新增 API 或 SQL read path。


報告複製測試涵蓋來源拒讀、修訂 409、strict query、SQLite snapshot rollback、投影與引用一致、HTML／Markdown 逸出及基本報告安全輸出。新增 `exportReportPresentation (snapshot and Markdown)` 合成 read benchmark（p90 ≤ 250 ms）。瀏覽器測試在 12 組語言／主題／尺寸中模擬剪貼簿成功與拒絕、檢查預覽／複製一致、手動選取與下載、axe 對話框及來源失效。剪貼簿 stub 不代表 OS 剪貼簿或實機 Safari 已驗證。

### 提醒顯示偏好 A2

儲存層回歸覆蓋隱藏／restore、七天稍後期限與到期、來源同計數／同最新時間替換、source/preference CAS、停用／跨專案／全域來源、可攜式 roundtrip 與舊備份、來源及專案永久刪除、29→30 migration 與 tuple 唯一索引。REST 覆蓋 strict schema、origin、404／409、遮罩內部錯誤與 policy skip。瀏覽器涵蓋雙語／1440、960、375px 的隱藏、reload、restore、snooze、URL、總數不結案、axe 與 409；Playwright WebKit 不代表實機 Safari。5,000 Session 新增 suppressed preferences 的 p90 上限 500ms，偏好為已檢查來源的批次 lookup。

報告複製收尾同時補上完整匯入只使用指定 fixture 專案、移除 route 前等待已送出請求、來源批次 undo 後重新載入已恢復清單，以及知識頁成功寫入不受背景刷新 AbortError 影響的回歸。完整 E2E 保留三瀏覽器與所有案例；本機以單一 worker 排除跨測試背景寫入競態。

報表複製預覽的三瀏覽器回歸會在「已複製」主按鈕上明確停留滑鼠再跑 axe，涵蓋繁中／英文，防止標籤寬度改變讓低對比 hover 狀態偶然避開檢查。沿用既有合格背景 token，hover 以邊框呈現。

總覽工作熱度版面驗證包含兩語系／1440、960、375px：熱度完整寬度、位於 KPI／洞察／提醒之前且首屏可見，日期入口導向報告、axe 與實際 scroller 水平邊界。

## 時間軸自動符合區間（2026-10-10）

`tests/e2e/timeline-fit.spec.ts` 的 18 項三瀏覽器案例覆蓋繁中／英文與 1440／960／375px：首次掛載、手機清單轉桌面、全年期間、resize、手動縮放保留、清單切回圖表、期間切換及 reload。斷言實際 scrollWidth／clientWidth，不先點顯示整個期間按鈕，並執行 axe。

Agent 決策回歸以模擬 SSE 取代背景刷新驗證 Knowledge 建立與來源提升仍回傳成功，並核對兩個寫入只執行一次。

工作熱度的 dashboard-layout E2E 同時核對 53 週 grid 初開／resize 的容器滿寬、無橫向溢位、正方形日期格、最末週可見及鍵盤日期移動，涵蓋雙語／三尺寸／三瀏覽器。

- Session「可能相關」：`related-work.spec.ts` 在中英文與 1440／960／375px 下檢查說明、日期、標題及長路徑距外框至少 12px，並保留五筆來源、鍵盤跳轉與無障礙檢查。

- 整理未結項：保留本專案已載入資料時，延遲背景清單刷新不會停用建立請求；第一次載入及跨專案資料未知時仍禁止建立，單元與三瀏覽器延遲回應案例檢查此區別。

### 原生圖表與歷史 Mermaid 保留

Schema／REST／MCP／storage 驗證新增圖表必須明確指定 architecture v1；缺少 kind 或版本、Mermaid 寫入與未知版本拒絕，finalize 失敗不留下部分 Session。歷史匯入走獨立 portable schema，保留 source、kind、id、版本、作廢狀態；round-trip、遮蔽、永久刪除與 schema 升級覆蓋維持。跨瀏覽器 E2E 驗證原生 200 節點、歷史來源不執行 HTML、複製成功／失敗、下載原始內容、URL 重載、焦點、雙語主題與 axe。本次實機 Safari／觸控依使用者指示免驗；三瀏覽器自動化結果與實機結果分開記載。

## Session 精準讀取驗證

`session-agent-read.test.ts` 與 MCP dispatcher 測試核對完整模式相容、固定欄位／依賴、歷史缺漏、作廢／拒絕決策／更正驗證、UTF-16 snapshot 長度、實際讀取稽核，以及 WAL 並行寫入下的一致讀取快照。未選資料族群的 SQL 必須為零；無任意欄名或 post-trim full detail。

5,000-Session 效能 gate 加入 completion、handoff 與指定 native source 三例，各 p90 ≤250 ms（寬鬆 CI 門檻）。`node apps/mcp/bench/session-projection.bench.mjs [--projected]` 使用純合成小型／大量附件資料，計入 initialize instructions、tools/list、操作索引、完整 skill、初次操作契約、輸入、所有補查、JSON 文字、SDK envelope、SQL prepare、延遲與獨立程序 peak RSS。handoff 另讀 changed files／Evidence，不能隱藏補查成本。每組工作流先暖機 3 次，再量 15 次；JSON-RPC frames 是 in-memory 訊息的序列化 bytes，並非實體網路流量。`WI_PROJECTION_SOURCE_ROOT` 可指向已建置舊版；`WI_PROJECTION_OUTPUT` 保存 JSON。

可選固定參考 tokenizer：在開發環境安裝 `tiktoken==0.12.0`，設定 `WI_PROJECTION_TOKENIZER_PYTHON`，使用 `scripts/measure-reference-tokens.py` 的 `o200k_base`。這不增加執行期依賴；參考 token／SDK envelope 不是 Codex 實際模型注入量或計費 token。原始快照 metadata 的 UTF-16 長度透過 SQLite scalar function 計算，保持 emoji 語意；讀取指定 raw metadata 時仍必須掃描來源文字，未選 raw 時則完全不查詢它。

MCP 精準讀取前後成本：三組獨立程序的全部任務參考文字 token 中位降幅 30.45%–30.95%，相對 p90、一次補查上限與 peak RSS 110% 門檻均通過。小型 handoff 仍增 4.21%–4.55%，保留完整讀取建議；大型任務下降 60.68%–84.20%。含全部啟動 resource 的原始結果、限制與契約 fingerprint 見 [實驗資料](experiments/session-read-projection-2026-10-10.json)。

架構圖未支援格式的攔截回歸在所有斷言後以 `page.unrouteAll({ behavior: "wait" })` 等待背景 handler，避免 WebKit teardown 先銷毀 `route.fetch()` 回應而誤報 `Response has been disposed`；原 timeout 與 UI／CSP 斷言保留。

`tests/e2e/page-width.spec.ts` 使用主導覽實際切換圖譜與其他六個主要頁面，對繁中／英文及 1920／1440／960／375px 比較內容左右邊界、可用寬度與水平溢位；三瀏覽器各執行8種組合。1920px 舊版可重現切出圖譜後縮窄400px；修正保留響應內距及穩定捲軸預留，不改頁面高度。

架構圖閱讀器在 reload 後的鍵盤 resize 回歸改由 separator locator 發送 Home／ArrowRight，防止面板啟用時的焦點移動讓全域鍵盤輸入落到其他控制項；保留640px響應斷言、22次方向鍵與原timeout。PR #238 CI首輪Chromium此處失敗後完整重跑成功，證據保留，不稱首輪全綠。


## 1.5.1 報告回歸

以隔離 SQLite／MCP client 驗證固定來源不受最新 200 筆窗口影響、全來源快照、來源／證據分頁、作廢／暫停政策與覆蓋分母。回傳大小測試使用長摘要／證據，檢查整體 JSON 字元上限、明確省略與 full 相容性。Web 測試確認延遲／失敗時不呈現空狀態或建立操作，長摘要展開仍保留原文。

coverage 與瀏覽器整合採序列執行，保留既有 axe 與 timeout 門檻；合成測試不能等同實機 Safari、OS Clipboard 或使用者資料庫性能。
