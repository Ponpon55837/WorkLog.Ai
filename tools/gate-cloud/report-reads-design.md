# 回顧報告 設計紅隊報告

H 2 M 13 L 9：照原規格做，會把失敗寫成完成，也會把別的專案的標題帶進報告。下面的最終規格已改掉所有 H 和 M。

設計結論：H 0 M 0

**改規格後實作。** 請照「給實作者的最終規格」做，不要照原表。

- **驗證結果**：1,000 組隨機資料零錯誤，21 個定向反例全過。1,000 份舊報告各用中英文輸出，帶編號版與現在逐位元組相同。
- **和任務書的一處出入**：測試檔與 Markdown 產生器太長（13 個檔約 103 KB），沒有貼進這則回覆。
  - 全文在本工作階段的附件 `report-proto-files.md`，sha256 開頭是 `d51fa83c8702191a`。
  - 除了 Markdown 產生器最後的標點修正，全文也在這則回覆之前的 Bash 輸出裡，可用 `list_events` 讀到。
  - 寫作指南全文、四份樣張與原型關鍵段落都在本文。

重跑：把附件各段存成基準工作樹的 `proto/<檔名>`，Node 26.15.1，先 `pnpm install --frozen-lockfile && pnpm build`。

```
pnpm exec vitest run proto/cases.test.ts
SEED=1 WORLDS=250 pnpm exec vitest run proto/random.test.ts   # SEED 1–4 平行跑，每批約 20 秒
pnpm exec vitest run proto/legacy.test.ts proto/week.test.ts proto/long.test.ts
N=20000 SHAPE=threads pnpm exec vitest run proto/cost.test.ts
```

## 發現

「顧問」指原規格的表套上主會話裁定的 W、後續和 last。除了特別註明的，都是新規格才會造成，起點沒有。單一反例的跑法：`pnpm exec vitest run proto/cases.test.ts -t "F1 "`。

### H

| # | 最小反例 | 原規格的結果 | 改法 |
| --- | --- | --- | --- |
| H1（F1） | 同一區塊：A 驗證失敗，較晚的 B 通過，兩筆沒有連結 | 「完成」 | 新增狀態：「最後一筆通過；有 1 筆沒通過的，沒看到後續」 |
| H2（F3） | 專案 0 的報告；專案 1 有一筆接續 A，之後專案 1 被暫停 | 報告印出專案 1 的標題，狀態也由失敗變完成 | 往下走時限制在追蹤中的專案；報告有指定專案時，只走那個專案 |

### M

| # | 最小反例 | 原規格的結果 | 改法 |
| --- | --- | --- | --- |
| M1（F2） | W0={A 通過}，W1={B 失敗，接續 A} | W0 也變成「卡在驗證失敗」 | 往下走不進別的區塊的來源；未完成時寫「接到『W1』」 |
| M2（F4） | B 在報告讀取前就有，讀取後只改了驗證 | B 被列為「報告之後才發生」 | `walk_seq>R` 是新增；`walk_seq≤R<content_seq` 是「報告後改過」 |
| M3（F5） | A 當時失敗，事後改成通過，又有後續 B | 「當時」只能讀到改過的值 | 來源改過就不寫當時的狀態，只寫之後 |
| M4（F6） | 最後一筆沒驗證，又留了待辦 | 只說「還沒接完」 | 兩面都寫：「還沒接完，沒有驗證」 |
| M5 | 期間選「年」或「自訂」 | 表裡沒有這兩種 | 上限改由天數決定 |
| M6（F7） | 同一來源放進兩個區塊 | 現在的存檔會收下；警告不會讓它變正確 | v5 拒絕存檔（理由見下） |
| M7（F8） | 舊報告有來源已作廢，複製時直接刪掉清單 | 留下「見來源清單」卻沒有清單，原因也不見 | 改寫成「已作廢 1」 |
| M8（F9、F20） | 後續很長而且只讀一部分，最後一筆是失敗 | 說「完成」 | 沒讀完就是「無法確認現況」；連結數和接到的筆數都要檢查 |
| M9（F10） | A 留待辦，B 接續 A | 待辦被列為「沒看到有人處理」 | 有後續的不列，在該件寫「較早的記錄上還有 1 項待辦沒關」 |
| M10 | 同一份報告隔天再複製 | 內容不同卻看不出來 | 尾行寫現況讀取時間 |
| M11 | 報告開著時補驗證或關掉待辦 | 畫面仍是舊狀態。起點就有，只有讀碼確認；新版影響變大 | 相關操作一起讓 `reportPresentation` 查詢失效 |
| M12（F18） | 1,000 筆來源大多不在區塊 | 回答約 200 KB | 清單設上限，其餘給筆數；現在約 20–26 KB |
| M13（F17） | 5 件都完成，Agent 把最重要的寫在最前 | 依時間排序，最重要的被擠出最上面 | 未完成的由新到舊，其餘照 Agent 的順序 |

**M6 為什麼選拒絕**：

- 報告存檔後不能改，所以警告等於永久留下錯的分割。
- 程式自動歸位會改掉 Agent 寫的引用依據。
- 拒絕有前例：`report_summary_sources_incomplete` 也是什麼都不存，請求仍開著可以重送。

### L

