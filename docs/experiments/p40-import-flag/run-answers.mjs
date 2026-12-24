// A and C. A person answers a held row by an ordinary edit, and a chain of three versions: every short history.
//   node run-answers.mjs answered|three|twice
// The counterexample to the design is here: a person's answer frees a row, the freed row gets no version, and a second
// answer on the other computer leaves both rows archived everywhere with nothing listed.
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { clean, line, shortest, total } from "../p40-import-rule/print.mjs";
import { runAll } from "./pool.mjs";

const [part] = process.argv.slice(2);
if (!["answered", "three", "twice"].includes(part)) throw new Error("answered, three or twice");
const ALPHABETS = part === "twice" ? [] : [part];
/** As `patterns` of the last round for two computers: its file would load the product before the hooks. */
function patterns(length, most) {
  let all = [["."]];
  for (let step = 1; step < length; step += 1) all = all.flatMap((past) => [".", "AB", "BA"].filter((next) => next === "." || next !== past.at(-1)).map((next) => [...past, next]));
  return all.filter((each) => each.filter((step) => step === ".").length <= most && each.some((step) => step !== "."));
}
const WAYS = [["none", "shown"], ["none", "own"], ["brief", "own"], ["causes", "shown"], ["flag", "shown"], ["flag", "own"]];
const jobs = ALPHABETS.flatMap((alphabet) => WAYS.flatMap(([rule, truth]) => patterns(4, 3).map((pattern) => ({ kind: "chains", rule, truth, alphabet, pattern, count: 2 }))));
// Both computers get each other's file, and then each person answers: five steps have no such history, six do.
const five = [[".", ".", "AB", ".", "."], [".", ".", "BA", ".", "."]];
const six = [[".", ".", "AB", "BA", ".", "."], [".", ".", "BA", "AB", ".", "."]];
const twice = ["flag", "none", "causes"].flatMap((rule) => [...five, ...six].map((pattern) => ({ kind: "chains", rule, truth: "shown", alphabet: "answered", pattern, count: 2, twice: true })));
const answers = await runAll(part === "twice" ? twice : jobs);
const of = (alphabet, rule, truth) => answers.filter((each) => !each.twice && each.alphabet === alphabet && each.rule === rule && each.truth === truth);
for (const alphabet of ALPHABETS)
  for (const [rule, truth] of WAYS) {
    const own = of(alphabet, rule, truth);
    console.log(`${alphabet} | ${rule} | truth ${truth}: ${line(total(own))}, no version left ${own.flatMap(({ noneLeft }) => noneLeft).length}`);
    for (const name of ["example", "laterExample"]) if (shortest(own, name)) console.log(`    ${name === "example" ? "shortest" : "lost later"}: ${shortest(own, name)[name]}`);
  }
const left = (length, rule = "flag") => answers.filter((each) => each.twice && each.rule === rule && each.pattern.length === length).flatMap(({ noneLeft }) => noneLeft);
const count = (length) => answers.filter((each) => each.twice && each.rule === "flag" && each.pattern.length === length).reduce((n, { histories }) => n + histories, 0);
if (part === "twice") console.log(`answered on both computers: 5 steps ${left(5).length} of ${count(5)}, 6 steps ${left(6).length} of ${count(6)} histories end with every version archived on every computer and nothing listed`);
for (const each of left(6)) console.log(`    ${each}`);
// The two earlier rules over the same histories: is it the flag that brings this about?
if (part === "twice") for (const rule of ["none", "causes"]) console.log(`${rule}, for comparison: 5 steps ${left(5, rule).length}, 6 steps ${left(6, rule).length}${left(6, rule).length ? `, first ${left(6, rule)[0]}` : ""}`);
console.log("");

for (const alphabet of ALPHABETS) {
  const sum = total(of(alphabet, "flag", "own"));
  check(`flag, ${alphabet}, 4 steps, truth own: nothing lost, listed or not`, clean(sum) && sum.later === 0);
  check(`flag, ${alphabet}, 4 steps, truth shown: nothing lost unlisted`, clean(total(of(alphabet, "flag", "shown"))));
  check(`flag, ${alphabet}, 4 steps: no history ends with every version archived and nothing listed`, of(alphabet, "flag", "shown").every(({ noneLeft }) => noneLeft.length === 0));
  check(`flag, ${alphabet}: every stored row is what the formula gives`, of(alphabet, "flag", "shown").every(({ compared, unlike }) => compared > 0 && unlike === 0));
}
console.log("\nnot met by the flag (recorded, not repaired)");
for (const alphabet of ALPHABETS) check(`${alphabet}, truth shown: ${total(of(alphabet, "flag", "shown")).later} histories lose later what was listed once`, total(of(alphabet, "flag", "shown")).later > 0);
if (part === "twice") check(`two answers: ${left(6).length} histories of 6 steps leave no version active and nothing listed; ${left(5).length} of 5 steps`, left(6).length > 0 && left(5).length === 0);
if (part !== "twice") console.log("\nwrong versions (each must be caught)");
for (const [rule, truth] of WAYS.slice(0, 3)) for (const alphabet of ALPHABETS) check(`${rule}, ${alphabet}, truth ${truth}: ${total(of(alphabet, rule, truth)).silent} histories`, total(of(alphabet, rule, truth)).silent > 0);
finish();
