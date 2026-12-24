// The enumerations of this round.  node run-answers.mjs siblings|replacing|wrong|cost|reports|tail
//   node run-answers.mjs six 1/9 ... 9/9     two computers, six steps, chains of two and of three generations
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { line, total } from "../p40-import-rule/print.mjs";
import { runAll } from "./pool.mjs";

const [part, share = "1/1"] = process.argv.slice(2);
function patterns(length, most, least = 1) {
  let all = [["."]];
  for (let step = 1; step < length; step += 1) all = all.flatMap((past) => [".", "AB", "BA"].filter((next) => next === "." || next !== past.at(-1)).map((next) => [...past, next]));
  return all.filter((each) => each.filter((step) => step === ".").length <= most && each.filter((step) => step === ".").length >= least && each.some((step) => step !== "."));
}
const chains = (alphabet, rule, all, more = {}) => all.map((pattern) => ({ kind: "chains", rule, truth: "own", alphabet, pattern, count: 2, ...more }));
const sum = (own, read) => own.reduce((n, each) => n + read(each), 0);
const left = (own) => own.flatMap(({ noneLeft }) => noneLeft);
const show = (name, own) => {
  console.log(`${name}: ${line(total(own))}; none left ${left(own).length}, shown apart ${sum(own, ({ apart }) => apart.length)}`);
  if (left(own)[0]) console.log(`    none left: ${left(own).sort((x, y) => x.length - y.length)[0]}`);
};
/** Everything that must be zero but `noneLeft`. */
const sound = (own) =>
  total(own).twoActive + total(own).silent + total(own).later === 0 && Number.isFinite(total(own).rounds) &&
  own.every((each) => each.compared > 0 && each.unlike + each.apart.length + each.reports.unlike + each.reports.lost + each.reports.revived + each.flipped.localSilent + each.flipped.importedGave === 0);
const BOTH_WAYS = [[".", ".", "AB", "BA", ".", "."], [".", ".", "BA", "AB", ".", "."]];
const RULES = ["none", "flag", "answer"];

