// Work of the four reads: statements run, rows and text characters returned, VM steps, median milliseconds of 7 runs.
// Usage: WI_REPO=<build> node run-cost.mjs <folder of seed.mjs> <label>
import console from "node:console";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { StatementSync } from "node:sqlite";
import { WorkIntelligenceStore } from "./world.mjs";

const [dir, label] = process.argv.slice(2);
const store = new WorkIntelligenceStore(join(dir, "world.sqlite"));
const projectRoot = join(dir, "cost");
const task = "fix login page error";
const paths = ["src/part-3/file-1.ts", "src/part-4/file-2.ts"];
const reads = {
  "work_get_context, no task": () => store.getContext(projectRoot),
  "work_get_context, task": () => store.getContext(projectRoot, { task }),
  "work_get_context, task + paths": () => store.getContext(projectRoot, { task, paths }),
  work_recall: () => store.recall({ q: task, projectRoot }),
  work_search: () => store.searchForAgent(task, projectRoot),
};
let meter;
const size = (row) => (row ? Object.values(row).reduce((sum, value) => sum + (typeof value === "string" ? value.length : 8), 0) : 0);
const native = { all: StatementSync.prototype.all, get: StatementSync.prototype.get, iterate: StatementSync.prototype.iterate };
const metered = {
  all(...values) {
    this.resetStats?.();
    const rows = native.all.apply(this, values);
    meter.executions += 1;
    meter.rows += rows.length;
    for (const row of rows) meter.bytes += size(row);
    meter.vmSteps += this.stat?.("vmStep") ?? Number.NaN;
    return rows;
  },
  get(...values) {
    this.resetStats?.();
    const row = native.get.apply(this, values);
    meter.executions += 1;
    meter.rows += row ? 1 : 0;
    meter.bytes += size(row);
    meter.vmSteps += this.stat?.("vmStep") ?? Number.NaN;
    return row;
  },
  *iterate(...values) {
    this.resetStats?.();
    meter.executions += 1;
    try {
      for (const row of native.iterate.apply(this, values)) {
        meter.rows += 1;
        meter.bytes += size(row);
        yield row;
      }
    } finally {
      meter.vmSteps += this.stat?.("vmStep") ?? Number.NaN;
    }
  },
};
for (const [name, read] of Object.entries(reads)) {
  read();
  const times = [];
  let answer;
  for (let run = 0; run < 7; run += 1) {
    const started = performance.now();
    answer = read();
    times.push(performance.now() - started);
  }
  meter = { executions: 0, rows: 0, bytes: 0, vmSteps: 0 };
  Object.assign(StatementSync.prototype, metered);
  read();
  Object.assign(StatementSync.prototype, native);
  const omitted = (answer.omitted ?? []).filter((e) => /sessions$|knowledge$/.test(e.section) && !e.section.startsWith("recent")).map((e) => e.count);
  console.log(JSON.stringify({ label, read: name, ...meter, ms: Math.round(times.sort((a, b) => a - b)[3] * 10) / 10, answerChars: JSON.stringify(answer).length, omitted }));
}
store.close();
