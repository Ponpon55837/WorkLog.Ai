# b3 設計紅隊 第 1 輪

設計結論：H 0 M 6

方向可行，不必停止。全序上的 max、不帶進行中的列、由子列推回完成，這三條都成立。但設計要先改下面六處，commit 也要重切。

- 基準是 `5e2295b5ba17aea5adfc2dc8134e19727255891a`，Node 是官方 v26.15.1，資料全部合成。
- 正本的追蹤檔案沒有改動。
- 「原型」是我在暫存區照設計寫的粗略副本，沒有推送。它**沒有** §5 補引用、candidate_count 重算和「未帶入」欄位。凡是原型造成的紅，下面都會標明。

## 發現

重現指令都在儲存庫根目錄執行，先跑 `pnpm build`。共用檔 `h.mjs` 與 M1、M2 的腳本附在本節末尾，存檔後執行。

### M1（中）commit 1 單獨停住時，使用者的裁決和決策進不了另一台
- **反例（實測，正本）**：
  1. a 建立審查請求，確認其中一筆決策，請求仍在進行中。
  2. 依 commit 1 濾掉這筆請求和它的項目、提交，再匯入 b。
  3. `session_decisions` 衝突 1，原因是「審查所屬的 Agent 審查請求發生衝突或不存在」，b 上完全沒有這筆決策。
  4. 今天的完整檔案是衝突 0。
- **違反**：§7「每個 commit 單獨停住時，五張表與引用都必須一致」。
- **試著推翻**：沒有東西被覆寫，commit 2 之後重匯就會補上，所以是中，不是高。
- **修在哪一層**：commit 切分。§5 要先於 §2，或與 §2 同一個 commit。
- **重現**：`node a.mjs`，得到 `today 0`、`commit1 1 0`。

### M2（中）升級收斂先跑逾時，會留錯一筆
- **反例（實測，正本加素材的收斂語句）**：同範圍有 `old`（pending，較早建立）和 `new`（processing，已逾 30 分鐘）。
  - 先跑逾時：`new` 變 failed，留下 `old`。
  - 不跑逾時：留下 `new`，`old` 變 failed。
- **違反**：§3 自己的「留最新建立的一筆」，以及素材 README「只看列，不看時鐘」。結果還會隨升級當下的時鐘改變。
- **修在哪一層**：migration。拿掉逾時步驟，留下的那筆之後由既有逾時處理收掉。
- **重現**：`node b.mjs`。

### M3（中）`awaiting_review` 的規則互相矛盾
- **矛盾**：
  - §1 說它是進行中，又說「算計畫之前就先改寫」。改寫後就是 completed，會被帶入。
  - 素材 `exit-open-requests/README.md:145` 寫「先判斷進行中，再改寫」，`exit-request-revival/run-product-cases.mjs:369–392` 也這樣驗收。
- **實測**：原型照設計做，清理表的素材驗收紅 4 項（「unknown here」「stays as it is」× 兩個入口）。今天的產品在 b 會得到一筆 completed。
- **違反**：主張 1，先後不唯一。
- **修在哪一層**：設計文字與素材。建議保留「先改寫」，這和 m43 就地升級的結果相同。§1 刪掉「也是進行中」，素材改那兩個案例。
- **重現**：`node docs/experiments/exit-request-revival/run-product-cases.mjs --table outstanding_cleanup`，以 `WI_PRODUCT_ROOT` 指向實作後的 checkout。

### M4（中）`candidate_count` 進了比較鍵，同一份檔案每次匯入都會寫
- **反例（實測，原型）**：
  1. a、b 對同一筆請求各交 5 筆候選。
  2. a 匯入 b 的檔案，候選取聯集，依 §4 重算為 10。
  3. 同一份檔案連匯三次，每次都是 `changed=true`、`updates=1`。