1. 一件工作超過 100 筆來源，要拆成兩個區塊（F15 通過）。
2. 標題含換行或 `|` 會弄壞表格（F13，已處理）。
3. 沒有來源的區塊會印出空的「來源 Sessions: 」（F19，**起點就有**）。
4. 隱藏與置頂沒有規定：置頂不改工作順序；隱藏 `highlights` 只是不顯示，來源仍算有歸屬。
5. 進行中且沒有接到任何來源的 Session，不在請求來源裡，所以報告看不到。維持現狀。
6. 舊報告剛好自稱 v5 且符合全部條件時，會用新版面。基準和 git 歷史裡沒有 v5。
7. 英文週報在 390×844 的最上面是 1.17 頁，超過一頁；中文是 0.99 頁。
8. 數字檢查只放在指南，不做成功能。
9. `worklog-report-writing/SKILL.md` 與契約 v4 都要求把來源涵蓋範圍集中寫在一個風險區塊，和新結構衝突，要一起改。

## 給實作者的最終規格

### 式子

```
R        = 請求的 read_revision（匯入後可能是 NULL）
可見(s)  = s 的專案追蹤中 ∧（報告沒指定專案 ∨ 同一專案）
接(W)    = 從 W 沿有效的 continues 往下；只走可見的；不進別的區塊的來源
           作廢的紀錄照走但不顯示，不會中斷後面的接續
all(W)   = 接(W) 中未作廢者
last(W)  = all(W) 中 (completed_at, walk_seq) 最大
next(s)  = s 的所有後續（可跨區塊）中比 s 新的最新一筆；沒有就是空
left(W)  = { s ∈ all(W) − last : v(s) ∈ {failed, in_progress} ∧ next(s) 為空 }

區塊來源 ∪ 其他 = 請求的全部來源，每筆恰好一次
其他 = 逐行 + 各專案剩餘筆數 + 作廢筆數 + 讀不到的筆數

何時(s)  = R 為空 → 不明
           walk_seq > R → 報告之後新增
           walk_seq ≤ R < content_seq → 報告之後改過
           否則 → 報告時就有，只是不在期間內
新版面   = promptVersion = "report-synthesis-v5"
           ∧ themes、verification、comparison、nextSteps 都是空的
           ∧ 每個 highlights 區塊至少一筆來源 ∧ 沒有共用來源
```

### 狀態（由上往下，先符合先用）

| 條件 | 文字 |
| --- | --- |
| all(W) 是空的 | 無法確認現況 |
| v(last)=in_progress | 還在進行 |
| v(last)=failed | 卡在驗證失敗 |
| left(W) 非空 | 最後一筆＜狀態＞；有 n 筆沒通過的，沒看到後續 |
| last 有未關的待辦 | 還沒接完（加「有沒驗到的」或「沒有驗證」） |
| 後續沒讀完 | 無法確認現況 |
| 其餘 | 完成（加「有沒驗到的」或「沒有驗證」） |

- v 只用 `SESSION_VERIFICATION_SQL`，連結是否有效只用 `LIVE_LINK_SQL`。
- 後續沒讀完時，任何狀態後面都附「後續連結太多，沒有讀完」。

### 篇幅

| 天數 | 最上面（完成／未完成／決定） |
| --- | --- |
| ≤1 天且 ≤3 件 | 不要這一頁 |
| ≤1 天 | 2／5／2 |
| ≤7 天 | 3／5／3 |
| 更長 | 5／5／5 |

- 段落最多 12 個；超過 31 天依專案分組。
- 逐行上限：其他 50、每件後續 20、沒人處理的待辦 50，超過寫筆數。
- 往下多讀的上限 2,000（`LATER_LINK_METER`）。
- 段落門檻 θ（日 1、週 2、月 3、更長 5，未完成一定寫）只放在指南，不在存檔時檢查。

### 盤點與逐入口處置

| 入口 | 現在 | 要改 | 舊報告會變嗎 |
| --- | --- | --- | --- |
| 建立請求 | 凍結全部來源 | 不改 | 不會 |
| 報告脈絡（MCP） | 分頁給來源預覽 | 預覽加 `continuation: n`，只給有連結的；計入頁面大小 | 不會 |
| 存檔（MCP、REST） | 檢查來源屬於請求、上層清單完整 | v5 加 `report_summary_blocks_invalid`，`problems` 給 0 起算的區塊位置或欄位名 | 不會，其他版本不檢查 |
| 呈現讀取、更新 | 回整理版與來源變動 | v5 才多回 `works`；不放在 `base`，作廢影響也用它 | 不會 |
| 覆寫（改字、隱藏、置頂）與版本 | 覆寫另存，整理有歷史版本 | 不改 | 不會 |
| REST 匯出整理版 | Markdown 或 JSON | 加 `sources=count\|list`，預設 `list` | 不會，位元組相同 |
| 網頁複製與下載 Markdown | 帶編號 | 用 `count`；加勾選「附上來源編號，給 Agent 接著查」 | 只有複製結果變 |
| 基本報告複製 | 尾端一行編號 | 網頁同樣用 `count` | 只有複製結果變 |
| MCP `work_export_report` | 基本報告，帶編號 | 固定 `list` | 不會 |
| CLI | 沒有匯出報告的指令 | 不改 | — |
| 專案匯出匯入 | 原樣保存 | 不改；R 變空，顯示「無法確認哪些是報告之後才發生的」 | 不會 |
| 畫面 | `Synthesis{Card,Presentation,Block}.vue` | v5 走新元件，其餘走原路 | 不會 |

### 和定案畫面 #report 的對照

| 定案 | 新版 |
| --- | --- |
| 期間小字、大標、說明行 | 不變 |
| 整理版／原始版、複製、匯出 | 不變 |
| 摘要一段 | 一句話結論＋「做了什麼｜停在哪」＋決定＋報告之後 |
| 各區塊、「調整」選單、「來源工作」收合 | 每件一段；選單與收合沿用 |
| 數字、驗證結果、每天的工作量、各專案 | 不變 |
| 歷史版本、調整紀錄、重新整理 | 不變 |
| 欄寬 640、標題 32（窄 24）、內文 16/1.8 | 不變 |

