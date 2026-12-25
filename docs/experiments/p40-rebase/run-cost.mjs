// 第 6 節：兩萬筆 Session（產品自己的合成資料，M 級）的檔案大小、匯入時間、每次寫入多出的 VM 步數、表與列表的大小。
// node run-cost.mjs [K|S|M] [today|whole] [import|writes]。不給第二個參數就依序兩個都跑（各自一個行程）；給了要設 WHOLE_COST_DIR，M 級一段約一分鐘到一分半。WHOLE_COST_DIR：重用做好的資料庫。
/* global structuredClone */
import { performance } from "node:perf_hooks";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [tier = "M", side, part] = process.argv.slice(2);
if (!side) {
  const folder = process.env.WHOLE_COST_DIR ?? mkdtempSync(join(tmpdir(), "wi-whole-cost-"));
  for (const each of ["today", "whole"])
    console.log(
      execFileSync(process.execPath, ["--max-old-space-size=8000", fileURLToPath(import.meta.url), tier, each], {
        encoding: "utf8",
        maxBuffer: 1 << 26,
        env: { ...process.env, WHOLE_COST_DIR: folder, WHOLE_TODAY: each === "today" ? "1" : "" },
      }),
    );
} else {
  const { ROOT, TODAY, whole } = await import("./lab.mjs");
  const { covers, install, listedOf, startImport, vectorsOf } = await import("./rules.mjs");
  const { WorkIntelligenceStore } = await import(pathToFileURL(join(ROOT, "packages/storage/dist/index.js")).href);
  const folder = process.env.WHOLE_COST_DIR;
  mkdirSync(folder, { recursive: true });
  const base = join(folder, `scale-${tier}.sqlite`);
  if (!existsSync(base)) {
    const { generateScaleDatabase, TIERS } = await import(
      pathToFileURL(join(ROOT, "packages/storage/bench/lib/synthetic-scale.mjs")).href
    );
    // K：1,000 筆 Session。產品的最小級距 S 是 5,000 筆，其他數量照比例縮。
    TIERS.K ??= {
      ...TIERS.S,
      projects: 5,
      sessions: 1_000,
      largestSessions: 250,
      knowledge: 200,
      largestKnowledge: 50,
      pages: 20,
      outstanding: 500,
      cleanupRequests: 20,
      agentRequests: 20,
      links: 100,
      agentReads: 100,
    };
    const { store } = await generateScaleDatabase({ tier, directory: folder, repositoryRoot: ROOT });
    // 產品的匯入一份檔案最多二十萬列（MAX_PROJECT_DATA_ROWS）；M 級約二十八萬列，工作事件刪到總數十七萬。
    const total = Object.values(store.exportProjectData({ type: "all" }).tables).reduce(
      (sum, list) => sum + list.length,
      0,
    );
    if (total > 170_000)
      store.db
        .prepare("DELETE FROM work_events WHERE id IN (SELECT id FROM work_events ORDER BY id LIMIT ?)")
        .run(total - 170_000);
    store.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    store.close();
  }
  const mb = (n) => `${(n / 1e6).toFixed(2)} MB`;
  const say = (name, value) => console.log(`${side.padEnd(6)}${name}：${value}`);
  const timed = (run) => {
    const from = performance.now();
    const value = run();
    return [value, performance.now() - from];
  };
  const open = (name, from) => {
    const file = join(folder, `${name}-${part ?? "all"}-${side}-${tier}.sqlite`);
    for (const end of ["", "-wal", "-shm"]) rmSync(file + end, { force: true });
    copyFileSync(from, file);
    return new WorkIntelligenceStore(file);
  };
  // WHOLE_PROFILE=1：匯入多出來的時間分在哪一段（原型的每一個掛點），以及計劃期間多留在記憶體裡的東西。要加 --expose-gc。
  const spent = new Map();
  const count =
    (name, run) =>
    (...args) => {
      const from = performance.now();
      try {
        return run(...args);
      } finally {
        const at = spent.get(name) ?? { ms: 0, n: 0 };
        at.ms += performance.now() - from;
        at.n += 1;
        spent.set(name, at);
      }
    };
  const PROFILE = process.env.WHOLE_PROFILE === "1" && !TODAY;
  if (PROFILE)
    for (const name of [
      "overlay",
      "order",
      "split",
      "putBack",
      "wrote",
      "after",
      "sentReports",
      "before",
      "exported",
      "filter",
      "mergeFeedback",
    ])
      if (typeof whole[name] === "function") whole[name] = count(name, whole[name]);
  // WHOLE_LEAN=1：同樣的式子，原型掛點裡的句子每次匯入只 prepare 一次（產品本來就這樣寫），用來分開「寫法」和「規則」。
  const lean = (db) => {
    const kept = new Map();
    return { prepare: (sql) => kept.get(sql) ?? kept.set(sql, db.prepare(sql)).get(sql), exec: (sql) => db.exec(sql) };
  };
  const LEAN = process.env.WHOLE_LEAN === "1" && !TODAY;
  const start = PROFILE ? count("startImport", startImport) : startImport;
  const heap = () => {
    globalThis.gc?.();
    return process.memoryUsage().heapUsed;
  };
  const pages = (db) =>
    db.prepare("PRAGMA page_count").get().page_count * db.prepare("PRAGMA page_size").get().page_size;
  const a = open("a", base);
  const before = pages(a.db);
  if (!TODAY) {
    const [, ms] = timed(() => a.db.exec("BEGIN IMMEDIATE") ?? install(a.db) ?? a.db.exec("COMMIT"));
    say("加欄加表並配發全部的列", `${ms.toFixed(0)} ms，檔案多 ${mb(pages(a.db) - before)}`);
    for (const table of ["row_versions", "deletion_record", "cleared_refs"])
      say(
        table,
        `${a.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n} 列，${mb(a.db.prepare("SELECT sum(pgsize) AS n FROM dbstat WHERE name = ?").get(table)?.n ?? 0)}`,
      );
  }
  say("資料庫", mb(pages(a.db)));
  const pack = (from) => {
    const [bundle, exported] = timed(() => from.exportProjectData({ type: "all" }));
    return { bundle, exported, vectors: TODAY ? new Map() : vectorsOf(from.db) };
  };
  const import_ = (to, { bundle, vectors }) => {
    whole.verdicts.clear();
    spent.clear();
    const [result, ms] = timed(() => {
      if (!TODAY) start(to.db, { from: "A", bundle, vectors }, {});
      if (LEAN) whole.import.db = lean(to.db);
      return to.importProjectData({ bundle, strategy: "newer-wins" });
    });
    if (result.outcome !== "project_data_imported") throw new Error(JSON.stringify(result).slice(0, 300));
    if (PROFILE) {
      for (const [name, { ms: each, n }] of [...spent].sort((x, y) => y[1].ms - x[1].ms))
        say(`  其中 ${name}`, `${each.toFixed(0)} ms，${n} 次`);
      const kept = whole.import;
      // 規則本身最少要做的：讀兩邊的版本、解析、比較，以及每一列寫一次版本（版本是表的一欄時，寫的那一次併進原來的句子）。
      const text = to.db.prepare("SELECT tbl, id, vv FROM row_versions");
      const [n, compare] = timed(() => {
        let n = 0;
        for (const { tbl, id, vv } of text.all()) {
          const [here, sent] = [JSON.parse(vv), vectors.get(`${tbl} ${id}`) ?? {}];
          if (covers(here, sent) || covers(sent, here)) n += 1;
        }
        return n;
      });
      say("  下限：讀、解析、比較版本", `${compare.toFixed(0)} ms，${n} 列`);
      const put = to.db.prepare("UPDATE row_versions SET vv = ? WHERE tbl = ? AND id = ?");
      const every = text.all();
      const [, write] = timed(() => {
        to.db.exec("BEGIN");
        for (const { tbl, id, vv } of every) put.run(vv, tbl, id);
        to.db.exec("ROLLBACK");
      });
      say("  下限：另外寫一次版本", `${write.toFixed(0)} ms，${every.length} 列`);
      const listed = listedOf(kept);
      const at = [heap()];
      const drop = (name, run) => {
        run();
        at.push(heap());
        say(`  計劃期間留著的 ${name}`, mb(at.at(-2) - at.at(-1)));
      };
      drop("兩邊的內容陣列", () => {
        for (const map of [kept.local, kept.theirs]) for (const each of map.values()) each.content = undefined;
      });
      drop("解析後的版本物件", () => {
        vectors.clear();
        for (const map of [kept.local, kept.theirs]) for (const each of map.values()) each.vv = undefined;
      });
      drop("鍵與判定", () => {
        kept.local.clear();
        kept.theirs.clear();
        kept.verdicts.clear();
      });
      return { ms, listed, verdicts: "" };
    }
    return {
      ms,
      listed: TODAY ? undefined : listedOf(whole.import),
      verdicts: [...whole.verdicts].map(([k, n]) => `${k} ${n}`).join("、"),
    };
  };
  if (part !== "writes") {
    const empty = join(folder, `empty-${side}.sqlite`);
    if (!existsSync(empty)) {
      const made = new WorkIntelligenceStore(empty);
      made.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      made.close();
    }
    const b = open("b", empty);
    if (!TODAY) install(b.db);
    const file = pack(a);
    const first = {
      bytes: JSON.stringify(file.bundle).length,
      list: JSON.stringify([...file.vectors]).length,
      exported: file.exported,
      ms: import_(b, structuredClone(file)).ms,
    };
    say(
      "匯出檔",
      `${mb(first.bytes)}，另加版本 ${mb(first.list)}（${((100 * first.list) / first.bytes).toFixed(1)}%），匯出 ${first.exported.toFixed(0)} ms`,
    );
    say("匯入空的電腦", `${first.ms.toFixed(0)} ms`);
    const again = import_(b, structuredClone(file));
    say("同一份再匯一次", `${again.ms.toFixed(0)} ms ${again.verdicts}`);
    // 兩台各改 1% 的 Session 標題，其中一半是同一批：一半要問。
    const ids = a.db
      .prepare("SELECT id FROM sessions WHERE voided_at IS NULL ORDER BY id")
      .all()
      .map(({ id }) => id);
    const n = 2 * Math.round(ids.length / 200);
    for (const { id } of b.db.prepare("SELECT id FROM projects").all()) b.updateProject(id, { status: "tracked" });
    const change = (store, name) => (sessionId) => {
      const result = store.updateSessionTitle({ sessionId, title: `Changed on ${name}` });
      if (!/updated/.test(result?.outcome ?? "")) throw new Error(JSON.stringify(result).slice(0, 200));
    };
    ids.slice(0, n).forEach(change(a, "A"));
    ids.slice(n / 2, n + n / 2).forEach(change(b, "B"));
    const third = import_(b, pack(a));
    say(
      "兩台各改 1% 之後匯入",
      `${third.ms.toFixed(0)} ms ${third.verdicts}${third.listed ? `；要人決定 ${third.listed.size} 筆，列表 ${mb(JSON.stringify([...third.listed]).length)}` : ""}`,
    );
  }
  if (part !== "import") {
    // 每次寫入：同一句 SQL 在兩邊的 VM 步數（含 trigger）。
    const db = a.db;
    const steps = (sql, ...values) => {
      const s = db.prepare(sql);
      db.exec("BEGIN");
      s.run(...values);
      const count = s.stat("vmStep");
      db.exec("ROLLBACK");
      return count;
    };
    const one = (table, where = "1") =>
      db.prepare(`SELECT id FROM ${table} WHERE ${where} ORDER BY id LIMIT 1 OFFSET 40`).get()?.id ??
      db.prepare(`SELECT id FROM ${table} ORDER BY id LIMIT 1`).get()?.id;
    for (const [name, sql, table] of [
      ["改 Session 標題", "UPDATE sessions SET title = 'changed' WHERE id = ?", "sessions"],
      ["只改 Session 時間", "UPDATE sessions SET updated_at = '2031-01-01T00:00:00.000Z' WHERE id = ?", "sessions"],
      ["改 Knowledge 標題", "UPDATE knowledge SET title = 'changed' WHERE id = ?", "knowledge"],
      ["複查決策", "UPDATE session_decisions SET review_reason = 'changed' WHERE id = ?", "session_decisions"],
      [
        "完成未完成項目",
        "UPDATE outstanding_items SET status = CASE status WHEN 'completed' THEN 'pending' ELSE 'completed' END WHERE id = ?",
        "outstanding_items",
      ],
      ["改知識頁標題", "UPDATE knowledge_pages SET title = 'changed' WHERE id = ?", "knowledge_pages"],
      ["刪除一份報告", "DELETE FROM report_summaries WHERE id = ?", "report_summaries"],
    ]) {
      const id = one(table);
      say(`步數 ${name}`, id ? steps(sql, id) : "沒有資料");
    }
    // 刪掉最大的專案，再收到刪除前的整份檔案（對方那一份）。
    const file = pack(a);
    const p = db
      .prepare(
        "SELECT p.id, p.name, count(*) AS n FROM projects p JOIN sessions s ON s.project_id = p.id GROUP BY p.id ORDER BY n DESC LIMIT 1",
      )
      .get();
    const [gone, ms] = timed(() => a.deleteProject(p.id, p.name));
    say("刪掉最大的專案", `${p.n} 筆 Session，${ms.toFixed(0)} ms ${gone?.outcome ?? ""}`);
    if (!TODAY)
      say(
        "刪除紀錄",
        `${db.prepare("SELECT count(*) AS n FROM deletion_record").get().n} 列，${mb(db.prepare("SELECT sum(pgsize) AS n FROM dbstat WHERE name = 'deletion_record'").get().n)}`,
      );
    const back = import_(a, file).ms;
    say(
      "刪除之後收到刪除前的整份",
      `${back.toFixed(0)} ms；專案${db.prepare("SELECT 1 FROM projects WHERE id = ?").get(p.id) ? "回來" : "沒有回來"}`,
    );
  }
  say("記憶體高點", mb(process.resourceUsage().maxRSS * 1024));
}