- **原因**：鍵的最後一段是整列文字，`"5" > "10"`，檔案那份每次都贏，寫入後又重算回 10。反例的重算是我用 SQL 照 §4 公式補的，因為原型沒有這一步。
- **違反**：`docs/rest-api.md:305`「同一份檔案再次預覽、匯入或重送都是 0 新增、0 更新、0 衝突，且不寫入資料」。
- **修在哪一層**：匯入計畫。把 `candidate_count` 放進 `LOCAL_DERIVED_FIELDS`（`project-data-transfer.ts:170`）。衍生值不進鍵，也不比較。
- **重現**（印出 `5`，表示帶 5 的那份勝過 10）：

```sh
node --input-type=module -e "const {merge,OPEN_STATUSES}=await import(process.cwd()+'/docs/experiments/exit-open-requests/merge.mjs');const x={id:'r',projectId:'p',status:'completed',requestedAt:'01',startedAt:'02',completedAt:'03',n:5};console.log(merge(OPEN_STATUSES.knowledge_candidate,{...x,n:10},x).n)"
```

### M5（中）取代鏈 migration 沒有指定時間，用「現在」會蓋掉真正的編輯
- **反例（實測，正本的 `archiveKnowledge`）**：
  1. 兩台都有舊鏈 A←B←C，A 仍有效。
  2. 使用者在 b 編輯 A 的內文，b 升級並封存 A。
  3. a 較晚升級，也封存 A。
  4. b 以 `newer-wins` 匯入 a，A 的內文變回舊的，`updates=1`。
  5. 改用「原本的秩 + 1 ms」，編輯會保留，`updates=0`。
- **違反**：§6 只寫「封存推進版本秩」。直接沿用 `advancedAtSql(…, @now)`（`knowledge-service.ts:294`），機器升級的時間就會勝過使用者的編輯。
- **修在哪一層**：migration。時間用該列秩 + 1 ms，不讀時鐘。
- **還要寫明兩件事**：
  - 是否寫 `knowledge_audit` 的 archived 列。素材 `run-chains.mjs` 會讀它。
  - 是否撤回慣例標記。
  - 建議兩者都照 `archiveKnowledge` 做。
- **重現**：
  1. 用 `twoMachines()` 建 A、B、C，以 SQL 把 A 改回 active，再匯到 b。
  2. b 執行 `updateKnowledge` 改 A 的內文。
  3. b 在 T+5 分、a 在 T+65 分各執行 `archiveKnowledge(db, supersededKnowledge(db,[C]), now)`。
  4. b 以 `newer-wins` 匯入 a，讀 A 的 `body`。

### M6（中）素材驗收在 b3 完成後有兩支跑不起來
- **實測（原型）**：兩支都是 rc=2。
  - `run-upgrade.mjs` 的「settled statement」在已有唯一索引的庫塞兩筆進行中，得到 UNIQUE 失敗。
  - `run-product-cases.mjs`（回補）的 `beforeUpgrade`（`exit-open-requests/world.mjs:198`）只卸一張表的索引。單一 migration 同時管兩張表時，會報 `index … already exists`。
- **違反**：這兩支本來就是 b3 的驗收依據。
- **修在哪一層**：每張表各自一個 migration，素材種資料前先卸掉索引。

### 低風險
| 編號 | 內容 | 建議 |
|---|---|---|
| L1 | `COALESCE` 鍵套到審查表時，既有查詢從 `SEARCH (project_id=?)` 變成掃描整個部分索引（實測 EXPLAIN）。結果不會錯。 | 只有回補需要 `COALESCE`；候選直接用 `project_id`；審查與清理的既有索引不動 |
| L2 | 推回的完成會蓋掉真正的完成：`started_at` 較晚就贏，`completion_pages_json` 由 `[]` 變 NULL（實測，原型）。產品會重算頁面，只失去當時的快照。 | completed 層的秩只看 `completed_at` |
| L3 | 已取消的審查，刪掉未裁決那一項的 Session 後，會被公式推成 completed（實測） | 審查的子列公式排除 cancelled，或寫明接受 |
| L4 | §5 的補引用在預設策略 `merge` 是否執行，沒有寫。§1 的例外只提 §4，照字面就永遠不補。原型沒有做補引用，所以這是讀設計的結論。 | 寫明，並把引用欄排除在 `equalRows` 之外 |
| L5 | schema 31–46 的升級樣本裡沒有任何進行中的請求（實測），測不到收斂。我補種雙份後，16 份在原型上都升級成功，留下的那筆也一致。 | 新增一支補種資料的升級測試 |
| L6 | `MetadataBackfillFailure` 只有 `{sessionId, reason}`，沒有 `not_found` 代碼。 | 沿用 `metadata-backfill-service.ts:904` 的 `"Session was not found."`，並寫明 |
| L7 | §5 選出的引用值不在 planDigest 內（`:3167` 只收 table、id、action、localVersion）。預覽後另一份匯入帶來該請求時，digest 相同但寫入不同（推論）。 | 把選出的引用值納入，或寫入前重算 |