### 提交切法

1. core：型別、`workReportProblems`、`isWorkReport`、`continuationKeys`。
2. storage：`readReportWorks`，呈現的讀取、更新、匯出加 `works`。
3. 匯出：`sources` 參數、新版 Markdown、中英文字表、修掉空來源行。
4. 存檔拒絕、收據形狀、契約 v5、接續鍵、新指南、寫作 skill。
5. 網頁：新版面、查詢失效、複製對話框、翻譯。
6. 文件、e2e、bench 基準案。

1、2、3、5、6 應可單獨建置。4 之前不會產生 v5 報告，所以中間狀態不影響使用者。這是依相依關係推論的，沒有逐一建置。

### 必測反例

F1–F21 全部移植。另外要補：網頁在「補驗證、關待辦、改連結、作廢、暫停專案」後，報告會更新。

### 錯版清單（四批隨機資料合計，每 1,000 組抓到的組數）

| 錯版 | 抓到 | 錯版 | 抓到 |
| --- | --- | --- | --- |
| 照到達順序選最後一筆 | 610 | 有缺口當成通過 | 231 |
| 待辦看整件 | 584 | 只看最後一筆（原規格） | 220 |
| 有接續仍列沒人處理 | 446 | 作廢照算 | 162 |
| 走進別的區塊 | 379 | 來源改過仍寫當時狀態 | 84 |
| 只看連結數判斷讀完 | 319 | R 不明當成沒變 | 61 |
| related 也算 | 316 | 後續在別的區塊時說沒看到 | 53 |
| 不限專案 | 292 | 漏掉作廢筆數 | 45 |
| 沒讀完仍說完成 | 241 | 用 content_seq 判新增（原規格） | 41 |
| 不查是否追蹤中 | 25 | 其他只列前 3 筆 | 24 |
| 作廢擋住後面的接續 | 2 | | |

最後一項在隨機資料中很少出現，四批裡有三批沒抓到。我另外把它放進 F11 跑過：F11 失敗，還原後 21 個全過。移植時一定要保留 F11。

### 要改的既有測試

- **storage**：`report-presentation-sources`、`report-presentation`、`report-markdown-language`、`report-export-filter`、`report-custom`、`report-source-context`、`report-source-consistency`、`secret-redaction-pipeline`、`report-agent-view`。
- **server**：`report-presentation`、`report-summary-sources`、`rest-strict-input`。
- **mcp**：`request-receipt-bound`、`server`、`write-receipt-bounds/requests.ts`、`agent-reading-budget`。
- **web 與 e2e**：`report-block-review`、`reports-store`、`api/domains`；`report-presentation.spec`、`report-article.spec`、`work-intelligence.spec`。

舊報告的期望值不應改。如果有一個必須改，先當成回歸處理。

### 讀取成本

單位依序是 executions／rows／bytes／vmSteps／毫秒。

| 庫 | 來源 | 現在 | 多讀 |
| --- | --- | --- | --- |
| 1,000 | 48 | 8／52／11,265／1,646／1.12 | 5／253／26,772／13,060／1.88 |
| 1,000 | 192 | 8／196／39,659／6,111／1.58 | 5／572／63,720／29,665／3.35 |
| 1,000 | 744 | 8／748／140,123／23,223／2.91 | 5／1,772／204,127／93,122／7.92 |
| 1,000 | 1,000 | 8／1,004／186,715／31,159／3.76 | 5／2,181／254,477／114,979／8.45 |
| 20,000 | 48 | 沒列出 | 5／235／25,230／12,162／1.51 |
| 20,000 | 192 | 沒列出 | 5／554／62,466／28,767／2.91 |
| 20,000 | 744 | 沒列出 | 5／1,755／204,049／92,257／7.97 |

- 成本跟著報告的來源數走，不跟庫大小走；沒有無上限的掃描。
- 量完之後又改過沒讀完的判斷（F20），只動記憶體裡的計算，沒有重量。
- 最壞情況：一筆底下接 3,000 筆，24 筆來源時多 11.0 毫秒，並回報沒讀完。
- 接續鍵：1 次執行，1,000 筆來源約 1.67 毫秒。

**會超的登記值（沒有改）**：

- `getReportPresentation (version and source gate)`，只在 v5 報告時。
- `exportReportPresentation (snapshot and Markdown)`，只在 v5 報告時。
- 報告 Agent 脈絡的三項：`report Agent context budget`、later page、fixed-source page。
- 等價比對的 `body-differences.json` 與 `coverage.mjs`。

閱讀預算 36,900：指南屬於按需讀取，不計入固定閱讀。新指南 6,586 字元，舊的 8,057。這是讀碼判斷，沒有跑 `agent-reading-budget`。

### 最上面的高度（不含 App 外框）

| 樣張 | 1440×900 | 390×844 |
| --- | --- | --- |
| 日（2 件） | 0.15 頁 | 0.15 頁 |
| 日（4 件） | 0.49 | 0.63 |
| 週（中文） | 0.79 | 0.99 |
| 週（英文） | 0.84 | **1.17** |
| 月（150 筆）、季（460 筆） | 0.81 | 0.88 |

### 複製長度（字元）

| | 只留總數 | 附編號 |
| --- | --- | --- |
| 新版中文 | 1,786 | 3,787 |
| 舊版中文 | 1,037 | 5,630 |
| 新版英文 | 4,239 | 6,317 |
| 舊版英文 | 2,377 | 7,081 |

新版只留總數時比舊版長，因為它逐筆列出「其他」與現況；和現在實際複製出去的 5,630 相比，短了三分之二。

