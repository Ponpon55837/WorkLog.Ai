# 雲端紅隊 匯入新舊 設計

H 1 M 1 L 5。結論：**修後合併**。

- 新版自己寫的資料、時鐘一致時，規則成立：1,080 段三台電腦的隨機歷史沒有遺失。
- 舊版寫下的 `content_updated_at` 不可信。補丁把它當成版本後，較晚的編輯會被靜默蓋掉，起點則正確。這一項要先修。
- 對象：起點 `6132d54d`；分支 `7b2cf6e1474f5ec34d7b57a4bded563330be70db`，兩份補丁依序套上；Node 26.15.1，SHASUMS256 核對通過。

## 發現

### H1 舊版寫的內容時間偏早，較晚的編輯被靜默蓋掉（這次造成）

**打破的主張**：「內容變了 ⇔ 版本前進」「較晚的內容勝」。

**位置**：`version-rank.ts` 的 `VERSION_TIME_FIELDS.sessions`。它信任兩種舊值：

1. **migration 42 的回填**（`schema-migrations.ts:1937`）。回填式只看摘要、驗證、作廢、標題和起訖時間，沒有看檔案或 Git 更正，因為那些更正當時沒留紀錄。所以「先改檔案，後來被連結或加證據」的列，內容時間會退回完成時間。
2. **1.7.36 與起點的 `updateSessionMetadata`**。只改檔案來源或只確認空清單時，內容時間不前進。補丁修了之後的寫入，沒有處理已存的列和舊匯出檔。

**反例**：資料庫由真正的 1.6.86（schema 41）和 1.7.36（schema 46）建置寫出，再各自用起點與補丁版打開。h0 兩邊相同，B 在 h1 改標題，A 在 h2 做較晚的更正。

| A 較晚的更正 | 起點 | 補丁版 |
| --- | --- | --- |
| 1.6.86：h2 改檔案，h3 連結 | 兩邊留 A | **兩邊變成 B 的 h1，A 的檔案遺失，無衝突** |
| 1.6.86：h2 改檔案與分支，h3 加證據 | 兩邊留 A | **同上** |
| 1.7.36：h2 只改檔案來源 | 兩邊留 A | **兩邊變成 B 的 h1，來源更正遺失** |
| 以上三種，B 沒改過 | B 收到 A | 兩邊都回報衝突，A 的更正送不過去 |

直接讀 1.7.36 匯出檔（`formatVersion: 1`）也一樣：起點 `updates`，補丁版 `keptLocal`。把檔案裡這一欄拿掉後，補丁版變回 `updates`。

**試著推翻**：

- 這不是「沒有內容時間的舊資料分不出」那條定案，這裡欄位有值，但值是錯的。
- `scenarios.out` 最後一種情境只涵蓋會回報衝突的那一半。只要另一台有一次中間時間的編輯，就變成靜默遺失。

**最小修法**：把不可信的值當成沒有，沿用已有的 `updated_at` 退路，不加新規則。

1. 一次性 migration：`UPDATE sessions SET content_updated_at = NULL WHERE content_updated_at < updated_at`。
2. 讀 `formatVersion: 1` 的檔案時，把 `sessions.content_updated_at` 當成沒有。

第 1 點在上表六種情況都實跑過，結果與起點相同。第 2 點以手動拿掉欄位驗證過。

**代價**：

- 這些舊列的比較回到起點的行為，即已定案的「分不出被連結和被編輯」。
- 知識頁對這些舊列會再出現「來源已更新」的提示（`knowledge-page-service.ts:1837`）。
- README 的「兩個都不需要 migration」要改。

### M1 版本時間超前後，較早的編輯會蓋過較晚的（第二份補丁造成，需裁定）

**打破的主張**：「較晚的內容勝」。

**位置**：`touchSession` 與 `store.ts:2928` 的 `advancedAtSql`。

**反例**：某台時鐘快一年時改過一次，兩邊都拿到那一版。之後兩台時鐘都正確，各自編輯：

