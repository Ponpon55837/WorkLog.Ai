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
/** The files that hold the shared readers of stored cells, whatever a reader is called; those outside storage apart. */
const READER_FILES = /\/(?:stored-json|stored-fields|knowledge-page-row|listed-files)\.ts$/;
const SHARED_READERS =
  /packages\/(?:core\/src\/(?:version-vector|time-columns|report-calendar)|schema\/src\/architecture-diagram)\.ts$/;
const SQL_READERS = /\/stored-cell-sql\.ts$/;
const SQL_READ =
  /(?:\bjsonb?_(?:each|tree|extract|type|array_length|valid)\s*\((?!\s*(?:\?|@\w|:\w|\$[A-Za-z_]))|->>|->(?=\s*['?]))/g;
// Its indexes too: a read through a named index does not spell the table.
const SEARCH_PATHS = /search_paths/g;

/** The script of a component, each line where it stands in the file. */
const scriptOf = (text: string): string =>
  text
    .split(/(<script[^>]*>|<\/script>)/u)
    .map((part, index, all) => (all[index - 1]?.startsWith("<script") ? part : part.replace(/[^\n]/gu, " ")))
    .join("");

export function sourcesIn(repositoryRoot: string, ...folders: readonly string[]): Source[] {
  const directory = join(repositoryRoot, ...folders, "src");
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(?:ts|vue)$/u.test(file))
    .sort()
    .map((file) => {
      const text = readFileSync(join(directory, file), "utf8");
      return {
        file: relative(repositoryRoot, join(directory, file)).split("\\").join("/"),
        text: file.endsWith(".vue") ? scriptOf(text) : text,
      };
    });
}

export const storageSources = (repositoryRoot: string): Source[] => sourcesIn(repositoryRoot, "packages", "storage");

/** Everything that can hold a stored text: the storage, what it shares, and the programs that show or send one. */
export const readingSources = (repositoryRoot: string): Source[] => [
  ...["core", "schema", "storage"].flatMap((name) => sourcesIn(repositoryRoot, "packages", name)),
  ...["mcp", "server", "web"].flatMap((name) => sourcesIn(repositoryRoot, "apps", name)),
];

/** Only these have a name of their own here; asked first, as most nodes are none. */
const NAMED = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.VariableDeclaration,
]);

function nameOf(node: ts.Node): string | undefined {
  if (!NAMED.has(node.kind)) return undefined;
  if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) return node.name?.getText();
  if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node)) return node.name.getText();
  if (ts.isConstructorDeclaration(node)) return "constructor";
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return undefined;
  const value = node.initializer;
  const isFunction = value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
  // A module constant names its own SQL; a local variable belongs to the function around it.
  return isFunction || ts.isSourceFile(node.parent.parent.parent) ? node.name.text : undefined;
}

/** Each text is parsed once, however many scans walk it, and not at all where a program has (`useTrees`). */
const trees = new WeakMap<Source, ts.SourceFile>();

export function useTrees(program: ts.Program, root: string, sources: readonly Source[]): void {
  // It gives the nodes their parents.
  program.getTypeChecker();
  for (const source of sources) {
    const tree = program.getSourceFile(join(root, source.file));
    if (tree?.text === source.text) trees.set(source, tree);
  }
}

export function walk(source: Source, visit: (node: ts.Node, owner: string) => void): void {
  const tree = trees.get(source) ?? ts.createSourceFile(source.file, source.text, ts.ScriptTarget.Latest, true);
  trees.set(source, tree);
  walkTree(tree, visit);
}

export function walkTree(tree: ts.SourceFile, visit: (node: ts.Node, owner: string) => void): void {
  const descend = (node: ts.Node, owner: string): void => {
    const name = nameOf(node);
    const next = name === undefined ? owner : owner === "" ? name : `${owner}.${name}`;
    visit(node, next || "(module)");
    ts.forEachChild(node, (child) => descend(child, next));
  };
  descend(tree, "");
}

