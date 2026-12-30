// inverse.mjs <root> <base commit>: a reader card that only swaps columns for the functions that publish them. Putting
// the columns back into each changed file must give the old file, statement by statement (imports and comments aside).
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const [root, base] = process.argv.slice(2);
const ts = createRequire(join(root, "package.json"))("typescript");
const source = "packages/storage/src";
const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 2 ** 26 });

const column = new Map();
for (const file of readdirSync(join(root, source), { recursive: true, encoding: "utf8" }))
  if (file.endsWith("-columns.ts"))
    for (const [, name, field] of readFileSync(join(root, source, file), "utf8").matchAll(
      /export const (\w+) = \(alias: string\): string => `\$\{alias\}\.(\w+)`;/g,
    ))
      column.set(name, field);

const printer = ts.createPrinter({ removeComments: true });
const statements = (text) => {
  const tree = ts.createSourceFile("file.ts", text, ts.ScriptTarget.Latest, true);
  return tree.statements
    .filter((node) => !ts.isImportDeclaration(node))
    .map((node) => printer.printNode(ts.EmitHint.Unspecified, node, tree));
};
let different = 0;
const changed = git("diff", "--name-only", "--diff-filter=M", base, "--", source).split("\n").filter(Boolean);
for (const file of changed) {
  const now = readFileSync(join(root, file), "utf8").replace(/\$\{(\w+)\("(\w+)"\)\}/g, (hole, name, alias) =>
    column.has(name) ? `${alias}.${column.get(name)}` : hole,
  );
  const [before, after] = [statements(git("show", `${base}:${file}`)), statements(now)];
  const at = [...Array(Math.max(before.length, after.length)).keys()].filter((i) => before[i] !== after[i]);
  console.log(file, at.length ? `DIFFERENT statements ${at.join(" ")}` : "same as before");
  different += at.length;
}
if (changed.length === 0) console.log("no changed file");
process.exitCode = different || changed.length === 0 ? 1 : 0;
