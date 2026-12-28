# 雲端紅隊 p30-report-windows

H 0 M 3 L 4
**結論：修後合併。** 設計站得住：正常資料下，風險、決策、跨期、證據分頁和字元預算都沒有反例。三個 M 都是局部修正。

環境是 Node 26.15.1（SHASUMS256 已核對）。起點 `08266c76` 與待審 `416b37e3` 各自安裝並建置。

## 發現

### M1 重複比對的時間隨 Knowledge 筆數成長，Agent 審核一頁會重走 6 次（這次造成）
- **主張**：對全部有效 Knowledge 走訪。結果正確，問題在代價。
- **位置**：`knowledge-candidate-overlap.ts` 的 `findKnowledgeCandidateOverlaps`；`agent-review-service.ts` 的 `contextPage` 分批倍增讀取，每批都呼叫一次（約 1129 行）。
- **數字**：合成中文內文 200–1,500 字，記憶體資料庫。

| Knowledge 筆數 | 送 30 筆候選：起點 → 待審 | 審核一頁 40 個決策：起點 → 待審 |
| ---: | ---: | ---: |
| 1,000 | 0.63 → 0.56 秒 | 1.7 → 1.4 秒 |
| 5,000 | 0.59 → 3.0 秒 | 1.7 → 6.8 秒 |
| 20,000 | 0.68 → 11.1 秒 | 1.8 → 28.0 秒 |

- 英文內文送 30 筆，待審版是 0.17／0.95／3.3 秒。
- **會擋住誰**：同一個程序全程不回應，10 ms 計時器一次都沒觸發。程式裡只有 MCP 會呼叫這兩個操作，所以卡住的是該 MCP 程序，不是網頁伺服器。比對在寫入交易之外，不會鎖住其他寫入者。
- **最小修法**：
  1. 一頁只走訪一次，把這頁可能用到的決策一起當探針，6 次變 1 次。
  2. 改用「詞 → 哪些候選」的反向索引計分。5,000 筆 × 30 候選的配對由 2,174 ms 降到 363 ms，分數完全相同；斷詞另需約 1.0 秒，省不掉。

```js
// S=<放 base、head 兩個已建置目錄的位置> node review-perf.mjs <base|head> <筆數>
import {mkdtempSync} from "node:fs";import {tmpdir} from "node:os";import {join} from "node:path";
const [,,v,N]=process.argv,D=`${process.env.S}/${v}/packages/storage/dist`,M=await import(`${D}/index.js`);
let a0=5;const f=()=>{a0=(a0+0x6D2B79F5)|0;let t=Math.imul(a0^(a0>>>15),1|a0);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296},int=n=>Math.floor(f()*n);
const zh="報告重複比對視窗儲存讀取計數風險決策證據專案工作階段知識候選同步交易索引查詢搜尋明細分頁匯出網頁伺服器設定更新刪除保留期間完成驗證檔案路徑範圍條件排序順序限制預算";
const text=n=>Array.from({length:n},(_,i)=>i%9===8?"，":zh[int(zh.length)]).join("");
const s=new M.WorkIntelligenceStore(":memory:"),root=mkdtempSync(join(tmpdir(),"p-")),p=s.addProject("P",root);s.updateProject(p.id,{status:"tracked"});
for(let i=0;i<8;i++)s.finalizeSession({projectRoot:root,idempotencyKey:"s"+i,title:"t"+i,summary:"x",completedAt:"2026-01-02T00:00:00.000Z",changedFiles:[],verification:{status:"passed"},workSummary:{outcomes:[],scope:[],decisions:Array.from({length:5},(_,k)=>({text:text(60)+i+k,origin:"agent_autonomous"})),verification:[],nextSteps:[]}});
const ins=s.db.prepare("INSERT INTO knowledge(id,project_id,idempotency_key,kind,title,body,status,created_at,updated_at) VALUES(?,?,?,'pattern',?,?,'archived',?,?)");
s.db.exec("BEGIN");for(let i=0;i<+N;i++){const d=new Date(1.7e12+i*1000).toISOString();ins.run("k"+i,p.id,"k"+i,text(40),text(200+int(1301)),d,d)}s.db.exec("COMMIT");
const q=s.requestAgentReview({projectRoot:root,idempotencyKey:"r"});let walks=0;const pr=s.db.prepare.bind(s.db);
s.db.prepare=x=>{if(/^SELECT 'knowledge' AS type/.test(x))walks++;return pr(x)};
let t=performance.now();const c=s.getAgentReviewContext({requestId:q.request.id});
console.log(`${v} N=${N}: 審核頁 ${c.items?.length} 筆，走訪 ${walks} 次，${(performance.now()-t).toFixed(0)} ms`);
const {findKnowledgeCandidateOverlaps:find}=await import(`${D}/knowledge-candidate-overlap.js`);
const cand=Array.from({length:30},()=>({title:text(40),body:text(200+int(1301))}));
t=performance.now();find(s.db,{projectId:p.id,requestId:"x",createdAtOrBefore:"9999"},cand);console.log(`30 筆候選 ${(performance.now()-t).toFixed(0)} ms`);
```
審核頁的數字由這段量得。「送 30 筆」的數字由另一支同形狀的程式量得（文字混入英文識別字，取三次中位數）；上面最後三行是併進來的簡化版，沒有單獨重跑。

