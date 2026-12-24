# 任務：匯入時核對摘要與請求的範圍，並收下結案稽核的測試

輪次：exit-p1-import-scope 第 1 輪｜產品改動：有

不變式範圍：單點（匯入時「子列重複存父列欄位」的一致性，加上稽核列的小項）

共用狀態：無（只在匯入計畫裡多一個比對，不新增存下的狀態）
欄位讀者：匯入讀檔案內容，不新增資料庫查詢；核對指令 `git grep -nE "SELECT \*" -- packages/storage/src`，不新增。

本任務是第一階段結案稽核後的補件，不屬 Phase 2–4。

基準：08266c76c53cb6ac4bc4d51221c9b667dc0d1022
分支：claude/exit-p1-import-scope。

不做前例研究：理由是這張 issue 已有前例研究與設計（見「依據」），本任務只照裁定實作。

## 根因
摘要列重複存了它的請求已有的範圍欄位，匯入時只重算其中的 `calendar_key`，其餘直接相信檔案，所以不一致的列照收或靜默消失。

## 式子
```
接受(摘要 r) ⟺ 請求(r) 存在 ∧ ∀ c ∈ REPORT_GROUP_COLUMNS ∖ {calendar_key}：r.c = 請求(r).c
不接受 ⇒ 整份匯入拒絕並點名該列（與現有「檔案內部不一致」的拒絕方式相同），不靜默丟列
編輯過(s) ⟺ s.updated_at > strftime('%Y-%m-%dT%H:%M:%fZ', s.created_at, '+60 seconds')
```

## 要做
1. 稽核的發現 M1 與它試過的最小修法附在本檔最後，照做並自己確認。兩條匯入路徑（一次讀入與分段讀取）都要。
2. **同類**：列出所有「子列重複存父列欄位」的表（例如帶 `project_id` 又帶父層 ID 的表），逐表查匯入時是否已核對。沒核對且會靜默丟列或存下不符值的，用同一個式子一起修；若超過三張表或需要新機制，停下列給主會話。
3. `session-repository.ts` 用 `julianday` 判斷「建立後超過 60 秒才更新」，剛好 60 秒會因浮點誤判。換成上面的文字比較。這個條件若出現在工作量帳本的案例而讓數字改變，停下回報。
4. 把稽核寫好的兩個測試檔（全文在本檔最後）收進 `tests/storage/`，檔名改成描述行為的名字。
5. 小項：`window-registry.ts` 的 `graph.pathDerived` 指名 P2-6d、`context.supplementLinks` 指名 P2-7b；`docs/releases/1.8.0-notes.md` 中英兩段補「匯出檔不含刪除標記；本機會記得已刪除的 Session 與知識頁，不會被舊檔加回來；永久刪除的專案不在此列」，先以現在的程式核對每一句，不符就照事實寫；`response-size.test.ts` 其他各項也印出位元組；`tests/repros` 的清單與檔頭更新成實際的檔案與階段。

## 不做
- 稽核的 L1、L3。匯出檔格式。

## 要有的測試（每個都要單獨跑，證明拿掉對應改動會變紅，輸出貼進報告）
- 稽核附的 21 個測試全過；其中 B23 六個在基準上要先是紅的。
- 60 秒邊界：59.999、60.000、60.001 秒各一例，換回 `julianday` 要紅。
- 既有斷言不為過關而改。契約真的改變才改，逐一列出是哪一個、為什麼。

## 四個自查問題（逐題回答，附證據）
- 是不是從根因處理？
- 同類的地方有沒有一起找過？
- 能不能改成用資料不變式算出來的公式？
- 有沒有為了過關而去動測試？

## 原則與證據
原則：S/redesign/brief-principles.md（主會話的檔案，你讀不到；重點是從根因出發、能用公式就用公式、其次已知演算法並在 commit 寫出名稱與成本、同類一起找、不疊機制、能刪就刪、不為過關動測試、結果如實）。S 開頭與 redesign/ 開頭的檔案你都讀不到，需要的內容都在本檔與 GitHub issue。
依據：#659 本文驗收節；工作記錄查詢 S/wi-q/s-lang0.out。

