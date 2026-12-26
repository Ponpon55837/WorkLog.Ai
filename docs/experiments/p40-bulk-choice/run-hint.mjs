// The first exchange after the upgrade: every row that differs is asked, though most were changed on one computer only.
// The versions kept before the upgrade say which; the design cannot know them then.
//   node run-hint.mjs [seeds=30] [days=30] [oldest]
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { URL } from "node:url";

const given = (name, otherwise) => Number(process.argv.slice(2).find((each) => each.startsWith(`${name}=`))?.split("=")[1] ?? otherwise);
const [seeds, days] = [given("seeds", 30), given("days", 30)];
const SKEWS = { "right clocks": 0, "5 minutes": 3e5, "2 hours": 7.2e6, "8 hours": 2.88e7, "1 day": 8.64e7, "7 days": 6.048e8 };
if (isMainThread) {
  const parts = await Promise.all([0, 1, 2, 3].map((part) => new Promise((done, fail) => new Worker(new URL(import.meta.url), { argv: process.argv.slice(2), workerData: part }).on("message", done).on("error", fail))));
  const rows = parts.flat();
  const n = (test) => rows.filter(test).length;
  const both = n(({ verdict }) => verdict === "diverged");
  const here = n(({ verdict }) => verdict === "keep");
  const file = n(({ verdict }) => verdict === "apply");
  console.log(`${seeds} pairs, ${days} days apart, just upgraded: ${rows.length} rows asked; changed on both ${both}, only here ${here}, only in the file ${file}`);
  console.log(`  "all from the file" puts an old copy over a change made only here: ${here} (${Math.round((100 * here) / rows.length)}%); "keep all here" keeps an old copy: ${file} (${Math.round((100 * file) / rows.length)}%)`);
  for (const [name, ms] of Object.entries(SKEWS)) {
    const wrong = (sign) => n(({ verdict, gap }) => (verdict === "keep" && gap + sign * ms >= 0) || (verdict === "apply" && gap + sign * ms <= 0));
    console.log(`  the later one is not the changed one, the file's clock off by ${name}: slow ${wrong(-1)}, fast ${wrong(1)} of ${here + file}`);
  }
} else {
  const { inQuestion, preview, rowOf, rowsOfFile, timeOf } = await import("./bulk.mjs");
  const { apart } = await import("./apart.mjs");
  const { fileOf, on } = await import("./use.mjs");
  const rows = [];
  for (let seed = 1 + workerData; seed <= seeds; seed += 4) {
    const { a, b, file } = apart(seed, { days });
    on(b);
    const { verdicts } = preview(b, file);
    for (const { store, name } of [a, b]) store.db.prepare("UPDATE row_versions SET vv = json_object(?, 1)").run(name);
    const upgraded = fileOf(a);
    on(b);
    const theirs = rowsOfFile(upgraded);
    for (const key of inQuestion(preview(b, upgraded).listed)) {
      const table = key.split(" ")[0];
      rows.push({ table, verdict: verdicts.get(key), gap: Date.parse(timeOf(table, theirs.get(key))) - Date.parse(timeOf(table, rowOf(b.store.db, key))) });
    }
    a.store.close(), b.store.close();
  }
  parentPort.postMessage(rows);
}
