# 任務：知識頁憑證只由讀取發出（雲端）

輪次：p32-source-marks 第 3 輪｜產品改動：有

不變式範圍：全部（每一個發審閱憑證的入口，以及每一個寫入段落標記與基線的入口）

共用狀態：有（knowledge_pages.source_marks_json 與審閱憑證）。入口對照表在 S/redesign/research-p32-hidden-sections.md 與 S/redesign/p3-source-marks-state.md，模型在 S/redesign/p32-hidden-sections.model.out；重點寫在下面，S/ 開頭的檔案你讀不到。

欄位讀者：`git grep -nE "source_marks_json|receiptToken|retryMaterial|issueReviewToken|reviewTokenOmitted|SELECT \*" -- packages apps docs .agents tests` 核對每個讀者與寫入者。

基準：9938447e0f52292ad5b6e5c0a7c780822c1a1334
分支：claude/p32-read-only-tokens（從基準開，只推這個分支）
第三階段。盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動是第一階段出口、變更佇列、投影框架、搜尋投影與第三批造成的，已全部在基準裡，不影響本任務。
裁定：S/redesign/ruling-p32-read-only-tokens.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md、S/redesign/research-p2-prestart-inventory.md；顧問：S/redesign/advice-p32-read-only-tokens.md。

## 退一步
退一步：可選的有替回條與重試再補條件、拿掉它們、停止（退掉整個段落記號）三種，選拿掉。
- 停止也評估過：退掉記號會回到「沒顯示的段落存檔後就算看過」，是更大的漏洞，所以不停止。
- 使用者的裁決：捷徑再漏就直接移除，統一走「重新讀取、取得憑證、標記已審閱」，不要為了保留捷徑增加額外機制，維持原有正確性與效能門檻。
- 這輪後若同一處再漏，停手回報，不再補條件。

## 規格

### 式子

```
讀取：H = {τ : 這次沒顯示內文 ∧ ∃s∈引用(τ): 要核對(τ, s)}        （不變）
寫入 σ 引用 s：k′ = min(sr, 現在)；前身 = 同標題（前後都唯一）的舊段落  （不變）
  s ∈ P′(σ) ⟺ 前身引用過 s ? (前身 ∈ H ∧ 要核對(前身, s)) : ∃τ∈H 引用 s : 要核對(τ, s)   （不變）
基線：C′(σ) = P′(σ) = ∅ ? min(readAt, 現在)
                        : min(min(readAt, 現在), min{C(τ) : τ ∈ H})；H 中有未知基線則 C′(σ) = 未知   （新增）
回條 H′、重試 H′：兩條都刪
```

### 逐入口處置

| 入口 | 處置 |
|---|---|
| 完整、審閱、聚焦、只讀待核對段落的讀取 | 發，不變 |
| 單段更新成功（含內容沒變那條路） | 不發；回答說「要再寫或要標記已審閱，先再讀一次」 |
| 整頁儲存、標記已審閱 | 不發，不變 |
| 版本衝突（單段更新 2382、整頁儲存 3060） | 不發；保留 `changedHeadings`；回答說要再讀 |
| 重送同一請求 | 現在就不發（實跑），不變；`replay` 這個省略原因可以一起刪 |

### 必測反例

- 任務書的 M1a、M1b、M1c、M2a、M2b、M2c、M3、M4，全部改成「衝突或寫完後重讀再送」的流程。任務書附的重現程式在沒有回條時會把 `undefined` 當憑證送出，不能直接沿用。
- M3 要測兩個入口：單段更新，以及整頁儲存時沒顯示的段落原樣保留。
- M4 的 7 步版本：讀 → 寫 A → 改正 → 藏 → 網頁核對 → 再改正 → 用第一次的憑證再送。只拿掉回條時結果是藏住，兩處都拿掉是顯示。
- 網頁核對後盲改：改正 s → 只讀 B → 網頁核對 → 衝突後重寫 A。這是模型在「只拿掉回條」找到的首例。
- 舊版 Agent 不帶憑證做單段更新：回 `invalid_review_token`，沒寫入（實跑）。


