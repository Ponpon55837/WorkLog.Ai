# 任務：用量掃描：補讀父檔的統計與提示、開頭損毀的壓縮檔（#580、#562、#561，雲端）

輪次：w1-usage-scan 第 1 輪｜產品改動：有

不變式範圍：單點（只動用量掃描的統計與提示；完整檔案的用量數字不變）

共用狀態：無（掃描只讀檔，結果經既有的背景工作行程回傳；不碰資料庫，也沒有跨行程寫入）

欄位讀者：UsageCacheCounts、UsageReport、UsageScanResponse 只加欄位；用 `git grep -nE "UsageCacheCounts|UsageReport|UsageScanResponse|unreadableFiles|SELECT \\*" -- packages apps scripts tests` 逐一處置

基準：2f5c64f963bdede52e8a00074f71c10a40d1add1
分支：claude/w1-usage-scan（從 origin/claude/exit-p2-b3-r1 的上述提交開）。

盤點處置：W1、W2、W6、W8、W9、N1 的變動是第一階段出口、變更佇列與投影框架造成的寫入點增減，全部經過同一批 trigger；T1、C2 的變動是搜尋索引改成投影後刪掉舊 trigger 與舊的同步函式（在另一個分支）。本任務不改這些寫入點，都不影響。

## 開工第一步
先在基準上逐條重現 issue 的現象；重現不了就停下回報。設計原文寫在較早的版本上，和現在的程式或下面的裁定不一致時，以現在的程式與裁定為準，並在回報列出每一處不一致。

### #580 驗收清單
- [ ] 將父檔補讀納入掃描工作的統計。以現有解析器接收的位元組為口徑。上面的完整父檔與壓縮父檔兩組應分別列出 1 筆補讀及 513 位元組，或在既有統計反映總共 2 檔、1,438 位元組。用量仍為 50／5、1 個回應。
- [ ] 多個近期分叉共用同一舊父檔時，實際補讀一次就只計一次。沒有近期分叉依賴的舊檔照常略過。取消、掃描期限與專案來源範圍沿用現有行為。
- [ ] 核對診斷 CLI 的 JSON，以及正式 CLI／Web 共用的 `cache.parsed`。若 `parsed` 要維持只計一般完整解析，則保留現有欄位語意，另列父檔補讀統計並在文件說清楚。`bytesRead` 的驗收以解析器接收到的資料量為準。[正式輸出對應] · [用量頁解析件數]
- [ ] 若已有工具把 `parsed` 當快取命中率的分母，先用獨立的補讀欄位驗證用途，避免把不經快取的補讀算成快取未命中。修正後再以同一組合成資料對照報告與解析器實際工作量。

### #580 的設計（issue 上的顧問設計原文；行號是舊版的，以現在的程式為準）
~~~text
#### 建議做法（顧問設計，已對照 `2ab4231d` 的程式碼）

**根因**：`probeSkippedParents`（`packages/shared/src/agent-usage/scan.ts:204-221`）呼叫 `extractFile` 後沒有接回傳值。`bytesRead` 與 `unreadable` 都在那個回傳值裡，所以 #580（補讀沒進統計）和 #562（補讀失敗沒提示）是同一行程式造成的，建議同一個 PR 處理，本卡只負責統計欄位。

**統計欄位：新增，不改既有語意**

`UsageCacheCounts`（`types.ts`）加兩個欄位：

```ts
parentProbes: number;      // 為了扣除分叉重播而補讀的日期範圍外父檔數，每個檔案只計一次
parentProbeBytes: number;  // 這些補讀送進解析器的位元組（壓縮檔以解壓後計，和 bytesRead 同口徑）
```

- `parsed`、`bytesRead` 維持現在的意思（一般完整解析與增量讀取）。理由是 issue 驗收第 4 點：補讀不經快取，併進 `parsed` 會被當成快取未命中。
- 解析器實際工作量 = `bytesRead + parentProbeBytes`、檔數 = `parsed + appended + parentProbes`。這條等式寫進 `docs/user-guide.md` 用量一節與 `scripts/agent-usage-report.mjs` 的說明。
- issue 的合成案例結果應為：完整父檔與壓縮父檔兩組都是 `parsed: 1`、`bytesRead: 925`、`parentProbes: 1`、`parentProbeBytes: 513`；用量仍為 50／5、1 個回應。