### 重現腳本
```js
// h.mjs
export const R=process.cwd()+'/docs/experiments/';
export const {twoSides,setClock}=await import(R+'exit-request-revival/world.mjs');
export const {TABLES}=await import(R+'exit-request-revival/tables.mjs');
export const {ProductMachine,twoMachines,insertRow}=await import(R+'exit-open-requests/world.mjs');
export const {openRow,TARGETS,consolidation}=await import(R+'exit-open-requests/index.mjs');
let t=Date.UTC(2030,0,1,8); export const tick=(n=1)=>{setClock(t+=n*60000);return new Date(t).toISOString()}; tick();
export const how={strategy:'newer-wins',entry:'bundle'};
export const verdict=(m,id,it)=>m.machine.store.submitAgentReviewVerdicts({requestId:id,idempotencyKey:'s',verdicts:[{itemKind:it.itemKind,itemId:it.id,verdict:'confirm',reason:'F'}]});
```
```js
// a.mjs（M1）
import {twoSides,TABLES,tick,how,verdict} from './h.mjs';
const {a,b}=twoSides(TABLES.agent_review); a.session('p1'); tick(); const id=a.create('p1','k'); tick();
const it=a.machine.store.getAgentReviewContext({requestId:id}).items.find(i=>i.state==='open'); tick(); verdict(a,id,it);
const f=a.file(), full=structuredClone(f);
f.tables.agent_review_requests=f.tables.agent_review_requests.filter(r=>r.id!==id);
for(const c of ['agent_review_request_items','agent_review_submissions']) f.tables[c]=f.tables[c].filter(r=>r.request_id!==id);
tick(); console.log('today',b.preview(full,how).conflicts.session_decisions);
console.log('commit1',b.import(f,how).conflicts.session_decisions,b.machine.db.prepare('select count(*) n from session_decisions where id=?').get(it.id).n);
```
```js
// b.mjs（M2）
import {ProductMachine,insertRow,openRow,TARGETS,consolidation,setClock} from './h.mjs';
for(const timeout of [true,false]){ const m=new ProductMachine(); m.addProject('p1'); const p=m.projects.p1.id; setClock(Date.UTC(2030,0,1,8,20));
insertRow(m.db,openRow('old',p,{status:'pending',asked:1})); insertRow(m.db,openRow('new',p,{status:'processing',asked:5,read:6}));
if(timeout) m.timeOut(); m.db.exec(consolidation(TARGETS.metadata_backfill));
console.log(timeout,m.db.prepare("select id||':'||status x from metadata_backfill_requests order by id").all().map(r=>r.x).join(' ')); }
```

## 可以拿掉的機制

| 機制 | 判斷 | 依據 |
|---|---|---|
| §1 狀態順序 | **拿掉** | 拿掉後兩支 `run-model` 全綠。`run-join` 45 綠 2 紅，看到的紅是層 0 內 processing→failed 同秩，而層 0 的列依 §2 不會被比較 |
| §1 整列文字 | **保留**，扣掉衍生欄 | 再拿掉它，可交換性就紅 |
| §3 逾時步驟 | **拿掉** | M2 |
| §3 審查與清理的新索引 | **拿掉** | 既有索引已足夠（L1） |
| `OpenRequests`、`orderOpenRequests` 與 `OPEN_REQUEST_STATUSES` 的佔位用途 | **拿掉** | 匯入不再新增進行中的列，不需要排隊佔範圍 |
| §4 三個使用處 | **縮成兩處**加升級的 SQL | 檔案端與寫入端用同一個函式 |
| §5 的列表 | **拿掉** | 由 `PRAGMA foreign_key_list` 走閉包，素材的 15 項全部推得出來，另多 3 項是複合外鍵的 `request_id`。完成證據推不出來，仍要宣告 |
| 未帶入數量進 planDigest | 可能多餘 | 它只由檔案決定（推論） |

