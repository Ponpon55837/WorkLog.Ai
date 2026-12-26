# 知識頁狀態 紅隊報告

H 1 M 2 L 5

受審：`claude/page-state` `20a902247f2e1da04cf9318936b2e0929c541f61`，基線 `cfbf1cad`，Node 26.15.1，全部用合成資料。產品沒有改動，沒有推送、開 PR 或留言。

**結論：衍生結果正確，自製的正確答案對照沒有找到任何差異。問題出在狀態不可用時的退回路徑，以及兩個讀取與存檔的邊界。建議 H1 修好再合併。**

下面的重現共用「附錄 A」的測試檔，放進 `tests/storage/rt-final.test.ts` 後執行：
`pnpm exec vitest run tests/storage/rt-final.test.ts`

## 發現

**H1 狀態落後、重建中或被跳過時，舊網頁清單變回「頁數 × 工作紀錄數」，比基線慢很多。**

- **重現**：附錄 A 的 `F1`，由另一個連線握住寫入鎖，讓讀取補不上。輸出：
  ```
  F1 pages 20 sessions 2   current ms 0.8 behind ms 5.4
  F1 pages 20 sessions 803 current ms 0.8 behind ms 13.9
  F1 pages 60 sessions 804 current ms 1.4 behind ms 25.8
  ```
- **不需要鎖也會發生**：L 級的 v81 檔升級後，第一次開單一專案清單。開檔 10,992 ms，兩次清單 12,461 ms 與 12,697 ms，狀態都是 `rebuilding`。這是同步呼叫，期間伺服器不能回應，同程序的背景重建也無法前進。

| 讀取 | 基線 | 新版（已跟上） | 新版（落後） |
|---|---|---|---|
| M 單一專案清單 | 24 ms | 2.5 ms | 502 ms |
| M 全部專案清單 | 88 ms | 11 ms | 1,022 ms |
| M 專案 context | 36 ms | 16 ms | 126 ms |
| L 單一專案清單（401 頁） | 264 ms | 12 ms | 12.7–16.8 秒 |
| L 全部專案清單（2,054 頁） | 564–806 ms | 35 ms | 33.7 秒 |

- **影響範圍**：首頁會呼叫全部專案清單（`apps/web/src/stores/dashboard.ts:36`），知識頁畫面會呼叫單一專案清單（`stores/knowledge-pages.ts:52`）。會觸發的情況有升級或重建、大量匯入、檔案被鎖或唯讀，以及 L1 的永久跳過。一般單筆編輯在讀取時就補得上，沒有觸發。
- **原因**：基線的 `noArrivalsCheck` 讓每個專案共用一次讀取，這次被刪掉。`keptCounts` 回傳 undefined 時，`waitingCounts → lateSessions → arrivedSessions` 每頁各掃一次，再加每頁一次 `countReadable`（`knowledge-page-service.ts:1691–1719`、`3213–3252`）。L 的語句剖析是 401 次收件索引查詢共 14,518 ms，加上 401 次 COUNT 共 689 ms。
- **最小修法**：沒有保存值時，在同一個讀取快照內讓每個專案只掃一次，各頁共用。另一個做法是舊清單也不給數字，標示整理中。要補一條「落後時成本是 P + N」的測試，因為原本守這件事的測試也一起刪了。

**M1 第一次讀取分段續讀時，完成時間被改晚的紀錄會漏掉，卻回報已讀完。**

- **重現**：附錄 A 的 `F2`。有 120 筆可讀，讀完第一段後，把一筆還沒顯示的舊紀錄改到已顯示的範圍內，再續讀並存檔。輸出：
  ```
  F2 readable 120 shown 119 moved shown false left none knowledge_page_saved warnings none after new/late 0  listed false
  ```
- **影響**：這筆從未顯示，存檔成功、沒有警告，之後不算新紀錄也不算晚到，永遠不再列出。對照：單次讀取會正確報出還剩 60 筆，續讀這條路少算 1 筆。
- **原因**：完成時間改晚不會增加 `receipt_revision`，`unreadHistory` 又只按位置計數。
- **最小修法**：續讀時，把位置落在起點之後、而且 `content_seq` 大於 token 讀取版次的紀錄也列出並計入剩餘數。另一個做法是任何完成時間變更都視為重新收到。

**M2 審核靠逐項處理完而完成（沒帶 `complete: true`）時不先補上，完成時的頁面清單沒有存下來。**

