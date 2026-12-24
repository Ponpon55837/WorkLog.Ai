// A. Every enumeration and every directed history of the earlier rounds, with their truth as it is, under this design.
//   node run-past.mjs two|lists|directed|answered|three|twice|choose
//   node run-past.mjs computers replaced|added|confirmed 1/4 ... 4/4      (three computers, a share of one set of edits)
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { clean, line, shortest, total } from "../p40-import-rule/print.mjs";
import { runAll } from "./pool.mjs";

const [part, which, share = "1/1"] = process.argv.slice(2);
/** As `patterns` of `alphabets.mjs`, which cannot be imported here: that file loads the product before the hooks. */
function patterns(length, most, count = 2) {
  const names = "ABC".slice(0, count);
  const imports = [...names].flatMap((from) => [...names].filter((to) => to !== from).map((to) => from + to));
  let all = [["."]];
  for (let step = 1; step < length; step += 1) all = all.flatMap((past) => [".", ...imports].filter((next) => next === "." || next !== past.at(-1)).map((next) => [...past, next]));
  return all.filter((each) => /[BC]/.exec(each.join(""))?.[0] !== "C" && each.filter((step) => step === ".").length <= most && each.some((step) => step !== "."));
}
const chains = (alphabet, rules, truths, all, count = 2, more = {}) =>
  rules.flatMap((rule) => truths.flatMap((truth) => all.map((pattern) => ({ kind: "chains", rule, truth, alphabet, pattern, count, ...more }))));
const TWICE = [[".", ".", "AB", ".", "."], [".", ".", "BA", ".", "."], [".", ".", "AB", "BA", ".", "."], [".", ".", "BA", "AB", ".", "."]];
const BOTH = ["shown", "own"];
const JOBS = {
  two: () => [...chains("replaced", ["flag", "answer"], BOTH, patterns(4, 2)), ...["added", "confirmed"].flatMap((each) => chains(each, ["flag", "answer"], BOTH, patterns(4, 3)))],
  lists: () => ["items", "verdicts"].flatMap((each) => chains(each, ["flag", "answer"], ["shown"], patterns(4, 3))),
  computers: () => chains(which, ["flag", "answer"], which === "confirmed" ? ["shown"] : BOTH, patterns(4, 2, 3), 3),
  answered: () => [...chains("answered", ["none"], ["own"], patterns(4, 3)), ...chains("answered", ["flag", "answer"], BOTH, patterns(4, 3))],
  three: () => chains("three", ["flag", "answer"], BOTH, patterns(4, 3)),
  twice: () => [...chains("answered", ["flag", "answer"], ["own"], TWICE), ...chains("answered", ["answer"], ["own"], TWICE.slice(2), 2, { wrongFlag: "no other row" })],
};
const DIRECTED = ["plainEdits", "replacedItemComesBack", "editedAfterwards", "verdictTakenBack", "confirmationWithdrawn", "citedSessionDeleted", "bothBroughtBack", "blockedInTurn"];