**資料流**

1. `summarizeFiles` 把 `counts` 傳給 `probeSkippedParents(state, skipped, options, counts)`。
2. 迴圈內 `const probed = await extractFile(...)`，之後 `counts.parentProbes += 1; counts.parentProbeBytes += probed.bytesRead;`。`probed.unreadable` 交給 #562 的欄位使用。
3. 「同一父檔只補讀一次」已由 `byId.delete(fork.parent)` 保證，計數自然只加一次，不需要另外去重。順手把 `byId` 的 key 轉小寫，和 `withoutCompressedTwins` 的比對方式一致（目前一邊轉小寫、一邊沒有）。
4. 取消與掃描期限：`extractFile` 本來就會拋 `UsageScanAbortedError`／`UsageScanTimeoutError`，行為不變。

**對外輸出**

- `apps/server/src/usage-response.ts:154` 的 `cache` 目前只挑 `reused`、`appended`、`parsed`。加上 `parentProbes`（`packages/core/src/usage.ts` 的 `UsageCacheCounts` 同步）。位元組不放進 Web 回應，只留在診斷 CLI 的 JSON，和現況的 `bytesRead` 一樣。
- `apps/web/src/views/UsageView.vue` 的 `cacheNote`：`parentProbes > 0` 時在同一行後面加「另補讀 {count} 份較早的父對話」，為 0 時文字不變。
- `formatTable`（`report.ts`）的診斷輸出加一行 `parent probes: N files, M bytes`。

#### 影響範圍

- `packages/shared/src/agent-usage/scan.ts`、`types.ts`、`report.ts`
- `packages/core/src/usage.ts`、`apps/server/src/usage-response.ts`
- `apps/web/src/views/UsageView.vue`、`apps/web/src/i18n/locales/zh-TW.json`、`en-US.json`
- `docs/user-guide.md`（用量）、`docs/rest-api.md`（`cache` 欄位）、`scripts/agent-usage-report.mjs` 的說明文字

#### 測試與驗證方式

- `tests/shared/agent-usage-codex-fork-order.test.ts` 既有的「parent file was last written before since」案例加上統計斷言；另加「兩個近期分叉共用同一舊父檔 → `parentProbes: 1`」「沒有分叉依賴的舊檔 → `parentProbes: 0`」。
- `tests/shared/agent-usage-zst.test.ts`：壓縮父檔的 `parentProbeBytes` 等於解壓後大小。
- `tests/scripts/agent-usage-report.test.ts`：`--json` 含新欄位，issue 表格四列逐列比對。
- `tests/server/usage.test.ts`：回應的 `cache.parentProbes`；`tests/e2e/usage.spec.ts` 驗 `cacheNote` 文案。
- 交換輸入順序各跑一次，數字相同。

#### 與 #659 的關係

沒有相依，也不衝突。#659 把 #580、#562、#561 列在範圍外，改動集中在 `packages/shared/src/agent-usage` 與 `apps/server/src/usage-*`，不碰 `packages/storage`、不動 schema。main 解凍後可以直接做，不必等任何階段。

#### 風險或待決問題

- `cache` 這個欄位名稱已經不只描述快取。這次不改名，避免破壞既有 JSON 使用者；之後若再加掃描統計，再考慮另開 `scan` 物件。
- 補讀會把整份舊父檔讀完，目前沒有大小上限。新欄位讓這個成本看得見，要不要設上限等有實際數字再決定。
- Web 回應是否也要帶位元組：建議先不帶，維持和 `bytesRead` 相同的處理。


~~~

