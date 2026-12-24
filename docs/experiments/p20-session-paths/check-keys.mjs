/* Vectors, the two properties, the platform rule, and a case-by-case comparison with the baseline normalisers. */
import { URL } from "node:url";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizePath, projectRelativePath } from "../../../packages/storage/dist/search-text.js";
import { directoryKey, pathExact, pathKey } from "./path-key.mjs";

const vectors = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8"));
for (const v of vectors) {
  const got = {
    exact: pathExact(v.input, v.root),
    key: pathKey(v.input, v.root),
    directory: directoryKey(pathKey(v.input, v.root)),
  };
  assert.deepEqual(got, { exact: v.exact, key: v.key, directory: v.directory }, JSON.stringify(v.input));
}
console.log(`vectors: ${vectors.length} pass`);

let checked = 0;
const property = (p) => {
  const key = pathKey(p);
  assert.equal(pathKey(key), key, `idempotent: ${JSON.stringify(p)}`);
  assert.equal(pathExact(pathExact(p)), pathExact(p), `exact idempotent: ${JSON.stringify(p)}`);
  assert.equal(directoryKey(key), pathKey(directoryKey(pathExact(p))), `directory: ${JSON.stringify(p)}`);
  checked += 1;
};
// Every code point, alone and next to the characters that compose, fold by context or separate.
const around = ["", "\u0307", "\u0338", "\u0301", "/", ".", "\u03a3", "I", "\\"];
for (let cp = 0; cp <= 0x10ffff; cp += 1) {
  const c = String.fromCodePoint(cp);
  if (cp < 0x3000) for (const a of around) for (const p of [`x/${c}${a}/y`, `${a}${c}`, `${c}${a}`]) property(p);
  else property(`D/${c}`);
}
const atoms = ["/", "\\", ".", "..", "./", "a", "A", "\u0130", "\u03a3", "e\u0301", " ", ":1", "\ud800", "\u0307"];
let state = 1;
const next = (n) => (state = (Math.imul(state, 48271) >>> 0) % 2147483647) % n;
for (let i = 0; i < 100_000; i += 1) property(Array.from({ length: next(8) }, () => atoms[next(atoms.length)]).join(""));
console.log(`properties: ${checked} paths pass`);

const source = readFileSync(new URL("./path-key.mjs", import.meta.url), "utf8");
assert.doesNotMatch(source, /process\.|path\.sep|node:path/);
console.log("source: no process.platform, path.sep or node:path");

const root = "/work/proj";
const contexts = [{ name: "proj", rootPath: root }];
console.log("\nbaseline comparison (input | pathKey | normalizePath | projectRelativePath)");
let differing = 0;
for (const v of vectors) {
  const used = v.root ?? root;
  const ctx = [{ name: "proj", rootPath: used }];
  const mine = pathKey(v.input, used);
  const base = normalizePath(v.input, v.root ? ctx : contexts);
  const relative = projectRelativePath(v.input, v.root ? ctx : contexts);
  const relativeDiffers = relative !== pathExact(v.input, used);
  if (mine !== base || relativeDiffers) {
    differing += 1;
    console.log(`${JSON.stringify(v.input)} | ${JSON.stringify(mine)} | ${JSON.stringify(base)} | ${JSON.stringify(relative)}`);
  }
}
console.log(`${differing} of ${vectors.length} differ`);