| 之後的編輯 | 起點 | 補丁版 |
| --- | --- | --- |
| B 在 h1、h2、h3 各改一次，A 在 h9 改一次 | 兩邊留 A h9 | **兩邊變成 B h3，無回報** |
| B 在 h1 改一次，A 在 h9 改一次 | 兩邊留 A h9 | 兩邊衝突，重送仍衝突 |

原因是版本變成「持有版本 + 編輯次數」，真實時間要一年後才重新起作用。

**試著推翻**：整體仍比起點好。時鐘快一年的 60 段同種子歷史裡，「明明看過那一版卻輸掉」由 133 次降為 0，並行時較早者勝由 89 次變 80 次。不套第二份補丁，未同步的第三台會用未來版本蓋掉所有新編輯。

**最小修法**：我沒有找到更簡單又不退步的做法。建議保留第二份補丁，並把「時鐘曾超前的紀錄，分開編輯時依次數而非時間決定」寫進匯入文件的已知限制。是否接受要由主會話裁定。

### L1 清理請求把「被連結」當成來源變了（原本就有）

- **位置**：`outstanding-cleanup-service.ts:336`（brief 指的 `:319` 是 `sessionVersion`）。
- **結果**：來源只被連結、加證據、或被後續工作接上，都會標成 `stale`，起點與補丁版相同。
- **影響**：依原始碼（`:826-833`），送出的判定只要含一筆 `stale`，整批就回 `stale_proposal`。拿掉該項可以重送，但那一項在這個請求裡不能再判定。不會寫錯資料。
- **變好的地方**：匯入「內容相同、只在那邊被連結」的檔案，起點會變 `stale`，補丁版不會。
- **最小修法**：刪掉 `sessionVersion(source) !== row.source_updated_at ||` 這一行，旁邊的 `sessionFingerprint` 已比對內容。實跑後四種旁邊的寫入都不再誤判，改標題仍會標成 `stale`。指紋不含 `started_at`，只改開始時間將不再算變更。

### L2 內容時間是最後一毫秒時，Session 不能再編輯（這次造成）

- **反例**：匯入 `content_updated_at = 9999-12-31T23:59:59.999Z` 的檔案會成功，之後改標題丟出 `integer overflow`。起點可以編輯。
- **說明**：這是 `advancedAtSql` 註解寫明的行為，其他表早已如此，需要不正常的檔案才會發生。
- **最小修法**：接受並寫進文件，或把這個錯誤換成看得懂的拒絕訊息。

### L3 未來的內容時間讓知識頁一直顯示「需要檢查」（這次造成）

- **反例**：來源是快一年的時鐘寫的。在本機編輯來源，再儲存知識頁。起點提示消失，補丁版仍是 `needsReview: true`，要到真實時間追上才停。
- **位置**：`knowledge-page-service.ts:1908`，`content_updated_at >= baseline`。
- **最小修法**：和 M1 一起列為已知限制。根治要改用本機修訂號比較，不屬於這次。

### L4 設計者模型的寫入種類不足，另有一處修正沒有測試守住

- 我選的 8 種錯版，模型只抓到 1 種（見第 8 項）。
- 其中「預覽摘要直接讀欄位」連產品測試也沒抓到：四個檔案 140 項全過。這正是 README 說新增的第 3 項修正。
- **最小修法**：補一個測試：內容時間為空、預覽、加證據、用同一個 `planDigest` 匯入，預期成功。

### L5 文件與殘留的 `updated_at` 讀者

- `entries.md` 漏列 `stored-times.ts` 與 `stored-time-hashes.ts` 的時間改寫（`UPDATE OR ROLLBACK`）。它只換同一時刻的寫法，不影響版本，但表上寫的是「每個寫入入口」。
- `project-data-item-sets.ts:183` 的 `createdItem` 仍用 Session 的 `updated_at` 當補建項目的時間。檔案沒有項目列、Session 中途被連結時，兩台補出的項目時間不同，建立事件會一直衝突。起點結果相同。最小修法是改用 Session 的版本時間。

## 逐項結果

1. **靜默遺失**：新資料、時鐘一致時沒有找到。舊資料見 H1，時鐘超前見 M1。
2. **自寫真值**：每段三台電腦、12 步，含重送舊檔與環狀傳送，最後六個方向互送兩輪再重送。真值只記「真實時間、看過哪些版本、整列內容」，不讀版本欄位。

