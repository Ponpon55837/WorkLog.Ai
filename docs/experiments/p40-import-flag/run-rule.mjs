// A. The directed and the random histories of the last round (same truth, seeds, steps and clocks) with the flag.
//   node run-rule.mjs [seeds]
import { check, finish } from "../p40-version-trigger/lib.mjs";
import { clean, line, total } from "../p40-import-rule/print.mjs";
import { runAll } from "./pool.mjs";

const SEEDS = Number(process.argv[2] ?? 6);
const DIRECTED = ["plainEdits", "replacedItemComesBack", "editedAfterwards", "verdictTakenBack", "confirmationWithdrawn", "citedSessionDeleted", "bothBroughtBack", "blockedInTurn"];
const RULES = ["none", "brief", "flag", "flag, silent"];
const COUNTS = [2, 3];
const TRUTHS = ["shown", "own"];
const directed = TRUTHS.flatMap((truth) => RULES.flatMap((rule) => COUNTS.flatMap((count) => DIRECTED.map((name) => ({ kind: "directed", rule, count, name, truth })))));
const random = ["none", "flag"].flatMap((rule) =>
  COUNTS.flatMap((count) =>
    [true, false].flatMap((followed) => Array.from({ length: SEEDS }, (_, index) => ({ kind: "random", rule, count, followed, truth: "shown", seed: index + 1, steps: 16, skew: index % 2 ? -7_200_000 : 0 }))),
  ),
);
const answers = await runAll([...directed, ...random]);
const some = (kind, rule, more = {}) => answers.filter((each) => each.kind === kind && each.rule === rule && Object.entries(more).every(([name, value]) => each[name] === value));
const cells = (rule, name, truth) => some("directed", rule, { name, truth }).map(({ silent }) => silent);

for (const truth of TRUTHS) {
  console.log(`truth: the status ${truth === "shown" ? "shown, as in the last round" : "a person gave"} | cells lost in no list, 2/3 computers`);
  for (const name of DIRECTED) console.log(`  ${name}: ${RULES.map((rule) => `${rule} ${cells(rule, name, truth).join("/")}`).join(" | ")}`);
}
const [limit] = some("directed", "flag", { name: "blockedInTurn", truth: "shown" });
console.log(`  blockedInTurn under the flag: ${limit.first.kind} ${limit.first.at} ${limit.first.column}`);
console.log(`random: ${SEEDS} seeds of 16 steps, half with a clock two hours behind, two sets of operations`);
for (const rule of ["none", "flag"]) for (const count of COUNTS) console.log(`  ${rule} ${count}: ${line(total(some("random", rule, { count })))}`);
console.log("");

const quiet = (own) => clean(total(own)) && total(own).later === 0;
for (const name of DIRECTED.filter((each) => each !== "blockedInTurn")) check(`flag: ${name} loses nothing, and stops`, quiet(some("directed", "flag", { name, truth: "shown" })));
for (const count of COUNTS) check(`flag: random histories of ${count} computers lose nothing, and stop`, quiet(some("random", "flag", { count })));
const own = [...some("directed", "flag"), ...some("random", "flag")];
check(`flag: every stored row is what the formula gives (${own.reduce((n, { compared }) => n + compared, 0)} rows compared)`, own.every(({ compared, unlike }) => compared > 0 && unlike === 0));
console.log("\nnot met by the flag (recorded, not repaired)");
check(`blockedInTurn: the withdrawn confirmation is lost in no list, ${cells("flag", "blockedInTurn", "shown")} cells`, cells("flag", "blockedInTurn", "shown").every((n) => n > 0) && limit.first.column === "last_confirmed_at");
console.log("\nwrong versions (each must be caught), under both truths");
for (const truth of TRUTHS) {
  for (const name of ["replacedItemComesBack", "editedAfterwards", "bothBroughtBack"]) check(`${truth}: no rule, ${name}, ${cells("none", name, truth)} cells`, cells("none", name, truth).every((n) => n > 0));
  check(`${truth}: the rule of the brief before, bothBroughtBack, ${cells("brief", "bothBroughtBack", truth)} cells`, cells("brief", "bothBroughtBack", truth).every((n) => n > 0));
}
for (const name of ["replacedItemComesBack", "bothBroughtBack"]) check(`shown: held rows not counted as told, ${name}, ${cells("flag, silent", name, "shown")} cells`, cells("flag, silent", name, "shown").every((n) => n > 0));
finish();