if (JOBS[part]) {
  const [at, of] = share.split("/").map(Number);
  const answers = await runAll(JOBS[part]().filter((_, index) => index % of === at - 1));
  const groups = new Map();
  for (const each of answers) {
    const key = `${each.alphabet} | ${each.rule}${each.wrongFlag ? `, ${each.wrongFlag}` : ""} | truth ${each.truth}`;
    groups.set(key, [...(groups.get(key) ?? []), each]);
  }
  for (const [key, own] of groups) {
    const screens = Object.fromEntries(["noneLeft", "apart"].map((name) => [name, own.flatMap((each) => each[name])]));
    console.log(`${key}: ${line(total(own))}; none left ${screens.noneLeft.length}, shown apart ${screens.apart.length}`);
    const [lost, later] = [shortest(own), shortest(own, "laterExample")];
    if (lost) console.log(`    lost: ${lost.example} [${lost.first}]`);
    if (later) console.log(`    lost later: ${later.laterExample}`);
    for (const [name, list] of Object.entries(screens)) if (list[0]) console.log(`    ${name}: ${list[0]}`);
    if (/flag|answer(?!ed)/.test(own[0].rule)) console.log(`    other rows given a version ${own.reduce((n, { bumped }) => n + bumped, 0)}; flags moved here ${own.reduce((n, { flipped }) => n + flipped.local, 0)}, by an import ${own.reduce((n, { flipped }) => n + flipped.imported, 0)}`);
  }
  console.log("");
  for (const [key, own] of groups) {
    const sum = total(own);
    const [alphabet, rule, truth] = key.split(" | ");
    if (rule !== "answer") {
      if (rule !== "flag") check(`wrong version, caught: ${key}: lost ${sum.silent}, none left ${own.flatMap(({ noneLeft }) => noneLeft).length}`, sum.silent + own.flatMap(({ noneLeft }) => noneLeft).length > 0);
      else if (part === "twice") check(`the last round's design leaves no version in ${own.flatMap(({ noneLeft }) => noneLeft).length}`, own.flatMap(({ noneLeft }) => noneLeft).length > 0);
      continue;
    }
    // That truth knows a confirmation only as a cell that is set or empty, and a new confirmation of a set cell as nothing.
    if (alphabet === "confirmed") check(`${key}: NOT zero under the truth of the earlier rounds: ${sum.silent} histories, all in the confirmation columns; by the reports themselves ${own.reduce((n, { reports }) => n + reports.lost + reports.revived, 0)} of ${own.reduce((n, { reports }) => n + reports.valid, 0)}`, sum.silent > 0 && own.every(({ first, silent, reports }) => (silent === 0 || /last_confirmed/.test(first)) && reports.lost + reports.revived === 0));
    else if (truth === "truth own" || alphabet !== "answered") check(`${key}: nothing lost unlisted (own: nor later)`, sum.silent === 0 && sum.split === 0 && (truth !== "truth own" || sum.later === 0 || alphabet === "confirmed"), `${sum.silent} silent, ${sum.later} later, ${sum.split} apart`);
    check(`${key}: the screens: never two active, none left unlisted, or apart unlisted; every history stops`, sum.twoActive === 0 && Number.isFinite(sum.rounds) && own.every(({ noneLeft, apart }) => noneLeft.length + apart.length === 0));
    check(`${key}: stored rows and confirmations are the formula's; a flag moves with a version here, without one in an import`, (/items|verdicts/.test(alphabet) || own.every(({ compared }) => compared > 0)) && own.every(({ unlike, flipped, reports }) => unlike === 0 && reports.unlike === 0 && flipped.localSilent === 0 && flipped.importedGave === 0), JSON.stringify(own.find(({ unlike, reports }) => unlike + reports.unlike > 0)?.firstUnlike));
  }
} else if (part === "directed") {
  const jobs = BOTH.flatMap((truth) => ["none", "flag", "answer"].flatMap((rule) => [2, 3].flatMap((count) => DIRECTED.map((name) => ({ kind: "directed", rule, count, name, truth })))));
  const random = [2, 3].flatMap((count) => [true, false].flatMap((followed) => Array.from({ length: 6 }, (_, index) => ({ kind: "random", rule: "answer", count, followed, truth: "own", seed: index + 1, steps: 16, skew: index % 2 ? -7_200_000 : 0 }))));
  const answers = await runAll([...jobs, ...random]);
  const cells = (rule, name, truth) => answers.filter((each) => each.kind === "directed" && each.rule === rule && each.name === name && each.truth === truth).map(({ silent, later }) => `${silent}+${later}`);
  for (const truth of BOTH) {
    console.log(`truth ${truth}: cells lost in no list + lost later, 2/3 computers`);
    for (const name of DIRECTED) console.log(`  ${name}: ${["none", "flag", "answer"].map((rule) => `${rule} ${cells(rule, name, truth).join("/")}`).join(" | ")}`);
  }
  const own = answers.filter(({ kind, rule }) => kind === "random" || rule === "answer");
  console.log(`random: ${line(total(own.filter(({ kind }) => kind === "random")))}`);
  for (const each of own.filter(({ silent }) => silent > 0)) console.log(`  red: ${each.kind} ${each.name ?? each.seed} ${each.count} truth ${each.truth}: ${JSON.stringify(each.first)}`);
  console.log("");
  for (const name of DIRECTED.slice(0, -1)) check(`answer: ${name}`, cells("answer", name, "own").every((each) => each === "0+0"), cells("answer", name, "own").join());
  check(`blockedInTurn is NOT zero, as in the last round: it writes a withdrawal by hand, and the truth does not see that: ${cells("answer", "blockedInTurn", "own")}`, cells("answer", "blockedInTurn", "own").every((each) => each !== "0+0"));
  check("answer: every random history stops, and what is lost in no list is only a confirmation column", own.every(({ rounds, first, silent }) => Number.isFinite(rounds) && (silent === 0 || /last_confirmed|review_json/.test(first.column))));
  check("answer: stored rows and confirmations are the formula's", own.filter(({ name }) => name !== "blockedInTurn").every(({ unlike, reports }) => unlike === 0 && reports.unlike === 0));
  check("answer: no valid confirmation is lost and no withdrawal is undone", own.every(({ reports }) => reports.lost + reports.revived === 0));
  check("wrong version, caught: no rule loses in replacedItemComesBack and bothBroughtBack", ["replacedItemComesBack", "bothBroughtBack"].every((name) => cells("none", name, "own").every((each) => each !== "0+0")));
} else if (part === "choose") {
  const SCENES = ["both pick A's", "each picks the other's", "each keeps its own", "one of three picks for all", "all three pick, each another", "picked, then each edits again", "picked and exchanged, then one edits", "picked, then the same file again", "O back, N edited: N from the file", "O back, N edited: N kept", "O back, N edited: O and N kept", "O back, N edited: only O from the file"];
  const scenes = ["newer-wins", "merge"].flatMap((strategy) => SCENES.map((scene) => ({ kind: "choose", scene, rule: "answer", strategy, truth: "own" })));
  const picks = ["file", "local"].flatMap((pick) => ["replaced", "confirmed"].flatMap((alphabet) => chains(alphabet, ["flag", "answer"], ["own"], patterns(4, 2), 2, { pick })));
  const answers = await runAll([...scenes, ...picks]);
  const own = answers.filter(({ kind }) => kind === "choose");
  for (const each of own) console.log(`  ${each.strategy}, ${each.scene}: rounds ${each.rounds}, open ${each.openAfter}, then ${each.last}, same everywhere ${each.same}, lost ${each.silent}+${each.later}`);
  for (const pick of ["file", "local"]) for (const alphabet of ["replaced", "confirmed"]) for (const rule of ["flag", "answer"]) {
    const some = answers.filter((each) => each.pick === pick && each.alphabet === alphabet && each.rule === rule);
    console.log(`  always "${pick}", ${alphabet}, ${rule}: ${line(total(some))}; none left ${some.flatMap(({ noneLeft }) => noneLeft).length}; valid confirmations lost ${some.reduce((n, { reports }) => n + reports.lost, 0)}`);
    if (shortest(some)) console.log(`    ${shortest(some).example} [${shortest(some).first}]`);
    if (rule === "answer") check(`always "${pick}", ${alphabet}: stops, never two active, none left or apart unlisted, no valid confirmation lost`, Number.isFinite(total(some).rounds) && total(some).twoActive === 0 && some.every(({ noneLeft, apart, reports }) => noneLeft.length + apart.length + reports.lost + reports.revived + reports.unlike === 0));
    if (rule === "answer" && alphabet === "replaced") check(`always "${pick}", replaced: nothing lost`, clean(total(some)) && total(some).later === 0);
  }
  check("every scene stops, with one version active and nothing lost", own.every((each) => Number.isFinite(each.rounds) && each.twoActive === 0 && each.silent + each.later === 0));
  check("the same file after a choice writes nothing", own.filter(({ sameFile }) => sameFile !== undefined).every(({ sameFile }) => sameFile));
} else throw new Error("two, lists, directed, answered, three, twice, choose, or computers with a set of edits");
finish();