| 版本與時鐘 | 段數 | 已看過卻輸掉 | 並行時較早者勝 | 衝突 | 重送寫入 |
| --- | --- | --- | --- | --- | --- |
| 補丁版，一致 | 1,080 | 0 | 0 | 0 | 0 |
| 補丁版，慢 1／2 小時 | 120 | 0 | 247 | 88 | 0 |
| 補丁版，快一年 | 120 | 0 | 165 | 8 | 0 |
| 補丁版，混合 | 120 | 0 | 200 | 7 | 0 |
| 起點，一致 | 60 | 39 | 37 | 0 | 0 |

   - 上表「衝突」只計 Session。時鐘不一致時，重送另有 8 次 `session_links` 衝突，屬於連結本身的規則。
   - 時鐘一致時有 6 段的旁邊資料三台不同；看得到內容的 2 段都只差「已離開清單的項目」的位置編號。起點用同樣種子也是同樣次數。
3. **寫入點**：掃編譯後的 SQL 與新資料庫的所有觸發器。觸發器只寫 `change_seq`、`walk_seq`、`content_seq`，都不匯出。沒有找到漏掉前進的可攜內容寫入，文件遺漏見 L5。
4. **預覽與匯入**：預覽後加證據，補丁版照原計畫匯入（起點要求重新預覽）。預覽後在同一毫秒改標題，兩版都回 `import_plan_changed`。內容時間為空時也正確。
5. **時間推進**：版本多 1 毫秒時，`updated_at` 仍是真實時間，所以畫面上的「更新於」不會跳到未來。搜尋與提醒只讀程式，提醒只把內容時間當指紋。受影響的是知識頁（L3）。
6. **清理服務**：見 L1。
7. **既有測試的改動**：改過的 8 個 storage 測試檔 211 項全過。逐條看過，沒有把退步改成預期：
   - `link` 預期改為空、只被連結的預覽由 1 改 0，是這次要的行為。
   - 拿掉 `writesAgain` 與 `now` 改 `advances`，是變嚴。
   - 直接改檔案或 SQL 的測試同時設兩欄，符合產品的寫法。
   - 報告情境保留了原斷言，舊步驟另成一例。
   - `tests/server` 的兩處改動只讀過，沒有跑。
8. **自選 8 種錯版**：

| 錯版 | 設計者模型 | 產品測試 |
| --- | --- | --- |
| 改摘要不前進 | 沒抓到 | 抓到 |
| 改驗證不前進 | 沒抓到 | 抓到 |
| 就地補完不前進 | 沒抓到 | 抓到 |
| 漏掉「已確認」旗標 | 沒抓到 | 抓到 |
| 漏掉起訖時間與 Git | 沒抓到 | 抓到 |
| 同版本不同內容時不回報 | 沒抓到 | 抓到 |
| 預覽摘要直接讀欄位 | 沒抓到 | **沒抓到** |
| 少了 + 1 毫秒 | 抓到 | 抓到 |

## 四問

- **根因**：H1 的根因是同一欄換了意義，由「知識頁提示用的近似值」變成「決定誰勝出的版本」，但舊值沒有重新認定。
- **同類**：migration 42 回填、舊版 metadata 寫入、舊匯出檔是同一類，修法一起涵蓋。
- **公式**：公式不用改。修法是讓不可信的值進入已有的 `?? updated_at`。
- **有沒有動測試**：沒有動產品測試。錯版只改在我自己的暫存副本。

## 同類

```
git grep -nE "content_updated_at|updated_at|versionRank|VERSION_TIME_FIELDS|SELECT \*" -- packages/storage/src
git grep -nE "session\.updated_at|sessionVersion\(" -- packages/storage/src
git grep -nE "UPDATE \$\{|UPDATE OR ROLLBACK" -- packages/storage/src
```

- 仍把 Session 的 `updated_at` 當內容時間用的有兩處：`outstanding-cleanup-service.ts:320`（L1）和 `project-data-item-sets.ts:183`（L5）。
- `report-synthesis-service.ts:1228` 用 `updated_at <= requestedAt` 判斷範圍，這次沒有改變它。

