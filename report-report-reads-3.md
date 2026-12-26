# 回顧報告後端 第三輪回報

## 結論與 SHA

任務書「要做的事」1–9 已做，唯一沒做到的是第 8 點後半（脈絡分頁那一次接續查詢仍是每頁查一次，原因見「成本前後」）。
讀取工作量登記值（`pnpm test:work`）是紅的：12 條，基準分支上一模一樣，本輪沒有讓它變多或變少，登記檔沒有改。

- 產品分支 `claude/report-reads-3`：`7b7a1bb3d2eff7dffeb02c388864418f13bbb457`
- 基準：`a54a0a97b621e4526dfb3ec17f57ad913f12780e`
- 產品與指南 +475／−221，測試 +681／−101。

| 提交 | 內容 |
| --- | --- |
| `40ee643d` | 第 1 點：一件工作看全部紀錄 |
| `14a08b6d` | 第 2 點：被擋下的接續 |
| `530f7a8a` | 第 3 點：照 Agent 寫的順序 |
| `ec41ab3c` | 第 4 點：匯出列出還在進行的 |
| `93f25575` | 帶編號列全部來源；不帶編號沒有任何內部編號 |
| `d6890393` | 第 5 點：一次列出全部問題 |
| `da816f00` | 第 6 點：指南 |
| `fbe5fbc0` | 第 7 點：文字 |
| `fbd9a2bc` | 第 8 點：細節只讀需要的 |
| `0225c1a8` | 第 9 點：邊界測試 |
| `7b7a1bb3` | 被擋的接續不帶子項編號的測試 |

`d6890393` 原本讓一條 MCP 寫入回條測試紅掉。分支還沒推過，所以把修正併回該提交（`tests/mcp/write-receipt-bounds/requests.ts`）。

## 逐點做法與紅綠

「紅」指把該提交的測試放到它的前一版跑。

| 點 | 做法 | 紅 | 綠 |
| --- | --- | --- | --- |
| 1 | 同一個函式算段落與「其他」：走到的全部有效紀錄；待辦取聯集；沒驗到逐段文字找最新一筆；每筆紀錄的待辦只由一個地方講一次（段落依序、其他、沒人處理）。`earlierOpenItems` 與那句話已刪 | 11 條（基準的套件） | 通過 |
| 2 | `EDGES_SQL` 最後的 SELECT 不篩子項，看不到的回 `(parent, NULL)`；遞迴仍只走看得到的；沒有多查詢；上限含被擋連結（寫在註解） | 1 條 | 通過 |
| 3 | 刪掉重排 | 2 條 | 通過 |
| 4 | `reportSessionFilter(…, "in_progress")`（原方法改成模組函式），上限 10 個標題並寫另有幾件，整份一次；指南刪 “or is in progress”；前後句不暗示時間先後 | 1 條 | 通過 |
| 帶編號／不帶編號 | 帶編號列請求全部來源（作廢、讀不到分開標）；不帶編號沒有任何內部編號與報告版本，檔名也改用日期 | 2 條 | 通過 |
| 5 | 不合格來源不再丟例外，改回 `report_summary_blocks_invalid`：全部問題、不合格來源（上限 50，另記省略數）、原因 | 5 條 | 通過 |
| 6 | 兩份英文指南、中英寫作指南與兩處外掛副本 | 沒有紅（只有文字；固定雜湊測試另跑過） | 通過 |
| 7 | 兩句中英文字 | 1 條 | 通過 |
| 8 | 查詢多回「有沒有 gaps」，細節只讀「最新 ∪ 有 gaps」 | 沒有新紅燈（只改讀取量） | 通過 |
| 9 | 12 個缺口各有常駐測試 | 補缺口的測試，靠下面的錯版證明 | 通過 |

### 錯版

22 個錯版全部紅，沒有倖存：待辦只看最新；較早沒驗到丟掉；沒驗到不帶標記；有 gaps 仍算通過；gaps 把沒驗證變 partial；有待辦仍算完成；忽略未處理失敗；忽略被擋接續；被擋連結帶出子項編號；忽略讀不到的自己來源；同一項印兩次；「其他」的行不算講過；非來源紀錄的沒人處理丟掉；接到哪取最新的一層；自己改過的不列；剛好等於讀取點算之後；沒做完的排前面；進行中不排除已接到的；不帶編號版含報告版本；清單只列摘要引用的；只報第一個壞來源；第 13 段起丟掉待辦數。

### 舊報告

v1 一份、v4 兩份（含作廢與呈現編輯）：讀取加 18 種匯出，在最終的 `7b7a1bb3` 上重跑，與基準 `cmp` 逐位元組相同。

## 同一份合成資料的中文報告匯出全文