## 寫作指南全文（取代 synthesis.md）

~~~~markdown
# Report synthesis and writing

Read this guide with the core [Work Intelligence skill](../SKILL.md) when the user asks to organize or refine a Work Intelligence report, or when you write or revise Session summaries or reports. The report synthesis contract in the `work_get_report_context` and `work_save_report_summary` operation contracts applies as well.

## Report writing and source pages

When generating or revising Session summaries or reports, read `work-intelligence://agent/worklog-report-writing/SKILL.md`, then only the guide for the output language. Skip these writing resources for retrieval, metadata backfill, and Knowledge maintenance.

MCP report reads give an Agent preview in a 24,000-character answer (`maxCharacters`: 12,000–60,000 for `work_get_report`, at most 24,000 for the context). Read projection omission counts and full source Sessions before relying on previews. Only `work_get_report` has `view: full`, without this budget. A synthesis request saves all eligible source IDs at creation; `work_get_report_context` pages that fixed set by cursor, rather than the current period's latest 200 records: each page holds whole Sessions with their own evidence, and the first page (no cursor) also carries the report block and coverage. Pass `completeness.nextCursor`, in any state, as `cursor` and read again until there is none. Coverage distinguishes saved, currently eligible, unavailable and current-period counts. Budget omissions (`projection.budgetOmitted`) are separate from paging: they count block entries, and the evidence of a Session too heavy for one answer, that a page left out.

## Synthesize a report

When the user asks to organize or refine a Work Intelligence report, handle the pending request end-to-end without exposing internal tool names or request IDs:

1. Find the newest applicable pending report-synthesis request. If there is none, create one yourself for the period and scope the user asked for (default: this week, all tracked projects) — the user does not need to open the Web UI first.
2. Obtain that request's bounded deterministic context. If the request timed out or was interrupted, use the supported retry operation before getting fresh context. Do not retry a still-processing request or work from a stale context. The period report block (totals, comparison, projects, risks, decisions, trends) comes only with the first Session page; later pages carry their Sessions and evidence, so keep the block while paging, or read the first page again after a restart.
3. Read source Sessions directly and synthesize across the entire requested period; do not create weekly reports from daily summaries or annual reports from monthly summaries. Use the period's correct grain from the list below.
4. Write the report as works (below). The product computes state, open items, what came after and the other sources from the records, so leave them out of your text.
5. Keep `passed`, `failed`, `in_progress`, `not_run`, and historical `not_supplied` distinct. Do not estimate metrics, infer commits from changed files, or claim complete coverage when context is truncated. Every number you write must be in a source that block cites. State `資料不足` where sources do not support a conclusion.
6. Every block cites its `sourceSessionIds`; the top-level list includes every Session any block cites. If saving returns `report_summary_sources_incomplete`, nothing was saved and the request is still open: `incompleteBlocks` lists the 0-based block indexes by section and `missingSessionCounts`, in the same order, how many cited Sessions each lacks. Add the ids those blocks cite that the top-level `sourceSessionIds` lacks (or remove them from the block) and resend with the same request. `report_summary_blocks_invalid` is the same kind of refusal: `problems` names the block index or section to fix. Validate source IDs against the request context before saving. Preserve prior report versions as the product contract requires; do not delete them as part of synthesis.

## Report synthesis by period

A report is a period-specific synthesis of source Sessions, events, evidence, and saved metadata. Do not build a weekly report by summarizing daily reports, or a yearly report by summarizing monthly reports, when source Sessions are available.

Report periods are calendar dates in the server's local time zone; the report context states it as `timezone`, so describe the period in that zone. Always read the bounded deterministic report context and its source Sessions directly. Re-cluster related work across the whole requested period, deduplicate repeated facts, and cite `sourceSessionIds` on every material report block. If context is truncated, do not imply that the report covers unseen Sessions. Do not invent metrics or aggregate counts; use only deterministic values or exact source evidence.

A work is what a person would call one job: a task on a day, a feature or workstream in a week, a milestone in a month, an initiative in a quarter, a major contribution in a year.

## Write the report as works

- `title`: the period in words, and the project when the report has one. `executiveSummary`: one or two sentences, outcome first, without counts.
- `highlights`: one block per work, the most important first, at most 12. `title` names the work, never its state. `detail` is at most two sentences: what is possible or different now, then why it was done this way. Say what had not worked only as of writing ("when this was written, …"): the state beside your text is live and may have moved on.
- A Session belongs to at most one block. Give a work a block when it has at least 1 (day), 2 (week), 3 (month) or 5 (longer) Sessions, or when it is unfinished. Leave small finished ones out: the product lists every Session you did not place, one line each. `continuation` in the context is the same number for Sessions linked as continuing each other: a hint, not a rule. A work of more than 100 Sessions takes two blocks.
- `decisions`: one block per decision, the most important first. `title` is the decision in one sentence; `detail` is the reason the record gives, or that it gives none.
- `risks`: only what the records leave uncertain, sources you could not read included. A failed or missing verification is not a risk block: the product shows it.
- `themes`, `verification`, `comparison`, `nextSteps`: `[]`. `promptVersion`: `report-synthesis-v5`.

Keep every limitation and citation that affects a conclusion; never drop key evidence to shorten the text. An MCP preview never replaces reading the full source.
~~~~

## 一週資料：新舊指南對照

合成資料：3 個專案、期間內 27 筆，報告後再加 2 筆並作廢 1 筆。四份都是複製出去的樣子（只留總數）。**新舊兩份文字都是我寫的**，不是另外找 Agent 照指南產生。

### 中文，新指南

~~~~markdown
# 9 月 7 日至 9 月 13 日

