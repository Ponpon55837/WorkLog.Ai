# 下一步讀取 設計紅隊報告

H 4 M 8 L 2。原設計不成立：型別表的方向對，但樣板和佔位符的定義會讓照抄失敗，或讀到別的東西。改掉下面各項後可以做。

設計結論：H 0 M 0

這個 0/0 是對「最終規格」說的，其中五項只有推導、沒做原型，列在「未查」。另有一項要派工方裁定：#572 用 cursor，還是維持只加規則句（見 R10）。

- 基準是 `66e3396328eddde4d3d4ddb35193c7aa8eafdca7`，Node 26.15.1（SHASUMS256 已核對）。產品改動無，沒有推分支。
- N01–N19 我重跑過，筆數全部相同。
- 設計報告的量測也重現：1,000 次隨機讀取中位 −60、最大 +95；178 個提示裡 176 個附整串，12 個超過 300 字。

R1–R11 用附錄腳本在乾淨基準上重跑，7 個測試全過（約 12 秒）。標「原型」的數字來自我在複本上改的產品碼，附錄腳本不含它。

## 發現

### H（4）

**R1 相同指引合併後丟掉 `types`（設計造成）**
- 反例：28 筆 Session 加 28 筆 Knowledge 都相符。基準的指引帶 `types:["knowledge"], limit:30`，讀到 28 筆。設計把兩類合成一個 `work_recall`，30 筆由兩類共用，只讀到 2 筆 Knowledge。
- 改法：樣板帶 `types:[該列種類]`，兩類就是兩個指引。

**R2 相符清單丟掉原請求的範圍（設計造成）**
- 反例：`work_recall` 帶 `from`/`to`，省略 36 筆。照設計的樣板（只有 q、paths、root、limit）抄，回來 30 筆，落在原日期範圍的是 0 筆。
- 改法：`call = 原查詢的全部欄位 ⊕ {types:[t], limit:30}`。`work_search` 的列轉到 `work_recall`。原請求已等於這個呼叫時不給指引，改提示縮小查詢。

**R3 `<root>` 取自請求，別名請求時是空的（設計造成）**
- 反例：用 `projectId` 請求開工，照抄頁面讀取，被拒：`projectRoot: expected string, received undefined`。同樣的缺值在待結項讀取不會報錯，會靜默變成跨專案清單。
- 改法：`<root>` 取回應的 `project.rootPath`。已驗 `projectId` 請求的回應也帶它。

**R5 一列混兩種種類，卻只有一個操作（設計造成）**
- 反例：`relevant.supplements` 的編號依序是 `session, knowledge, session`，40 個小世界中出現 13 個。設計整列用 `work_get_knowledge_history`，第一個編號就回 `not_found`。
- 基準寫的是 `work_get_session/work_search_knowledge`，含糊但沒有指錯。
- 改法：依種類分成兩列（原型已驗）。

### M（8）

**R4 全域脈絡的頁面只有 slug（基準就有，設計沒解）**
- 反例：不帶專案開工時，頁面列涵蓋所有專案，slug 跨專案不唯一，回應也沒有 `project.rootPath`，照抄被拒。
- 改法：該列 `entries` 帶 `projectId`，樣板用 `projectId`。頁面讀取接受這個別名（已驗）。

**R6 慣例在裝配之後才加指引，會超過上限（設計造成）**
- 附錄腳本：慣例多一筆 `reads` 加 74 字，9,648 變 9,722，沒有越過 9,800。
- 原型隨機讀取：1,746 次有 36 次越線，最多超過 93 字。基準 0 次。
- 改法：慣例保留自己的 `readWith`，加 `readArguments:{view:"current"}`，算在它自己的 700 字上限內，不進 `reads`。改後 0 次越線，#526 也因此修好。

**R7 `moreIds` 不能由算式得出（設計造成）**
- 反例：`relevant.decisions` 的 count 11、ids 3、`moreIds` 2，算式得 8。原型讀取中該列 195 次有 185 次不符，頁面列 195 次全部不符。
- 原因：count 數的是決策或段落，編號是 Session 或頁面。
- 改法：保留 `moreIds`。

