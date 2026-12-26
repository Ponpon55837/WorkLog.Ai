/*
 * What an Agent waits for over the MCP launcher: taking the context at a start, and saving a Session. `--probe` adds the
 * statements of the last call of each. `--own-files` saves each Session with files no other Session changed.
 * `node agent.mjs --work=<directory> --tier=M [--root=<patched build>] [--runs=7] [--probe]`
 */
import console from "node:console";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { copyOfData, environment, fixture, median, option, probe, root, round, tier, work } from "./lib.mjs";

const requireMcp = createRequire(join(root, "apps", "mcp", "package.json"));
const load = (path) => import(pathToFileURL(requireMcp.resolve(`@modelcontextprotocol/sdk/client/${path}.js`)).href);
const { Client } = await load("index");
const { StdioClientTransport } = await load("stdio");
const runs = Number(option("runs", "7"));
const only = option("only", "");
const probed = process.argv.includes("--probe");
const out = join(work, `agent${option("label", "")}.jsonl`);
rmSync(out, { force: true });
const copy = copyOfData(option("name", "agent"));
const client = new Client({ name: "scale-tail", version: "1.0.0" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [join(root, "apps", "mcp", "dist", "launcher.js")],
    env: { ...environment(copy, 4899, probed ? probe : undefined), ...(probed ? { WI_PROBE_IDLE: out } : {}) },
    stderr: "ignore",
  }),
);
const projectRoot = fixture.project.root;
const task = "billing sync";
const save = (kind, files) => (run) => [
  "work_write_idempotent",
  "work_finalize_session",
  {
    projectRoot,
    idempotencyKey: `scale-tail-${kind}-${run}`,
    title: `Synthetic saved work ${kind} ${run}`,
    summary: "Synthetic Session the measurement saves.",
    changedFiles: files(run),
    workSummary: {
      outcomes: ["Synthetic outcome"],
      scope: ["src"],
      decisions: [],
      verification: ["pnpm test passed"],
      nextSteps: [`Synthetic follow-up ${run}`],
    },
    verification: { status: "passed", summary: "synthetic" },
  },
];
const operations = {
  "context, task": () => ["work_read", "work_get_context", { projectRoot, task }],
  "context, task and file": () => ["work_read", "work_get_context", { projectRoot, task, paths: [fixture.hotPath] }],
  "save, files others changed": save("shared", (run) => [fixture.hotPath, fixture.changedFile, `src/bench/new-${run}.ts`]),
  "save, files nobody changed": save("own", (run) => [`src/bench/a-${run}.ts`, `src/bench/b-${run}.ts`, `src/bench/c-${run}.ts`]),
};
const report = { tier, runs, probed, operations: {}, statements: {} };
try {
  await sleep(3_000);
  for (const [item, input] of Object.entries(operations)) {
    if (!item.includes(only)) continue;
    const samples = [];
    for (let run = -1; run < runs; run += 1) {
      const [name, operation, parameters] = input(run + 1);
      if (probed) await sleep(150);
      if (probed) rmSync(out, { force: true });
      const begun = performance.now();
      const result = await client.callTool({ name, arguments: { operation, arguments: parameters } });
      const took = performance.now() - begun;
      const text = result.content.map((part) => part.text ?? "").join("");
      if (result.isError || ["skipped", "rejected", "not_found"].includes(JSON.parse(text).outcome)) throw new Error(text.slice(0, 400));
      if (run >= 0) samples.push(took);
      if (probed) await sleep(150);
    }
    report.operations[item] = { median: round(median(samples)), slowest: round(Math.max(...samples)) };
    if (probed && existsSync(out)) {
      const lines = readFileSync(out, "utf8").trim().split("\n").map((line) => JSON.parse(line));
      report.statements[item] = {
        ms: round(samples.at(-1)),
        sqlMs: round(lines.reduce((sum, line) => sum + line.sqlMs, 0)),
        statements: lines.flatMap((line) => line.statements).sort((a, b) => b.ms - a.ms).map((s) => ({ ms: round(s.ms), calls: s.calls, rows: s.rows, sql: s.sql.replace(/\s+/g, " ") })),
      };
    }
  }
} finally {
  await client.close();
  copy.remove();
}
writeFileSync(join(work, `agent${probed ? "-statements" : ""}${option("label", "")}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.operations, null, 1));
