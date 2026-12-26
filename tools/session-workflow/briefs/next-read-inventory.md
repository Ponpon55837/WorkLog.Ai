# 下一步讀取 盤點與設計回報

基準：66e3396328eddde4d3d4ddb35193c7aa8eafdca7

## 結論

1. **根因成立，但範圍比五個症狀大。** `ContextOmission.readWith` 是任意字串（`packages/core/src/index.ts:3953`），沒有型別或測試把它連到目標工具的輸入。五個症狀之外另有 16 項失敗或缺口。
2. **建議（H）：指引改由一張有型別的有限表 `NEXT_READS` 產生。** 每筆就是分派工具收的 `{operation, arguments}`，省略列只寫 `read: 編號`。原型的型別檢查通過，19 列省略用真的 stdio 連線照抄，全部成功。
3. **字數只達成一半。**

| 項目 | 結果 |
|---|---|
| 固定閱讀 | 每種語言 −113 字 |
| 全部合約 | −1,094 字 |
| 開工回應的長度差（1,000 次） | 中位 −6、平均 −7.9、最大 +134 |
| 變長的次數 | 338 次 |
| 每列編號由 3 個減為 2 個 | 中位 −60、最大 +95，變長 142 次 |

回應上限沒有提高，多出的字會擠掉其他內容。所以「每一次回應淨增 ≤ 0」目前**沒有達成**。

4. **兩個症狀的描述要修正。**
   - #553 前半在基準已修好：送 `task` 會提示用 `q`。剩下的是錯誤附上整串參數。
   - 症狀 5 的「近期決策沒有編號」只發生在全部重複時（202/1,000），內容已在別處列出。真正被裁掉編號的是 `recentKnowledge` 和 `relevant.sessions`。

設計把握：

| 項目 | 等級 |
|---|---|
| 指引表與型別 | H |
| #553 | H |
| #592 改單一上限 | H |
| 合約去重 | H |
| 合併成 `reads` | M |
| 每列兩個編號 | M |
| #572 只加規則句 | M |
| 特殊檔名規則 | M |
| 超寬編號 | L |

## 1. 所有「教下一步」的地方

| 位置 | 指向 | 給了什麼 | 還缺什麼 |
|---|---|---|---|
| `context-recall-service.ts` L110、L2081 `conventions` | `work_get_knowledge_history` | 編號 | `view: "current"`（#526） |
| 同檔 L114、L536 | `work_get_file_history/work_search_knowledge` | 編號、路徑 | 不是操作名，路徑可能被截短 |
| 同檔 L115、L501、L989、L1124、L1155、L1603 | `work_search_knowledge` | 編號或只有筆數 | 這個工具不能用編號找 |
| 同檔 L118–122、L364–389、L869–878 | `work_recall types […]` | 種類、上限 | `q`、`paths`；而且是散文 |
| 同檔 L616–626 | `work_get_session/work_search_knowledge` | 編號 | 不是操作名，沒說編號是哪一種 |
| 同檔 L1183–1210 `projects` | `work_get_project_status` | 專案編號 | 該工具只收 `projectRoot` |
| 同檔 L1183–1210、L2221 待結項 | `work_list_outstanding_items` | 項目編號 | 該工具不收項目編號 |
| 同檔 L1400–1406 `budget` | `work_get_context` | 無 | 指回自己 |
| 同檔 L1541 `fileHistoryReadWith` | `work_get_file_history` | hotspots 路徑 | 無 |
| 同檔 L2048 `requestWith` | 建立請求 | 操作名 | `projectRoot` |
| `file-history-service.ts:303–304` | `work_get_session` | `readArguments` | 無，是 repo 內的好前例 |
| `file-history-paths.ts` `previousPaths` | `work_get_file_history` | 路徑 | 時間界線（#572）、上限（#592） |
| `knowledge-page-service.ts` L141、L3159 `readFullWith` | 頁面讀取 | 一句散文 | 不是操作名 |
| 同檔 L973–1008 `fix`、`suggestedSlug` L1658–1696 | 頁面讀取 | 操作名或 slug | 無 |
| `report-agent-view.ts` L49、54、192、198 | `work_get_report` | `view: "full"` | 原報告期間 |
| `knowledge-search-service.ts` L143–153 `hint` | `work_get_knowledge_history` | 參數名 | 無 |
| `finalize-request-checks.ts`、`git-facts.ts` 的 `fix` | 重送原請求 | 改法 | 無 |
| `store.ts:2856` `suggestedTool` | `work_update_session_summary` | 操作名 | 沒說要 `idempotencyKey` |
| `batch-receipt.ts:647,733`、`knowledge-page-receipt.ts:114,299`、`finalize-receipt.ts:66–167` | 各寫入或讀取 | 操作名 | 只實測了頁面收據的 `next` |
| `input.ts` 的錯誤提示 | 正確鍵名 | 鍵名 | 多附整串參數（#553） |
| `unknown-operation.ts`、`matching-projects.ts` | 操作名、`rootPath` | 完整 | 無 |
| `server.ts`、`contracts.ts` 共 13 處 | `nextCursor` | cursor | 沒說要重送原查詢 |
| `SKILL.md` L45、`reading-records.md` L22、24、34 | 各讀取工具 | 工具名 | L45 缺 `view`；L22、24、34 指錯工具 |

`recordRead` 在全 repo 是 0 筆，沒有這個欄位。

## 2. 照抄結果（真 stdio、合成資料）

### 成功

- 近期 Session 與決策的編號、頁面 slug、`COMPACT.readFull`、搜尋提示、`otherSections`。
- 檔案歷史的 `readWith` 加 `readArguments`、`sessionReadWith`、`requestWith`、`fileHistoryReadWith`。
- `linksCursor`，以及同查詢加 cursor：Knowledge、Session 清單、待結項、報告、檔案歷史、關聯圖、清理脈絡、報告脈絡。
- 清理、審查、補資料、報告綜整、候選五種請求編號，以及報告脈絡的 `source`。
- 頁面收據 `next`、`suggestedSlug`、關聯圖節點、未知操作建議、`matchingProjects`。

### 五個症狀

| 症狀 | 結果 | 證據 |
|---|---|---|
| #526 | 成功但多讀 | 17,339 字，加 `view: current` 為 1,028 字；5 次修改時差 16.9 倍 |
| #553 | 前半已修，後半仍在 | 178 個有提示的錯誤中 176 個附整串，12 個超過 300 字，最長 603 |
| #572 | 成功但不符 | `previousPaths:["src/a.ts"]` 取回後來重建的同名檔 |
| #592 | 拒絕 | 606 字舊路徑：`expected string to have <=500 characters` |
| 5 前半 | 部分成立 | `relevant.sessions` 有 `moreIds`、沒有 `ids`：278 次 |
| 5 後半 | 重現 | 500 次無路徑讀取中 123 次整行不見，當時只剩 0–95 字 |

### 五個症狀之外（★ 為照抄直接失敗）

| # | 指引 | 結果 |
|---|---|---|
| 1 ★ | `projects` 編號 → `work_get_project_status` | 拒絕，不收 `projectId` |
| 2 ★ | `recentKnowledge` 編號 → `work_search_knowledge` | 0 筆 |
| 3 ★ | 指南說 Knowledge 命中用 `work_search_knowledge` 讀 | 用編號 0 筆，用標題才找到 |
| 4 ★ | 兩個用 `/` 相連的工具名 | 未知操作 |
| 5 ★ | `work_recall types […]` 照字面送 | 拒絕：`Provide q, paths, or both.`（指南另有說明要同查詢） |
| 6 ★ | `entries.path` 截成 100 字 | 檔案歷史 0 筆 |
| 7 ★ | 待結項編號 → 清單 | 拒絕 `itemId`，只能自己翻全列表 |
| 8 ★ | 報告 `details` 加 `view: "full"` | 成功，但回的是本週報告 |
| 9 ★ | `readFullWith` 當操作名 | 未知操作 |
| 10 ★ | 只送 `nextCursor` | `invalid_cursor`，要重送原查詢 |
| 11 ★ | 250 字的匯入編號 | 清單列得出，`work_get_session` 拒收 |
| 12 ★ | `~tmp/…`、`x:notes/…`、含 tab 的路徑 | 可寫入，檔案歷史拒收 |
| 13 ★ | 開工的 4 個 `paths` 改送檔案歷史 | 拒絕，最多 3 個 |
| 14 ★ | `suggestedTool` 照抄 | 拒絕，缺 `idempotencyKey` |
| 15 ★ | recall 已用 `limit: 30`，仍叫你用 30 | 同一個呼叫，仍省略 10 筆 |
| 16 | `budget` 指回 `work_get_context`；全域脈絡的頁面缺 `projectRoot`；檔案歷史送 `sessionId` 卻提示改用 `projectRoot` | 前兩項只讀碼，第三項是誤導的提示 |

## 3. 寫入與讀取規則不同的值

