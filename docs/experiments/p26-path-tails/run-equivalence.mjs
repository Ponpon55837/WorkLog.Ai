// node docs/experiments/p26-path-tails/run-equivalence.mjs [--full | --tier=M --count=2000 --shard=0/4 --seed=1 --compare-left-over]
import { performance } from "node:perf_hooks";
import console from "node:console";
import process from "node:process";
import { flag, has } from "./flags.mjs";
import { rmSync } from "node:fs";
import { compare, openWithTails, randomQueries } from "./equivalence.mjs";
import { settings } from "./tails.mjs";
import { loadFacts } from "./truth.mjs";

const counts = has("full") ? { W: 2000, S: 2000, M: 2000 } : { W: 2000, S: 300, M: 40 };
const [shard, shards] = (flag("shard") ?? "0/1").split("/").map(Number);
// Recency is a function of the clock; both rankings of a query must see the same one.
Date.now = () => Date.parse("2026-12-01T12:00:00.000Z");

settings.compareLeftOver = has("compare-left-over");

let failed = false;
for (const tier of flag("tier") ? [flag("tier")] : ["W", "S", "M"]) {
  const started = performance.now();
  const { db, copy } = await openWithTails(tier, console.log);
  const facts = loadFacts(db);
  const queries = randomQueries(facts, Number(flag("count") ?? counts[tier]), Number(flag("seed") ?? 1)).filter(
    (_, index) => index % shards === shard,
  );
  const { count, reasons, wrong } = compare(db, queries, facts);
  console.log(`${tier}: ${facts.rows.length} rows, ${facts.byPath.size} paths; ${JSON.stringify(count)}`);
  for (const [reason, indexes] of reasons) console.log(`  ${reason}: ${indexes.length} [${indexes.join(", ")}]`);
  for (const { query, what } of wrong.slice(0, 5))
    console.log(`  WRONG ${what}: ${JSON.stringify(query).slice(0, 400)}`);
  console.log(`  wrong: ${wrong.length}; time ${((performance.now() - started) / 1000).toFixed(1)} s`);
  failed ||= wrong.length > 0;
  db.close();
  rmSync(copy);
}
process.exitCode = failed ? 1 : 0;
