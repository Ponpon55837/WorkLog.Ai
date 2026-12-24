// B. When an import writes the vectors: 甲 right after the row, 乙 at the end, or 甲 with a comparison (see versions.mjs).
//   node run-moments.mjs [seeds]
import { URL } from "node:url";
import { Worker } from "node:worker_threads";
import { check, finish } from "../p40-version-trigger/lib.mjs";

const SEEDS = Number(process.argv[2] ?? 6);
const MODES = ["product", "at once", "at the end", "compared"];
const NAMES = { product: "the product's times", "at once": "甲 at once", "at the end": "乙 at the end", compared: "甲 + comparison", never: "never written" };
const CASES = ["plainEdits", "replacedItemComesBack", "editedAfterwards", "verdictTakenBack", "confirmationWithdrawn", "citedSessionDeleted"];
const COUNTS = [2, 3];

const cases = CASES.flatMap((name) => MODES.flatMap((mode) => COUNTS.map((count) => ({ name, mode, count }))));
const WRONG = [
  { label: "a diverged row is applied", name: "plainEdits", mode: "at once", count: 2, options: { rule: { divergedApplies: true } }, red: (r) => r.found.overwritten > 0 },
  { label: "the vector of the file is never written", name: "confirmationWithdrawn", mode: "never", count: 2, red: (r) => r.found["false divergence"] > 0 },
  { label: "two computers with one author (a restored backup that keeps its author)", name: "plainEdits", mode: "at once", count: 2, options: { authors: "AA" }, red: (r) => r.end["equal vectors, other content"] > 0 },
  { label: "the comparison takes an emptied reference for a change: A loses the Session its note names", name: "citedSessionDeleted", mode: "compared", count: 2, options: { rule: { clearedCounts: true } }, red: (r) => r.last.startsWith("A none") },
];
cases.push(...WRONG.map(({ label, name, mode, count, options = {} }) => ({ name, mode, count, options, label })));
const runs = MODES.flatMap((mode) =>
  COUNTS.flatMap((count) =>
    [true, false].flatMap((followed) => Array.from({ length: SEEDS }, (_, index) => ({ mode, count, seed: index + 1, steps: 16, skew: index % 2 ? -7_200_000 : 0, followed }))),
  ),
);
const share = (list, index) => list.filter((_, at) => at % 4 === index);
const messages = [];
await Promise.all(
  [0, 1, 2, 3].map(
    (index) =>
      new Promise((done, fail) => {
        const worker = new Worker(new URL("./moments-worker.mjs", import.meta.url), { workerData: { cases: share(cases, index), runs: share(runs, index) } });
        worker.on("message", (message) => messages.push(message)).on("error", fail).on("exit", done);
      }),
  ),
);
const random = messages.filter(({ seed }) => seed !== undefined);
const directed = messages.filter(({ name }) => name !== undefined);

const KINDS = ["equal vectors, other content", "other content, not listed", "on one computer only", "listed rows", "a reference empty on one side", "overwritten", "missed", "silent", "false divergence", "changed by an import", "listed, and changed"];
const sum = (list) => {
  const total = Object.fromEntries(KINDS.map((kind) => [kind, 0]));
  const rounds = {};
  const columns = {};
  for (const each of list) {
    rounds[each.rounds] = (rounds[each.rounds] ?? 0) + 1;
    for (const kind of KINDS) total[kind] += each.end[kind] ?? each.found[kind].length ?? each.found[kind];
    for (const [column, count] of Object.entries(each.columns)) columns[column] = (columns[column] ?? 0) + count;
  }
  return { total, rounds, columns, imports: list.reduce((n, each) => n + (each.imports ?? 0), 0) };
};
const show = ({ total, rounds, columns }) => {
  const seen = KINDS.filter((kind) => total[kind] > 0).map((kind) => `${kind} ${total[kind]}`);
  const differs = Object.entries(columns).map(([column, count]) => `${column} ${count}`);
  return `rounds ${Object.entries(rounds).map(([n, count]) => `${n}×${count}`).join(" ")} | ${seen.join(", ") || "nothing"}${differs.length ? ` | columns that differ: ${differs.join(", ")}` : ""}`;
};