原型（兩處共用一行，照專案寫法整理）：
```ts
function unreadBaseline(stored, pageSourcedThrough, hidden, read): string | null {
  let low: string | null = read;
  stored.forEach((section, index) => {
    if (!hidden || !(hidden & (1n << BigInt(index)))) return;
    const c = baselineOf(section, pageSourcedThrough);
    low = low === null || c === null ? null : c < low ? c : low;
  });
  return low;
}
// 單段更新（2449）與整頁儲存（3094）都是：stale[index].length > 0 ? unreadBaseline(…) : readBaseline(…)
```

## 提交（分開，順序固定）
1. 單段更新成功後不再發憑證（使用者已授權）。回答要清楚說「之後還要寫或標記已審閱，先再讀一次」；MCP 回條、型別、文件、技能參考一起改。技能參考教最省的做法：一次 `upsertSections` 送齊所有段落並帶 `checkedThroughSessionId`。
2. 基線式子（M3），兩個入口共用一個函式。
3. 版本衝突後不再換發憑證。**這一筆等使用者同意，一定要獨立成最後一個提交，讓主會話可以不收。** `changedHeadings` 保留，回答說用它當下一次聚焦讀取的 `headings`。
另外：
- 憑證是別的資料庫發的就拒絕：只有在不加新欄位、能把 database_id 併進既有的頁面版本雜湊時才做，放在提交 2；做不到就不做，寫進回報。
- 已知限制寫進 1.8.0 notes 一句：把沒顯示的段落內容併進已顯示、原本就引用同一來源的段落，不會提醒核對。

## 可刪清單（行號是 3f4a58a9 的，逐一確認沒有其他讀者再刪）
**5. 刪除清單**（行號是基準 3f4a58a）

可整段刪：
- `knowledge-page-service.ts`
  - `receiptToken` 2523–2547
  - `passesUnlisted` 2549–2562（只有回條用）
  - `flaggedMask` 2589–2594（只有重試用）
  - `headingMask` 900–906
  - `retryMaterial` 2929–2962 縮成只算 `changedHeadings`，約剩 6 行
  - 2419 與 2485–2492 的 `reviewToken:` 欄位，以及 2514
  - 1094 的句子「After your own section update, pass the reviewToken that update returned.」
- `apps/mcp/src/knowledge-page-receipt.ts`
  - 回條形狀裡的 `reviewToken`、`reviewTokenOmitted`：145–146、177–178
  - `REVIEW_TOKEN_OMITTED` 87
  - `putReviewToken` 277–285
  - 343–345 與 440
- `packages/core/src/index.ts`：`KnowledgePageRetryMaterial.reviewToken` 3686，以及儲存結果上的 `reviewToken?` 3457、3468。
- 文件：`docs/mcp-tools.md` 728；`knowledge.md` 36 的後半句；`apps/mcp/src/server.ts` 1786 提到回條憑證的部分。

要留：
- `changedSectionHeadings` 1118、`sectionsAtVersion` 2964、`maskedHeadings` 892（寫入還在用）。
- `heldConditions` 與 `NOTHING_LISTED` 要看刪完後還有沒有別的用處，我沒逐一確認。
- `sectionChecks` 1260 與提醒紀錄不用動：M4 已由憑證來源消除。

其他：
- 原型實跑時，MCP 層對沒有憑證的回條會自動寫 `reviewTokenOmitted: "too_wide"`，原因是錯的。實作時要連同那一支一起刪，或換成明確的「要再讀」。
- 估計增減：產品約減 110 行、加 25 行（M3 與新回答文字）。
- 測試：有用到回條或重試憑證的檔案包括 `knowledge-page-review-basis`、`save-flow`、`source-marks`、`unread-citation`、`read-shown`、`mcp/knowledge-page-receipt-bound`、`mcp/server`、`mcp/knowledge-page-receipts`。我只數了關鍵字出現次數，沒逐一分類哪些測試是在驗「回條本身」（該刪）、哪些只是借回條當便利（該改成重讀）。

## 紅隊的輕微項目
### L

