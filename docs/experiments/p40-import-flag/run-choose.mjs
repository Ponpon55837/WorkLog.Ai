// C. A person's choices: the twelve scenes of the last round in both modes, and every short history with each list answered.
//   node run-choose.mjs
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { clean, group, line, shortest, total } from "../p40-import-rule/print.mjs";
import { runAll } from "./pool.mjs";

/** As in `choose.mjs` of the last round, which cannot be imported here: its file loads the product before the hooks. */
const SCENES = ["both pick A's", "each picks the other's", "each keeps its own", "one of three picks for all", "all three pick, each another", "picked, then each edits again", "picked and exchanged, then one edits", "picked, then the same file again", "O back, N edited: N from the file", "O back, N edited: N kept", "O back, N edited: O and N kept", "O back, N edited: only O from the file"];
const PATTERNS = [];
for (const second of [".", "AB", "BA"]) for (const third of [".", "AB", "BA"]) for (const last of [".", "AB", "BA"]) {
  const all = [".", second, third, last];
  const edits = all.filter((step) => step === ".").length;
  if (edits <= 2 && all.every((step, at) => step === "." || step !== all[at - 1])) PATTERNS.push(all);
}
const jobs = ["newer-wins", "merge"].flatMap((strategy) => ["brief", "flag"].flatMap((rule) => SCENES.map((scene) => ({ kind: "choose", scene, rule, strategy }))));
const wrong = { kind: "choose", scene: "picked, then the same file again", rule: "flag", strategy: "newer-wins", wrong: { choiceKeeps: true } };
const chains = ["flag", "none"].flatMap((rule) => ["file", "local"].flatMap((pick) => ["replaced", "added", "confirmed"].flatMap((alphabet) => PATTERNS.map((pattern) => ({ kind: "chains", rule, pick, alphabet, pattern, count: 2 })))));
const answers = await runAll([...jobs, wrong, ...chains]);
const of = (kind) => answers.filter((each) => each.kind === kind && !each.wrong);
for (const strategy of ["newer-wins", "merge"]) {
  console.log(`${strategy}, flag: choices | rounds to stop | rows open then | choices more | rounds | open at the end | same everywhere | cells lost in no list | lost later`);
  for (const each of of("choose").filter((one) => one.strategy === strategy && one.rule === "flag"))
    console.log(`  ${each.scene}: ${each.explicit} | ${each.rounds} | ${each.openAfter} | ${each.extra} | ${each.roundsAfter ?? "-"} | ${each.last} | ${each.same ? "yes" : "NO"} | ${each.silent} | ${each.later}`);
}
for (const each of of("choose").filter(({ scene, rule, strategy }) => scene.startsWith("O back") && rule === "flag" && strategy === "newer-wins")) console.log(`  ${each.scene}\n    ${each.middle.join("\n    ")}\n    => ${each.end.join("\n    => ")}`);
const groups = group(of("chains"), ({ rule, pick }) => `${rule}, always "${pick}"`);
for (const [key, own] of groups) {
  console.log(`  ${key}: ${own.reduce((n, each) => n + each.chosen, 0)} choices; ${line(total(own))}`);
  if (shortest(own)) console.log(`    shortest: ${shortest(own).example} [${shortest(own).first}]`);
}
console.log("");
const own = of("choose").filter(({ rule }) => rule === "flag");
check("every scene stops, with one version active", own.every((each) => Number.isFinite(each.rounds) && each.twoActive === 0));
check("no scene loses an edit in no list, at that import or later", own.every(({ silent, later }) => silent + later === 0));
check("computers that end apart have the row in a list", own.every(({ same, last }) => same || last > 0));
check("the same file after a choice writes nothing and lists nothing", own.filter(({ sameFile }) => sameFile !== undefined).every(({ sameFile }) => sameFile));
const part = (pick, ...alphabets) => groups.get(`flag, always "${pick}"`).filter(({ alphabet }) => alphabets.includes(alphabet));
for (const pick of ["file", "local"]) check(`flag, always "${pick}", replaced and added: nothing lost, every history stops`, clean(total(part(pick, "replaced", "added"))) && total(part(pick, "replaced", "added")).later === 0);
check("every stored row is what the formula gives", answers.filter(({ rule }) => rule === "flag").every(({ compared, unlike }) => compared > 0 && unlike === 0));
console.log("\nnot met by the flag (recorded, not repaired)");
for (const pick of ["file", "local"]) check(`confirmed, always "${pick}": ${total(part(pick, "confirmed")).silent} histories; the tail withdraws the confirmation a person chose, in no list`, total(part(pick, "confirmed")).silent > 0 && part(pick, "confirmed").filter(({ first }) => first).every(({ first }) => first.endsWith("last_confirmed_at")));
console.log("\nwrong versions (each must be caught)");
const brief = of("choose").find(({ scene, rule, strategy }) => scene === "O back, N edited: N kept" && rule === "brief" && strategy === "newer-wins");
check(`the brief's rule, N kept: ${brief.silent + brief.later} cells`, brief.silent + brief.later > 0);
check("a choice for what is here that leaves the vector: the same file asks again", answers.find((each) => each.wrong).sameFile === false);
for (const pick of ["file", "local"]) check(`no rule, always "${pick}": ${total(groups.get(`none, always "${pick}"`)).silent} histories`, total(groups.get(`none, always "${pick}"`)).silent > 0);
finish();
