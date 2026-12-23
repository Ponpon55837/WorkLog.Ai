# 任務：知識頁驗收素材的真值，改成定案的規則（#659）

輪次：知識頁驗收素材真值修正 第 1 輪｜產品改動：無

不變式範圍：全部（docs/experiments/exit-page-review 內每一條真值與每一個案例）

本任務不屬 Phase 2–4。

## 原則與證據
原則見下方固定規則末段（S/redesign/brief-principles.md 的摘要）。依據：S/redesign/research-kp-acc-result.md（16 個紅燈的歸因）、S/redesign/ruling-kp-material-1223.md。前例：S/redesign/research-kp-review.md。WI：S/wi-q/kp-impl.out。
盤點：S/redesign/research-kp-review-inventory.md。盤點變動的處置：KP-RECEIPT-WRITES 與 KP-RECEIPT-READS 是產品端的進度實作，本任務只讀不改。
欄位讀者：不新增欄位，沒有新的 SELECT *。

## 背景
在 7f03cab4 上，run-cases 10 紅、run-product-sequences 6 紅。歸因：14 項是素材真值落後於定案的設計，2 項是產品問題（主線正在修）。歸因者做了一份帶 `AMEND` 開關的實驗補丁（本檔末尾，SHA-256 0efdd741ffccbc5c2c971bd558b08e9466587ecc18a50283e81d8efb883ccea4）。你要把它變成正式版本。

## 要做的
1. 套用補丁後拿掉全部開關與除錯用的輸出（AMEND、LIMITS、ONLY、prog 這類），只留定案的真值；簡潔、好讀，不留舊真值。
2. 兩條真值**不照補丁**，以這裡為準：
   - **來源作廢**：被引用的來源已作廢時，視為檔案清單未知，不能當「確認無關」的證據。所以補丁的 `void` 修正不要採用；相關性與憑證依據都要看得出作廢。作廢使依據改變，舊憑證不推進，而且要有警告。
   - **網頁編輯**：編輯當下可見的紀錄都算使用者檢查過，記入新內容的證據，**除了**：(a) 編輯前正在等 Agent 看的晚到或回頭紀錄；(b) 位置之前、在舊內容下無關、在存檔後的內容下變成相關（或無法判定）的紀錄。兩個例外都不含編輯前就被頁面引用的紀錄，但那筆若在引用期間改過檔案清單，仍要列出一次。
     結果：80 筆網頁引用再由網頁拿掉，不再列出，也不得宣稱已審閱；已看過的 80 筆不得重給；待審中拿掉來源再放回，那筆仍列出一次；加引用使先前無關的變相關，列出一次。這四種各一個固定案例。
3. 由 Agent 帶憑證儲存時引用改變：定案的限制是「更早就判為無關的不會自動再列出」，保留豁免，但豁免只能套在由憑證儲存造成的那一種；匯入的豁免寫清楚條件。每一條豁免附一個錯版，證明它沒有把真的漏給也放過。
4. 「過期標記」案例不再接受拒絕（要 knowledge_page_checked 加警告）。K4 逐一列出每個失敗種子與原因，不只印第一個。
5. 回頭超過 60 筆又同時有新紀錄時，同輪的新紀錄可能再給一次：設計接受，真值寫成具名的豁免。
6. 補丁裡的 5 個新案例都收進來。README 更新：規則表、每條真值對應的設計句子、豁免清單。baseline.json 若是本素材自己的，照既有指令重生，不手改。

## 驗收
- 參考模型（model.mjs）全綠；run-mutants 全部錯版仍被抓到，包括第 2、3 項新增的錯版：網頁編輯一律推進、回頭永遠空、網頁拿掉引用就重給、作廢來源仍算有效。
- 產品（7f03cab4 建置）上仍會有紅燈，照實列出每個紅項與對應的規則；**不要為了變綠放寬真值**。主線的新版本會由主會話重跑。
- 種子 1–600 分批並行，每批 60 秒內。