## 主張分級

| 主張 | 判定 |
| --- | --- |
| 版本公式（新版寫的列） | 實跑成立 |
| 版本公式（舊版寫的列） | **不成立**，H1 |
| 內容變了 ⇔ 版本前進 | 新版寫入成立；舊值不成立 |
| 寫入時間 = max(現在, 版本 + 1 毫秒) | 成立；副作用是 M1、L2、L3 |
| 較晚的內容勝 | 時鐘一致時成立；時鐘曾超前時不成立 |
| 內容相同就略過、重送不寫入 | 實跑成立 |
| 版本相同但內容不同就衝突 | 實跑成立 |
| 不需要 migration、不改匯出格式 | **前半不成立**；匯出格式不用改 |

## 反例嘗試

以下試過，沒有打破：

- A→B→C→A 的環與任意舊檔重送。
- 作廢、復原與編輯交錯。
- 永久刪除後再匯入舊檔：回報衝突，不會復活。
- 還原較舊的備份後再匯入：拿到較新的版本；較舊的檔不會蓋回去。
- 重送相同檔案清單、只回報知識使用：內容時間不動。
- 匯出時遮蔽、本機未遮蔽：略過，不衝突。

## 重現程式

**準備**：在暫存資料夾 `<W>` 放四個 worktree：`base`（起點）、`new`（起點加兩份補丁）、`old41`（`13541d91^`，1.6.86）、`r1736`（`0c4533f3`）。各自安裝相依。`base` 與 `new` 跑 `pnpm build`；兩個舊版依 `shared core project-policy schema core storage` 的順序各跑一次 `tsc -p`。下列檔案放在 `<W>/rt/`。

```
node legacy.mjs                       # H1
node small.mjs base; node small.mjs new   # M1、L1、L2、永久刪除
node random.mjs new clean 1 90 12     # 種子 1 到 12；時鐘另有 behind、year、mixed
```

`lib.mjs`

```js
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const Real = Date;
export const T0 = Real.UTC(2030, 0, 1, 12), MIN = 60000, H = 3600000;
let clock = T0;
export const setNow = (ms) => (clock = ms);
globalThis.Date = class extends Real { constructor(...a) { super(...(a.length ? a : [clock])); } static now() { return clock; } };
export const iso = (ms) => new Real(ms).toISOString();
export const SP = new URL("..", import.meta.url).pathname;
export const load = (tree) => import(`${SP}${tree}/packages/storage/dist/index.js`);
export const dir = mkdtempSync(join(tmpdir(), "rt-"));
let n = 0;
export const fresh = (S, path = ":memory:") => new S.WorkIntelligenceStore(path, { backup: { directory: join(dir, "bk") } });
export const file = () => join(dir, `f${n++}.db`);
export const out = (s) => JSON.parse(JSON.stringify(s.exportProjectData({ type: "all" })));
export const read = (s, bundle, extra = {}) => s.importProjectData({ bundle: JSON.parse(JSON.stringify(bundle)), strategy: "newer-wins", ...extra });
export const row = (s, id) => s.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
export const verdict = (r, t = "sessions") => ["additions", "updates", "conflicts", "keptLocal", "skipped"].filter((k) => r[k]?.[t]).map((k) => `${k}:${r[k][t]}`).join(",") || "nothing";
export function machines(S, count, { nextSteps = [], paths = [] } = {}) {
  setNow(T0);
  const root = join(dir, `orchard-${n++}`); mkdirSync(root);
  const stores = Array.from({ length: count }, (_, i) => fresh(S, paths[i]));
  const a = stores[0], project = a.addProject("Orchard", root);
  a.updateProject(project.id, { status: "tracked" });
  const make = (key, ns) => a.finalizeSession({ projectRoot: root, idempotencyKey: key, title: "Title 0", summary: "Fictional.", changedFiles: ["src/0.ts"],
    workSummary: { outcomes: [], scope: [], decisions: [{ text: "Decision 0", origin: "agent_autonomous" }], verification: [], nextSteps: ns } }).session.id;
  const id = make("one", nextSteps), other = make("two", []);
  a.linkSessions({ sessionId: other, relatedSessionId: id, relation: "related", linked: true });
  const f = out(a);
  for (const s of stores.slice(1)) { read(s, f); s.updateProject(project.id, { status: "tracked" }); }
  return { stores, root, project, id, other };
}
```