| 值 | 寫入或來源 | 讀取 | 後果 |
|---|---|---|---|
| 路徑長度 | 1,000 | 檔案歷史 500，recall 與脈絡 1,000 | #592 |
| 路徑形狀 | 專案根之內即可 | 另拒 `~`、`x:` 開頭與控制字元 | 第 12 項 |
| 路徑個數 | 脈絡與 recall 20 | 檔案歷史 3 | 第 13 項 |
| 記錄編號 | 匯入 300，既有資料可更寬 | 多數 200；attention、related-work、usage 為 300 | 第 11 項 |
| 去重鍵、外部 Session 編號 | 300 | 沒有讀取參數 | 無 |
| 查詢字 | `task` 500 | `q` 500；頁面 `query` 與頁面搜尋 200 | 長 `task` 不能照送頁面 |
| Knowledge 查詢詞 | 500 字 | 只用前 8 個詞 | 已有 `effectiveQuery` 說明 |
| 頁面標題 | 120 | 200 | 安全 |
| cursor | `CURSOR_MAX_LENGTH` | 關聯圖自訂 500 | 實測 152 字，安全，但有兩個來源 |
| 日期 | UTC 時刻 | 伺服器時區的 `YYYY-MM-DD`，自訂範圍最多 366 天 | 跨日時要換算 |

## 4. 設計

```
g ∈ NEXT_READS = { kind ↦ (operation, arguments) }，值可為 "<id>" | "<task>" | "<paths>" | "<root>"
call(g, r, id) = arguments[<id> := id, 其餘佔位 := 原請求 r 的同名值]
不變式：∀g,r,id： schema(g.operation) 接受 call(g,r,id) ∧ 回應含 id
不給指引 ⟺ count = duplicates（全部已在別處列出）
沒有編號 ⟹ 指向能列出它們的讀取
```

| 種類 | 呼叫 |
|---|---|
| Session、決策 | `work_get_session {sessionId:"<id>", view:"handoff"}` |
| Knowledge、慣例、推斷補充 | `work_get_knowledge_history {knowledgeId:"<id>", view:"current"}` |
| 頁面 | `work_get_knowledge_page_context {projectRoot:"<root>", slug:"<id>"}` |
| 專案 | `work_list_sessions {projectId:"<id>"}` |
| 待結項（不再列無用的編號） | `work_list_outstanding_items {projectRoot:"<root>"}` |
| 相符清單，兩類共用 | `work_recall {q:"<task>", paths:"<paths>", projectRoot:"<root>", limit:30}` |
| 沒有編號的 Knowledge | `work_search_knowledge {projectRoot:"<root>", view:"compact"}` |
| 沒有編號的 Session | `work_list_sessions {projectRoot:"<root>"}` |

**放在哪裡**
- 型別與表放 `packages/schema/src/next-read.ts`，因為輸入 schema 在這裡，storage 也能匯入。
- core 只留 `read?: number` 與 `reads` 的形狀。
- 一條測試走訪所有世界，經分派工具逐列照抄。

**型別能擋什麼：** 原型用三個 `@ts-expect-error` 確認，不存在的操作名、多餘的鍵、缺少的必填鍵都編譯不過，`tsc` 結束碼 0。型別擋不了「編號種類放錯」和「回的不是它說的」，這兩件靠測試。

**刪掉的字串：** `matchedReadWith`、`PATH_KNOWLEDGE_READ_WITH`、`DEFAULT_KNOWLEDGE_READ_WITH`、`CONTEXT_CONVENTIONS_READ_WITH`、補充列的斜線工具名、`budget` 列的指引、可算出的 `moreIds`，以及「待結項省略 N 筆」那句（回應已有這兩個數字）。

**個別症狀**
- **#592**：讀寫共用一個上限常數 1,000。複本改成 1,000 後 606 字舊路徑成功，檔案歷史 62 個測試全過。
- **#553**：`hints.length < keys.length` 才列整串，並刪掉 `taskForQuery` 特例。超過 300 字的由 12 個變 0 個，最長 202。
- **#572**：合約加一句「那個 Session 之後的紀錄屬於另一個檔案」。這只是告知，照抄仍會取回後來的紀錄。要嚴格守住不變式，得回一個停在改名位置的 keyset cursor，我沒有測。
- **症狀 5 後半**：先為補充列保留一行的空間，再填其他內容。這一項只有設計，沒有原型。

**做法比較**

| 做法 | 守得住嗎 | 字數 | 判斷 |
|---|---|---|---|
| A. 型別表加照抄測試 | 新增指引時編譯與測試都會擋 | 見第 5 題 | 採用 |
| B. 逐處補文字 | 不行，下一處照樣會錯 | 增加 | 不採用，正是逐個反例修補 |
| C. 說明裡放「區段 → 呼叫」靜態表 | 部分，與回應分離 | 固定閱讀只剩 28 字，放不下 | 不採用 |
| D. 輸出前執行期檢查 | 只知道錯，不知道怎麼改 | 0 | 不採用，與測試重複 |
| E. MCP `resource_link` | 要另建一套資源讀取 | 未量 | 不採用，與現有讀取重複 |

## 5. 閱讀預算

| 位置 | 之前 | 之後 | 差 |
|---|---:|---:|---:|
| 固定閱讀（兩種語言） | 36,872／36,850 | 36,759／36,737 | −113 |
| `SKILL.md`（檔案字數） | 9,853 | 9,821 | −32 |
| `reading-records.md` | 8,995 | 8,925 | −70 |
| 全部合約 | 170,684 | 169,590 | −1,094 |
| 完整度資源 | 2,990 | 2,990 | 0 |
| 有提示的錯誤，最長 | 603 | 202 | −401 |

開工回應的 `omitted`，含新欄位與慣例：

| 情況 | 三個編號 | 兩個編號 |
|---|---:|---:|
| 無焦點 | +80 | −37 |
| 任務加路徑 | −249 | −444 |
| 全域 | +102 | −54 |
| 1,000 次小型讀取，中位／最大 | −6／+134 | −60／+95 |

- 逐列放完整呼叫、不合併，中位是 +42，所以採合併形式。
- 固定閱讀降到 36,759 後，既有測試會要求把上限常數由 36,900 降到 36,800。
- `docs/mcp-tools.md` 的字數沒有量。

## 6. 提交切法

| 順序 | 內容 | 檔案 | 撞到第三階段 |
|---|---|---|---|
| 1 | #553 | `apps/mcp/src/input.ts`、`operation-parameters.test.ts`、`tools-list-budget.test.ts` | 否 |
| 2 | #592、#572 規則句 | `schema/src/file-history.ts`、`schema/src/index.ts`、`server.ts`、檔案歷史測試 | 否 |
| 3 | 合約的 cursor 句去重，索引補「重送原查詢」 | `server.ts`、`agent-resources.ts`、`tools-list-budget.test.ts`、`agent-reading-budget.test.ts` | 否 |
| 4 | 新增 `NEXT_READS` 並套用，含照抄測試、技能與文件 | `schema/src/next-read.ts`、`core/src/index.ts`、`context-recall-service.ts`、`server.ts`、兩份 `SKILL.md` 與 `reading-records.md`、`docs/mcp-tools.md`、既有 `readWith` 測試 | **是** |
| 5 | 補充列保留空間 | `context-recall-service.ts`、`context-path-knowledge.test.ts` | **是** |
| 6 | 報告帶期間、頁面 `readFullWith` 改成呼叫 | `report-agent-view.ts`、`knowledge-page-service.ts`、`core/src/index.ts` | 否 |

`context-recall-service.ts` 會撞的行：110–122、364–389、501、536–579、616–626、869–878、989、1124、1155、1183–1210、1373–1406、1541–1543、1565–1637、2081、2221–2227。`knowledge-service.ts` 和 `attention-service.ts` 沒有任何指引（0 筆），不會撞。提交 4、5 建議等第三階段合入後再做。

## 7. 前例

