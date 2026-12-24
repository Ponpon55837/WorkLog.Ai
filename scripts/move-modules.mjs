#!/usr/bin/env node
/**
 * Moves flat source files of one package into folders and rewrites every reference to them (#659, phase 5).
 *
 *   node scripts/move-modules.mjs apply  --table <file> [--root <repo>] [--src <dir>]
 *   node scripts/move-modules.mjs verify --base <git ref> [--root <repo>] [--src <dir>]
 *
 * The table holds one `<file name><TAB><folder>` row per line. `apply` is idempotent. `verify` shares no code with the
 * rewrite: it finds references with a regular expression over the raw text and resolves them with TypeScript.
 *
 * One rule covers every relative spelling (import, export from, import(), vi.mock, new URL, import types):
 *   new spelling = relative(dirname(new place of the importer), new place of the target)
 */
import { execFileSync } from "node:child_process";
import console from "node:console";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, resolve } from "node:path";
import process from "node:process";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const CODE = /\.(?:[cm]?ts|tsx|[cm]?js)$/;
/** Markdown is a record of its day, and the lockfile names no source file. */
const NOT_REWRITTEN = /\.(?:md|png|jpg|gif|ico|svg|db|gz|zip)$|(?:^|\/)pnpm-lock\.yaml$/;
/** Code under here is a record too: only its relative paths follow the move (they are loads); names are listed. */
const RECORDS = /^docs\//;

class UsageError extends Error {}

const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const tracked = (root) =>
  git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .split("\0")
    .filter((file) => file && existsSync(join(root, file)));
const isText = (file) => !NOT_REWRITTEN.test(file);

// ---------------------------------------------------------------- the move table

/** Files that stay where they are: the composition root, the barrel, and what the package exports by path. */
function pinnedNames(root, src) {
  const pinned = new Set(["index.ts", "store.ts"]);
  const manifest = join(root, posix.dirname(src), "package.json");
  if (!existsSync(manifest)) return pinned;
  for (const entry of Object.values(JSON.parse(readFileSync(manifest, "utf8")).exports ?? {})) {
    const target = typeof entry === "string" ? entry : entry.import;
    if (target) pinned.add(posix.basename(target).replace(/\.js$/, ".ts"));
  }
  return pinned;
}