```markdown
# 虛構專案這一週

2026-09-07 — 2026-09-13 · 日期依 UTC

登入頁改版可以用了，同步排程重試後通過。

| 做了什麼 | 停在哪 |
| --- | --- |
| 登入頁改版 | 當時：通過 → 之後「虛構登入頁上線後修正」：最後一次驗證沒通過 |
| 同步排程 | 完成 |
| 匯出功能 | 還沒接完，沒有驗證 |

**這期間的決定**

- 先做網頁版

現在還在進行的 1 件：虛構長跑任務

**報告之後才發生的**

- 虛構登入頁上線後修正（驗證失敗）

---

## 登入頁改版 · 最後一次驗證沒通過

登入頁換成新版。

- 先做網頁版：記錄沒寫理由。

較早的紀錄寫過沒驗到、之後沒再提：手機版沒試

還沒做的：補上錯誤提示

最後停在：`works-branch`、`src/a.ts`、`src/b.ts`、`src/c.ts` 等 4 個檔案

## 同步排程 · 完成

排程可以重試。

## 匯出功能 · 還沒接完，沒有驗證

還在規劃。

還沒做的：決定檔案格式

最後停在：`works-branch`、`src/a.ts`、`src/b.ts`、`src/c.ts` 等 4 個檔案

## 其他

- 虛構小修正（Fictional 0、通過、1 項待辦沒關）
- 另有 1 筆已作廢，不列。

---

根據 7 筆工作記錄 · 狀態以 2026-12-26 09:19 的記錄為準

來源的變動：已作廢 1
```

## 改過的既有測試

| 檔案／測試 | 原本 | 現在 | 理由 |
| --- | --- | --- | --- |
| `report-works-fixture.ts` | — | 加 `gaps`、`files` 選項 | 新案例需要 |
| `report-works.test.ts` F10 | 完成，較早待辦 1 項 | 改名；open，`openItems ["Do X"]` | 式子：待辦取聯集 |
| 同檔 接到哪一段 | 沒人處理含該項 | 沒人處理為空 | 該項已在那一行計數 |
| 同檔 F18 | 50＋省略 14 | 沒人處理＋省略＋已計數＝64 | 恰好一次 |
| `report-works-random.test.ts` | 真值只看最新一筆 | 真值改成全部紀錄：待辦聯集、沒驗到帶舊標記、降 partial、被擋、最早的接續層、之後含自己、講一次；世界數 150→500；加 gaps 字池、partial 改正、總項數不變式 | 任務書指定 |
| `report-works-export.test.ts` 順序 | 沒做完的在前 | 照寫的順序 | 第 3 點 |
| 同檔 不帶編號 | 含 `report-1` | 不含 | 不帶編號沒有內部編號 |
| `report-source-consistency.test.ts` | 預期丟例外 | 預期 `blocks_invalid`；「段落編號在請求外」多 `invalidSources`、`incompleteBlocks` | 第 5 點 |
| `report-in-progress`、`report-source-context` | `toThrow` | `blocks_invalid`（after_request／voided） | 第 5 點 |
| `request-receipt-bound.test.ts` | blocks_invalid 上界 1065 | 9464；incomplete 最寬案改用種出來的 101 個編號；丟例外段改成寬編號只計數；新增 60 個不明編號 | 回條多了清單；仍在一次 Agent 回答內 |
| `write-receipt-bounds/requests.ts` | 用捏造編號走 sources_incomplete | 改用真的編號；捏造編號另成 blocks_invalid 一條 | 第 5 點 |
| `mcp-language.test.ts` | zh-TW 契約雜湊 `66dfea1b…` | `f6701514…` | 契約一句話改了 |

## 成本前後

`readReportWorks`（讀取路徑），12 段，量語句數與回傳列數：

| 紀錄數 | 基準 | 本分支 |
| --- | --- | --- |
| 72 | 7 句／213 列 | 7 句／218 列 |
| 216 | 7 句／529 列 | 7 句／567 列 |
| 1,000 | 7 句／2,212 列 | 7 句／2,279 列 |

- 多出的列是「下一層被擋或跨段」與全部紀錄聯集需要的列；句數沒變。
- 匯出另多 3 句（進行中查詢、來源列、來源變動說明），整份一次。

**沒做到：脈絡分頁那一次接續查詢整份只算一次。** 每一頁是獨立的一次呼叫，組別代號要在各頁一致，就得看請求全部來源的連結。不加快取、不加欄位的情況下，只能每頁各算一次。

**讀取登記值**（`pnpm test:work`，Node 26.15.1；基準與本分支的逐案輸出完全相同）：

| 案例 | 語句 | VM steps |
| --- | --- | --- |
| report fixed-source context page | 12（登記 11） | 13101（登記 3790） |
| report Agent context later page | 12（登記 11） | 13101（登記 3790） |
| report Agent context budget | 42（登記 41） | 814705（登記 805338） |

握寫入鎖的兩個對應欄位同樣超出，合計 12 條 FAIL。

## 驗收輸出

Node v26.15.1（SHASUMS256.txt 核對通過）。整套是在併入修正前的 `045540a3` 上跑；它與 `7b7a1bb3` 的最終內容只差 `requests.ts`，該檔另跑過 prettier、eslint、typecheck 與 MCP 整套。