### M2 還有三處把截斷清單的長度當成計數（起點就有，這次只修了一部分）
- **主張**：計數不受明細長度影響；清單不完整就帶總數。
- **位置與結果**（Alpha 100 個、Beta 250 個 Session）：
  - `report-builder.ts:238`：Markdown 專案表的「Source sessions」顯示 Alpha 0、Beta 200。網頁同一個數字已改用 `sessionCount`，匯出漏改。
  - `report-agent-view.ts` 的 `boundSourceIds`：synthesis context 說 Beta 省略 192 個，應為 242；Alpha 給 0 個 id，也沒有省略標記。
  - `store.ts` 的 `withHotspotRisks`：內文說 250 筆，只列 5 個 id，卻沒有 `sourceSessionCount`，網頁因此顯示「5 筆來源 Session」。這和已定案的「熱點上限 5 沒有總數」不同，那是熱點的個數。
- **最小修法**：
  - 刪掉 Markdown 那一欄，它和 Sessions 欄應該相同。
  - `boundSourceIds` 的總數改用 `sourceSessionCount ?? sessionCount ?? ids.length`，並移除「id ≤ 8 就直接返回」對專案的影響。
  - 熱點帶 `sourceSessionCount: hotspot.sessionCount`。

### M3 `changed_files_json` 含非字串項目時，超過 200 個 Session 的報告會算錯（這次造成的退步）
- **主張**：計數等於全部列的聚合；每頁接起來等於全部。
- **位置**：`report-whole-period.ts` 的 `factsSql`。SQL 用陣列長度判斷「有檔案」，讀取端 `parseChangedFiles` 則會丟掉非字串項目。
- **為什麼算數**：`tests/storage/changed-files-legacy-values.test.ts` 明列 `[1,"a.ts",null]` 這類舊資料要能讀。實際發生率應該很低。
- **結果**（260 個 Session，最新 50 個是 `[1,null]`）：

| | 起點（只看 200 個） | 待審 | 應為 |
| --- | --- | --- | --- |
| 證據總數 | 350，與每頁相符 | 520 | 470 |
| 每頁筆數 | 100,100,100,50 | 100,100,100,100,70,**0** | 100×4,70 |
| 「變更檔案未提供」風險 | 50 個 | **消失** | 50 個 |