| 來源 | 原句 | 與本案的差別 |
|---|---|---|
| [MCP 分頁](https://modelcontextprotocol.io/specification/2025-11-25/server/utilities/pagination.md) | “Clients **MUST** treat cursors as opaque tokens” | 只管清單方法；我們的 cursor 另外要求重送原查詢，必須寫明 |
| [MCP 工具](https://modelcontextprotocol.io/specification/2025-06-18/server/tools.md) | “Resource links returned by tools are not guaranteed to appear in the results of a `resources/list` request.” | 連結指向資源，不能表達帶參數的操作 |
| [GraphQL Connections](https://github.com/facebook/relay/blob/45348c5b5d34b47be90d139db641571e8c6e412d/website/graphql/Connections.md) | “This cursor is an opaque string, and is precisely what we would pass to the `after` arg” | 同一欄位續讀；本案是跨工具，所以要連操作名一起給 |
| [HAL 草案](https://datatracker.ietf.org/doc/html/draft-kelly-json-hal-11) | “If the value is a URI Template then the Link Object SHOULD have a "templated" attribute whose value is true.” | 佔位符做法相同；它不限定變數，本案限定四個，才能窮舉測試 |
| [rustc 診斷指南](https://android.googlesource.com/toolchain/rustc/+/ee32a8b31351dab7161ea2edd877e46fc49c72d0/src/doc/rustc-dev-guide/src/diagnostics.md) | “HasPlaceholders: Cannot be applied mechanically because it has placeholder text in the suggestions.” | 它把有佔位符的建議列為不可自動套用；本案的佔位符都能由回應或原請求填出 |

前三個來源的原文已抓到並核對。HAL 與 rustc 的網站被網路政策擋下，原句取自搜尋結果摘錄，沒有核對全文。

## inv

```inv
N01	43	git grep -nE 'readWith|READ_WITH|ReadWith' -- packages apps/mcp/src | grep -E '^(packages/[^/]+/src|apps/mcp/src)/'
N02	21	git grep -nE 'readWith|READ_WITH' -- packages/storage/src/context-recall-service.ts
N03	15	git grep -nE 'readFullWith|sessionReadWith|fileHistoryReadWith|remainingReadWith' -- packages apps/mcp/src | grep -E '^(packages/[^/]+/src|apps/mcp/src)/'
N04	2	git grep -nE 'requestWith' -- packages apps/mcp/src | grep -E '^(packages/[^/]+/src|apps/mcp/src)/'
N05	5	git grep -nE 'suggestedTool' -- packages apps/mcp/src | grep -E '^(packages/[^/]+/src|apps/mcp/src)/'
N06	0	git grep -nE 'recordRead' -- packages apps .agents plugins docs
N07	20	git grep -nE '[^a-zA-Z]fix\??:' -- packages apps/mcp/src | grep -E '^(packages/[^/]+/src|apps/mcp/src)/'
N08	13	git grep -nE 'Pass completeness.nextCursor, in any state' -- apps/mcp/src
N09	3	git grep -nE 'readWith|ReadWith' -- .agents/skills/work-intelligence
N10	5	git grep -nE 'work_search_knowledge' -- .agents/skills/work-intelligence
N11	0	git grep -nE 'readWith|READ_WITH|readFullWith|suggestedTool' -- packages/storage/src/knowledge-service.ts packages/storage/src/attention-service.ts
N12	26	git grep -nE 'readWith' -- tests
N13	1	git grep -nE '^const MAX_PATH_LENGTH = 500;' -- packages/schema/src
N14	10	git grep -nE '[pP]ath.*max\(1_000\)' -- packages/schema/src/index.ts
N15	95	git grep -nE 'nextCursor' -- packages apps/mcp/src | grep -E '^(packages/[^/]+/src|apps/mcp/src)/'
N16	20	git grep -nE 'max\(500\)' -- packages/schema/src
N17	2	git grep -nE 'work_get_session/work_search_knowledge|work_get_file_history/work_search_knowledge' -- packages apps/mcp/src | grep -E '^(packages/[^/]+/src|apps/mcp/src)/'
N18	5	git grep -nE '[^a-zA-Z]next: ' -- apps/mcp/src
N19	49	git grep -nE 'work_[a-z_]+' -- .agents/skills/work-intelligence
```

## 四問

1. **是不是從根因處理？** 是。「指引是任意字串」換成有型別的表。#572 例外，建議的規則句只是告知。
2. **同類有沒有一起找過？** 有，指令與筆數在 inv。指引列用照抄測試逐一處理；`fix` 20 筆是重送原請求的改法，只讀過，沒有逐條觸發。
3. **能不能改成公式？** 能。
   - 空：沒有省略就沒有 `reads`。
   - 單一：一列對一筆。
   - 全部重複：`count = duplicates`，不給指引。
   - 極大：recall 已用 30 時不再指回自己（只有設計）。
   - `moreIds = count − duplicates − ids − entries` 在 1,795 列成立；待結項有 200 列不成立，但那列會拿掉編號。
4. **有沒有為了過關去動測試？** 沒有改任何測試。複本套用文字、#553 與 #592 改動後，9 個 MCP 測試檔有 5 個失敗、105 個通過：
   - 2 個要求降低預算常數。
   - 2 個期望錯誤附整串參數。
   - 1 個期望合約重複 cursor 句。

   後三個鎖定的正是要刪的字串，實作時要改期望值並說明。

## 規則層級

| 規則 | 層級 | 為什麼不能再往上 |
|---|---|---|
| 可照抄、何時不給指引、`moreIds` | 數學式 | — |
| 讀取上限 = 寫入上限 | 數學式 | — |
| 是否列整串：`hints < keys` | 數學式 | — |
| 相同指引合併成一筆 | 演算法：雜湊去重，O(列數) | 要輸出集合，不是單一值 |
| 補充列保留空間 | 演算法：貪婪填充 | 內容長度不固定，要逐項試放 |
| 區段對到種類 | 一般程式碼（有限表） | 是命名對應，沒有可推的關係 |
| #572 規則句 | 文字 | 往上要用 keyset cursor，未測 |

## 主張分級

- **H（實際執行）**：第 2 題各列（第 16 項前兩點除外）、第 5 題字數、19 列原型照抄、型別原型、#553 與 #592 的效果。
- **M（部分驗證）**：
  - 合併形式只在量測函式裡做過，沒有改進產品。
  - 兩個編號夠不夠用，沒有觀察過真實 Agent。
  - 提交切法沒有逐一單獨跑過。
- **L（只讀碼）**：`budget` 循環、全域頁面缺 `projectRoot`、超寬編號該放寬到多少。

## 反例嘗試

- **原以為合併就能讓字數 ≤ 0**：推翻，仍有 338 次變長。
- **原以為 `moreIds` 都算得出來**：推翻，待結項不行。
- **原以為 `work_get_context {projectId}` 可放進型別表**：呼叫會成功，但 `projectId` 只是別名，不在該 schema 裡，所以改用 `work_list_sessions`。
- **嘗試讓新指引失敗**：無焦點、任務加路徑、全域三種脈絡共 19 列，沒有失敗。沒試全域脈絡裡的頁面省略，那裡沒有 `projectRoot` 可填，預期會失敗；該列要自己帶專案根目錄。

## 與前例的差異

- 前例多半給一個完整連結。本案給操作加參數模板，因為同一列有多個編號，逐一給完整呼叫會超出字數。
- 前例允許任意變數。本案只允許四個，而且都能從回應或原請求取得。
- repo 內的 `finalize-receipt.ts` 已經用同一張表產生代碼與說明，本案沿用這個做法。

## 前例搜尋紀錄

- 查詢：Model Context Protocol specification pagination nextCursor opaque cursor clients MUST treat cursors resource_link tool result｜領域：Agent 協定
- 查詢：MCP tools specification "resource_link" "not guaranteed to appear in the results of a resources/list request" tool execution errors actionable feedback self-correct｜領域：Agent 協定
- 查詢：GraphQL cursor connections specification PageInfo endCursor hasNextPage after argument｜領域：API 分頁
- 查詢：HAL link object templated property URI Template RFC 6570 HATEOAS hypermedia controls next action｜領域：超媒體 API
- 查詢：rustc dev guide diagnostics suggestions Applicability MachineApplicable HasPlaceholders "did you mean" CLI suggestion｜領域：編譯器與 CLI 診斷

## 未查

- 沒有跑全部測試，只跑了與閱讀預算、輸入錯誤、完整度、檔案歷史相關的檔案。
- 沒有實測 `remainingReadWith`、finalize 收據的各個代碼、`fix` 的 20 筆。
- 沒有測改名位置的 cursor、補充列保留空間、報告帶期間。
- 1,000 字路徑只測了 606 字這一筆，沒有測三個 1,000 字路徑同時送時是否仍在回應上限內。
- RFC 6570、HAL、rustc、Relay 官網被網路政策擋下，沒有繞過。

## 照抄測試的腳本全文

放在 `tests/` 下的對應路徑，先 build `core`、`project-policy`、`schema`、`shared`、`storage`，再執行：

`npx vitest run --root . --config apps/mcp/vitest.config.ts tests/mcp/next-read-probe.test.ts --disableConsoleIntercept`

### tests/mcp/next-read-probe.test.ts

```ts
// Follows every "read next" instruction as written, over a real stdio MCP connection. Synthetic data only.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { delta, fill, groupedDelta, propose } from "../helpers/next-read-proposal.js";
import { BarrierSandbox } from "../helpers/old-writer-barrier.js";

type Any = Record<string, any>;
const rows: string[] = [];
const FILL = "The fictional heron gate keeps its verified calibration window and its source notes. ";
const DISPATCH = ["work_read", "work_write_idempotent", "work_write_additive", "work_write_overwrite"];

/** One line of the table: what the guide says, what was sent, what came back, and whether it is what the guide names. */
function row(id: string, guide: string, sent: string, got: Any, size: number, ok: boolean | string) {
  const refused = got.error ?? (got.isError ? "isError" : undefined);
  const empty = ["not_found", "invalid_cursor"].includes(got.outcome);
  const verdict = refused ? "拒絕" : empty ? "成功但不符" : ok === true ? "成功" : ok === false ? "成功但不符" : ok;
  const why = refused ? `${refused} ${JSON.stringify(got.details ?? {})}` : `outcome=${got.outcome ?? "-"}`;
  rows.push([id, verdict, guide, sent, `${why.slice(0, 260)} [${size}]`].join(" | "));
}

interface World { store: WorkIntelligenceStore; root: string; add(name: string): string }
async function world(seed: (w: World) => Any, probe: (call: Call, seeded: Any, root: string) => Promise<void>) {
  const box = new BarrierSandbox();
  const store = new WorkIntelligenceStore(box.databasePath);
  const add = (name: string) => {
    const root = join(box.root, name);
    mkdirSync(root, { recursive: true });
    store.updateProject(store.addProject(name, root).id, { status: "tracked" });
    return root;
  };
  const root = add("apiary");
  const seeded = seed({ store, root, add });
  buildProjections(store);
  store.close();
  const entry = fileURLToPath(new URL("../helpers/old-writer-barrier-mcp-entry.ts", import.meta.url));
  const client = new Client({ name: "next-read-probe", version: "1.0.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ["--import", box.loaderUrl, entry],
    env: box.environment() as Record<string, string>, stderr: "inherit",
  }));
  const call: Call = async (operation, args, tool = "work_read") => {
    const result = await client.callTool({ name: tool, arguments: { operation, arguments: args } });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    let body: Any;
    try { body = JSON.parse(text); } catch { body = { error: text }; }
    return { body, size: text.length };
  };
  try { await probe(call, seeded, root); } finally {
    await client.close();
    rmSync(box.root, { recursive: true, force: true });
  }
}
type Call = (operation: string, args: Any, tool?: string) => Promise<{ body: Any; size: number }>;

let n = 0;
const at = () => new Date(Date.UTC(2026, 0, 1) + (n += 1) * 60_000).toISOString();
const session = (w: World, title: string, more: Any = {}, root = w.root): string => {
  const { nextSteps = [], decisions = [], ...rest } = more;
  const r = w.store.finalizeSession({
    projectRoot: root, idempotencyKey: `s-${(n += 1)}`, title, summary: `${title}.`, completedAt: at(),
    workSummary: { outcomes: [], scope: [], decisions, verification: [], nextSteps },
    verification: { status: "passed" }, ...rest,
  } as never) as Any;
  if (r.outcome !== "finalized") throw new Error(JSON.stringify(r));
  return r.session.id;
};
const knowledge = (w: World, title: string, more: Any = {}): string => {
  const r = w.store.recordKnowledge({
    projectRoot: w.root, idempotencyKey: `k-${(n += 1)}`, kind: "gotcha", title, body: FILL.repeat(6), ...more,
  } as never) as Any;
  if (r.outcome !== "knowledge_recorded") throw new Error(JSON.stringify(r));
  return r.knowledge.id;
};
const holds = (body: Any, id: string) => JSON.stringify(body).includes(id);
const heavy = { summary: FILL.repeat(6), decisions: [FILL.repeat(2)], nextSteps: [FILL.repeat(2), "second", "third"] };

/** Copies one omission: the named tool as written, with the only value it gives (its ids), under the key that value has. */
const KEY: Record<string, string> = {
  work_get_session: "sessionId", work_get_knowledge_history: "knowledgeId", work_search_knowledge: "q",
  work_get_project_status: "projectId", work_get_knowledge_page_context: "slug", work_list_outstanding_items: "itemId",
};
async function copyOmission(call: Call, tag: string, o: Any, scope: Any) {
  const id = o.ids?.[0] ?? o.entries?.[0]?.id;
  const guide = `${o.section} count=${o.count} dup=${o.duplicates ?? 0} ids=${o.ids?.length ?? 0} entries=${o.entries?.length ?? 0} more=${o.moreIds ?? 0} readWith="${o.readWith}"`;
  if (id === undefined && !o.readWith.startsWith("work_recall")) {
    rows.push([`${tag}/${o.section}`, "無參數可抄", guide, "-", "只有筆數"].join(" | "));
    return;
  }
  const operation = o.readWith.startsWith("work_recall") ? "work_recall" : o.readWith;
  const types = /types (\[[^\]]+\])/.exec(o.readWith)?.[1];
  const args = types ? { types: JSON.parse(types), limit: 30, ...scope } : { [KEY[operation] ?? "id"]: id, ...(operation === "work_get_session" || operation === "work_get_project_status" ? {} : scope) };
  const { body, size } = await call(operation, args);
  if (operation === "work_list_outstanding_items") {
    const walk = await call(operation, scope);
    row(`${tag}/${o.section} 改列全部`, guide, `${operation} ${scope.projectRoot ? "{projectRoot}" : "{}"}`, walk.body, walk.size, holds(walk.body, id) ? "成功（要自己在全列表裡找）" : false);
  }
  const ok = operation === "work_search_knowledge" ? (body.items ?? []).some((i: Any) => i.id === id) : id === undefined ? (body.hits ?? []).length > 0 : holds(body, id);
  row(`${tag}/${o.section}`, guide, `${operation} ${JSON.stringify(args).replaceAll(scope.projectRoot ?? "\u0000", "<root>")}`, body, size, ok);
}

/** G: the same omission under the proposed guide, filled by its one rule and sent. */
async function copyProposed(call: Call, tag: string, context: Any, request: Any) {
  rows.push(`${tag} 長度差 | 逐列 ${delta(context, request)}、合併 ${groupedDelta(context, request)}、合併且每列兩個編號 ${groupedDelta(context, request, true)} 字 | 省略 ${context.omitted?.length ?? 0} 行 | - | -`);
  for (const old of context.omitted ?? []) {
    const o = propose(old, request);
    if (!o.readWith) { rows.push(`${tag}/${o.section} | 不給指引 | 全是重複，已在別處列出 | - | -`); continue; }
    const id = o.ids?.[0] ?? o.entries?.[0]?.id;
    const args = fill(o.readArguments, request, id);
    const { body, size } = await call(o.readWith, args);
    const listed = body.hits ?? body.items ?? [];
    const ok = JSON.stringify(o.readArguments).includes("<id>") ? holds(body, id) : listed.length > 0;
    row(`${tag}/${o.section}`, JSON.stringify(o.readArguments), `${o.readWith}`, body, size, ok);
  }
}

it("copies every next-read instruction", { timeout: 600_000 }, async () => {
  // A. A heavy context with and without a focus, then the global one.
  await world((w) => {
    const ids: string[] = [];
    for (let i = 0; i < 14; i += 1) ids.push(session(w, `Heron gate step ${i}`, { ...heavy, changedFiles: [`src/heron-${i % 3}.ts`] }));
    const ks = Array.from({ length: 14 }, (_, i) => knowledge(w, `Heron gate pattern ${i}`, { appliesTo: i % 2 ? [`src/heron-${i % 3}.ts`] : [] }));
    const deep = `${"nested/".repeat(20)}deep.ts`;
    session(w, "Heron gate deep", { changedFiles: [deep] });
    for (let i = 0; i < 8; i += 1) knowledge(w, `Heron gate deep rule ${i}`, { appliesTo: [deep] });
    const convention = knowledge(w, "Heron gate windows are per gate", { kind: "decision" });
    w.store.setKnowledgeConvention({ projectRoot: w.root, knowledgeId: convention, confirmed: true });
    for (let i = 0; i < 5; i += 1) w.store.updateKnowledge({ projectRoot: w.root, knowledgeId: convention, body: `${FILL.repeat(6)}${i}` } as never);
    w.store.setKnowledgeConvention({ projectRoot: w.root, knowledgeId: convention, confirmed: true });
    for (const slug of ["architecture", "pitfalls", "in-progress"]) {
      w.store.requestKnowledgePageUpdate({ projectRoot: w.root, slug } as never);
      w.store.saveKnowledgePage({ projectRoot: w.root, slug, idempotencyKey: slug, sections: ["one", "two"].map((h) => ({ heading: `Heron ${h}`, content: FILL.repeat(20), sourceSessionIds: ids.slice(0, 6) })) } as never);
    }
    for (let i = 0; i < 45; i += 1) w.add(`other-project-${"x".repeat(60)}-${i}`);
    return { ids, ks, convention, deep };
  }, async (call, s, root) => {
    const scope = { projectRoot: root };
    const plain = (await call("work_get_context", scope)).body;
    for (const o of plain.omitted ?? []) await copyOmission(call, "A1 無焦點", o, scope);
    // Decisions name their Session: what the omission's id is.
    const focus = (await call("work_get_context", { ...scope, task: "heron gate calibration window", paths: ["src/heron-1.ts", s.deep] })).body;
    for (const o of focus.omitted ?? []) await copyOmission(call, "A2 任務", o, scope);
    const global = (await call("work_get_context", {})).body;
    for (const o of global.omitted ?? []) await copyOmission(call, "A3 全域", o, {});
    // The project of an omission, by the id it gives, in the reads that take one.
    const pid = global.omitted?.find((o: Any) => o.section === "projects")?.ids[0];
    for (const operation of ["work_get_context", "work_list_sessions"]) {
      const g = await call(operation, { projectId: pid });
      row(`A3b projects 改用 ${operation}`, "（設計候選）", "{projectId}", g.body, g.size, holds(g.body, pid) ? `成功，含 rootPath=${holds(g.body, "apiary")}` : false);
    }
    await copyProposed(call, "G1 無焦點", plain, scope);
    await copyProposed(call, "G2 任務", focus, { ...scope, task: "heron gate calibration window", paths: ["src/heron-1.ts", s.deep] });
    await copyProposed(call, "G3 全域", global, {});
    const seven = await call("work_recall", { ...scope, q: "heron gate", limit: 1 });
    rows.push(`A18 work_recall.omitted | 觀察 | ${JSON.stringify(seven.body.omitted)} | - | -`);
    // A path entry of an omission: its shown path, to the first of the two tools it names.
    const entry = (focus.omitted ?? []).flatMap((o: Any) => o.entries ?? []).find((e: Any) => e.path?.startsWith("…"));
    if (entry) {
      const r = await call("work_get_file_history", { ...scope, paths: [entry.path] });
      row("A4 entries.path", `path="${entry.path.slice(0, 20)}…" (原路徑 ${s.deep.length} 字，截成 100)`, "work_get_file_history {paths:[path]}", r.body, r.size, (r.body.files?.[0]?.totals?.sessions ?? 0) > 0);
    } else rows.push("A4 entries.path | 未出現 | - | - | -");
    // #526: conventions.
    const c = focus.conventions ?? plain.conventions;
    const full = await call(c.readWith, { knowledgeId: c.items[0].id });
    const current = await call(c.readWith, { knowledgeId: c.items[0].id, view: "current" });
    row("A5 conventions", `readWith="${c.readWith}" items[{id,title}]`, `{knowledgeId} → ${full.size} 字；加 view:current → ${current.size} 字；比 ${(full.size / current.size).toFixed(1)} 倍`, full.body, full.size, "成功但多讀");
    if (focus.relevant?.fileHistoryReadWith) {
      const paths = focus.relevant.hotspots.map((h: Any) => h.path);
      const r = await call(focus.relevant.fileHistoryReadWith, { ...scope, paths });
      row("A6 fileHistoryReadWith", `hotspots ${paths.length} 個 path`, "paths = 全部 hotspots", r.body, r.size, r.body.outcome === "file_history");
    } else rows.push(`A6 fileHistoryReadWith | 未出現 | hotspots=${focus.relevant?.hotspots?.length} | - | -`);
    // The reading guide: a Knowledge hit is read with work_search_knowledge by its id.
    const hit = (await call("work_recall", { ...scope, q: "heron gate pattern", types: ["knowledge"] })).body.hits[0];
    let r = await call("work_search_knowledge", { ...scope, q: hit.id });
    row("A7 指南+work_recall 說明", "Knowledge hit 用 work_search_knowledge 讀全文", "{q: hit.id}", r.body, r.size, (r.body.items ?? []).length > 0);
    r = await call("work_search_knowledge", { ...scope, q: hit.title });
    row("A7b 同上改抄標題", "同上", "{q: hit.title}", r.body, r.size, (r.body.items ?? []).some((i: Any) => i.id === hit.id));
    // Compact list -> history by id.
    const compact = (await call("work_search_knowledge", { ...scope, view: "compact", limit: 2 })).body;
    r = await call("work_get_knowledge_history", { knowledgeId: compact.items[0].id });
    row("A8 COMPACT.readFull", String(compact.readFull ?? compact.itemView?.readFull ?? JSON.stringify(compact.view ?? "")).slice(0, 120), "{knowledgeId}", r.body, r.size, holds(r.body, compact.items[0].id));
    r = await call("work_search_knowledge", { ...scope, view: "compact", limit: 2, cursor: compact.completeness.nextCursor });
    row("A9 nextCursor(Knowledge)", "completeness.nextCursor", "{同查詢, cursor}", r.body, r.size, !holds(r.body, compact.items[0].id));
    r = await call("work_search_knowledge", { cursor: compact.completeness.nextCursor });
    row("A9b 只送 cursor", "「pass it as cursor and read again」", "{cursor}（不重送查詢）", r.body, r.size, !holds(r.body, compact.items[0].id) && !r.body.error);
    const relaxed = (await call("work_search_knowledge", { ...scope, q: "heron gate calibration window zebra" })).body;
    r = await call("work_get_knowledge_history", { ...scope, knowledgeId: relaxed.relaxedMatches?.[0]?.id });
    row("A10 search hint", relaxed.hint ?? "", "{projectRoot, knowledgeId}", r.body, r.size, holds(r.body, relaxed.relaxedMatches?.[0]?.id));
    // Pages: the whole page, a focused read and its way back.
    const page = await call("work_get_knowledge_page_context", { ...scope, slug: "architecture", headings: ["Heron one"] });
    r = await call("work_get_knowledge_page_context", { ...scope, slug: "architecture", headings: [page.body.otherSections[0].heading] });
    row("A11 otherSections", "choose a heading from otherSections", "{slug, headings:[heading]}", r.body, r.size, r.body.sections?.[0]?.heading === "Heron two");
    r = await call("work_get_knowledge_page_context", { ...scope, slug: "architecture" });
    row("A12 readFullWith(focused)", page.body.readFullWith, "{projectRoot, slug}", r.body, r.size, "成功（散文）");
    r = await call(page.body.readFullWith, { ...scope, slug: "architecture" });
    row("A12b readFullWith 當操作名", page.body.readFullWith, "operation = 整串", r.body, r.size, false);
    const review = await call("work_get_knowledge_page_context", { ...scope, slug: "architecture", reviewOnly: true });
    r = await call(review.body.sessionReadWith ?? "-", { sessionId: review.body.sessions?.[0]?.id ?? s.ids[13] });
    row("A13 sessionReadWith", `${review.body.sessionReadWith}`, "{sessionId}", r.body, r.size, r.body.outcome === "session" || r.body.session !== undefined);
    // Backlog and requests.
    const b = plain.pendingRequests?.knowledgeBacklog;
    if (b) { r = await call(b.requestWith, scope, "work_write_idempotent"); if (r.body.error) r = await call(b.requestWith, scope, "work_write_additive"); row("A14 requestWith", b.requestWith, "{projectRoot}", r.body, r.size, r.body.outcome !== undefined); }
    // Session list, open items, report: cursor and readWith.
    for (const [operation, extra] of [["work_list_sessions", {}], ["work_list_outstanding_items", {}], ["work_get_report", { period: "month", date: "2026-01-01" }], ["work_preview_metadata_backfill", {}]] as const) {
      const first = await call(operation, { ...scope, ...extra, limit: 2 });
      const cursor = first.body.completeness?.nextCursor;
      if (!cursor) { rows.push(`A15 nextCursor(${operation}) | 沒有下一頁 | - | - | ${JSON.stringify(first.body).slice(0, 120)}`); continue; }
      r = await call(operation, { ...scope, ...extra, limit: 2, cursor });
      row(`A15 nextCursor(${operation})`, "completeness.nextCursor", "{同查詢, cursor}", r.body, r.size, !r.body.error);
      r = await call(operation, { cursor });
      row(`A15b 只送 cursor(${operation})`, "同上", "{cursor}", r.body, r.size, !["invalid_cursor"].includes(r.body.outcome));
    }
    const report = await call("work_get_report", { ...scope, period: "month", date: "2026-01-01" });
    const w = report.body.projection.readWith;
    r = await call(w.details, { view: w.view });
    row("A16 report readWith.details", JSON.stringify(w), `{view:"full"}`, r.body, r.size, r.body.from === report.body.from && r.body.period === report.body.period && (r.body.sessions?.length ?? 0) > 0);
    r = await call("work_list_outstanding_items", { ...scope, itemId: plain.pendingOutstandingItems[0]?.id });
    row("A17 未結項用編號找", "ids 是 item id", "{itemId}", r.body, r.size, true);
  });

  // B. Small contexts: symptom 5, both halves, over a range of sizes.
  let countOnly = 0, vanished = 0, shown = 0, withIds = 0; let example: Any;
  for (let k = 0; k <= 30; k += 3) {
    await world((w) => {
      const scoped = Array.from({ length: 3 }, (_, i) => knowledge(w, `Burner tolerance ${"valve ".repeat(20)}${i}`, { body: "Keep it.", appliesTo: [`src/burner/**`] }));
      for (let i = 0; i < 2; i += 1) session(w, `Rework swarm frame splitting ${i}`, { changedFiles: ["src/burner/valve.ts"] });
      for (let i = 0; i < 6; i += 1) session(w, `Swarm frame splitting heavy ${i}`, { summary: FILL.repeat(6), decisions: [`${FILL.repeat(3)}${"y".repeat(k * 9)}`], nextSteps: [FILL.repeat(3)], changedFiles: ["src/burner/valve.ts"] });
      for (let i = 0; i < 12; i += 1) knowledge(w, `Candle note ${i}`, { body: `Store candles ${"z".repeat(k * 4)}.` });
      return { scoped };
    }, async (call, s, root) => {
      const c = (await call("work_get_context", { projectRoot: root, task: "rework swarm frame splitting" })).body;
      const o = c.omitted?.find((x: Any) => x.section === "relevant.supplements");
      const seen = s.scoped.filter((id: string) => holds(c, id)).length;
      if (o && !o.ids) { countOnly += 1; example ??= o; } else if (o) { withIds += 1; example ??= o; if (countOnly + withIds === 1) await copyOmission(call, "B1 補充", o, { projectRoot: root }); }
      if (seen === 0 && !o) vanished += 1;
      if (seen === 3) shown += 1;
      const d = c.omitted?.find((x: Any) => x.section === "recentDecisions");
      if (k === 0 && d) await copyOmission(call, "B2 近期決策", d, { projectRoot: root });
      if (k === 0) for (const x of c.omitted ?? []) if (x.section !== "recentDecisions") await copyOmission(call, "B3 小型", x, { projectRoot: root });
    });
  }
  rows.push(`B0 補充 11 種大小 | 統計 | 有編號 ${withIds}、只有筆數 ${countOnly}、整行不見 ${vanished}、全部顯示 ${shown} | - | ${JSON.stringify(example ?? null)}`);

  // C. File history: long, absolute, renamed and recreated paths; ids wider than a read takes.
  await world((w) => {
    const long = `${"d".repeat(99)}/`.repeat(6) + "old.ts";
    session(w, "Long name made", { changedFiles: [long] });
    session(w, "Long name renamed", { changedFiles: ["src/new.ts"], changedFileChanges: [{ path: "src/new.ts", status: "renamed", previousPath: long }] });
    session(w, "Predecessor", { changedFiles: ["src/a.ts"], changedFileChanges: [{ path: "src/a.ts", status: "added" }] });
    session(w, "Rename a to b", { changedFiles: ["src/b.ts"], changedFileChanges: [{ path: "src/b.ts", status: "renamed", previousPath: "src/a.ts" }] });
    const recreated = session(w, "Unrelated file under the old name", { changedFiles: ["src/a.ts"], changedFileChanges: [{ path: "src/a.ts", status: "added" }] });
    const abs = "~tmp/tool.ts"; // a legal name inside the project that the read refuses
    const odd = session(w, "Odd names", { changedFiles: [abs, long, "x:notes/a.ts", "src/tab\tname.ts"] });
    const wide = session(w, "Imported wide id", { changedFiles: ["src/w.ts"] });
    const db = w.store.databaseHandle;
    db.exec("PRAGMA foreign_keys = OFF");
    const wideId = "w".repeat(250);
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>)
      for (const { name: column } of db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>)
        if (/(^id|session_id)$/.test(column)) try { db.prepare(`UPDATE "${name}" SET ${column} = ? WHERE ${column} = ?`).run(wideId, wide); } catch { /* virtual or generated */ }
    db.exec("PRAGMA foreign_keys = ON");
    for (let i = 0; i < 12; i += 1) session(w, `Hot ${i}`, { changedFiles: ["src/hot.ts"] });
    return { recreated, wideId, odd };
  }, async (call, s, root) => {
    const scope = { projectRoot: root };
    const first = await call("work_get_file_history", { ...scope, paths: ["src/new.ts"] });
    const previous = first.body.files[0].recent.items[0].renamedFrom?.previousPaths?.[0];
    let r = await call("work_get_file_history", { ...scope, paths: [previous] });
    row("C1 renamedFrom 長路徑(#592)", `previousPaths[0] ${previous?.length} 字`, "{paths:[previousPaths[0]]}", r.body, r.size, r.body.files?.[0]?.totals.sessions > 0);
    const b = await call("work_get_file_history", { ...scope, paths: ["src/b.ts"] });
    const from = b.body.files[0].recent.items[0].renamedFrom;
    r = await call("work_get_file_history", { ...scope, paths: from.previousPaths });
    row("C2 renamedFrom 舊名重建(#572)", JSON.stringify(from), "{paths: previousPaths}", r.body, r.size, !holds(r.body, s.recreated));
    r = await call(first.body.readWith, { sessionId: first.body.files[0].recent.items[0].id, ...first.body.readArguments });
    row("C3 readWith+readArguments", `${first.body.readWith} ${JSON.stringify(first.body.readArguments)}`, "{sessionId, ...readArguments}", r.body, r.size, r.body.session !== undefined);
    const hot = await call("work_get_file_history", { ...scope, paths: ["src/hot.ts"] });
    r = await call("work_get_file_history", { ...scope, paths: ["src/hot.ts"], cursor: hot.body.files[0].recent.completeness.nextCursor });
    row("C4 recent.nextCursor", "completeness.nextCursor + 同一路徑", "{paths:[path], cursor}", r.body, r.size, r.body.outcome === "file_history_page");
    // Every path the record of a Session gives, to the read that takes paths.
    const files = (await call("work_get_session", { sessionId: s.odd, view: "handoff" })).body.session.files as Any[];
    for (const { path } of files) {
      r = await call("work_get_file_history", { ...scope, paths: [path] });
      row(`C5 session.files 路徑 ${path.length} 字`, JSON.stringify(path.slice(0, 24)), "{paths:[path]}", r.body, r.size, (r.body.files?.[0]?.totals.sessions ?? 0) > 0);
    }
    const paths = ["src/hot.ts", "src/a.ts", "src/b.ts", "src/new.ts"];
    const cx = await call("work_get_context", { ...scope, task: "Hot", paths });
    const hp = (cx.body.relevant?.hotspots ?? []).map((h: Any) => h.path);
    r = await call(cx.body.relevant?.fileHistoryReadWith ?? "-", { ...scope, paths: hp });
    row("C6 fileHistoryReadWith", `${cx.body.relevant?.fileHistoryReadWith}；hotspots ${hp.length} 個`, "{paths: hotspots 全部}", r.body, r.size, r.body.outcome === "file_history");
    r = await call("work_get_file_history", { ...scope, paths });
    row("C6b 開工 paths 4 個照送檔案歷史", "「again (or use work_get_file_history)」", "{paths: 4 個}", r.body, r.size, r.body.outcome === "file_history");
    const list = await call("work_list_sessions", { ...scope, limit: 30 });
    r = await call("work_get_session", { sessionId: s.wideId, view: "handoff" });
    row("C7 寬編號 250 字", `work_list_sessions 含此編號=${holds(list.body, s.wideId)}`, "work_get_session {sessionId}", r.body, r.size, r.body.session !== undefined);
  });

  await world((w) => { for (let i = 0; i < 40; i += 1) session(w, `Moss survey ${i}`); return {}; }, async (call, _s, root) => {
    const args = { projectRoot: root, q: "moss survey", types: ["session"], limit: 30 };
    const a = await call("work_recall", args);
    const o = a.body.omitted?.[0];
    const b = await call("work_recall", args);
    rows.push(`F1 recall 已用 limit 30 | ${JSON.stringify(a.body.hits) === JSON.stringify(b.body.hits) ? "成功但不符" : "成功"} | ${JSON.stringify(o)} | 照抄=同一呼叫 | 兩次 hits 相同，仍省略 ${b.body.omitted?.[0]?.count} 筆`);
  });

  // D. Refusals: what an error teaches, and whether its lesson works.
  await world((w) => ({ id: session(w, "One heron", { changedFiles: ["src/a.ts"] }), k: knowledge(w, "One heron rule") }), async (call, s, root) => {
    const scope = { projectRoot: root };
    for (const [operation, bad, good] of [
      ["work_search", { task: "heron" }, { q: "heron" }],
      ["work_recall", { ...scope, task: "heron" }, { ...scope, q: "heron" }],
      ["work_search_knowledge", { ...scope, task: "heron" }, { ...scope, q: "heron" }],
      ["work_get_context", { ...scope, q: "heron" }, { ...scope, task: "heron" }],
      ["work_list_sessions", { ...scope, page: 2 }, undefined],
      ["work_get_file_history", { ...scope, path: "src/a.ts" }, { ...scope, paths: ["src/a.ts"] }],
      ["work_get_file_history", { ...scope, paths: ["src/a.ts"], sessionId: "x" }, undefined],
      ["work_get_context", { ...scope, sessionId: s.id }, { ...scope, linkedSessionIds: [s.id] }],
      ["work_get_knowledge_history", { id: s.k }, { knowledgeId: s.k }],
    ] as const) {
      const r = await call(operation, bad);
      const message = JSON.stringify(r.body.details ?? r.body);
      const next = good ? await call(operation, good) : undefined;
      rows.push([`D ${operation} ${Object.keys(bad).at(-1)}`, next ? (next.body.error ? "照改仍拒絕" : "照改成功") : "無單次改法", message, "-", `錯誤 ${r.size} 字；提示=${message.includes("is not a key here")}；附整串=${message.includes("Accepted keys")}`].join(" | "));
    }
    const u = await call("work_get_knowledge", { knowledgeId: s.k });
    const suggestion = u.body.suggestions?.[0];
    const name = typeof suggestion === "string" ? suggestion : suggestion?.operation;
    const r = await call(name ?? "-", { knowledgeId: s.k });
    row("D2 UNKNOWN_OPERATION.suggestions", JSON.stringify(u.body).slice(0, 220), `${name} {knowledgeId}`, r.body, r.size, holds(r.body, s.k));
    const un = await call("work_get_context", { projectRoot: `${root}-copy` });
    rows.push(`D3 skipped | 觀察 | - | {projectRoot: 未登錄} | ${JSON.stringify(un.body).slice(0, 300)}`);
    const conflict = { projectRoot: root, idempotencyKey: "dup", title: "A", summary: "A.", verification: { status: "not_run" }, changedFiles: [], workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] } };
    const one = await call("work_finalize_session", conflict, DISPATCH[1]);
    rows.push(`D4 finalize next | 觀察 | - | - | ${JSON.stringify(one.body).slice(0, 400)}`);
    const two = await call("work_finalize_session", { ...conflict, summary: "B." }, DISPATCH[1]);
    rows.push(`D5 suggestedTool | 觀察 | - | - | ${JSON.stringify(two.body).slice(0, 300)}`);
    if (two.body.suggestedTool) {
      const t = await call(two.body.suggestedTool, { sessionId: two.body.sessionId, summary: "B." }, DISPATCH[3]);
      row("D5b 照抄 suggestedTool", two.body.suggestedTool, "{sessionId, summary}", t.body, t.size, t.body.outcome !== undefined);
    }
  });
  // E. Requests, links, the graph and a page save: the value one answer gives, in the read that takes it.
  await world((w) => {
    const k = knowledge(w, "Fern rule", { appliesTo: ["src/fern.ts"], sessionId: undefined });
    w.store.databaseHandle.prepare("UPDATE knowledge SET created_at = ?, updated_at = ? WHERE id = ?").run("2025-12-01T00:00:00.000Z", "2025-12-01T00:00:00.000Z", k);
    const ids = Array.from({ length: 56 }, (_, i) => session(w, `Fern step ${i}`, { nextSteps: [`Prune fern ${i}`], changedFiles: ["src/fern.ts"], ...(i < 3 ? { verification: { status: "not_run" } } : {}) }));
    for (const id of ids.slice(1)) w.store.linkSessions({ sessionId: ids[0]!, relatedSessionId: id, relation: "related" } as never);
    return { ids, k };
  }, async (call, s, root) => {
    const scope = { projectRoot: root };
    const one = await call("work_get_session", { sessionId: s.ids[0], view: "handoff" });
    const cursor = one.body.session?.links?.completeness?.nextCursor ?? one.body.links?.completeness?.nextCursor;
    let r = await call("work_get_session", { sessionId: s.ids[0], linksCursor: cursor });
    row("E1 links.nextCursor→linksCursor", "links.completeness.nextCursor", "{sessionId, linksCursor}", r.body, r.size, !r.body.error);
    const write = async (operation: string, args: Any) => { for (const tool of DISPATCH) { const x = await call(operation, args, tool); if (x.body.code !== "UNKNOWN_OPERATION") return { ...x, tool }; } throw new Error(operation); };
    const requestOf = (b: Any) => b.request?.id ?? b.requestId ?? b.id;
    for (const [ask, context, args] of [
      ["work_request_outstanding_cleanup", "work_get_outstanding_cleanup_context", scope],
      ["work_request_agent_review", "work_get_agent_review_context", scope],
      ["work_request_metadata_backfill", "work_get_metadata_backfill_context", scope],
      ["work_request_report_synthesis", "work_get_report_context", { ...scope, period: "month", date: "2026-01-01" }],
      ["work_request_knowledge_candidates", "work_get_knowledge_candidate_context", scope],
    ] as const) {
      const asked = await write(ask, args);
      const requestId = requestOf(asked.body);
      if (!requestId) { rows.push(`E2 ${ask} | 沒有請求 | - | - | ${JSON.stringify(asked.body).slice(0, 260)}`); continue; }
      const read = await write(context, { requestId });
      row(`E2 ${ask}→${context}`, "request.id", "{requestId}", read.body, read.size, !read.body.error);
      const next = read.body.completeness?.nextCursor;
      if (next) { const more = await write(context, { requestId, cursor: next }); row(`E2c ${context} nextCursor`, "completeness.nextCursor", "{requestId, cursor}", more.body, more.size, !more.body.error); }
      const source = read.body.projection?.readWith?.source;
      if (source) { const t = await call(source, { sessionId: read.body.sessions?.[0]?.id ?? read.body.sourceSessions?.[0]?.id }); row(`E3 ${context} readWith.source`, source, "{sessionId}", t.body, t.size, t.body.outcome === "session_detail"); }
    }
    const saved = await write("work_save_knowledge_page", { ...scope, slug: "architecture", idempotencyKey: "p", sections: [{ heading: "H", content: "C", sourceSessionIds: [s.ids[0]] }] });
    const steps = [saved.body.next, saved.body.outcome, saved.body.reasonCode].join("/");
    const asked = await write("work_request_knowledge_page_update", { ...scope, slug: "architecture" });
    row("E4 未請求就存頁：receipt.next", steps, "work_request_knowledge_page_update {projectRoot, slug}", asked.body, asked.size, saved.body.next === "work_request_knowledge_page_update");
    const miss = await call("work_get_knowledge_page_context", { ...scope, slug: "architectur" });
    r = await call("work_get_knowledge_page_context", { ...scope, slug: miss.body.suggestedSlug });
    row("E5 suggestedSlug", String(miss.body.reason).slice(0, 100), "{slug: suggestedSlug}", r.body, r.size, r.body.outcome === "knowledge_page_context");
    const graph = await call("work_get_graph", { ...scope, limit: 2 });
    const nodes = graph.body.nodes.map((x: Any) => x.id) as string[];
    r = await call("work_get_graph_path", { ...scope, from: nodes.find((x) => x.startsWith("session:")), to: nodes.find((x) => x.startsWith("file:")) });
    row("E6 graph 節點→graph_path", "node ids from work_get_graph", "{from,to}", r.body, r.size, r.body.found === true || JSON.stringify(r.body).includes('"found":true'));
    const gc = graph.body.completeness?.nextCursor ?? graph.body.page?.nextCursor;
    r = await call("work_get_graph", { ...scope, limit: 2, cursor: gc });
    row("E7 graph nextCursor", `${gc?.length} 字`, "{同查詢, cursor}", r.body, r.size, !r.body.error);
    const moved = await call("work_get_project_status", { projectRoot: join(root, "..", "elsewhere", "apiary") });
    const m = moved.body.matchingProjects?.[0];
    if (m) { r = await call("work_get_project_status", { projectRoot: m.rootPath }); row("E8 matchingProjects", "rootPath", "{projectRoot: rootPath}", r.body, r.size, JSON.stringify(r.body).includes("tracked")); }
    else rows.push(`E8 matchingProjects | 未出現 | - | - | ${JSON.stringify(moved.body).slice(0, 200)}`);
  });
  console.info(rows.join("\n"));
});
```

### tests/helpers/next-read-proposal.ts

```ts
// The proposed guide of a context omission: one finite table, templates whose slots are filled from the item's id or from
// the request that was answered. `fill` is the whole rule an Agent follows.
type Any = Record<string, any>;
const NEXT = {
  session: ["work_get_session", { sessionId: "<id>", view: "handoff" }],
  knowledge: ["work_get_knowledge_history", { knowledgeId: "<id>", view: "current" }],
  page: ["work_get_knowledge_page_context", { projectRoot: "<root>", slug: "<id>" }],
  project: ["work_get_context", { projectId: "<id>" }],
  items: ["work_list_outstanding_items", { projectRoot: "<root>" }],
  sessions: ["work_list_sessions", { projectRoot: "<root>" }],
  allKnowledge: ["work_search_knowledge", { projectRoot: "<root>", view: "compact" }],
  matched: ["work_recall", { q: "<task>", paths: "<paths>", projectRoot: "<root>", limit: 30 }],
} as const;
const slot = (request: Any, v: string): unknown => request[v === "<root>" ? "projectRoot" : v.slice(1, -1)];
const kindOf = (o: Any): keyof typeof NEXT | undefined => {
  const named = Boolean(o.ids?.length || o.entries?.length);
  if (o.count === (o.duplicates ?? 0) || o.section === "budget") return undefined;
  if (o.section === "projects") return "project";
  if (/knowledgePages/i.test(o.section)) return "page";
  if (/outstandingItems/i.test(o.section)) return "items";
  if (o.readWith.startsWith("work_recall")) return "matched";
  if (/knowledge|supplements/i.test(o.section)) return named ? "knowledge" : "allKnowledge";
  return named ? "session" : "sessions";
};
export function propose(o: Any, request: Any): Any {
  const { readWith: _old, ...rest } = o;
  const kind = kindOf(o);
  if (kind === "items") { delete rest.ids; delete rest.moreIds; }
  // Derivable: every record that is neither a duplicate nor named is one of the unnamed.
  const unnamed = o.count - (o.duplicates ?? 0) - (o.ids?.length ?? 0) - (o.entries?.length ?? 0);
  if (rest.moreIds === unnamed) delete rest.moreIds;
  // `pendingOutstandingItems` already states these two numbers itself.
  if (rest.reasons) rest.reasons = rest.reasons.filter((reason: string) => !reason.startsWith("待結項省略"));
  if (rest.reasons?.length === 0) delete rest.reasons;
  if (kind === undefined) return rest;
  const [readWith, template] = NEXT[kind];
  const readArguments = Object.fromEntries(Object.entries(template).filter(([, v]) => typeof v !== "string" || !v.startsWith("<") || v === "<id>" || slot(request, v) !== undefined));
  return { ...rest, readWith, readArguments };
}
export const fill = (template: Any, request: Any, id?: string): Any =>
  Object.fromEntries(Object.entries(template).map(([k, v]) => [k, v === "<id>" ? id : typeof v === "string" && v.startsWith("<") ? slot(request, v) : v]));