2026-09-07 — 2026-09-13 · 日期依 UTC

潮位表的時間修正了，也能匯出成 CSV。寫這份報告時，搜尋索引的重建和離線草稿的衝突比較還沒通過驗證。

| 做了什麼 | 停在哪 |
| --- | --- |
| 離線路線 | 當時：通過，有沒驗到的 → 之後「離線路線的續傳」：還在進行 |
| 海拔剖面圖 | 最後一筆通過；有 1 筆沒通過的，沒看到後續 |
| 搜尋索引 | 卡在驗證失敗 |
| 潮位表匯出成 CSV | 還沒接完，有沒驗到的 |
| 潮位表的時間修正 | 完成 |
| 離線草稿 | 當時：驗證失敗 → 之後「離線草稿：衝突比較修好了」：完成 |
| 匯入舊筆記 | 完成 |

另有 1 件，見下面。

**這期間的決定**

- 時間一律先換成 UTC 再算
- 草稿衝突時讓使用者選，不自動合併
- 搜尋索引分批重建
- 另有 1 件，見下面。

**報告之後才發生的**

- 離線路線的續傳（還在進行）
- 離線草稿：衝突比較修好了（通過）

---

## 離線路線 · 還在進行

路線可以先下載，沒有訊號時照樣看得到。

同一件工作較早的記錄上還有 1 項待辦沒關。

最後停在：`map/offline.ts`

## 海拔剖面圖 · 最後一筆通過；有 1 筆沒通過的，沒看到後續

剖面圖改用取樣畫出來。逐點畫的版本沒有通過驗證。

最後停在：`map/profile.ts`、`map/sample.ts`

## 搜尋索引 · 卡在驗證失敗

搜尋已經改用新的索引，但重建變慢，先退回一半，再改成分批重建。

- 搜尋索引分批重建：一次重建會讓搜尋停住。

還沒做的：找出第二批為什麼卡住

最後停在：`search-batches`、`app/search/rebuild.ts`、`app/search/index.ts`、`app/search/queue.ts` 等 4 個檔案

## 潮位表匯出成 CSV · 還沒接完，有沒驗到的

潮位表可以存成 CSV，第一列寫單位。

沒驗到的：沒有在 Windows 的試算表開過

還沒做的：在 Windows 的試算表打開一次匯出檔

最後停在：`src/export/csv.ts`

## 潮位表的時間修正 · 完成

潮位表不再差一小時，跨日換日的地點也算對了。原因是用本機時間加減小時，遇到換日就錯。

- 時間一律先換成 UTC 再算：跨日換日時，本機時間會重複或跳過一小時。

## 離線草稿 · 完成

草稿會先存在本機，沒有網路也不會遺失。兩邊都改過時並排給使用者比較，因為自動合併會悄悄蓋掉其中一邊。

- 草稿衝突時讓使用者選，不自動合併：自動合併會蓋掉其中一邊，而且看不出來。

同一件工作較早的記錄上還有 1 項待辦沒關。

## 匯入舊筆記 · 完成

舊筆記可以匯入，原本的標籤會留著。

## 地圖磚快取 · 完成

看過的地圖磚存在本機，滿了就先刪最久沒看的。

## 跨工作的決定

- 快取和草稿都放在本機資料夾：兩個專案都要能離線使用，不另外架服務。

## 不確定的事

- 海拔剖面圖失敗的原因：記錄沒有寫逐點畫為什麼失敗，只知道改用取樣後通過。

## 其他

- 附件預覽的大小（紙船筆記、沒有驗證、1 項待辦沒關）
- 更新地圖授權文字（山徑地圖、通過）
- 準備 GPX 匯入的測試資料（山徑地圖、沒有驗證）
- 整理指令說明（潮汐命令列、沒有驗證）
- 修正設定頁的錯字（紙船筆記、通過）
- 調整深色主題的對比（紙船筆記、通過，有沒驗到的）
- 放大縮放按鈕（山徑地圖、通過）
- 更新相依套件（潮汐命令列、通過）
- 潮位表加上月相欄（潮汐命令列、通過）
- 另有 1 筆已作廢，不列。

## 當時留下、之後沒看到有人處理的

只看工作記錄判斷；沒記錄的不會出現在這裡。

- 用一張很長的圖試預覽（附件預覽的大小）

---

根據 27 筆工作記錄 · 報告版本: 90dcea3f-ebfd-42ba-bfbd-244bf134a0d2 · 呈現修訂: 0 · 現況讀取於 2026-09-16 03:00

來源的變動：已作廢 1
~~~~

### 中文，舊指南

~~~~markdown
# 2026-09-07 至 2026-09-13 週報（所有追蹤中的專案）

2026-09-07 — 2026-09-13 · 日期依 UTC

報告版本: d3b9fd67-5ea9-4540-90d1-17815d617ae3 · 呈現修訂: 0 · 根據 27 筆工作記錄

本週涵蓋 3 個專案、27 筆工作。潮汐命令列完成潮位時間修正與 CSV 匯出；紙船筆記完成離線草稿的本機儲存與舊筆記匯入，搜尋索引重建與草稿衝突比較驗證失敗；山徑地圖完成地圖磚快取與離線路線下載。

有來源在報告開始後有過變動、已作廢或無法確認：已作廢 1

## 工作主題

### 潮位計算與匯出

修正時區造成的一小時誤差，並提供 CSV 匯出。

### 離線與搜尋

草稿先存本機；搜尋索引改版後重建變慢，改為分批。

### 地圖離線能力

地圖磚快取、離線路線與海拔剖面圖。

## 主要成果

### 潮位表時間修正

潮位改以帶時區的時間計算，跨日換日通過驗證。

### CSV 匯出