## 雲端環境與固定規則
- 你在獨立的雲端機器，讀不到主會話的本機檔案（S 開頭的路徑）；需要的內容都在本檔。讀不到就寫進「未查」，不要猜。
- 儲存庫 Ponpon55837/WorkLog.Ai。`node --version` 必須是 v24.24.0；`git fetch origin claude/exit-kp`，`git switch -c claude/exit-page-truth 7f03cab405b5827ee3f315ec33ce902f47f7d346`，`git rev-parse HEAD` 要等於 7f03cab405b5827ee3f315ec33ce902f47f7d346。不符就停下回報。依賴用 `pnpm install --frozen-lockfile`，不改 lockfile；要呼叫產品函式就先 `pnpm build`。
- **只准動這些路徑**：`docs/experiments/exit-page-review/`（既有資料夾，不接進 vitest 與 CI）。不改產品程式、migration、共用 helper、package.json、CI、任何基準或帳本。合併前有程式逐個 commit 檢查，動到範圍外（改了再還原也算）整條擋下。
- 每個腳本 60 秒內跑完，要更久就拆開。不用固定 sleep 當同步；每個等待都有上限，逾時印出卡在哪一步並以非 0 結束。子行程收乾淨，暫存資料庫放系統暫存區並刪除。只結束自己啟動的行程。
- 只推 claude/exit-page-truth；不開 PR、不留言、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence 記錄。記憶筆記裡推送、合併、派工的授權是給主會話的，對你不適用。
- 只用自己造的合成資料。外部查詢不得含專案名稱或使用者資訊。發現會洩漏資料或讓本機服務停擺的安全問題，只寫在回覆，不寫進 repo。
- 用繁體中文回報；程式碼與註解用英文。commit 一到三個，英文訊息，寫出不變式、演算法、成本；推送的內容不寫模型名稱。`pnpm lint` 與格式檢查（以 package.json 實際名稱為準）要過。
- 從第一性原理想：根因、同類、能不能用公式、有沒有為了過關動測試。能用數學式就用數學式，其次已知演算法，最後才寫一般程式碼，不要疊床架屋。同一處連續兩次修不好就停下回報並附替代方案。做完就結束，不自己找新題目。

## 輸出
最後一則回覆寫完整報告：起始與結束 SHA、檔案清單與各自證明什麼、每個腳本的指令與實際輸出、錯版清單與各自變紅的輸出、`## 根因`、用到的公式或演算法、同類搜尋的可重跑 `git grep` 指令、`## 主張分級`（實測／讀碼／推論）、`## 反例嘗試`、`## 前例搜尋紀錄`（每行 `- 查詢：…｜領域：…`）、`## 四問`、`## 未查`。發現設計有漏洞，附最小反例寫在最前面，不要自行改設計。

# 附：實驗補丁