**R8 「全部重複就是已在別處列出」不成立（語意基準就有，式 (2) 寫錯）**
- 反例：`recentSessions` 的 count 5、duplicates 5，其中 4 筆其實沒列出，因為它們在 `relevant.sessions` 也被裁掉。
- 改法：式 (2) 改成「不給指引 ⟹ 每一筆已列出，或它所在的另一列有自己的指引」。`relevant.*` 列沒有 `duplicates`，所以不會互指成圈。

**R9 路徑上限放寬到 1,000 會撐破檔案歷史上限（設計造成）**
- 反例：`./` 開頭、近 1,000 個引號的路徑，1 條 4,860/4,000，3 條 14,036/10,000。控制字元的原型值是 12,837 與 37,967。
- 改法：`path` 和 `resolved` 用現成的 `clipToJsonWidth(…, 1_002)` 裁切，並標出已裁切。原型改後最多 3,413 與 9,737。

**R10 #572 照抄舊名，首頁仍看不到前身（基準就有，規則句解不了）**
- 反例：舊名重建後有 12 個無關 Session，照抄 `previousPaths`、limit 10，首頁不含前身。
- 建議：單一來源且非 uncertain 時，`renamedFrom` 附一個停在改名 Session 的 cursor。原型照抄後只回前身，cursor 116 字。
- 若維持只加規則句，句子要寫明「往後翻頁到改名時間之前」。

**R11 寫得進去的路徑，檔案歷史拒收（基準就有，設計沒寫改法）**
- 反例：`~tmp/a.ts`、`x:notes/a.ts`、含 tab 的路徑都能寫入，直讀各有 1 筆，但檔案歷史的 schema 拒收。
- 改法：讀取端只拒空字串、NUL、開頭 `/`、`..` 段，上限 1,000。
- 不會開洞：這個讀取只查資料庫並綁專案編號。繞過 schema 直讀 `/etc/passwd`、`../q`、`~/.ssh/id_rsa` 都是 0 筆，放寬後 `/etc/passwd` 和 `../q` 仍被拒。

**R12 第一段的切法與第三階段衝突（設計造成）**
- 設計說提交 6 不撞第三階段。實際上 `origin/claude/phase3-stack`（`1bdfa742`）改了 `knowledge-page-service.ts`（695 行），反而沒改 `context-recall-service.ts`。
- 技能檔若在第一段先改，會和仍回 `work_search_knowledge` 的回應矛盾。
- 改法：頁面的 `readFullWith` 和技能文字都移到第二段。

### L（2）

- **L1 給出太寬的編號（基準就有）：** 開工回應會列出 201、300、1,000 字的匯入編號，讀取端上限 200 會拒。改法：目標不接受的值不列，計入 `moreIds`，不放寬上限。
- **L2 舊技能檔：** 舊檔寫「`omitted.readWith` 指名的工具」，新列沒有這個欄位。`reads` 自帶操作名和參數，應可看懂，但我沒有觀察真實 Agent。

## 八個攻擊點的結論

| 攻擊點 | 結論 |
|---|---|
| 1 照抄是否成功 | 打倒：R1–R5。沒打倒的見「反例嘗試」 |
| 2 重複當已列出 | 打倒：R8 |
| 3 路徑與編號邊界 | 打倒：R9、R11、L1；放寬不開洞 |
| 4 大小 | 打倒：R6、R9。改後 588 次讀取 0 次越線，中位 −7 與 0。36 次少掉內容，都有 `omitted` 說明 |
| 5 兩個或三個編號 | 只有總數剛好 3（約 6%）時，三個才省一次呼叫，但少掉內容的讀取約 2.5 倍。用「總數 ≤3 全列，否則列 2 個」 |
| 6 舊技能與重新連線 | 不必重新連線：原型的合約指紋與基準相同（`c858812f76bd2fd1`）。舊文字見 L2 |
| 7 單一讀取操作 | 不採用：它蓋不到 slug、專案、清單查詢，編號可跨表相撞。新操作的索引平均每行 46 字，固定閱讀只剩 28 字（36,872/36,900） |
| 8 分兩段 | 打倒：R12 |

## 給實作者的最終規格

### 式子