可匯出潮位表並附單位列。

### 舊筆記匯入

支援匯入舊筆記並保留標籤。

### 地圖磚快取

快取於本機並設有上限。

### 離線路線

可下載路線供離線使用。

### 其他改善

月相欄、相依套件、指令說明、深色對比、錯字、縮放按鈕、公里單位與授權文字。

## Verification

### 通過

潮位跨日換日、月相欄、匯入、快取、取樣剖面圖等通過。

### 部分通過

CSV 未在 Windows 試算表開啟；離線路線未測斷線；深色主題未看列印。

### 失敗

草稿衝突比較、索引分批重建、海拔剖面圖初版。

### 未執行或未提供

潮位原因調查、附件預覽、GPX 測試資料未執行；指令說明未提供。

## 風險與限制

### 索引重建

分批重建仍失敗，第二批卡住的原因未知。

### 來源涵蓋範圍

請求保存 27 筆，可用 27 筆，全部讀過。

## 決策

### 時間一律換成 UTC

跨日換日時本機時間會重複或跳過一小時。

### 草稿衝突不自動合併

自動合併會蓋掉其中一邊。

### 索引分批重建

一次重建會讓搜尋停住。

### 快取與草稿放本機資料夾

兩個專案都要能離線使用。

## 狀態／未結項

### 未結項

Windows 試算表開啟匯出檔；離線路線續傳；附件預覽長圖；索引第二批卡住的原因。
~~~~

### 英文，新指南

~~~~markdown
# September 7 to September 13

2026-09-07 — 2026-09-13 · Days of UTC

The tide table shows the right times and can be exported as CSV. When this was written, the search index rebuild and the draft conflict compare had not passed verification.

| What was done | Where it stands |
| --- | --- |
| Offline routes | Then: passed with gaps → since “Resume for offline routes”: In progress |
| Elevation profile | The last record passed; 1 failed or unfinished record(s) have no recorded follow-up |
| Search index | Stuck on a failed verification |
| Tide table export | Not finished, with gaps |
| Tide table times | Done |
| Offline drafts | Then: failed verification → since “Offline drafts: conflict compare fixed”: Done |
| Import of old notes | Done |

1 more below.

**Decisions**

- Convert every time to UTC before computing
- Let the person choose on a draft conflict; no automatic merge
- Rebuild the search index in batches
- 1 more below.

**Happened after this report**

- Resume for offline routes (in progress)
- Offline drafts: conflict compare fixed (passed)

---

## Offline routes · In progress

A route can be downloaded ahead and read without a signal.

Earlier records of this work still have 1 open item(s).

Last touched: `map/offline.ts`

## Elevation profile · The last record passed; 1 failed or unfinished record(s) have no recorded follow-up

The profile is now drawn from samples. The version that drew every point failed verification.

Last touched: `map/profile.ts`, `map/sample.ts`

## Search index · Stuck on a failed verification

Search runs on the new index, but rebuilding got slow; half was reverted and the rebuild now runs in batches.

- Rebuild the search index in batches: Rebuilding at once stops search.

Still to do: Find why the second batch stalls

Last touched: `search-batches`, `app/search/rebuild.ts`, `app/search/index.ts`, `app/search/queue.ts` of 4 files

## Tide table export · Not finished, with gaps

The tide table can be saved as CSV, with the units in the first row.

Not checked: Not opened in a spreadsheet on Windows

Still to do: Open the exported file once in a spreadsheet on Windows

Last touched: `src/export/csv.ts`

## Tide table times · Done

The tide table is no longer an hour off, and places across the date line are right too. It added hours to local time, which breaks when the day changes.

- Convert every time to UTC before computing: Local time repeats or skips an hour when the day changes.

## Offline drafts · Done

Drafts are saved locally first, so nothing is lost without a network. When both sides changed, the person compares them side by side, because a merge would silently drop one side.

- Let the person choose on a draft conflict; no automatic merge: A merge would drop one side without showing it.

Earlier records of this work still have 1 open item(s).

## Import of old notes · Done

Old notes can be imported and keep their tags.

## Map tile cache · Done

Tiles already seen are kept locally; when the cache is full, the least recently seen go first.

## Decisions across works

- Keep the cache and the drafts in a local folder: Both projects must work offline; no extra service.

## Uncertain

- Why the elevation profile failed: The records do not say why drawing every point failed, only that sampling passed.

## Other work

- Size of attachment previews (Paper Boat Notes, was not verified, 1 open item(s))
- Update the map licence text (Trail Map, passed)
- Prepare test data for GPX import (Trail Map, was not verified)
- Tidy the command help (Tide CLI, was not verified)
- Fix typos on the settings page (Paper Boat Notes, passed)
- Adjust dark theme contrast (Paper Boat Notes, passed with gaps)
- Enlarge the zoom buttons (Trail Map, passed)
- Update dependencies (Tide CLI, passed)
- Add a moon phase column to the tide table (Tide CLI, passed)
- 1 voided record(s) not listed.

## Left open, with no later record of it

Judged from work records only; anything not recorded is not here.

- Try the preview with a very tall image (Size of attachment previews)

---

Based on 27 work records · Report version: c6c5c3c0-0e27-4a60-be0f-aee862c5045c · Presentation revision: 0 · state read 2026-09-16 03:00

Source changes: voided 1
~~~~

### 英文，舊指南

~~~~markdown
# Weekly report, 2026-09-07 to 2026-09-13 \(all tracked projects\)

2026-09-07 — 2026-09-13 · Days of UTC

Report version: 21fe87c1-b302-42c2-854b-069c968c17ac · Presentation revision: 0 · Based on 27 work records

