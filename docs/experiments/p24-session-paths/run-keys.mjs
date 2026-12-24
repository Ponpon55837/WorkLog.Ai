/* node run-keys.mjs : the path functions of the spec, against vectors, properties and the truth's own functions. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { h48, pathExact, pathKey } from "./projection.mjs";
import { exactOf, hashOf, keyOf } from "./truth.mjs";
import { random } from "./world.mjs";

const NONE = undefined;
// The p20 vectors that need no project root, with the leading `//` of the spec, and the new shapes.
const VECTORS = [
  ["src\\app\\Main.ts", "src/app/Main.ts", "src/app/main.ts"],
  ["./src/a.ts", "src/a.ts"],
  ["././src/a.ts", "src/a.ts"],
  [".\\src\\a.ts", "src/a.ts"],
  [".//a.ts", "a.ts"],
  ["src//lib///a.ts", "src/lib/a.ts"],
  ["\\\\server\\share\\a.ts", "/server/share/a.ts"],
  ["//server/share/a.ts", "/server/share/a.ts"],
  ["\\\\?\\C:\\w\\a.ts", "/?/C:/w/a.ts", "/?/c:/w/a.ts"],
  ["C:\\Work\\A.ts", "C:/Work/A.ts", "c:/work/a.ts"],
  ["C:a.ts", "C:a.ts", "c:a.ts"],
  ["C:\\", "C:", "c:"],
  ["src/lib/", "src/lib"],
  ["/", NONE],
  ["//", NONE],
  ["", NONE],
  ["./", NONE],
  [".", "."],
  ["./.", "."],
  ["..", ".."],
  ["src/../a.ts", "src/../a.ts"],
  ["src/./a.ts", "src/./a.ts"],
  ["/./a.ts", "/./a.ts"],
  ["docs/cafe\u0301.md", "docs/cafe\u0301.md", "docs/caf\u00e9.md"],
  ["J\u030c.ts", "J\u030c.ts", "\u01f0.ts"],
  ["\u0130.ts", "\u0130.ts", "i\u0307.ts"],
  ["\u039f\u03a3/\u039f\u03a3.ts", "\u039f\u03a3/\u039f\u03a3.ts", "\u03bf\u03c2/\u03bf\u03c3.ts"],
  ["a/\ud800.ts", "a/\ufffd.ts"],
  [" a .ts ", " a .ts "],
  ["a\tb\nc\u0001", "a\tb\nc\u0001"],
  ["a\0b", NONE],
  ["src/a.ts#L3", "src/a.ts#L3", "src/a.ts#l3"],
];
for (const [input, exact, key = exact] of VECTORS) {
  assert.equal(pathExact(input), exact, JSON.stringify(input));
  assert.equal(exactOf(input), exact, `truth: ${JSON.stringify(input)}`);
  if (exact !== undefined) assert.equal(pathKey(exact), key, JSON.stringify(input));
}
console.log(`vectors: ${VECTORS.length}`);

const directory = (path) => {
  const at = path.lastIndexOf("/");
  return at < 0 ? "." : at === 0 ? "/" : path.slice(0, at);
};
let checked = 0;
function property(raw) {
  const exact = pathExact(raw);
  assert.equal(exact, exactOf(raw), `exact: ${JSON.stringify(raw)}`);
  checked += 1;
  if (exact === undefined) return;
  const key = pathKey(exact);
  assert.equal(pathExact(exact), exact, `exact idempotent: ${JSON.stringify(raw)}`);
  assert.equal(pathKey(key), key, `key idempotent: ${JSON.stringify(raw)}`);
  assert.equal(pathExact(key), key, `a key is an exact path: ${JSON.stringify(raw)}`);
  assert.equal(directory(key), pathKey(directory(exact)), `directory: ${JSON.stringify(raw)}`);
}
const around = ["", "\u0307", "\u0338", "\u0301", "\u0345", "/", ".", "\u03a3", "I", "\\"];
const digest = createHash("sha256");
for (let cp = 0; cp <= 0x10ffff; cp += 1) {
  const c = String.fromCodePoint(cp);
  if (cp < 0x3000) for (const a of around) for (const p of [`x/${c}${a}/y`, `${a}${c}`, `${c}${a}`]) property(p);
  else property(`D/${c}`);
  digest.update(keyOf(c.toWellFormed()));
}
const next = random(24);
const atoms = [
  "/", "\\", ".", "..", "./", "a", "A", "\u0130", "\u03a3", "e\u0301", " ", ":1", "\ud800", "\udc00", "\u0307", "C:",
  "\0", "\n", "\u0338", "\ufacf", "\u200d", "\uac00", "\u1100\u1161",
];
for (let i = 0; i < 400_000; i += 1) property(Array.from({ length: next(9) }, () => atoms[next(atoms.length)]).join(""));
console.log(`properties: ${checked} paths`);
for (let i = 0; i < 20_000; i += 1) {
  const text = pathExact(Array.from({ length: 1 + next(9) }, () => atoms[next(atoms.length)]).join(""));
  if (text) assert.equal(h48("p", text), hashOf("p", text));
}

for (const unit of ["\u0130", "e\u0301", "a/"]) {
  const long = unit.repeat(1_000_000);
  const started = Date.now();
  const key = pathKey(pathExact(long));
  h48("p", key);
  console.log(`long: ${long.length} units of ${JSON.stringify(unit)} in ${Date.now() - started} ms`);
}
// The key depends on the Unicode data of the running Node.js: the same digest on two builds means the same keys.
console.log(`unicode ${process.versions.unicode}, keys of all code points ${digest.digest("hex").slice(0, 16)}`);
