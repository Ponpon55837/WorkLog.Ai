# 命令選單找得到知識頁內文並跳到段落（#582）設計

基準 `6132d54dc06164c3b3de9e9937503ad32c00eedb`。這個資料夾只有設計、原型與檢查，沒有改產品。範圍：只新增一條讀取路徑；頁面內容、版本與審閱狀態不變。不加欄位、表、索引、設定。

## 現況（實跑）

`run-palette.mjs` 在基準的產品上跑合成資料：

| 動作 | 結果 |
| --- | --- |
| 命令選單輸入只寫在頁面內文的詞 | 「找不到符合的項目」 |
| 命令選單輸入知識頁的頁名 | 也是「找不到符合的項目」 |
| 用 `?project=…&knowledgePage=…` 開頁 | 開得起來；命中的第 5 段頂端在 1,580 px，視窗高 800 px，看不到；焦點在「關閉知識頁」 |
| 深連結的頁面不存在 | 沒有面板、沒有通知，網址留著 id |
| 深連結的頁面被別的專案篩選擋住 | 同上 |

已經解決的是「知道是哪一頁時直接開」。沒解決的是「用內文或頁名找到它」與「開在那一段」，所以功能仍需要。最小形狀：一個讀取、一個 REST 端點、選單多一組結果、面板多一個開啟位置。

## 式子

- `words = parseQueryWords(q)`（既有；虛詞已去掉）。沒有剩下的詞時回空的完整結果。
- 單位 `U`：頁名是一個，每一段（`標題 + "\n" + 內文`）各一個。
- `hit(t, U)` ⇔ `t ∈ tokens(U)`，或 `t` 符合 `/^[a-z0-9]{4,}$/` 且 `U` 有詞元以 `t` 開頭（`ftsTermExpression` 與 `focusedContext` 的同一條規則）。
- `hit(w, U)` ⇔ 詞 `w` 的每個詞元都在**同一個** `U` 命中。
- 頁面符合 ⇔ `∀w ∃U hit(w, U)`；`titleMatched` ⇔ `∀w hit(w, 頁名)`；`c(s)` = 段落 `s` 命中的詞數。
- 段落列：`c(s) ≥ 1`，依 `(c 大到小, 位置)` 取 `2 − [titleMatched]` 列。頁名命中時頁面本身算一列（從頁首開）。頁名沒有全中時至少有一個詞在某段，所以列不會是空的。
- 頁面排序：`(titleMatched, max c, updated_at)` 皆大到小，再依 `id`；取前 5 頁。
- 摘錄：`excerptAround(內文, 該段命中的詞元, 160)`。

選了一列之後，用當下的頁面算開啟位置：

```text
locate(page, {index, heading, headingUnique, version}) =
  gone    頁面不在已追蹤專案的清單裡
  index   page.version = version 且 heading(page[index]) = heading
  j       否則 headingUnique，且 heading 在 page 恰好出現一次（在 j）
  top     其他（從頁首開，附通知）
```

「標題在前後兩個版本都恰好一次才是同一段」就是產品既有的段落身分（`previousBaselines`），不是新規則。同版本仍比對標題，因為匯入會重新編號版本。

## 讀取路徑

一句 SQL，逐列讀，邊讀邊扣預算：

```sql
SELECT k.id, k.project_id, tracked_project.name AS project_name, k.title, k.sections_json, k.version, k.updated_at
FROM ${perTrackedProjectRow("idx_knowledge_pages_project_slug", "k")}
WHERE k.version > 0
```

- 只讀 `knowledge_pages`，所以歷史版的詞不會命中。一句 SQL 就是一個快照。
- **不要加 `ORDER BY`**：索引給不出「新的先」，SQLite 會先排好整個專案（含段落內文）才給第一列，預算管不到，列數也看不出來。實測計畫多出 `USE TEMP B-TREE FOR LAST TERM OF ORDER BY`。
- 前置過濾：摺疊後（NFKC、小寫）的文字若不含某個詞元的字面，就不可能命中，不必解析與切詞。先看頁名加原始 JSON，再逐段看。`c++`、`c#`、`f#` 的對應名稱與含 sigma 的詞元不套用。過濾只省時間，不改答案（檢查會比對兩者）。