- **重現**：附錄 B 的 `P9b`。輸出：
  ```
  P9b completed: completed {"knowledgePages":[{"slug":"architecture",…,"reasons":["queued_for_update"]}]} stored {"j":null} | after saving the page: knowledge_page_saved list []
  ```
- **影響**：完成當下回覆有一頁要更新，存完該頁後，同一筆請求的清單變成空的。文件承諾清單在請求完成時存下。帶 `complete: true` 的同一流程會存下並維持不變。
- **原因**：`agent-review-service.ts:646` 只在 `input.complete === true` 時才呼叫 `catchUp()`。狀態落後時不存清單，之後改為即時重算。
- **最小修法**：寫入交易之前一律 `catchUp()`，並補一條「最後一項處理完即完成」的測試。

**L1 一頁內容壞掉，所有專案的知識頁總數就永久消失。**

- **重現**：附錄 A 的 `F3`。壞的是 Q 專案，讀的是 P 專案。輸出：
  ```
  F3 other project: no total {"state":"pending","projection":"knowledge_page_state","reason":"skipped"} … skips [{"reason":"derive_failed","project_id":null}]
  ```
- **怎麼進得來**：這支重現直接改 SQL。先前另一支探測確認，匯入會接受同樣形狀的內容（`sourceSessionIds` 是字串）；`{}`、`null`、`[null]`、`[1]` 會被匯入擋下，但丟出的是原始 TypeError。
- **影響**：重建也不會恢復，並讓 H1 的慢路徑變成常態。
- **原因**：`projector.ts:265` 的 `derive_failed` 一律記 `projectId: null`，也就是算進每個專案。
- **最小修法**：跳過紀錄帶上該頁的專案；匯入時驗證 `sections_json` 的形狀。

**L2 分頁清單走到一半有頁面存檔，會漏掉那一頁卻回報 `complete`。**

- **重現**：附錄 B 的 `P4`，6 頁、每次 3 頁。第一段得到 p5、p4、p3；存檔 p1；第二段得到 p2、p0，`completeness: complete`，總數仍是 6，p1 從未出現。
- **原因**：存檔會改變排序位置，游標沒有綁定存檔版次。`docs/rest-api.md` 只說請求更新和改標題不影響順序。
- **最小修法**：在文件寫明，或存檔版次變了就標示清單已變動。

**L3 Agent 看得到的說明沒有解釋總數與整理中。**

- **重現**：
  ```
  grep -rnE "knowledgePagesTotal|knowledgePagesCompleteness" apps/mcp/src packages/core/src skills docs
  ```
  只有 `docs/mcp-tools.md` 有解釋。工具描述、合約與 skill 指南（`references/knowledge.md`、`agent-review.md`）都沒有，skill 也沒提到續讀用的 `cursor`。
- **影響（推論，沒有做 Agent 實測）**：總數在「沒有頁面」和「還不知道」時都不出現。只列 10 頁時，Agent 可能以為只有 10 頁；清單是空的又整理中時，可能讀成沒有。
- **最小修法**：在 `work_get_context` 的描述加一句：「清單最多 10 頁，總數看 `knowledgePagesTotal`；有 `knowledgePagesCompleteness` 表示還在整理，不是沒有。」

**L4 `knowledge-page-two-processes.test.ts:69` 會受機器負載影響。**

- **重現**：三個測試程序同時跑時失敗過一次，錯在「交錯次數 > 2」的斷言。之後單獨跑 4 次、六份同時跑一輪，全部通過，所以不是每次都能重現。
- **原因**：斷言依賴排程時機。
- **最小修法**：用訊號讓兩邊確定交錯，不靠次數。

**L5 測試缺口：兩個自製錯版全綠。**

- **R3**：續讀 token 改用第二次讀取的版次，也就是把 `revision: before.readRevision` 換成 `revision: read.revision`。
- **R15**：掃描在走訪結束後不釋放，也就是刪掉 `readable-sessions.ts` 的 `this.last.delete(db);`，結果是佔用記憶體。
- **重現**：套用後跑狀態測試組，再跑審核、token、匯入、投影那 14 個檔。輸出為 `GREEN R3 … 252s`、`GREEN R15 … 254s`。
- **最小修法**：R3 補「兩次讀取之間補登一筆，存檔後要算晚到」；R15 補「走訪結束後快取為空」。

