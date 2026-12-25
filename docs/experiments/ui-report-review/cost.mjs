// What a read asks SQLite for, on a built product: executions, rows, bytes and vmSteps, counted on every statement.
// Usage: node cost.mjs --build=<repository root with dist> [--sessions=10000] [--part=579] [--label=<name>]
import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const option = (name) => process.argv.slice(2).find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const build = resolve(option("build") ?? "../../..");
const load = (path) => import(pathToFileURL(join(build, path)).href);

const counted = { executions: 0, rows: 0, bytes: 0, vmSteps: 0 };
let armed = false;
const prepare = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function counting(sql) {
  const statement = prepare.call(this, sql);
  for (const method of ["all", "get", "run", "iterate"]) {
    const original = statement[method].bind(statement);
    statement[method] = (...parameters) => {
      if (!armed) return original(...parameters);
      counted.executions += 1;
      statement.resetStats();
      let result = original(...parameters);
      if (method === "iterate") result = [...result];
      counted.vmSteps += statement.stat("vmStep");
      const rows = method === "get" ? (result ? [result] : []) : method === "run" ? [] : result;
      counted.rows += rows.length;
      for (const row of rows)
        for (const value of Object.values(row)) counted.bytes += value === null ? 0 : typeof value === "string" ? Buffer.byteLength(value) : 8;
      return method === "iterate" ? result[Symbol.iterator]() : result;
    };
  }
  return statement;
};
const { WorkIntelligenceStore } = await load("packages/storage/dist/index.js");
const core = await load("packages/core/dist/index.js");
const patched = typeof core.blockSourceNoticesOf === "function";
const label = option("label") ?? (patched ? "patched " : "baseline");
const filter = Boolean(core.SESSION_VERIFICATION_FILTERS);
function measure(name, read) {
  read();
  Object.assign(counted, { executions: 0, rows: 0, bytes: 0, vmSteps: 0 });
  armed = true;
  const result = read();
  armed = false;
  const times = Array.from({ length: 7 }, () => {
    const start = performance.now();
    read();
    return performance.now() - start;
  }).sort((a, b) => a - b);
  const size = Buffer.byteLength(typeof result?.content === "string" ? result.content : JSON.stringify(result) ?? "");
  console.log(`${label} ${name.padEnd(58)} executions ${counted.executions}, rows ${counted.rows}, bytes ${counted.bytes}, vmSteps ${counted.vmSteps}, answer ${size} bytes, median ${times[3].toFixed(1)} ms`);
  return result;
}