## 會紅的測試名單

原型跑完 storage 全部 24 個分片，以及 mcp、server、web、core、schema。會紅的 20 個 storage 檔在正本上 369 項全綠，mcp 那一項在正本上也綠。

### 契約變更：§2 不帶進行中的列
| 測試 | 會紅的項目 |
|---|---|
| `import-open-requests` | 「adds one of two in the same file…」「keeps the local one…」，共 8 項 |
| `import-open-request-scope` | 「adds one of the two open requests」6、「keeps the local open request」6、「replaces a cancelled request」6、「keeps a request for all projects…」2、「adds none where… two open ones」2（後兩組也牽涉 §3） |
| `import-plan-equals-writes` | 11 項：older open copy of a request closed here、held scope is named as taken、stored request reopens before a new one、open request takes the file's newer open state，以及「does not reopen beside」7 項（審查 3、回補 2、清理 2） |
| `agent-review` | 「exports and imports requests, submissions and items with their attribution」 |
| `project-data-transfer` | 「rejects cleanup imports with cross-project references or duplicate active requests」 |
| `report-versions` | 「merges two machines that completed one request…」 |
| `time-hashes-from-1-7` | 「stay current when a 1.7 export…」× 2 |
| `import-carry-created-project` | 「a review item merged…」4、「two projects of the file made one…」2 |
| `mcp/response-size` | 「returns an imported item whose long source identity outgrows the budget alone…」 |

最後四個檔只是借進行中的請求當載體。要改的是夾具的共享方式，原本的斷言要保留。

### 契約變更：§3 唯一索引（測試自己種了兩筆進行中）
- `knowledge-candidates`「does not open another request while one is already open」
- `metadata-backfill-lifecycle`「answers with the newest open request of a scope an earlier version left two in」
- `request-list-cursor`「shows a project's context the five newest open requests…」
- `project-deletion`「backs up first, deletes related and cross-project data atomically…」

### 契約變更：§4 補完成
- `session-deletion-two-databases`「does not bring the Session… back from an unchanged copy (newer-wins)」。夾具種了「pending 但已有候選」的請求，§4 認定它已完成，所以多 1 筆更新。夾具應改成 completed，斷言不變。

### 新 migration 的帳本與夾具（要更新，不是放寬）
- `version-rank-scan`「is in the ledger」。
- `session-list-plans`「names indexes only through the list…」：新索引只有被讀取點名時才放進 `NAMED_READ_INDEXES`。
- `schema-migrations` 11 項：縮減夾具缺表，從 schema 12、22–29 升級，加上 raw content hashes、custom periods、nextSteps。
- `schema-migration-67`、`checkout-migration`、`git-checkout-root`「undone…」：還原輔助函式要會卸新索引。
- `packages/storage/bench/work-baseline.json`：每多一個 migration 都會動，要重新記錄（讀碼，未跑）。

### 不該紅
- `query-contract-inventory`：是原型寫了 `SELECT *` 造成的，實作要避免。
- 串流入口的「review completed by its last item, then open again」（素材）：是原型沒讀到 `outcome` 欄造成的。
- schema 31–46 升級樣本、server（1221 過、15 跳過）、web 802、core 與 schema 326、`tests/redesign/fixed` 30、mcp 其餘項目：全綠。實作後若變紅，就是缺陷。
- 種請求的 bench 夾具（`synthetic-scale.mjs`、`synthetic-window.mjs`）只種 completed，不會撞新索引（讀碼）。