```
root  := 回應.project.rootPath；全域時用該筆的 projectId
清單列： call = 原查詢全部欄位 ⊕ {types:[t], limit:30}；call = 原請求 ⟹ 不給
每一列只含一種種類
給出值 v ⟺ 目標操作的 schema 接受 v；否則計入 moreIds
(1) ∀列,id：目標接受 call(列,id) ∧ 回應含那一筆（已刪除者回 not_found）
(2) 不給指引 ⟹ 每一筆已列出 ∨ 它所在的另一列有指引
(3) writable(v) ⟹ readable(v)，兩端共用一個正規化函式與一個上限
(4) reads = f(omitted) 是純函數，量大小與送出用同一次結果
編號數 = 總數 ≤ 3 ? 總數 : 2；保留 moreIds
```

### 第一段（不碰 `context-recall-service.ts` 與 `knowledge-page-service.ts`）

1. #553：錯誤提示去掉重複的整串。
2. #592：上限 1,000，讀寫同一規則，`path`/`resolved` 裁切。三者必須同一提交。
3. #572：cursor，或寫明翻頁的規則句。
4. 合約中 13 處相同的 cursor 句去重。
5. 報告的下一步帶期間。

### 第二段（第三階段合入後）

1. 慣例加 `readArguments`（#526）。
2. 補充列依種類分列；全域頁面帶 `projectId`；太寬的編號不列。
3. `NEXT_READS`、`reads`、編號數公式。表不要放第一段：沒人用，而且 `check-unused-exports` 不會擋。
4. 技能 L22–24、L52，`docs/mcp-tools.md`，頁面 `readFullWith`。必須和第 3 項同一次發布。

### 必測反例

- R1–R11 各一個，加上寬編號 200 與 201 字。
- 一個總測試：取伺服器真正回的每個指引，原樣呼叫，確認回應含那一筆。請求形式要含 `projectRoot`、`projectId`、無焦點、全域。
- 大小：隨機讀取要扣掉慣例再量。

### 錯版清單（每個都要被測試擋下）

1. 丟掉 `types`
2. 丟掉 `from`/`to`/`timeZone`
3. `root` 取自請求
4. 補充列只給一種操作
5. 裝配後才加慣例的 `reads`
6. 刪掉 `moreIds`
7. 把 `duplicates` 當已列出
8. 上限改 1,000 但不裁切
9. 只放寬長度，不放寬形狀
10. 給出 201 字的編號

### 會變的登記值

| 登記值 | 變化 |
|---|---|
| 固定閱讀上限 | 36,900 → 36,800（依設計估的 36,759，我沒重量） |
| 檔案歷史路徑上限 | 500 → 1,000 |
| `tests/schema/file-history.test.ts` | 2 個期望值：舊拒收清單、501 字 |
| 錯誤提示期望值 | `operation-parameters.test.ts`、`tools-list-budget.test.ts:563-564`；`unknown-argument-places.test.ts` 要看 |
| `readWith` 相關測試 | 14 處要逐一看 |
| 回應上限 9,800 / 15,800 / 4,000 / 10,000 | 不變 |
| 合約指紋 | 開工回應改動時不變；第一段改 schema 後要重算 |

## 四問

1. **是否根因？** 是。根因是「指引沒有綁住目標操作的輸入規則和原請求」。R1–R5 都是這一個缺口，用 `call` 的定義一次解決。R10 的規則句只是告知，cursor 才是根因解。
2. **同類是否一起找過？** 是，見「同類」。
3. **能否改成不變式？** 能，見式子。邊界：空專案回 `items:[]`；單一筆全列；全部重複見 R8；極大是 1,000 字路徑三條與 1,000 字編號。
4. **有沒有為過關動測試？** 沒有改任何期望值。原型放寬後 64 過、2 失敗，失敗的正是鎖定舊規則的兩個期望值，我照實留著。

## 規則層級

| 規則 | 層級 | 為何不能往上 |
|---|---|---|
| `call`、`root`、編號數、給出⟺可讀 | 數學式 | — |
| 讀寫同一規則 | 數學式 | — |
| `reads` 合併 | 已知演算法：依鍵分組，O(列數) | 輸出有順序，只能保留首次出現順序 |
| #572 續讀 | 已知演算法：keyset 分頁 | 前身位置依資料而定 |
| 路徑裁切 | 一般程式碼，用現有函式 | JSON 跳脫寬度依字元而定 |
| #572 規則句（備案） | 文字 | 回應裡沒有位置資訊，只能告知 |

