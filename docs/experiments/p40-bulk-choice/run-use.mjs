// How many questions an import lists, for three ways to use two computers.
//   node run-use.mjs daily|weekly|monthly [upgrade] [rate=3] [seeds=30] [oldest]
import { runAll } from "./pool.mjs";

const [pattern, ...more] = process.argv.slice(2);
const given = (name, otherwise) => Number(more.find((each) => each.startsWith(`${name}=`))?.split("=")[1] ?? otherwise);
const upgrade = more.includes("upgrade");
const [rate, seeds] = [given("rate", 1), given("seeds", 30)];
const answers = await runAll(Array.from({ length: seeds }, (_, seed) => ({ pattern, seed: seed + 1, rate, upgrade, queue: more.includes("oldest") ? "ASC" : "DESC" })));
const spread = (list) => {
  const all = [...list].sort((x, y) => x - y);
  const at = (part) => all[Math.min(all.length - 1, Math.floor(all.length * part))];
  return all.length === 0 ? "none" : `median ${at(0.5)}, 90% ${at(0.9)}, max ${all.at(-1)}`;
};
const every = answers.flatMap(({ imports }) => (upgrade ? imports.filter(({ day }) => day === imports[0].day).slice(0, 1) : imports));
// Of a pair of imports the second one takes what the first settled, so it is shown apart.
const asking = every.filter(({ to }) => pattern === "daily" || to === "A");
console.log(`${pattern}${upgrade ? ", the first exchange after the upgrade" : ""}${more.includes("oldest") ? ", queues from the oldest" : ""}, rate ${rate}, ${seeds} runs, ${every.length} imports, rows at the end ${spread(answers.map(({ size }) => size))}`);
console.log(`  questions an import (${asking.length}): ${spread(asking.map(({ questions }) => questions))}; imports with none ${asking.filter(({ questions }) => questions === 0).length}, 1-4 ${asking.filter(({ questions }) => questions >= 1 && questions <= 4).length}, more ${asking.filter(({ questions }) => questions > 4).length}`);
console.log(`  the worst import of a run: ${spread(answers.map(({ imports }) => Math.max(...imports.filter((each) => asking.includes(each)).map(({ questions }) => questions))))}`);
console.log(`  rows an import: ${spread(asking.map(({ rows }) => rows.length))}; the import back asks: ${spread(every.filter((each) => !asking.includes(each)).map(({ questions }) => questions))}`);
console.log(`  listed and not in S (held rows, a g with no version left): ${spread(asking.map(({ others }) => others))}; a g with no version left ${asking.reduce((n, { emptied }) => n + emptied, 0)} rows`);
const rows = asking.flatMap(({ rows: own }) => own);
const share = (test) => `${rows.filter(test).length} of ${rows.length}`;
const older = ({ gap }) => gap < 0;
console.log(`  the file's row is older: ${share(older)}; an import ${spread(asking.map(({ rows: own }) => own.filter(older).length))}`);
console.log(`  nothing differs: ${share(({ columns }) => columns.length === 0)}`);
const SIDE = new Set(["review_reason", "reviewed_by", "review_request_id", "changed_files_provenance_json"]);
console.log(`  the same answer, only the reason or its author differs: ${share(({ columns }) => columns.length > 0 && columns.every((name) => SIDE.has(name)))}`);
const count = (list) => Object.entries(list.reduce((all, name) => ({ ...all, [name]: (all[name] ?? 0) + 1 }), {})).sort(([, x], [, y]) => y - x).map(([name, n]) => `${name} ${n}`).join(", ");
console.log(`  why: ${count(rows.map(({ why }) => why))} | tables: ${count(rows.map(({ table }) => table))}`);
console.log(`  columns that differ: ${count(rows.flatMap(({ table, columns }) => columns.map((name) => `${table}.${name}`)))}`);
for (const [name, ms] of [["5 minutes", 3e5], ["2 hours", 7.2e6], ["8 hours", 2.88e7], ["1 day", 8.64e7], ["30 days", 2.592e9]])
  console.log(`  the file's clock off by ${name}: rows said wrong ${[-1, 1].map((sign) => rows.filter(({ gap }) => gap < 0 !== gap + sign * ms < 0).length).join(" / ")} (slow / fast) of ${rows.length}; n of an import moves by at most ${Math.max(0, ...[-1, 1].flatMap((sign) => asking.map(({ rows: own }) => Math.abs(own.filter(older).length - own.filter(({ gap }) => gap + sign * ms < 0).length))))}`);