預覽多一個「未帶入」欄位後，server 的 `staged-import`、web 的預覽測試和 storage 的預覽相等測試還會跟著變。原型沒有這個欄位，所以沒有測到。

## 給實作者的清單

**建議的 commit 切法**
1. §5 引用，加上 §4 匯入端與 completed 層的鍵。
2. §1、§2，連同預覽欄位與 digest。
3. 請求表 migration，每張表各自一個。候選索引必須在第 2 步之後，否則匯入會撞 UNIQUE。
4. requestId 範圍（獨立）。
5. 取代鏈 migration（獨立）。

**`packages/storage/src/project-data-transfer.ts`**
| 位置 | 要做的事 |
|---|---|
| `:170` `LOCAL_DERIVED_FIELDS` | 加入 `candidate_count` |
| `:219` `EXTRA_PLANNER_COLUMNS` | 加入 `outcome`、`decided_at`、`created_at`，或改用 `hydrateRow`。整列文字也要完整的列，否則串流入口會漏判 |
| `:299`、`:1042`、`:1082`、`:2877` | 移除佔位機制 |
| `:608` `normalizeReportRows` | 舊檔報告的 pending、processing 在規劃前就被改成 failed，會繞過 §2；先後要寫明 |
| `:972` `equalRows` | 排除引用欄 |
| `:2210` `planExistingRow` | 換成全序 max |
| `:2408` `normalizeLegacyCleanupRows` | 依 M3 定案 |
| `:3058`、`:3167` digest | 納入選出的引用值；補完成要先列入計畫再算 |
| `:3336`、`:3456` `completeRequestsOfSummaries` | 改成規劃前的同一個函式。今天是規劃後才寫，預覽會少算 |

檔案裡每一列在預覽都要有去向，不能在規劃前默默丟掉。原型這樣做，`run-preview` 紅了 20 項。

**五張表的寫入點（自行搜尋）**
| 檔案 | 行 |
|---|---|
| `metadata-backfill-repository.ts` | 44 |
| `metadata-backfill-service.ts` | 516、666、782、794、864 |
| `agent-review-service.ts` | 598、657、830、1306、1831；引用欄 784、793、1359、1388 |
| `outstanding-cleanup-service.ts` | 705、928、1090 |
| `knowledge-candidates.ts` | 452、584、617、803、906 |
| `report-synthesis-service.ts` | 469、874、960、1035、1249 |
| `report-synthesis-request-repository.ts` | 42 |
| `project-data-transfer.ts` | 3339、3424、3437 |
| `project-deletion-service.ts` | 約 478–529（先刪請求，再刪專案） |
| `database-initialization.ts` | 141–169 |
| `schema-migrations.ts` | 678、1546、1718、1846 |
| `session-deletion-service.ts` | 刪審查項目、清候選的 `session_id` |
| `session-decision-service.ts` | 356（清引用） |

沒有找到直接改請求表 `project_id` 的地方。

**預覽欄位波及**：`packages/core/src/index.ts:4867`、`apps/server/src/cli-core.ts:255、325、332、747`、web 的 `BackupSection.vue` 與相關 store 和 locale、`docs/rest-api.md:305`、`docs/testing.md`。

## 根因
1. **切分依章節，不依資料相依**：§2 拿掉父列，§5 處理子列的引用，兩者分開就會斷（M1）。
2. **衍生值被當成事實**：`candidate_count` 和引用欄可以重算，卻進了比較（M4、L4）。
3. **讓時鐘參與歷史判定**：逾時與「現在」都讓結果取決於何時升級（M2、M5）。
4. **同一詞兩個時點**：`awaiting_review` 改寫前是進行中，改寫後是完成（M3）。

## 公式與演算法
- **合併**：`鍵 = (層, 秩, 去掉衍生欄的整列文字)`。completed 層的秩只取 `completed_at`，其餘取三個時間的最大值。
- **收斂**：`留下(範圍) = max(requested_at, id)`，不讀時鐘。
- **取代鏈封存時間**：`updated_at' = 秩 + 1 ms`。
- **取代鏈（線性遞迴 SQL）**：隨機測 2500 個圖，其中 1293 個有封存對象，與 `supersededKnowledge` 0 差異。環例得到 `{a, b, c}`；兩萬筆長鏈 107 ms。

