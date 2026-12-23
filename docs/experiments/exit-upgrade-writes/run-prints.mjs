// node docs/experiments/exit-upgrade-writes/run-prints.mjs
// Only the last step of the upgrade: a file that stopped at the schema just before prints gets the print column, then
// every write of operations.mjs reaches its rows through the real MCP and REST processes. The finalizes under a stored
// key are shown one by one, with the revision of the data before and after and what else changed in the whole file.
import { INVARIANTS, judge } from "./judge.mjs";
import { operationsOf } from "./operations.mjs";
import { Report } from "./report.mjs";
import {
  BEFORE_PRINTS,
  delta,
  LATEST,
  NEW,
  Observer,
  openMcp,
  openRest,
  prepareBeforePrints,
  PRINTS,
  SAMPLE_VERSIONS,
  snapshot,
} from "./world.mjs";

const report = new Report("prints");
const revisionOf = (rows) => [...rows.get("change_revisions").values()][0].data_revision;

async function finalizes(kind) {
  const world = await prepareBeforePrints();
  const entry = await (kind === "mcp" ? openMcp : openRest)(NEW, world);
  const observer = new Observer(world.file);
  let before = snapshot(world.file);
  const lines = [];
  for (const { name, expected, send } of operationsOf(kind, world)) {
    if (!name.startsWith("finalize:")) break;
    observer.mark();
    const { value } = await send(entry);
    const committed = observer.committed();
    const after = snapshot(world.file);
    const [from, to] = [revisionOf(before), revisionOf(after)];
    const changed = delta(before, after).length;
    const said = `${value.outcome}${value.duplicate === undefined ? "" : `, duplicate: ${value.duplicate}`}`;
    const still = !committed && changed === 0 && from === to;
    lines.push({
      line: `${kind} ${name.slice(10)} → ${said}; data_revision ${from} → ${to}; ${changed} rows changed`,
      holds: expected === "write" ? to > from && changed > 0 : still,
    });
    before = after;
  }
  observer.close();
  await entry.close();
  return lines;
}

const tally = new Map();
const [mcp, rest] = await Promise.all([
  ...["mcp", "rest"].map(finalizes),
  ...["mcp", "rest"].map((kind) =>
    judge(
      kind,
      SAMPLE_VERSIONS.at(-1),
      (invariant, where, breaches) => {
        const entry = tally.get(`${kind}: ${invariant}`) ?? { breaches: [], judged: 0 };
        entry.judged += 1;
        entry.breaches.push(...breaches.map((breach) => `${where}: ${breach}`));
        tally.set(`${kind}: ${invariant}`, entry);
      },
      { prepare: prepareBeforePrints },
    ),
  ),
]);
console.log(`from schema ${BEFORE_PRINTS} (no print column) to ${LATEST}; the print came with ${PRINTS}\n`);
const lines = [...mcp, ...rest];
for (const { line } of lines) console.log(`  ${line}`);
console.log("");
report.check(
  "a replay and a refusal move neither the revision nor any row; a write moves both",
  lines.filter(({ holds }) => !holds).map(({ line }) => line),
  lines.length,
);
for (const kind of ["mcp", "rest"])
  for (const name of INVARIANTS) {
    const { breaches, judged } = tally.get(`${kind}: ${name}`) ?? { breaches: [], judged: 0 };
    report.check(`${kind}: ${name}`, breaches, judged);
  }
report.finish();