if (part === "six") {
  const [at, of] = share.split("/").map(Number);
  // By the number of edits, so every share has as many of the long ones. Five edits and one import: the model only.
  const all = ["answered", "three"].flatMap((alphabet) => chains(alphabet, "answer", patterns(6, 4))).sort((x, y) => y.pattern.join().length - x.pattern.join().length);
  const own = await runAll(all.filter((_, index) => index % of === at - 1));
  for (const alphabet of ["answered", "three"]) {
    const some = own.filter((each) => each.alphabet === alphabet);
    show(`${alphabet}, six steps, ${some.length} orders`, some);
    check(`${alphabet}: nothing lost, never two active, none left or apart unlisted, all as the formula`, sound(some) && left(some).length === 0);
  }
} else if (part === "siblings" || part === "replacing") {
  const answers = await runAll(RULES.flatMap((rule) => chains(part, rule, [...patterns(4, 3), ...(part === "siblings" ? BOTH_WAYS : [])])));
  for (const rule of RULES) {
    const own = answers.filter((each) => each.rule === rule);
    show(`${part}, ${rule}`, own);
    if (rule !== "answer") continue;
    check(`${part}: nothing lost, never two active, none apart unlisted, all as the formula`, sound(own));
    if (part === "replacing") check("a person's own replacement leaves no chain without a version", left(own).length === 0);
    else check(`COUNTEREXAMPLE: two replacements of one row are in no common question: ${left(own).length} histories end with no version, unlisted; without the design ${left(answers.filter((each) => each.rule === "none")).length}`, left(own).length > 0);
  }
} else if (part === "wrong") {
  const wrongs = [undefined, "no other row", "only the freed row", "asked after the write", "the tail gives versions"];
  // "chains read status" is red in no enumeration: the rows agree with the formula, only the wrong one is held. `run-scenes.mjs` catches it.
  const histories = [["answered", [".", ".", "BA", "AB", ".", "."]], ["answered", [".", ".", "BA", ".", "AB", "."]], ["replacing", [".", ".", "BA", "."]]];
  const answers = await runAll(wrongs.flatMap((wrongFlag) => histories.flatMap(([alphabet, pattern]) => chains(alphabet, "answer", [pattern], { wrongFlag }))));
  for (const wrong of wrongs) {
    const own = answers.filter((each) => each.wrongFlag === wrong);
    const reds = { "none left": left(own).length, "lost in no list": total(own).silent, "lost later": total(own).later, "two active": total(own).twoActive, "a flag moved here without a version": sum(own, ({ flipped }) => flipped.localSilent), "a flag moved by an import with one": sum(own, ({ flipped }) => flipped.importedGave), "unlike the formula": sum(own, ({ unlike }) => unlike) };
    const red = Object.entries(reds).filter(([, n]) => n > 0).map(([name, n]) => `${name} ${n}`);
    console.log(`${wrong ?? "the design"}: ${red.join(", ") || "nothing red"}; first ${left(own).sort((x, y) => x.length - y.length)[0] ?? "-"}`);
    check(wrong ? `caught: ${wrong}` : "the design: nothing red", wrong ? red.length > 0 : red.length === 0);
  }
} else if (part === "cost") {
  const sets = [["replaced", patterns(4, 2)], ["added", patterns(4, 3)], ["confirmed", patterns(4, 3)], ["answered", patterns(4, 3)], ["three", patterns(4, 3)], ["edited", [[".", ".", "BA", "."], [".", ".", "AB", "BA", "."]]]];
  const answers = await runAll(sets.flatMap(([alphabet, all]) => ["flag", "answer"].flatMap((rule) => chains(alphabet, rule, all))));
  console.log("histories with something listed at the end, of all");
  for (const [alphabet] of sets) {
    const [flag, answer] = ["flag", "answer"].map((rule) => answers.filter((each) => each.alphabet === alphabet && each.rule === rule));
    const opened = flag.map(({ open }, at) => [answer[at].open.filter((each) => !open.includes(each)).length, open.filter((each) => !answer[at].open.includes(each)).length]);
    const all = [flag, answer].map((own) => sum(own, ({ open }) => open.length));
    console.log(`  ${alphabet}: ${total(answer).histories ?? "?"} histories, last round ${all[0]}, now ${all[1]}; newly listed ${sum(opened, ([n]) => n)}, no longer ${sum(opened, ([, n]) => n)}`);
  }
  check("the same histories were compared", sets.every(([alphabet]) => new Set(["flag", "answer"].map((rule) => answers.filter((each) => each.alphabet === alphabet && each.rule === rule).length)).size === 1));
} else if (part === "reports") {
  const answers = await runAll([...chains("reports", "answer", patterns(4, 3)), ...chains("reports", "answer", patterns(4, 2), { wrongFlag: "the tail withdraws" }), ...chains("confirmed", "answer", BOTH_WAYS), ...chains("confirmed", "flag", BOTH_WAYS)]);
  const by = (alphabet, rule, wrong) => answers.filter((each) => each.alphabet === alphabet && each.rule === rule && each.wrongFlag === wrong);
  const say = (name, own) => {
    const all = ["valid", "lost", "revived", "unlike"].map((key) => [key, sum(own, ({ reports }) => reports[key])]);
    console.log(`${name}: ${all.map(([key, n]) => `${key} ${n}`).join(", ")}; open at the end ${sum(own, ({ open }) => open.length)}; where today's product would show something else after a local write ${sum(own, ({ drift }) => drift)}`);
    return Object.fromEntries(all);
  };
  const reports = say("reports, the design", by("reports", "answer"));
  const confirmed = say("confirmed, six steps, the design", by("confirmed", "answer"));
  const before = say("confirmed, six steps, the last round", by("confirmed", "flag"));
  const wrong = say("reports, the tail withdraws as today", by("reports", "answer", "the tail withdraws"));
  for (const [name, own] of [["reports", reports], ["confirmed", confirmed]]) check(`${name}: every valid report is still there, no withdrawal is undone, the columns are the formula's`, own.valid > 0 && own.lost + own.revived + own.unlike === 0);
  check("wrong versions, caught: the last round, and the tail that withdraws, show what the reports do not say", before.unlike > 0 && wrong.unlike > 0);
} else if (part === "tail") {
  const orders = [[".", "AB", ".", "BA"], [".", ".", "AB", "BA"], [".", ".", "AB", "."], [".", "AB", ".", "AB"], [".", "BA", ".", "AB"]];
  const ways = [["the last round", "flag"], ["the design", "answer"], ["the design, its tail withdraws as today", "answer", "the tail withdraws"], ["the design, its tail gives versions", "answer", "the tail gives versions"]];
  const answers = await runAll(ways.flatMap(([way, rule, wrongFlag]) => ["replaced", "confirmed"].flatMap((alphabet) => chains(alphabet, rule, orders, { wrongFlag, way, counts: true, truth: "shown" }))));
  const given = Object.fromEntries(ways.flatMap(([way]) => ["replaced", "confirmed"].map((alphabet) => [`${way}, ${alphabet}`, sum(answers.filter((each) => each.way === way && each.alphabet === alphabet), ({ counts }) => Object.values(counts.given).reduce((n, each) => n + each, 0))])));
  for (const [name, n] of Object.entries(given)) console.log(`  versions an import gave to rows nobody chose: ${name}: ${n}`);
  check("the last round gave versions to confirmations", given["the last round, confirmed"] > 0);
  check("the design: none", given["the design, replaced"] + given["the design, confirmed"] === 0);
  check("wrong versions, caught", given["the design, its tail withdraws as today, confirmed"] > 0 && given["the design, its tail gives versions, replaced"] > 0);
} else throw new Error("six, siblings, replacing, wrong, cost, reports or tail");
finish();