This week covers 3 projects and 27 Sessions. Tide CLI fixed tide times and added CSV export. Paper Boat Notes delivered local draft storage and import of old notes; the search index rebuild and draft conflict compare failed verification. Trail Map delivered tile caching and offline route downloads.

Some sources changed after the report was started, are voided or cannot be checked: voided 1

## Work themes

### Tide computation and export

Fixed the one-hour error caused by time zones and added CSV export.

### Offline and search

Drafts are stored locally; the index rebuild became slow and moved to batches.

### Offline maps

Tile cache, offline routes and the elevation profile.

## Key outcomes

### Tide times fixed

Tides use zoned times; date line cases pass.

### CSV export

The tide table exports with a unit row.

### Import of old notes

Old notes import with their tags.

### Tile cache

Tiles are cached locally with a cap.

### Offline routes

Routes can be downloaded for offline use.

### Other improvements

Moon phase, dependencies, command help, dark contrast, typos, zoom buttons, kilometres and licence text.

## Verification

### Passed

Date line tides, moon phase, import, cache and the sampled profile.

### Partial

CSV not opened on Windows; offline routes not tested with a cut-off; print output not checked.

### Failed

Draft conflict compare, batched index rebuild, first elevation profile.

### Not run or not supplied

Tide investigation, attachment preview and GPX data not run; command help not supplied.

## Risks and limits

### Index rebuild

The batched rebuild still fails; why the second batch stalls is unknown.

### Source coverage

27 saved, 27 available, all read.

## Decisions

### Times are converted to UTC

Local time repeats or skips an hour across the date line.

### No automatic merge of drafts

A merge would drop one side.

### Batched index rebuild

Rebuilding at once stops search.

### Cache and drafts in a local folder

Both projects must work offline.

## Status / open items

### Open items

Open the export on Windows; resume offline routes; tall image preview; cause of the stalled batch.
~~~~

## 原型的關鍵差異

以下照抄 `proto/report-works.ts` 決定正確性的段落；完整 232 行與 Markdown 產生器在附件。

**分割檢查與版面判斷**

```ts
export function partitionProblems(blocks: ReadonlyArray<{ sourceSessionIds: readonly string[] }>): PartitionProblem[] {
  const owner = new Map<string, number>();
  return blocks.flatMap((block, blockIndex): PartitionProblem[] => {
    if (block.sourceSessionIds.length === 0) return [{ blockIndex, code: "no_source" }];
    let shared = false;
    for (const id of block.sourceSessionIds) {
      if (!owner.has(id)) owner.set(id, blockIndex);
      else if (owner.get(id) !== blockIndex) shared = true;
    }
    return shared ? [{ blockIndex, code: "shared_source" }] : [];
  });
}
export function workReportProblems(summary: WorkReportFields): WorkReportProblem[] {
  return [
    ...EMPTY_SECTIONS.flatMap((section): WorkReportProblem[] => (summary[section].length > 0 ? [{ code: "section_not_empty", section }] : [])),
    ...partitionProblems(summary.highlights),
  ];
}
export function isWorkReport(summary: Pick<ReportSummary, "promptVersion"> & WorkReportFields): boolean {
  return summary.promptVersion === WORK_REPORT_PROMPT_VERSION && workReportProblems(summary).length === 0;
}
```

**往下讀**

```ts
const REACHED = `WITH RECURSIVE down(id) AS (
    SELECT value FROM json_each(?1)
    UNION
    SELECT l.session_id FROM down CROSS JOIN ${throughIndex("idx_session_links_to_walk", "l")}
      ON l.related_session_id = down.id AND l.relation = 'continues' AND ${LIVE_LINK_SQL("l")}
      CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = l.session_id
    WHERE ${TRACKED_PROJECT_SQL("s")} AND (?2 IS NULL OR s.project_id = ?2)
    LIMIT ?3
  )`;
const EDGES_SQL = `${REACHED}
  SELECT l.related_session_id AS parent, l.session_id AS child
  FROM down CROSS JOIN ${throughIndex("idx_session_links_to_walk", "l")}
    ON l.related_session_id = down.id AND l.relation = 'continues' AND ${LIVE_LINK_SQL("l")}
    CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = l.session_id
  WHERE ${TRACKED_PROJECT_SQL("s")} AND (?2 IS NULL OR s.project_id = ?2) LIMIT ?3`;

const meter = (options.meter ?? LATER_LINK_METER) + seeds.length;
const seeded = new Set(seeds);
const laterRead = edges.length <= meter && new Set(edges.flatMap(({ child }) => (seeded.has(child) ? [] : child))).size <= meter - seeds.length;
```

**何時、後續與狀態**

```ts
const newer = (a: NodeRow, b: NodeRow) => a.completed_at === b.completed_at ? a.walk_seq > b.walk_seq : a.completed_at > b.completed_at;
const whenOf = (row: NodeRow): LaterRecord["when"] => R === null ? "unknown" : row.walk_seq > R ? "new" : row.content_seq > R ? "changed" : "before";
// 往下走時不進別的區塊
if (seen.has(child) || (block !== undefined && (blockOf.get(child) ?? block) !== block)) continue;
// 由新到舊反向走，每條連結只走一次
for (const row of [...nodes.values()].filter((row) => !row.voided).sort((a, b) => (newer(a, b) ? -1 : 1))) {
  if (latest.has(row.id)) continue;
  latest.set(row.id, row);
  for (const queue = [row.id]; queue.length > 0;)
    for (const parent of parents.get(queue.pop()!) ?? []) if (!latest.has(parent)) { latest.set(parent, row); queue.push(parent); }
}
const nextOf = (row: NodeRow) => { const next = latest.get(row.id)!; return next === row ? undefined : next; };
const left = all.filter((row) => row !== last && UNFINISHED.has(row.status) && !nextOf(row));
const state: WorkState =
  last.status === "in_progress" ? "in_progress"
  : last.status === "failed" ? "failed"
  : left.length > 0 ? "failure_left"
  : openItems.length > 0 ? "open"
  : !laterRead ? "unknown" : "done";
```

