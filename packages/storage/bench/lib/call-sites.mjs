// Every place product code hands SQL to SQLite, found in the source (docs/testing.md, "每一句查詢都有情境").
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, URL } from "node:url";
import ts from "typescript";

/**
 * @typedef {object} CallSite
 * @property {string} key file, function and a hash of the statement's shape (`sentenceShape`), and `~2` for the second of one shape in one function
 * @property {string} file from the repository root, with `/`
 * @property {number} line 1-based, of the called name
 * @property {number} column 1-based
 * @property {"prepare" | "exec"} method how the text reaches SQLite, through a wrapper or not
 * @property {string} shape
 * @property {ts.Expression | undefined} sql the argument that holds the text; none where a wrapper builds it from its caller's rules
 */
/**
 * @typedef {object} Scan
 * @property {CallSite[]} sites
 * @property {string[]} wrappers `file#function` of every function that takes its text from its caller
 * @property {Set<string>} passages `file:line:column` of the calls inside wrappers: the site is a frame further out
 * @property {ts.TypeChecker} checker
 */

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));

/** @param {string} directory @returns {string[]} */
function sourcesUnder(directory) {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
    .map((file) => join(directory, file));
}

/** The read probe is run by tests and benches alone; its statements are its own. */
const PROBE = join("query", "read-probe.ts");

/** The TypeScript sources of every package and app that ships. @param {string} [root] @returns {string[]} */
export function productSources(root = repositoryRoot) {
  return ["packages", "apps"]
    .flatMap((group) => readdirSync(join(root, group)).map((name) => join(root, group, name, "src")))
    .filter((source) => existsSync(source) && statSync(source).isDirectory())
    .flatMap(sourcesUnder)
    .filter((file) => !file.endsWith(PROBE))
    .sort();
}

/** The expression under casts and parentheses, which change no text. @param {ts.Expression} node @returns {ts.Expression} */
export function bare(node) {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
  )
    node = node.expression;
  return node;
}

/** The declaration a name or property stands for, through imports. @param {ts.TypeChecker} checker @param {ts.Node} node */
export function declarationOf(checker, node) {
  let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  const declaration = symbol?.valueDeclaration;
  return declaration && ts.isShorthandPropertyAssignment(declaration)
    ? checker.getShorthandAssignmentValueSymbol(declaration)?.valueDeclaration
    : declaration;
}

/** The value a constant is declared with. @param {ts.TypeChecker} checker @param {ts.Expression} node */
export function initializerOf(checker, node) {
  const declaration = declarationOf(checker, node);
  if (!declaration) return undefined;
  const constant =
    ts.isPropertyAssignment(declaration) ||
    (ts.isVariableDeclaration(declaration) && ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const);
  return constant ? /** @type {ts.PropertyAssignment} */ (declaration).initializer : undefined;
}

/** What a hole is filled from, without its arguments: an alias passed to a builder is not the statement's shape. */
function holeName(/** @type {ts.Expression} */ node) {
  const expression = bare(node);
  if (ts.isCallExpression(expression)) return holeName(expression.expression);
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return ts.isIdentifier(expression) ? expression.text : "…";
}

/**
 * The text as written, each hole as `${name}`. A name that is the whole text is replaced by what it was declared with;
 * a constant inside a longer text stays a hole, so widening a shared column list renames no site.
 * @param {ts.TypeChecker} checker
 * @param {ts.Expression} node
 * @returns {string}
 */
function writtenText(checker, node) {
  const expression = bare(node);
  if (ts.isStringLiteralLike(expression)) return expression.text;
  if (ts.isTemplateExpression(expression))
    return (
      expression.head.text +
      expression.templateSpans.map((span) => `\${${holeName(span.expression)}}${span.literal.text}`).join("")
    );
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken)
    return writtenText(checker, expression.left) + writtenText(checker, expression.right);
  if (ts.isConditionalExpression(expression))
    return `${writtenText(checker, expression.whenTrue)} | ${writtenText(checker, expression.whenFalse)}`;
  const value =
    ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression)
      ? initializerOf(checker, expression)
      : undefined;
  return value ? writtenText(checker, value) : `\${${holeName(expression)}}`;
}

const TOKEN = /'(?:[^']|'')*'|"[^"]*"|`[^`]*`|\$\{[^}]*\}|\?\d+|[A-Za-z_]\w*|\d+(?:\.\d+)?|\S/g;
const NAME = /^[A-Za-z_]\w*$/;
/** Words that can follow a table and are not its alias. */
const KEYWORD =
  /^(?:on|using|where|group|having|order|limit|window|union|intersect|except|join|cross|inner|left|right|full|outer|natural|indexed|not|from|as|select|values|set|returning|and|or|default|do|strict|without)$/;

/** The names `tokens` gives itself: a qualifier (`s.`), an `AS x`, and the word after a table. @param {string[]} tokens */
function givenNames(tokens) {
  const names = new Set();
  tokens.forEach((token, index) => {
    if (!NAME.test(token) || KEYWORD.test(token)) return;
    const [before, twoBefore] = [tokens[index - 1] ?? "", tokens[index - 2] ?? ""];
    const afterTable = /^(?:from|join|update|into)$/.test(twoBefore) && (NAME.test(before) || before.startsWith("$"));
    if (tokens[index + 1] === "." || before === "as" || afterTable) names.add(token);
  });
  return names;
}

