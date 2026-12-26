# 雲端紅隊 匯入新舊 實作

**H 0 M 3 L 4**，結論：**修後合併**。

- **M2 是這輪造成的退步**，改一個比較符號就好，必須修。
- **M1、M3 在起點就有**，但和這輪的主張或 CHANGELOG 的說法相反。M1 建議一起修。M3 只在時鐘落後時發生，沒有比起點差；要修或列為已知限制，由你們裁定。
- 主線成立：真實資料庫隨機歷史 910 段，遺失、錯蓋、未回報的不收斂都是 0。同一支程式在起點抓到遺失 41、錯蓋 35（130 段，無時鐘偏差）。

環境是 Node 26.15.1（已核對 SHASUMS256）。四個版本都是真的建置：基準、起點、1.7.36、1.6.86。沒有改產品檔，沒有推送。

---

## M1 重存相同內容也讓版本前進，蓋掉另一台真正的修改（起點就有）

**被打破的主張**
- 「內容沒變 ⟹ 版本不變」。
- 「只有一台真的改過 ⟹ 互相匯入後兩台都是改過的那份」。

**位置**：`packages/storage/src/session-record-service.ts`
- `applySummary`（約 999 行）與 `applyWorkSummary`（約 1291 行）不比較內容，直接 `touchSession(content: true)`。
- 標題、驗證、metadata 都有比較，只漏這兩處。

**反例**
1. A、B 從同一份出發。
2. B 在第 1 小時改標題。
3. A 在第 2 小時用新的 `idempotencyKey` 重送一字不差的摘要，或相同的 outcomes、decisions。
4. 互相匯入（`newer-wins`）後，**兩台都是舊標題**，而且沒有回報衝突。

**結果**
- bundle 與 stream 兩條路徑都一樣，起點也一樣。
- 隨機歷史加入「重存相同內容」後（260 段），遺失 8、錯蓋 19。版本被無故推進的只有摘要與工作摘要這兩種寫入。

**反證嘗試**：網頁編輯器只送改過的欄位，碰不到。REST 與 MCP 的摘要更新用同一個函式，碰得到。

**最小修法**
- `applySummary` 改成 `content: applied.value !== storedSummary`。
- `applyWorkSummary` 改成 `content: JSON.stringify(appliedWorkSummary) !== currentRow.work_summary_json`。
- 我在建置檔上試過，上述反例全部變正確，但沒有跑完整測試。
- 只改決策來源（`origin`）、文字不變時，決策列會變但工作紀錄內容不變。修的時候要一併決定這種情況算不算前進。

重現：`node noop.mjs base`、`node noop.mjs start`（全文在後面）。

## M2 升級留下「完成時間」當內容時間，沒改過的那份蓋掉修改（這次造成的退步）

**被打破的主張**：「升級後判斷不變」，以及「只有一台真的改過……」。

**位置**：`packages/storage/src/schema-migrations.ts` 第 2907 行，migration 78 的 `WHERE content_updated_at < updated_at`。

**根因**
- migration 42 回填內容時間時，把 `completed_at` 也放進 `MAX(...)`。
- 舊版允許完成時間比伺服器時間晚最多 5 分鐘，所以回填值可能**大於** `updated_at`。
- migration 78 只清「小於」的，這個值就留下來，成為版本。起點比的是 `updated_at`，不受影響。

**反例（1.6.86 真的寫出資料庫）**
1. A 建立紀錄，完成時間填 +4 分，B 匯入一份。
2. A 在 +1 分只建立連結。
3. B 在 +2 分改標題。
4. 兩台升級後互相匯入，**兩台都是舊標題**。

**結果**

| 路徑 | 基準 | 起點 |
|---|---|---|
| 1.6.86 → 新版，兩台都升級 | 錯蓋 | 正確 |
| 1.6.86 → 1.7.36 → 新版，兩台都升級 | 錯蓋 | 未測 |
| 1.6.86 匯出檔匯入已升級的資料庫 | A 仍是舊標題，B 正確，沒有收斂 | 正確 |
| 對照：完成時間不提前 | 正確 | 正確 |

**反證嘗試**：影響範圍限於 migration 42 回填過、完成時間超前，之後沒有再改內容的紀錄。時間窗最多約 5 分鐘，所以評 M，不評 H。

**最小修法**
- `<` 改成 `<>`。兩者相等時版本本來就相同，不等時一律回到 `updated_at`，和 1.7 的判斷一致。
- 試過後 36 個舊版案例全部正確。
- 我另外試過「全部清空」的寫法，`schema-migrations` 與 `upgrade-samples` 兩份測試會失敗。`<>` 版本沒有跑這兩份，期望值可能要跟著看。

重現：`node old.mjs v1686 base`、`node old.mjs v1686 start`、`node old.mjs v1686 base v1736`。

## M3 內容相同就略過時沒有取較晚的版本，之後的修改仍可能輸（起點就有，需要時鐘落後）

**被打破的說法**：CHANGELOG 的「修改工作紀錄一定排在手上那一版之後，即使這台電腦的時鐘比較慢」。

**位置**：`packages/storage/src/project-data-transfer.ts` 的 `sameComparableColumns`（約 1048 行）。一邊沒有內容時間時判為相同並略過，本機版本停在較早的時間。

