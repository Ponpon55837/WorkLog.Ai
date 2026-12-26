// Formula two on the product, over the enumerations of `../p40-import-answer/`: every order of edits and imports.
//   node run-enumerate.mjs four|twice      node run-enumerate.mjs six 1/12 ... 12/12
import "./product.mjs";

const { check, finish } = await import("../p40-version-trigger/lib.mjs");
const { line, total } = await import("../p40-import-rule/print.mjs");
const { runAll } = await import("../p40-import-answer/pool.mjs");
const [part, share = "1/1"] = process.argv.slice(2);
function patterns(length, most) {
  let all = [["."]];
  for (let step = 1; step < length; step += 1) all = all.flatMap((past) => [".", "AB", "BA"].filter((next) => next === "." || next !== past.at(-1)).map((next) => [...past, next]));
  return all.filter((each) => each.filter((step) => step === ".").length <= most && each.some((step) => step !== "."));
}
const BOTH_WAYS = [[".", ".", "AB", "BA", ".", "."], [".", ".", "BA", "AB", ".", "."]];
const TWICE = [[".", ".", "AB", ".", "."], [".", ".", "BA", ".", "."], ...BOTH_WAYS];
const SETS = {
  four: ["replaced", "added", "three", "answered", "replacing", "siblings"].map((alphabet) => [alphabet, [...patterns(4, alphabet === "replaced" ? 2 : 3), ...(alphabet === "siblings" ? BOTH_WAYS : [])]]),
  twice: [["answered", TWICE]],
  six: ["answered", "three", "siblings"].map((alphabet) => [alphabet, patterns(6, alphabet === "siblings" ? 3 : 4)]),
}[part];
const RULES = part === "six" ? ["formula"] : ["flag", "answer", "answer + formula", "formula"];
const [at, of] = share.split("/").map(Number);
const jobs = SETS.flatMap(([alphabet, all]) => RULES.flatMap((rule) => all.map((pattern) => ({ kind: "chains", rule, truth: "own", alphabet, pattern, count: 2 })))).sort((x, y) => y.pattern.join().length - x.pattern.join().length);
const answers = await runAll(jobs.filter((_, index) => index % of === at - 1));
for (const [alphabet] of SETS)
  for (const rule of RULES) {
    const own = answers.filter((each) => each.alphabet === alphabet && each.rule === rule);
    const none = own.flatMap(({ noneLeft }) => noneLeft);
    const asked = own.reduce((n, { open }) => n + open.length, 0);
    const sum = total(own);
    console.log(`${alphabet} | ${rule}: ${sum.histories} histories, none left unlisted ${none.length}, apart ${own.reduce((n, { apart }) => n + apart.length, 0)}, lost ${sum.silent}+${sum.later}, two active ${sum.twoActive}, asked ${asked}, listed by the formula ${sum.listed["no version left"] ?? 0}${none[0] ? ` | ${none.sort((x, y) => x.length - y.length)[0]}` : ""}`);
    if (rule.includes("formula")) check("none left, apart, lost and two active are 0; stored rows are the formula's", none.length + sum.silent + sum.later + sum.twoActive === 0 && own.every((each) => each.compared > 0 && each.unlike + each.apart.length === 0), line(sum));
  }
finish();