const root = mkdtempSync(join(tmpdir(), "wi-cost-"));
const store = new WorkIntelligenceStore(":memory:");
const db = store.databaseHandle;
try {
  const path = join(root, "p");
  mkdirSync(path);
  const project = store.addProject("p", path);
  store.updateProject(project.id, { status: "tracked" });
  const total = Number(option("sessions") ?? 10_000);
  const ids = Array.from({ length: total }, (_, i) => {
    const saved = store.finalizeSession({
      projectRoot: path,
      idempotencyKey: `s${i}`,
      title: `Fictional ${i}`,
      summary: "Synthetic work.",
      completedAt: new Date(Date.parse("2026-09-07T01:00:00.000Z") + (i % 6000) * 60_000).toISOString(),
      verification: i % 100 === 0 ? { status: "passed", gaps: ["Synthetic gap"] } : { status: "passed" },
    });
    return saved.session.id;
  });

  // #567. One report, its stored lists set to each size; every source is changed when R is 0.
  const { request } = store.createReportSynthesisRequest({ period: "week", date: "2026-09-10" });
  store.getReportSynthesisContext({ requestId: request.id });
  const empty = { themes: [], highlights: [], verification: [], comparison: [], risks: [], decisions: [], nextSteps: [] };
  const saved = store.saveReportSummary({
    requestId: request.id,
    title: "Fictional week",
    executiveSummary: "Synthetic.",
    ...empty,
    sourceSessionIds: ids.slice(0, 2),
    generatedByAgent: "fixture",
    promptVersion: "fixture-v1",
  });
  if (saved.outcome !== "report_summary_saved") throw new Error(JSON.stringify(saved));
  const summaryId = saved.summary.id;
  const LIMITS = { themes: 30, highlights: 50, verification: 30, comparison: 30, risks: 50, decisions: 50, next_steps: 50 };
  const fill = (sources, perBlock) => {
    let at = 0;
    const block = () => ({
      title: "Synthetic",
      detail: "Synthetic.",
      sourceSessionIds: Array.from({ length: Math.min(perBlock, sources) }, () => ids[at++ % sources]),
    });
    for (const [key, limit] of Object.entries(LIMITS))
      db.prepare(`UPDATE report_summaries SET ${key}_json = ? WHERE id = ?`).run(JSON.stringify(Array.from({ length: limit }, block)), summaryId);
    db.prepare("UPDATE report_summaries SET source_session_ids_json = ? WHERE id = ?").run(JSON.stringify(ids.slice(0, sources)), summaryId);
  };
  const read = (value) => db.prepare("UPDATE report_synthesis_requests SET read_revision = ? WHERE id = ?").run(value, request.id);
  const latest = db.prepare("SELECT MAX(content_seq) AS n FROM sessions").get().n;
  for (const sources of option("part") === "579" ? [] : [2, 201, total]) {
    fill(sources, 100);
    for (const [state, revision] of [["none changed", latest], ["all changed", 0], ["no read order", null]]) {
      read(revision);
      const name = `${sources} sources, 290 blocks x ${Math.min(100, sources)}, ${state}`;
      const presentation = measure(`read: ${name}`, () => store.getReportPresentation(summaryId));
      measure(`Markdown: ${name}`, () => store.exportReportPresentation({ summaryId, revision: 0, locale: "zh-TW" }));
      if (patched && sources === total) {
        const summary = JSON.parse(JSON.stringify(Object.values(LIMITS).flatMap((n) => Array(n).fill(0)))).map((_, i) => ({ sourceSessionIds: Array.from({ length: 100 }, (_x, k) => ids[(i * 100 + k) % sources]) }));
        const start = performance.now();
        const of = core.blockSourceNoticesOf(presentation.sources);
        const marks = summary.reduce((n, block) => n + of(block).length, 0);
        console.log(`patched  marks in memory: ${marks} over ${summary.length} blocks, ${(performance.now() - start).toFixed(1)} ms, no statement`);
      }
    }
  }

  // #579. The number, and the list with and without the filter.
  const week = { from: "2026-09-07", to: "2026-09-13", timeZone: "Asia/Taipei", trackedOnly: true };
  measure(`the report that has the number, ${total} Sessions`, () => store.getReport({ language: "en-US", period: "week", date: "2026-09-10", timeZone: "Asia/Taipei" }));
  measure(`timeline of the week, ${total} Sessions`, () => store.getTimeline({ from: week.from, to: week.to, timeZone: week.timeZone }));
  measure(`list of the week, no filter, ${total} Sessions`, () => store.listSessionsPage(week));
  if (filter) {
    const list = measure(`list of the week, partially verified, ${total / 100} of ${total}`, () => store.listSessionsPage({ ...week, verification: "partial" }));
    console.log(`list total ${list.pageInfo.total}`);
    db.prepare("UPDATE sessions SET verification_json = ?").run('{"status":"passed","gaps":["Synthetic gap"]}');
    measure(`list of the week, partially verified, all ${total}`, () => store.listSessionsPage({ ...week, verification: "partial" }));
    db.prepare("UPDATE sessions SET verification_json = NULL").run();
    measure(`list of the week, partially verified, none of ${total}`, () => store.listSessionsPage({ ...week, verification: "partial" }));
    measure(`list of all dates, partially verified, none of ${total}`, () => store.listSessionsPage({ trackedOnly: true, verification: "partial" }));
  }
} finally {
  store.close();
  rmSync(root, { recursive: true, force: true });
}