## 四問

- **根因**：原規格把「最後一筆的狀態」當成「整件工作的狀態」，又把「內容變過」當成「後來才有」。最終規格分開 `last`、`left`、`next`，以及 `walk_seq`、`content_seq`。
- **同類**：H1、M8、M9 都是沒看到卻說成結論；H2、M1 都是往下走時沒有邊界。各用一條規則處理。
- **公式**：來源守恆、版面判斷、何時、狀態都是上面的式子，沒有例外清單。
- **有沒有動測試**：沒有改任何既有測試。改過兩次自己的測試期望：
  - F15 因為加了行數上限，改成把剩餘筆數計入。
  - 隨機測試不再要求每一批都抓到全部錯版，改看合計，並由 F11 定向補足。

## 同類

```
git grep -nE "report_syntheses|report_presentations|highlights|executiveSummary|sourceIdLines|SELECT \*" -- packages apps
git grep -nE "content_seq *>|read_revision" -- packages/storage/src
git grep -n "exportReportPresentation" -- apps packages
git grep -nE "reportPresentation|sessions\.detail" -- apps/web/src
git grep -nE "source coverage|promptVersion" -- packages apps
```

- 報告欄位的讀者除了上表入口，還有專案匯出匯入、專案刪除、資料庫遮蔽、作廢影響、歷史版本與欄位登記。資料形狀不變，所以不用改。
- `queryKeys.reportPresentation` 只有自己的 store 在用。審查請求、待辦、匯入、專案、決策這幾處會讓工作詳情失效，但都沒有一起讓它失效（M11）。

## 主張分級

| 主張 | 等級 |
| --- | --- |
| 來源不漏不重、狀態正確（1,000 組、4,762 筆來源） | 實測，對照獨立寫的真值 |
| 21 個反例 | 實測 |
| 舊報告帶編號版逐位元組相同；不帶編號版沒有編號 | 實測 1,000 份 × 2 語言 |
| 沒讀完時不會說完成（截斷 566 組） | 實測 |
| 讀取成本、最上面高度 | 實測；高度不含 App 外框 |
| 基本報告的網頁複製改用總數 | 設計，沒有做原型 |
| 查詢失效缺口、固定閱讀不受影響 | 讀碼 |
| 各提交可單獨建置 | 推論 |
| 新指南會讓 Agent 寫得更好 | **未證實** |

## 反例嘗試

想推翻最終規格但沒成功的：

- 連結繞成圈（F14）、中間那筆作廢（F11）、報告後移除連結（F16）。
- 後續落在別的區塊（F12）、整件都作廢、沒有任何區塊、只有一筆、120 筆拆兩塊（F15）。
- 5,000 個版面判斷案例，含自稱 v5 但結構不對的報告。

成功打破過原型、已修好的：

- 有後續的待辦被說成沒人處理。
- 後續在別的區塊時說沒看到。
- 來源多時誤判長鏈已讀完（F20）。
- 最重要的完成項被擠出最上面；回答大小沒有上限。
- 求後續是平方級計算。
- 英文樣張用了全形括號、「since」後少空格。最後才修，修後重跑 F1–F21 與週報都通過；隨機測試不經過這段程式，沒有重跑。

## 與前例的差異

- 狀態報告常見做法是產生後不再變動。這裡文字凍結、狀態即時，所以必須寫「當時 → 之後」和讀取時間。
- 恢復工作的研究支持自動線索，這裡用最後改的檔案、分支和待辦文字，並只取前 3 個檔。
- 自動 release notes 用總括類收下沒分到的項目。這裡的「其他」多保證一件事：總數一定對得上。

## 前例搜尋紀錄

一般網路搜尋 3 次，查詢不含專案名稱或使用者資訊：

1. 快照與即時狀態：[ServiceNow 專案狀態報告](https://www.servicenow.com/docs/r/s8BPDWDEVTaN0SLuos4GTg/1EbO_5jbF6kUblFSUVoQwA)、[資料倉儲快照報表](https://knowhow.data.bmt.org/?p=4565)、[報告日期討論](https://www.servicenow.com/community/developer-forum/report-date-on-status-report-on-project-workspace/m-p/3466585)。
2. 恢復中斷的工作：[Parnin 與 DeLine，CHI 2010](https://www.microsoft.com/en-us/research/publication/evaluating-cues-for-resuming-interrupted-programming-tasks/)，只讀了摘要。
3. 分類與總括類：[GitHub 自動 release notes](https://docs.github.com/en/repositories/releasing-projects-on-github/automatically-generated-release-notes)，沒有確認它是否保證每筆只進一類。

## 未查

- 實際 Agent 照新指南寫的品質。建議提交 4 完成後，用真的 Agent 各寫一份週報再定稿指南。
- 完整套件、`agent-reading-budget`、等價比對都沒有跑。
- 10,000 筆來源的成本：自訂期間過長，請求被拒，所以沒量到。
- M11 沒有用測試重現。
- App 外框內的實際高度；截圖只親眼看過桌面週報一張。
- 6 個提交沒有逐一建置。
- `S/` 與 `redesign/` 的檔案讀不到，只依任務書內的轉述。

產品檔沒有改動，也沒有推送、開 PR 或留言；工作樹仍在基準提交，只多了未追蹤的 `proto/`。
