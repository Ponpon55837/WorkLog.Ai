import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/*
 * What the two read ratchets count in the storage sources, keyed by file and enclosing function (never by line):
 * - `parse`: a `JSON.parse` or `decode` call, or a call of a reader helper. A helper is a function named `parse…`, or any
 *   function of `READER_FILES`, that reaches one of the two, directly or through another helper, so a new caller of one
 *   counts like a new parse.
 * - `sql`: a SQLite JSON function or operator in a string, except where its input is a bound parameter, and a call of
 *   an expression `stored-cell-sql.ts` exports.
 * - `searchPaths`: a string naming the `search_paths` table.
 */

export type ReadKind = "parse" | "sql" | "searchPaths";

/** file → function → count; only functions with a count. */
export type ReadCounts = Record<string, Record<string, number>>;

export interface Source {
  file: string;
  text: string;
}

const HELPER_NAME = /^parsed?[A-Z]/;
/** The files that hold the shared readers of stored cells, whatever a reader is called. */
const READER_FILES = /\/(?:stored-json|stored-fields|knowledge-page-row|listed-files)\.ts$/;
const SQL_READERS = /\/stored-cell-sql\.ts$/;
const SQL_READ =
  /(?:\bjsonb?_(?:each|tree|extract|type|array_length|valid)\s*\((?!\s*(?:\?|@\w|:\w|\$[A-Za-z_]))|->>|->(?=\s*['?]))/g;
// Its indexes too: a read through a named index does not spell the table.
const SEARCH_PATHS = /search_paths/g;

export function storageSources(repositoryRoot: string): Source[] {
  const directory = join(repositoryRoot, "packages", "storage", "src");
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .sort()
    .map((file) => ({
      file: relative(repositoryRoot, join(directory, file)).split("\\").join("/"),
      text: readFileSync(join(directory, file), "utf8"),
    }));
}

function nameOf(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) return node.name?.getText();
  if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node)) return node.name.getText();
  if (ts.isConstructorDeclaration(node)) return "constructor";
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return undefined;
  const value = node.initializer;
  const isFunction = value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
  // A module constant names its own SQL; a local variable belongs to the function around it.
  return isFunction || ts.isSourceFile(node.parent.parent.parent) ? node.name.text : undefined;
}

function walk(source: Source, visit: (node: ts.Node, owner: string) => void): void {
  const tree = ts.createSourceFile(source.file, source.text, ts.ScriptTarget.Latest, true);
  const descend = (node: ts.Node, owners: readonly string[]): void => {
    const name = nameOf(node);
    const next = name === undefined ? owners : [...owners, name];
    visit(node, next.join(".") || "(module)");
    ts.forEachChild(node, (child) => descend(child, next));
  };
  descend(tree, []);
}

function calledName(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const target = node.expression;
  if (ts.isIdentifier(target)) return target.text;
  if (!ts.isPropertyAccessExpression(target)) return undefined;
  if (target.expression.getText() === "JSON" && target.name.text === "parse") return "JSON.parse";
  return target.expression.kind === ts.SyntaxKind.ThisKeyword ? target.name.text : undefined;
}

function readerHelpers(sources: readonly Source[]): Set<string> {
  const calls = new Map<string, Set<string>>();
  for (const source of sources) {
    walk(source, (node, owner) => {
      const called = calledName(node);
      if (called === undefined) return;
      const isReader = READER_FILES.test(source.file);
      for (const name of owner.split(".")) {
        if (!isReader && !HELPER_NAME.test(name)) continue;
        calls.set(name, (calls.get(name) ?? new Set()).add(called));
      }
    });
  }
  const helpers = new Set<string>(["JSON.parse", "decode"]);
  for (let size = 0; size !== helpers.size;) {
    size = helpers.size;
    for (const [name, called] of calls) if ([...called].some((each) => helpers.has(each))) helpers.add(name);
  }
  return helpers;
}

/** The functions `stored-cell-sql.ts` exports: each makes SQL that reads one stored cell. */
function sqlReaders(sources: readonly Source[]): Set<string> {
  const names = new Set<string>();
  for (const source of sources) {
    if (!SQL_READERS.test(source.file)) continue;
    walk(source, (node) => {
      const exported =
        ts.isFunctionDeclaration(node) || (ts.isVariableDeclaration(node) && ts.isVariableStatement(node.parent.parent))
          ? ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export
          : 0;
      const name = exported ? nameOf(node) : undefined;
      if (name !== undefined) names.add(name);
    });
  }
  return names;
}

function literalText(node: ts.Node): string | undefined {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node)
    ? node.text
    : undefined;
}

