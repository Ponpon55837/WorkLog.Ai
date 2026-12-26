# 顧問：知識頁憑證只由讀取發出，寫入與衝突都不發（雲端）

輪次：p32-read-only-tokens 第 1 輪｜產品改動：無

不變式範圍：全部（每一個發審閱憑證的入口，以及每一個寫入段落標記與基線的入口）

共用狀態：有（knowledge_pages 每節的 k 與 P、審閱憑證）。入口對照表在 S/redesign/p3-source-marks-state.md，模型在 S/redesign/p3-source-marks.model.out；重點寫在下面。

基準：3f4a58a9d2ea13e0d3d50c0dd7c584e55a2f04c8（GitHub 分支 claude/p32-source-marks）。
第三階段。盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡；都不影響。
工作記錄：S/wi-q/p32-hidden-sections-2-1226.out；裁定：S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md、S/redesign/research-p2-prestart-inventory.md。S/ 開頭的檔案在雲端讀不到，需要的都寫在這裡。
設計研究：S/redesign/research-p32-hidden-sections.md（入口與式子已抄在下面）。
第二階段對照：升級後判斷不變，本輪不動升級。
欄位讀者：`git grep -nE "receiptToken|retryMaterial|issueReviewToken|reviewTokenOmitted|SELECT \*" -- packages apps docs .agents` 列全。

## 入口對照表
| 發憑證的入口 | 現在 | 提議 |
| --- | --- | --- |
| 完整、審閱、聚焦、只讀待核對段落的讀取 | 發 | 發（不變） |
| 單段更新成功後的回條（receiptToken，含內容沒變那條路） | 換發 | 不發，回答說要再讀一次 |
| 整頁儲存、標記已審閱 | 不發 | 不變 |
| 版本衝突（retryMaterial，單段更新與整頁儲存兩處） | 換發並附 changedHeadings | 不發，保留 changedHeadings，回答說要再讀一次 |

## 現在的式子
```
讀取：H = {τ : 這次沒顯示內文 ∧ ∃s∈引用(τ): 要核對(τ, s)}，平常是空的，空的不寫進憑證
寫入 σ 引用 s：k′ = min(sr, 現在)；前身 = 同標題（唯一）的舊段落
  s ∈ P′(σ) ⟺ 前身引用過 s ? (前身 ∈ H ∧ 要核對(前身, s)) : ∃τ∈H 引用 s : 要核對(τ, s)
  （沒有前身就只看後半；顯示過的段落新增引用也看後半：內容可能是從沒顯示的段落搬過來的）
回條：H′ = {這次寫入的 σ : P′(σ) ≠ ∅} ∪ {沒寫到的 τ ∈ H}
重試：H′ = {τ : 要核對(τ) ∧ (τ ∈ H ∨ 讀取之後被別人改過或新增)}
```

## 為什麼要改
回條已多次漏列，紅隊第二輪又找到四個反例（全文如下，M1、M2、M4 都要經過回條或重試憑證）。使用者早有裁決：「再漏就拿掉捷徑」「若捷徑再次出現漏列，直接移除，統一走重新讀取、取得憑證、標記已審閱的流程。不要為了保留捷徑增加額外機制。維持原有正確性與效能驗收門檻」。這個授權只涵蓋回條；衝突重試要另外問使用者，所以兩種範圍都要給結論：只拿掉回條，或兩處都拿掉。

## 發現

行號都在 head 的 `packages/storage/src/knowledge-page-service.ts`。

| 編號 | head | 起點 | 1.7.36 |
|---|---|---|---|
| M1a、b、c | 漏 | 漏 | 漏 |
| M1 對照（同一次寫入搬移） | 正確 | 漏 | 漏 |
| M2a、b、c | 漏 | 漏 | 漏 |
| M3 | 本機正確，另一台漏 | 兩台都漏 | 兩台都漏 |
| M4 | 藏住 | 藏住（再改正時就已藏住） | 顯示 |

### M1 沒顯示的段落被移走後，回條或重試憑證忘了它的未讀來源