### #562 驗收清單
- [ ] 日期範圍外的壓縮父檔若因分叉去重而補讀失敗，CLI 與用量頁都指出結果可能不準確。提示應涵蓋重播未扣除造成的高估。其他可讀紀錄照常統計。
- [ ] 用上表固定資料覆蓋依專案掃描和 CLI 直接掃描目錄。截斷組應回報 1 份未完整讀取的父檔，完整組仍為 50／5 和 1 個回應，交換掃描順序結果一致。
- [ ] 兩個近期分叉依賴同一個舊父檔時，同一檔只回報一次。沒有近期分叉依賴的舊檔維持略過。取消與掃描期限仍生效。
- [ ] 若讀到的父檔資料不足以安全扣除重播，保留可計算的結果並明確提示不確定性。若無法可靠區分高估或低估，先採用「用量可能不準確」的提示，並保留原始檔供重掃。

### #562 的設計（issue 上的顧問設計原文；行號是舊版的，以現在的程式為準）
~~~text
#### 建議做法（顧問設計，已對照 `2ab4231d` 的程式碼；補充 12 月 1 日那則留言）

**先把問題講準**：分叉重播扣不掉有三種原因，現在都沒有提示。

| 情況 | 程式位置 | 目前結果 |
| --- | --- | --- |
| 父檔在日期範圍外，補讀時截斷或損毀 | `scan.ts:216` 丟掉 `extractFile` 回傳的 `unreadable` | 多算，`unreadableFiles: 0` |
| 父檔在掃描範圍內但截斷 | `scan.ts:162` 記入 `unreadableFiles`，文案只說「可能低估」 | 多算，提示方向相反 |
| 來源集合裡沒有父檔（#580 表格第 4 列） | `codex.ts:720-722`：`if (!tuples \|\| !session) continue;` | 多算，沒有任何訊號 |

三種情況在 `linkCodexForks` 的表現相同：找不到父對話的 token 累計，或只讀到前半段。所以提示應該掛在「分叉」上，不是掛在檔案上。

**報告新增兩個欄位**（`UsageReport`，`types.ts`）

```ts
/** 日期範圍外、為分叉去重而補讀卻沒讀完的父檔數；每個檔案只計一次。 */
unreadableParentFiles: number;
/** 父對話資料缺漏或不完整、重播可能未扣除的分叉數；用量可能高估。 */
codexForksUnverified: number;
```

不併入 `unreadableFiles`：那個欄位的文件與文案是「可能低估」，併進去會讓既有使用者讀錯方向。

**資料流**

1. `ScanState` 加 `codexIncompleteThreads: Set<string>`。
   - `probeSkippedParents`：`const probed = await extractFile(...)`；`probed.unreadable` 時 `state.unreadableParentFiles += 1`，並把 `fork.parent` 加入集合。
   - `scanFile`：`full.unreadable` 且該檔有 Codex 內容時，把這個檔的 thread（`ctx.metaId ?? ctx.fileId`）加入集合。放在 `endCodexFile` 之前取值。
2. `linkCodexForks` 逐個分叉判斷：
   - `tuples` 不存在 → `codexForksUnverified += 1`（父檔缺漏，或截斷到一筆用量都沒讀到）。
   - `tuples` 存在但父 thread 在 `codexIncompleteThreads`，而且候選迴圈在還有 `credited` 候選時就 `break` → `codexForksUnverified += 1`。父檔雖截斷、但所有重播都已比對扣除時不計，避免誤報。
3. 已讀到的部分照常使用：截斷前的累計仍可扣掉對應的重播，其他紀錄照常統計，不丟棄任何可計算的結果。
4. 兩個近期分叉共用同一個截斷父檔：`byId.delete` 讓檔案只補讀一次，`unreadableParentFiles` 為 1、`codexForksUnverified` 為 2。兩個數字的意思不同，文案分開寫。

**對外輸出**

