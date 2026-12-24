// node docs/experiments/p26-path-tails/run-mutants.mjs [--only=write | --only=read]
// Each wrong version must turn its check red; the right version of the same check must stay green.
import console from "node:console";
import process from "node:process";
import { flag } from "./flags.mjs";
import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { compare, openWithTails, randomQueries } from "./equivalence.mjs";
import { limitProblems } from "./limit.mjs";
import { runSequence } from "./maintenance.mjs";
import { attach, settings } from "./tails.mjs";
import { loadFacts } from "./truth.mjs";

const only = flag("only");
Date.now = () => Date.parse("2026-12-01T12:00:00.000Z");
attach();
let failed = false;

/** Runs a check as it is and with one thing broken. */
function broken(name, check, { leak, mutant }) {
  const green = check();
  if (leak) settings.leaks.add(leak);
  settings.mutant = mutant ?? "";
  const red = check();
  settings.leaks.clear();
  settings.mutant = "";
  const caught = green === undefined && red !== undefined;
  failed ||= !caught;
  console.log(
    `${caught ? "RED as wanted" : "NOT CAUGHT"} | ${name} | ${red}${green ? ` | the right version is red too: ${green}` : ""}`,
  );
}

const sequences = (operations) => () => {
  for (let seed = 1; seed <= 6; seed += 1) {
    const { failure } = runSequence({ seed, steps: 30, mode: "code", operations });
    if (failure) return failure;
  }
  return undefined;
};

function writes() {
  const files = ["finalize", "files"];
  broken("leak: removeDirtyDocuments, search-repository.ts:1653", sequences(files), { leak: "dirty" });
  broken("leak: removeDocument, search-repository.ts:1614", sequences(["finalize", "delete project"]), {
    leak: "document",
  });
  broken("leak: rebuildIndex, search-repository.ts:447", sequences([...files, "rename project", "rebuild index"]), {
    leak: "rebuild",
  });
  broken("leak: redactDatabase, database-redaction.ts:990", sequences(["finalize", "redact"]), { leak: "redaction" });
  broken("write: the last cut is not stored", sequences(["finalize"]), { mutant: "drop-last-cut" });
  broken("write: a path is dropped while another row has it", sequences(files), { mutant: "drop-while-used" });
}

async function reads() {
  const { db, copy } = await openWithTails("W", console.log);
  const facts = loadFacts(db);
  const queries = randomQueries(facts, 150, 7);
  const check = () => {
    const { wrong } = compare(db, queries, facts);
    if (wrong.length === 0) return undefined;
    return `${wrong.length} of ${queries.length} queries, e.g. query ${wrong[0].query.index}: ${wrong[0].what}`;
  };
  for (const mutant of ["no-stored-longer", "no-query-longer", "range-end", "first-class-wins", "silent-unindexable"])
    broken(`read: ${mutant}`, check, { mutant });
  db.close();
  rmSync(copy);
  const limits = () => limitProblems(new DatabaseSync(":memory:"))[0];
  for (const mutant of ["silent-limit", "limit-any-order"]) broken(`limit: ${mutant}`, limits, { mutant });
}

if (only !== "read") writes();
if (only !== "write") await reads();
process.exitCode = failed ? 1 : 0;
