/*
 * The overview's 14 requests: each alone, then as the page sends them (two batches, each at once), against a real
 * server. `--probe` adds the statements of each request (its times are then a little higher).
 * `node overview.mjs --work=<directory> --tier=M [--root=<patched build>] [--runs=7] [--probe]`
 */
import console from "node:console";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { copyOfData, median, option, probe, round, startServer, tier, work } from "./lib.mjs";

const FIRST = [
  "/api/outstanding-items?status=pending&page=1&pageSize=1",
  "/api/session-decisions?status=pending&limit=1",
  "/api/knowledge/candidates?limit=1",
  "/api/dashboard",
  "/api/projects",
  "/api/health",
  "/api/attention?page=1&pageSize=10",
  "/api/system/status",
];
const SECOND = [
  "/api/agent-review-requests?status=pending&page=1&pageSize=20",
  "/api/agent-review-requests?status=processing&page=1&pageSize=20",
  "/api/reports?period=week&timeZone=UTC&evidencePageSize=1",
  "/api/knowledge-pages",
  "/api/insights/activity?from=2025-12-22&to=2026-12-26&timeZone=UTC",
  "/api/insights/timeline?from=2026-12-21&to=2026-12-27&limit=1&timeZone=UTC",
];
const runs = Number(option("runs", "7"));
const port = Number(option("port", "4821"));
const probed = process.argv.includes("--probe");
const out = join(work, "requests.jsonl");
rmSync(out, { force: true });
const ask = async (path) => {
  const begun = performance.now();
  const response = await globalThis.fetch(`http://127.0.0.1:${port}${path}`);
  const text = await response.text();
  if (!response.ok) throw new Error(`${path}: ${response.status} ${text.slice(0, 200)}`);
  return { ms: performance.now() - begun, bytes: text.length };
};
const copy = copyOfData(option("name", "overview"));
const server = await startServer(copy, port, probed ? { preload: probe, env: { WI_PROBE_OUT: out } } : {});
const alone = {};
const together = {};
const batches = { first: [], second: [] };
let bytes = {};
try {
  await sleep(4_000); // past the server's own start-up work (its file needs no upgrade and no index)
  for (let run = -1; run < runs; run += 1) {
    for (const path of [...FIRST, ...SECOND]) {
      const answer = await ask(path);
      bytes[path] = answer.bytes;
      if (run >= 0) (alone[path] ??= []).push(answer.ms);
    }
    for (const [name, paths] of Object.entries({ first: FIRST, second: SECOND })) {
      const begun = performance.now();
      const answers = await Promise.all(paths.map(ask));
      if (run < 0) continue;
      batches[name].push(performance.now() - begun);
      paths.forEach((path, index) => (together[path] ??= []).push(answers[index].ms));
    }
  }
} finally {
  await server.stop();
  copy.remove();
}
const report = {
  tier,
  runs,
  probed,
  batches: Object.fromEntries(Object.entries(batches).map(([name, list]) => [name, round(median(list))])),
  requests: Object.fromEntries(
    Object.keys(alone).map((path) => [path, { alone: round(median(alone[path])), slowest: round(Math.max(...alone[path])), together: round(median(together[path])), bytes: bytes[path] }]),
  ),
};
if (probed && existsSync(out)) {
  const last = new Map(readFileSync(out, "utf8").trim().split("\n").map((line) => JSON.parse(line)).map((line) => [line.path, line]));
  report.statements = Object.fromEntries(
    [...last].map(([path, line]) => [path, { ms: round(line.ms), sqlMs: round(line.sqlMs), statements: line.statements.map((s) => ({ ms: round(s.ms), calls: s.calls, rows: s.rows, sql: s.sql.replace(/\s+/g, " ") })) }]),
  );
}
writeFileSync(join(work, `overview${probed ? "-statements" : ""}${option("label", "")}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ ...report, statements: undefined }, null, 1));