## 雲端環境與固定規則
- 儲存庫 Ponpon55837/WorkLog.Ai。Node 26.15.1（nodejs.org 下載並核對 SHASUMS256.txt）。`git fetch origin claude/exit-666-stack-r2`，`git switch -c claude/exit-p1-import-scope 08266c76c53cb6ac4bc4d51221c9b667dc0d1022`，`git rev-parse HEAD` 要等於基準。`pnpm install --frozen-lockfile`、`pnpm build`。
- 先讀 `.claude/skills/worklog-backend`、`worklog-code-layout` 的規範。
- 先寫出會失敗的測試，在基準上確認是紅的，再改產品。
- 分成兩個提交：一、匯入核對與同類；二、其餘小項。 每個提交都要能單獨建置、通過型別檢查與相關測試，且沒有未使用的匯出。每完成一個提交就推送。
- 不改資料庫結構、不加 migration。不改 `packages/storage/bench/work-baseline.json` 與任何凍結的門檻檔（含工具清單與回應大小的上限）。數字變了，或新查詢需要登記，就停下回報數字。
- 不放寬、不跳過任何檢查。commit 英文訊息，寫明式子；推送的內容不寫模型名稱，協作者寫 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
- 每個提交都要過：`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`node scripts/check-unused-exports.mjs`、受影響套件各自的 `test:coverage`（逐套件跑，一個紅不要停）、tests/scripts、掃描原始碼的帳本測試（version-rank-scan、version-rank-writes、adv675-p6-inventory、cross-join-naming、git-source-boundary）、`pnpm exec tsc -p tsconfig.e2e.json --noEmit`、`node packages/storage/bench/read-paths.bench.mjs 5000 --work --check`、等價測試 `TMPDIR=/tmp node --no-warnings packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M`。
- 長測試放背景並每隔一段時間看一次；不要同時跑兩個套件的覆蓋率。
- 測試資料全部合成。只推 claude/exit-p1-import-scope；不開 PR、不留言、不派子代理、不建其他工作階段或排程、不改記憶筆記、不寫 Work Intelligence。記憶筆記裡的授權是給主會話的，對你不適用。被拒的操作不繞過，回報即可。總計 3 小時內；做不完就推目前完整的提交並說明剩下什麼。

## 輸出
最後一則回覆，繁體中文，標題「# 匯入時核對摘要與請求的範圍，並收下結案稽核的測試結果」：起始與結束 SHA；每個提交做了什麼；式子落在哪個檔案哪一行；issue 驗收條件逐條對照（成立／不成立／不適用與理由）；變紅的證據；指令與實際輸出；要主會話裁定的清單；`## 根因`；`## 主張分級`（實跑／讀碼／推論）；`## 反例嘗試`；`## 與前例的差異`；`## 前例搜尋紀錄`（`- 查詢：…｜領域：…`，一兩個就夠）；`## 同類`（附 git grep 指令，路徑寫資料夾本身）；`## 測試`；`## 四問`；`## 未查`。


# 附錄一：稽核的發現與試過的修法

### M1：匯入不檢查摘要與請求的範圍（B23）

- **位置**：`packages/storage/src/project-data-transfer.ts` 的 `normalizeReportRows`（約 673 行）。它只從請求取 `calendar_key`。
- **反例**：把匯出檔裡的摘要改成別的日期或 `period: "week"`，匯入成功並存下不符的值；把 `project_id` 改成 null，該列直接消失。三種情況都沒有訊息，兩條匯入路徑都一樣。
- **範圍**：產品自己匯出的檔不會這樣，需要手改檔案或來源有錯。1.7.36 的整包匯入同樣照收，所以不是回歸。
- **重跑**：上面第一個測試檔加 `-t B23`。
- **最小修法**（已試過：B23 全過，8 個既有匯入與報告測試檔 229 個測試也全過；試完已還原）：

```diff
+/** The part of a report group a summary takes from its request as the file holds both; the calendar key is derived. */
+function reportScopeKey(row: ProjectDataRow): string {
+  return JSON.stringify(
+    REPORT_GROUP_COLUMNS.filter((column) => column !== "calendar_key").map((column) => row[column] ?? null),
+  );
+}
@@ normalizeReportRows
   const fileKeys = new Map(requests.map((row) => [String(row.id), row.calendar_key ?? null]));
+  const scopes = new Map(requests.map((row) => [String(row.id), reportScopeKey(row)]));
@@
-              "SELECT id, calendar_key FROM report_synthesis_requests WHERE id IN (SELECT value FROM json_each(?))",
+              `SELECT id, ${REPORT_GROUP_COLUMNS.join(", ")} FROM report_synthesis_requests
+               WHERE id IN (SELECT value FROM json_each(?))`,
             )
-            .all(JSON.stringify(outside)) as Array<{ id: string; calendar_key: string | null }>
-        ).map((row) => [row.id, row.calendar_key] as const),
+            .all(JSON.stringify(outside)) as Array<ProjectDataRow & { id: string; calendar_key: string | null }>
+        ).map((row) => {
+          scopes.set(row.id, reportScopeKey(row));
+          return [row.id, row.calendar_key] as const;
+        }),
   );
+  for (const row of bundle.tables.report_summaries) {
+    const scope = scopes.get(String(row.request_id));
+    if (scope !== undefined && scope !== reportScopeKey(row))
+      throw new ProjectDataTransferError(
+        "invalid_input",
+        `報告摘要 ${String(row.id)} 的期間、日期範圍或專案與它的請求 ${String(row.request_id)} 不同；沒有匯入任何資料。`,
+      );
+  }
```


# 附錄二：稽核寫好的測試


兩檔的 lint、格式和型別檢查都通過。共 21 個測試：15 過，6 個失敗全是 B23，要和 M1 的修法一起收。套上修法後，B23 的測試全過。

### `tests/storage/phase1-close-b.test.ts`

