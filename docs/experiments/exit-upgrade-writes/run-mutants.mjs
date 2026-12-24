// node docs/experiments/exit-upgrade-writes/run-mutants.mjs
// Each wrong version of the product breaks one rule and must turn the invariant that rule protects red.
import { INVARIANTS, judge } from "./judge.mjs";
import { each, Report } from "./report.mjs";

const [UPGRADED, KIND, FAILED, RETRIED] = INVARIANTS;
/** [the patch, the entries it is run on, the invariant that must turn red (none for the control)] */
const MUTANTS = [
  [undefined, ["mcp", "rest"], undefined],
  ["finished-without-print-replays", ["mcp", "rest"], KIND],
  ["empty-print-replays", ["mcp", "rest"], KIND],
  ["upgrade-fills-print", ["mcp", "rest"], UPGRADED],
  ["failure-is-committed", ["mcp", "rest"], FAILED],
  ["nested-failure-is-kept", ["mcp"], FAILED],
  ["failure-is-remembered", ["mcp", "rest"], RETRIED],
];
const SAMPLE = 46;

const report = new Report("mutants");
const runs = MUTANTS.flatMap(([patch, kinds, must]) => kinds.map((kind) => ({ patch, kind, must, broken: new Map() })));
await each(runs, 3, async ({ patch, kind, broken }) => {
  const failures = patch === undefined || /failure/.test(patch);
  await judge(
    kind,
    SAMPLE,
    (invariant, where, breaches) => {
      if (breaches.length > 0 && !broken.has(invariant)) broken.set(invariant, `${where}: ${breaches[0]}`);
    },
    { patch, failures },
  );
});
for (const { patch, kind, must, broken } of runs) {
  const name = `${patch ?? "(control) no change"} [${kind}]`;
  console.log(`\n${name}`);
  for (const [invariant, example] of broken) console.log(`  red: ${invariant}\n       ${example.slice(0, 220)}`);
  const holds = must ? broken.has(must) : broken.size === 0;
  report.check(name, holds ? [] : [`expected ${must ?? "nothing"} to be red`]);
}
report.finish();