/**
 * The shape two spellings of one statement share: comments, spacing, letter case, the names a statement gives itself
 * (with or without `AS`) and the length of an `IN` list count for nothing.
 * @param {string} text
 * @returns {string}
 */
export function sentenceShape(text) {
  const tokens = (text.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ").match(TOKEN) ?? []).map((token) =>
    /^['"`$]/.test(token) ? token : token.startsWith("?") ? "?" : token.toLowerCase(),
  );
  const given = givenNames(tokens);
  /** @type {Map<string, string>} */
  const renamed = new Map();
  const shape = tokens.map((token, index) => {
    const called = tokens[index + 1] === "(" || /^(?:from|join|update|into)$/.test(tokens[index - 1] ?? "");
    if (!given.has(token) || called) return token;
    if (!renamed.has(token)) renamed.set(token, `n${renamed.size + 1}`);
    return /** @type {string} */ (renamed.get(token));
  });
  return shape
    .filter((token) => token !== "as")
    .join(" ")
    .replace(/\bin \( (?!select\b|with\b|values\b)[^()]*\)/g, "in (?)");
}

/** @param {ts.Node} node @returns {string | undefined} */
function ownName(node) {
  if (ts.isConstructorDeclaration(node)) return "constructor";
  const named = /** @type {{ name?: ts.Node }} */ (/** @type {unknown} */ (node)).name;
  return named && (ts.isIdentifier(named) || ts.isPrivateIdentifier(named) || ts.isStringLiteral(named))
    ? named.text
    : undefined;
}

/** The named classes, functions, methods and function-valued constants around `node`, outermost first. @param {ts.Node} node */
function functionPath(node) {
  const names = [];
  for (let up = node.parent; up; up = up.parent) {
    const holder =
      (ts.isVariableDeclaration(up) || ts.isPropertyAssignment(up) || ts.isPropertyDeclaration(up)) &&
      up.initializer &&
      ts.isFunctionLike(bare(up.initializer));
    if (holder || ts.isFunctionLike(up) || ts.isClassLike(up)) names.unshift(ownName(up));
  }
  return names.filter((name) => name !== undefined).join(".") || "(module)";
}

/**
 * The parameter `node` takes its text from: named by it, declared from it, or returned by a call of it.
 * @param {ts.TypeChecker} checker
 * @param {ts.Expression} node
 * @returns {ts.ParameterDeclaration | undefined}
 */
function parameterBehind(checker, node) {
  const expression = bare(node);
  if (ts.isCallExpression(expression)) return parameterBehind(checker, expression.expression);
  if (!ts.isIdentifier(expression)) return undefined;
  /** @type {ts.Node | undefined} */
  let declaration = declarationOf(checker, expression);
  while (declaration && ts.isBindingElement(declaration)) declaration = declaration.parent.parent;
  if (!declaration) return undefined;
  if (ts.isParameter(declaration)) return declaration;
  return ts.isVariableDeclaration(declaration) && declaration.initializer
    ? parameterBehind(checker, declaration.initializer)
    : undefined;
}

/** Where a call names what it calls, which is the position a stack frame reports. @param {ts.CallExpression} call */
function calledName(call) {
  const callee = bare(call.expression);
  return ts.isPropertyAccessExpression(callee) ? callee.name : callee;
}

/** The declaration of what a call calls, read off the callee's type: no argument is checked. */
function calleeSignature(/** @type {ts.TypeChecker} */ checker, /** @type {ts.CallExpression} */ call) {
  return checker.getNonNullableType(checker.getTypeAtLocation(call.expression)).getCallSignatures()[0]?.declaration;
}

/**
 * How a call hands SQL to a connection, if it does: a method `prepare` or `exec` that takes a string, on node:sqlite's
 * class or on any type a connection is passed as. Only `RegExp` has another.
 * @param {ts.TypeChecker} checker
 * @param {ts.CallExpression} call
 * @returns {"prepare" | "exec" | undefined}
 */
function sqliteMethod(checker, call) {
  const callee = bare(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return undefined;
  const name = callee.name.text;
  if (name !== "prepare" && name !== "exec") return undefined;
  const declaration = calleeSignature(checker, call);
  const owner = declaration?.parent;
  const first = declaration?.parameters[0];
  const takesText = first && ts.isParameter(first) && first.type?.kind === ts.SyntaxKind.StringKeyword;
  const pattern = owner && ts.isInterfaceDeclaration(owner) && owner.name.text === "RegExp";
  return takesText && !pattern ? name : undefined;
}

/**
 * The declaration callers of a wrapper resolve to: the function itself, or for one handed out as a value the
 * signature of the type it is handed out as.
 * @param {ts.TypeChecker} checker
 * @param {ts.SignatureDeclaration} wrapper
 */
function calledAs(checker, wrapper) {
  if (ts.isArrowFunction(wrapper) || ts.isFunctionExpression(wrapper))
    return checker.getContextualType(wrapper)?.getCallSignatures()[0]?.declaration ?? wrapper;
  if (!ts.isMethodDeclaration(wrapper) || !ts.isObjectLiteralExpression(wrapper.parent)) return wrapper;
  const member = checker.getContextualType(wrapper.parent)?.getProperty(wrapper.name.getText());
  const declaration = member?.valueDeclaration;
  return declaration && ts.isMethodSignature(declaration) ? declaration : wrapper;
}

/** @type {ts.CompilerOptions} */
const OPTIONS = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  strict: true,
  noEmit: true,
  skipLibCheck: true,
  typeRoots: [join(repositoryRoot, "node_modules", "@types")],
  types: ["node"],
};

/** The declaration files read so far, TypeScript's own and Node's: no source, so one parse serves every scan. */
const declarations = new Map();

/** @param {string[]} files */
function programOf(files) {
  const host = ts.createCompilerHost(OPTIONS);
  const read = host.getSourceFile;
  host.getSourceFile = (name, ...rest) => {
    if (!name.endsWith(".d.ts")) return read(name, ...rest);
    if (!declarations.has(name)) declarations.set(name, read(name, ...rest));
    return declarations.get(name);
  };
  return ts.createProgram(files, OPTIONS, host);
}

/**
 * Every call that hands SQL to SQLite. A call inside a wrapper (a function whose parameter is, or builds, the text)
 * is no site: the calls of the wrapper are, however many wrappers deep.
 * @param {string[]} [files]
 * @param {string} [root]
 * @returns {Scan}
 */
export function scanCallSites(files = productSources(), root = repositoryRoot) {
  const program = programOf(files);
  const checker = program.getTypeChecker();
  /** @type {Array<{ call: ts.CallExpression, source: ts.SourceFile }>} */
  const calls = [];
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`TypeScript did not read ${file}.`);
    const visit = (/** @type {ts.Node} */ node) => {
      if (ts.isCallExpression(node) && node.arguments.length > 0) calls.push({ call: node, source });
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  const named = (/** @type {ts.Node} */ node) =>
    `${relative(root, node.getSourceFile().fileName).replaceAll("\\", "/")}#${functionPath(node)}`;
  const position = (/** @type {ts.CallExpression} */ call, /** @type {ts.SourceFile} */ source) => {
    const { line, character } = source.getLineAndCharacterOfPosition(calledName(call).getStart(source));
    return { file: relative(root, source.fileName).replaceAll("\\", "/"), line: line + 1, column: character + 1 };
  };

  /** @type {Map<ts.CallExpression, { method: "prepare" | "exec", source: ts.SourceFile, sql: ts.Expression | undefined }>} */
  const found = new Map();
  /** @type {Set<string>} */
  const wrappers = new Set();
  /** @type {Set<string>} */
  const passages = new Set();
  /** @type {Set<ts.Node>} */
  const wrapped = new Set();
  const bySignature = Map.groupBy(calls, ({ call }) => calleeSignature(checker, call));
  /** @param {ts.CallExpression} call @param {ts.SourceFile} source @param {"prepare" | "exec"} method @param {ts.Expression | undefined} sql */
  const place = (call, source, method, sql) => {
    const parameter = sql && parameterBehind(checker, sql);
    if (!parameter) {
      found.set(call, { method, source, sql });
      return;
    }
    const wrapper = /** @type {ts.SignatureDeclaration} */ (parameter.parent);
    const signature = calledAs(checker, wrapper);
    const outer = bySignature.get(/** @type {any} */ (signature)) ?? [];
    // A callback that only the language calls (`texts.map((sql) => …)`) has no caller to go out to.
    if (outer.length === 0) {
      found.set(call, { method, source, sql });
      return;
    }
    const at = position(call, source);
    passages.add(`${at.file}:${at.line}:${at.column}`);
    wrappers.add(named(parameter));
    if (wrapped.has(signature)) return;
    wrapped.add(signature);
    const built = declarationOf(checker, bare(sql)) !== parameter;
    const index = wrapper.parameters.indexOf(parameter);
    for (const { call: caller, source: from } of outer)
      place(caller, from, method, built ? undefined : caller.arguments[index]);
  };
  for (const { call, source } of calls) {
    const method = sqliteMethod(checker, call);
    if (method) place(call, source, method, call.arguments[0]);
  }

  /** @type {Map<string, number>} */
  const seen = new Map();
  const sites = [...found]
    .map(([call, { method, source, sql }]) => ({
      ...position(call, source),
      method,
      sql,
      shape: sentenceShape(sql ? writtenText(checker, sql) : `\${${holeName(call)}}`),
      owner: named(call),
    }))
    .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column))
    .map(({ owner, ...site }) => {
      const key = `${owner}:${createHash("sha256").update(site.shape).digest("hex").slice(0, 10)}`;
      const place = (seen.get(key) ?? 0) + 1;
      seen.set(key, place);
      return { key: place === 1 ? key : `${key}~${place}`, ...site };
    });
  return { sites, wrappers: [...wrappers].sort(), passages, checker };
}