- **L1 重存會一直長版本**：對沒顯示而有標記的段落重存相同內容，每次都多一個版本，標記也不清。三次重存後 head 由版本 1 到 4，起點由 1 到 2。
- **L2 說明會誤導**：
  - `markChecked` 的說明寫「save that section again to clear a source check」，但用沒顯示該段的憑證存並不會清。
  - 建議改成「先用 `headings` 讀該段再存」。技能文件「Written sections lose `needsReview` but for unshown sources」也用同一句取代。
- **L3 註解錯位**：`LAST_ID` 插在 `READABLE_SESSIONS` 的說明與宣告之間（約 403–411 行），那段說明因此對錯對象。移到註解上方即可。
- **L4 缺測試**：重試時找不到讀取的版本，改成「不藏任何段」沒有測試抓到（錯版 8）。
- **L5 缺測試**：重複標題也給前身（錯版 10）、寫過的段落永遠留在 H（錯版 4），都沒有測試抓到。


處置：L1 移除回條後重驗，若仍會一直長版本，內容、引用與記號都沒變就不要產生新版本；L2、L3 照建議改；錯版 4、8 隨回條與重試移除而消失，錯版 10 補測試。

## 重現程式（改成「寫完或衝突後先重讀」的流程，搬成正式測試）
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

## 完成條件
- 紅隊 M1 到 M4 與顧問必測反例都是正式測試，先在基準看到紅（只在拿掉後才有意義的流程，寫明原因）。既有的測試分兩類處理：驗回條本身的刪掉，只是借回條當便利的改成重讀；逐條列出歸類與原因，不得放寬期望值。
- 隨機歷史 500 段以上（重複標題、改名、搬移、網頁編輯、別人寫入、匯出到另一台、提醒藏起）：對真值漏 0；另一台只准多不准漏。
- 錯版：P′ 不看 H、k′ 取現在、基線不取最小值、基線不和讀取時間取小、H 有未知基線卻回已知、只修一個入口、留著回條、留著重試憑證，全部變紅。
- MCP 層實量：三次單段更新、三段一次送齊、一次衝突重試，改前改後的呼叫數與字元。回條寬度上限與閱讀預算 36,900 都要過。
- 收工檢查：`pnpm install --frozen-lockfile`、`pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`；storage、mcp、core 的 test:coverage 逐一跑；desktop-core 整套、`pnpm test:rest`、`pnpm test:scripts`、`pnpm test:work`（和起點比，列出不同的案例，不改帳本）；新測試在 Node 24.24.0 也跑。每個提交單獨可建置、過型別與相關測試。
- 不改任何登記檔、上限或 body-differences；需要改就列出來。
- 不做前例研究：理由：顧問已查 Kubernetes 與 git，衝突後都要求重新讀取；成功寫入可續寫的理由不適用，因為這裡的憑證還代表讀到了什麼。

## 四問（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則 S/redesign/brief-principles.md（重點：根因、公式優先、不疊床架屋、能刪就刪、不為過關動測試、結果如實）。工作記錄 S/wi-q/p32-redteam2-1226.out。先讀 `.claude/skills/worklog-backend`。

## 資源與固定規則
- 資源：可跑測試：整台機器都是你的；單一前景指令十分鐘內，長的放背景。Node 從 nodejs.org 下載並核對 SHA256。
- 只推 claude/p32-read-only-tokens。不開 PR、不留言、不派子代理、不建立工作階段或排程、不寫 Work Intelligence、不改記憶筆記。只用合成資料；外部請求不含專案名稱或使用者資訊。被拒的操作不繞過，回報即可。
- 提交訊息英文，寫原因與影響，寫「Not to be released on its own.」；結尾兩行：`Co-Authored-By: Claude Code <noreply@anthropic.com>` 與 `Claude-Session: https://claude.ai/code/session_01VUVzVCVff3Vada52sjRxA1`。不寫模型名稱。

## 輸出
最後一則回覆，繁體中文，標題「# 知識頁憑證只由讀取發出 回報」：第一行分支與完整 SHA；提交；test:work 與起點不同的案例；刪除與新增的行數；錯版表；改過期望值的測試逐條原因；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