- `UsageScanResponse`（`packages/core/src/usage.ts`、`apps/server/src/usage-response.ts`）加 `forkParents: { unreadableFiles: number; unverifiedForks: number }`。只有數量，不含路徑或對話識別碼。
- `UsageView.vue`：`unverifiedForks > 0` 時顯示一則 `UiFlash`（`data-testid="usage-fork-unverified"`），文案：「有 {count} 段分叉對話找不到完整的父對話，重複的用量可能沒有扣除，這段期間的數字可能偏高。原始檔案不會被更動，下次掃描時會再試一次。」
- 既有的 `usage.unreadableDescription` 把「用量可能被低估」改成「用量可能不準確」。同一份截斷檔可能同時造成低估（自己的後半段）和高估（子分叉的重播），issue 驗收第 4 點也要求無法區分時用中性說法。
- CLI：`formatTable` 的診斷行、`formatForAgent` 的提示段落各加一行；`report.ts` 現有的 `usage from them may be undercounted` 同步改寫。

#### 影響範圍

- `packages/shared/src/agent-usage/scan.ts`、`codex.ts`、`state.ts`、`types.ts`、`report.ts`
- `packages/core/src/usage.ts`、`apps/server/src/usage-response.ts`
- `apps/web/src/views/UsageView.vue`、`apps/web/src/i18n/locales/*.json`
- `docs/user-guide.md`（用量）、`docs/rest-api.md`、`docs/troubleshooting.md`（若有壓縮檔條目）

#### 測試與驗證方式

- 沿用 issue 的三列合成資料（兩個串接 Zstandard frame，只截斷第二個）。截斷組預期：`unreadableParentFiles: 1`、`codexForksUnverified: 1`，數字仍是 150／15（無法安全扣除就不扣）；完整組 50／5、兩個欄位為 0。
- 不指定起日的截斷組：`unreadableFiles: 1` 加上 `codexForksUnverified: 1`。
- 沒有父檔：把 `tests/shared/agent-usage-codex-fork-order.test.ts` 的「counts everything when the parent file is missing」補上 `codexForksUnverified: 1`。
- 父檔截斷在重播之後（所有候選都已比對）→ `codexForksUnverified: 0`。
- 兩個分叉共用同一截斷父檔、交換掃描順序、依專案掃描（`tests/server/usage-zst.test.ts`）與 CLI 直接掃描目錄各一組。
- `tests/e2e/usage.spec.ts`：新提示出現、既有 `usage-unreadable` 文案更新。

#### 與 #659 的關係

沒有相依，也不衝突（#659 明列在範圍外）。不碰 `packages/storage` 與 schema。屬於「看起來確定、其實是錯的」這一類，建議 main 解凍後和 #580 同一個 PR 優先處理；#561 可以接著做，因為無法歸屬的壓縮檔正好也可能是某個分叉的父檔。

#### 風險或待決問題

- **不是每個父檔缺漏的分叉都真的多算**。`state.codexForks` 只收「開頭有已計入候選」的分叉，但候選可能是子對話自己的請求。所以文案用「可能偏高」，不寫確定多算多少。
- **依專案掃描時父檔在別的專案**：父檔不在這次的來源集合，會被算成 unverified。可以讓 `runUsageScan` 把來源探索找到的全部 Codex 檔當作「只供比對的父檔候選」傳進掃描器（只讀 token 累計，不計入用量、不回報）。這會讀到未勾選專案的檔案，需要先決定是否接受；建議列為第二步。
- 既有文案「可能被低估」改成「可能不準確」會動到 README／使用手冊的對應句子，依 docs 規則同一個 PR 更新。


~~~

### #561 驗收清單
- [ ] 一份第一個 block 就截斷的壓縮檔，加上一份正常紀錄，依專案掃描時，正常紀錄照常統計，回應與用量頁指出有壓縮檔無法讀取或歸屬。
- [ ] 正常的壓縮檔與一般檔不受影響，數字與 1.7.12 相同。
- [ ] 不會把其他專案的檔案路徑或內容帶進回應，只回報數量。

### #561 的設計（issue 上的顧問設計原文；行號是舊版的，以現在的程式為準）
~~~text
#### 建議做法（顧問設計，已對照 `2ab4231d` 的程式碼）