## 四問

1. **根因有沒有處理？** 主路徑有：計數由保存的狀態給出，不再每次重算。退回路徑沒有（H1），等於把原本的共用讀取換成每頁各掃一次。
2. **同類有沒有一起找？** 有，指令與結果如下：
   - `grep -rnE "catchUp(ForRead)?\(" packages/*/src apps/*/src`：完成審核那處是唯一有條件的知識頁補上呼叫，就是 M2。
   - `grep -rnE "keptCounts|waitingCounts\(|lateSessions\(|arrivedSessions\(|countReadable\(" packages/storage/src`：在迴圈裡每頁掃描的只有 `waitingCounts`。其他呼叫都是單頁，單頁 context 落後時 L 為 66–83 ms，基線約 101 ms，沒問題。
   - `grep -rn "projectId: null" packages/storage/src`：1 處，由所有投影共用，所以 L1 可能影響其他投影。這點是推論。
3. **能不能用不變式公式？** 能，`seen = passed − late` 成立。空、單筆、全部、同時刻、前後 1 ms、L 級都試過。M1 的缺口是「可讀 = 已顯示 + 剩餘」這條沒有在續讀時檢查。
4. **有沒有為了過關動測試？** 沒有看到放寬。改動對應合約變更、遷移編號或先建好投影。但刪掉 `knowledge-page-arrival-check` 時少了一條成本保護，見下表。

| 被刪的案例 | 現在由誰守 |
|---|---|
| 隨機歷史 | `knowledge-page-state-history` |
| 同一時刻、前後 1 ms、id 排序 | `knowledge-page-state` 的同時刻測試與隨機歷史 |
| 收件版次 0 | 隨機歷史；沒有正面證實會抓到 |
| 從未存檔、沒有位置 | `knowledge-page-state` |
| 未追蹤專案 | 讀取與清單測試 |
| 來源檢查 | 「waits for a source check…」 |
| 已讀紀錄再次變重要 | 連結測試與隨機歷史 |
| 兩專案取最小版次 | 新設計已不適用 |
| 1.7.36 舊檔，升級前後再有工作 | **沒有直接替代**，只有升級樣本 |
| 成本是頁數加紀錄數 | **沒有替代**，就是 H1 |
| 儲存時間格式拒絕 | 其他時間格式測試；沒有逐一核對 |

**整潔關卡**：自寫的分支計數（1 + 判斷數）比對 `packages`、`apps` 下的 `src` `.ts`，沒有函式「超過 15 且比基線多」。這支計數器不是專案內建工具。

## 規則層級

| 規則 | 層級 | 為什麼不能更高 |
|---|---|---|
| `seen = passed − late` 與各項計數 | 數學公式 | 已是最高 |
| 變更佇列、分段重建、走訪 | 已知演算法（增量檢視維護） | 有狀態與中斷，不是單一公式 |
| 續讀剩餘數 | 目前是按位置計數的一般程式 | 可以升為公式：剩餘 = 可讀 − 已顯示。M1 就是差在這裡 |
| 落後時的退回計算 | 一般程式，每頁一掃 | 可以升為已知演算法：排序後一次掃描，成本 P + N |
| 50 ms 切片預算 | 一般程式 | 提交時間無法事先算準，但可用上一個單位的成本預估 |
| 等待原因的順序 | 一般程式 | 是產品選擇，沒有公式 |

## 主張分級

**已證實**
- 增量、重建、我自己寫的正確答案三者一致：270 段產品 API 歷史，每段 40 步，約 28,000 次讀取比對，0 差異。另有 750 段 SQL 歷史，0 差異。
- 兩個程序同時存檔、完成、刪除、匯入，S 與 M 級各跑一輪後，保存狀態與正確答案相同，寫入 0 錯誤。
- 完成工作紀錄的寫入不隨頁數增加：1、40、200 頁都是 12 列。之後的投影寫入為 21、21、55 列。
- 遷移重跑、降版拒絕都正確。降版訊息是「資料庫 schema 版本 83 比此程式支援的版本 81 新」，檔案不變。
- 同樣的寫入混合下，完成工作紀錄的中位數由 133.8 ms 降到 24.6 ms。