## 同類

命令都在基準跑。

| 指令 | 命中 | 處理 |
|---|---|---|
| `git grep -nE 'readWith: "\|_READ_WITH\|matchedReadWith\(' -- packages/storage/src` | 15 | 14 處在開工回應，進第二段；`file-history-service.ts:303` 已帶參數，是前例 |
| `git grep -nE 'readArguments' -- packages apps/mcp/src` | 3 | 前例，慣例沿用 |
| `git grep -nE 'isRepositoryRelativePath' -- packages apps tests` | 6 | 定義 1、使用 1、匯出 1、測試 3；測試期望值要改 |
| `git grep -nE 'moreIds' -- packages/storage/src packages/core/src` | 12 | 全部保留 |
| `git grep -nE 'attachConventions\(' -- packages/storage/src` | 2 | 定義與唯一呼叫處，R6 的位置 |
| `git grep -nE 'string\(\)\.trim\(\)\.min\(1\)\.max\((200\|300)\)' -- packages/schema/src` | 103 | 沒有逐一看；不放寬，由給出端保證 |

## 主張分級

- **在基準實跑：** R1–R5、R7、R8、R10、R11 的反例，R9 的引號數字，L1，R12 的檔案清單。
- **在原型實跑：** R6 越線、R9 改後大小、R10 的 cursor、編號數公式、補充列分列、慣例 `readArguments`。
- **只有推導：** 式 (2) 不會互指成圈、全域頁面 `projectId`、寬編號不列、清單列完整重送、`work_search` 轉送、報告帶期間。
- **引用設計報告、未重量：** 固定閱讀 36,759。

## 反例嘗試（沒打倒的）

- **狀態變化：** 作廢、封存、被取代後，照抄仍能讀。刪除回 `not_found` 並帶編號規則。停止記錄回 `skipped` 並帶原因。專案改名正常。
- **task：** 500 字、控制字元、引號、emoji、純符號都被接受。純空白在開工就被拒，不會產生指引。
- **paths：** 只有 20 條 paths、不帶 q 正常。
- **路徑：** 引號、反斜線、emoji、中日韓文字、大小寫、`:12`、`#L7`、`//`、`./` 都正常。
- **大小：** 三條 1,000 字一般路徑加改名是 9,949/10,000。1,000 字路徑的 cursor 119 字，次頁正常。
- **改好的版本：** 12 個世界照抄伺服器真正回的 `reads`，0 失敗，但全域頁面列沒有出現。
- **#553：** 沒有找到反例。

**推翻自己的嘗試：** 我原本以為第一段先放 `NEXT_READS` 會被未使用匯出檢查擋下，實跑結束碼是 0，這個理由已撤回。另有一次「6 次決策沒列出」是我檢查字串的錯，沒有採用。

## 與前例的差異

- **檔案歷史的 `readWith` + `readArguments`：** 一列一個操作、參數固定。慣例完全適用，直接沿用。開工回應有多列共用操作，所以才需要 `reads`。
- **`agent-answer.ts` 的 `answerId`：** 太寬就不給編號。L1 用同一原則。
- **替代方案：** 列保留 `readWith` 字串，參數放頂層，舊技能文字仍然正確，平均只多 3–4 字，但少掉內容的讀取較多（1,158 次中 81 比 63）。若重視舊技能相容可改選它。

## 前例搜尋紀錄

本輪沒有做外部搜尋，沿用設計報告的前例。repo 內查了 `readArguments`、`answerId`、`answerLabel`、`clipToJsonWidth`。

## 未查

- 沒做原型的五項：全域頁面帶 `projectId`、寬編號不列、`work_recall`/`work_search` 的指引、補充列整行不見時的保留空間（基準就有，500 次有 123 次）、報告帶期間。
- 真實 Agent 看到新格式的行為。
- 其他第三階段分支：`p3-context-omission`、`context-omission-3`、`w3-open-item-state` 在這個檢出找不到共同祖先，沒有比對。
- 沒有跑整套測試，只在 Linux 上跑。