console.log(`random histories: ${random.length} (${SEEDS} seeds, 16 steps, then every file everywhere until nothing is written)`);
const results = {};
for (const mode of MODES)
  for (const count of COUNTS) {
    const own = random.filter((each) => each.mode === mode && each.count === count && !each.label);
    results[`${mode} ${count}`] = sum(own);
    console.log(`  ${NAMES[mode].padEnd(20)} ${count} computers, ${results[`${mode} ${count}`].imports} imports: ${show(results[`${mode} ${count}`])}`);
  }
const outcomes = {};
for (const { mode, outcomes: own } of random) if (mode === "at once") for (const [name, count] of Object.entries(own)) outcomes[name] = (outcomes[name] ?? 0) + count;
console.log(`  operations of one mode: ${Object.entries(outcomes).sort().map(([name, count]) => `${name} ${count}`).join("; ")}`);

console.log("\ndirected histories (first line: after the last planned import; second: when nothing is written any more)");
for (const name of CASES) {
  console.log(`  ${name}`);
  for (const mode of MODES)
    for (const count of COUNTS) {
      const each = directed.find((one) => one.name === name && one.mode === mode && one.count === count && !one.label);
      console.log(`    ${NAMES[mode]}, ${count}: ${show(sum([each]))}`);
      if (count === 2) console.log(`      ${each.first}\n      ${each.last}`);
    }
}
const of = (name, mode, count) => directed.find((each) => each.name === name && each.mode === mode && each.count === count && !each.label);

console.log("");
// No random history deletes for good, so there a reference empty on one side is a loss too.
const LOST = ["a reference empty on one side", "equal vectors, other content", "other content, not listed", "on one computer only", "overwritten", "missed", "silent"];
// The progress of a page is no content: the brief gives it no version.
const PROGRESS = /^knowledge_pages\.(covered|checked|reviewed)_through_/;
for (const mode of ["at once", "at the end", "compared"]) {
  const own = COUNTS.map((count) => results[`${mode} ${count}`]);
  const lost = LOST.reduce((n, kind) => n + own.reduce((m, { total }) => m + total[kind], 0), 0);
  check(`random, ${NAMES[mode]}: nothing lost, silent or split; every history stops`, lost === 0 && own.every(({ rounds }) => !("Infinity" in rounds)));
  check(`random, ${NAMES[mode]}: no false divergence`, own.every(({ total }) => total["false divergence"] === 0));
  check(`random, ${NAMES[mode]}: unlisted rows are equal in every column but the progress of pages`, own.every(({ columns }) => Object.keys(columns).every((column) => PROGRESS.test(column))));
}
const split = (name, mode) => COUNTS.map((count) => of(name, mode, count).end["equal vectors, other content"]);
for (const name of CASES) check(`甲 + comparison never leaves equal vectors with other content: ${name}`, split(name, "compared").every((n) => n === 0));
for (const name of CASES.filter((each) => each !== "verdictTakenBack")) check(`甲 never leaves equal vectors with other content: ${name}`, split(name, "at once").every((n) => n === 0));

console.log("\nwrong versions (each must be caught)");
for (const name of ["replacedItemComesBack", "editedAfterwards"]) check(`乙 leaves equal vectors with other content for good: ${name} (2, 3 computers: ${split(name, "at the end")})`, split(name, "at the end").every((n) => n > 0));
check(`甲 without the comparison, a row written unlike the file: verdictTakenBack (2, 3 computers: ${split("verdictTakenBack", "at once")})`, split("verdictTakenBack", "at once").every((n) => n > 0));
for (const wrong of WRONG) {
  const each = directed.find((one) => one.label === wrong.label);
  check(`${wrong.label}: ${show(sum([each]))}`, wrong.red(each));
}
const product = COUNTS.map((count) => results[`product ${count}`].total);
check(`the product's times, seen by the same truth: overwritten ${product.map((t) => t.overwritten)}, silent ${product.map((t) => t.silent)}, false divergence ${product.map((t) => t["false divergence"])}`, product.every((t) => t.overwritten > 0));
finish();
