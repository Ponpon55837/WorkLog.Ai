// A and B. Every short history of one chain, with the truth and the enumeration of the last round as they are.
//   node run-chains.mjs two
//   node run-chains.mjs three replaced|added|confirmed none|brief|flag|"flag, silent"   (one rule at a time)
//   node run-chains.mjs two items|verdicts flag   (to-dos and decisions: no Knowledge row, so nothing to hold)
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { clean, group, line, shortest, total } from "../p40-import-rule/print.mjs";
import { runAll } from "./pool.mjs";

const [size, which, one] = process.argv.slice(2);
if (!["two", "three"].includes(size)) throw new Error("two, or three with an alphabet");
const count = size === "two" ? 2 : 3;
const ALPHABETS = which ? [which] : ["replaced", "added", "confirmed"];
/** As `patterns` of the last round, which cannot be imported here: its file loads the product before the hooks. */
function patterns(length, most) {
  const names = "ABC".slice(0, count);
  const imports = [...names].flatMap((from) => [...names].filter((to) => to !== from).map((to) => from + to));
  let all = [["."]];
  for (let step = 1; step < length; step += 1) all = all.flatMap((past) => [".", ...imports].filter((next) => next === "." || next !== past.at(-1)).map((next) => [...past, next]));
  const inOrder = (each) => /[BC]/.exec(each.join(""))?.[0] !== "C";
  return all.filter((each) => inOrder(each) && each.filter((step) => step === ".").length <= most && each.some((step) => step !== "."));
}
const jobsOf = (rule) => ALPHABETS.flatMap((alphabet) => patterns(4, count === 2 && alphabet !== "replaced" ? 3 : 2).map((pattern) => ({ kind: "chains", rule, alphabet, pattern, count })));
const answers = await runAll((one ? [one] : ["none", "brief", "flag", "flag, silent"]).flatMap(jobsOf));
const groups = group(answers, ({ rule, alphabet }) => `${rule} | ${alphabet}`);
for (const [key, part] of groups) {
  console.log(`${key}: ${line(total(part))}`);
  const example = shortest(part);
  if (example) console.log(`    shortest: ${example.example}   [${example.first}]`);
  const later = shortest(part, "laterExample");
  if (later) console.log(`    lost later: ${later.laterExample}`);
}
console.log("");
function judge(alphabet, own) {
  const sum = total(own);
  check(`flag, ${count} computers, ${alphabet}: nothing lost unlisted, none lost later, one active version, every history stops`, clean(sum) && sum.later === 0);
  if (["items", "verdicts"].includes(alphabet)) return;
  const rows = own.reduce((n, { compared }) => n + compared, 0);
  check(`flag, ${alphabet}: before and after every import every stored row is what the formula gives (${rows} rows compared)`, rows > 0 && own.every(({ unlike }) => unlike === 0), JSON.stringify(own.find(({ unlike }) => unlike)?.firstUnlike));
}
for (const alphabet of ALPHABETS) {
  const own = groups.get(`flag | ${alphabet}`);
  if (own) judge(alphabet, own);
  if (!["replaced", "added"].includes(alphabet)) continue;
  for (const rule of ["none", "brief", "flag, silent"].filter((each) => groups.has(`${each} | ${alphabet}`))) {
    const { silent, histories } = total(groups.get(`${rule} | ${alphabet}`));
    check(`${rule === "flag, silent" ? "held rows not counted as told" : `wrong version: ${rule}`}, ${alphabet}: ${silent} of ${histories} histories lose an edit in no list`, silent > 0);
  }
}
finish();