```inv
基準：66e3396328eddde4d3d4ddb35193c7aa8eafdca7
N20	15	git grep -nE 'readWith: "|_READ_WITH|matchedReadWith\(' -- packages/storage/src
N21	3	git grep -nE 'readArguments' -- packages apps/mcp/src
N22	6	git grep -nE 'isRepositoryRelativePath' -- packages apps tests
N23	25	git grep -nE 'readFullWith|previousPaths|renamedFrom' -- packages apps/mcp/src docs .agents
N24	12	git grep -nE 'moreIds' -- packages/storage/src packages/core/src
N25	2	git grep -nE 'attachConventions\(' -- packages/storage/src
N26	8	git grep -nE 'Accepted keys' -- tests/mcp
N27	14	git grep -nE '"readWith"|readWith:' -- tests/mcp tests/storage
N28	103	git grep -nE 'string\(\)\.trim\(\)\.min\(1\)\.max\((200|300)\)' -- packages/schema/src
N29	0	git diff --name-only 66e3396328eddde4d3d4ddb35193c7aa8eafdca7 1bdfa74261ce94597a8ff66cc357a31a340e024d | grep context-recall-service
N30	1	git diff --name-only 66e3396328eddde4d3d4ddb35193c7aa8eafdca7 1bdfa74261ce94597a8ff66cc357a31a340e024d | grep knowledge-page-service
```

## 附錄：可重跑腳本

存成 `tests/mcp/next-read-redteam.test.ts`，在基準執行。它只印數字，不含斷言，所以「全過」只代表跑完。

```
npx vitest run --root . --config apps/mcp/vitest.config.ts tests/mcp/next-read-redteam.test.ts --disableConsoleIntercept
```