```
pnpm build                 rc=0
pnpm typecheck             rc=0
pnpm typecheck:e2e         rc=0
pnpm lint                  rc=0
pnpm format:check          rc=0
pnpm check:unused-exports  rc=0   No new unused exports
core         26 files／286 passed        stmts 100 br 100 fn 100 lines 100
schema       17／226 passed              97.37 92.34 93.61 97.73
server       109 passed｜1 skipped；1328｜15 skipped   86.94 80.17 90.47 87.93
mcp          92／1074 passed｜2 skipped  91.01 87.19 93.19 92.06
storage      449／6380 passed｜1 expected fail｜3 skipped  96.05 91.64 98.13 97.46
desktop-core 138／3452 passed｜9 skipped 97.83 93.82 100 98.82
pnpm test:scripts          17／409 passed
```

server 的紀錄裡有「heap out of memory」字樣，那一輪 rc=0；`backup-worker` 的測試會故意用很小的 heap 起子行程。

### 每個提交單獨

11 個提交各自 checkout 後跑 `pnpm build`、`pnpm typecheck`、`pnpm typecheck:e2e`、`tests/storage/report-*.test.ts`（24 檔）與五個相關 MCP 測試檔：全部 rc=0。storage 通過數依提交為 260、261、262、263、264、265、265、266、266、276、277；MCP 為前五個 71、其後 72。

## 四問

- **是不是從根因處理？** 是。原因是每種訊號都用「最新一筆」回答；改成段落與「其他」同一個函式看全部紀錄。
- **同類的地方有沒有一起找過？** 有。`others`、`unhandled`、進行中、接到哪一段、之後清單、不帶編號匯出、存檔退回。
- **能不能改成用資料不變式算出來的公式？** 狀態已照式子在讀取當下算，不存。「每項待辦恰好一次」在隨機測試裡直接驗總數。
- **有沒有為了過關而去動測試？** 沒有。改過的逐條列在上面，都是行為照任務書改了；登記檔沒動。

## 同類

```
git grep -nE "isWorkReport|readReportWorks|earlierOpenItems|continuedIn|SELECT \*" -- packages apps
git grep -nE "\.others\b|\.unhandled\b|\.earlierGaps|works\.running|works\.requested" -- apps packages ':!packages/storage/src/report-works*'
```

- `earlierOpenItems`：已無任何讀者。
- `isWorkReport`、`readReportWorks`：只有 `report-presentation-service.ts`。
- `continuedIn`：型別、服務、匯出、文字表。
- `SELECT *`：命中的都不是本輪的查詢。
- `apps/web` 沒有這些 ReportWork 欄位的讀者。
- 沒有增減資料表欄位。

## 主張分級

- **測過**：式子各條（常駐測試＋500 組隨機歷史＋22 個錯版）；舊報告逐位元組相同；讀取量與登記值數字；驗收輸出。
- **讀過程式推得**：脈絡分頁接續查詢在不加快取或欄位下無法整份只算一次。
- **沒驗**：見「未查」。

## 反例嘗試

| 紅隊反例 | 常駐測試 |
| --- | --- |
| 較早有待辦仍說完成 | does not call a work done while an earlier record has an open item (F10) |
| 較早的沒驗到消失 | keeps an earlier record's open item and unchecked part beside a newer passing one |
| 自己來源事後改過沒標 | names a record of the block that was changed after the report |
| 後段有新紀錄後「接到哪」消失 | still says which block it carries on in once later records follow that block |
| 成果被排到後面 | keeps results first where a work still being planned is written last |
| 進行中無聲消失 | names what is in progress in the period… |
| 帶編號查不到全部／不帶編號仍有內部編號 | names every source of the request…, and no internal id at all without them |
| 暫停專案的失敗後續變完成 | never calls a work done while something continues it that the report may not show |

另外：同段兩筆無連結只列一次；「其他」的待辦被非來源紀錄接走不消失；分岔只答一段；兩種補驗真值不同；無驗證不因較早 gaps 變輕。隨機歷史涵蓋分岔、合流、環、跨段、跨專案、未追蹤、作廢、兩種補驗、事後關閉待辦。

限制：
- 兩段共用同一個後續紀錄時，第二段顯示「還沒接完」，但那一項待辦只印在第一段。
- 「其他」超過 50 筆時，被省略者的待辦歸到「沒人處理」。
- 呈現設定把某個區段藏起來時，裡面的待辦也跟著不顯示。

## 與前例的差異

- 前例 1（看全部子項取最差）、3（看不到就不下結論）、4（舊評語標明、不沿用不刪）：照做。
- 前例 2（人關掉的上層、子項進度並列）：這裡沒有「人關掉一件工作」的動作，不適用。
- 指南現在要求補驗過之後改掉原紀錄的「沒驗到」；原本的規則是不要改。照任務書改。

## 前例搜尋紀錄

本輪沒有另外搜尋，沿用任務書給的四點。

## 未查

- 中間提交只跑了回顧相關的 storage 測試與五個相關 MCP 測試檔，沒有逐提交跑整套。
- 第 4、5、7 點的紅燈是事後在前一版補跑的；第 6、8、9 點沒有獨立紅燈。
- 沒有跑 `test:work:cold`、`test:work:stable`、scale bench 與效能門檻。
- 沒有跑瀏覽器端測試（`apps/web` 沒改）；只在 Linux 上跑。