- **打破的主張**：接著用回條連續儲存、衝突重試，未核對的來源都不會消失。
- **位置**：`receiptToken` 2527、`retryMaterial` 2933。
- **反例**：來源 s 改過，段落 A 引用 s，但讀取只顯示 B。
  - a：先移除 A，再用回條讓 B 引用 s，結果是 `{}`，應為 `B:[s]`。
  - b：A 先改成不引用 s，再用回條引用回來，結果是 `{}`。
  - c：別人移除 A，舊憑證衝突後重試，結果是 `{}`。
- **推翻嘗試**：在同一次寫入搬移會正確標出 `B:[s]`，先加後刪也正確，所以差別只在拆成兩次寫入。實作與 H′ 的式子一致，是式子本身保不住這個性質：H 只記「頁上還在的段落」，段落沒了就沒地方記。
- **最小修法（未實作驗證）**：一次寫入若讓 H 中某個未核對來源在頁上不再有任何段落承接，就不發回條；重試時若舊 H 的段落已不在，也不換發。Agent 重讀即可，憑證不必加欄位。
- **同根的另一面**：整頁儲存刪掉沒顯示的 A，把內容併進「已顯示且原本就引用 s」的 B，也是 `{}`。這是式子第一行明定的結果，要修就會多標，請主會話裁決。

### M2 用標題當段落身分，遇到重複或會被遮蔽的標題就丟掉 H

- **打破的主張**：H′ 與重試的式子。
- **位置**：
  - 回條 2540–2545，其中 `next.delete` 在 2543。
  - `changedSectionHeadings` 1118，只比第一個同名段落。
- **前提**：整頁儲存與網頁編輯的 schema 都接受重複標題（實測 `accepted: true`）。
- **反例**：
  - a：兩個 A 只顯示第一個，寫第一個後，連第二個的 H 也被清掉。
  - b：別人改了第二個 A，重試時看不出來。
  - c：標題含會被遮蔽的字串，回條用遮蔽前的標題記，與存下的標題對不上。
- **推翻嘗試**：直接從原憑證整頁存（不經回條）是正確的，問題只在回條與重試。
- **最小修法**：
  - 回條改成按段落位置記位元，刪掉標題鍵的來回轉換。a、c 已在複本試作，兩者都變正確，`knowledge-page-read-shown` 與 `knowledge-page-source-marks` 共 33 個測試全過。
  - 重試改成逐段比對內容與引用，相同才算看過。b 未實作驗證。

### M3 沒看過就改寫的段落仍拿到新基線，匯出後另一台漏標

- **打破的主張**：未核對的資料不會因寫入變成已核對（跨電腦時）。
- **位置**：2449 與 3086（`fromRead`）的 `readBaseline`。
- **反例**：s 改過，從沒顯示 A 的讀取改寫 A。本機仍標 `A:[s]`，匯出到另一台是 `{}`。改寫之前匯出則正確標出。
- **推翻嘗試**：
  - 「檔案不帶標記」是已知限制，但現有說明只寫「匯出端讀取之後才收到的新版」，不含這種情況。
  - 這裡的檔案本來帶得出訊息，是寫入時主動把基線往前推才丟失。
  - 隨機歷史中 91 次匯入漏標全屬此類。
  - 若主會話認定它屬於已知限制，可降為 L 並補一句說明。
- **最小修法**：段落的 P′ 非空時，基線取「H 中各段基線的最小值」。試作後另一台正確標出，上述 33 個測試全過。
- **試過但不行的寫法**：直接寫 `null` 會讓整段來源都變成未知；「沿用同名前身」在沒有前身時也會多標。
- **還沒驗的部分**：試作只改了 2449，整頁儲存的 3086 要一起改；排序還要換成專案編譯目標支援的寫法。

### M4 舊回條重試把 k 帶回舊值，新的提醒被先前的「藏起」蓋住