- 同一根因也出現在 `verification_json` 為 `false`、`0`、`""`、`gaps` 是字串或物件，以及重複的鍵。這些只在刻意損壞的資料才有。
- **最小修法**：`files` 改成 `EXISTS (SELECT 1 FROM json_each(…) WHERE type = 'text')`，並先確認它是陣列；`verified` 改成排除 `false`、`0`、`""`；`gaps` 只認陣列，讀取端也用同一規則。

### L
- **L1 一次報告不是同一個快照（這次造成）**：REST 的 `getReport` 分多次讀取，沒有包交易。另一個程序在中間完成一個 Session 時，跨過第 200 筆的那一頁會少一筆（70 筆只回 69 筆）。修法是像 `getReportSources` 一樣包 `runReadTransaction`。
- **L2 一筆壞掉的 `verification_json` 讓整份報告丟出 `malformed JSON`（起點就有）**：在 `hotspot-repository.ts:55`，162 行寫法相同。修法是套用既有的 `json_valid` 保護。
- **L3 Agent 檢視算了一頁證據又丟掉（這次加重）**：5,000 個 Session 帶文字搜尋時，由 145 ms 變 565 ms。修法是 `readReportSources` 不要求證據頁。
- **L4 文案互相矛盾**：網頁標題仍是「報告只涵蓋部分資料」，Markdown 仍寫「部分資料未納入報告」，但下一句又說風險與決策涵蓋整個期間。改成「清單只列出部分 Session」即可。

### M2、M3、L1、L2 的重現程式
```js
// node repro.mjs <已建置的目錄>；兩個版本各跑一次，全部是合成資料
import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
const dist = `${process.argv[2]}/packages/storage/dist`;
const { WorkIntelligenceStore } = await import(`${dist}/index.js`);
const { toAgentReportContext } = await import(`${dist}/report-agent-view.js`);
const DAY = { period: "day", date: "2020-01-02", timeZone: "UTC" };
const tmp = () => mkdtempSync(join(tmpdir(), "rt-"));
const project = (s, name) => { const root = tmp(); const p = s.addProject(name, root); s.updateProject(p.id, { status: "tracked" }); return { id: p.id, root }; };
const fill = (s, p, n, hour, prefix, changedFiles = ["src/hot.ts"]) => { for (let i = 0; i < n; i++) s.finalizeSession({ projectRoot: p.root, idempotencyKey: `${prefix}${i}`, title: `${prefix}${i}`, summary: "x", completedAt: `2020-01-02T${hour}:00:00.000Z`, changedFiles, verification: { status: "passed" } }); };
const pages = (s, q) => { const out = []; for (let p = 1; ; p++) { const r = s.getReport({ ...DAY, ...q, evidencePage: p, evidencePageSize: 100 }); if (r.evidencePageInfo.page !== p) return out; out.push(r); } };
{ // M2
  const s = new WorkIntelligenceStore(":memory:"); fill(s, project(s, "Alpha"), 100, "08", "a"); fill(s, project(s, "Beta"), 250, "15", "b");
  console.log("M2 markdown", s.exportReport({ ...DAY, format: "markdown" }).content.split("\n").filter((l) => /^\| (Alpha|Beta)/.test(l)));
  const id = s.createReportSynthesisRequest({ ...DAY, idempotencyKey: "r" }).request.id;
  const { report } = toAgentReportContext(s.getReportSynthesisContext({ requestId: id, limit: 1 }), 24_000);
  console.log("M2 context", report.projects.map((p) => `${p.projectName}: ${p.sessionCount} Sessions, ${p.sourceSessionIds.length} ids, omitted ${p.sourceSessionIdsOmittedCount}`));
  console.log("M2 hotspot", s.getReport(DAY).risks.filter((r) => r.kind === "hotspot").map((r) => `${r.detail} ids ${r.sourceSessionIds.length}, sourceSessionCount ${r.sourceSessionCount}`));
}
{ // M3
  const s = new WorkIntelligenceStore(":memory:"); fill(s, project(s, "P"), 260, "08", "s", ["b.ts"]); s.db.exec("DELETE FROM work_events");
  s.db.exec(`UPDATE sessions SET changed_files_json = '[1,null]' WHERE id IN (SELECT id FROM sessions ORDER BY completed_at DESC, walk_seq DESC LIMIT 50)`);
  const got = pages(s, {}), items = got.flatMap((r) => r.evidence), real = s.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE changed_files_json <> '[1,null]'").get().n + 260;
  console.log("M3", { total: got[0].evidencePageInfo.total, realWholePeriod: real, perPage: got.map((r) => r.evidence.length), distinct: new Set(items.map((e) => e.sessionId + e.kind)).size, missingFiles: got[0].risks.find((r) => r.label.startsWith("變更檔案"))?.detail.slice(0, 12) });
}
{ // L1：讀報告途中，另一個程序完成一個 Session
  const file = join(tmp(), "a.db"), s = new WorkIntelligenceStore(file), p = project(s, "P"); fill(s, p, 260, "08", "s"); const other = new WorkIntelligenceStore(file);
  const prepare = s.db.prepare.bind(s.db); let done = false;
  s.db.prepare = (sql) => { if (!done && sql.includes("json_each(?) ids")) { done = true; fill(other, p, 1, "09", "new"); } return prepare(sql); };
  const r = s.getReport({ ...DAY, evidenceKind: "verification", evidencePage: 3, evidencePageSize: 70 }).evidence;
  console.log("L1 page 3 of 70:", r.length, "entries"); // 待審 69；起點 60（總數只有 200，那是完整的末頁）
}
{ // L2
  const s = new WorkIntelligenceStore(":memory:"); fill(s, project(s, "P"), 3, "08", "s"); s.db.exec("UPDATE sessions SET verification_json = '{bad' WHERE title = 's0'");
  try { console.log("L2", s.getReport(DAY).outcome); } catch (error) { console.log("L2 throws", error.message); }
}
```