**根因**：`readRolloutCwd`（`packages/shared/src/agent-usage/sources.ts:85-109`）把三種結果都回成 `null`：讀完前 20 行沒有 `session_meta`、超過 1 MB 放棄、以及串流出錯（`catch { return null; }`）。前兩種是「這不是可歸屬的 Codex 對話」，第三種是「檔案壞了，不知道它是誰的」。只有第三種需要提醒，現在分不出來。

**做法：來源探索回報「無法歸屬的壓縮檔」數量，不猜專案**

1. `readRolloutCwd` 改回 `{ cwd: string | null; failed: boolean }`。`failed` 只在 `catch` 分支、而且 `isCompressedRollout(path)` 時為 `true`。在讀到 `session_meta` 之後才出錯的檔案已經提早 `return`，不受影響，仍由掃描階段記入 `unreadableFiles`。一般 `.jsonl` 檔即使讀取出錯也維持現在的 `null`，行為和 1.7.12 相同。
2. `readCwds` 另外收集 `failed` 的檔案路徑；`UsageSources` 加 `unattributedCodexFiles: string[]`。路徑只在 server 行程內使用。
3. `runUsageScan`（`apps/server/src/usage-scan.ts`）：
   - 有指定 `since` 時，只保留 mtime ≥ `since` 的檔案。和 `scanFile` 的規則一致：最後寫入早於起日的檔案不會有期間內的用量，不該讓使用者為舊檔擔心。
   - `UsageScanOutcome` 加 `unattributedFiles: number`。
   - 這些檔案不加入 `paths`，不計入任何專案，也不當成零用量。
4. `UsageScanResponse` 加 `unattributedFiles: number`（`packages/core/src/usage.ts`、`usage-response.ts`）。回應只有這個數字。
5. `runUsageSources`（專案選擇器用的來源預覽）同樣回 `unattributedCodexFiles: number`，讓使用者在掃描前就能看到。這一步可選，首版可以只做掃描回應。

**畫面與 CLI**

- `UsageView.vue`：`unattributedFiles > 0` 時顯示 `UiFlash`（`data-testid="usage-unattributed"`）：「有 {count} 份壓縮的 Codex 對話紀錄開頭就無法讀取，無法判斷屬於哪個專案，沒有計入任何專案的用量。若這段期間的數字偏低，可能和這些檔案有關。」
- 這個數字是整台電腦的 Codex 資料夾，不限於勾選的專案，文案要寫清楚「可能」而非「你的專案少了 N 份」。
- `pnpm usage:report`（`apps/server/src/usage-cli.ts`）的文字輸出與 `--json` 帶同一個欄位；`--for-agent` 文字加一行。直接掃描資料夾的舊 script 不經來源探索，行為不變（那條路徑本來就會記 `unreadableFiles`）。

**和 #562 的銜接**

無法歸屬的壓縮檔可能正好是某個近期分叉的父檔。#562 做完後，這種分叉會出現在 `codexForksUnverified`。兩個提示各自成立，不需要互相推導。

#### 影響範圍

- `packages/shared/src/agent-usage/sources.ts`（`readRolloutCwd`、`readCwds`、`resolveUsageSources`、型別）
- `apps/server/src/usage-scan.ts`、`usage-response.ts`、`usage-cli.ts`、`usage-worker*.ts`（outcome 經 worker 傳遞時要帶新欄位）
- `packages/core/src/usage.ts`
- `apps/web/src/views/UsageView.vue`、`apps/web/src/i18n/locales/*.json`
- `docs/user-guide.md`（用量）、`docs/rest-api.md`、`docs/troubleshooting.md`

#### 測試與驗證方式

- `tests/shared/agent-usage-sources.test.ts`：一份第一個 block 就截斷的 `.jsonl.zst` 加一份正常檔 → 正常檔歸屬不變，`unattributedCodexFiles` 長度為 1。既有的「session_meta is late, huge, unreadable or missing」案例確認只有串流錯誤會計入，行數或大小超限不計。
- `tests/server/usage-zst.test.ts`：依專案掃描的回應 `unattributedFiles: 1`，其他數字和沒有壞檔時完全相同；回應 JSON 全文不含任何路徑字串（對回應做字串搜尋）。
- `since` 晚於壞檔 mtime 時為 0。
- 正常壓縮檔與一般檔的既有測試數字不變。
- `tests/e2e/usage.spec.ts`：提示出現與不出現兩種情況。

