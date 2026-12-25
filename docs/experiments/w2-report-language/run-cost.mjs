// node run-cost.mjs <sessions>, after `pnpm build`: SQL work of one export today, of the prototype on the same answer,
// and of the report page's read. A year of Sessions in one tracked project; the week holds about 1/52 of them.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Buffer } from "node:buffer";
import { performance } from "node:perf_hooks";
import { WorkIntelligenceStore, withReadProbe } from "../../../packages/storage/dist/index.js";
import { riskFacts, toMarkdown } from "./render.mjs";

const sessions = Number(process.argv[2] ?? 1000);
const root = mkdtempSync(join(tmpdir(), "report-cost-"));
mkdirSync(join(root, "p"));
const store = new WorkIntelligenceStore(":memory:");
store.updateProject(store.addProject("Orchard", join(root, "p")).id, { status: "tracked" });
const status = [undefined, "passed", "failed", "not_run"];
for (let index = 0; index < sessions; index += 1)
  store.finalizeSession({
    projectRoot: join(root, "p"),
    idempotencyKey: `s-${index}`,
    title: `Prune row ${index}`,
    summary: "Fictional work on one row.",
    completedAt: new Date(Date.UTC(2030, 0, 1) + Math.floor((index * 365 * 86_400_000) / sessions)).toISOString(),
    changedFiles: [`src/row_${index % 500}.ts`, `src/tree_${index % 90}.ts`],
    ...(status[index % 4] ? { verification: { status: status[index % 4] } } : {}),
    events: [{ type: "note", summary: `Cut late ${index}` }],
  });
const probed = (name, run) => {
  run();
  const { value, totals } = withReadProbe(store.databaseHandle, run);
  const times = Array.from({ length: 15 }, () => {
    const from = performance.now();
    run();
    return performance.now() - from;
  }).sort((a, b) => a - b);
  const { executions, rows, bytes, vmSteps } = totals;
  console.log(JSON.stringify({ sessions, name, executions, rows, bytes, vmSteps, medianMs: Number(times[7].toFixed(2)) }));
  return value;
};
for (const period of ["week", "year"]) {
  const options = { period, date: "2030-07-10", timeZone: "UTC" };
  const read = (language) => store.exportReport({ ...options, language, format: "markdown" });
  probed(`${period}: page read (getReport)`, () => store.getReport({ ...options, language: "en-US" }));
  const zh = probed(`${period}: export today, zh-TW`, () => read("zh-TW"));
  const en = probed(`${period}: export today, en-US`, () => read("en-US"));
  for (const [language, answer] of [
    ["zh-TW", zh],
    ["en-US", en],
  ]) {
    const content = probed(`${period}: prototype's wording alone, ${language}`, () =>
      toMarkdown(answer.report, riskFacts(answer.report.sessions, new Set()), language),
    );
    console.log(JSON.stringify({ period, language, listed: answer.report.sessions.length, markdownBytes: Buffer.byteLength(content), todayBytes: Buffer.byteLength(answer.content) }));
  }
}
store.close();
rmSync(root, { recursive: true, force: true });