**反例**
1. 1.7.36 的 A 在第 4 小時只建立連結，兩台升級後 A 的版本是第 4 小時，B 是第 0 小時。
2. B 匯入 A，判為相同而略過。
3. B 的時鐘慢 3 小時，此時改標題，版本寫成第 3 小時。
4. 再互相匯入，**B 的修改消失**。

**反證嘗試**：時鐘正常時結果正確。起點在同樣情況也會遺失，所以符合「不比現在差」。

**最小修法**：內容相同而檔案的版本較晚時，仍把內容時間推到較晚的那個。不修的話，把這個情況寫進已知限制，並改 CHANGELOG 那一句。

重現：`node skew.mjs`。

## L

- **L1**：`saveSessionEdits` 一次存多個欄位，會前進好幾次。一次存四個欄位，內容時間是現在 +3 毫秒，不是 `max(現在, 版本+1)`。`touchSession` 註解說的「每個交易一次」不成立。
- **L2**：匯入較新的內容時，本機 `updated_at` 會倒退（實測 02:00 → 01:00）。讀 `updated_at` 的總覽「有更新過」可能因此漏掉本機較晚的連結。起點不會這樣，因為起點會保留本機那份。
- **L3**：`tests/storage/schema-migrations.test.ts:247` 的註解指向 `content-time-upgrade.test.ts`，這個檔案不存在，實際是 `session-content-time.test.ts`。
- **L4**：有兩種錯版現有測試抓不到，見第 9 項。

---

## 逐項結果

### 1. 寫入對照

| 寫入 | 該前進 | 實際 | 查法 |
|---|---|---|---|
| finalize 新增 | 起始值 | 內容時間＝建立時間 | 讀碼 |
| finalize 就地補完 | 是 | 是；時鐘慢 3 小時仍排在後面 | 實測 |
| 摘要附加、取代 | 內容有變才是 | **一律前進（M1）** | 實測 |
| 工作摘要（含決策、待辦文字） | 內容有變才是 | **一律前進（M1）** | 實測 |
| 標題、驗證 | 有變才是 | 正確 | 實測 |
| metadata 各欄、檔案來源 | 有變才是 | 正確 | 實測 |
| 確認空清單 | 是 | 正確 | 現有測試＋舊版案例 |
| 作廢、還原 | 是 | 正確 | 實測 |
| 連結、佐證、佐證作廢、待辦狀態 | 否 | 不前進 | 實測 |
| 圖表、報告 | 否 | 不前進 | 讀碼（圖表）、現有測試（報告） |
| 匯入 | 取檔案的版本 | 正確；例外見 M3 | 實測 |
| 升級 | 不變 | **M2** | 實測 |
| 還原備份、專案改名或搬路徑 | 不動該欄 | 不動 | 讀碼 |
| 遮蔽 | 例外 | 不前進 | 讀碼 |

### 2. `contentDiffers`
- 目前沒有漏欄位，程式核對結果是空集合。
- 但 `as readonly (keyof SessionRow)[]` 的轉型會藏住未來的遺漏：兩邊都讀到 `undefined`，會判成相同。
- 不靠人記的檢查：斷言 `PROJECT_DATA_EXPORT_COLUMNS.sessions − {content_updated_at} − SESSION_UNCOMPARED_COLUMNS ⊆ sessionColumns()`。

### 3. 隨機歷史
兩台與三台各半，兩條路徑、兩種策略，真值由測試自己維護。

| 版本 | 時鐘 | 段數 | 修改 | 匯入 | 遺失 | 錯蓋 | 未回報的不收斂 | 兩邊都回報衝突 |
|---|---|---|---|---|---|---|---|---|
| 基準 | 無偏差 | 520 | 3,169 | 11,231 | 0 | 0 | 0 | 16 |
| 基準 | ±2 小時 | 390 | 2,344 | 8,413 | 0 | 0 | 0 | 0 |
| 基準＋重存相同內容 | 無偏差 | 130 | 800 | 2,705 | 5 | 8 | 0 | 6 |
| 基準＋重存相同內容 | ±2 小時 | 130 | 824 | 2,673 | 3 | 11 | 0 | 0 |
| 起點 | 無偏差 | 130 | 780 | 2,818 | 41 | 35 | 0 | 10 |
| 起點 | ±2 小時 | 130 | 771 | 2,800 | 26 | 44 | 0 | 0 |

我看過樣本的衝突，都是兩台在同一毫秒各自修改。

### 4. 舊版升級與匯出檔
- 舊版案例有檔案後連結、分支後佐證、只改來源、確認空清單、開始時間後連結、驗證後連結、作廢後連結。
- 1.7.36、1.6.86、1.6.86→1.7.36 三條路線都正確，只有 M2 那一例失敗。
- 1.6.86 的 schema 是 31。

### 5. 中途殺行程
- 20,000 筆工作紀錄加一頁 30 段的知識頁，15,000 筆需要清空。大量資料是用 SQL 複製 1.7.36 的真實列。
- 10 個時間點 `SIGKILL`，資料庫只停在升級前（46）或升級後（78），完整性檢查都通過，重開後與未中斷的結果相同。
- 升級時間約 0.82～0.98 秒，起點 0.73～0.97 秒，看不出差別。
- 頁面指名要核對的段落，升級前後相同。