- **打破的主張**：網頁核對後又被改正，提醒會重新出現。
- **位置**：提醒紀錄 1291 的 `checkedTo.get(heading)`。
- **反例**：改正 s → 藏起 → 網頁核對 → 再改正（顯示）→ 舊回條被拒後重試、寫入相同內容 → 又被藏住。此時 `needsReview` 仍有 A。
- **推翻嘗試**：只有內容與先前相同才會發生，因為內容不同會產生新紀錄。條件窄，但重試同一份內容正是正常流程。
- **最小修法**：紀錄改用 `page.version` 取代 `checkedTo`，並刪掉 `sectionChecks`（1260）。
  - 試作後會顯示；`reminder-seen-records`、`reminder-release-upgrade`、`attention` 共 64 個測試全過。
  - 我也查了副作用：藏起後對別段重存相同內容，仍保持藏住，與現在一致。



重現程式：
```js
// 用法：node repro.mjs <已 build 的 checkout>。只用合成資料。
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { mock } from "node:test";
const { WorkIntelligenceStore } = await import(pathToFileURL(join(resolve(process.argv[2]), "packages/storage/dist/index.js")).href);
let now = Date.UTC(2030, 0, 1, 8), n = 0;
mock.timers.enable({ apis: ["Date"], now });
const tick = () => mock.timers.setTime((now += 1000));
const key = () => `k-${++n}`, slug = "architecture";
const sec = (heading, sourceSessionIds, content = key()) => ({ heading, content, sourceSessionIds });
function computer(root) {
  const dir = mkdtempSync(join(tmpdir(), "rt-"));
  process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
  const projectRoot = root ?? join(dir, "apiary");
  mkdirSync(projectRoot, { recursive: true });
  const store = new WorkIntelligenceStore(":memory:", { backup: { directory: join(dir, "b") } });
  const c = {
    store, projectRoot, pid: () => store.listProjects()[0].id,
    session() { tick(); return store.finalizeSession({ projectRoot, idempotencyKey: key(), title: "F", summary: "F.", changedFiles: [], verification: { status: "passed" } }).session.id; },
    correct(sessionId) { tick(); store.updateSessionSummary({ sessionId, idempotencyKey: key(), summary: key() }); },
    read(q = {}) { tick(); return store.getKnowledgePageContext({ projectRoot, slug, ...q }).reviewToken; },
    save(reviewToken, body) { tick(); return store.saveKnowledgePage({ projectRoot, slug, idempotencyKey: key(), reviewToken, ...body }); },
    page: () => store.listKnowledgePages({ projectRoot }).items[0],
    flags(names) { return JSON.stringify(Object.fromEntries((c.page().reviewSections ?? []).map((x) => [x.heading, x.sources.map((y) => names[y.sourceSessionId])]))); },
  };
  return c;
}
function start(sections) {
  const c = computer(); c.store.updateProject(c.store.addProject("Apiary", c.projectRoot).id, { status: "tracked" });
  const s = c.session(), x = c.session(); tick(); c.store.requestKnowledgePageUpdate({ projectRoot: c.projectRoot, slug });
  c.save(c.read(), { sections: sections(s, x) });
  return { c, s, x, f: () => c.flags({ [s]: "s", [x]: "x" }) };
}
const B = { headings: ["B"] }, AB = (s, x) => [sec("A", [s], "a"), sec("B", [x], "b")];
{ const { c, s, x, f } = start(AB); c.correct(s);
  const r = c.save(c.read(B), { removeHeadings: ["A"] }); c.save(r.reviewToken, { upsertSections: [sec("B", [x, s])] });
  console.log("M1a 移除沒顯示的 A，用回條讓 B 引用 s     應 B:s ", f()); }
{ const { c, s, x, f } = start(AB); c.correct(s);
  const r = c.save(c.read(B), { upsertSections: [sec("A", [x])] }); c.save(r.reviewToken, { upsertSections: [sec("A", [s])] });
  console.log("M1b A 先改成不引用 s，用回條再引用         應 A:s ", f()); }
{ const { c, s, x, f } = start(AB); c.correct(s);
  const old = c.read(B); c.save(c.read(B), { removeHeadings: ["A"] });
  const body = { upsertSections: [sec("B", [x, s])] }, q = c.save(old, body); c.save(q.reviewToken, body);
  console.log("M1c 別人移除 A，舊憑證衝突後重試           應 B:s ", f(), q.outcome); }
{ const { c, s, x, f } = start(AB); c.correct(s);
  c.save(c.read(B), { removeHeadings: ["A"], upsertSections: [sec("B", [x, s])] });
  console.log("M1 對照：同一次寫入搬移                    應 B:s ", f()); }
{ const { c, s, x, f } = start((s, x) => [sec("A", [x], "alpha alpha"), sec("A", [s], "beta"), sec("C", [x], "gamma")]); c.correct(s);
  const r = c.save(c.read({ query: "alpha" }), { upsertSections: [sec("A", [x], "alpha two")] }); const mid = f();
  c.save(r.reviewToken, { sections: [sec("A", [x], "alpha two"), sec("A", [s], "beta two"), sec("C", [x], "gamma")] });
  console.log("M2a 重複標題，只顯示第一個 A，回條整頁存   應 A:s ", f(), "中間", mid); }
{ const { c, s, x, f } = start((s, x) => [sec("A", [x], "alpha"), sec("A", [x], "beta"), sec("C", [s], "gamma")]); c.correct(s);
  const old = c.read({ headings: ["A"] }); c.save(c.read({ headings: ["A"] }), { sections: [sec("A", [x], "alpha"), sec("A", [s], "gamma moved")] });
  const body = { sections: [sec("A", [x], "alpha"), sec("A", [s], "mine")] }, q = c.save(old, body); c.save(q.reviewToken, body);
  console.log("M2b 重複標題，別人改第二個 A，重試         應 A:s ", f(), JSON.stringify(q.changedHeadings)); }
{ const { c, s, f } = start(AB); c.correct(s);
  const r = c.save(c.read(B), { removeHeadings: ["A"], upsertSections: [sec("Key ghp_" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8", [s])] }); const mid = f();
  c.save(r.reviewToken, { upsertSections: [sec(c.page().sections.at(-1).heading, [s])] });
  console.log("M2c 標題會被遮蔽，用回條再存同一段         應有 s ", f(), "中間", mid); }
{ const { c, s, x, f } = start(AB); c.correct(s);
  const send = () => { const to = computer(c.projectRoot); tick(); to.store.importProjectData({ bundle: c.store.exportProjectData({ type: "project", projectId: c.pid() }), strategy: "newer-wins" }); to.store.updateProject(to.pid(), { status: "tracked" }); return to.flags({ [s]: "s", [x]: "x" }); };
  const before = send(); c.save(c.read(B), { upsertSections: [sec("A", [s], "blind")] });
  console.log("M3  沒看過 A 就改寫後匯出  另一台應 A:s   ", send(), "本機", f(), "改寫前匯出", before); }
{ const { c, s, x, f } = start(AB); const A = sec("A", [s], "a2");
  const items = (view) => c.store.getAttention({ projectId: c.pid(), kind: "knowledge_page", ...(view ? { view } : {}), pageSize: 50 }).items;
  const st = () => (items().length ? "顯示" : items("suppressed").length ? "藏住" : "無");
  const rec = c.save(c.read(), { upsertSections: [A] }).reviewToken; c.correct(s);
  const i = items()[0]; tick(); c.store.updateAttentionPreference({ projectId: c.pid(), kind: i.kind, sourceId: i.sourceId, sourceRevision: i.sourceRevision, expectedRevision: i.preference.revision, action: "hide" });
  const o = [st()], p = c.page(); tick(); c.store.updateKnowledgePage({ pageId: p.id, baseVersion: p.version, sections: [A, sec("B", [x], "b")] }); o.push(st());
  c.correct(s); o.push(st()); c.save(c.save(rec, { upsertSections: [A] }).reviewToken, { upsertSections: [A] }); o.push(st());
  console.log("M4  藏→網頁核對→再改正→舊回條重試  最後應 顯示 ", o.join("→"), f()); }
```

