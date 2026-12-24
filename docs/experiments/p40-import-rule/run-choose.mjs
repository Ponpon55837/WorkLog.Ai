// C. What happens after a person chose: directed histories, and every short history of a chain where each list is answered.
//   node run-choose.mjs
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { patterns } from "./chains.mjs";
import { SCENES } from "./choose.mjs";
import { clean, group, line, shortest, total } from "./print.mjs";
import { runAll } from "./pool.mjs";

const scenes = Object.keys(SCENES);
const jobs = ["newer-wins", "merge"].flatMap((strategy) => ["brief", "told", "causes"].flatMap((rule) => scenes.map((scene) => ({ kind: "choose", scene, rule, strategy }))));
const wrong = [
  { kind: "choose", scene: "picked, then the same file again", rule: "causes", strategy: "newer-wins", wrong: { choiceKeeps: true } },
  { kind: "choose", scene: "O back, N edited: only O from the file", rule: "causes", strategy: "newer-wins", wrong: { blockedJoins: true } },
];
const chains = ["told", "causes"].flatMap((rule) =>
  ["file", "local"].flatMap((pick) => ["replaced", "added", "confirmed"].flatMap((alphabet) => patterns(4, 2, 2).map((pattern) => ({ kind: "chains", rule, pick, alphabet, pattern, count: 2 })))),
);
const answers = await runAll([...jobs, ...wrong, ...chains]);
const of = (kind) => answers.filter((each) => each.kind === kind && !each.wrong);
for (const strategy of ["newer-wins", "merge"])
  for (const rule of ["brief", "told", "causes"]) {
    console.log(`${strategy}, ${rule}: choices | rounds to stop | rows open then | choices more | rounds | open at the end | same everywhere | cells lost in no list | lost later though listed once`);
    for (const each of of("choose").filter((one) => one.strategy === strategy && one.rule === rule))
      console.log(`  ${each.scene}: ${each.explicit} | ${each.rounds} | ${each.openAfter} | ${each.extra} | ${each.roundsAfter ?? "-"} | ${each.last} | ${each.same ? "yes" : "NO"} | ${each.silent} | ${each.later}`);
  }
console.log("\nO (first line) and N (second) after one choice and every exchange, then after the last choice");
for (const each of of("choose").filter(({ scene, rule, strategy }) => scene.startsWith("O back") && rule === "causes" && strategy === "newer-wins")) console.log(`  ${each.scene}\n    ${each.middle.join("\n    ")}\n    => ${each.end.join("\n    => ")}`);
console.log("\nevery list answered at once, always for the same side (chains, 2 computers, 4 steps with 2 edits)");
const groups = group(of("chains"), ({ rule, pick }) => `${rule}, always "${pick}"`);
for (const [key, own] of groups) {
  console.log(`  ${key}: ${own.reduce((n, each) => n + each.chosen, 0)} choices; ${line(total(own))}`);
  const example = shortest(own);
  if (example) console.log(`    shortest: ${example.example} [${example.first}]`);
}
console.log("");
const good = of("choose").filter(({ rule }) => rule !== "brief");
check("told and causes: every scene stops, nothing is open, every computer has the same rows", good.every((each) => Number.isFinite(each.rounds) && each.last === 0 && each.same && each.split === 0 && each.twoActive === 0));
check("told and causes: no scene loses an edit in no list, at that import or later", good.every(({ silent, later }) => silent + later === 0));
check("choices that agree need no more; choices that do not are listed again and need one more for each other computer", good.filter(({ scene }) => !scene.startsWith("O back")).every((each) => (each.openAfter > 0) === each.again && each.extra === (each.again ? SCENES[each.scene].count - 1 : 0)));
check("the same file after a choice writes nothing and lists nothing", good.filter(({ sameFile }) => sameFile !== undefined).every(({ sameFile }) => sameFile));
for (const [key, own] of groups) check(`${key}: nothing lost in no list, nothing open, every history stops`, clean(total(own)) && total(own).open === 0);
console.log("\nwrong versions (each must be caught)");
const brief = of("choose").find(({ scene, rule, strategy }) => scene === "O back, N edited: N kept" && rule === "brief" && strategy === "newer-wins");
check(`the brief's rule alone, N kept: A loses O and is not told, ${brief.silent + brief.later} cells`, brief.silent + brief.later > 0);
const [keeps, joins] = answers.filter((each) => each.wrong);
check("a choice for what is here that leaves the vector: the same file asks again", keeps.sameFile === false);
check(`a choice the rule could not carry out, its vector joined all the same: ${joins.silent + joins.later} cells, open ${joins.last}, same ${joins.same}`, joins.silent + joins.later > 0);
finish();