/** old repository path -> new repository path. A row already applied maps to nothing, so a second run is a no-op. */
function readTable(root, src, tablePath, files) {
  const pinned = pinnedNames(root, src);
  const byName = new Map();
  for (const file of files) {
    if (!file.startsWith(`${src}/`) || !file.endsWith(".ts")) continue;
    const name = posix.basename(file);
    byName.set(name, [...(byName.get(name) ?? []), file]);
  }
  const rows = new Set();
  const moves = new Map();
  for (const line of readFileSync(tablePath, "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const [name, folder, extra] = line.trim().split("\t");
    if (!folder || extra !== undefined || !/^[\w-]+\.ts$/.test(name) || !/^[\w-]+(\/[\w-]+)*$/.test(folder))
      throw new UsageError(`Bad row (want "<name>.ts<TAB><folder>"): ${line}`);
    if (rows.has(name)) throw new UsageError(`${name} is in the table twice`);
    rows.add(name);
    if (pinned.has(name)) throw new UsageError(`${name} is an entry file and stays in place`);
    const found = byName.get(name) ?? [];
    if (found.length === 0) throw new UsageError(`${name} is not under ${src}`);
    if (found.length > 1) throw new UsageError(`${name} is not a unique file name: ${found.join(", ")}`);
    const to = `${src}/${folder}/${name}`;
    if (found[0] === to) continue;
    if (found[0] !== `${src}/${name}`) throw new UsageError(`${found[0]} is not a flat file of ${src}`);
    moves.set(found[0], to);
  }
  return moves;
}

// ---------------------------------------------------------------- rewriting

const dist = (src) => `${posix.dirname(src)}/dist`;

/** What a relative spelling names, as the repository was before the move. */
function targetOf(context, importer, spelling) {
  const path = posix.join(posix.dirname(importer), spelling).replace(/\/$/, "");
  if (context.files.has(path)) return { path, style: "exact" };
  const asSource = path.replace(/\.js$/, ".ts");
  if (asSource !== path && context.files.has(asSource)) return { path: asSource, style: "js" };
  if (context.files.has(`${path}.ts`)) return { path: `${path}.ts`, style: "none" };
  if (path.startsWith(`${dist(context.src)}/`)) {
    const source = `${context.src}${asSource.slice(dist(context.src).length)}`;
    if (context.files.has(source)) return { path: source, style: "dist" };
  }
  return context.directories.has(path) ? { path, style: "directory" } : undefined;
}

/** The new spelling of one relative path, or the old one when neither end moved. */
function respell(context, importer, spelling, isUrl) {
  if (!/^\.\.?(\/|$)/.test(spelling)) return spelling;
  const target = targetOf(context, importer, spelling);
  if (!target) return spelling;
  const from = context.moves.get(importer) ?? importer;
  const to = context.moves.get(target.path) ?? target.path;
  if (from === importer && to === target.path) return spelling;
  if (target.style === "directory" && !isUrl) {
    // "./" may be data (a prefix test), not a path: only `new URL` says a folder is meant. A bare "." or ".." is noise.
    if (!/^\.\.?\/?$/.test(spelling)) context.unsure.push(`${importer}\t${spelling}\ta folder named by a moved file`);
    return spelling;
  }
  let path = to;
  if (target.style === "js") path = to.replace(/\.ts$/, ".js");
  if (target.style === "none") path = to.replace(/\.ts$/, "");
  if (target.style === "dist") path = `${dist(context.src)}${to.slice(context.src.length).replace(/\.ts$/, ".js")}`;
  let next = posix.relative(posix.dirname(from), path);
  if (!next.startsWith("../")) next = next === ".." ? next : `./${next}`;
  return spelling.endsWith("/") ? `${next}/` : next;
}

/** `packages/storage/src/x.ts` (or `dist/x.js`) wherever it stands in a text: a key of a list, not a load. */
function respellRooted(context, text) {
  return text.replace(context.rooted, (whole, output, name, extension) => {
    const to = context.moves.get(`${context.src}/${name}.ts`);
    if (!to) return whole;
    const folder = posix.relative(context.src, posix.dirname(to));
    return `${posix.basename(posix.dirname(context.src))}/${output}/${folder}/${name}.${extension}`;
  });
}

/**
 * A bare `x.ts` / `x.js`, read as relative to the source (or build) folder by a file that names that folder. An object
 * key may carry more after the name (`"x.ts table column"`): it is a ledger keyed by file.
 */
function respellBare(context, text, isKey) {
  const match = /^([\w-]+)\.(ts|js)(?=$|[ #|])/.exec(text);
  if (!match || (match[0] !== text && !isKey)) return text;
  const to = context.moves.get(`${context.src}/${match[1]}.ts`);
  return to ? `${posix.relative(context.src, posix.dirname(to))}/${text}` : text;
}

/** Every string and template piece of a code file: its span without the delimiters. */
function literalsOf(sourceFile) {
  const found = [];
  const visit = (node) => {
    const kind = node.kind;
    const plain = ts.isStringLiteralLike(node);
    const piece =
      kind === ts.SyntaxKind.TemplateHead ||
      kind === ts.SyntaxKind.TemplateMiddle ||
      kind === ts.SyntaxKind.TemplateTail;
    if (plain || piece) {
      const open = kind === ts.SyntaxKind.TemplateHead || kind === ts.SyntaxKind.TemplateMiddle;
      const isUrl = ts.isNewExpression(node.parent) && node.parent.expression.getText(sourceFile) === "URL";
      const isKey = ts.isPropertyAssignment(node.parent) && node.parent.name === node;
      found.push({ start: node.getStart(sourceFile) + 1, end: node.end - (open ? 2 : 1), isUrl, isKey, whole: plain });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found.sort((a, b) => a.start - b.start);
}

/** The rewritten text of one file and the number of places that changed. */
function rewrite(context, file, text) {
  if (!CODE.test(file)) {
    if (RECORDS.test(file)) return { text, count: 0 };
    const next = respellRooted(context, text);
    const old = text.split("\n");
    return { text: next, count: next.split("\n").filter((line, index) => line !== old[index]).length };
  }
  const record = RECORDS.test(file);
  const namesFolder =
    !record && (file.startsWith(`${posix.dirname(context.src)}/`) || context.mentionsFolder.test(text));
  const edits = [];
  const literals = literalsOf(ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true));
  for (const literal of literals) {
    const old = text.slice(literal.start, literal.end);
    let next = respell(context, file, old, literal.isUrl);
    if (next === old && !record) next = respellRooted(context, old);
    if (next === old && namesFolder && literal.whole) next = respellBare(context, old, literal.isKey);
    if (next !== old) edits.push({ start: literal.start, end: literal.end, next });
  }
  // Type imports written in comments are loads for `checkJs`, and no literal of the tree.
  for (const match of text.matchAll(/\bimport\(\s*(["'])(\.[^"'\n]*)\1/g)) {
    const start = match.index + match[0].length - 1 - match[2].length;
    if (literals.some((literal) => start >= literal.start && start < literal.end)) continue;
    const next = respell(context, file, match[2], false);
    if (next !== match[2]) edits.push({ start, end: start + match[2].length, next });
  }
  edits.sort((a, b) => b.start - a.start);
  let result = text;
  for (const edit of edits) result = result.slice(0, edit.start) + edit.next + result.slice(edit.end);
  return { text: result, count: edits.length };
}

/** Strings that still name a moved file by an old spelling: nothing rewrote them, a person has to read them. */
function leftovers(context, file, text) {
  if (!context.names.length) return [];
  const names = context.names.join("|");
  const mention = new RegExp(`(?<![\\w-])(?:${names})\\.(?:ts|js)(?![\\w-])`);
  const moved = [...context.moves.values()].map((path) => posix.relative(context.src, path).replace(/\.ts$/, ""));
  const current = new RegExp(`(?<![\\w-])(?:${moved.join("|")})(?:\\.(?:ts|js))?(?![\\w-])`);
  const lines = text.split("\n");
  const found = [];
  lines.forEach((line, index) => {
    // A relative path is a load, and `verify` compares those; only the other mentions need a reader.
    const bare = line.replace(/(["'`])\.\.?\/[^"'`]*\1/g, "").replace(new RegExp(current, "g"), "");
    if (mention.test(bare)) found.push(`${file}:${index + 1}\t${line.trim().slice(0, 140)}`);
  });
  return found;
}

function format(root, files) {
  let prettier;
  try {
    prettier = join(dirname(require.resolve("prettier/package.json")), "bin/prettier.cjs");
  } catch {
    return;
  }
  if (files.length)
    execFileSync(process.execPath, [prettier, "--write", "--ignore-unknown", "--log-level=warn", ...files], {
      cwd: root,
      stdio: "inherit",
    });
}

function apply(root, src, tablePath) {
  const all = tracked(root);
  const files = new Set(all);
  const moves = readTable(root, src, tablePath, all);
  const directories = new Set();
  for (const file of all) for (let at = posix.dirname(file); at !== "."; at = posix.dirname(at)) directories.add(at);
  const folder = `${posix.basename(posix.dirname(src))}/`;
  const names = [...moves.keys()].map((path) => posix.basename(path, ".ts"));
  const context = {
    src,
    files,
    directories,
    moves,
    names,
    unsure: [],
    rooted: new RegExp(`(?<![\\w-])${folder}(src|dist)/([\\w-]+)\\.(ts|js)(?![\\w-])`, "g"),
    mentionsFolder: new RegExp(`${posix.basename(posix.dirname(src))}["'\`,\\s/]+(src|dist)\\b`),
  };
  const changed = [];
  const texts = new Map();
  let places = 0;
  for (const file of all.filter(isText)) {
    const old = readFileSync(join(root, file), "utf8");
    const { text, count } = rewrite(context, file, old);
    texts.set(file, text);
    if (count === 0) continue;
    places += count;
    changed.push(file);
  }
  for (const [from, to] of moves) {
    mkdirSync(join(root, posix.dirname(to)), { recursive: true });
    git(root, "mv", from, to);
  }
  const written = changed.map((file) => moves.get(file) ?? file);
  changed.forEach((file, index) => writeFileSync(join(root, written[index]), texts.get(file)));
  format(root, written);
  const unsure = [...context.unsure];
  for (const [file, text] of texts) unsure.push(...leftovers(context, file, text));
  console.log(`moved\t${moves.size}`);
  console.log(`rewritten files\t${changed.length}`);
  console.log(`rewritten places\t${places}`);
  console.log(`not rewritten\t${unsure.length}`);
  for (const line of unsure.sort()) console.log(`  ${line}`);
}

// ---------------------------------------------------------------- verification (shares nothing with the rewrite)

/** Every folder above a file, nearest first. */
function foldersOf(file) {
  const found = [];
  for (let at = posix.dirname(file); at !== "."; at = posix.dirname(at)) found.push(at);
  return found;
}

/** The files of a tree as they are at a git ref, or in the working tree. */
function snapshot(root, ref) {
  if (ref === undefined) {
    const files = tracked(root);
    return { files, read: (file) => readFileSync(join(root, file), "utf8") };
  }
  const files = git(root, "ls-tree", "-r", "-z", "--name-only", ref).split("\0").filter(Boolean);
  const wanted = files.filter(isText);
  const output = execFileSync("git", ["cat-file", "--batch"], {
    cwd: root,
    input: wanted.map((file) => `${ref}:${file}\n`).join(""),
    maxBuffer: 512 * 1024 * 1024,
  });
  const texts = new Map();
  let at = 0;
  for (const file of wanted) {
    const end = output.indexOf(10, at);
    const size = Number(output.toString("utf8", at, end).split(" ")[2]);
    texts.set(file, output.toString("utf8", end + 1, end + 1 + size));
    at = end + 2 + size;
  }
  return { files, read: (file) => texts.get(file) };
}

/**
 * multiset of "importer path -> target path" over every relative or `packages/…` path, plus the misses. `moved` gives the
 * place a file or folder of this tree has after the move, so two trees compare as one.
 */
function referencesOf(tree, src, moved) {
  const base = "/repository/";
  const files = new Set(tree.files);
  const folders = new Set([...files].flatMap((file) => foldersOf(file)));
  const host = {
    fileExists: (path) => files.has(path.slice(base.length)),
    readFile: (path) => (files.has(path.slice(base.length)) ? tree.read(path.slice(base.length)) : undefined),
    directoryExists: (path) => path.length <= base.length || folders.has(path.slice(base.length).replace(/\/$/, "")),
  };
  const options = { module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, allowJs: true };
  const built = (path) => path.replace(/^(packages\/[\w-]+)\/dist\//, "$1/src/").replace(/\.js$/, ".ts");
  const locate = (from, spelling) => {
    const path = posix.join(posix.dirname(from), spelling).replace(/\/$/, "");
    if (files.has(path)) return path;
    const module = ts.resolveModuleName(spelling, base + from, options, host).resolvedModule?.resolvedFileName;
    if (module?.startsWith(base)) return module.slice(base.length);
    if (/\/dist\//.test(path) && files.has(built(path))) return built(path);
    return folders.has(path) ? `folder ${path}` : undefined;
  };
  const found = new Map();
  let missing = 0;
  const count = (key) => found.set(key, (found.get(key) ?? 0) + 1);
  for (const file of tree.files.filter(isText)) {
    const text = tree.read(file);
    const refer = (target) =>
      count(`${moved(file)} -> ${target.startsWith("folder ") ? `folder ${moved(target.slice(7))}` : moved(target)}`);
    if (CODE.test(file))
      for (const [, url, , spelling] of text.matchAll(/(new URL\(\s*)?(["'`])(\.\.?(?:\/[^"'`\n$*]*)?)\2/g)) {
        // "." and "./" alone are data far more often than paths; `new URL` says which it is.
        if (!url && /^\.\.?\/?$/.test(spelling)) continue;
        const target = locate(file, spelling);
        if (target) refer(target);
        else missing += 1;
      }
    if (RECORDS.test(file)) continue;
    // A comment line names a path for a reader; `apply` lists those and leaves them.
    const loaded = CODE.test(file) ? text.replace(/^\s*(?:\*|\/\/|\/\*).*$/gm, "") : text;
    // Lists also name files relative to the source folder ("x.ts", "dist" + "x.js"), in files that name that folder.
    const nearSource = file.startsWith(`${posix.dirname(src)}/`) || /storage["'`,\s/]+(?:src|dist)\b/.test(text);
    if (nearSource)
      for (const [, , path] of loaded.matchAll(/(["'`])([\w-]+(?:\/[\w-]+)*\.(?:ts|js))\1/g)) {
        const target = `${src}/${path.replace(/\.js$/, ".ts")}`;
        if (files.has(target)) refer(target);
      }
    for (const [path] of loaded.matchAll(/(?<![\w-])packages\/[\w-]+\/(?:src|dist)\/[\w./-]*?\.(?:ts|js)(?![\w-])/g)) {
      const target = files.has(path) ? path : files.has(built(path)) ? built(path) : undefined;
      if (target) refer(target);
      else missing += 1;
    }
  }
  return { found, missing };
}

/** A code file without its string values: what is left must not change. Trailing commas are layout. */
function skeleton(file, text) {
  const blank = (value) => value.replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, "S").replace(/\s+/g, "");
  if (file.endsWith(".json")) {
    const strip = (value) => {
      if (typeof value === "string") return "S";
      if (Array.isArray(value)) return value.map(strip);
      if (value === null || typeof value !== "object") return value;
      return Object.values(value).map((entry) => ["S", strip(entry)]);
    };
    return JSON.stringify(strip(JSON.parse(text)));
  }
  if (!CODE.test(file)) return text.split("\n").map(blank).join("\n");
  const sourceFile = ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true);
  const tokens = [];
  const comments = new Map();
  const visit = (node) => {
    for (const range of ts.getLeadingCommentRanges(text, node.pos) ?? [])
      comments.set(range.pos, blank(text.slice(range.pos, range.end)));
    for (const range of ts.getTrailingCommentRanges(text, node.end) ?? [])
      comments.set(range.pos, blank(text.slice(range.pos, range.end)));
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(sourceFile);
    if (ts.isStringLiteralLike(node)) tokens.push("S");
    else if (children.length) children.forEach(visit);
    else {
      if (/^[)\]}>]$/.test(node.getText(sourceFile)) && tokens.at(-1) === ",") tokens.pop();
      const template = node.kind >= ts.SyntaxKind.TemplateHead && node.kind <= ts.SyntaxKind.TemplateTail;
      if (node.getText(sourceFile)) tokens.push(template ? "T" : node.getText(sourceFile));
    }
  };
  visit(sourceFile);
  return `${tokens.join(" ")}\n${[...comments.values()].join("\n")}`;
}

/**
 * A move is a file that left one path and arrived at another under the same name. A name that left or arrived twice is
 * reported, never paired by guess.
 */
function pairsOf(left, arrived, problems) {
  const byName = (files) => Map.groupBy(files, (file) => posix.basename(file));
  const [from, to] = [byName(left), byName(arrived)];
  const pairs = new Map();
  for (const name of new Set([...from.keys(), ...to.keys()])) {
    const [was, is] = [from.get(name) ?? [], to.get(name) ?? []];
    if (was.length === 1 && is.length === 1) pairs.set(was[0], is[0]);
    else if (was.length && is.length)
      problems.push(`difference\tmore than one file of this name\t${[...was, ...is].join(", ")}`);
    else for (const file of [...was, ...is]) problems.push(`difference\t${was.length ? "D" : "A"}\t${file}`);
  }
  return pairs;
}

/** m: old path -> new path. A folder that is gone moved where all its files went, if they kept their places in it. */
function movedBy(pairs, before, after) {
  const there = new Set(after.files.flatMap((file) => foldersOf(file)));
  return (path) => {
    if (pairs.has(path)) return pairs.get(path);
    if (there.has(path)) return path;
    const folders = new Set(
      before.files
        .filter((file) => file.startsWith(`${path}/`))
        .map((file) => {
          const inside = file.slice(path.length);
          const to = pairs.get(file) ?? file;
          return to.endsWith(inside) ? to.slice(0, -inside.length) : undefined;
        }),
    );
    const [folder] = folders;
    return folders.size === 1 && folder !== undefined ? folder : path;
  };
}

function verify(root, src, ref) {
  const before = snapshot(root, ref);
  git(root, "add", "--intent-to-add", "--all");
  const status = git(root, "diff", "--name-status", "--no-renames", "-z", ref, "--").split("\0").filter(Boolean);
  const after = snapshot(root);
  const problems = [];
  const changes = { A: [], D: [], M: [] };
  for (let at = 0; at < status.length; at += 2) {
    const [kind, file] = [status[at], status[at + 1]];
    if (changes[kind]) changes[kind].push(file);
    else problems.push(`difference\t${kind}\t${file}`);
  }
  const moves = pairsOf(changes.D, changes.A, problems);
  const old = referencesOf(before, src, movedBy(moves, before, after));
  const now = referencesOf(after, src, (path) => path);
  for (const key of new Set([...old.found.keys(), ...now.found.keys()])) {
    const [was, is] = [old.found.get(key) ?? 0, now.found.get(key) ?? 0];
    if (was !== is) problems.push(`target\t${key}\t${was} -> ${is}`);
  }
  if (old.missing !== now.missing) problems.push(`unresolved\t${old.missing} -> ${now.missing}`);
  for (const [from, to] of [...changes.M.map((file) => [file, file]), ...moves])
    if (skeleton(from, before.read(from)) !== skeleton(to, after.read(to)))
      problems.push(`difference\tmore than strings changed\t${to}`);
  const total = [...now.found.values()].reduce((sum, value) => sum + value, 0);
  console.log(`references\t${total}\tunresolved\t${now.missing}`);
  console.log(`problems\t${problems.length}`);
  for (const problem of problems.sort()) console.log(`  ${problem}`);
  if (problems.length) process.exitCode = 1;
}

// ---------------------------------------------------------------- command line

const [command, ...rest] = process.argv.slice(2);
const option = (name, fallback) => {
  const at = rest.indexOf(`--${name}`);
  return at >= 0 ? rest[at + 1] : fallback;
};
try {
  const root = resolve(option("root", process.cwd()));
  const src = option("src", "packages/storage/src");
  if (command === "apply" && option("table")) apply(root, src, option("table"));
  else if (command === "verify" && option("base")) verify(root, src, option("base"));
  else
    throw new UsageError(
      "Use: apply --table <file> [--src <dir>] | verify --base <ref>; both take --root <repo> and --src <dir>",
    );
} catch (error) {
  if (!(error instanceof UsageError)) throw error;
  console.error(error.message);
  process.exitCode = 2;
}