## 逐項結果
1. **報告的數字**：正常資料 56 組（0 到 1,001 筆，含混合追蹤狀態、作廢、進行中、時間邊界、同時完成），與獨立算法全部相符。任務書列的壞 JSON 與未知狀態 8 組，跳過 L2 的熱點後也相符。再往外一層的形狀就是 M3。熱點只在 M2 的兩個專案例子核對過數字，沒有隨機比對。
2. **證據分頁**：不重不漏，帶種類、帶文字、超過最後一頁都正確。兩頁之間寫入仍會位移，頁碼分頁本來如此。5,000 個 Session 時：

| | 起點 | 待審 | 待審的記憶體增量 |
| --- | ---: | ---: | ---: |
| 最後一頁 | 143 ms | 276 ms | 約 11 MB |
| 文字搜尋 | 137 ms | 475 ms | 約 25 MB |

3. **來源清單切斷處**：synthesis 請求存的是整期 id，風險點到 200 名以外的 Session 仍在允許範圍（讀程式確認）。網頁點擊用 id 開啟，不受清單限制。其餘見 M2。
4. **字元預算**：48 個回應，上限 12,000、24,000、60,000 都沒超過，最滿 99.9%。決策、跨期與風險被截的都對得上總數。
5. **重複比對**：沒有 NULL 讓結果變空的情況。別的專案、被拒絕的候選與候選自己的 Knowledge，由既有測試與改壞實驗確認。空內文與極長內文只讀過程式：內文取前 4,000 字，空集合得 0 分。
6. **網頁與語言**：讀程式確認新欄位都有退回值，中英文字串都有；沒有實際渲染舊伺服器的回應。
7. **測試的牙齒**：
   - **會變紅**：風險計數封頂、清單同時間順序、分頁略過量、作廢的附加證據、只搜第一批、Agent 省略數、Markdown 風險數、1,000 筆視窗、同分順序、`IS NOT NULL`、被拒絕、封存、別的專案、同一請求。
   - **沒變紅**（下列前 10 個一起改壞，199 個相關 storage 測試仍全過）：
     - 整期的 `gaps`、handoff、變更檔案、事件種類各自失效
     - 跨期邊界 `<` 改 `<=`
     - 決策同時間的順序
     - 附加證據的頁位移與排序
     - 未知的 verification 狀態
     - 跨期總數漏掉專案與追蹤範圍
     - 比對時忽略 Knowledge 的 `created_at`（另以候選相關測試單獨驗證，也沒變紅）
     - 拿掉整期的 `json_valid`（只用新測試檔驗證）
   - **網頁**：7 處新總數全部改回舊寫法，51 個相關測試仍全過（e2e 沒跑）。
   - **建議**：加一個 201 個 Session 的測試，讓最舊那個同時帶 gaps、handoff、檔案、附加證據與未知狀態，可涵蓋大半。