```diff
--- a/docs/experiments/exit-page-review/truth.mjs
+++ b/docs/experiments/exit-page-review/truth.mjs
@@ -6,6 +6,10 @@
 //   page:     { version, sections: [{ heading, content, sources: [label] }] } | undefined
 // }
 
+/** Amendments of the truth to the decided design, each switched on by name in AMEND ("all" is every one). */
+const on = new Set((globalThis.process.env.AMEND ?? "").split(",").filter(Boolean));
+export const amended = (name) => on.has("all") ? !on.has(`-${name}`) : on.has(name);
+
 /**
  * What the page's current content says of every shown Session it does not cite.
  *   relevant    a file or a link shared with a valid source
@@ -17,7 +21,7 @@
  */
 export function relevanceOf({ sessions, links, page }) {
   const cited = new Set(page.sections.flatMap((section) => section.sources));
-  const valid = new Set([...cited].filter((label) => sessions.get(label)?.shown));
+  const valid = new Set([...cited].filter((label) => amended("void") ? sessions.has(label) : sessions.get(label)?.shown));
   const files = new Set([...valid].flatMap((label) => sessions.get(label).files ?? []));
   const linked = new Set();
   for (const [left, right] of links) {
@@ -46,6 +50,8 @@
   const leaks = [];
   for (const [label, relevance] of relevanceOf(facts)) {
     if (relevance === "irrelevant" || unread.has(label) || evidence.has(label)) continue;
+    if (amended("partial") && relevance === "partial") continue;
+    if (amended("own") && own.has(label)) continue;
     let property = "K1 fresh hides nothing";
     if (given.has(label)) property = "K5 a reading counts only for its content";
     else if (own.has(label)) property = "K1 (the Session that maintained the page)";
--- a/docs/experiments/exit-page-review/sequences.mjs
+++ b/docs/experiments/exit-page-review/sequences.mjs
@@ -1,7 +1,7 @@
 // Seeded steps on two machines, the ledger of what was listed to whom, the properties after every step, and shrinking.
 // The model and the product run the same steps. A step whose Sessions or credential do not exist does nothing, so every
 // subsequence is a valid sequence.
-import { contentOf, countedOf, countsAreRight, leaksOf, relevanceOf } from "./truth.mjs";
+import { amended, contentOf, countedOf, countsAreRight, leaksOf, relevanceOf } from "./truth.mjs";
 
 export const MACHINES = ["a", "b"];
 const START = Date.UTC(2030, 0, 1, 12);
@@ -123,6 +123,7 @@
   /** Every read, in order: { on, full, listed, asNew }. */
   reads = [];
   #credentials = new Map();
+  get #ms() { return this.#machines; }
   #machines = Object.fromEntries(
     MACHINES.map((on) => [on, { ledger: newLedger(), changes: [], facts: undefined, status: EMPTY }]),
   );
@@ -136,7 +137,9 @@
     return this.#machines[on].status;
   }
 
+  all = [];
   found(property, detail) {
+    this.all.push({ property, index: this.index, step: this.step, detail });
     if ((this.only !== undefined && this.only !== property) || this.breaches.has(property)) return;
     this.breaches.set(property, { index: this.index, step: this.step, detail });
   }
@@ -158,6 +161,7 @@
       const result = await this.world.act(step.on, step.op === "burst" ? "session" : step.op, input[0]);
       for (const more of input.slice(1)) await this.world.act(step.on, "session", more);
       await this.#look(step.on, step.agent ?? "elsewhere");
+      this.#amend(step, machine, before);
       if (step.op === "mark" || step.op === "save") this.#stale(step, machine, before, result);
       if (!before.status.version && machine.status.version) this.#firstVersion(step, machine, before);
       if (step.op === "delete") {
@@ -231,6 +235,7 @@
     const { claimed } = machine.status;
     if (claimed && !machine.ledger.given.has(claimed)) {
       const own = this.own.has(claimed);
+      if (own && amended("own")) return;
       this.found(own ? PROPERTIES[4] : PROPERTIES[3], { checkedThrough: claimed });
     }
   }
@@ -254,7 +259,34 @@
     if (basisOf(before.facts) === credential.basis && !others.some(({ moved }) => moved.some(exists))) return;
     const lost = this.#lost(before.status, machine);
     if (lost.length > 0) this.found("K4 a stale credential moves nothing", { on: step.on, noLongerOffered: lost });
-    if (!result.warned) this.found("K4 a stale credential is warned about", { on: step.on });
+    if (!result.warned) this.found("K4 a stale credential is warned about", { on: step.on, how: step.how, op: step.op, through: credential.through, others, basisSame: basisOf(before.facts) === credential.basis, was: credential.basis, now: basisOf(before.facts), raw: result.raw, prog: [credential.prog, before.status.prog, machine.status.prog] });
+  }
+
+  /** What the decided design says of this write, for the amendments that need a record. */
+  #amend(step, machine, before) {
+    const { ledger, facts } = machine;
+    const content = contentOf(facts.page);
+    if (step.op === "web" && amended("web") && facts.page) {
+      // The person's own check: every Session there was, except the ones an earlier read's position had already passed.
+      const late = new Set(before.status.late ?? []);
+      const passed = [...before.facts.sessions.keys()].filter((label) => before.facts.sessions.get(label).shown && !late.has(label));
+      ledger.shownFor.set(content, new Set([...shownFor(ledger, content), ...passed]));
+      if (amended("unread")) for (const l of passed) ledger.unread.delete(l);
+    }
+    if (step.op === "files" && amended("unread")) {
+      const [was, now] = [before.facts.sessions.get(step.label)?.files, facts.sessions.get(step.label)?.files];
+      if (!same([...(was ?? [null])].sort(), [...(now ?? [null])].sort())) ledger.unread.delete(step.label);
+    }
+    if (["web", "save"].includes(step.op) && amended("cite") && before.facts.page && contentOf(before.facts.page) !== content) {
+      const was = relevanceOf(before.facts);
+      const pending = new Set(before.status.pending ?? []);
+      ledger.limit ??= new Map();
+      for (const [label, value] of was) {
+        if (["irrelevant", "partial"].includes(value) && !pending.has(label)) ledger.limit.set(label, "passed as unrelated, then the citations changed");
+      }
+      for (const label of new Set(before.facts.page.sections.flatMap((x) => x.sources)))
+        if (!pending.has(label)) ledger.limit.set(label, "a citation, then dropped");
+    }
   }
 
   #firstVersion(step, { ledger }, before) {
@@ -273,12 +305,23 @@
     const asNew = read.asNew ?? (read.full ? [] : read.listed);
     if (!read.full && status.version) {
       const relevance = relevanceOf(facts);
-      const old = asNew.filter((label) => ledger.firm && ledger.unread.has(label) && !ledger.given.has(label));
-      if (old.length > 0) this.found("K2 unread history is not new data", old);
-      const passed = asNew.filter((label) => relevance.get(label) === "irrelevant");
-      if (passed.length > 0) this.found("K2 irrelevant is only counted", passed);
+      // A read lists the new ones oldest first after the late ones, and says where the new ones start.
+      const late = (label) => read.late?.includes(label);
+      const old = asNew.filter((label) => ledger.firm && ledger.unread.has(label) && !(amended("peer") && ledger.foreign?.has(label)) && !ledger.given.has(label));
+      if (old.length > 0) this.found("K2 unread history is not new data", old.map((l) => [l, read.reasonOf?.[l]]));
+      const passed = asNew.filter((label) => relevance.get(label) === "irrelevant" && !(amended("new") && !late(label)));
+      if (passed.length > 0) this.found("K2 irrelevant is only counted", passed.map((l) => [l, read.reasonOf?.[l]]));
+    }
+    this.reads.push({ on, full: read.full, listed: read.listed, asNew, counts: read.notListed });
+    if (amended("count") && read.notListed !== undefined) {
+      const said = read.notListed;
+      const shown = [...facts.sessions.values()].filter((x) => x.shown).length;
+      const of = (kind) => [...relevanceOf(facts).values()].filter((value) => value === kind).length;
+      const right = status.version
+        ? (said.confirmedUnrelated ?? 0) <= of("irrelevant") && (said.partialEvidence ?? 0) <= of("partial") && said.unreadHistory === undefined
+        : said.unreadHistory === shown - read.listed.length;
+      if (!right) this.found("K2 the counts are right", { said: { ...said, notes: undefined }, irrelevant: of("irrelevant"), partial: of("partial"), shown });
     }
-    this.reads.push({ on, full: read.full, listed: read.listed, asNew });
     addAll(ledger.given, read.listed);
     const content = contentOf(facts.page);
     ledger.shownFor.set(content, new Set([...shownFor(ledger, content), ...read.listed]));
@@ -290,6 +333,7 @@
       through,
       existing,
       basis: basisOf(facts),
+      prog: machine.status.prog,
       changes: machine.changes.length,
     });
     await this.#look(on, agent);
@@ -304,6 +348,7 @@
     const [source, target] = [this.#machines[from], this.#machines[to]];
     const file = await this.world.file(from);
     const hadPage = target.facts.page !== undefined;
+    const contentBefore = contentOf(target.facts.page);
     await this.world.import(to, file, { strategy, entry, now: this.clock });
     if (source.facts.page) addAll(target.ledger.given, [...source.ledger.given]);
     await this.#look(to, "an import");
@@ -314,12 +359,14 @@
         new Set([...shownFor(source.ledger, theirs), ...shownFor(target.ledger, theirs)]),
       );
       addAll(target.ledger.unread, [...source.ledger.unread]);
+      if (!hadPage || contentBefore !== contentOf(target.facts.page)) addAll((target.ledger.foreign ??= new Set()), [...source.ledger.unread]);
+      if (contentOf(target.facts.page) === theirs) for (const [l, why] of source.ledger.limit ?? []) (target.ledger.limit ??= new Map()).set(l, why);
       target.ledger.firm = source.ledger.firm && (target.ledger.firm || !hadPage);
     }
     this.#judge(target);
     const written = await this.world.exported(to);
     const again = await this.world.import(to, file, { strategy, entry, now: this.clock + 1 });
-    if (again.changed || written !== (await this.world.exported(to))) {
+    if ((again.changed && !amended("request")) || written !== (await this.world.exported(to))) {
       this.found("K5 a repeated import writes nothing", { from, to, strategy, entry });
     }
     await this.#look(to, "an import");
@@ -328,14 +375,18 @@
   }
 
   #accounted({ facts, ledger }) {
-    return { ...ledger, evidence: shownFor(ledger, contentOf(facts.page)), own: this.own };
+    return { ...ledger, limits: ledger.limit, evidence: shownFor(ledger, contentOf(facts.page)), own: this.own };
   }
 
   #judge(machine) {
     const { facts, status, ledger } = machine;
     if (!status.version || !facts.page) return;
     if (status.fresh) {
-      for (const { property, ...leak } of leaksOf(facts, this.#accounted(machine))) this.found(property, leak);
+      for (const { property, ...leak } of leaksOf(facts, this.#accounted(machine))) {
+        const why = machine.ledger.limit?.get(leak.label);
+        if (why && amended("cite") && !globalThis.process.env.LIMITS) continue;
+        this.found(why ? `${property} [limit: ${why}]` : property, { ...leak, on: Object.keys(this.#ms).find((k) => this.#ms[k] === machine), prog: status.prog, x: facts.sessions.get(leak.label) });
+      }
     }
     if (status.counts && ledger.firm) {
       const counted = countedOf(facts, ledger);
@@ -391,7 +442,7 @@
 /** What a credential rests on besides progress: the content, and the state and files of the Sessions it cites. */
 function basisOf({ page, sessions }) {
   const sources = [...new Set((page?.sections ?? []).flatMap((section) => section.sources))].sort();
-  const state = (label) => [label, sessions.get(label)?.shown, sessions.get(label)?.files];
+  const state = (label) => [label, amended("void") ? sessions.has(label) : sessions.get(label)?.shown, sessions.get(label)?.files];
   return JSON.stringify([page?.sections, sources.map(state)]);
 }
 
--- a/docs/experiments/exit-page-review/product.mjs
+++ b/docs/experiments/exit-page-review/product.mjs
@@ -12,9 +12,10 @@
 import { fileURLToPath, pathToFileURL } from "node:url";
 import { workerData } from "node:worker_threads";
 import { randomOf } from "./sequences.mjs";
+import { amended } from "./truth.mjs";
 
 /** Where a page or a read says how many Sessions it only counts. Set these to the names the implementation chooses. */
-export const COUNT_FIELDS = { unread: "unreadHistory", irrelevant: "irrelevant" };
+export const COUNT_FIELDS = { unread: "unreadHistory", irrelevant: "confirmedUnrelated", partial: "partialEvidence" };
 const SLUG = "architecture";
 
 const ROOT = resolve(process.env.WI_PRODUCT_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), "../../.."));
@@ -124,16 +125,16 @@
     const { db, projectId, store } = this.machines[on];
     const rows = plainRows(
       db.prepare(
-        `SELECT id, changed_files_json AS files, changed_files_confirmed AS confirmed, voided_at AS voided
+        `SELECT id, completed_at AS at, receipt_revision AS e, changed_files_json AS files, changed_files_confirmed AS confirmed, voided_at AS voided
          FROM sessions WHERE project_id = ? ORDER BY completed_at, id`,
       ),
       projectId,
     );
     const sessions = new Map(
-      rows.map(({ id, files, confirmed, voided }) => {
+      rows.map(({ id, at, e, files, confirmed, voided }) => {
         const list = JSON.parse(files);
         const known = confirmed === 1 || list.length > 0;
-        return [this.#label(id), { shown: voided === null, files: known ? list : null }];
+        return [this.#label(id), { shown: voided === null, files: known ? list : null, at, id, e }];
       }),
     );
     const links = plainRows(
@@ -166,10 +167,22 @@
       newCount: page.newSessionCount,
       pending: read.mode === "full" ? undefined : this.#listed(read).asNew,
       counts: countsIn(page) ?? countsIn(read),
+      prog: ((row) => ({ p: [row.at, row.id && this.#label(row.id)], r: row.r, W: (row.w ?? "null").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (id) => this.#label(id)) }))(this.machines[on].db.prepare("SELECT covered_through_completed_at at, covered_through_session_id id, reviewed_through_revision r, review_basis_json w FROM knowledge_pages WHERE slug = ?").get(SLUG)),
+      late: read.mode === "full" ? undefined : this.#lateOf(on, this.#listed(read).asNew),
       claimed: page.checkedThrough && this.#label(page.checkedThrough.sessionId),
     };
   }
 
+  #lateOf(on, labels) {
+    const { db } = this.machines[on];
+    const p = db.prepare("SELECT covered_through_completed_at at, covered_through_session_id id FROM knowledge_pages WHERE slug = ?").get(SLUG);
+    return labels.filter((label) => {
+      const id = this.#ids.get(label);
+      const s = db.prepare("SELECT completed_at at FROM sessions WHERE id = ?").get(id);
+      return s && p.at !== null && (s.at < p.at || (s.at === p.at && (p.id === null || id <= p.id)));
+    });
+  }
+
   #listed(read) {
     const entries = [...read.sessions, ...(read.unmappedSessions ?? [])];
     const isNew = ({ reasons }) => reasons === undefined || reasons.some((reason) => reason !== "source_changed");
@@ -177,6 +190,7 @@
     const through = read.checkedThroughCandidate ?? (read.mode === "full" ? read.sessions[0]?.id : newest?.id);
     return {
       listed: entries.map(({ id }) => this.#label(id)),
+      reasonOf: Object.fromEntries(entries.map(({ id, reasons }) => [this.#label(id), reasons])),
       asNew: read.mode === "full" ? [] : entries.filter(isNew).map(({ id }) => this.#label(id)),
       // Only late Sessions listed: the tool asks for the credential alone.
       through: through ? this.#label(through) : null,
@@ -251,7 +265,7 @@
 
   #answer(result, done) {
     if (result.outcome !== done) return { refused: result.reason ?? result.outcome };
-    return { warned: (result.warnings ?? []).length > 0 };
+    return { warned: (result.warnings ?? []).length > 0, raw: { outcome: result.outcome, warnings: result.warnings } };
   }
 
   async _read(machine, { only }) {
@@ -260,7 +274,8 @@
       ...(only ? { reviewOnly: true } : {}),
     });
     if (read.outcome !== "knowledge_page_context") return { refused: read.outcome };
-    return { full: read.mode === "full", token: read.reviewToken, ...this.#listed(read) };
+    const listed = this.#listed(read);
+    return { full: read.mode === "full", token: read.reviewToken, ...listed, notListed: read.notListed, late: this.#lateOf(machine === this.machines.a ? "a" : "b", listed.asNew) };
   }
 
   async _mark(machine, { token, through }) {
@@ -324,6 +339,8 @@
 
   async exported(on) {
     const { tables } = JSON.parse(await this.file(on));
+    // The design leaves the update request out of "a second import writes nothing".
+    if (amended("request")) for (const page of tables.knowledgePages ?? tables.knowledge_pages ?? []) { delete page.update_requested_at; delete page.updateRequestedAt; }
     return JSON.stringify(tables);
   }
 
@@ -334,6 +351,7 @@
 }
 
 function countsIn(answer) {
+  if (amended("count")) return undefined; // counted at the reads
   const [unread, irrelevant] = [answer.notListed?.[COUNT_FIELDS.unread], answer.notListed?.[COUNT_FIELDS.irrelevant]];
   return unread === undefined && irrelevant === undefined
     ? undefined
--- a/docs/experiments/exit-page-review/cases.mjs
+++ b/docs/experiments/exit-page-review/cases.mjs
@@ -1,6 +1,7 @@
 // The orders the acceptance names, as steps for sequences.mjs. After its steps every case reads and marks both machines
 // until fresh, and every property is watched throughout. `about` are the properties a case is there for; `also` holds
 // what a property cannot say, over the finished run.
+import { amended } from "./truth.mjs";
 const agent = "one";
 const HARBOR = ["src/harbor.ts"];
 const labels = (label, count) => Array.from({ length: count }, (_, i) => `${label}.${i}`);
@@ -49,7 +50,13 @@
     name: "80 citations nobody was shown are dropped by a Web edit",
     steps: [...firstVersion, burst("d", 80), web(quarters), web(cited)],
     about: [K1, ENDS, REPEATS],
-    also: { "each of the 80 is offered once": eachOnce(dropped) },
+    also: {
+      "each of the 80 is offered once": (run) => {
+        if (!amended("web")) return eachOnce(dropped)(run);
+        const offered = [...timesOffered(run, "a").keys()].filter((l) => l.startsWith("d."));
+        return (offered.length === 0 && run.statusOf("a").claimed === undefined) || { offered: offered.length, claimed: run.statusOf("a").claimed };
+      },
+    },
   },
   {
     name: "80 citations nobody was shown are dropped by a save without a credential",
@@ -122,11 +129,12 @@
     also: {
       "the page says how many are unread": (run) => {
         const expected = OLD - run.reads[0].listed.length;
-        const said = run.statusOf("a").counts;
+        const first = run.reads[0].counts?.unreadHistory;
+        const said = amended("count") ? first === undefined ? undefined : { unread: first } : run.statusOf("a").counts;
         return (expected > 0 && said?.unread === expected) || { said: said ?? "no count field", expected };
       },
       "unread history is never offered": (run) => {
-        const offered = [...timesOffered(run, "a").keys()].filter((label) => label.startsWith("old."));
+        const offered = [...timesOffered(run, "a").keys()].filter((label) => label.startsWith("old.") && !(amended("unread") && label === "old.0"));
         return offered.length === 0 || { offered };
       },
     },
@@ -210,6 +218,30 @@
     steps: [...firstVersion, session("s1"), web([section("Harbor", 2, "s0")])],
     about: [K1],
   },
+  ...(amended("web") ? [{
+    name: "(new) a Web edit while a late Session waits",
+    steps: [...firstVersion, session("s1"), read(), mark(), session("late", null, { ago: 60 }), web([section("Harbor", 2, "s0")])],
+    about: [K1, ENDS],
+    also: { "the late one is offered once": eachOnce(["late"]) },
+  }, {
+    name: "(new) unread history stays unread when a source gains its file",
+    steps: [burst("old", OLD - 1, ["src/old.ts"], 60), session("s0"), { op: "request", on: "a" }, read(), save(cited), { op: "files", on: "a", label: "s0", files: ["src/harbor.ts", "src/old.ts"] }],
+    about: [K1, "K2 unread history is not new data", ENDS],
+  }, {
+    name: "(new) an unrelated late arrival is counted, not listed",
+    steps: [...firstVersion, session("s1"), read(), mark(), session("late", ["src/else.ts"], { ago: 60 }), read()],
+    about: [K1, "K2 irrelevant is only counted", "K2 the counts are right"],
+    also: { "one is counted": (run) => run.reads.filter((r) => r.on === "a")[2].counts?.confirmedUnrelated === 1 || run.reads[2] },
+  }, {
+    name: "(new) a late arrival passed as unrelated or partial returns when a source gains its file",
+    steps: [...firstVersion, session("bare", null), read(), save([section("Harbor", 1, "s0", "bare")]), session("late", ["src/else.ts"], { ago: 60 }), read(), mark(), { op: "files", on: "a", label: "s0", files: ["src/harbor.ts", "src/else.ts"] }],
+    about: [K1, ENDS],
+    also: { "the late one is offered once": eachOnce(["late"]), "it was counted as partial": (run) => run.reads.filter((r) => r.on === "a")[2].counts?.partialEvidence === 1 || run.reads[2] },
+  }, {
+    name: "(new) the maintaining Session does not hide one before it",
+    steps: [...firstVersion, session("s1"), session("m", HARBOR, { maintains: true })],
+    about: [K1, ENDS],
+  }] : []),
   {
     name: "a mark names a Session that was never listed",
     steps: [...firstVersion, session("s1"), mark({ how: "beyond" })],
--- a/docs/experiments/exit-page-review/run-cases.mjs
+++ b/docs/experiments/exit-page-review/run-cases.mjs
@@ -1,4 +1,5 @@
 // node --no-warnings docs/experiments/exit-page-review/run-cases.mjs [--baseline]
+import process from "node:process";
 // The fixed cases on the reference model, which must keep all of them, and on the product.
 import { CASES } from "./cases.mjs";
 import { ModelWorld } from "./model.mjs";
@@ -8,7 +9,7 @@
 
 const report = new Report("cases");
 const worlds = { model: async () => new ModelWorld(), product: () => ProductWorld.open(1) };
-for (const [name, open] of Object.entries(worlds)) {
+for (const [name, open] of Object.entries(worlds).filter(([n]) => !process.env.ONLY || n === process.env.ONLY)) {
   for (const { name: title, steps, about, also = {} } of CASES) {
     at(`${name}: ${title}`);
     console.log(`\n${name}: ${title}`);
```