export function scanStoredReads(sources: readonly Source[]): Record<ReadKind, ReadCounts> {
  const found: Record<ReadKind, ReadCounts> = { parse: {}, sql: {}, searchPaths: {} };
  const helpers = readerHelpers(sources);
  const expressions = sqlReaders(sources);
  for (const source of sources) {
    const add = (kind: ReadKind, owner: string, count: number): void => {
      if (count === 0) return;
      const file = (found[kind][source.file] ??= {});
      file[owner] = (file[owner] ?? 0) + count;
    };
    walk(source, (node, owner) => {
      const called = calledName(node) ?? "";
      if (helpers.has(called)) add("parse", owner, 1);
      if (expressions.has(called)) add("sql", owner, 1);
      const text = literalText(node);
      if (text === undefined) return;
      // SQL comments quote expressions as prose.
      const sql = text.replace(/--[^\n]*/g, "");
      add("sql", owner, sql.match(SQL_READ)?.length ?? 0);
      add("searchPaths", owner, sql.match(SEARCH_PATHS)?.length ?? 0);
    });
  }
  return found;
}

export type ReadAllowlist = Record<string, Record<string, { count: number; reason: string }>>;

/** Both directions: a count above its allowance is a new read, one below it a stale allowance. */
export function ratchetProblems(kind: string, found: ReadCounts, allowed: ReadAllowlist): string[] {
  const keys = new Set(
    [found, allowed].flatMap((side) =>
      Object.entries(side).flatMap(([file, functions]) => Object.keys(functions).map((name) => `${file} ${name}`)),
    ),
  );
  return [...keys].sort().flatMap((key) => {
    const [file, name] = key.split(" ") as [string, string];
    const actual = found[file]?.[name] ?? 0;
    const limit = allowed[file]?.[name]?.count ?? 0;
    if (actual > limit) return [`${key}: ${kind} rose from ${limit} to ${actual}`];
    if (actual < limit) return [`${key}: ${kind} fell from ${limit} to ${actual}; lower the allowlist`];
    return [];
  });
}

/** The expression of `stored-cell-sql.ts` and what is made of them: a statement that names one asks first. */
const GUARD =
  /\b(?:storedCaseSql|storedCellSql|storedEntriesSql|storedCountSql|citesSessionsSql)\b|\.(?:certain|unreadable)\b/;
/** A JSON function over a name or over a substituted expression; a bound value and a `json_array(…)` are not stored. */
const UNBOUND_JSON =
  /\bjsonb?_(?:each|tree|extract|type|array_length|valid)\s*\(\s*(?!\?|@|:|json_)(?:[\w.]|$)|->>|->(?=\s*['?])/;

/**
 * Every `JSON.parse` of the sources, and every function whose SQL takes a JSON text apart without asking first whether
 * it reads: what goes around `CELLS` with `decode` and around `stored-cell-sql.ts`.
 */
export function scanDirectReads(sources: readonly Source[]): Record<"parse" | "sql", Map<string, number>> {
  const parse = new Map<string, number>();
  const sql = new Map<string, number>();
  for (const source of sources) {
    const file = source.file.replace("packages/storage/src/", "");
    const texts = new Map<string, string>();
    walk(source, (node, owner) => {
      const key = `${file} ${owner}`;
      if (calledName(node) === "JSON.parse") parse.set(key, (parse.get(key) ?? 0) + 1);
      if (nameOf(node) !== undefined && !ts.isClassDeclaration(node)) texts.set(key, node.getText());
      if (!UNBOUND_JSON.test((literalText(node) ?? "").replace(/--[^\n]*/g, ""))) return;
      if (!GUARD.test(texts.get(key) ?? "")) sql.set(key, (sql.get(key) ?? 0) + 1);
    });
  }
  return { parse, sql };
}

/** The readers that give one answer for nothing stored and for what nobody can read. */
const ONE_ANSWER = new Set(["withoutWord", "knownSections", "citingSections", "filesIn"]);
/** The readers whose answer tells the two apart. */
const THREE_ANSWERS = new Set([
  "decode",
  "parseStoredSections",
  "readEventDetails",
  "readSections",
  "readVerification",
]);
/** The word a function has for what nobody can read. */
const TOLD = /unreadable/iu;

/** Whether a call of `readChangedFiles` takes the files and leaves out whether they are all. */
function isFilesAlone(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent)) return parent.name.text === "files";
  return (
    ts.isVariableDeclaration(parent) && ts.isObjectBindingPattern(parent.name) && !TOLD.test(parent.name.getText())
  );
}

/** Where a text that nobody can read stops being told from none, by file and function with how often. */
export function scanSilentReads(sources: readonly Source[]): Map<string, number> {
  const found = new Map<string, number>();
  for (const source of sources) {
    const file = source.file.replace("packages/storage/src/", "");
    const texts = new Map<string, string>();
    walk(source, (node, owner) => {
      const key = `${file} ${owner}`;
      if (nameOf(node) !== undefined && !ts.isClassDeclaration(node)) texts.set(key, node.getText());
      const called = calledName(node);
      if (called === undefined) return;
      const isHanded = ts.isCallExpression(node.parent) && ONE_ANSWER.has(calledName(node.parent) ?? "");
      const isSilent =
        ONE_ANSWER.has(called) ||
        (called === "readChangedFiles" && isFilesAlone(node)) ||
        (THREE_ANSWERS.has(called) && !isHanded && !TOLD.test(texts.get(key) ?? ""));
      if (isSilent) found.set(key, (found.get(key) ?? 0) + 1);
    });
  }
  return found;
}