### 6. 內容時間在最後一刻
- MCP：標題、摘要、工作摘要、metadata、驗證、作廢、就地補完，都回 `isError` 與中文說明，沒有寫入任何資料表。MCP 只有文字，沒有錯誤碼。
- REST：標題、摘要、metadata、驗證、作廢都回 409 `conflict`，沒有寫入。
- CLI：讀碼後沒有會修改工作紀錄內容的指令。
- 連結與佐證仍可寫入，符合規則。
- `integer overflow`：轉換只包住那一句寫入，在標題寫入處造出的溢位沒有被誤認。沒有找到誤認的反例。

### 7. 改過的既有測試
- 都是裁定的直接結果，沒有看到為了過關而放寬。大多是測試直接改 `updated_at` 造版本，現在同時設定內容時間。
- `report-source-states` 把原故事改成真的修改，並另外補上「只連結不會蓋掉」。
- `stored-times` 的比較補值合理。
- `schema-migrations` 只有註解問題（L3）。它的樣本沒有涵蓋「內容時間大於最後變動時間」。

### 8. 讀者

| 讀者 | 結果 |
|---|---|
| 整理請求 | 只連結不過期，改標題會過期，只改開始時間不過期（已知限制） |
| 補建待辦、決策集合 | 隨機歷史中待辦文字與保留的摘要一致；決策集合只讀碼與跑現有測試 |
| 報告選範圍 | 仍看 `updated_at`，沒有找到使用者看得到的矛盾（讀碼） |
| 總覽「有更新過」 | 看 `updated_at`，受 L2 影響 |

### 9. 原始碼錯版
試了 16 種，抓到 13 種。

| 抓不到的錯版 | 說明 | 缺的測試 |
|---|---|---|
| 決策集合不讀 `updated_at` | 內容時間空白的列會以建立時間比新舊 | 兩台內容時間都空白、決策不同，匯入後決策要跟著較新的摘要 |
| 就地補完不轉換溢位錯誤 | 會回一般錯誤，不是 409。只跑了相關的 10 個 storage 測試檔與 1 個 server 測試檔 | 最後一刻的就地補完要丟 `SessionContentTimeError` |
| 作廢先寫 `voided_at` 再前進 | 只差 1 毫秒，沒有找到錯誤結果，視為等價 | 不需要 |

抓到的 13 種：
- 一律當成有變、漏檔案來源欄、自己的寫入只用現在時間、就地補完只用現在時間。
- 舊檔分界改 77、先清空再落地、不關觸發器、升級全部清空。
- 旁邊的寫入不補值、一邊沒有內容時間也算差異、待辦改用 `updated_at`、預覽直接讀欄位、整理請求加回比時間。

錯版前的基準是 14 個測試檔、360 個測試，全部通過。

---

## 重現程式全文

放在同一個資料夾。`SP` 底下要有各版本的工作目錄 `base`、`start`、`v1736`、`v1686`，都已 `pnpm build`。用 Node 26.15.1 執行。

### lib.mjs
```js
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path"; import { tmpdir } from "node:os"; import { randomUUID } from "node:crypto";
export const SP="/tmp/claude-0/s/829665115349/scratchpad"; // 改成自己的路徑
const Real=globalThis.Date; let off=null;
export const clock={set(ms){off=ms;}, real(){off=null;}};
globalThis.Date=class extends Real{constructor(...a){ if(a.length===0&&off!==null) super(off); else super(...a);} static now(){return off!==null?off:Real.now();}};
export const load=async(w)=>({...(await import(`${SP}/${w}/packages/storage/dist/index.js`))});
export const dbOf=(s)=>s.db;
export const COLS=["project_id","external_session_id","idempotency_key","title","summary","work_summary_json","completed_at","created_at","commit_sha","git_branch","changed_files_json","changed_files_provenance_json","changed_file_changes_json","changed_files_confirmed","verification_json","voided_at","void_reason","started_at","agent_client","agent_model"];
export const sortJson=(v)=>{ if(Array.isArray(v)) return v.map(sortJson).sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:1); if(v&&typeof v==="object") return Object.fromEntries(Object.keys(v).sort().map(k=>[k,sortJson(v[k])])); return v;};
export function said(s,id){const r=dbOf(s).prepare(`SELECT ${COLS.join(",")} FROM sessions WHERE id=?`).get(id); r.changed_files_provenance_json=JSON.stringify(sortJson(JSON.parse(r.changed_files_provenance_json||"[]"))); return JSON.stringify(r);}
export const raw=(s,id)=>dbOf(s).prepare("SELECT * FROM sessions WHERE id=?").get(id);
export function rng(seed){let a=seed>>>0;return()=>{a=(a+0x6D2B79F5)|0;let t=Math.imul(a^(a>>>15),1|a);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296;};}
export function tmp(){return mkdtempSync(join(tmpdir(),"rt-"));}
export function importVia(mod,store,bundle,strategy,path,dir){
  if(path==="bundle"||!mod.readProjectDataImportBytes) return store.importProjectData({bundle:structuredClone(bundle),strategy});
  const inp=mod.readProjectDataImportBytes(Buffer.from(JSON.stringify({bundle,strategy})),{envelope:"request",spillPath:join(dir,`i-${randomUUID()}.spill`)});
  try{return store.importProjectData(inp);}finally{inp.dispose?.();}
}
export {mkdirSync,rmSync,join,randomUUID};
```