```ts
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { omissionWorld } from "../helpers/omission-world.js";
type Any = Record<string, any>;
const F = "The fictional heron gate keeps its verified calibration window and its source notes. ";
const say = (k: string, v: unknown) => console.info(k, typeof v === "string" ? v : JSON.stringify(v));
async function open(w: ReturnType<typeof omissionWorld>) {
  buildProjections(w.store);
  const c = new Client({ name: "t", version: "1" }); const [n, f] = InMemoryTransport.createLinkedPair();
  await Promise.all([createWorkIntelligenceMcpServer(w.store, "9.9.9-test", LATEST_SCHEMA_VERSION).connect(f), c.connect(n)]);
  return async (operation: string, args: Any): Promise<Any> => JSON.parse(((await c.callTool({ name: "work_read", arguments: { operation, arguments: args } })).content as Any[])[0]!.text);
}
const big = { summary: F.repeat(6), decisions: [F.repeat(3)], nextSteps: [F.repeat(2)] };
const page = (w: Any, root: string, src: string[]) => { for (const slug of ["architecture", "pitfalls", "in-progress"]) w.store.requestKnowledgePageUpdate({ projectRoot: root, slug }), w.store.saveKnowledgePage({ projectRoot: root, slug, idempotencyKey: root + slug, sections: [0, 1, 2, 3].map((h) => ({ heading: `Heron ${h}`, content: F.repeat(20), sourceSessionIds: src })) }); };
it("R1 types / R2 range", { timeout: 30_000 }, async () => {
  const w = omissionWorld(); const a = w.addProject("apiary");
  for (let i = 0; i < 28; i += 1) { w.session(a.root, `Heron gate calibration ${i}`, big); w.knowledge(a.root, `Heron gate calibration rule ${i}`, { body: F.repeat(4) }); }
  const call = await open(w); const q = "heron gate calibration"; const n = (r: Any) => r.hits.filter((h: Any) => h.type === "knowledge").length;
  say("R1 Knowledge 筆數", { 基準: n(await call("work_recall", { projectRoot: a.root, q, types: ["knowledge"], limit: 30 })), 設計: n(await call("work_recall", { projectRoot: a.root, q, limit: 30 })) });
  for (let i = 0; i < 80; i += 1) w.session(a.root, i < 40 ? `Moss survey early ${i}` : `Moss survey moss survey ${i}`, { completedAt: new Date(Date.UTC(i < 40 ? 2024 : 2025, 0, 1 + (i % 40))).toISOString() });
  const range = { projectRoot: a.root, q: "moss survey", from: "2024-01-01", to: "2024-12-31" }; const day = await call("work_recall", { ...range, limit: 4 }); const got = await call("work_recall", { projectRoot: a.root, q: range.q, limit: 30 });
  say("R2 原查詢省略", day.omitted[0].count); say("R2 照設計抄，在原日期範圍內的", `${got.hits.filter((h: Any) => h.title.includes("early")).length}/${got.hits.length}`); w.close();
});
it("R3 root / R4 global page", { timeout: 30_000 }, async () => {
  const w = omissionWorld(); const a = w.addProject("apiary"); const ids = Array.from({ length: 12 }, (_, i) => w.session(a.root, `Heron gate ${i}`, big)); page(w, a.root, ids.slice(0, 5));
  const call = await open(w); const task = "heron gate calibration window";
  for (const req of [{ projectId: a.id, task }, { task }] as Any[]) { const c = await call("work_get_context", req); const o = c.omitted.find((x: Any) => /knowledgePages/i.test(x.section) && (x.ids || x.entries)); const r = await call("work_get_knowledge_page_context", { ...(req.projectRoot ? { projectRoot: req.projectRoot } : {}), slug: (o?.ids ?? o?.entries.map((e: Any) => e.id))?.[0] }); say(req.projectId ? "R3 projectId" : "R4 全域", { 列: o, 結果: r.details?.fieldErrors ?? r.outcome, rootPath: c.project?.rootPath === a.root }); }
  w.close();
});
it("R5 mixed kinds", { timeout: 60_000 }, async () => {
  for (let k = 0; k < 60; k += 3) { const w = omissionWorld(); const a = w.addProject("apiary"); const kn = [0, 1, 2].map((i) => w.knowledge(a.root, `Candle wick ${i}`)); const ps = [0, 1, 2].map((i) => w.session(a.root, `Quiet orchard ledger ${i} ${"p".repeat(60)}`));
    for (let i = 0; i < 3; i += 1) w.session(a.root, `Swarm frame splitting ${i}`, { ...big, parentSessionId: ps[i], appliedKnowledgeIds: [kn[i]] });
    for (let i = 0; i < 13; i += 1) w.session(a.root, `Lamp ${i}`, { summary: "z".repeat(60 + k * 6) }); for (let i = 0; i < 12; i += 1) w.knowledge(a.root, `Lamp note ${i}`, { body: "z".repeat(150 + k * 5) });
    const call = await open(w); const o = (await call("work_get_context", { projectRoot: a.root, task: "swarm frame splitting" })).omitted?.find((x: Any) => x.section === "relevant.supplements"); const id = o?.ids?.find((x: string) => ps.includes(x));
    if (id) { say(`R5 k=${k} 種類`, o.ids.map((x: string) => (ps.includes(x) ? "session" : "knowledge"))); say("R5 照設計讀第一個", (await call("work_get_knowledge_history", { knowledgeId: id, view: "current" })).outcome); w.close(); return; } w.close(); }
  say("R5", "沒重現");
});
it("R6 conventions after fit", { timeout: 30_000 }, () => {
  const entry = `,"reads":[${JSON.stringify({ operation: "work_get_knowledge_history", arguments: { knowledgeId: "<id>", view: "current" } })}]`.length + '"read":1'.length - '"readWith":"work_get_knowledge_history"'.length;
  let max = 0; for (let n = 4; n <= 11; n += 1) { const w = omissionWorld(); const a = w.addProject("apiary"); w.store.setKnowledgeConvention({ projectRoot: a.root, knowledgeId: w.knowledge(a.root, "Lamp rule"), confirmed: true }); for (let i = 0; i < n; i += 1) w.session(a.root, `Heron gate ${i}`, { summary: F.repeat(6), decisions: [F.repeat(1 + (i % 3))], nextSteps: i % 2 ? [F] : [] }); buildProjections(w.store);
    for (let pad = 1; pad <= 400; pad += 9) { w.store.databaseHandle.prepare("UPDATE projects SET name = ? WHERE id = ?").run("L".repeat(pad), a.id); const { conventions, ...c } = w.store.getContext(a.root, { task: "heron gate" }) as Any; if (conventions && !c.omitted?.some((o: Any) => /knowledge|supplements/i.test(o.section) && !o.section.includes("Pages") && o.count !== (o.duplicates ?? 0))) max = Math.max(max, JSON.stringify(c).length); } w.close(); }
  say("R6", { 裝配後才加的字: entry, 基準扣掉慣例最長: max, 加上後: max + entry, 上限: 9800 });
});
it("R7 moreIds / R8 duplicates", { timeout: 60_000 }, () => {
  const t: Any = {}; for (let k = 0; k < 8; k += 1) { const w = omissionWorld(); const a = w.addProject("apiary"); const deep = `${"nested/".repeat(130)}h.ts`; const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(w.session(a.root, `Heron gate ${i} ${"t".repeat(200)}`, { summary: `heron gate ${'"'.repeat(55 * k)} ${F.repeat(5)}`, decisions: [0, 1, 2].map((j) => `D${i}q${j} ${'"'.repeat(90)}${F.repeat(3)}`), nextSteps: [0, 1, 2, 3].map((j) => `heron gate n${i}${j} ${F.repeat(4)}`), changedFiles: ["src/h.ts", deep] }));
    for (let i = 0; i < 6; i += 1) w.knowledge(a.root, `Heron gate rule ${i} ${"k".repeat(200)}`, { body: F.repeat(5), appliesTo: [deep] }); page(w, a.root, ids.slice(0, 5)); buildProjections(w.store);
    const { omitted, ...shown } = w.store.getContext(a.root, { task: "heron gate", paths: [deep, "src/h.ts"] }) as Any; const text = JSON.stringify(shown);
    for (const o of omitted) { const calc = o.count - (o.duplicates ?? 0) - (o.ids?.length ?? 0) - (o.entries?.length ?? 0); if (/decisions|knowledgePages/i.test(o.section) && o.ids && calc !== (o.moreIds ?? 0)) t[`R7 ${o.section}`] ??= { count: o.count, ids: o.ids.length, moreIds: o.moreIds ?? 0, 算式: calc }; }
    const rs = omitted.find((o: Any) => o.section === "recentSessions"); const gone = ids.filter((id) => !text.includes(`"id":"${id}"`)).length; if (rs && rs.count === rs.duplicates && gone) t.R8 ??= { recentSessions: rs, 其實沒列出: gone, 目標列: omitted.find((o: Any) => o.section === "relevant.sessions")?.ids?.length }; w.close(); }
  for (const [k, v] of Object.entries(t)) say(k, v);
});
it("R9 #592 size / R10 #572 / R11 names", { timeout: 30_000 }, () => {
  const w = omissionWorld(); const a = w.addProject("apiary"); const ps = [0, 1, 2].map((i) => `./${i}${'"'.repeat(997)}`); for (const p of ps) for (let i = 0; i < 6; i += 1) w.session(a.root, `Q${i}`, { changedFiles: [p] });
  const old = w.session(a.root, "Predecessor", { changedFiles: ["src/a.ts"] }); w.session(a.root, "Rename", { changedFiles: ["src/b.ts"], changedFileChanges: [{ path: "src/b.ts", status: "renamed", previousPath: "src/a.ts" }] }); for (let i = 0; i < 12; i += 1) w.session(a.root, `Unrelated ${i}`, { changedFiles: ["src/a.ts"] });
  for (const p of ["~tmp/a.ts", "x:notes/a.ts", "src/t\tb.ts"]) w.session(a.root, "Odd", { changedFiles: [p] }); buildProjections(w.store); const h = (paths: string[], more: Any = {}) => w.store.getFileHistory({ projectRoot: a.root, paths, ...more } as never) as Any;
  say("R9 1 條/3 條", [`${JSON.stringify(h(ps.slice(0, 1))).length}/4000`, `${JSON.stringify(h(ps)).length}/10000`]); const r = h(["src/a.ts"], { limit: 10 }); say("R10 limit 10 首頁含前身", JSON.stringify(r).includes(old));
  say("R11 不經 schema 直讀", Object.fromEntries(["~tmp/a.ts", "x:notes/a.ts", "src/t\tb.ts", "/etc/passwd", "../q"].map((p) => [p, h([p]).files[0].totals.sessions]))); w.close();
});
```
