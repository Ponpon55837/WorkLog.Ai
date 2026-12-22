// node docs/experiments/p26-file-history/run-current-product.mjs   (after `pnpm build`)
// The hand-written cases on the file history read as built, each expectation in one of three classes. A difference that
// its case does not declare, or a declared one that is not there, fails the script.
import console from "node:console";
import process from "node:process";
import { normalizePath } from "../../../packages/storage/dist/search-text.js"; // Not exported by the package root.
import { ProductDriver } from "./product-driver.mjs";
import { MAX_ROWS, runCases } from "./run-cases.mjs";
import { pathExact, pathKey } from "./truth.mjs";

const groups = { same: [], new: [], differs: [] };
const undeclared = [];
for (const result of runCases(() => new ProductDriver())) {
  const { entry, fixture, problems, unsupported } = result;
  const expected = entry.expect ?? {};
  const read = entry.expect ? `${expected.mode} ${shorten(expected.path)}` : Object.keys(entry)[0];
  // An answer over K differs from the contract because the row limit is new; it is not a fault of the read.
  const oversize = expected.complete === false;
  const declared = expected.product === "product" || expected.product === "normalization";
  if (problems.length > 0 && !oversize && !declared) undeclared.push({ fixture, read, problem: problems[0] });
  if (problems.length === 0 && declared) undeclared.push({ fixture, read, problem: "declared difference is gone" });
  if (unsupported) groups.new.push(`${fixture}: ${read} (${unsupported})`);
  else if (oversize) groups.new.push(`${fixture}: ${read} (K = ${MAX_ROWS})`);
  else if (problems.length > 0) {
    const walk = problems.find((problem) => problem.kind === "walk") ?? problems[0];
    groups.differs.push(
      `[${expected.product}] ${fixture}: ${read}: ${expected.why}; read ${walk.actual}, contract ${walk.expected}`,
    );
  } else groups.same.push(`${fixture}: ${read}`);
}
console.log(`1. same: ${groups.same.length} reads`);
for (const line of groups.same) console.log(`   ${line}`);
console.log(`2. new in the contract, unsupported now: ${groups.new.length} reads`);
for (const line of groups.new) console.log(`   ${line}`);
console.log("   and on every read above: rename hints, list of spellings, completeness over K");
console.log(`3. differs: ${groups.differs.length} reads`);
for (const line of groups.differs) console.log(`   ${line}`);

console.log("\npath rules, stored path -> normalizePath now | pathKey (project alpha at /work/alpha):");
const contexts = [{ name: "alpha", rootPath: "/work/alpha" }];
for (const [rule, path] of [
  ["line suffix", "src/a.ts:12"],
  ["line anchor", "src/a.ts#L7"],
  ["project name prefix", "alpha/src/a.ts"],
  ["project root prefix", "/work/alpha/src/a.ts"],
  ["NFC", "src/cafe\u0301.ts"],
  ["runs of /", "src//a.ts"],
  ["spaces at the ends", " src/a.ts "],
  ["letter case", "SRC/A.ts"],
  ["dotted capital I", "src/\u0130.ts"],
  ["backslash", "src\\a.ts"],
  ["..", "src/../a.ts"],
]) {
  const now = normalizePath(path, contexts);
  const contract = pathKey(pathExact(path));
  console.log(`   ${now === contract ? "same   " : "differs"} ${rule}: ${show(path)} -> ${show(now)} | ${show(contract)}`);
}
if (undeclared.length > 0) {
  process.exitCode = 1;
  console.error("undeclared:", JSON.stringify(undeclared, null, 1));
}

function shorten(path) {
  return path.length > 60 ? `${path.slice(0, 40)}...(${path.length})` : show(path);
}

function show(text) {
  return JSON.stringify(text).replace(/[^ -~]/g, (char) => `<${char.codePointAt(0).toString(16)}>`);
}