## 四問
- **根因**：M1 是拿掉上限後，每批重走全表的結構沒跟著改。M2 是清單長度與總數沒有分開命名。M3 是同一個事實在 SQL 與 JS 各寫一套判斷。
- **同類**：見下節，三類都找過。
- **公式**：
  - 走訪成本 = 批數 × Knowledge 筆數 × 斷詞成本，批數應為 1。
  - 省略數 = 總數 − 列出數。
  - 證據總數 = 各 Session 實際條目數的總和，SQL 與 JS 必須是同一個函數。
- **有沒有動測試**：沒有。改壞實驗都在暫存副本進行。

## 同類
```sh
git grep -n "sourceSessionIds\.length" -- 'packages/storage/src/report*' 'apps/web/src/components/domain/Report*'
git grep -n "boundSourceIds\|recentSessions.map" -- packages/storage/src
git grep -n "json_extract(s.verification_json" -- packages/storage/src/hotspot-repository.ts
git grep -n "json_array_length" -- packages/storage/src
git grep -n "findKnowledgeCandidateOverlaps(" -- packages/storage/src
```
`ReportBlockEditor.vue`、`SynthesisBlock.vue`、`SynthesisCard.vue` 用的是已存摘要的完整清單，不是同類。

## 主張分級

| 主張 | 結果 |
| --- | --- |
| 計數是整期聚合 | 正常資料成立；M2、M3 為例外 |
| 清單不完整就帶總數 | 決策、跨期、風險成立；專案 id 與熱點 id 不成立（M2） |
| 重複比對走訪全部、前 3、同分唯一 | 結果成立；代價見 M1 |
| ≤ 200 且沒超過上限時逐位元組相同 | 成立：可比的 511 份回應全同，另 273 份因清單超過上限不適用 |

## 反例嘗試
試過但沒打破：
- 期間起點、終點前 1 毫秒與終點的 Session。
- 大量同時完成的 Session。
- 專案 id 篩選。
- 超大頁碼。
- 長標題與需跳脫的事件文字擠壓預算。
- synthesis 引用 200 名以外的 Session。

另外寫了約 90 行的隨機對照程式。它沒有單獨產生上面沒列的發現，所以沒貼全文，需要可以再給。

## 與前例的差異
依任務書沒有做前例研究。和起點相比：M1、M3、L1 是新的，L3 加重，M2、L2 原本就有；L4 是這次改了涵蓋範圍後，舊文案才變得矛盾。

## 前例搜尋紀錄
沿用。

## 未查
- 完整測試套件、e2e、三個凍結檢查。
- 真實資料庫檔案在磁碟上的耗時（M1 用記憶體資料庫與隨機文字）。
- Windows 與 macOS、夏令時間切換日的整期路徑、超過 5,000 個 Session 的報告。

沒有改產品檔、沒有推送、沒有開 PR。過程中把主目錄切到 `416b37e3`（原本就沒有在分支上），暫存的 worktree 已移除。
