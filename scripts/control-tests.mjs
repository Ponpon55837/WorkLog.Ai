#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import console from "node:console";
import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { parser as typescriptParser } from "typescript-eslint";
import { AST, parse } from "vue-eslint-parser";
import { isMainModule } from "./main-module.mjs";

/**
 * Every control of the web app is named by a browser test: a text key of its name, that text, or its data-testid stands
 * in the code of tests/e2e. ESLint cannot ask this: a rule sees one file, and the question joins two trees.
 * control-tests-baseline.json lists the older controls no test names; never edit it by hand, it only shrinks
 * (`--update`). `--base=<commit>` judges what that commit did not have, listed or not.
 */

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCES = "apps/web/src/";
const LOCALES = ["zh-TW", "en-US"].map((locale) => `${SOURCES}i18n/locales/${locale}.json`);
const BASELINE = join(ROOT, "control-tests-baseline.json");
/** A pattern that fits more sentences than this names none of them. */
const BROADEST_PATTERN = 20;
/** Stands in a text for a value only the running app or test knows. */
const HOLE = "\uFFFD";
const NAMING_ATTRIBUTES = new Set(["label", "aria-label"]);
const NO_NAME = "(no name)";

/** The nodes under `node`, itself first; what is under a node that `leaveOut` picks is skipped with it. */
function* nodesUnder(node, leaveOut = () => false) {
  yield node;
  for (const key of AST.KEYS[node.type] ?? AST.getFallbackKeys(node)) {
    for (const child of [node[key]].flat())
      if (typeof child?.type === "string" && !leaveOut(child)) yield* nodesUnder(child, leaveOut);
  }
}

/** What each name of `<script setup>` is declared as. */
function declarationsOf(program) {
  const found = new Map();
  for (const statement of program.body) {
    if (statement.type === "FunctionDeclaration") found.set(statement.id.name, statement.body);
    for (const { id, init } of statement.declarations ?? [])
      if (id.type === "Identifier" && init) found.set(id.name, init);
  }
  return found;
}

/** The text a string or template node writes, with a hole for each value put into it. */
function writtenText(node) {
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") return node.quasis.map((part) => part.value.cooked).join(HOLE);
  return undefined;
}

/** The texts written in `roots`, and in what the script declares for the names they use. */
function textsIn(roots, declarations, leaveOut) {
  const texts = new Set();
  const followed = new Set();
  const queue = [...roots];
  for (let root = queue.pop(); root; root = queue.pop()) {
    for (const node of nodesUnder(root, leaveOut)) {
      const text = writtenText(node);
      if (text !== undefined) texts.add(text);
      if (node.type !== "Identifier" || followed.has(node.name)) continue;
      followed.add(node.name);
      if (declarations.has(node.name)) queue.push(declarations.get(node.name));
    }
  }
  return texts;
}

const attributeName = ({ directive, key }) =>
  directive ? (key.name.name === "bind" ? key.argument?.name : undefined) : key.name;

function isControl(node) {
  return (
    node.type === "VElement" &&
    node.startTag.attributes.some(({ directive, key }) => directive && ["on", "model"].includes(key.name.name))
  );
}

const isHandler = ({ type, directive, key }) => type === "VAttribute" && directive && key.name.name === "on";
const labelsOf = ({ startTag }) =>
  startTag.attributes.filter((attribute) => NAMING_ATTRIBUTES.has(attributeName(attribute)));

/** The keys that name a control: of its label and words, else of the field around it, of anything on it, of what it holds. */
function nameKeys(element, declarations, isKey) {
  const around = element.parent.rawName === "UiField" ? labelsOf(element.parent) : [];
  const attributes = element.startTag.attributes.filter((attribute) => !isHandler(attribute));
  const words = element.children.filter((child) => !isControl(child));
  for (const [roots, leaveOut] of [
    [[...labelsOf(element), ...words], (node) => isControl(node) || isHandler(node)],
    [around, isHandler],
    [attributes, isHandler],
    [element.children, isHandler],
  ]) {
    const keys = [...textsIn(roots, declarations, leaveOut)].filter(isKey);
    if (keys.length > 0) return keys.sort();
  }
  return [];
}

