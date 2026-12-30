import { error as logError } from "node:console";
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import process from "node:process";
import ts from "typescript";
import { isMainModule } from "./main-module.mjs";

export const SECTIONS = [
  "imports",
  "types",
  "macros",
  "composables",
  "state",
  "computed",
  "functions",
  "watchers",
  "lifecycle",
  "expose",
];

const WEB_SOURCES = "apps/web/src";

const MACROS = new Set(["defineProps", "defineEmits", "defineModel", "defineSlots", "defineOptions", "withDefaults"]);
const STATE = new Set(["ref", "reactive", "shallowRef", "shallowReactive", "useTemplateRef", "customRef"]);
const WATCHERS = new Set(["watch", "watchEffect", "watchPostEffect", "watchSyncEffect"]);

function calleeName(expression) {
  let node = expression;
  while (node && ts.isAsExpression(node)) node = node.expression;
  if (!node || !ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  return ts.isIdentifier(callee) ? callee.text : undefined;
}

export function sectionOf(statement) {
  if (ts.isImportDeclaration(statement)) return "imports";
  if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) return "types";
  if (ts.isFunctionDeclaration(statement)) return "functions";
  let name;
  if (ts.isVariableStatement(statement)) {
    const declaration = statement.declarationList.declarations[0];
    name = declaration?.initializer ? calleeName(declaration.initializer) : undefined;
  } else if (ts.isExpressionStatement(statement)) {
    name = calleeName(statement.expression);
  }
  if (!name) return undefined;
  if (name === "defineExpose") return "expose";
  if (MACROS.has(name)) return "macros";
  if (STATE.has(name)) return "state";
  if (name === "computed") return "computed";
  if (WATCHERS.has(name)) return "watchers";
  if (/^on[A-Z]/.test(name)) return "lifecycle";
  if (name === "storeToRefs" || /^use[A-Z]/.test(name)) return "composables";
  return undefined;
}

function scriptSetup(source) {
  const match = /<script\s+setup[^>]*>([\s\S]*?)<\/script>/.exec(source);
  return match ? { code: match[1], start: match.index + match[0].indexOf(match[1]) } : undefined;
}

function declaredNames(statement) {
  if (!ts.isVariableStatement(statement)) return [];
  const names = [];
  const collect = (name) => {
    if (ts.isIdentifier(name)) names.push(name.text);
    else for (const element of name.elements) if (!ts.isOmittedExpression(element)) collect(element.name);
  };
  for (const declaration of statement.declarationList.declarations) collect(declaration.name);
  return names;
}

function referencesAny(node, names) {
  if (ts.isIdentifier(node) && names.has(node.text)) return true;
  return ts.forEachChild(node, (child) => referencesAny(child, names)) ?? false;
}

function classify(code) {
  const file = ts.createSourceFile("setup.ts", code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const stateNames = new Set(
    file.statements.filter((statement) => sectionOf(statement) === "state").flatMap(declaredNames),
  );
  let inherited = -1;
  return file.statements.map((statement) => {
    let own = sectionOf(statement);
    if (own === "composables" && referencesAny(statement, stateNames)) own = "state";
    const rank = own ? SECTIONS.indexOf(own) : Math.max(inherited, 1);
    if (own) inherited = rank;
    return { statement, rank, section: own ?? "(attached)", full: statement.getFullStart(), end: statement.getEnd() };
  });
}

export function layoutProblems(source) {
  const setup = scriptSetup(source);
  if (!setup) return [];
  const problems = [];
  let highest = -1;
  let highestSection = "";
  for (const item of classify(setup.code)) {
    if (item.section !== "(attached)" && item.rank < highest) {
      problems.push(`${item.section} after ${highestSection}: ${item.statement.getText().split("\n")[0].slice(0, 80)}`);
    }
    if (item.rank > highest) {
      highest = item.rank;
      highestSection = SECTIONS[item.rank];
    }
  }
  return problems;
}

export function fixLayout(source) {
  const setup = scriptSetup(source);
  if (!setup || layoutProblems(source).length === 0) return source;
  const items = classify(setup.code);
  const head = setup.code.slice(0, items[0].full) + (/^\n+/.exec(setup.code.slice(items[0].full))?.[0] ?? "");
  const tail = setup.code.slice(items[items.length - 1].end);
  const chunks = items.map((item, index) => ({ ...item, index, text: setup.code.slice(item.full, item.end) }));
  const sorted = [...chunks].sort((left, right) => left.rank - right.rank || left.index - right.index);
  const body = sorted
    .map((chunk, position) => {
      const text = chunk.text.replace(/^\n+/, "");
      const previous = sorted[position - 1];
      if (!previous) return text;
      const separator = previous.rank !== chunk.rank ? "\n\n" : /^\n\s*\n/.test(chunk.text) ? "\n\n" : "\n";
      return separator + text;
    })
    .join("");
  const code = head + body + tail;
  return source.slice(0, setup.start) + code + source.slice(setup.start + setup.code.length);
}

/**
 * `var(--name)` without a fallback, of a name that none of the files declares in a style, a style binding or
 * `setProperty`: the browser then drops the whole declaration without a word. A name built in a template is not checked.
 */
export function undefinedVariables(files) {
  const declared = new Set(
    files.flatMap(({ source }) =>
      [...source.matchAll(/(--[\w-]+)["'`]?\s*[:,]/g)]
        .filter((match) => !/var\(\s*$/.test(source.slice(0, match.index)))
        .map((match) => match[1]),
    ),
  );
  return files.flatMap(({ path, source }) =>
    [...source.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)]
      .filter((match) => !declared.has(match[1]))
      .map((match) => `${path}:${source.slice(0, match.index).split("\n").length} uses undefined ${match[1]}`),
  );
}

function filesUnder(directory, extension) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? filesUnder(path, extension) : extension.test(path) ? [path] : [];
  });
}

/** Of the whole web app, because a variable may be declared in any other file than the one that uses it. */
function reportUndefinedVariables() {
  const paths = [...filesUnder("packages/ui-tokens", /\.css$/), ...filesUnder(WEB_SOURCES, /\.(?:vue|css|ts)$/)];
  const undefinedUses = undefinedVariables(paths.map((path) => ({ path, source: readFileSync(path, "utf8") })));
  if (undefinedUses.length === 0) return;
  logError(`${undefinedUses.join("\n")}\n\n${undefinedUses.length} use(s) of a CSS variable that nothing defines.`);
  process.exitCode = 1;
}

if (isMainModule(import.meta)) {
  const fix = process.argv.includes("--fix");
  const targets = process.argv.slice(2).filter((argument) => argument !== "--fix");
  const files = targets.length > 0 ? targets : filesUnder(WEB_SOURCES, /\.vue$/);
  let failing = 0;
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    if (fix) {
      const fixed = fixLayout(source);
      if (fixed !== source) writeFileSync(file, fixed);
      continue;
    }
    const problems = layoutProblems(source);
    if (problems.length > 0) {
      failing += 1;
      logError(`${relative(process.cwd(), file)}\n  ${problems.join("\n  ")}`);
    }
  }
  if (!fix && failing > 0) {
    logError(`\n${failing} file(s) break the <script setup> layout. Run: node scripts/sfc-layout.mjs --fix`);
    process.exitCode = 1;
  }
  if (targets.length === 0) reportUndefinedVariables();
}
