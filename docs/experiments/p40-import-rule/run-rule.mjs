// A. Rows a local rule would change: the directed and the random histories of the last round, two and three computers.
//   node run-rule.mjs [seeds]
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { clean, line, total } from "./print.mjs";
import { runAll } from "./pool.mjs";

const SEEDS = Number(process.argv[2] ?? 6);
const RULES = ["none", "brief", "told", "causes", "agreed"];
const DIRECTED = ["plainEdits", "replacedItemComesBack", "editedAfterwards", "verdictTakenBack", "confirmationWithdrawn", "citedSessionDeleted", "bothBroughtBack", "blockedInTurn"];
const directed = RULES.flatMap((rule) => [2, 3].flatMap((count) => DIRECTED.map((name) => ({ kind: "directed", rule, count, name }))));
const without = [2, 3].map((count) => ({ kind: "directed", rule: "causes", count, name: "verdictTakenBack", off: ["keepLocalVerdict"] }));
const wrong = [{ kind: "directed", rule: "causes", count: 2, name: "blockedInTurn", wrong: { oneRound: true } }];
const random = RULES.flatMap((rule) =>
  [2, 3].flatMap((count) =>
    [true, false].flatMap((followed) => Array.from({ length: SEEDS }, (_, index) => ({ kind: "random", rule, count, followed, seed: index + 1, steps: 16, skew: index % 2 ? -7_200_000 : 0 }))),
  ),
);
const answers = await runAll([...directed, ...without, ...wrong, ...random]);
const some = (kind, rule, more = () => true) => answers.filter((each) => each.kind === kind && each.rule === rule && !each.off && !each.wrong && more(each));

for (const name of DIRECTED) {
  console.log(name);
  for (const rule of RULES)
    for (const each of some("directed", rule, (one) => one.name === name))
      console.log(`  ${rule.padEnd(7)}${each.count}: ${line(total([each]))}${each.silent ? ` | ${each.silent} cells, first: ${each.first.kind} ${each.first.at} ${each.first.column}` : ""}`);
}
console.log(`random: ${SEEDS} seeds of 16 steps, half with a clock two hours behind, two sets of operations`);
for (const rule of RULES) for (const count of [2, 3]) console.log(`  ${rule.padEnd(7)}${count}: ${line(total(some("random", rule, (one) => one.count === count)))}`);
console.log("");

const lost = (rule, name) => some("directed", rule, (one) => one.name === name).map(({ silent }) => silent);
for (const rule of ["told", "causes"]) {
  for (const name of DIRECTED.filter((each) => each !== "verdictTakenBack")) check(`${rule}: ${name} loses nothing unlisted, and stops`, clean(total(some("directed", rule, (one) => one.name === name))));
  for (const count of [2, 3]) check(`${rule}: random histories of ${count} computers lose nothing unlisted, and stop`, clean(total(some("random", rule, (one) => one.count === count))));
}
check("verdictTakenBack is not this rule's: green once `keepLocalVerdict` is off", answers.filter(({ off }) => off).every((each) => clean(total([each]))));
console.log("\nwrong versions (each must be caught)");
check(`no rule: the hole of the last round, ${lost("none", "replacedItemComesBack")} cells`, lost("none", "replacedItemComesBack").every((n) => n > 0));
check(`the brief's rule alone: no row diverges and an edit is lost, ${lost("brief", "bothBroughtBack")} cells`, lost("brief", "bothBroughtBack").every((n) => n > 0));
check(`the tail not derived from diverged rows: two active versions, ${some("directed", "agreed", (one) => one.name === "replacedItemComesBack").map((each) => each.twoActive)}`, some("directed", "agreed", (one) => one.name === "replacedItemComesBack").every((each) => each.twoActive > 0));
check(`the same candidate where no row diverges: ${lost("agreed", "bothBroughtBack")} cells`, lost("agreed", "bothBroughtBack").every((n) => n > 0));
check(`keepLocalVerdict left in: ${lost("causes", "verdictTakenBack")} cells`, lost("causes", "verdictTakenBack").every((n) => n > 0));
const [oneRound] = answers.filter((each) => each.wrong);
check(`blocking once and not going on: ${oneRound.silent} cells; the right one takes ${some("directed", "causes", (one) => one.name === "blockedInTurn")[0].blockRounds} rounds`, oneRound.silent > 0);
finish();