`legacy.mjs`（H1，含修法驗證）

```js
import { copyFileSync } from "node:fs";
import * as L from "./lib.mjs";
const { T0, H, setNow, out, read, row, verdict, machines } = L;
const show = (s, id) => { const r = row(s, id); return `title=${r.title} files=${r.changed_files_json} sources=${JSON.parse(r.changed_files_provenance_json)[0]?.sources} content=${r.content_updated_at?.slice(11, 19) ?? null} updated=${r.updated_at.slice(11, 19)}`; };
const later = {
  "files, then a new link": (a, id, other, extra) => { setNow(T0 + 2 * H); a.updateSessionMetadata({ sessionId: id, changedFiles: ["src/A.ts"], changedFilesMode: "replace" }); setNow(T0 + 3 * H); a.linkSessions({ sessionId: id, relatedSessionId: extra, relation: "related", linked: true }); },
  "branch, then evidence": (a, id) => { setNow(T0 + 2 * H); a.updateSessionMetadata({ sessionId: id, changedFiles: ["src/A.ts"], git: { branch: "right" } }); setNow(T0 + 3 * H); a.attachEvidence({ sessionId: id, kind: "test", reference: "run", summary: "Fictional." }); },
  "sources only": (a, id) => { setNow(T0 + 2 * H); a.updateSessionMetadata({ sessionId: id, changedFiles: ["src/0.ts"], changedFilesProvenance: [{ path: "src/0.ts", sources: ["git"] }] }); },
};
for (const [old, names] of [["old41", Object.keys(later).slice(0, 2)], ["r1736", ["sources only"]]]) for (const name of names) for (const edited of [true, false]) {
  const O = await L.load(old); const pa = L.file(), pb = L.file();
  const { stores: [a0, b0], id, root, other } = machines(O, 2, { paths: [pa, pb] });
  const extra = a0.finalizeSession({ projectRoot: root, idempotencyKey: "three", title: "Three", summary: "Fictional." }).session.id;
  if (edited) { setNow(T0 + H); b0.updateSessionTitle({ sessionId: id, title: "B at h1" }); }
  later[name](a0, id, other, extra);
  for (const s of [a0, b0]) { s.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); s.close(); }
  setNow(T0 + 5 * H);
  for (const [tree, fix] of [["base"], ["new"], ["new", true]]) {
    const S = await L.load(tree); const [qa, qb] = [L.file(), L.file()]; copyFileSync(pa, qa); copyFileSync(pb, qb);
    const [a, b] = [L.fresh(S, qa), L.fresh(S, qb)];
    if (fix) for (const s of [a, b]) s.db.exec("UPDATE sessions SET content_updated_at = NULL WHERE content_updated_at < updated_at");
    const was = show(a, id), fa = out(a), fb = out(b), v = [verdict(read(a, fb)), verdict(read(b, fa))];
    console.log(`${old} | ${name} | B edited: ${edited} | ${tree}${fix ? "+NULL" : ""}\n  before A ${was}\n  import A ${v[0]} / B ${v[1]}\n  after A ${show(a, id)}\n  after B ${show(b, id)}`);
    a.close(); b.close();
  }
}
```

`small.mjs`（輸出裡的 `L1` 是本報告的 M1，`L3` 是本報告的 L1）

