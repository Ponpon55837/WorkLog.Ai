// node docs/experiments/exit-nested-write/run-trees.mjs [--candidate <storage dist> | --embedded] [--seed N] [--count N]
// Random trees of nested writes through runImmediateTransaction, judged by the model. A red property prints the
// smallest tree the shrinker finds.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execute, FAILURES, openWorld } from "./driver.mjs";
import { breaches, classOf, expected, LOSES, PROPERTIES } from "./model.mjs";
import { at, FLAGS, fromDist, Report } from "./report.mjs";
import { generate, show, shrink } from "./trees.mjs";

const report = new Report("trees");
const product = FLAGS.embedded ? await import("./candidate.mjs") : await fromDist("sqlite-transaction.js");
const first = Number(FLAGS.seed ?? 1);
const count = Number(FLAGS.count ?? 20000);

for (const [kind, fail] of Object.entries(FAILURES)) {
  const db = openWorld();
  db.exec("BEGIN; SAVEPOINT nested");
  try {
    fail(db);
    throw new Error(`"${kind}" did not fail.`);
  } catch (error) {
    if (/did not fail/.test(error.message)) throw error;
  }
  report.check(
    `engine: ${kind} ${LOSES[kind] ? "rolls the transaction back" : "keeps it"}`,
    db.isTransaction !== LOSES[kind],
  );
  db.close();
}

const found = new Map();
const asked = {};
const judge = (tree, file) => breaches(tree, execute(product, tree, file));
const folder = mkdtempSync(join(tmpdir(), "wi-nested-write-"));
try {
  for (let seed = first; seed < first + count; seed += 1) {
    at(`seed ${seed}`);
    const tree = generate(seed);
    const kind = classOf(expected(tree));
    asked[kind] = (asked[kind] ?? 0) + 1;
    // One tree in forty runs on a WAL file instead of in memory.
    const file = seed % 40 === 0 ? join(folder, `${seed}.db`) : undefined;
    for (const name of judge(tree, file)) {
      const known = found.get(name) ?? { times: 0, tree };
      found.set(name, { times: known.times + 1, tree: known.tree });
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
console.log(`\n${count} trees from seed ${first}: ${JSON.stringify(asked)}\n`);
for (const name of Object.keys(PROPERTIES)) {
  const broken = found.get(name);
  let detail;
  if (broken) {
    at(`shrinking ${name}`);
    const tree = shrink(broken.tree, (smaller) => judge(smaller).includes(name));
    const [truth, seen] = [expected(tree), execute(product, tree)];
    const say = ({ rows, error, trace }) => JSON.stringify({ rows, error, trace });
    detail = `  ${broken.times} trees, the smallest:\n${show(tree, "    ")}\n    expected ${say(truth)}\n    seen     ${say(seen)}`;
  }
  report.check(name, !broken, detail);
}
report.finish();
