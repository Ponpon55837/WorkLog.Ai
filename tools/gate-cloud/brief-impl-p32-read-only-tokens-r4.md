# 任務：匯出檔也帶上「還沒核對的來源」，並收掉三個小問題（雲端，#659）

輪次：p32-source-marks 第 4 輪｜產品改動：有

不變式範圍：全部（每一個把段落的核對時間帶出這個資料庫的出口，以及每一個判斷「要不要建新版本」的地方）

基準：41e6f5d21（GitHub 分支 claude/p32-read-only-tokens 的尖端，完整 SHA 用 `git rev-parse origin/claude/p32-read-only-tokens` 取得）
分支：claude/p32-read-only-tokens-2（從基準開，只推這個分支）

退一步：段落核對這一處已三輪。考慮過：①在每條寫入路徑各算一次來源時間（不帶憑證的整頁儲存仍會漏，紅隊種子 1050 證明）；②停止、列為已知限制（另一台會以為段落已核對，屬資料正確性，不接受）；③規則只放在匯出那一點，並刪掉寫入端多餘的一半。採 ③：判斷只剩一處，程式變少。

共用狀態：有（knowledge_pages.source_marks_json 與段落的 sourcedThrough）。入口對照表 S/redesign/p3-source-marks-state.md；模型 S/redesign/p32-hidden-sections.model.out、S/redesign/p3-source-marks.model.out。S/ 開頭的檔案你讀不到，重點在下面。

裁定：S/redesign/ruling-p32-read-only-tokens.md、S/redesign/ruling-external-prior-art-659.md、S/redesign/ruling-p2-0-supplement.md；顧問：S/redesign/advice-p32-read-only-tokens.md；研究：S/redesign/research-p32-read-only-tokens-r4.md、S/redesign/research-p32-hidden-sections.md；盤點：S/redesign/research-p2-prestart-inventory.md；先前 WI：S/wi-q/p32-read-only-tokens-1226.out。紅隊：S/redesign/cloud/rep-rt-p32-read-only-tokens.md（H 0 M 1 L 3）。
欄位讀者：`git grep -nE "sourcedThrough|sourced_through|baselineOf|unreadBaseline|sourceNeedsCheck|SELECT \\*" -- packages apps` 逐一核對。
盤點處置：W1、W2、W6、W8、W9、N1、T1、C2、E1 的變動已在基準裡，不影響；W4 多的一處是整合線之後新增的 projects 更新語句，不在本基準、與知識頁無關，不影響。

## 使用者的裁決（不能打破）
- 已審閱、已確認不相關、未讀取三者不得混為一談；沿用既有資料結構，不新增機制；時鐘不準的根治留第四階段。

## 工作
### 1. M1：匯出端一條公式
```
C匯出(σ) = min( C(σ), min{ T(s) : 要核對(σ,s) } )，未知仍為未知
匯入端列 ⟺ T(s) ≥ C，所以本機列的每個來源，對方都會列
```
主會話已重現，套用下面的草稿後兩台、三台都正確。草稿只是起點：讀取要一次查完一頁的來源（json_each 主鍵查詢），不可每個引用一次查詢；和既有函式重複的部分合併。
```diff
diff --git a/packages/storage/src/knowledge-page-export.ts b/packages/storage/src/knowledge-page-export.ts
index 1174f7e05..1977b7391 100644
--- a/packages/storage/src/knowledge-page-export.ts
+++ b/packages/storage/src/knowledge-page-export.ts
@@ -19,6 +19,7 @@ import {
   type PagePoint,
   type ReviewBasis,
 } from "./knowledge-page-progress.js";
+import { parseMarks, baselineOf, sourceNeedsCheck } from "./knowledge-page-source-marks.js";
 import { compareSqlText } from "./sql-text-order.js";
 import { parseJson } from "./stored-json.js";
 
@@ -67,7 +68,7 @@ function firstPending(db: DatabaseSync, page: ProgressColumns, now: ReviewBasis,
 }
 
 /** `p` when nothing is pending, else the key of the last readable Session before the first pending one. */
-export function exportedPageRow(db: DatabaseSync, row: ProjectDataRow): ProjectDataRow {
+function exportedPosition(db: DatabaseSync, row: ProjectDataRow): ProjectDataRow {
   const page = db
     .prepare(
       `SELECT project_id, version, sections_json, reviewed_through_revision, review_basis_json,