### 預算

一個計量，單位是讀到的字元數：

```text
work = Σ列 (256 + |title| + |sections_json|) + 12 × Σ 被切詞的文字長度
```

`work ≥ 12,000,000` 且還有下一列時停止，回 `completeness: {state: "partial", reason: "work_budget", unresumable: {window: "knowledgePages.search", examined, limit}}`。已找到的照樣回，排序只在讀過的頁裡成立。掃描順序是專案與 slug，所以同一份資料每次漏掉的是同一批頁。係數 12 來自實測（切詞約 106 ns／字元，讀取與摺疊約 8 ns／字元）。

`WINDOW_REGISTRY` 加一筆 `knowledgePages.search`，`removedIn: "kept"`，理由：選單讀取沒有續讀的地方，縮小範圍的方法是多打一個詞。

### 成本

`run-cost.mjs`，每頁約 4,600 個儲存字元、5 個專案、Node 26.15.1、容器 4 核。ms 是中位數。

| 讀取 | 筆數 | executions | rows | bytes | vmSteps | ms | 完整度 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 頁面，少見詞 | 1,000 | 1 | 1,005 | 6,971,415 | 13,157 | 40 | complete |
| 頁面，每頁都有的詞 | 1,000 | 1 | 231 | 1,603,458 | 3,043 | 118 | partial |
| 頁面，沒有命中 | 1,000 | 1 | 1,005 | 6,971,415 | 13,157 | 40 | complete |
| Session 搜尋（選單現有） | 1,000 | 3 | 11 | 7,975 | 141,596 | 6 | – |
| Knowledge 搜尋（選單現有） | 1,000 | 5 | 16 | 8,138 | 46,747 | 3 | – |
| 知識頁清單（面板現有） | 1,000 | 1,016 | 1,016 | 7,159,023 | 69,951 | 104 | – |
| 頁面，少見詞 | 20,000 | 1 | 2,429 | 16,964,432 | 31,602 | 108 | partial |
| 頁面，每頁都有的詞 | 20,000 | 1 | 229 | 1,599,530 | 3,002 | 119 | partial |
| 頁面，沒有命中 | 20,000 | 1 | 2,555 | 17,843,629 | 33,240 | 101 | partial |
| 頁面，少見詞，不設預算 | 20,000 | 1 | 20,005 | 139,625,315 | 260,157 | 801 | complete |
| Session 搜尋（選單現有） | 20,000 | 3 | 106 | 9,213 | 2,810,526 | 130 | – |
| Knowledge 搜尋（選單現有） | 20,000 | 5 | 111 | 9,566 | 920,557 | 72 | – |
| 知識頁清單（面板現有） | 20,000 | 20,016 | 20,016 | 143,375,923 | 1,384,751 | 2,353 | – |

這個頁長下，少見詞約 2,400 頁內查得完；每頁都有的詞約 230 頁就停。單次約 0.1 秒是上限的量級，但伺服器的 SQLite 是同步的，這 0.1 秒會擋住其他請求，所以網頁要等 Session 與 Knowledge 回來才送。

## 各層改什麼

### REST

`GET /api/knowledge-pages/search?q=…`（`q` 去空白後 1–200 字元，不合回既有的 400 驗證錯誤）。沒有 `GET /api/knowledge-pages/:id`，路徑不衝突。

```ts
{
  outcome: "knowledge_page_search";
  items: {
    pageId: string; projectId: string; projectName: string;
    title: string; version: number; titleMatched: boolean;
    sections: { index: number; heading: string; headingUnique: boolean; excerpt: string }[];
  }[];
  completeness: Completeness;
}
```