```ts
// Gate B rows that had no test (C4 list): B12 (restart in another zone), B14 (import work), B22 (calendar number forms),
// B23 (a summary's scope is its request's), B24 (source list without zone rules), B25 (the upgrade is a function of the
// file; a 1.7 backup into its own upgraded database).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { copyOf17Database, export17 } from "../helpers/time-hash-fixture.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
const zone = process.env.TZ;

afterEach(() => {
  vi.useRealTimers();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const T0 = Date.UTC(2026, 11, 1);
const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;
type Rows = Record<string, Array<Record<string, unknown>>>;
const rowsOf = (bundle: ProjectDataExport) => bundle.tables as unknown as Rows;

function workspace(): string {
  const directory = mkdtempSync(join(tmpdir(), "wi-phase1-close-"));
  directories.push(directory);
  return directory;
}

function open(path = ":memory:", backups?: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path, backups ? { backup: { directory: backups } } : {});
  stores.push(store);
  return store;
}

function close(store: WorkIntelligenceStore): void {
  stores.splice(stores.indexOf(store), 1);
  store.close();
}

function tracked(root: string, path?: string) {
  mkdirSync(root, { recursive: true });
  const store = open(path);
  const project = store.addProject("Synthetic orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, db: handle(store), projectId: project.id };
}

function publish(store: WorkIntelligenceStore, projectId: string, date: string, timeZone: string): string {
  const created = store.createReportSynthesisRequest({ period: "day", date, timeZone, projectId });
  if (created.outcome !== "report_synthesis_request") throw new Error(created.outcome);
  const saved = store.saveReportSummary({
    requestId: created.request.id,
    title: "Synthetic day",
    executiveSummary: "A synthetic day.",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [],
    generatedByAgent: "claude",
    promptVersion: "report-synthesis-v2",
  });
  if (saved.outcome !== "report_summary_saved") throw new Error(saved.outcome);
  return saved.summary.id;
}

/** `bundle` as 1.7 wrote it: no calendar, no records, one `is_current` flag per summary. */
function asLegacy(bundle: ProjectDataExport): ProjectDataExport {
  const copy = structuredClone(bundle);
  const tables = rowsOf(copy);
  tables.report_summary_replacements = [];
  for (const request of tables.report_synthesis_requests!) {
    delete request.calendar_json;
    delete request.calendar_key;
    delete request.time_zone;
  }
  for (const summary of tables.report_summaries!) {
    delete summary.calendar_key;
    summary.is_current = 1;
  }
  return copy;
}

const dump = (db: DatabaseSync, tables: readonly string[]) =>
  Object.fromEntries(
    tables.map((table) => [
      table,
      db
        .prepare(`SELECT * FROM "${table}"`)
        .all()
        .map((row) => JSON.stringify(row))
        .sort(),
    ]),
  );

function allTables(db: DatabaseSync): string[] {
  return (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE '%VIRTUAL%' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

describe("reports without a recorded zone (B12)", () => {
  it("gives the same summary after a restart in another zone, and writes nothing", () => {
    const here = workspace();
    const root = join(here, "orchard");
    const source = tracked(root);
    const id = publish(source.store, source.projectId, "2026-03-08", "UTC");
    const path = join(here, "data.sqlite");
    const target = open(path);
    importThrough("bundle", target, asLegacy(source.store.exportProjectData({ type: "all" })));
    // An imported project starts paused.
    for (const project of target.listProjects()) target.updateProject(project.id, { status: "tracked" });
    const tables = ["report_synthesis_requests", "report_summaries", "report_summary_replacements"];
    const before = JSON.stringify(dump(handle(target), tables));
    const revision = JSON.stringify(handle(target).prepare("SELECT * FROM change_revisions").all());
    close(target);
    for (const name of ["Pacific/Kiritimati", "America/Los_Angeles", "Asia/Kolkata"]) {
      process.env.TZ = name;
      expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toMatch(/Kiritimati|Los_Angeles|Kolkata|Calcutta/);
      const store = open(path);
      const listed = store.listReportSummaries({ period: "day", date: "2026-03-08" });
      expect(listed, name).toMatchObject({ summaries: [{ id }] });
      const listedProject = store.listProjects()[0]!.id;
      const state = store.getReportSynthesisState({ period: "day", date: "2026-03-08", projectId: listedProject });
      expect(state, name).toMatchObject({ summary: { id } });
      expect(JSON.stringify(dump(handle(store), tables)), name).toBe(before);
      expect(JSON.stringify(handle(store).prepare("SELECT * FROM change_revisions").all()), name).toBe(revision);
      close(store);
    }
  });
});

describe("importing many versions (B14)", () => {
  /** A file of `n` summaries over `n / 2` days in two zones, each its own request. */
  function file(root: string, n: number): ProjectDataExport {
    const source = tracked(root);
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let index = 0; index < n; index += 1) {
      vi.setSystemTime(T0 + index);
      const day = new Date(Date.UTC(2020, 0, 1) + Math.floor(index / 2) * 86_400_000).toISOString().slice(0, 10);
      const request = source.store.createReportSynthesisRequest({
        period: "day",
        date: day,
        timeZone: index % 2 ? "Asia/Taipei" : "UTC",
        projectId: source.projectId,
      });
      if (request.outcome !== "report_synthesis_request") throw new Error(request.outcome);
      source.db
        .prepare("UPDATE report_synthesis_requests SET status = 'completed', completed_at = requested_at WHERE id = ?")
        .run(request.request.id);
      source.db
        .prepare(
          `INSERT INTO report_summaries (id, request_id, period, range_from, range_to, project_id, calendar_key, title,
             executive_summary, generated_by_agent, prompt_version, created_at)
           SELECT 's-' || r.id, r.id, r.period, r.range_from, r.range_to, r.project_id, r.calendar_key, 't', 's', 'a',
             'v', r.requested_at FROM report_synthesis_requests r WHERE r.id = ?`,
        )
        .run(request.request.id);
    }
    vi.useRealTimers();
    return source.store.exportProjectData({ type: "all" });
  }

  it.skipIf(!vmStepsAvailable())("runs VM steps in proportion to the rows, and no statement picks a winner", () => {
    const root = join(workspace(), "orchard");
    const steps = [100, 1_000].map((n) => {
      const bundle = file(root, n);
      const target = open();
      const probe = withReadProbe(handle(target), () => importThrough("bundle", target, bundle));
      expect(handle(target).prepare("SELECT count(*) AS n FROM report_summaries").get()).toEqual({ n });
      const statements = [...probe.totals.bySql.keys()].filter((sql) => /report_summar/.test(sql));
      expect(statements.length).toBeGreaterThan(0);
      for (const sql of statements) {
        expect(sql).not.toMatch(/is_current/);
        expect(sql, "no statement orders versions to pick one").not.toMatch(/ORDER BY [^)]*created_at DESC/i);
      }
      return probe.totals.vmSteps!;
    });
    // Ten times the rows: at most ten times the steps (the fixed part only lowers the ratio); 5% for B-tree depth.
    expect(steps[1]! / steps[0]!).toBeLessThanOrEqual(10.5);
  });
});

describe("a request's stored calendar (B22, B24)", () => {
  it("imports [1, 2], 1e3 and like number forms as the one stored text, and refuses dates more than a day off", () => {
    const root = join(workspace(), "orchard");
    const source = tracked(root);
    const id = publish(source.store, source.projectId, "2026-01-02", "Asia/Taipei");
    const bundle = source.store.exportProjectData({ type: "all" });
    const request = rowsOf(bundle).report_synthesis_requests![0]!;
    const stored = String(request.calendar_json);
    const instants = JSON.parse(stored) as number[];
    const forms = [
      `[ ${instants.join(" , ")} ]`,
      `[${instants.map((value) => `${value / 1000}e3`).join(",")}]`,
      `[${instants.map((value) => `${value}.0`).join(",\n")}]`,
    ];
    for (const path of IMPORT_PATHS)
      for (const form of forms) {
        const copy = structuredClone(bundle);
        rowsOf(copy).report_synthesis_requests![0]!.calendar_json = form;
        rowsOf(copy).report_synthesis_requests![0]!.calendar_key = "c1:not-the-key";
        const target = open();
        importThrough(path, target, copy);
        expect(
          handle(target).prepare("SELECT calendar_json, calendar_key FROM report_synthesis_requests").get(),
        ).toEqual({ calendar_json: stored, calendar_key: request.calendar_key });
        expect(handle(target).prepare("SELECT id, calendar_key FROM report_summaries").get()).toEqual({
          id,
          calendar_key: request.calendar_key,
        });
      }
    // Every instant moved alike keeps the days in step; the second is the start of the date itself.
    const DAY = 86_400_000;
    const offset = Date.UTC(2026, 0, 2) - instants[1]!;
    for (const [shift, accepted] of [
      [-DAY + offset, true],
      [DAY + offset, true],
      [-DAY + offset - 1000, false],
      [DAY + offset + 1000, false],
    ] as const)
      for (const path of IMPORT_PATHS) {
        const copy = structuredClone(bundle);
        rowsOf(copy).report_synthesis_requests![0]!.calendar_json = JSON.stringify(
          instants.map((value) => value + shift),
        );
        const target = open();
        const run = () => importThrough(path, target, copy);
        if (accepted) expect(run, String(shift)).not.toThrow();
        else expect(run, String(shift)).toThrow();
      }
  });

  it("lists a request's sources without a zone rule", () => {
    const root = join(workspace(), "orchard");
    const { store, projectId } = tracked(root);
    for (const [key, at] of [
      ["in", "2026-01-01T17:00:00.000Z"],
      ["out", "2026-01-02T17:00:00.000Z"],
    ] as const)
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: key,
        summary: "Synthetic.",
        completedAt: at,
      });
    const created = store.createReportSynthesisRequest({
      period: "day",
      date: "2026-01-02",
      timeZone: "Asia/Taipei",
      projectId,
    });
    if (created.outcome !== "report_synthesis_request") throw new Error(created.outcome);
    const spy = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(() => {
      throw new Error("zone rules were read");
    });
    try {
      const context = store.getReportSynthesisContext({ requestId: created.request.id });
      if (context.outcome !== "report_context") throw new Error(context.outcome);
      expect(JSON.stringify(context)).toContain('"in"');
      expect(JSON.stringify(context)).not.toContain('"out"');
    } finally {
      spy.mockRestore();
    }
  });
});

describe("a summary's scope is its request's (B23)", () => {
  const CHANGES = [
    ["range", { range_from: "2026-01-05", range_to: "2026-01-05" }],
    ["period", { period: "week" }],
    ["project", { project_id: null }],
  ] as const;
  it.each(IMPORT_PATHS.flatMap((path) => CHANGES.map(([name, change]) => [path, name, change] as const)))(
    "refuses a summary row whose scope differs from its request's, naming it (%s, %s)",
    (path, _name, change) => {
      const source = tracked(join(workspace(), "orchard"));
      const id = publish(source.store, source.projectId, "2026-01-02", "UTC");
      const bundle = structuredClone(source.store.exportProjectData({ type: "all" }));
      Object.assign(rowsOf(bundle).report_summaries![0]!, change);
      const target = open();
      let message = "";
      try {
        importThrough(path, target, bundle);
      } catch (error) {
        message = (error as Error).message;
      }
      const stored = handle(target)
        .prepare("SELECT period, range_from, range_to, project_id FROM report_summaries WHERE id = ?")
        .get(id);
      expect({ stored, message }).toMatchObject({ stored: undefined, message: expect.stringContaining(id) });
    },
  );

  it("publishes with the scope its request row holds", () => {
    const { store, db, projectId } = tracked(join(workspace(), "orchard"));
    const id = publish(store, projectId, "2026-01-02", "Asia/Taipei");
    const columns = "period, range_from, range_to, project_id, calendar_key";
    expect(db.prepare(`SELECT ${columns} FROM report_summaries WHERE id = ?`).get(id)).toEqual(
      db.prepare(`SELECT ${columns} FROM report_synthesis_requests`).get(),
    );
  });
});

describe("the upgrade is a function of the file (B25)", () => {
  it("gives equal tables under two host zones", () => {
    const results = ["Pacific/Kiritimati", "America/Los_Angeles"].map((name) => {
      const { databasePath, directory, roots } = copyOf17Database();
      const raw = new DatabaseSync(databasePath);
      seedLegacyReports(raw);
      raw.close();
      process.env.TZ = name;
      vi.useFakeTimers({ toFake: ["Date"], now: T0 });
      const store = open(databasePath, join(directory, "backups"));
      const db = handle(store);
      const text = JSON.stringify(dump(db, allTables(db)));
      close(store);
      vi.useRealTimers();
      // The copies differ only in their temporary folders.
      return [...roots.values()].reduce(
        (all, root) => all.replaceAll(JSON.stringify(root).slice(1, -1), "<root>"),
        text,
      );
    });
    expect(results[1]).toBe(results[0]);
  });

  it.each(IMPORT_PATHS)("takes a 1.7 export into its own upgraded database: no conflict, no change (%s)", (path) => {
    const copy = copyOf17Database();
    const raw = new DatabaseSync(copy.databasePath);
    const reports = seedLegacyReports(raw);
    // Standard times throughout: a stored hash over an offset time is rewritten once by the upgrade (B30).
    const standard = (text: string) => text.replaceAll("2026-01-01T08:00:00+08:00", "2026-01-01T00:00:00.000Z");
    raw.exec(`UPDATE sessions SET completed_at = '2026-01-01T00:00:00.000Z' WHERE completed_at LIKE '%+08:00';
      UPDATE knowledge SET last_confirmed_at = '2026-01-01T00:00:00.000Z' WHERE last_confirmed_at LIKE '%+08:00';`);
    raw.close();
    const bundle = JSON.parse(standard(JSON.stringify(export17(copy)))) as ProjectDataExport;
    rowsOf(bundle).report_synthesis_requests = reports.requests;
    rowsOf(bundle).report_summaries = reports.summaries;
    const store = open(copy.databasePath, join(copy.directory, "backups"));
    const before = JSON.stringify(rowsOf(store.exportProjectData({ type: "all" })));
    const result = importThrough(path, store, bundle);
    if (result.outcome !== "project_data_imported") throw new Error(result.outcome);
    const sum = (counts: object) => Object.values(counts).reduce((all: number, n) => all + Number(n), 0);
    expect({
      conflicts: sum(result.conflicts),
      additions: sum(result.additions),
      updates: sum(result.updates),
      changed: result.changed,
    }).toEqual({
      conflicts: 0,
      additions: 0,
      updates: 0,
      changed: false,
    });
    expect(JSON.stringify(rowsOf(store.exportProjectData({ type: "all" })))).toBe(before);
    const listed = store.listReportSummaries({ period: "day", date: "2026-03-08" });
    if (listed.outcome !== "report_summaries") throw new Error(listed.outcome);
    expect(listed.summaries.map((summary) => [summary.id, summary.calendarKey, summary.timeZone])).toEqual([
      ["legacy-new", undefined, undefined],
    ]);
  });
});

/** Report rows 1.7 stored (no zone, one current flag), written into its database and returned as its export holds them. */
function seedLegacyReports(db: DatabaseSync) {
  const projectId = (db.prepare("SELECT id FROM projects").get() as { id: string }).id;
  const insert = (table: string, row: Record<string, string | number | null>) => {
    const columns = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(
      ...Object.values(row),
    );
    return { ...(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row.id!) as Record<string, unknown>) };
  };
  const requests = [
    ["r-old", "completed"],
    ["r-new", "completed"],
    ["r-open", "pending"],
  ].map(([id, status], index) =>
    insert("report_synthesis_requests", {
      id: id!,
      idempotency_key: id!,
      scope_type: "project",
      project_id: projectId,
      period: "day",
      range_from: "2026-03-08",
      range_to: "2026-03-08",
      status: status!,
      requested_at: `2026-03-09T00:00:0${index}.000Z`,
      completed_at: status === "completed" ? `2026-03-09T00:00:0${index}.500Z` : null,
    }),
  );
  const summaries = ["old", "new"].map((name, index) =>
    insert("report_summaries", {
      id: `legacy-${name}`,
      request_id: `r-${name}`,
      period: "day",
      range_from: "2026-03-08",
      range_to: "2026-03-08",
      project_id: projectId,
      title: "Synthetic",
      executive_summary: "A synthetic day.",
      generated_by_agent: "claude",
      prompt_version: "v",
      created_at: `2026-03-09T00:00:0${index}.500Z`,
      is_current: index,
    }),
  );
  return { requests, summaries };
}
```