```sql
WITH RECURSIVE
 link(id,prev) AS MATERIALIZED (SELECT k.id,p.id FROM knowledge k JOIN knowledge p ON p.id=k.supersedes_id AND p.project_id=k.project_id),
 ends(id) AS (SELECT k.id FROM knowledge k WHERE NOT EXISTS (SELECT 1 FROM link l WHERE l.id=k.id)
   UNION SELECT l.id FROM ends e JOIN link l ON l.prev=e.id),
 looping(id,prev) AS MATERIALIZED (SELECT id,prev FROM link WHERE id NOT IN (SELECT id FROM ends)),
 walk(start,id) AS (SELECT id,prev FROM looping UNION SELECT w.start,l.prev FROM walk w JOIN looping l ON l.id=w.id),
 behind(id) AS (SELECT l.prev FROM link l JOIN knowledge k ON k.id=l.id WHERE k.status='active'
     AND NOT EXISTS (SELECT 1 FROM walk w WHERE w.start=l.id AND w.id=l.id)
   UNION SELECT l.prev FROM behind b JOIN link l ON l.id=b.id)
SELECT id FROM knowledge WHERE status='active' AND id IN (SELECT id FROM behind) ORDER BY id
```

## 同類搜尋
```sh
grep -rn "review_requests\|cleanup_requests\|candidate_requests\|backfill_requests\|synthesis_requests" --include=*.ts --include=*.mjs packages/*/src apps/*/src scripts | grep -E "INSERT|UPDATE|DELETE"
grep -rnE "SET[^;]*project_id *=" packages/storage/src apps/*/src
grep -rnlE "INSERT INTO (agent_review_requests|outstanding_cleanup_requests|knowledge_candidate_requests|metadata_backfill_requests|report_synthesis_requests)" tests scripts packages/storage/bench
grep -nE "CREATE UNIQUE INDEX.*open" packages/storage/src/schema*.ts
```
- 同類衍生值：只有候選請求的 `candidate_count` 依設計由子列重算。`item_count` 沒有列入重算，若日後要重算，也要排除在鍵外。
- 同類缺口：候選認領（`knowledge-candidates.ts:452`）的 UPDATE 只有 `WHERE id = ?`，沒有狀態條件。這是毫秒級窗口，只列為限制；順手加 `AND status IN (…)` 即可。

## 四問
- **根因**：上面四條，都在設計層。
- **同類**：已自行搜尋寫入點、引用欄、衍生欄與種資料的測試。
- **公式**：合併、收斂、補完成、取代鏈都能寫成公式。§5 由外鍵宣告推出。
- **有沒有動測試**：沒有。產品、測試、基準都沒有改；`git status` 為空，HEAD 仍是基準。

## 主張分級

| 主張 | 結果 | 級別 |
|---|---|---|
| 1 合併版無矛盾 | **不成立**（M2、M3、M4、L4） | 實測；L4 讀設計 |
| 2 migration 順序 | 補完成→收斂→索引必須照順序，取代鏈獨立；16 份樣本補種後成功 | 實測 |
| 2 途中失敗整個退回 | 成立（單一交易） | 讀碼 |
| 3 專案刪除、全域請求、既有索引 | 成立，新規則不會撞 UNIQUE | 讀碼；全域收斂為實測 |
| 4 寫入點 | 沒有找到直接改 `project_id` 的地方；`failed` 用同一個 id 重開屬於設計已涵蓋 | 讀碼 |
| 5 同檔重匯零寫入 | **不成立**（M4） | 實測 |
| 5 digest 唯一 | 有缺口（L7） | 推論 |
| 6 引用補上 | 只動 `data_revision`；注意清單指紋不含引用欄 | 讀碼 |
| 7 FTS 與觸發器 | 同步，封存會寫 `search_dirty` | 實測 |
| 7 封存的時間、稽核與慣例 | **不完整**（M5） | 實測 |
| 8 commit 切分 | **不成立**（M1） | 實測 |
| 9 測試名單 | 原型實測；工作量帳本與預覽欄位波及是讀碼 | 混合 |

