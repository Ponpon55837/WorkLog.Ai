// same-code.mjs <before> <after>: every file two trees have of the product is the same code in both. A tree is a folder, or
// `<repository>@<commit>`. Run it from a checkout that is installed. `compare` takes the two trees and answers the differences.
// Nothing in the texts is left out: a code file is compared token by token with every literal as it is written, any other
// file byte by byte. Two things may differ, and each is checked instead of skipped: the folder a file is in (files pair one
// to one by name), and how a path is spelled where a module, a package.json, a build setting or a .sql or .json file names
// one (it has to name the same file as before, in the same place).
// EXCEPT names the code files that hold paths as data; a row that is not needed is a failure too.
// SKIP is not the product: what uses it by path is repaired by the move and shown by its own run.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, posix, relative, resolve } from "node:path";

const ts = createRequire(join(process.cwd(), "package.json"))("typescript");
const SRC = "packages/storage/src/";
const SKIP = /^(docs|scripts|tests|tools)\/|^packages\/[^/]+\/bench\//;
const CODE = /\.(?:[cm]?[jt]s|tsx)$/;
/** File before the move -> the folder its paths start from, and why it holds them. */
const EXCEPT = new Map([
  [`${SRC}query/window-registry.ts`, [".", "each entry names the file that holds its constant"]],
  ["packages/storage/vitest.coverage.config.ts", [SRC, "each coverage floor is listed under its file"]],
  ["eslint.config.js", [".", "rules that hold for some files only"]],
]);
/** Lists that are kept sorted by path, so a path that changes also changes its row. */
const SORTED = new Set(["knip-baseline.json"]);

/** The files of a tree: `all` their paths, `texts` path -> content of those that are compared. */
export function treeOf(name) {
  const [, repository, commit] = /^(.*)@([^@/\\]+)$/.exec(name) ?? [];
  if (!commit) {
    const root = resolve(name);
    const all = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
      .filter((path) => !/(^|\/)(node_modules|dist|\.git)(\/|$)/.test(path));
    const texts = all.filter((path) => !SKIP.test(path)).map((path) => [path, readFileSync(join(root, path))]);
    return { all: new Set(all), texts: new Map(texts) };
  }
  const git = (args, input) => execFileSync("git", ["-C", repository, ...args], { input, maxBuffer: 2 ** 30 });
  const all = git(["ls-tree", "-r", "-z", "--name-only", commit]).toString().split("\0").filter(Boolean);
  const paths = all.filter((path) => !SKIP.test(path));
  const output = git(["cat-file", "--batch"], paths.map((path) => `${commit}:${path}\n`).join(""));
  let at = 0;
  const texts = paths.map((path) => {
    const end = output.indexOf(10, at);
    const size = Number(output.toString("utf8", at, end).split(" ")[2]);
    at = end + 2 + size;
    return [path, output.subarray(end + 1, end + 1 + size)];
  });
  return { all: new Set(all), texts: new Map(texts) };
}

/** The file a path names from a folder, a built file by its source; undefined when it names none. */
function fileAt(folder, path, files) {
  const target = posix.join(folder, path);
  const source = target.replace(/(^|\/)dist\//, "$1src/");
  return [target, source, ...[target, source].map((one) => one.replace(/(\.d\.ts|\.js)$/, ".ts"))].find((one) =>
    files.has(one),
  );
}
/** Whether a string is a module path: what an import, a re-export, `import()`, `require()` or `new URL()` names. */
function namesModule(node) {
  const { parent } = node;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent))
    return true;
  if (ts.isLiteralTypeNode(parent)) return ts.isImportTypeNode(parent.parent);
  if ((!ts.isCallExpression(parent) && !ts.isNewExpression(parent)) || parent.arguments?.[0] !== node) return false;
  return parent.expression.kind === ts.SyntaxKind.ImportKeyword || /^(URL|require)$/.test(parent.expression.getText());
}
/** The tokens of a code file; `place` answers where a file was before the move, `data` the folder of EXCEPT. */
function tokensOf(path, text, { all }, place, data) {
  const tree = ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true);
  const tokens = [];
  const visit = (node) => {
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(tree);
    if (children.length > 0) return children.forEach(visit);
    const token = node.getText(tree);
    if (ts.isStringLiteralLike(node)) {
      const module = /^\.\.?\//.test(node.text) && namesModule(node);
      const folder = module ? posix.dirname(path) : data;
      const file = folder && fileAt(folder, node.text, all);
      if (file) return tokens.push(`${module ? "module" : "path"} ${place(file)}`);
    }
    // Layout alone: the comma after a last element and the bar before a first member of a union.
    if (/^[)\]}>]$/.test(token) && tokens.at(-1) === ",") tokens.pop();
    if (/^[|&]$/.test(token) && node.parent.getChildren(tree)[0] === node) return;
    if (token) tokens.push(token);
  };
  visit(tree);
  if (tree.parseDiagnostics.length > 0) tokens.push(`does not parse: ${path}`);
  return tokens;
}
/** Any other file, cut at the paths in it that name a file: from its own folder, or from the root. */
function partsOf(path, text, { all }, place) {
  const parts = text.toString("latin1").split(/([\w@./-]+\.(?:d\.ts|[cm]?[jt]sx?|json|sql)\b)/);
  const known = parts.map((part, i) => {
    const file = i % 2 && (fileAt(posix.dirname(path), part, all) ?? fileAt(".", part, all));
    return file ? `path ${place(file)}` : part;
  });
  return SORTED.has(path) ? known.join("").split(/,?\n/).sort() : known;
}