function testIds(element) {
  const attribute = element.startTag.attributes.find((candidate) => attributeName(candidate) === "data-testid");
  if (!attribute) return [];
  if (!attribute.directive) return [attribute.value.value];
  return [...textsIn([attribute.value], new Map())].filter((text) => /\w/.test(text));
}

/**
 * Whether a control without words of its own is one to name: a wrapper only passes on the events of the controls in its
 * own file, and the words of a `ui/` part come from the file that uses it.
 */
const needsName = (path, tag) => !path.startsWith("components/ui/") && (/^[a-z]/.test(tag) || tag.startsWith("Ui"));

/** The controls of one component; `id` is the same wherever in the file the control stands. */
export function controlsOf(path, source, isKey) {
  const program = parse(source, { parser: typescriptParser, sourceType: "module", ecmaVersion: "latest" });
  if (!program.templateBody) return [];
  const declarations = declarationsOf(program);
  const seen = new Map();
  return [...nodesUnder(program.templateBody)].filter(isControl).flatMap((element) => {
    const tag = element.rawName;
    const [keys, ids] = [nameKeys(element, declarations, isKey), testIds(element)];
    const names = [...keys, ...ids.map((id) => `#${id.replaceAll(HOLE, "*")}`)];
    if (names.length === 0 && !needsName(path, tag)) return [];
    const name = `${path} <${tag}> ${names.join(" ") || NO_NAME}`;
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    return [{ id: count > 1 ? `${name} (${count})` : name, line: element.loc.start.line, keys, testIds: ids }];
  });
}

/** A text as a pattern: a hole takes any value. */
const patternOf = (text) =>
  new RegExp(
    `^${text
      .split(HOLE)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".+")}$`,
    "su",
  );
const hasWords = (text) => /[\p{L}\p{N}]{2}/u.test(text.replaceAll(HOLE, " "));

/** The forms of one message, with a hole for each parameter. */
function messageForms(message) {
  return message
    .replace(/\{\w+(:[^{}]*)?\}/g, HOLE)
    .split("|")
    .filter(hasWords);
}

/** What the code of a test writes: its strings and templates, and its patterns. Comments, types and imports are none of it. */
export function writtenIn(source) {
  const strings = [];
  const patterns = [];
  const visit = (node) => {
    if (ts.isTypeNode(node) || ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node)) strings.push(node.text);
    else if (ts.isTemplateExpression(node))
      strings.push([node.head, ...node.templateSpans.map((span) => span.literal)].map((part) => part.text).join(HOLE));
    else if (ts.isRegularExpressionLiteral(node)) {
      const [, pattern, flags] = /^\/(.*)\/(\w*)$/s.exec(node.text);
      patterns.push(new RegExp(pattern, flags.replace(/[gy]/g, "")));
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("test.ts", source, ts.ScriptTarget.Latest, true));
  return { strings, patterns };
}

/** Answers whether a control is named by what the tests write. `catalogs` holds the messages of each language by key. */
export function testedBy(written, catalogs) {
  const exact = new Set(written.flatMap(({ strings }) => strings));
  const holed = [...exact].filter((text) => text.includes(HOLE) && hasWords(text)).map(patternOf);
  const sentences = catalogs.map((catalog) =>
    Object.values(catalog).map((message) => messageForms(message).map((form) => form.replaceAll(HOLE, "1"))),
  );
  const fits = (pattern, forms) => forms.some((form) => pattern.test(form));
  const narrow = written
    .flatMap(({ patterns }) => patterns)
    .filter((pattern) =>
      sentences.every((catalog) => catalog.filter((forms) => fits(pattern, forms)).length <= BROADEST_PATTERN),
    );
  const writes = (text) =>
    exact.has(text) ||
    holed.some((pattern) => pattern.test(text)) ||
    (text.includes(HOLE) && [...exact].some((candidate) => patternOf(text).test(candidate)));
  const selected = (id) => [...exact].some((text) => text.includes(`[data-testid="${id}"]`));
  const named = (key) => {
    const forms = catalogs.flatMap((catalog) => messageForms(catalog[key] ?? ""));
    return exact.has(key) || forms.some(writes) || narrow.some((pattern) => fits(pattern, forms));
  };
  return ({ keys, testIds: ids }) => ids.some((id) => writes(id) || selected(id)) || keys.some(named);
}