### noop.mjs（M1）
```js
import {load,clock,said,raw,tmp,importVia,mkdirSync,rmSync,join} from "./lib.mjs";
const W=process.argv[2]??"base", mod=await load(W); const T=Date.UTC(2026,5,1), H=3600e3;
const prov=[{path:"src/0.ts",sources:["git"]},{path:"src/1.ts",sources:["agent"]}];
const cases={
 "PATCH summary, same text":(s,id)=>s.updateSessionSummary({sessionId:id,idempotencyKey:"n",mode:"replace",summary:raw(s,id).summary}),
 "work summary, same outcomes":(s,id)=>s.updateSessionWorkSummary({sessionId:id,idempotencyKey:"n",mode:"patch",workSummary:{outcomes:["o"]}}),
 "work summary, same decisions":(s,id)=>s.updateSessionWorkSummary({sessionId:id,idempotencyKey:"n",mode:"patch",workSummary:{decisions:[{text:"d0",origin:"agent_autonomous"}]}}),
 "same title":(s,id)=>s.updateSessionTitle({sessionId:id,title:raw(s,id).title}),
 "provenance, other order":(s,id)=>s.updateSessionMetadata({sessionId:id,changedFiles:["src/0.ts","src/1.ts"],changedFilesMode:"replace",changedFilesProvenance:[...prov].reverse()}),
 "same verification":(s,id)=>s.updateSessionVerification(id,JSON.parse(raw(s,id).verification_json)),
 "link only (control)":(s,id,o)=>s.linkSessions({sessionId:id,relatedSessionId:o,relation:"related",linked:true}),
};
for(const [name,f] of Object.entries(cases)) for(const path of ["bundle","stream"]){
 const dir=tmp(),root=join(dir,"orchard"); mkdirSync(root); clock.set(T);
 const a=new mod.WorkIntelligenceStore(":memory:"),b=new mod.WorkIntelligenceStore(":memory:");
 const p=a.addProject("Orchard",root); a.updateProject(p.id,{status:"tracked"});
 const mk=k=>a.finalizeSession({projectRoot:root,idempotencyKey:k,title:"T",summary:"S",changedFiles:["src/0.ts","src/1.ts"],changedFilesProvenance:prov,verification:{status:"passed"},workSummary:{outcomes:["o"],scope:[],decisions:[{text:"d0",origin:"agent_autonomous"}],verification:[],nextSteps:["n0"]}}).session.id;
 const id=mk("1"),o=mk("2"); b.importProjectData({bundle:a.exportProjectData({type:"all"})}); b.updateProject(p.id,{status:"tracked"});
 clock.set(T+H); b.updateSessionTitle({sessionId:id,title:"B 真的修改"});
 clock.set(T+2*H); const s0=said(a,id),r0=raw(a,id).content_updated_at; f(a,id,o); const same=s0===said(a,id), moved=r0!==raw(a,id).content_updated_at;
 clock.set(T+3*H); const fa=a.exportProjectData({type:"all"}),fb=b.exportProjectData({type:"all"});
 importVia(mod,b,fa,"newer-wins",path,dir); importVia(mod,a,fb,"newer-wins",path,dir);
 console.log(W,path,name,"| 內容相同:",same,"| 內容時間前進:",moved,"| 同步後 A:",raw(a,id).title,"B:",raw(b,id).title);
 a.close();b.close();rmSync(dir,{recursive:true,force:true});
}
```
（原檔另有三個「重送檔案清單」案例，因為產品會把來源改記為 agent，內容真的有變，不算反例，已省略。）

