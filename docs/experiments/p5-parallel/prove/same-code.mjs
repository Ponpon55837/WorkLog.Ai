// same-code.mjs <repository> <commit before> <commit after>: every file of packages/ and apps/ but the benches is the same
// code in both commits. Nothing in the texts is left out: a code file is compared token by token with every literal, any
// other file byte by byte. Only two things may differ, and each is checked instead of skipped: the folder a file is in
// (files pair one to one by name), and how a module path is spelled (it has to name the same file as before).
// EXCEPT names the files that hold paths of storage files as data: there, and nowhere else, such a string may differ, and only
// from the path a file had to the path it has. A row that is not needed is a failure too.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { basename, join, posix } from "node:path";

const [root, before, after] = process.argv.slice(2);
const ts = createRequire(join(root, "package.json"))("typescript");
const SRC = "packages/storage/src/";
/** File before the move -> what its strings that name a storage file start from, and why it holds them. */
const EXCEPT = new Map([
  [`${SRC}query/window-registry.ts`, ["", "each entry names the file that holds its constant"]],
  ["packages/storage/vitest.coverage.config.ts", [SRC, "each coverage floor is listed under its file"]],
]);

const git = (args, input) => execFileSync("git", ["-C", root, ...args], { input, maxBuffer: 2 ** 30 });
/** path -> content of every compared file of a commit. */
function filesOf(commit) {
  const paths = git(["ls-tree", "-r", "-z", "--name-only", commit, "--", "packages", "apps"])
    .toString()
    .split("\0")
    .filter((path) => path && !/^packages\/[^/]+\/bench\//.test(path));
  const output = git(["cat-file", "--batch"], paths.map((path) => `${commit}:${path}\n`).join(""));
  let at = 0;
  return new Map(
    paths.map((path) => {
      const end = output.indexOf(10, at);
      const size = Number(output.toString("utf8", at, end).split(" ")[2]);
      at = end + 2 + size;
      return [path, output.subarray(end + 1, end + 1 + size)];
    }),
  );
}

const allOf = (commit) => new Set(git(["ls-tree", "-r", "-z", "--name-only", commit]).toString().split("\0"));
const [old, now, allOld, allNow] = [filesOf(before), filesOf(after), allOf(before), allOf(after)];
const problems = [];
const moved = new Map([...old.keys()].filter((path) => now.has(path)).map((path) => [path, path]));
const byName = (files, others) =>
  Map.groupBy(
    [...files.keys()].filter((path) => !others.has(path)),
    (p) => basename(p),
  );
const [left, arrived] = [byName(old, now), byName(now, old)];
for (const name of new Set([...left.keys(), ...arrived.keys()])) {
  const [was, is] = [left.get(name) ?? [], arrived.get(name) ?? []];
  if (was.length === 1 && is.length === 1) moved.set(was[0], is[0]);
  else problems.push(`not one file for one: ${was.join(", ") || "nothing"} -> ${is.join(", ") || "nothing"}`);
}
const origin = new Map([...moved].map(([was, is]) => [is, was]));

/** Whether a string is a module path: what an import, a re-export, `import()`, `require()` or `new URL()` names. */
function namesModule(node) {
  const { parent } = node;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent))
    return true;
  if (ts.isLiteralTypeNode(parent)) return ts.isImportTypeNode(parent.parent);
  if ((!ts.isCallExpression(parent) && !ts.isNewExpression(parent)) || parent.arguments?.[0] !== node) return false;
  return parent.expression.kind === ts.SyntaxKind.ImportKeyword || /^(URL|require)$/.test(parent.expression.getText());
}
/** The tokens of a file; `place` answers where a file of this commit was before the move, `data` what EXCEPT says. */
function tokensOf(path, text, files, place, data) {
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true);
  const tokens = [];
  const visit = (node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(tree);
    if (children.length > 0) return children.forEach(visit);
    const token = node.getText(tree);
    if (ts.isStringLiteralLike(node) && /^\.\.?\//.test(node.text) && namesModule(node)) {
      const target = posix.join(posix.dirname(path), node.text);
      const file = [target, target.replace(/\.js$/, ".ts")].find((candidate) => files.has(candidate));
      return tokens.push(file ? `module ${place(file)}` : token);
    }
    if (data && ts.isStringLiteralLike(node) && files.has(data[0] + node.text) && node.text.endsWith(".ts"))
      return tokens.push(`path ${place(data[0] + node.text)}`);
    // Layout alone: the comma after a last element and the bar before a first member of a union.
    if (/^[)\]}>]$/.test(token) && tokens.at(-1) === ",") tokens.pop();
    if (/^[|&]$/.test(token) && node.parent.getChildren(tree)[0] === node) return;
    if (token) tokens.push(token);
  };
  visit(tree);
  const refused = tree.parseDiagnostics.length > 0 ? [`${path} does not parse`] : [];
  return { tokens, refused };
}
const CODE = /\.(?:[cm]?[jt]s|tsx)$/;
const unused = new Set(EXCEPT.keys());
let compared = 0;
for (const [was, is] of moved) {
  const [a, b] = [old.get(was), now.get(is)];
  compared += 1;
  let difference;
  if (!CODE.test(was)) difference = a.equals(b) ? undefined : "its bytes";
  else {
    const one = tokensOf(was, a.toString(), allOld, (file) => file, EXCEPT.get(was));
    const other = tokensOf(is, b.toString(), allNow, (file) => origin.get(file) ?? file, EXCEPT.get(was));
    problems.push(...one.refused, ...other.refused);
    const at = one.tokens.findIndex((token, i) => token !== other.tokens[i]);
    if (at >= 0 || one.tokens.length !== other.tokens.length) {
      const from = Math.max(0, (at < 0 ? one.tokens.length : at) - 2);
      const show = ({ tokens }) =>
        tokens
          .slice(from, from + 6)
          .join(" ")
          .slice(0, 160);
      difference = `${show(one)}  ->  ${show(other)}`;
    }
  }
  if (difference !== undefined) problems.push(`${is}: ${difference}`);
  else if (EXCEPT.has(was) && !a.equals(b) && unused.delete(was))
    console.log(`only paths differ in ${is}: ${EXCEPT.get(was)[1]}`);
}
for (const file of unused)
  if (old.has(file)) problems.push(`${file} is listed as holding paths and none of them changed`);
if (compared === 0) problems.push("no file to compare");
console.log(
  `${compared} files, ${[...moved].filter(([was, is]) => was !== is).length} of them moved, ${problems.length} problems`,
);
for (const problem of problems) console.log(`  ${problem}`);
process.exitCode = problems.length > 0 ? 1 : 0;