沒有命中：`items: []`，看 `completeness` 分辨「沒有」與「沒查完」。未追蹤的專案不出現，也不提示它存在。

### MCP

不改。Agent 已指定專案與頁面，且有依關鍵詞縮小段落的讀取。

### 網頁

- `stores/command-palette.ts`：頁面用自己的查詢與鍵 `[...queryKeys.commandPalette.search, "pages", term]`，等現有查詢成功或失敗後才啟用。鍵含搜尋詞，所以只會顯示後一次的結果；失敗只影響自己那一組。
- `CommandPalette.vue`：多一組「知識頁」，排在 Knowledge 之後。段落列顯示 `頁名 › 段落標題`，頁名列顯示頁名；提示是 `專案 · 摘錄`。用現有的列元件。「找不到符合的項目」要等兩個查詢都結束，且頁面結果是完整的才顯示。
- 選取：目標放進 `stores/knowledge-pages.ts`，再 `router.push({name: "knowledge", params: {tab: "pages"}, query: {project: projectId, knowledgePage: pageId}})`。`project` 必帶，否則目前的專案篩選會擋住那一頁。
- 等頁面清單**重新讀過**才判斷 `gone`，不能用快取的清單。段落位置用面板實際顯示的那個版本（`displayed.version` 的版本與段落）算一次 `locate`，因為面板的內文是依版本 id 另外讀的。
- 頁面的儲存與刪除、專案的暫停與移除，要一起讓選單的頁面查詢鍵失效；現在的頁面異動不動 `commandPalette` 的鍵。
- `KnowledgePagePanel.vue`：命中段落捲入畫面，焦點放在它的 `<h3 tabindex="-1">`，取代面板預設放在關閉鈕的焦點；遵守減少動態設定。目標只用一次，之後的重讀不再搶焦點。
- `gone` 時關閉面板、清掉網址的 `knowledgePage`、停在清單並通知。一般深連結找不到頁時也通知，但用另一句話：它沒帶專案或帶錯專案時，也可能只是被篩選擋住，清單分不出來。

### 文字

| 鍵 | zh-TW | en-US |
| --- | --- | --- |
| `common.knowledgePages`（既有） | 知識頁 | Knowledge pages |
| `palette.searchSessionsKnowledgeOrPages`（改文字） | 搜尋 Session、Knowledge、知識頁或功能頁面… | Search Sessions, Knowledge, Knowledge pages or app pages… |
| `palette.searchingKnowledgePages` | 正在搜尋知識頁… | Searching Knowledge pages… |
| `palette.knowledgePagesPartial` | 知識頁太多，這次沒有全部查完。換一個較少見的詞可以查得更多。 | Too many Knowledge pages to check them all. A less common word checks more of them. |
| `palette.knowledgePagesFailed` | 知識頁搜尋失敗，其他結果不受影響。 | The Knowledge page search failed. Other results are not affected. |
| `format.knowledgePageSectionMoved` | 頁面在搜尋後更新過，找不到剛才的段落，已從頁首開啟。 | The page changed after your search and the section could not be found. It opened at the top. |
| `format.knowledgePageGone` | 這個知識頁已刪除，或專案已不再追蹤。 | This Knowledge page was deleted, or its project is no longer tracked. |
| `format.knowledgePageNotListed`（一般深連結） | 目前的清單裡沒有這個知識頁。它可能已刪除、專案已不再追蹤，或不在目前的專案篩選內。 | This Knowledge page is not in the current list. It may be deleted, in a project that is no longer tracked, or outside the current project filter. |

## 待裁定

1. 頁面搜尋等 Session 與 Knowledge 回來才送（建議採用）。代價是頁面那一組晚出現；同時送會讓另外兩組最多多等約 0.1 秒。
2. 預算 12,000,000（建議採用，約 0.1 秒）。加倍可多查一倍的頁，也多擋一倍時間。
3. 網址不加段落參數（建議不加）。重新整理會從頁首開；加了就要定義過期的段落連結。
4. 深連結靜默失敗一起修（建議放在提交 4），因為 `gone` 本來就要做這件事。