### old.mjs（M2 與第 4 項）
```js
// node old.mjs <舊版> <新版> [中間版]
import {load,clock,said,raw,tmp,importVia,mkdirSync,rmSync,join} from "./lib.mjs";
const [,,OLD,NEW,MID]=process.argv; const old=await load(OLD),neu=await load(NEW),mid=MID?await load(MID):null; const T=Date.UTC(2026,5,1),H=3600e3,M=60e3;
const meta=(s,id,x)=>s.updateSessionMetadata({sessionId:id,...x});
const link=(s,id,o)=>s.linkSessions({sessionId:id,relatedSessionId:o,relation:"related",linked:true});
const title=(s,id,x)=>s.updateSessionTitle({sessionId:id,title:x});
const std=(real,side)=>({b:[[1*H,(s,id)=>title(s,id,"B h1")]],a:[[2*H,real],...(side?[[3*H,side]]:[])],want:"A"});
const cases={
 "1 檔案後連結":std((s,id)=>meta(s,id,{changedFiles:["src/a.ts"],changedFilesMode:"replace"}),link),
 "2 分支後佐證":std((s,id)=>meta(s,id,{git:{branch:"right"}}),(s,id)=>s.attachEvidence({sessionId:id,kind:"test",reference:"r",summary:"e"})),
 "3 只改檔案來源":std((s,id)=>meta(s,id,{changedFiles:["src/0.ts"],changedFilesProvenance:[{path:"src/0.ts",sources:["git"]}]})),
 "4 確認空清單":{...std((s,id)=>meta(s,id,{changedFiles:[],changedFilesMode:"replace"})),blank:true},
 "5 開始時間後連結":std((s,id)=>meta(s,id,{startedAt:new Date(T-H).toISOString()}),link),
 "6 驗證後連結":std((s,id)=>s.updateSessionVerification(id,{status:"failed",summary:"x"}),link),
 "7 作廢後連結":std((s,id)=>{s.setSessionVoid({sessionId:id,voided:true,reason:"r"});},link),
 "8 A 只在 1 分連結；B 2 分改標題；完成時間 +4 分":{done:4*M,a:[[1*M,link]],b:[[2*M,(s,id)=>title(s,id,"B 真的修改")]],want:"B"},
 "8b 對照：完成時間不提前":{a:[[1*M,link]],b:[[2*M,(s,id)=>title(s,id,"B 真的修改")]],want:"B"},
};
for(const [name,c] of Object.entries(cases)) for(const how of ["升級兩台","舊匯出檔"]) for(const path of ["bundle","stream"]){
 const dir=tmp(),root=join(dir,"orchard"); mkdirSync(root); const open=(m,n)=>new m.WorkIntelligenceStore(join(dir,n+".db"),{backup:{directory:join(dir,"bk-"+n)}});
 try{
 clock.set(T); let a=open(old,"a"),b=open(old,"b"); const p=a.addProject("Orchard",root); a.updateProject(p.id,{status:"tracked"});
 const mk=k=>a.finalizeSession({projectRoot:root,idempotencyKey:k,title:"T",summary:"S",...(c.blank?{}:{changedFiles:["src/0.ts"]}),...(c.done?{completedAt:new Date(T+c.done).toISOString()}:{}),verification:{status:"passed"},workSummary:{outcomes:["o"],scope:[],decisions:[],verification:[],nextSteps:["n0"]}}).session.id;
 const id=mk("1"),o=mk("2"); b.importProjectData({bundle:a.exportProjectData({type:"all"})}); b.updateProject(p.id,{status:"tracked"});
 for(const [t,f] of c.b){clock.set(T+t);f(b,id,o);} for(const [t,f] of c.a){clock.set(T+t);f(a,id,o);}
 const wa=said(a,id),wb=said(b,id);
 let fa=a.exportProjectData({type:"all"}),fb=b.exportProjectData({type:"all"}); a.close();b.close(); clock.set(T+5*H);
 if(mid){a=open(mid,"a");b=open(mid,"b");a.close();b.close();}
 a=open(neu,"a");b=open(neu,"b"); const up=raw(a,id);
 if(how==="升級兩台"){fa=a.exportProjectData({type:"all"});fb=b.exportProjectData({type:"all"});}
 importVia(neu,b,fa,"newer-wins",path,dir); importVia(neu,a,fb,"newer-wins",path,dir);
 const want=c.want==="A"?wa:wb, ok=said(a,id)===want&&said(b,id)===want;
 console.log(ok?"ok  ":"FAIL",`${OLD}->${MID?MID+"->":""}${NEW}`,how,path,name,ok?"":`| A ${raw(a,id).title} B ${raw(b,id).title}`,"| 升級後",up.content_updated_at,up.updated_at); a.close();b.close();
 }catch(e){console.log("ERR",name,how,path,String(e.stack).slice(0,300));} rmSync(dir,{recursive:true,force:true});
}
```

### skew.mjs（M3）
```js
import {load,clock,raw,tmp,importVia,mkdirSync,rmSync,join} from "./lib.mjs"; const T=Date.UTC(2026,5,1),H=3600e3;
const old=await load("v1736");
for(const W of ["base","start"]) for(const skew of [0,-3]) for(const path of ["bundle","stream"]){ const neu=await load(W); const dir=tmp(),root=join(dir,"o"); mkdirSync(root); const open=(m,n)=>new m.WorkIntelligenceStore(join(dir,n+".db"),{backup:{directory:join(dir,"b"+n)}});
 clock.set(T); let a=open(old,"a"),b=open(old,"b"); const p=a.addProject("O",root); a.updateProject(p.id,{status:"tracked"}); const mk=k=>a.finalizeSession({projectRoot:root,idempotencyKey:k,title:"T",summary:"S"}).session.id; const id=mk("1"),o=mk("2");
 b.importProjectData({bundle:a.exportProjectData({type:"all"})}); b.updateProject(p.id,{status:"tracked"});
 clock.set(T+4*H); a.linkSessions({sessionId:id,relatedSessionId:o,relation:"related",linked:true});
 a.close();b.close(); clock.set(T+5*H); a=open(neu,"a");b=open(neu,"b");
 importVia(neu,b,a.exportProjectData({type:"all"}),"newer-wins",path,dir); const seen=raw(b,id);
 clock.set(T+6*H+skew*H); b.updateSessionTitle({sessionId:id,title:"B 在同步後修改"});
 clock.set(T+8*H); const fa=a.exportProjectData({type:"all"}),fb=b.exportProjectData({type:"all"}); importVia(neu,b,fa,"newer-wins",path,dir); importVia(neu,a,fb,"newer-wins",path,dir);
 console.log(W,"B 時鐘偏差",skew,"h",path,"| 第一次同步後 B",seen.content_updated_at,seen.updated_at,"| A:",raw(a,id).title,"B:",raw(b,id).title); a.close();b.close();rmSync(dir,{recursive:true,force:true});}
```