function flatten(catalog, prefix = "") {
  return Object.entries(catalog).flatMap(([key, value]) =>
    typeof value === "string" ? [[prefix + key, value]] : flatten(value, `${prefix}${key}.`),
  );
}
const catalogFrom = (text) => Object.fromEntries(flatten(JSON.parse(text)));
const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** The working tree, or a commit, as the two things asked of it. */
const workingTree = {
  components: () => globSync(`${SOURCES}**/*.vue`, { cwd: ROOT }).map((path) => path.replaceAll("\\", "/")),
  read: (path) => readFileSync(join(ROOT, path), "utf8"),
};
const commitTree = (commit) => ({
  components: () =>
    git("ls-tree", "-r", "--name-only", commit, SOURCES)
      .split("\n")
      .filter((path) => path.endsWith(".vue")),
  read: (path) => git("show", `${commit}:${path}`),
});

function controlsIn(tree) {
  const keys = new Set(LOCALES.flatMap((path) => Object.keys(catalogFrom(tree.read(path)))));
  return tree
    .components()
    .sort()
    .flatMap((path) => controlsOf(path.slice(SOURCES.length), tree.read(path), (text) => keys.has(text)));
}

function untestedControls() {
  const tests = globSync("tests/e2e/**/*.ts", { cwd: ROOT }).map((path) => writtenIn(workingTree.read(path)));
  const isTested = testedBy(
    tests,
    LOCALES.map((path) => catalogFrom(workingTree.read(path))),
  );
  return controlsIn(workingTree).filter((control) => !isTested(control));
}

/** What is wrong with a list that may only shrink: controls missing from it, and entries that no longer belong. */
export function against(known, untested) {
  const ids = new Set(untested.map(({ id }) => id));
  return { fresh: untested.filter(({ id }) => !known.has(id)), gone: [...known].filter((id) => !ids.has(id)) };
}

function main(argument) {
  const untested = untestedControls();
  const base = /^--base=(.+)$/.exec(argument ?? "")?.[1];
  const listed = new Set(existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : []);
  const known = base ? new Set(controlsIn(commitTree(base)).map(({ id }) => id)) : listed;
  const { fresh, gone } = against(known, untested);
  if (argument === "--update") {
    const kept = [...listed].filter((id) => !gone.includes(id));
    writeFileSync(BASELINE, `${JSON.stringify(kept, null, 2)}\n`);
  }
  if (fresh.length > 0) {
    console.error(
      `${fresh.length} control(s) that no browser test names:\n` +
        fresh.map(({ id, line }) => `  ${id.replace(" ", `:${line} `)}`).join("\n") +
        "\n\nOperate it in a test under tests/e2e, found by its name, and check what that changed.",
    );
  }
  const stale = base || argument === "--update" ? [] : gone;
  if (stale.length > 0)
    console.error(`${stale.length} listed control(s) are tested or gone; run with --update:\n  ${stale.join("\n  ")}`);
  if (fresh.length > 0 || stale.length > 0) process.exitCode = 1;
  else console.log(`Every control is named by a browser test, except ${listed.size} older ones in the list.`);
}

if (isMainModule(import.meta)) main(process.argv[2]);
