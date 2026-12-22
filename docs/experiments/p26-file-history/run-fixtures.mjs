// node docs/experiments/p26-file-history/run-fixtures.mjs
// Path vectors, the hand-written cases on the reference model, the hint budget, and what the contract leaves open.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { FIXTURES } from "./fixtures.mjs";
import { ReferenceModel } from "./reference-model.mjs";
import { runCases } from "./run-cases.mjs";
import { pathExact, pathKey, rowsOf } from "./truth.mjs";

const EXACT_VECTORS = [
  ["src\\Lamp.ts", "src/Lamp.ts"],
  ["./src/a.ts", "src/a.ts"],
  ["src//x///a.ts", "src/x/a.ts"],
  ["src/a/", "src/a"],
  ["src/../a.ts", "src/../a.ts"],
  ["src/a.ts:12", "src/a.ts:12"],
  ["src/cafe\u0301.ts", "src/cafe\u0301.ts"],
];
const KEY_VECTORS = [
  ["src/CAFE\u0301.ts", "src/caf\u00e9.ts"],
  ["src/\u0130.ts", "src/i\u0307.ts"],
  ["src/I.ts", "src/i.ts"],
  ["src/\u0131.ts", "src/\u0131.ts"],
  ["src/STRASSE.ts", "src/strasse.ts"],
  ["src/\u00df.ts", "src/\u00df.ts"],
];

for (const [stored, expected] of EXACT_VECTORS) assert.equal(pathExact(stored), expected);
for (const [exact, expected] of KEY_VECTORS) assert.equal(pathKey(exact), expected);
console.log(`path vectors: ${EXACT_VECTORS.length + KEY_VECTORS.length} pass`);

const results = runCases(() => new ReferenceModel());
const failed = results.filter((result) => result.problems.length > 0);
for (const { fixture, entry, problems } of failed) console.error("FAIL", fixture, JSON.stringify(entry), problems[0]);
console.log(`cases: ${FIXTURES.length}, expectations: ${results.length}, failed: ${failed.length}`);
if (failed.length > 0) process.exitCode = 1;

const long = `src/${"deep-".repeat(180)}.ts`;
const tight = new ReferenceModel({ hintChars: 600 });
tight.apply({ op: "project", project: "alpha" });
tight.apply({ op: "finalize", project: "alpha", id: "s1", at: "2026-01-01T12:00:00.000Z" });
tight.apply({ op: "rename", id: "s1", from: long, to: "src/short.ts" });
const [page] = tight.read({ project: "alpha", paths: ["src/short.ts"], mode: "key", pageSize: 7 }).files;
assert.deepEqual(page.items[0].hint, { omitted: true });
assert.equal(page.totals.sessions, 1);
console.log("hint budget: a hint that does not fit is reported as omitted, and the member stays");

console.log("\ncontract gaps (reported, not decided here):");
const caron = "J\u030c.ts";
console.log(`- pathKey is not idempotent: key(J+U+030C)=${JSON.stringify(escape(pathKey(caron)))}`);
console.log(`  key(key(J+U+030C))=${JSON.stringify(escape(pathKey(pathKey(caron))))}`);
console.log(`- pathExact is not idempotent: "././a.ts" -> "${pathExact("././a.ts")}" -> "${pathExact("./a.ts")}"`);
console.log(`- ".//a.ts" -> "${pathExact(".//a.ts")}", which looks absolute`);
const both = { filesJson: "[]", changesJson: JSON.stringify([edge("a", "b"), edge("x", "a")]) };
console.log(`- a->b with x->a gives one row "a" two directions: ${[...rowsOf(both).get("a")].join(", ")}`);
const search = searchKeys();
console.log(`- searched ${search.inputs} strings: ${search.open} change under a second pathKey;`);
console.log(`  with a second NFC after toLowerCase: ${search.closed}`);

function edge(from, to) {
  return { path: to, previousPath: from, status: "renamed" };
}

function escape(text) {
  return [...text].map((char) => (char < "\u007f" ? char : `<${char.codePointAt(0).toString(16)}>`)).join("");
}

/** Every code point, and every letter that lowercasing changes followed by every nonspacing mark. */
function searchKeys() {
  const closedKey = (text) => pathKey(text).normalize("NFC");
  const marks = [];
  const letters = [];
  const counts = { inputs: 0, open: 0, closed: 0 };
  const visit = (text) => {
    counts.inputs += 1;
    const once = pathKey(text);
    if (pathKey(once) !== once) counts.open += 1;
    if (closedKey(closedKey(text)) !== closedKey(text)) counts.closed += 1;
  };
  for (let code = 0; code < 0x110000; code += 1) {
    if (code >= 0xd800 && code < 0xe000) continue;
    const char = String.fromCodePoint(code);
    visit(char);
    if (/\p{Mn}/u.test(char)) marks.push(char);
    if (/\p{Changes_When_Lowercased}/u.test(char)) letters.push(char);
  }
  for (const letter of letters) for (const mark of marks) visit(letter + mark);
  return counts;
}