### fuzz.mjs（第 3 項）
用法：`V=1 node fuzz.mjs <版本> <起始種子> <段數> <時鐘偏差 0|1> <重存相同內容 0|1>`

使用的種子（每組 130 段）：
- 基準無偏差：1000、2000、5000、9000。
- 基準有偏差：3000、4000、6000。
- 加重存相同內容：7000（無偏差）、8000（有偏差）。
- 起點：1000（無偏差）、3000（有偏差）、7000（無偏差＋重存）。

```js
import {load,clock,said,raw,rng,tmp,importVia,mkdirSync,rmSync,join,dbOf} from "./lib.mjs";
const [,,W="base",FROM="0",N="150",SKEW="0",NOOP="0"]=process.argv;
const mod=await load(W); const T0=Date.UTC(2026,5,1);
const stats={histories:0,edits:0,noopEdits:0,imports:0,dominant:0,concurrent:0,lost:0,overwritten:0,mergeUnreported:0,noAdvance:0,sideAdvance:0,diverged:0,divergedReported:0,items:0,errors:0}; const samples={};
const note=(k,x)=>{stats[k]++; (samples[k]??=[]).length<3&&samples[k].push(x);};
const rank=r=>Math.max(...[r.created_at,r.content_updated_at??r.updated_at,r.voided_at].filter(Boolean).map(Date.parse));
for(let h=+FROM;h<+FROM+ +N;h++){
 const R=rng(h*7919+13), pick=a=>a[Math.floor(R()*a.length)]; const dir=tmp(), root=join(dir,"orchard"); mkdirSync(root);
 const k=2+(h%2); let t=T0; const skew=Array.from({length:k},()=>+SKEW?Math.round((R()-.5)*4*3600e3):0);
 const stores=[]; const log=[];
 try{
 for(let i=0;i<k;i++) stores.push(new mod.WorkIntelligenceStore(":memory:"));
 clock.set(t); const A=stores[0]; const p=A.addProject("Orchard",root); A.updateProject(p.id,{status:"tracked"}); const ids=[];
 for(let i=0;i<3;i++){ t+=60e3; clock.set(t); const r=A.finalizeSession({projectRoot:root,idempotencyKey:`k${i}`,title:`T${i}`,summary:"S",startedAt:new Date(t-50e3).toISOString(),changedFiles:["src/0.ts","src/1.ts"],verification:{status:"passed"},workSummary:{outcomes:["o"],scope:[],decisions:[{text:"d0",origin:"agent_autonomous"}],verification:[],nextSteps:["n0","n1"]}}); if(r.outcome!=="finalized") throw Error(JSON.stringify(r)); ids.push(r.session.id);}
 const hist=stores.map(()=>Object.fromEntries(ids.map(id=>[id,new Set()])));
 t+=60e3+4*3600e3; for(let i=1;i<k;i++){clock.set(t+skew[i]); stores[i].importProjectData({bundle:A.exportProjectData({type:"all"})}); stores[i].updateProject(p.id,{status:"tracked"});}
 let n=0; const key=()=>`h${h}-${++n}`;
 const edits={
  title:(s,id)=>s.updateSessionTitle({sessionId:id,title:`T ${key()}`}),
  append:(s,id)=>s.updateSessionSummary({sessionId:id,idempotencyKey:key(),mode:"append",summary:`more ${n}`}),
  replace:(s,id)=>s.updateSessionSummary({sessionId:id,idempotencyKey:key(),mode:"replace",summary:`rep ${n}`}),
  work:(s,id)=>s.updateSessionWorkSummary({sessionId:id,idempotencyKey:key(),mode:"patch",workSummary:pick([{nextSteps:["n0",`n ${n}`]},{nextSteps:[`n ${n}`,"n1"]},{decisions:[{text:`d ${n}`,origin:"agent_autonomous"}]},{outcomes:[`o ${n}`]}])}),
  files:(s,id)=>s.updateSessionMetadata({sessionId:id,changedFiles:[`src/${key()}.ts`],changedFilesMode:pick(["merge","replace"])}),
  prov:(s,id)=>s.updateSessionMetadata({sessionId:id,changedFiles:["src/0.ts"],changedFilesProvenance:[{path:"src/0.ts",sources:[pick(["git","agent"])]}]}),
  start:(s,id)=>s.updateSessionMetadata({sessionId:id,startedAt:new Date(T0-1000*(++n)).toISOString()}),
  done:(s,id)=>s.updateSessionMetadata({sessionId:id,completedAt:new Date(T0+3600e3+1000*(++n)).toISOString()}),
  branch:(s,id)=>s.updateSessionMetadata({sessionId:id,git:{branch:`b${++n}`}}),
  verify:(s,id)=>s.updateSessionVerification(id,{status:pick(["passed","failed"]),summary:`v ${key()}`}),
  verifyMeta:(s,id)=>s.updateSessionMetadata({sessionId:id,verification:{status:"failed",summary:`v ${key()}`},changedFiles:[`src/v${n}.ts`]}),
  "void":(s,id)=>s.setSessionVoid({sessionId:id,voided:!raw(s,id).voided_at,reason:"r"}),
 };
 const sides={
  link:(s,id)=>s.linkSessions({sessionId:id,relatedSessionId:pick(ids.filter(x=>x!==id)),relation:"related",linked:R()<.7}),
  evidence:(s,id)=>s.attachEvidence({sessionId:id,kind:"test",reference:`r ${key()}`,summary:"e"}),
  evoid:(s,id)=>{const e=dbOf(s).prepare("SELECT id,voided_at FROM evidence WHERE session_id=?").get(id); if(e) s.setEvidenceVoid({evidenceId:e.id,voided:!e.voided_at,reason:"r"});},
  item:(s,id)=>{const e=dbOf(s).prepare("SELECT id FROM outstanding_items WHERE source_session_id=? AND retired_at IS NULL").get(id); if(e) s.updateOutstandingItemStatus(e.id,pick(["completed","pending","not_needed"]));},
 };
 const noops={
  title:(s,id)=>s.updateSessionTitle({sessionId:id,title:raw(s,id).title}),
  meta:(s,id)=>s.updateSessionMetadata({sessionId:id,changedFiles:JSON.parse(raw(s,id).changed_files_json)}),
  prov2:(s,id)=>{const f=JSON.parse(raw(s,id).changed_files_json);return s.updateSessionMetadata({sessionId:id,changedFiles:[...f].reverse(),changedFilesMode:"replace",changedFilesProvenance:JSON.parse(raw(s,id).changed_files_provenance_json).reverse()});},
  verify:(s,id)=>s.updateSessionVerification(id,JSON.parse(raw(s,id).verification_json)),
  summary:(s,id)=>s.updateSessionSummary({sessionId:id,idempotencyKey:key(),mode:"replace",summary:raw(s,id).summary}),
  work:(s,id)=>s.updateSessionWorkSummary({sessionId:id,idempotencyKey:key(),mode:"patch",workSummary:{outcomes:JSON.parse(raw(s,id).work_summary_json).outcomes}}),
 };
 const sup=(a,b)=>[...b].every(x=>a.has(x));
 const doImport=(x,y,strategy,path)=>{
  const bundle=stores[x].exportProjectData({type:"all"}); clock.set(t+skew[y]);
  const B=Object.fromEntries(ids.map(id=>[id,[said(stores[x],id),said(stores[y],id)]]));
  const res=importVia(mod,stores[y],bundle,strategy,path,dir); stats.imports++;
  const conf=new Set((res.conflictDetails??[]).filter(c=>c.table==="sessions").map(c=>c.id));
  for(const id of ids){const [cx,cy]=B[id], now=said(stores[y],id), hx=hist[x][id], hy=hist[y][id]; const where={h,id:ids.indexOf(id),x,y,strategy,path,log:log.slice(-14)};
   if(now!==cx&&now!==cy) note("errors",{...where,mixed:true});
   if(cx===cy){ if(now!==cy) note("overwritten",where); if(sup(hx,hy)) hist[y][id]=new Set(hx); continue;}
   const xs=sup(hx,hy), ys=sup(hy,hx);
   if(xs&&!ys){stats.dominant++; if(strategy==="newer-wins"){ if(now!==cx) note("lost",{...where,reported:conf.has(id)});} else if(now!==cy||!conf.has(id)) note("mergeUnreported",where);}
   else if(ys&&!xs){stats.dominant++; if(now!==cy) note("overwritten",where);}
   else {stats.concurrent++;}
   if(now===cx) hist[y][id]=new Set(hx);
   const steps=JSON.parse(raw(stores[y],id).work_summary_json).nextSteps, it=dbOf(stores[y]).prepare("SELECT text FROM outstanding_items WHERE source_session_id=? AND retired_at IS NULL ORDER BY position").all(id).map(r=>r.text);
   if(!raw(stores[y],id).voided_at&&JSON.stringify(steps)!==JSON.stringify(it)) note("items",{...where,steps,it});
  }
  return conf;};
 const steps=8+Math.floor(R()*14);
 for(let q=0;q<steps;q++){
  t+=pick([0,1,1000,60e3,600e3,3600e3]); const m=Math.floor(R()*k), s=stores[m], id=pick(ids), u=R(); clock.set(t+skew[m]);
  const kind=u<.42?"edit":u<.62?"side":u<.7&&+NOOP?"noop":"import";
  if(kind==="import"){let x=Math.floor(R()*k); if(x===m) x=(x+1)%k; const st=pick(["merge","newer-wins","newer-wins"]),pa=pick(["bundle","stream"]); log.push(`${x}->${m} ${st} ${pa}`); doImport(x,m,st,pa); continue;}
  const set=kind==="edit"?edits:kind==="side"?sides:noops; const name=pick(Object.keys(set)); const b=said(s,id), rb=rank(raw(s,id)); try{set[name](s,id);}catch(e){note("errors",{h,name,e:String(e)});continue;}
  const a=said(s,id), ra=rank(raw(s,id)); log.push(`${m} ${kind}:${name} s${ids.indexOf(id)} t=${(t-T0)/1000}${a===b?" (same)":""}`);
  if(a!==b){stats.edits++; hist[m][id]=new Set([...hist[m][id],`${m}:${q}`]); if(!(ra>rb)) note("noAdvance",{h,name});}
  else if(ra!==rb){ if(kind==="side") note("sideAdvance",{h,name}); else {stats.noopEdits++; stats["noop_"+kind+"_"+name]=(stats["noop_"+kind+"_"+name]??0)+1;}}
 }
 let conf=[]; for(let r=0;r<4;r++){conf=[]; for(let x=0;x<k;x++)for(let y=0;y<k;y++)if(x!==y){t+=1000; log.push(`F ${x}->${y}`); for(const c of doImport(x,y,"newer-wins",(x+y+r)%2?"bundle":"stream")) conf.push(`${y}:${c}`);}}
 for(const id of ids){const c=new Set(stores.map(s=>said(s,id))); if(c.size>1){ const all=stores.every((_,i)=>conf.includes(`${i}:${id}`)); note(all?"divergedReported":"diverged",{h,id:ids.indexOf(id),log:log.slice(-24)});}}
 stats.histories++;
 }catch(e){note("errors",{h,e:e.stack?.slice(0,500)});}
 for(const s of stores) try{s.close();}catch{} rmSync(dir,{recursive:true,force:true});
}
clock.real(); console.log(JSON.stringify({W,FROM,N,SKEW,NOOP,stats})); if(process.env.V) console.log(JSON.stringify(samples,null,1).slice(0,9000));
```