## 主會話的推論（請試著推翻）
```
憑證只由讀取發出 ⟹ 憑證的 sr ≥ 該版本寫入時的修訂號 ≥ 該版本每段的 k ⟹ k 不會倒退（M4 消失）
沒有寫入後的憑證 ⟹ H 只存在於「一次讀取 → 一次寫入」之間 ⟹ H′ 兩條式子整段刪除（M1、M2a、M2c 消失）
M2b：整頁儲存仍允許重複標題，前身用「標題前後都唯一」已保守處理
M3：P′(σ) ≠ ∅ ⟹ 匯出用的基線 = 引用同一批未核對來源的 H 段落基線的最小值；否則 = 讀取時間
```

## 問題
1. 用窮舉小模型（自己寫真值，不引用產品；至少兩段、兩個來源、允許重複標題與改名、最多 5 步，含網頁編輯、別人的寫入、匯出再匯入另一台）比三種：現狀、只拿掉回條、兩處都拿掉。各給狀態數、漏報、多報。模型輸出最後一行寫成 `窮舉結果：反例 <數>｜狀態 <數>`，錯版寫成 `錯版：紅 <數>`。
2. 兩處都拿掉後，還有沒有任何路徑會漏標或讓提醒被藏住；上面四條推論哪條不成立。
3. M3 的基線式子對不對、有沒有更簡單的寫法；整頁儲存與單段更新能不能共用一行。
4. 代價：Agent 連續做三次單段更新、以及一次衝突後重試，工具呼叫數與回答字元各多多少（用基準實際呼叫 MCP 層量）。技能文件怎麼寫最省：例如一次送齊所有段落、最後才標記。
5. 刪除清單：哪些函式、常數、型別欄位、回條形狀、警告代碼、測試、文件句子可以整段刪掉（檔案與行號），哪些要留；估計增減行數。重送同一請求（idempotency replay）與舊版 Agent 收到沒有 reviewToken 的回答會怎樣。
6. 給實作者的最終規格：式子、逐入口處置、必測反例、錯版清單。