/** One call per distinct guide: a row names it by `read`, and the guides stand once beside the rows. */
export function group(omitted: Any[], request: Any, withHandoff = true, twoIds = false): { omitted: Any[]; reads: Any } {
  const reads: Any = {};
  const rows = omitted.map((old) => {
    const { readWith, readArguments, ...rest } = propose(old, request);
    if (twoIds && rest.ids) rest.ids = rest.ids.slice(0, 2);
    if (!readWith) return rest;
    const args = { ...readArguments };
    if (readWith === "work_get_session" && !withHandoff) delete args.view;
    const text = JSON.stringify([readWith, args]);
    const read = Object.keys(reads).find((key) => JSON.stringify([reads[key].readWith, reads[key].readArguments]) === text) ?? `${Object.keys(reads).length + 1}`;
    reads[read] = { readWith, readArguments: args };
    return { ...rest, read: Number(read) };
  });
  return { omitted: rows, reads };
}
const size = (value: unknown): number => JSON.stringify(value).length;
export const delta = (context: Any, request: Any): number =>
  size((context.omitted ?? []).map((o: Any) => propose(o, request))) - size(context.omitted ?? []);
/** Both sides with their field names, so a new `reads` field pays for its own name. */
export const groupedDelta = (context: Any, request: Any, twoIds = false): number => {
  if (!context.omitted?.length) return 0;
  const { omitted, reads } = group(context.omitted, request, true, twoIds);
  if (context.conventions) {
    const own = { readWith: NEXT.knowledge[0], readArguments: NEXT.knowledge[1] };
    if (!Object.values(reads).some((g: Any) => g.readWith === own.readWith)) reads["0"] = own;
  }
  const conventions = context.conventions ? size({ readWith: context.conventions.readWith }) - size({ read: 1 }) : 0;
  return size({ omitted, ...(Object.keys(reads).length ? { reads: Object.values(reads).map((g: Any) => ({ operation: g.readWith, arguments: g.readArguments })) } : {}) }) - size({ omitted: context.omitted }) - conventions;
};
```

### tests/mcp/next-read-sweep.test.ts

```ts
// Symptom 5: which omissions carry a tool but no id, and when the supplements' line is missing altogether. In process.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { delta, groupedDelta } from "../helpers/next-read-proposal.js";
type Any = Record<string, any>;
const FILL = "The fictional lantern ledger keeps its verified wick spacing window and its source notes. ";
it("sweeps the size of a small context", { timeout: 120_000 }, () => {
  const tally: Record<string, number> = {};
  const samples: Record<string, string> = {};
  const add = (key: string, sample: Any) => { tally[key] = (tally[key] ?? 0) + 1; samples[key] ??= JSON.stringify(sample); };
  let reads = 0, over = 0, overG = 0; const grouped: number[] = []; const two: number[] = []; const deltas: number[] = []; const rooms: number[] = [];
  for (const heavyCount of [2, 4, 5, 6, 8]) for (const paths of [undefined, ["src/burner/valve.ts"]]) {
    const root = mkdtempSync(join(tmpdir(), "sweep-"));
    const store = new WorkIntelligenceStore(":memory:");
    const project = store.addProject("L", root);
    store.updateProject(project.id, { status: "tracked" });
    let n = 0;
    const at = () => new Date(Date.UTC(2026, 0, 1) + (n += 1) * 60_000).toISOString();
    const know = (title: string, appliesTo: string[]) => (store.recordKnowledge({ projectRoot: root, idempotencyKey: title, kind: "pattern", title, body: "Keep the burner within tolerance.", appliesTo } as never) as Any).knowledge.id as string;
    const scoped = [0, 1].map((i) => know(`Burner tolerance ${"valve and dial ".repeat(12)}${i}`, ["src/burner/**"]));
    const fin = (title: string, heavy: boolean) => store.finalizeSession({ projectRoot: root, idempotencyKey: title, title, completedAt: at(), summary: heavy ? FILL.repeat(6) : title,
      workSummary: { outcomes: [], scope: [], decisions: heavy ? [FILL.repeat(3), `${title} second`] : [], verification: [], nextSteps: heavy ? [FILL.repeat(3)] : [] }, changedFiles: ["src/burner/valve.ts"], verification: { status: "passed" } } as never);
    fin("Rework swarm frame splitting", false); fin("Swarm frame splitting follow up", false);
    for (let i = 0; i < heavyCount; i += 1) fin(`Swarm frame splitting heavy ${i}`, true);
    for (let i = 0; i < 12; i += 1) know(`Candle storage note ${i}`, []);
    buildProjections(store);
    for (let pad = 1; pad <= 400; pad += 4) {
      store.databaseHandle.prepare("UPDATE projects SET name = ? WHERE id = ?").run("L".repeat(pad), project.id);
      const c = store.getContext(root, { task: "rework swarm frame splitting", ...(paths ? { paths } : {}) }) as Any;
      reads += 1;
      const text = JSON.stringify(c);
      const d = delta(c, { projectRoot: root, task: "t", ...(paths ? { paths } : {}) }); deltas.push(d); const g = groupedDelta(c, { projectRoot: root, task: "t", ...(paths ? { paths } : {}) }); grouped.push(g); two.push(groupedDelta(c, { projectRoot: root, task: "t", ...(paths ? { paths } : {}) }, true)); for (const o of c.omitted ?? []) if (o.moreIds) add(o.moreIds === o.count - (o.duplicates ?? 0) - (o.ids?.length ?? 0) - (o.entries?.length ?? 0) ? "moreIds 可由 count 算出" : `moreIds 算不出：${o.section}`, o); if (text.length + g > 9_800) overG += 1;
      if (text.length + d > 9_800) over += 1;
      const o = c.omitted?.find((x: Any) => x.section === "relevant.supplements");
      if (!paths) {
        const named = scoped.filter((id) => text.includes(id)).length;
        if (o && !o.ids) add("補充：只有筆數", o);
        else if (o) add("補充：有編號", o);
        else if (named < scoped.length) rooms.push(9_800 - text.length), add("補充：整行不見，且有知識未列", { named, length: text.length, sections: c.omitted?.map((x: Any) => x.section) });
        else add("補充：全部顯示", {});
      }
      for (const x of c.omitted ?? []) if (!x.ids && !x.entries && x.section !== "relevant.supplements") add(`${x.section}：無編號 ${x.count === (x.duplicates ?? 0) ? "(全是重複)" : x.moreIds ? "(有 moreIds)" : "(有未列出的)"}`, x);
    }
    store.close(); rmSync(root, { recursive: true, force: true });
  }
  deltas.sort((a, b) => a - b); two.sort((a, b) => a - b); console.info(`讀取 合併且兩個編號 最小 ${two[0]} 中位 ${two[two.length >> 1]} 最大 ${two.at(-1)}；大於 0 的 ${two.filter((n) => n > 0).length} 次；三個編號時大於 0 的 ${grouped.filter((n) => n > 0).length} 次`); grouped.sort((a, b) => a - b); console.info(`讀取 合併形式長度差 最小 ${grouped[0]} 中位 ${grouped[grouped.length >> 1]} 平均 ${grouped.reduce((a, b) => a + b, 0) / grouped.length} 最大 ${grouped.at(-1)}；超過 9,800 的 ${overG} 次`); rooms.sort((a, b) => a - b);
  console.info(`讀取 ${reads} 次；提案指引長度差 最小 ${deltas[0]} 中位 ${deltas[deltas.length >> 1]} 最大 ${deltas.at(-1)}；直接替換後超過 9,800 的 ${over} 次；整行不見時剩餘空間 ${rooms[0]}–${rooms.at(-1)} 字`);
  for (const [k, v] of Object.entries(tally).sort()) console.info(`${v}\t${k}\t${samples[k]}`);
});
```

### tests/mcp/next-read-errors.test.ts

```ts
// #553: for every operation and every confusable key, the length of the refusal now and without the key list when each key has a hint.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
it("measures", { timeout: 60_000 }, async () => {
  const store = new WorkIntelligenceStore(":memory:");
  const server = createWorkIntelligenceMcpServer(store, "9.9.9-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "errors", version: "1.0.0" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(far), client.connect(near)]);
  const text = async (uri: string) => ((await client.readResource({ uri })).contents as Array<{ text?: string }>)[0]?.text ?? "";
  const index = await text("work-intelligence://agent/tool-contracts");
  let tool = ""; const ops: Array<[string, string]> = [];
  for (const line of index.split("\n")) { const h = /^## (work_\w+)/.exec(line); if (h) tool = h[1]!; const o = /^- (work_\w+)/.exec(line); if (o) ops.push([tool, o[1]!]); }
  const KEYS = ["projectId","sessionId","q","query","id","kind","verdict","page","itemPage","pageSize","sessionPage","evidencePage","maxSessions","task","path","mode"];
  let hinted = 0, over = 0, overAfter = 0, max = 0, maxAfter = 0, listed = 0; let worst = "", worstAfter = "";
  for (const [name, operation] of ops) for (const key of KEYS) {
    const r = await client.callTool({ name, arguments: { operation, arguments: { [key]: "x" } } });
    const body = JSON.parse((r.content as Array<{ text: string }>)[0]!.text);
    const m = (body.details?.formErrors ?? []).find((e: string) => e.startsWith("Unknown argument"));
    if (!m || !m.includes("is not a key here")) continue;
    hinted += 1; if (m.includes("Accepted keys: ")) listed += 1;
    const after = m.replace(/ Accepted keys: .*$/, "");
    if (m.length > 300) over += 1; if (after.length > 300) overAfter += 1;
    if (m.length > max) { max = m.length; worst = `${operation} ${key}`; }
    if (after.length > maxAfter) { maxAfter = after.length; worstAfter = `${operation} ${key}: ${after}`; }
  }
  console.info(`操作 ${ops.length}；有提示 ${hinted}；其中仍附整串 ${listed}；超過 300 字 ${over}（最長 ${max}：${worst}）；去掉整串後超過 300 字 ${overAfter}（最長 ${maxAfter}：${worstAfter}）`);
  console.info(`完整度資源 ${(await text("work-intelligence://agent/completeness")).length} 字`);
  const all = (await Promise.all(ops.map(([, o]) => text(`work-intelligence://agent/tool-contracts/${o}`))));
  console.info(`全部合約 ${all.reduce((s, t) => s + t.length, 0)} 字；含「Pass completeness.nextCursor, in any state」的合約 ${all.filter((t) => t.includes("Pass completeness.nextCursor, in any state")).length}`);
  await client.close(); store.close();
});
```

## 要你決定的事

開工回應的每列省略，要留兩個還是三個編號？我建議兩個：`count` 仍是完整筆數，變長的次數由 338 次降到 142 次，但兩者都不是每一次都 ≤ 0。