**部分成立**
- 「最長切片 54–67 ms」：我量到 59.4 與 67.2 ms，但第一次跑出現過一次 735 ms，落在重設後的提交階段。提交不在預算檢查之內。
- 最長等鎖：M 級新版完成工作紀錄最長 4,773 ms，基線 4,210 ms，都發生在旁邊有作廢與刪除時。長鎖來自既有的刪除流程，不是這次造成的。
- L 開檔 11.0 秒：備份 9.3 秒、空間規劃 1.4 秒、遷移 192 ms。這個備份成本在基線的任何遷移也會付。

**不成立**
- 「前面讀到的都算讀過、每筆都到得了」：完成時間改晚時不成立（M1）。
- 「完成時存下清單」：沒帶 `complete` 時不成立（M2）。

## 反例嘗試

**自製錯版共 20 個，其中 17 個計入結果。** 15 個被抓到，2 個存活。R16 判定與原版等價，R17 不是程式變更，R9 的說明見下方。

- **紅**：
  - R1 提醒同分排序；R2 檔案一律分段；R4 已刪 id 留在來源；R5 總數含未追蹤專案
  - R6 快取忽略專案；R7 快取忽略版次；R8 落後時仍存完成清單；R9 完成前不補上
  - R10 晚到數上限 200；R11 等待順序反轉；R12 已寫過的頁也能續讀；R13 剩餘數差一
  - R14 已作廢來源仍擔保檔案；R18 移除 `namedIn`；R19 存檔時間取第一版；R20 等待清單列出未追蹤專案
- **綠**：R3、R15（見 L5）。

更正計數：上列紅的是 16 個，加 2 個綠、1 個等價、1 個非程式變更，合計 20。R9 只守住 `complete: true` 那條路，沒有守住 M2。

**撐住的攻擊**
- 兩次讀取之間還原已作廢的紀錄：存檔後算晚到並列出。
- 作廢最新一筆：回 `invalid_cursor` 或 `invalid_review_token`，要求重讀。
- 讀取之間補登：第二段會列出，存檔後再算一次晚到。文件有寫，方向安全。
- Token 最長 560 字元，低於 1,000。
- M 級遷移在 0.35–2.4 秒間的 8 個時間點強制終止：檔案都停在 v81、完整性檢查通過、重跑成功。

**Agent 看到的新文字（原文摘錄）**
- 頁面 context：「While a page has never been written and notListed.unreadHistory is present, call again with cursor: that read's reviewToken for the next older Sessions…」
- `cursor`：「Send it alone with projectRoot and slug.」
- 完成提示：「知識頁維護提示：這個專案有知識頁需要更新，請用 work_get_context 的 pendingRequests.knowledgePages 查看。」

續讀的指示清楚；總數與整理中沒有說明，見 L3。

## 前例搜尋紀錄

- **訊息系統**：從 PyPI 取得 Synapse 1.167.1 原始碼，讀 `event_push_actions.py`。從 Go 模組代理取得 Mattermost `server/public` v0.6.1，讀 `model/channel.go` 與 `channel_member.go`。
- **資料庫**：搜尋增量檢視維護的計數演算法，找到 Gupta、Mumick、Subrahmanian 1993，只讀到摘要。從 crates.io 取得 differential-dataflow 0.12.0，讀 `src/operators/threshold.rs` 與 README。
- **打不開**：spec.matrix.org、www.postgresql.org、api.mattermost.com 被網路政策擋下；計數演算法的論文全文也取不到。

## 與前例的差異

- **Synapse** 保存到某位置為止的摘要，再加上之後的列；已讀位置對不上時直接查事實表。它的退回範圍是單一使用者與房間，這裡是每頁掃整個專案，這就是 H1。它接受舊回條少算，這裡用晚到數精確修正，比較嚴格。
- **Mattermost** 保存頻道總數與每人已讀數。這種做法無法指出哪一筆晚到或被作廢，這裡可以。
- **計數演算法與 differential-dataflow** 用差量更新，結果改變才往下傳。這裡是整頁重算再覆寫，寫入較多，但中斷後容易恢復。

## 參考資料對照