## 反例嘗試
**沒有打破的**
- 途中失敗留下半套；專案刪除撞 UNIQUE；匯入後同範圍出現兩筆進行中（§2 之後匯入不會新開請求）。
- 取代鏈 SQL 與既有函式不一致（2500 圖）；外鍵閉包漏掉素材列出的引用（0 漏）。
- 補種雙份進行中後，不同 schema 的升級結果不同（16 份一致）。

**我自己推翻的**
- 原以為 `merge` 策略下「引用沒補上」會多出 1 筆衝突。正本不帶引用問題時也有同樣的衝突，不能當證據，所以從中降為低（L4）。
- 審查索引套 `COALESCE` 原列為中。實測只是查詢計畫退化，結果不錯，降為低（L1）。

## 與前例的差異
- **Oban**：唯一性依狀態集合定義，建索引前先去重。b3 相同，差別是 b3 有兩台離線的資料庫，所以還需要匯入規則。Oban 曾因狀態集合漏列 `retryable` 出現重複，這支持候選把 `failed` 算進行中。
- **SQLite 運算式索引**：查詢必須逐字使用同一個運算式才會走索引，這是 L1 的依據。
- **CRDT（join-semilattice、LWW）**：合併要對全部狀態可交換、可結合、冪等。衍生值應在合併後重算，這是我的推論，來源沒有直接談到。
- **migration 時間戳與 LWW**：沒有找到直接對應的前例，M5 靠實測。

## 前例搜尋紀錄
- 查詢：Oban unique jobs states、先去重再建唯一索引｜領域：工作佇列（[Oban v2.20](https://oban.hexdocs.pm/v2-20.html)、[Pro 1.5.0 討論](https://elixirforum.com/t/oban-pro-1-5-0-migration-locked-our-production-table/70020)、[狀態漏列討論](https://elixirforum.com/t/oban-smart-engine-stalls-broken-postgresql-listen-channel/74453)）
- 查詢：SQLite partial unique index、index on expression｜領域：資料庫索引（[partialindex](https://sqlite.org/partialindex.html)、[expridx](https://www.sqlite.org/expridx.html)、[createindex](https://sqlite.org/lang_createindex.html)）
- 查詢：state-based CRDT merge 與 derived value｜領域：分散式資料（[1410.2803](https://arxiv.org/pdf/1410.2803)、[CRDT turtles](https://jhellerstein.github.io/blog/crdt-turtles)）
- 查詢：migration 時間戳與 last-write-wins｜領域：離線同步（[PowerSync](https://docs.powersync.com/handling-writes/custom-conflict-resolution)，沒有直接對應）
- 查詢：recursive CTE 在 functional graph 找環｜領域：圖演算法（[Yugabyte](https://docs.yugabyte.com/stable/api/ysql/the-sql-language/with-clause/traversing-general-graphs/undirected-cyclic-graph/)、[SQLite forum](https://sqlite.org/forum/forumpost/febcd6c922?t=c)，沒有直接對應）
- 素材 README 已有的 River、Oban、Kubernetes、Akka、Temporal 只引用，沒有重查。

## 未查
- 沒有跑：工作量帳本與其他 bench、e2e、`tests/scripts`、`tests/stress`、`tests/shared`，以及 desktop、agent-setup、project-policy 的測試。
- 沒有跑：素材的 `run-mutants`、`run-product-sequences`、`exit-upgrade-writes` 各腳本。
- §5 補引用、預覽「未帶入」欄位和 L7 沒有實作，所以沒有實測。
- 沒有測 Node 24，也沒有測大量資料下 migration 的耗時。
- **資源限制有超出**：部分測試分片超過 60 秒（最長約 120 秒），收尾時也短暫同時跑了三支。結果沒有因此出現逾時或不穩定的失敗。