/** Every difference between two trees, a line each, with what was compared. */
export function compare(old, now) {
  const problems = [];
  const moved = new Map([...old.texts.keys()].filter((path) => now.texts.has(path)).map((path) => [path, path]));
  const byName = (tree, other) =>
    Map.groupBy(
      [...tree.texts.keys()].filter((path) => !other.texts.has(path)),
      (path) => basename(path),
    );
  const [left, arrived] = [byName(old, now), byName(now, old)];
  for (const name of new Set([...left.keys(), ...arrived.keys()])) {
    const [was, is] = [left.get(name) ?? [], arrived.get(name) ?? []];
    if (was.length === 1 && is.length === 1) moved.set(was[0], is[0]);
    else problems.push(`not one file for one: ${was.join(", ") || "nothing"} -> ${is.join(", ") || "nothing"}`);
  }
  const origin = new Map([...moved].map(([was, is]) => [is, was]));
  const notes = [];
  const unused = new Set([...EXCEPT.keys()].filter((file) => old.texts.has(file)));
  for (const [was, is] of moved) {
    const [a, b] = [old.texts.get(was), now.texts.get(is)];
    const code = CODE.test(was);
    const folder = EXCEPT.get(was)?.[0];
    const [one, other] = code
      ? [
          tokensOf(was, a.toString(), old, (file) => file, folder),
          tokensOf(is, b.toString(), now, (file) => origin.get(file) ?? file, folder),
        ]
      : [partsOf(was, a, old, (file) => file), partsOf(is, b, now, (file) => origin.get(file) ?? file)];
    if (was !== is && code) {
      const own = [...new Set(b.toString().match(/\bimport\s*\.\s*meta\b|\b__(?:dirname|filename)\b/g))];
      if (own.length > 0) problems.push(`${is}: a moved file knows its own place: ${own.join(", ")}`);
    }
    for (const token of other.filter((token) => code && token.startsWith("does not parse"))) problems.push(token);
    const at = Array.from({ length: Math.max(one.length, other.length) }).findIndex((_, i) => one[i] !== other[i]);
    if (at >= 0) {
      const show = (list) =>
        list
          .slice(Math.max(0, at - 2), at + 4)
          .join(" ")
          .slice(0, 160);
      problems.push(`${is}: ${show(one)}  ->  ${show(other)}`);
    } else if (!a.equals(b) && unused.delete(was)) notes.push(`only paths differ in ${is}: ${EXCEPT.get(was)[1]}`);
    else if (!a.equals(b) && !code) notes.push(`only paths differ in ${is}`);
  }
  for (const file of unused) problems.push(`${file} is listed as holding paths and none of them changed`);
  if (![...moved.keys()].some((path) => CODE.test(path))) problems.push("no code to compare");
  return { files: moved.size, moved: [...moved].filter(([was, is]) => was !== is).length, notes, problems };
}

if (import.meta.main) {
  const { files, moved, notes, problems } = compare(...process.argv.slice(2, 4).map(treeOf));
  for (const note of notes) console.log(note);
  console.log(`${files} files, ${moved} of them moved, ${problems.length} problems`);
  for (const problem of problems) console.log(`  ${problem}`);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