@@ -108,3 +109,23 @@ export function exportedPageRow(db: DatabaseSync, row: ProjectDataRow): ProjectD
     checked_through_session_id: null,
   };
 }
+
+export function exportedPageRow(db: DatabaseSync, row: ProjectDataRow): ProjectDataRow {
+  const page = db.prepare("SELECT sections_json, source_marks_json, sourced_through FROM knowledge_pages WHERE id = ?")
+    .get(String(row.id)) as { sections_json: string; source_marks_json: string; sourced_through: string | null };
+  const marks = parseMarks(page.source_marks_json);
+  const read = db.prepare("SELECT content_seq AS seq, COALESCE(content_updated_at, updated_at) AS at FROM sessions WHERE id = ?");
+  let lowered = false;
+  const sections = parseJson<Array<{ sourceSessionIds: string[]; sourcedThrough?: string | null }>>(page.sections_json, []).map((section, index) => {
+    const baseline = baselineOf(section, page.sourced_through);
+    if (baseline === null) return section;
+    const least = section.sourceSessionIds.reduce((low, id) => {
+      const source = read.get(id) as { seq: number; at: string } | undefined;
+      return source && sourceNeedsCheck(marks[index], id, source.seq) && source.at < low ? source.at : low;
+    }, baseline);
+    if (least === baseline) return section;
+    lowered = true;
+    return { ...section, sourcedThrough: least };
+  });
+  return exportedPosition(db, lowered ? { ...row, sections_json: JSON.stringify(sections) } : row);
+}
```
重現程式（`node m1.mjs <已 build 的工作樹>`，四行裡 1、2、3 都要列 A）：
```js
import { mkdirSync, mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join, resolve } from "node:path";
const { WorkIntelligenceStore } = await import(resolve(process.argv[2], "packages/storage/dist/index.js"));
const projectRoot = join(mkdtempSync(join(tmpdir(), "m1-")), "p"); mkdirSync(projectRoot); let k = 0; const key = () => `k${(k += 1)}`;
const later = () => new Promise((r) => setTimeout(r, 5)); const page = { projectRoot, slug: "architecture" };
const sec = (heading, sourceSessionIds, content = heading) => ({ heading, sourceSessionIds, content });
const store = () => new WorkIntelligenceStore(":memory:"); const pid = (c) => c.listProjects()[0].id;
const send = (from, to) => { to.importProjectData({ bundle: structuredClone(from.exportProjectData({ type: "project", projectId: pid(from) })), strategy: "newer-wins" }); to.updateProject(pid(to), { status: "tracked" }); };
const flags = (c) => JSON.stringify((c.listKnowledgePages({ projectRoot }).items[0].reviewSections ?? []).map((r) => r.heading));
const save = async (c, read, body) => { await later(); const r = c.getKnowledgePageContext({ ...page, ...read }); const out = c.saveKnowledgePage({ ...page, idempotencyKey: key(), reviewToken: r.reviewToken, ...body }); if (out.outcome !== "knowledge_page_saved") throw new Error(JSON.stringify(out)); await later(); };
for (const rewrite of [false, true]) {
  const one = store(), two = store(), three = store(); one.updateProject(one.addProject("Apiary", projectRoot).id, { status: "tracked" });
  const fin = () => one.finalizeSession({ projectRoot, idempotencyKey: key(), title: "F", summary: "F.", changedFiles: [], verification: { status: "passed" } }).session.id;
  const s = fin(), x = fin(); send(one, two); await later();
  two.updateSessionSummary({ sessionId: s, idempotencyKey: key(), summary: "corrected on 2" });              // 1. computer 2 corrects s
  one.requestKnowledgePageUpdate(page); await save(one, {}, { sections: [sec("A", [s]), sec("B", [x])] });    // 2. computer 1 writes A from the old s
  send(one, two); const before = flags(two);                                                                   // 3. computer 2 names A
  if (rewrite) await save(two, { headings: ["B"] }, { upsertSections: [sec("A", [s], "A, not read")] });     // 4. computer 2 writes A without reading it
  const mine = flags(two); send(two, one); send(two, three);                                                   // 5. computer 1 and a third one import it
  console.log(`rewrite=${rewrite} | 2 after import ${before} | 2 now ${mine} | 1 ${flags(one)} | 3 ${flags(three)}`);
}
```
- 刪掉 `unreadBaseline` 變成多餘的那一半，只留「有一段未知就未知」；先證明拿掉後隨機歷史仍 0 漏列。
- 匯出後時間比本機小，不可因此讓內容相同的兩頁回報衝突，也不可讓頁面版本或審閱進度被改；同一份檔案匯入第二次必須零寫入；A→B→A 來回收斂。兩種策略、兩條匯入路徑、整庫匯出都要測。
- 多列只允許在本來就要核對的段落裡發生；其他段落多列必須是 0。
- `knowledge-page-read-only-tokens.test.ts` 的「is no newer than the read, when the unshown section is from a faster clock」期望值改為兩段都列：主會話同意，因為原本記的是限制。文件的已知限制同步刪改。其他既有期望值不准動。
### 2. L1：原樣重存但提醒沒清，不可多一版
`clearsSourceCheck` 只看實際被寫的那一段（用位置，不用標題），且 `s ∉ P′ ∧ content_seq(s) ≤ k` 才算清掉。同類：所有用標題找段落的地方查一遍。
### 3. L2：MCP 契約改成只有讀取顯示過的段落才算核對
`apps/mcp/src/contracts.ts` 那句同步改；說明總量上限 36,900 字元與完整度資源 3,000 字元不可超過；改完跑整個 apps/mcp 測試。
### 4. L3：衝突後的說明
改成用 upsertSections 重做自己的修改；整頁儲存要整頁重讀。
### 5. 補回一條測試
讀取後才把來源連到頁面、再標記為已審閱，用讀取憑證驗。

## 驗收
- 每條先看到紅再修；錯版至少 8 個，含「未知當成讀取時間」「匯出只看第一段」「不套公式」「用標題找段落」。
- 隨機歷史：單機 500 段以上、兩台與三台 600 段以上，真值不可呼叫產品的判斷；漏列 0。
- 匯出讀取量：400 頁、每頁 20 個來源，修前修後各量一次語句數與列數。
- `pnpm build`、`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、`node_modules/.bin/tsc -p tsconfig.e2e.json --noEmit` 都 0；storage、schema、server、mcp、agent-setup 的 `test:coverage`；`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`（26.15.1）與基準逐行比較，帳本不可改。
- 提交拆成：匯出公式；其餘小問題。每個單獨可過，CHANGELOG 同步。

## 四問（逐題有根據地回答）
根因、同類、能不能用公式、有沒有為了過關動測試。

## 限制
- 不開 PR、不在 GitHub 留言、不建立工作階段；只用合成資料。
- 產品文字、註解、提交說明不寫模型名稱、其他專案名稱、個人資料；提交寫明式子與成本，結尾用 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 資源：可跑測試：這是獨立容器。

## 原則與證據
S/redesign/brief-principles.md（從根因處理、同類一起找、能用式子就用式子、不為過關動測試；每個主張附指令與輸出）。
不做前例研究：理由：顧問已查過，這輪只是把既有判斷放到唯一出口。

## 輸出
最後一則回覆，繁體中文，標題「# 讀取憑證 第四輪回報」：結論；提交與完整 SHA；修前紅修後綠表；隨機歷史表；匯出讀取量；錯版表；改了期望值的測試逐條；「## 四問」「## 同類」「## 主張分級」「## 反例嘗試」「## 與前例的差異」「## 前例搜尋紀錄」「## 未查」。