殺行程、最後一刻、錯版這三支輔助程式沒有貼全文，因為沒有發現依賴它們。這點沒有完全照任務書，需要的話我可以補貼。

---

## 四問
- **根因**：M1 是兩處寫入沒有先問「內容有沒有變」。M2 是只防內容時間偏早，沒防偏晚。M3 是判為相同時丟掉較晚的版本。
- **同類**：M1 的同類是 `applySummary` 與 `applyWorkSummary` 兩處，要一起修。M2 的來源只有 migration 42 一處。
- **公式**：
  - M1：`前進 ⟺ content(寫入後) ≠ content(寫入前)`，和 metadata 用同一條規則。
  - M2：`content ≠ updated_at ⟹ content = NULL`。
  - M3：內容相同時 `版本′ = max(兩邊版本)`。
- **有沒有動測試**：沒有動任何既有測試。M2 的修法可能要改 `upgrade-samples` 的期望值，那是裁定的結果，不是遷就。

## 同類
```
git grep -nE "touchSession\(.*content: true" -- packages/storage/src
git grep -nE "UPDATE sessions|INTO sessions" -- packages apps
git grep -nE "content_updated_at|versionRank|versionTimeValue|advancedAtSql" -- packages apps
git grep -nE "s\.updated_at" -- packages/storage/src
```