```js
import * as L from "./lib.mjs";
const { T0, H, setNow, out, read, row, verdict, machines, file } = L; const S = await L.load(process.argv[2]); const YEAR = 365 * 24 * H;
const say = (...a) => console.log(process.argv[2], ...a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))));
const title = (s, id, t) => s.updateSessionTitle({ sessionId: id, title: t });
const both = (a, b) => { const fa = out(a), fb = out(b); return [verdict(read(a, fb)), verdict(read(b, fa))]; };
{ for (const early of [3, 1]) { const { stores: [a, b], id } = machines(S, 2); setNow(T0 + YEAR); title(a, id, "ahead"); read(b, out(a));
    for (let h = 1; h <= early; h++) { setNow(T0 + h * H); title(b, id, `B h${h}`); } setNow(T0 + 9 * H); title(a, id, "A h9");
    say("L1", `${early} early edits on B`, both(a, b), row(a, id).title, "/", row(b, id).title); } }
{ const { stores: [a, b], id } = machines(S, 2); const f = out(a), r = f.tables.sessions.find((x) => x.id === id); r.title = "last"; r.updated_at = r.content_updated_at = "9999-12-31T23:59:59.999Z";
  const v = verdict(read(b, f)); let e; setNow(T0 + H); try { title(b, id, "edit"); e = "edited"; } catch (x) { e = x.message; } say("L2", v, e); }
{ const { stores: [s], id, project } = machines(S, 1, { nextSteps: ["Prune the pears"] }); setNow(T0 + H); const c = s.createOutstandingCleanupRequest({ projectId: project.id, idempotencyKey: "c" });
  setNow(T0 + 2 * H); s.attachEvidence({ sessionId: id, kind: "test", reference: "r", summary: "F." }); say("L3 stale after evidence", s.getOutstandingCleanupContext({ requestId: c.request.id }).items[0].stale); }
{ const { stores: [a, b], id } = machines(S, 2, { paths: [file(), undefined] }); const f = out(b); a.setSessionVoid({ sessionId: id, voided: true, reason: "F." });
  try { const d = a.deleteSession(id); say("delete", d.outcome, verdict(read(a, f)), Boolean(row(a, id))); } catch (e) { say("delete", e.message); } }
```

知識頁（本報告的 L3）與預覽（L4）的片段，接在 `small.mjs` 後面即可跑：

```js
{ const { stores: [a, b], id, project, root } = machines(S, 2); setNow(T0 + YEAR); title(b, id, "ahead"); const f = out(b); setNow(T0 + H); read(a, f);
  a.requestKnowledgePageUpdate({ projectId: project.id, projectRoot: root, slug: "p", title: "Page", question: "Q?" });
  const sec = [{ heading: "H", content: "Text.", sourceSessionIds: [id] }];
  setNow(T0 + 2 * H); a.saveKnowledgePage({ projectRoot: root, slug: "p", baseVersion: 0, idempotencyKey: "p", sections: sec });
  setNow(T0 + 3 * H); title(a, id, "edited here"); setNow(T0 + 4 * H);
  const p = a.db.prepare("SELECT id, version FROM knowledge_pages").get();
  a.updateKnowledgePage({ pageId: p.id, baseVersion: p.version, sections: [{ ...sec[0], content: "Two." }] });
  say("page", a.listKnowledgePages({ projectId: project.id }).items.map((x) => x.needsReview ?? null)); }
{ const { stores: [a, b], id } = machines(S, 2); a.db.exec("UPDATE sessions SET content_updated_at = NULL"); setNow(T0 + 5 * H); title(b, id, "B");
  const bundle = out(b), strategy = "newer-wins", p = a.previewProjectDataImport({ bundle, strategy });
  setNow(T0 + 6 * H); a.attachEvidence({ sessionId: id, kind: "test", reference: "r", summary: "F." });
  try { say("preview", verdict(a.importProjectData({ bundle, strategy, expectedPlanDigest: p.planDigest }))); } catch (e) { say("preview", e.code); } }
```

`random.mjs`