| 來源 | 支持的論點 | 讀到的程度 |
|---|---|---|
| Synapse 1.167.1 `event_push_actions.py` | 摘要加尾段；對不上就查事實 | 原始碼 |
| Mattermost v0.6.1 `TotalMsgCount`、`MsgCount` | 保存總數與已讀數 | 原始碼；兩者相減的用法沒在這裡看到 |
| [Mattermost API：channels](https://docs.mattermost.com/api/reference/channels) | 欄位用途 | 搜尋結果 |
| [Mattermost 論壇：未讀數](https://forum.mattermost.com/t/solved-api-method-to-get-unseen-posts-count/2577) | 未讀數算法 | 搜尋結果，非正式文件 |
| [Gupta 等 1993](https://researchr.org/publication/GuptaMS93) | 計數式增量維護 | 只有摘要 |
| differential-dataflow 0.12.0 `threshold.rs` | 結果改變才輸出 | 原始碼 |

## 未查

- 遷移交易本身只有約 57–192 ms，不能確定有任何一次終止落在交易內。
- 沒有做真正從備份檔還原後的比對。匯出再匯入有涵蓋在隨機歷史內。
- L 級沒有跑兩程序並行。
- 沒有單獨驗證持續寫入時，走訪會不會一直排不到。
- 沒有請 Agent 實際讀新文字，L3 的誤讀是推論。
- 1.7.36 舊檔升級後續接工作，只確認少了測試，沒有自己重做。

## 附錄 A：F1、F2、F3 重現

```ts
import { join } from "node:path"; import { DatabaseSync } from "node:sqlite"; import { afterEach, beforeEach, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js"; import { openStore, closeStore, type Opened } from "../helpers/session-paths-world.js";
const say = (...a: unknown[]) => console.log(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
let o: Opened, root: string, pid: string; const ok = (r: any, w: string) => { if (r.outcome !== w) throw new Error(JSON.stringify(r).slice(0, 400)); return r; };
beforeEach(() => { o = openStore(); root = join(o.directory, "p"); pid = o.store.addProject("P", root).id; o.store.updateProject(pid, { status: "tracked" }); });
afterEach(() => closeStore(o));
let k = 0; const T = (m: number) => new Date(Date.UTC(2026, 0, 1, 0, m)).toISOString();
const fin = (m: number, more: any = {}) => ok(o.store.finalizeSession({ projectRoot: root, idempotencyKey: `k${k++}`, title: `s${m}`, summary: "x", completedAt: T(m), changedFiles: ["a.ts"], verification: { status: "passed" }, ...more } as any), "finalized").session.id as string;
const read = (cursor?: string): any => o.store.getKnowledgePageContext({ projectRoot: root, slug: "architecture", ...(cursor ? { cursor } : {}) } as any);
const save = (src: string, reviewToken: string): any => o.store.saveKnowledgePage({ projectRoot: root, slug: "architecture", idempotencyKey: `s${k++}`, reviewToken, sections: [{ heading: "H", content: "c", sourceSessionIds: [src] }] });
const req = (slug = "architecture", more = {}) => ok(o.store.requestKnowledgePageUpdate({ projectRoot: root, slug, ...more } as any), "knowledge_page_update_requested");
const idsOf = (r: any) => (r.sessions ?? []).map((s: any) => s.id);
function long(n = 120) { const ids: string[] = []; for (let i = 0; i < n; i++) ids.push(fin(i + 10)); req(); return ids; }
let first = "";
const req2 = (r: string, slug: string) => ok(o.store.requestKnowledgePageUpdate({ projectRoot: r, slug, title: slug, question: "q" } as any), "knowledge_page_update_requested");
const mk = (n: number, r = root) => { for (let i = 0; i < n; i++) { const slug = `g${k++}`; req2(r, slug); const c: any = o.store.getKnowledgePageContext({ projectRoot: r, slug }); ok(o.store.saveKnowledgePage({ projectRoot: r, slug, idempotencyKey: slug, reviewToken: c.reviewToken, sections: [{ heading: "H", content: "c", sourceSessionIds: [first] }] }), "knowledge_page_saved"); } };
const count = (t: string) => (o.db.prepare(`SELECT count(*) n FROM ${t}`).get() as any).n;

it("F1", () => { first = fin(1);
  for (const [p, n] of [[20, 0], [0, 800], [40, 0]] as const) {
    mk(p); for (let i = 0; i < n; i++) fin(5000 + k); buildProjections(o.store);
    const time = () => { const t = performance.now(); o.store.listKnowledgePages({ projectId: pid }); return +(performance.now() - t).toFixed(1); };
    time(); const cur = time();
    const other = new DatabaseSync((o.db.prepare("PRAGMA database_list").get() as any).file);
    fin(9000 + k); other.exec("BEGIN IMMEDIATE"); const beh = time(); other.exec("ROLLBACK"); other.close();
    say("F1 pages", count("knowledge_pages"), "sessions", count("sessions"), "current ms", cur, "behind ms", beh);
  } }, 90000);

it("F2", () => { const ids = long(); const a = read(); const x = ids[3]!;
  o.store.updateSessionMetadata({ sessionId: x, completedAt: T(125) } as any);
  const b = read(a.reviewToken); const seen = [...idsOf(a), ...idsOf(b)];
  const s = save(ids.at(-1)!, b.reviewToken); buildProjections(o.store); const c = read();
  say("F2 readable", ids.length, "shown", new Set(seen).size, "moved shown", seen.includes(x), "left", b.notListed?.unreadHistory ?? "none", s.outcome, "warnings", s.warnings ?? "none", "after new/late", c.page.newSessionCount, c.page.lateSessionCount, "listed", idsOf(c).includes(x)); });

it("F3", () => { const r2 = join(o.directory, "q"); const q = o.store.addProject("Q", r2); o.store.updateProject(q.id, { status: "tracked" });
  first = fin(1); mk(2); req2(r2, "bad");
  o.db.prepare("UPDATE knowledge_pages SET sections_json = ? WHERE project_id = ?").run('[{"heading":"h","body":"b","sourceSessionIds":"x"}]', q.id);
  for (let i = 0; i < 3; i++) buildProjections(o.store);
  const g: any = o.store.getContext(root).pendingRequests; const l: any = o.store.listKnowledgePagesByCursor({ projectRoot: root });
  say("F3 other project:", g.knowledgePagesTotal ?? "no total", g.knowledgePagesCompleteness ?? "complete", l.completeness, "skips", o.db.prepare("SELECT reason, project_id FROM projection_skips").all()); });
```

## 附錄 B：P9b（M2）與 P4（L2），接在附錄 A 之後

```ts
const dec = (n: number) => fin(n, { workSummary: { outcomes: [], scope: [], decisions: [{ text: `D${n}`, origin: "agent_autonomous" }], verification: [], nextSteps: [] } });
it("P9b", () => { const a1 = dec(1); const other = fin(2); req(); buildProjections(o.store);
  const a: any = o.store.requestAgentReview({ projectRoot: root, idempotencyKey: "r" } as any); fin(9);
  const r: any = o.store.submitAgentReviewVerdicts({ requestId: a.request.id, idempotencyKey: "v", verdicts: [{ itemKind: "decision", itemId: (o.store.getSessionDetail(a1) as any).decisions[0].id, verdict: "confirm", reason: "fictional" }] } as any);
  const stored = o.db.prepare("SELECT completion_pages_json j FROM agent_review_requests").get();
  const s = save(other, read().reviewToken); buildProjections(o.store); const l: any = o.store.listAgentReviewRequests({});
  say("P9b completed:", r.request.status, r.completion, "stored", stored, "| after saving the page:", s.outcome, "list", l.requests[0].knowledgePages); });

it("P4", () => { const src = fin(1); for (let i = 0; i < 6; i++) req(`p${i}`, { title: `p${i}`, question: "q" });
  o.db.exec("UPDATE knowledge_pages SET created_at = '2026-01-0'||substr(slug,2)||'T00:00:00.000Z' WHERE slug <> 'p0'");
  o.db.exec("UPDATE knowledge_pages SET created_at='2025-12-31T00:00:00.000Z' WHERE slug='p0'"); buildProjections(o.store);
  const l1: any = o.store.listKnowledgePagesByCursor({ projectRoot: root, limit: 3 });
  const c: any = o.store.getKnowledgePageContext({ projectRoot: root, slug: "p1" });
  ok(o.store.saveKnowledgePage({ projectRoot: root, slug: "p1", idempotencyKey: "z", reviewToken: c.reviewToken, sections: [{ heading: "H", content: "c", sourceSessionIds: [src] }] }), "knowledge_page_saved");
  const l2: any = o.store.listKnowledgePagesByCursor({ projectRoot: root, limit: 3, cursor: l1.completeness.nextCursor });
  say("P4 page1", l1.items.map((i: any) => i.slug), "page2", l2.items.map((i: any) => i.slug), l2.completeness, l2.totals); });
```

附錄的輸出改用 `console.log`，P9b 改在存檔前先取 `stored`；我實際執行的版本是寫入檔案，並在存檔後才讀該欄位，其餘相同。