## 已知限制

- Session 與 Knowledge 的清單搜尋用子字串，頁面用詞元。所以字中間的片段找不到；不到 4 個字母的拉丁詞要整詞；單一中文字只命中前後都不是中文的字。
- 中文以二字詞元比對，同一段裡湊齊全部二字詞元但不相連時會誤中。
- `c++` 這類對應名稱與 NFKC 摺疊過的詞命中時，摘錄可能從段首開始。
- 段落改了標題就認不出來，從頁首開並通知。
- 段落刪掉後，另寫一段用同一個標題，會被當成同一段。只看兩個版本無法和「改寫內文」分辨，產品的段落身分也這樣認。
- 查不完時，漏的是掃描順序在後面的專案與 slug，不是較舊的頁。

## 邊界清單

- [ ] 詞只在內文、只在標題、只在頁名、分散在頁名與某段、一個詞的詞元分散在兩段（不算命中）
- [ ] 中文、英文、混合、只有虛詞、只有標點、200 與 201 字元
- [ ] 不同專案的同名頁；同頁三段以上命中；頁名與段落都命中（一列頁首加一列段落）
- [ ] 詞只在歷史版；`version = 0` 的頁；暫停或移除追蹤的專案
- [ ] 預算剛好用完在最後一列（complete）與倒數第二列（partial）；partial 且 0 筆
- [ ] 快速輸入兩個查詢；前一個較慢；關閉選單後才回來
- [ ] 頁面查詢失敗時，Session 與 Knowledge 仍在；反過來也是
- [ ] 查詢到選取之間：改頁名、移段落、改標題、標題變重複、刪頁、暫停專案、匯入重新編號
- [ ] 已在知識頁分頁、已開著同一頁或別頁、篩選在別的專案、面板有未存的編輯
- [ ] 全程鍵盤：開啟、選取、焦點在段落標題、關閉後焦點回到合理位置
- [ ] 深連結到不存在的頁：通知，網址清掉

## 提交切法

每個提交單獨能過 lint、型別與測試。

1. **抽出詞元規則**：把 `focusedContext` 裡的比對移到 `search-text.ts`（例如 `hasTerm(tokens, term)`），行為不變。
2. **儲存層讀取**：core 型別與 `WindowId`、`knowledge-page-search.ts`、`WINDOW_REGISTRY`、store 方法、真值與隨機歷史測試、bench 案例。
3. **REST**：路由、schema、`EXPECTED_ROUTES`、`docs/rest-api.md`、測試。
4. **網頁開啟位置**：`locate`、面板捲動與焦點、`top` 與 `gone` 通知，順帶修好深連結靜默失敗；單元測試與 Playwright。
5. **命令選單**：第二個查詢、結果組、中英文字；單元測試、Playwright（從正文詞到段落）、CHANGELOG 與使用者文件。

## 怎麼跑

先在 repo 根目錄 `pnpm install --frozen-lockfile && pnpm build`，再到這個資料夾：

```bash
node run-cases.mjs                            # 17 個搜尋、12 個開啟，答案手寫
node run-sequences.mjs --from 1 --count 100   # 隨機歷史，每次改動後與真值比對
node run-mutants.mjs [名稱…]                   # 19 個錯版，每個都要變紅
node run-cost.mjs 1000                        # 或 20000
PLAYWRIGHT_CHROMIUM=/path/to/chromium node run-palette.mjs
```

`truth.mjs` 不引用產品程式或原型：頁面是詞的清單，答案直接照式子算。設了預算時，答案必須等於「只讀前 n 頁」的真值，n 介於每段都切詞與都不切詞的頁數之間。

最後一次結果：手寫案例 0 差異；種子 1–400 共 36,000 次搜尋（6,641 次被切斷）與 37,380 次開啟，0 差異，其中 1 次是上面「同一個標題」的限制，另外計數；錯版 19／19 變紅。