```js
import * as L from "./lib.mjs";
const { T0, H, MIN, setNow, out, read, row, machines } = L;
const [tree, mode, seed0, count, len = "14"] = process.argv.slice(2); const S = await L.load(tree);
let seed = 0; const rnd = () => ((seed = (seed + 0x6d2b79f5) | 0), (((t) => ((t = Math.imul(t ^ (t >>> 7), 61 | t) + t ^ t), (t ^ (t >>> 14)) >>> 0))(Math.imul(seed ^ (seed >>> 15), 1 | seed))) / 2 ** 32);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const SKIP = new Set(["updated_at", "content_updated_at", "redaction_count", "receipt_revision", "change_seq", "walk_seq", "request_fingerprint", "checkout", "project_id", "content_seq"]);
const content = (s, id) => JSON.stringify(Object.entries(row(s, id)).filter(([k]) => !SKIP.has(k)));
const SKEW = { clean: [0, 0, 0], behind: [0, -H, -2 * H], year: [0, 365 * 24 * H, 0], mixed: [0, 365 * 24 * H, -H] }[mode];
const KINDS = ["title", "summary", "files", "sources", "decisions", "next", "void", "void", "verify", "started", "git", "link", "evidence", "report", "noop"];
const act = (s, k, n, id, other) => {
  const r = row(s, id), path = JSON.parse(r.changed_files_json)[0];
  switch (k) {
    case "title": return s.updateSessionTitle({ sessionId: id, title: `Title ${n}` });
    case "summary": return s.updateSessionSummary({ sessionId: id, idempotencyKey: `s${n}`, summary: `Summary ${n}.` });
    case "files": return s.updateSessionMetadata({ sessionId: id, changedFiles: [`src/${n}.ts`], changedFilesMode: "replace" });
    case "sources": return s.updateSessionMetadata({ sessionId: id, changedFiles: [path], changedFilesProvenance: [{ path, sources: [pick(["git", "agent", "test"])] }] });
    case "decisions": return s.updateSessionWorkSummary({ sessionId: id, idempotencyKey: `d${n}`, mode: "patch", workSummary: { decisions: [{ text: `Decision ${n}`, origin: "agent_autonomous" }] } });
    case "next": return s.updateSessionWorkSummary({ sessionId: id, idempotencyKey: `n${n}`, mode: "patch", workSummary: { nextSteps: [`Step ${n}`] } });
    case "void": return s.setSessionVoid({ sessionId: id, voided: !r.voided_at, ...(r.voided_at ? {} : { reason: `Fictional ${n}.` }) });
    case "verify": return s.updateSessionVerification(id, { status: pick(["passed", "failed"]), summary: `Check ${n}` });
    case "started": return s.updateSessionMetadata({ sessionId: id, startedAt: L.iso(T0 - n * MIN) });
    case "git": return s.updateSessionMetadata({ sessionId: id, git: { branch: `b${n}` } });
    case "link": { const live = s.db.prepare("SELECT 1 FROM session_links WHERE session_id=? AND removed_at IS NULL").get(other); return s.linkSessions({ sessionId: other, relatedSessionId: id, relation: "related", linked: !live }); }
    case "evidence": return s.attachEvidence({ sessionId: id, kind: "test", reference: `run ${n}`, summary: "Fictional." });
    case "report": return s.updateSessionMetadata({ sessionId: id, appliedKnowledgeIds: ["none"] });
    case "noop": return s.updateSessionMetadata({ sessionId: id, changedFiles: [path] });
  }
};
const T = { histories: 0, versions: 0, imports: 0, concurrent: 0, lostSeen: 0, lostLater: 0, tieConflict: 0, badConflict: 0, resendWrites: 0, resendConflicts: 0, diverged: 0, sideDiverged: 0, sideMoved: 0, neither: 0 };
const ex = {};
const note = (k, h, more) => { T[k]++; (ex[k] ??= []).length < 2 && ex[k].push({ h: h.join(" "), more }); };
for (let i = 0; i < +count; i++) {
  seed = +seed0 * 100003 + i;
  const { stores, id, other } = machines(S, 3);
  const v0 = { n: 0, at: 0, seen: new Set(), c: content(stores[0], id) };
  const have = [v0, v0, v0], sent = [], h = []; let n = 0;
  const now = (m) => setNow(T0 + n * MIN + SKEW[m]);
  const deliver = (f, to, where) => {
    now(to); T.imports++; const res = read(stores[to], f.b); const got = content(stores[to], id), mine = have[to], theirs = f.v; const conflict = !!res.conflicts.sessions;
    let want;
    if (mine === theirs || mine.seen.has(theirs)) want = mine; else if (theirs.seen.has(mine)) want = theirs;
    else {
      T.concurrent++; const later = mine.at > theirs.at ? mine : theirs;
      if (conflict) { mode === "clean" ? note("badConflict", h, where) : note("tieConflict", h, where); want = mine; }
      else if (got === later.c) want = later;
      else if (got === mine.c || got === theirs.c) { note("lostLater", h, where); want = got === mine.c ? mine : theirs; }
      else { note("neither", h, where); want = later; }
      have[to] = want; if (got !== want.c && want !== mine) note("neither", h, where); return res;
    }
    if (conflict) note("badConflict", h, where);
    if (got !== want.c) note("lostSeen", h, { where, got, want: want.c });
    have[to] = want; return res;
  };
  for (let k = 0; k < +len; k++) {
    n++; const m = Math.floor(rnd() * 3);
    if (rnd() < 0.42) {
      const to = (m + 1 + Math.floor(rnd() * 2)) % 3; let f;
      if (sent.length && rnd() < 0.3) { f = pick(sent); h.push(`old#${f.k}>${to}`); } else { f = { b: out(stores[m]), v: have[m], k }; sent.push(f); h.push(`${m}>${to}`); }
      deliver(f, to, `step ${k}`);
    } else {
      const kind = pick(KINDS); now(m); const before = content(stores[m], id), stamp = row(stores[m], id).content_updated_at;
      act(stores[m], kind, n, id, other); const after = content(stores[m], id); h.push(`${m}:${kind}`);
      if (after !== before) { have[m] = { n, at: n, seen: new Set([...have[m].seen, have[m]]), c: after }; T.versions++; }
      else if (row(stores[m], id).content_updated_at !== stamp) note("sideMoved", h, kind);
    }
  }
  n++;
  for (let round = 0; round < 2; round++) { const fs = stores.map((s, m) => ({ b: out(s), v: have[m] })); for (const [a, b] of [[0, 1], [1, 2], [2, 0], [1, 0], [2, 1], [0, 2]]) { n++; deliver(fs[a], b, `settle ${round}`); } }
  if (new Set(have).size === 1) {
    const fs = stores.map(out);
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) if (a !== b) { n++; now(b); const r = read(stores[b], fs[a]); if (r.changed) note("resendWrites", h, r.updates); if (Object.values(r.conflicts).some(Boolean)) note("resendConflicts", h, r.conflicts); }
    if (new Set(stores.map((s) => content(s, id))).size > 1) note("diverged", h);
    const side = (s) => JSON.stringify(["session_decisions", "outstanding_items", "evidence", "session_links"].map((t) => s.db.prepare(`SELECT * FROM ${t} ORDER BY id`).all().map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !["walk_seq", "change_seq", "content_seq"].includes(k))))));
    const sides = stores.map(side); if (new Set(sides).size > 1) note("sideDiverged", h, sides.map((x) => x.slice(0, 1500)));
  }
  T.histories++; for (const s of stores) s.close();
}
console.log(JSON.stringify({ tree, mode, seed0, ...T })); if (process.env.EX) console.log(JSON.stringify(ex, null, 1).slice(0, 9000));
```

錯版的做法：在設計者的 `WRONG` 加一項，再呼叫 `explore({ build: "advance", mode, writes: "every", depth: 2, wrong })`，`mode` 用 `clean` 與 `behind`。沒被抓到的預覽錯版是 `project-data-transfer` 的 `versionTimeValue(row, field)` 改成 `row[field] ?? null`。

## 與前例的差異

依任務書不做前例研究，沒有可比較的新內容。

## 前例搜尋紀錄

沒有搜尋。任務書指定本輪只驗證。

## 未查

- 完整測試套件、`tests/server` 的兩處改動、REST 與 CLI 串流入口；反例都走物件匯入。
- 設計者的 `run.mjs`、`scenarios.mjs`、`cost.mjs` 沒有重跑，只讀輸出；匯入成本沒有量。
- `merge` 策略、路徑改寫、跨專案匯入，以及 `db:redact` 指令實際改寫後再匯入。
- H1 的兩點修法沒有做成真正的 migration 與匯入程式，也沒有量知識頁會多出多少提示。
- 報告、時間軸、搜尋的排序只讀程式，沒有逐一實跑。