#### 與 #659 的關係

沒有相依，也不衝突（#659 明列在範圍外）。不碰 `packages/storage` 與 schema，main 解凍後可獨立出貨。建議排在 #562／#580 之後，三張共用同一批合成壓縮檔 helper。

#### 風險或待決問題

- **範圍是全機**：壞檔可能屬於使用者根本沒追蹤的專案。提示會出現在每一次依專案掃描，直到檔案被修好或移走。若覺得太吵，可以改成只在來源預覽顯示，掃描結果不顯示。建議先顯示，因為「漏算而不自知」的代價比較高。
- **`since` 過濾需要對壞檔 `stat`**：只對 `failed` 的檔案做，數量很少，成本可忽略。
- 是否把這些檔案交給 #562 當「只供比對的父檔候選」：開頭就截斷的檔案讀不到任何用量，幫不上忙，不做。
- `readRolloutCwd` 的 `catch` 也會吃掉權限錯誤（`EACCES`）。一般檔的權限問題目前同樣靜默，是否一併計入可以另外討論；首版只處理壓縮檔，維持 issue 的範圍。


~~~

## 主會話裁定（優先於設計原文）
- 三張同一組檔案，照 #580 → #562 → #561 的順序做。
- 新增欄位只加不改名；回應裡不得出現任何檔案路徑或對話內容。
- 只用合成對話檔測試，不讀這台機器上任何真實的對話紀錄。

## 完成條件
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node node_modules/typescript/bin/tsc -p tsconfig.e2e.json --noEmit` 通過；packages/shared 相關、apps/server、apps/web 測試各一次；`tests/e2e/usage.spec.ts`（`--trace off`）。
- 新測試要能在 Node 24 與 Windows 跑；不用固定埠、不量牆鐘時間；路徑比對用既有工具。
- 每個錯版實際改壞一次（不提交），用 `timeout 120` 包起來、單獨跑（`-t`），附變紅的斷言；結束後確認沒有留下測試行程。
- 使用者文件、`docs/releases/1.8.0-notes.md`（中英各一條）與 `CHANGELOG.md` 照現有格式更新；介面文字中英都要，繁中不用敬語。
- 一個 issue 一個提交，每個都能建置並過型別。訊息說明根因、式子與成本，寫「不得單獨發行」，不寫模型名稱。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、不疊床架屋、同類一起找、不為過關動測試、結果如實）。S 與 redesign 開頭的檔案你都讀不到，需要的內容都在本檔。
依據：上面的設計原文（主會話的 issue 分類把這幾張列為獨立項目，不屬 Phase 2–4）；工作記錄查詢 S/wi-q/s-usage.out；盤點 S/redesign/research-p2-prestart-inventory.md。
不做前例研究：設計原文已由顧問對照過程式與前例，這輪只實作。

## 資源與固定規則
- 資源：可跑測試。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt），`pnpm install --frozen-lockfile` 後 `pnpm build`。單一指令兩分鐘內，更久放背景。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout`、`worklog-ui`、`worklog-web-code-style`、`worklog-docs-writing`。
- 不改 `work-baseline.json`、`scale-known-violations.json`、`expected-differences.json`、`body-differences.json` 等凍結檔，不改 migration。只推 `claude/w1-usage-scan`，不推別的分支、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。任務書與程式現況衝突、或照做會加出沒有讀者的機制時，停下回報。

## 輸出
最後一則回覆，繁體中文，標題「# 用量掃描 回報」：起訖 SHA；逐張 issue 的重現與結果；驗收清單逐條對照；和設計原文不一致之處；介面改動全文；實際輸出；每個錯版的變紅證據；要主會話裁定的；根因；## 四問；## 同類（附 git grep 指令）；## 主張分級；## 反例嘗試；## 與前例的差異；## 前例搜尋紀錄（`- 查詢：…｜領域：…`，沿用就寫沿用）；## 未查。
