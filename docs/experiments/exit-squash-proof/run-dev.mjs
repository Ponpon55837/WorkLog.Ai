// node run-dev.mjs: question D. A development build may have left a file at any version 47..75. What does the squash do
// with it, for each number the squash could take, with the product's checks as they are?
import console from "node:console";
import { join } from "node:path";
import { buildHard } from "./hard.mjs";
import { differences } from "./normal.mjs";
import { RELEASED, squashOf, STEPWISE, upTo } from "./product.mjs";
import { check, copyDatabase, finish, folder, withDatabase } from "./report.mjs";
import { upgrade } from "./upgrade.mjs";

const LAST = 75;
const place = folder();
const at = (name) => join(place, name);

/**
 * The rule this folder proposes: only what the ledger says after the released schema counts. `rows` are its rows as
 * { version, name }, `squash` the one row a squashed upgrade writes, `stepwise` the rows of the whole development branch.
 */
export function verdict(rows, squash, stepwise) {
  const key = (list) => list.map(({ version, name }) => `${version} ${name}`).sort().join("\n");
  const after = rows.filter(({ version }) => version > RELEASED && version <= squash.version);
  if (after.length === 0) return "upgrade";
  return key(after) === key([squash]) || key(after) === key(stepwise) ? "current" : "refuse";
}

const ledgerOf = (path) =>
  withDatabase(path, (db) => db.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all());
const lastOf = (path) => ledgerOf(path).at(-1).version;

buildHard(at("start"), 3, { sessions: 40 });
const finished = copyDatabase(at("start"), at("finished"));
await upgrade(STEPWISE, finished);
const stepwise = ledgerOf(finished).filter(({ version }) => version > RELEASED);

/** Opens a copy of the file; "opened" is told apart by whether what it left is the finished schema. */
async function open(variant, path) {
  const tried = copyDatabase(path, at("tried"));
  let outcome;
  try {
    await upgrade(variant, tried);
    const { found } = withDatabase(finished, (right) => withDatabase(tried, (db) => differences(right, db)));
    const { found: moved } = withDatabase(path, (before) => withDatabase(tried, (db) => differences(before, db)));
    const objects = found.filter((line) => /^(object|columns)/.test(line)).length;
    outcome = objects > 0 ? `opens with ${moved.length === 0 ? "nothing changed and" : ""} a wrong schema` : "opens, right schema";
  } catch (error) {
    const { found } = withDatabase(path, (before) => withDatabase(tried, (db) => differences(before, db)));
    const same = found.length === 0 && ledgerOf(tried).length === ledgerOf(path).length;
    outcome = `${error.code}${error.cause ? ` (${error.cause.message.replace(/idx_\w+|: \w+/, "…")})` : ""}, file ${same ? "unchanged" : "CHANGED"}`;
  }
  return outcome;
}

const table = new Map([47, 75, 76].map((number) => [number, new Map()]));
const wrong = [];
for (let version = RELEASED; version <= LAST; version += 1) {
  const path = copyDatabase(at("start"), at(`dev-${version}`));
  if (version > RELEASED) await upgrade(upTo(version), path);
  if (lastOf(path) !== version) wrong.push(`the development file for ${version} is at ${lastOf(path)}`);
  for (const [number, outcomes] of table) {
    const outcome = await open(squashOf(number), path);
    outcomes.set(outcome, [...(outcomes.get(outcome) ?? []), version]);
  }
  const said = verdict(ledgerOf(path), { version: LAST, name: "release-1.8.0" }, stepwise);
  const expected = version === RELEASED ? "upgrade" : version === LAST ? "current" : "refuse";
  if (said !== expected) wrong.push(`the proposed rule says ${said} at ${version}`);
}
const ranges = (list) =>
  list
    .reduce((made, version) => (made.at(-1)?.[1] === version - 1 ? (made.at(-1)[1] = version) : made.push([version, version]), made), [])
    .map(([from, to]) => (from === to ? from : `${from}–${to}`))
    .join(", ");
for (const [number, outcomes] of table) {
  console.log(`the squash is number ${number}; development files at`);
  for (const [outcome, versions] of outcomes) console.log(`       ${ranges(versions)}: ${outcome}`);
}

const squashedFile = copyDatabase(at("start"), at("squashed"));
await upgrade(squashOf(), squashedFile);
console.log("a file the squash (75) finished, opened by");
for (const [name, variant] of [["1.7.36 (46)", upTo(46)], ["a development build at 60", upTo(60)], ["the last development build (75)", STEPWISE]])
  console.log(`       ${name}: ${await open(variant, squashedFile)}`);

const squash = { version: LAST, name: "release-1.8.0" };
if (verdict(ledgerOf(squashedFile), squash, stepwise) !== "current") wrong.push("the proposed rule does not know the squash's own file");
// Wrong rules must go red over the same files: numbers alone, and "any later row is fine".
const numbersOnly = (rows) => (rows.some(({ version }) => version === LAST) ? "current" : "upgrade");
if (numbersOnly(ledgerOf(at("dev-60"))) === "refuse") wrong.push("the rule of numbers alone was expected to miss 60");
const foreign = [...ledgerOf(at("start")), { version: LAST, name: "somebody-else" }];
if (verdict(foreign, squash, stepwise) !== "refuse") wrong.push("another build's 75 is not refused");
if (numbersOnly(foreign) !== "current") wrong.push("the rule of numbers alone was expected to accept another build's 75");
check("D: the proposed rule upgrades 46, keeps 75, refuses 47–74 and strangers", wrong, "32 files");

finish();