function calledName(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const target = node.expression;
  if (ts.isIdentifier(target)) return target.text;
  if (!ts.isPropertyAccessExpression(target)) return undefined;
  if (target.expression.getText() === "JSON" && target.name.text === "parse") return "JSON.parse";
  return target.expression.kind === ts.SyntaxKind.ThisKeyword ? target.name.text : undefined;
}

function readerHelpers(sources: readonly Source[], readerFiles = READER_FILES, helperName = HELPER_NAME): Set<string> {
  const calls = new Map<string, Set<string>>();
  for (const source of sources) {
    walk(source, (node, owner) => {
      const called = calledName(node);
      if (called === undefined) return;
      const isReader = readerFiles.test(source.file);
      for (const name of owner.split(".")) {
        if (!isReader && !helperName.test(name)) continue;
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

/** The types of a parameter that can hold a stored text. */
const IS_TEXT = /\bstring\b(?!\[)|\bProjectDataValue\b|\bSQLOutputValue\b/u;

const isTextOf = ({ type }: ts.ParameterDeclaration): boolean => type === undefined || IS_TEXT.test(type.getText());

/** The names of `names` that `source` can call, by file: its own functions, and what it imports. */
function knownIn(source: Source, names: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  const imports = [...source.text.matchAll(/^import\s([^;]*)\sfrom\s"[./]*([^"]*)\.js";/gmu)];
  const imported = imports.flatMap(([, list, module]) =>
    (list!.match(/\w+/gu) ?? []).filter((name) =>
      [...(names.get(name) ?? [])].some((file) => file.endsWith(`/${module}.ts`)),
    ),
  );
  const own = [...names].flatMap(([name, files]) => (files.has(source.file) ? [name] : []));
  return new Set([...own, ...imported]);
}

/**
 * Every function that reads a JSON text given to it, with the files that have one of its name: it hands a parameter of
 * its own on to `JSON.parse`, to `decode` or to another such function, in the place where that one takes the text.
 */
function readersOfGivenText(sources: readonly Source[]): Map<string, Set<string>> {
  const handed: Array<{ source: Source; name: string; place: number; to: string; index: number }> = [];
  for (const source of sources)
    walk(source, (node) => {
      const to = calledName(node);
      if (to === undefined || !ts.isCallExpression(node)) return;
      for (let at: ts.Node = node.parent; at; at = at.parent) {
        if (!ts.isFunctionLike(at)) continue;
        const name = nameOf(at) ?? nameOf(at.parent);
        const own = at.parameters.map((each) => (isTextOf(each) ? each.name.getText() : ""));
        node.arguments.forEach((given, index) => {
          const place = ts.isIdentifier(given) ? own.indexOf(given.text) : -1;
          if (name !== undefined && place >= 0) handed.push({ source, name, place, to, index });
        });
      }
    });
  const found = new Map<string, Set<string>>();
  const places = new Set(["JSON.parse 0", "decode 1"]);
  for (let size = 0; size !== places.size;) {
    size = places.size;
    for (const { source, name, place, to, index } of handed) {
      if (!places.has(`${to} ${index}`)) continue;
      if (found.has(to) && !knownIn(source, found).has(to)) continue;
      places.add(`${name} ${place}`);
      found.set(name, (found.get(name) ?? new Set()).add(source.file));
    }
  }
  return found;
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

/** One function that reads stored JSON: in TypeScript or in SQL, how often, and the columns its reads name themselves. */
export interface ReadPlace {
  readonly place: string;
  readonly how: "ts" | "sql";
  readonly reads: number;
  /** Without their tables: a read says `row.tags_json` of whatever row it is given. */
  readonly names: readonly string[];
}

/** What a JSON function of a statement is given, up to its comma or its end. */
const SQL_INPUT = /\bjsonb?_(?:each|tree|extract|type|array_length|valid)\s*\(\s*([\w.]+)|([\w.]+)\s*->/g;
/** A constant or a function that is a piece of a statement. */
const SQL_PIECE = /^[A-Z][A-Z0-9_]*$|Sql$/u;

const DEFINITIONS = /\/(?:schema-migrations|database-schema)\.ts$/u;

/** Whether an identifier uses what it names, and does not declare, import or export it. */
function isUse(node: ts.Node): node is ts.Identifier {
  if (!ts.isIdentifier(node)) return false;
  const { parent } = node;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isTypeQueryNode(parent)) return false;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === node;
  return (parent as { name?: ts.Node }).name !== node;
}

const sqlOf = (node: ts.Node): string => (literalText(node) ?? "").replace(/--[^\n]*/g, "");

/** Every piece of a statement that reads stored JSON itself or through another piece. */
function readingPieces(sources: readonly Source[]): Set<string> {
  const pieces = sqlReaders(sources);
  const uses = new Map<string, Set<string>>();
  for (const source of sources)
    walk(source, (node, owner) => {
      const [name = ""] = owner.split(".");
      // What defines the tables names every column; the statements that read one stand elsewhere.
      if (!SQL_PIECE.test(name) || DEFINITIONS.test(source.file)) return;
      if (sqlOf(node).search(SQL_READ) >= 0) pieces.add(name);
      if (isUse(node)) uses.set(name, (uses.get(name) ?? new Set()).add(node.text));
    });
  for (let size = -1; size !== pieces.size;) {
    size = pieces.size;
    for (const [name, used] of uses) if ([...used].some((each) => pieces.has(each))) pieces.add(name);
  }
  return pieces;
}

/** Every function of `sources` that reads stored JSON, with the columns of `columns` its reads name. */
export function scanReadPlaces(sources: readonly Source[], columns: ReadonlySet<string>): ReadPlace[] {
  const storage = sources.filter(({ file }) => file.startsWith("packages/storage/"));
  const shared = readerHelpers(sources, SHARED_READERS, /^$/u);
  const helpers = new Set([...readerHelpers(storage), ...shared]);
  const ofText = readersOfGivenText(storage);
  const pieces = readingPieces(storage);
  const found = new Map<string, { place: string; how: "ts" | "sql"; reads: number; names: Set<string> }>();
  for (const source of sources) {
    const isStorage = source.file.startsWith("packages/storage/");
    const file = source.file.replace(/^packages\/storage\/src\/|^(?:packages|apps)\//u, "");
    // Outside the storage a `JSON.parse` is of a text from elsewhere, each listed in `stored-direct-reads.test.ts`.
    const called = (node: ts.Node) => {
      const name = calledName(node) ?? "";
      return isStorage || SHARED_READERS.test(source.file) || name !== "JSON.parse" ? name : "";
    };
    const readers = isStorage ? new Set([...helpers, ...knownIn(source, ofText)]) : shared;
    walk(source, (node, owner) => {
      const add = (how: "ts" | "sql", reads: number, text: string): void => {
        if (reads === 0) return;
        const key = `${how} ${file} ${owner}`;
        const place = found.get(key) ?? { place: `${file} ${owner}`, how, reads: 0, names: new Set<string>() };
        place.reads += reads;
        for (const [name] of text.matchAll(/\w+/gu)) if (columns.has(name)) place.names.add(name);
        found.set(key, place);
      };
      const given = (call: ts.Node) =>
        ts.isCallExpression(call) ? call.arguments.map((each) => each.getText()).join(" ") : "";
      if (readers.has(called(node))) add("ts", 1, given(node));
      if (!isStorage) return;
      if (isUse(node) && pieces.has(node.text) && owner.split(".").at(-1) !== node.text)
        add("sql", 1, given(node.parent));
      const sql = sqlOf(node);
      const inputs = [...sql.matchAll(SQL_INPUT)].map(([, input, left]) => input ?? left);
      add("sql", sql.match(SQL_READ)?.length ?? 0, inputs.join(" "));
    });
  }
  return [...found.values()]
    .map(({ names, ...place }) => ({ ...place, names: [...names].sort() }))
    .sort((a, b) => (`${a.place} ${a.how}` < `${b.place} ${b.how}` ? -1 : 1));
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
const GUARD = /\b(?:storedCaseSql|detailsCaseSql|storedEntriesSql|storedCountSql|citesSessionsSql)\b/;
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
const ONE_ANSWER = new Set(["withoutWord", "knownSections", "filesIn"]);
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
