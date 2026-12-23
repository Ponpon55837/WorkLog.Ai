// node docs/experiments/exit-upgrade-writes/run-invariants.mjs [--samples 31-38]
// Every sample, upgraded by this build, then every write of operations.mjs through the real MCP and REST processes.
import { INVARIANTS, judge } from "./judge.mjs";
import { each, Report } from "./report.mjs";
import { chosenSamples } from "./world.mjs";

const report = new Report("invariants");
const tally = new Map(
  ["mcp", "rest"].flatMap((kind) => INVARIANTS.map((name) => [`${kind}: ${name}`, { breaches: [], judged: 0 }])),
);
let attempts = 0;
await each(
  chosenSamples().flatMap((version) => ["mcp", "rest"].map((kind) => [kind, version])),
  4,
  async ([kind, version]) => {
    attempts += await judge(kind, version, (invariant, where, breaches) => {
      const entry = tally.get(`${kind}: ${invariant}`);
      entry.judged += 1;
      entry.breaches.push(...breaches.map((breach) => `schema ${version}, ${where}: ${breach}`));
    });
  },
);
for (const [name, { breaches, judged }] of tally) report.check(name, breaches, judged);
console.log(`\n${attempts} attempts, each write failed at every row it writes before it was taken`);
report.finish();