### `tests/storage/phase1-close-b-times.test.ts`

```ts
// Gate B rows about stored times that had no whole test (C4 list): B4 (upgrade in place equals import of the 1.7
// export), B20 (a repaired database equals the import of its export), B29 (1.7.9 reads a 1.8 file), B30 (the three
// stored hashes).
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { TIME_COLUMN_LIST, type ProjectDataExport } from "../../packages/core/src/index.js";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { maintainDatabase, repairStoredTimes } from "../../packages/storage/src/database-maintenance.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { copySample } from "../helpers/sample-copy.js";
import { copyOf17Database } from "../helpers/time-hash-fixture.js";

const SAMPLE_46 = join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

type Rows = Record<string, Array<Record<string, unknown>>>;
const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;
const rowsOf = (bundle: ProjectDataExport) => bundle.tables as unknown as Rows;

function open(path: string, backups: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path, { backup: { directory: backups } });
  stores.push(store);
  return store;
}

const columnsOf = (db: DatabaseSync, table: string) =>
  (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((column) => column.name);

/** Runs `task` with the triggers of `db` off (some 1.7 tables are append-only). */
function withoutTriggers(db: DatabaseSync, task: () => void): void {
  const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'").all() as Array<{
    name: string;
    sql: string;
  }>;
  for (const { name } of triggers) db.exec(`DROP TRIGGER "${name}"`);
  task();
  for (const { sql } of triggers) db.exec(sql);
}

/** The spellings 1.7 accepted of the instant `text`, or of one inside the same millisecond. */
function spellings(text: string): string[] {
  const at = Date.parse(text);
  const offset = (hours: number) =>
    `${new Date(at + hours * 3_600_000).toISOString().slice(0, 23)}${hours < 0 ? "-" : "+"}${String(Math.abs(hours)).padStart(2, "0")}:00`;
  return [
    text,
    offset(8),
    text.replace("Z", "9Z"),
    offset(-7),
    at % 1000 === 0 ? text.replace(".000Z", "Z") : offset(14),
  ];
}

/** The rows a 1.7 export of `db` holds: each exported column the schema has, by ID; format 1. */
function exportOf17(db: DatabaseSync): ProjectDataExport {
  const tables = Object.fromEntries(
    Object.entries(projectDataExportTableColumns).map(([table, exported]) => {
      const present = columnsOf(db, table);
      const columns = exported.filter((column) => present.includes(column));
      if (columns.length === 0) return [table, []];
      const order = table === "outstanding_item_events" ? "created_at, id" : "id";
      return [
        table,
        db
          .prepare(`SELECT ${columns.join(", ")} FROM "${table}" ORDER BY ${order}`)
          .all()
          .map((row) => ({ ...row })),
      ];
    }),
  );
  return {
    format: "work-intelligence-export",
    formatVersion: 1,
    schemaVersion: 46,
    exportedAt: "2026-12-05T00:00:00.000Z",
    scope: { type: "all" },
    tables,
  } as unknown as ProjectDataExport;
}

/** What the two databases may differ in by design: a new project starts paused; 1.7 exported no audit step number. */
function comparable(bundle: ProjectDataExport): Rows {
  const tables = structuredClone(rowsOf(bundle));
  for (const project of tables.projects!) delete project.status;
  for (const audit of tables.knowledge_audit!) delete audit.sequence;
  return tables;
}

const LISTS = [
  ["sessions", "completed_at DESC, walk_seq DESC"],
  ["sessions", "walk_seq DESC"],
  ["knowledge", "updated_at DESC, walk_seq DESC"],
  ["knowledge", "walk_seq DESC"],
  ["knowledge_candidates", "created_at DESC, walk_seq DESC"],
  ["knowledge_candidates", "decided_at DESC, walk_seq DESC"],
  ["knowledge_page_versions", "page_id, version DESC"],
  ["knowledge_audit", "knowledge_id, occurred_at DESC, sequence DESC, walk_seq DESC"],
  ["outstanding_items", "walk_seq"],
  ["session_links", "walk_seq"],
] as const;

describe("one 1.7 file, upgraded in place and imported (B4)", () => {
  it.each(IMPORT_PATHS)("stores the same values, orders each keyset list alike and exports the same (%s)", (path) => {
    const sample = copySample(SAMPLE_46);
    const raw = new DatabaseSync(sample.databasePath);
    let respelled = 0;
    withoutTriggers(raw, () => {
      let next = 0;
      for (const { table, column } of TIME_COLUMN_LIST) {
        if (!columnsOf(raw, table).includes(column)) continue;
        const rows = raw
          .prepare(
            `SELECT rowid AS r, "${column}" AS v FROM "${table}" WHERE "${column}" IS NOT NULL AND "${column}" <> ''`,
          )
          .all() as Array<{ r: number; v: string }>;
        for (const { r, v } of rows) {
          const text = spellings(v)[next++ % 5]!;
          if (text !== v) respelled += 1;
          raw.prepare(`UPDATE "${table}" SET "${column}" = ? WHERE rowid = ?`).run(text, r);
        }
      }
      const ids = (raw.prepare("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: string }>).map(
        (row) => row.id,
      );
      const set = raw.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?");
      // The first UTC year, and one instant in three spellings, so a tie is ordered by the last key.
      set.run("0000-01-01T08:00:00+08:00", ids[0]!);
      set.run("2026-12-02T14:48:41.700Z", ids[1]!);
      set.run("2026-12-02T22:48:41.700+08:00", ids[2]!);
      set.run("2026-12-02T14:48:41.7009Z", ids[3]!);
    });
    expect(respelled).toBeGreaterThan(50);
    const file = exportOf17(raw);
    raw.close();
    const upgraded = open(sample.databasePath, join(sample.directory, "backups"));
    const imported = open(join(sample.directory, "imported.sqlite"), join(sample.directory, "backups-2"));
    expect(importThrough(path, imported, file).outcome).toBe("project_data_imported");

    const left = upgraded.exportProjectData({ type: "all" });
    const right = imported.exportProjectData({ type: "all" });
    expect(comparable(right)).toEqual(comparable(left));
    expect(left.tables.sessions.map((row) => row.completed_at)).toContain("0000-01-01T00:00:00.000Z");
    for (const [table, order] of LISTS) {
      const list = (store: WorkIntelligenceStore) =>
        (handle(store).prepare(`SELECT id FROM ${table} ORDER BY ${order}`).all() as Array<{ id: string }>).map(
          (row) => row.id,
        );
      expect(list(upgraded).length, table).toBeGreaterThan(0);
      expect(list(imported), `${table}: ${order}`).toEqual(list(upgraded));
    }
    expect(imported.listSessions({ limit: 100 }).map((session) => session.id)).toEqual(
      upgraded.listSessions({ limit: 100 }).map((session) => session.id),
    );
  });
});

describe("a repaired database and the import of its export (B20)", () => {
  it.each(IMPORT_PATHS)("hold the same values (%s)", (path) => {
    const sample = copySample(SAMPLE_46);
    const backups = join(sample.directory, "backups");
    const raw = new DatabaseSync(sample.databasePath);
    const [first, second] = raw.prepare("SELECT id FROM sessions ORDER BY id").all() as Array<{ id: string }>;
    const BEFORE = "-000001-12-31T23:00:00.000Z";
    withoutTriggers(raw, () => {
      raw.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(BEFORE, first!.id);
      raw.prepare("UPDATE work_events SET occurred_at = ? WHERE session_id = ?").run(BEFORE, first!.id);
      raw.prepare("UPDATE sessions SET completed_at = '2026-12-02T22:48:41.1239+08:00' WHERE id = ?").run(second!.id);
    });
    const file = exportOf17(raw);
    raw.close();
    // The upgrade stops, and the file's export is refused for the same text.
    expect(() => open(sample.databasePath, backups)).toThrow(BEFORE);
    const target = open(join(sample.directory, "imported.sqlite"), join(sample.directory, "backups-2"));
    expect(() => importThrough(path, target, file)).toThrow(BEFORE);

    expect(
      repairStoredTimes({
        databasePath: sample.databasePath,
        readings: [{ read: BEFORE, as: "0000-01-01T09:00:00+08:00" }],
        backup: { directory: backups },
      }),
    ).toMatchObject({ upgraded: true, remaining: [] });
    const repaired = open(sample.databasePath, backups);
    const fresh = repaired.exportProjectData({ type: "all" });
    expect(importThrough(path, target, fresh).outcome).toBe("project_data_imported");
    const times = Object.fromEntries(fresh.tables.sessions.map((row) => [row.id, row.completed_at]));
    expect(times[first!.id]).toBe("0000-01-01T01:00:00.000Z");
    expect(times[second!.id]).toBe("2026-12-02T14:48:41.123Z");
    // A format-2 file carries the step number, so only the project's state differs.
    const values = (store: WorkIntelligenceStore) => {
      const tables = structuredClone(rowsOf(store.exportProjectData({ type: "all" })));
      for (const project of tables.projects!) delete project.status;
      return tables;
    };
    expect(values(target)).toEqual(values(repaired));
  });
});

/*
 * What 1.7.9 (schema 45) runs on a database before it opens it, copied from its database-inspection.ts and
 * database-preflight.ts: these texts are frozen and never follow the current source.
 */
const V179 = {
  schemaVersion: "SELECT MAX(version) AS version FROM schema_migrations",
  lineage: "SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC LIMIT 1",
  projectNames: "SELECT name FROM projects ORDER BY updated_at DESC, name ASC LIMIT 5",
  projectCount: "SELECT COUNT(*) AS total FROM projects",
  maintenance: `SELECT started_at, completed_at, status, backup_file_name, indexed_sessions,
                  indexed_knowledge, indexed_chunks, indexed_paths, failure_code
           FROM database_maintenance_runs ORDER BY started_at DESC LIMIT 1`,
} as const;
const V179_FAILURES = ["DATABASE_INTEGRITY_FAILED", "DATABASE_MAINTENANCE_FAILED"];

describe("1.7.9 reads a database of this version (B29)", () => {
  it("names its version, lineage and projects, and reads each maintenance record this version writes", () => {
    const sample = copySample(SAMPLE_46);
    const backup = { directory: join(sample.directory, "backups") };
    const written = maintainDatabase({ databasePath: sample.databasePath, backup });
    const db = new DatabaseSync(sample.databasePath);
    try {
      expect((db.prepare(V179.schemaVersion).get() as { version: number }).version).toBeGreaterThan(46);
      expect(db.prepare(V179.lineage).get()).toMatchObject({
        version: 1,
        name: expect.any(String),
        applied_at: expect.any(String),
      });
      expect(db.prepare(V179.projectCount).get()).toEqual({ total: 2 });
      expect(db.prepare(V179.projectNames).all()).toEqual([{ name: "Synthetic alpha" }, { name: "Synthetic beta" }]);
      expect(db.prepare(V179.maintenance).get()).toEqual({
        started_at: written.startedAt,
        completed_at: written.completedAt,
        status: "completed",
        backup_file_name: written.backupFileName,
        indexed_sessions: written.indexedSessions,
        indexed_knowledge: written.indexedKnowledge,
        indexed_chunks: written.indexedChunks,
        indexed_paths: written.indexedPaths,
        failure_code: null,
      });
      // 1.7.9 drops a record whose status or failure code it does not know; the table takes no other.
      const insert = db.prepare(
        `INSERT INTO database_maintenance_runs (id, started_at, completed_at, status, backup_file_name, failure_code)
         VALUES (?, '2099-01-01T00:00:00.000Z', '2099-01-01T00:00:01.000Z', ?, 'b.sqlite', ?)`,
      );
      for (const code of V179_FAILURES) insert.run(code, "failed", code);
      expect(() => insert.run("other", "failed", "DATABASE_BACKUP_FAILED")).toThrow(/CHECK/);
      expect(() => insert.run("other", "paused", null)).toThrow(/CHECK/);
    } finally {
      db.close();
    }
  });
});

/*
 * The hashes 1.7.36 computes over the time-hash fixture (tests/fixtures/time-hashes) with its two offset times written
 * as the standard text, obtained by running that build over the same rows.
 */
const STANDARD = {
  attention: {
    decision: "4d730f4766bef784fa125d815d8887b5442d123dd943f642c751e7925e08ed05",
    knowledge: "4b5b8abf5eba304d2e312237fd78ce85c6f426a2429513ff8e116ea0527a12b4",
    metadata: "49bb0c5c721b7f0be3d8b3d0bbc97834ac35d68164d1a6df1f6d762ed75d9b3e",
    outstanding: "97f4a962300374a2b503059b807d9ddf6d383802a121e0cf625a9e683d57f42d",
  },
  cleanup: ["a2ad8a45ea41c3c7199560ed627c7865254c6b71b448dc5b8240ae243d9d11a8"],
  review: {
    decision: "267974cad8bc8e246bca58ca0e0b564cba168e06064c74ea096739657d867399",
    knowledge: "485f0e70b54fca7cb947df6cd2e78b2dc4e9951a82551001f02d56a05d9ffd98",
  },
};

function storedHashes(db: DatabaseSync): typeof STANDARD {
  const pairs = (sql: string) =>
    Object.fromEntries((db.prepare(sql).all() as Array<{ k: string; h: string }>).map((row) => [row.k, row.h]));
  return {
    attention: pairs("SELECT kind AS k, source_revision AS h FROM attention_preferences"),
    cleanup: Object.values(pairs("SELECT id AS k, source_fingerprint AS h FROM outstanding_cleanup_request_items")),
    review: pairs("SELECT item_kind AS k, fingerprint AS h FROM agent_review_request_items"),
  } as typeof STANDARD;
}

describe("the three hashes 1.7 stored over times (B30)", () => {
  /** The rewrites per column the upgrade reported on migration 57's row. */
  const reported = (db: DatabaseSync) =>
    (
      JSON.parse(
        String((db.prepare("SELECT report AS r FROM schema_migrations WHERE version = 57").get() as { r: unknown }).r),
      ) as {
        rewritten: Record<string, number>;
      }
    ).rewritten;

  it("keeps each one over standard times, bit for bit, and reports no rewrite", () => {
    const copy = copyOf17Database();
    const raw = new DatabaseSync(copy.databasePath);
    raw.exec(`UPDATE sessions SET completed_at = '2026-01-01T00:00:00.000Z' WHERE completed_at LIKE '%+08:00';
      UPDATE knowledge SET last_confirmed_at = '2026-01-01T00:00:00.000Z' WHERE last_confirmed_at LIKE '%+08:00';`);
    for (const [kind, hash] of Object.entries(STANDARD.attention))
      raw.prepare("UPDATE attention_preferences SET source_revision = ? WHERE kind = ?").run(hash, kind);
    raw
      .prepare(
        "UPDATE outstanding_cleanup_request_items SET source_fingerprint = ?, source_completed_at = '2026-01-01T00:00:00.000Z'",
      )
      .run(STANDARD.cleanup[0]!);
    for (const [kind, hash] of Object.entries(STANDARD.review))
      raw.prepare("UPDATE agent_review_request_items SET fingerprint = ? WHERE item_kind = ?").run(hash, kind);
    raw.close();
    const store = open(copy.databasePath, join(copy.directory, "backups"));
    expect(storedHashes(handle(store))).toEqual(STANDARD);
    expect(reported(handle(store))).toEqual({});
    // Current, not only unchanged: the items stay hidden.
    const attention = store.getAttention();
    if (attention.outcome !== "attention") throw new Error(attention.outcome);
    expect(attention.items.map((item) => item.kind).filter((kind) => kind !== "metadata")).toEqual([]);
  });

  it("changes one over an offset time once, to the standard value, and reports the rewritten times", () => {
    const copy = copyOf17Database();
    const raw = new DatabaseSync(copy.databasePath, { readOnly: true });
    expect(storedHashes(raw)).not.toEqual(STANDARD);
    raw.close();
    const store = open(copy.databasePath, join(copy.directory, "backups"));
    expect(storedHashes(handle(store))).toEqual(STANDARD);
    expect(reported(handle(store))).toMatchObject({ "sessions.completed_at": 1, "knowledge.last_confirmed_at": 1 });
    stores.splice(stores.indexOf(store), 1);
    store.close();
    expect(storedHashes(handle(open(copy.databasePath, join(copy.directory, "backups"))))).toEqual(STANDARD);
  });
});
```

重跑：

```bash
pnpm exec vitest run --root . --config packages/storage/vitest.config.ts \
  tests/storage/phase1-close-b.test.ts tests/storage/phase1-close-b-times.test.ts
```