## 主張分級

| 主張 | 判定 |
|---|---|
| 版本公式、`+1 毫秒` | 成立；5,000 個時間點的 `+1 毫秒` 全部正確 |
| 旁邊的寫入不動版本 | 成立 |
| 內容有變 ⟹ 版本前進 | 成立 |
| 內容沒變 ⟹ 版本不變 | **不成立（M1）** |
| 只有一台改過就收斂到改過的那份 | 一般情況成立，**M1、M2、M3 為例外** |
| 兩台都改過 ⟹ 收斂或兩邊回報衝突 | 成立 |
| 舊檔不採用內容時間 | 成立 |
| 升級後判斷不變 | 知識頁成立；**匯入比較不成立（M2）** |
| 升級不動修訂號、戳記、佇列、觸發器 | 現有測試通過，錯版也抓得到 |

## 反例嘗試
以下沒有打破：
- 開工記錄在慢 3 小時的時鐘下就地補完。
- 作廢與還原交錯、三台輪流匯入、`merge` 與 `newer-wins` 混用、同一毫秒寫入。
- 檔案來源只換順序、相同標題、相同驗證。
- 升級途中殺行程、最後一刻的錯誤路徑、溢位誤認。

## 與前例的差異
依任務書不做前例研究。只和起點比較：
- 起點的遺失與錯蓋，在基準的隨機歷史裡降到 0。
- 唯一變差的是 M2；另有 L2 的 `updated_at` 倒退。

## 前例搜尋紀錄
無，任務書指定不做。

## 未查
- 完整測試套件，以及修法套到原始碼後的測試結果。
- REST 的就地補完在最後一刻的回應：我送錯路徑得到 404，沒有重測；MCP 的已測。
- 還原備份、專案搬路徑、遮蔽、報告選範圍：只讀碼，沒有實跑。
- 圖表寫入沒有放進隨機歷史。
- 1.6.86 以外的更早版本，以及 Windows。
