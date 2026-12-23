// node docs/experiments/exit-nested-write/run-mutants.mjs
// Each mutant is candidate.mjs with one rule broken by one text replacement, and must turn the property that rule
// protects red. The controls must break nothing more than the candidate does.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, URL } from "node:url";
import { execute } from "./driver.mjs";
import { breaches } from "./model.mjs";
import { at, Report } from "./report.mjs";
import { generate, show, shrink } from "./trees.mjs";

const KEPT = `  if (lostTransactions.has(db)) throw lostTransactions.get(db);
  if (!db.isTransaction) throw new Error("The database rolled this transaction back.");`;
const REOPEN = `lostTransactions.set(db, error);
        db.exec("BEGIN");`;
const CAUGHT = `    if (!lostTransactions.has(db)) {
      if (db.isTransaction) {
        db.exec("ROLLBACK TO nested_write");
        db.exec("RELEASE nested_write");
      } else {
        lostTransactions.set(db, error);
        db.exec("BEGIN");
      }
    }`;
/** What the candidate itself breaks: the boundary its comment names, and the second loss (README, the first point). */
const OF_THE_CANDIDATE = ["P2 (lost again) writes", "boundary writes", "boundary error"];
const OF_THE_REPAIR = ["boundary writes", "boundary error"];
/** [name, text as it is, text instead, the property that must turn red | the exact reds of a control] */
const MUTANTS = [
  ["(control) the candidate", KEPT, KEPT, OF_THE_CANDIDATE],
  [
    "(control) the candidate that reopens after every loss, not only the first",
    CAUGHT,
    `    if (!db.isTransaction) {
      if (!lostTransactions.has(db)) lostTransactions.set(db, error);
      db.exec("BEGIN");
    } else if (!lostTransactions.has(db)) {
      db.exec("ROLLBACK TO nested_write");
      db.exec("RELEASE nested_write");
    }`,
    OF_THE_REPAIR,
  ],
  [
    "only a savepoint: whether the transaction is still open is never asked",
    [KEPT, CAUGHT],
    ["", `    if (db.isTransaction) db.exec("ROLLBACK TO nested_write; RELEASE nested_write");`],
    "P2 writes",
  ],
  ["no transaction that can only be rolled back is opened", REOPEN, "lostTransactions.set(db, error);", "P2 writes"],
  [
    "a failed nested write keeps its actions registered",
    "registered.splice(mark)",
    "registered.slice(mark)",
    "P1 actions",
  ],
  [
    "a failed nested write drops its actions without abandoning them",
    "abandon(registered.splice(mark));",
    "registered.splice(mark);",
    "P1 actions",
  ],
  [
    "the actions of a nested write that succeeded are forgotten when the outer one fails",
    `db.exec("RELEASE nested_write");
    return result;`,
    `db.exec("RELEASE nested_write");
    registered.splice(mark).forEach((entry) => registered.push({ committed: entry.committed }));
    return result;`,
    "P1 actions",
  ],
  ["the reason is carried into the next call", "    lostTransactions.delete(db);\n", "", "next call"],
  ["released without going back", `db.exec("ROLLBACK TO nested_write");`, "", "P1 writes"],
  [
    "the last error is thrown, not the first reason",
    "const error = lostTransactions.get(db) ?? thrown;",
    "const error = thrown;",
    "P2 error",
  ],
  [
    "a nested write runs its actions when it returns",
    `db.exec("RELEASE nested_write");
    return result;`,
    `db.exec("RELEASE nested_write");
    registered.splice(mark).forEach(({ committed }) => committed());
    return result;`,
    "P3 actions",
  ],
];

const report = new Report("mutants");
const source = readFileSync(new URL("./candidate.mjs", import.meta.url), "utf8");
const folder = mkdtempSync(join(tmpdir(), "wi-nested-mutants-"));
try {
  for (const [index, [name, was, instead, wanted]] of MUTANTS.entries()) {
    const text = [was].flat().reduce((held, part, at) => {
      if (held.split(part).length !== 2) throw new Error(`candidate.mjs does not hold the text of "${name}" once.`);
      return held.replace(part, () => [instead].flat()[at]);
    }, source);
    const file = join(folder, `mutant-${index}.mjs`);
    writeFileSync(file, text);
    const module = await import(pathToFileURL(file).href);
    const judge = (tree) => breaches(tree, execute(module, tree));
    const broken = new Map();
    for (let seed = 1; seed <= 4000; seed += 1) {
      at(`${name}, seed ${seed}`);
      const tree = generate(seed);
      for (const property of judge(tree)) if (!broken.has(property)) broken.set(property, tree);
    }
    const reds = [...broken.keys()].sort();
    console.log(`\n${name}\n  red: ${reds.join(", ") || "nothing"}`);
    if (typeof wanted === "string" && broken.has(wanted)) {
      console.log(
        show(
          shrink(broken.get(wanted), (tree) => judge(tree).includes(wanted)),
          "    ",
        ),
      );
    }
    const holds = typeof wanted === "string" ? broken.has(wanted) : reds.join() === [...wanted].sort().join();
    report.check(typeof wanted === "string" ? `${name} -> ${wanted}` : name, holds, reds);
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
report.finish();