## 必讀清單
- packages/storage/src/knowledge-page-service.ts、packages/storage/src/knowledge-page-source-marks.ts、packages/storage/src/knowledge-page-import.ts
- apps/mcp/src/knowledge-page-receipt.ts、.agents/skills/work-intelligence/references/knowledge.md
- tests/storage/knowledge-page-read-shown.test.ts

## 參考資料對照
查條件式寫入的前例：HTTP 的 If-Match 與 412（RFC 9110）、Kubernetes 的 resourceVersion 衝突後要不要重新讀取、git 的 push 被拒。看它們在衝突回答裡給不給新的寫入憑證、寫入成功的回答給不給，以及理由。引用附網址與原文重點；連不上就列「未讀」。

## 主張分級
每個主張標明：實跑成立／讀程式推得／讀過原文／未驗證。

## 反例嘗試
對「兩處都拿掉」至少找五個可能還會漏的情形，實跑說明結果。

## 四問
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
照 S/redesign/brief-principles.md（重點：從根因處理、同類一起找、能用公式就用公式、不疊床架屋、能刪就刪、不動測試求過關）。使用者另外說過：「毫秒級基本上就忽略不計了吧」，但登記值超出仍要逐格說明。

## 資源與固定規則
- 資源：可跑測試：只跑量測與原型相關的測試，不跑整套。從 nodejs.org 下載 Node 26.15.1（核對 SHASUMS256.txt）。單一指令兩分鐘內，總計 45 分鐘內。
- 不改產品檔、不推送、不開 PR、不留言、不派子代理、不建其他工作階段或排程、不寫 Work Intelligence、不改記憶筆記。腳本放未追蹤檔案，關鍵的全文貼進回報。
- 不查敏感資訊遮蔽的程式；碰到就跳過，不要在回報裡描述。
- 只用合成資料；外部請求不含專案名稱或使用者資訊。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。

## 輸出
最後一則回覆，繁體中文，標題「# 知識頁憑證只由讀取發出 顧問報告」：先給結論與最終規格，再給模型結果與刪除清單；「## 主張分級」「## 反例嘗試」「## 四問」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
