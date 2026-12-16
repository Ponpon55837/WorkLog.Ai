// What a source file does when it is loaded, read from its syntax tree: whether it exports anything and which files it loads,
// wherever in the file the load stands. A comment or a string is not a node, so a `/*` inside a glob string cannot swallow
// code (RT9-L2). Walking the tree is O(file size).
import { posix } from "node:path";
import ts from "typescript";

export interface ModuleFacts {
  /** Any export declaration or exported statement, type-only ones included: a file that exports is a library. */
  exportsSomething: boolean;
  /**
   * The text, as written (whitespace collapsed), of every load whose argument is not a string literal, and of every use of a
   * loader that is not a direct call (`require.call`, a copy, a destructuring, an argument): a load point is (file, this text).
   * `""` is a load with no argument.
   */
  computed: string[];
  /**
   * Every specifier the file loads, by a static import or re-export, `import()`, `require()` or a `createRequire` function: the
   * literal, or the relative literals inside `new URL("<literal>", import.meta.url)`, `pathToFileURL(resolve(dir, "<literal>"))`
   * or a `const` that holds one.
   */
  loads: string[];
}

const SCRIPT_BLOCK = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
const SOURCE_EXTENSION = /\.(?:mjs|cjs|js|mts|cts|ts)$/;

const scriptKind = (file: string): ts.ScriptKind =>
  /\.(?:mjs|cjs|js)$/.test(file) ? ts.ScriptKind.JS : file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;

/** The code a file holds: itself, or the `<script>` blocks of a `.vue` component. */
export function sourceFilesOf(file: string, text: string): ts.SourceFile[] {
  const sources = file.endsWith(".vue") ? [...text.matchAll(SCRIPT_BLOCK)].map((match) => match[1] ?? "") : [text];
  return sources.map((source) => ts.createSourceFile(file, source, ts.ScriptTarget.ESNext, true, scriptKind(file)));
}

/** The statements of a file without the comments between them: what the thin-entry size rule measures. */
export function codeOf(file: string, text: string): string {
  return sourceFilesOf(file, text)
    .flatMap((source) => source.statements.map((statement) => statement.getText(source)))
    .join("\n");
}

const FILE_NAME = /\.\w+$/;

const isRelative = (specifier: string): boolean => specifier.startsWith("./") || specifier.startsWith("../");

const isStringLike = (node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral =>
  ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

/** `const a = <init>` bindings of the file: a load by `import(pathToFileURL(entry).href)` is followed to the literal in `entry`'s initializer. */
function constantInitializers(source: ts.SourceFile): Map<string, ts.Expression[]> {
  const initializers = new Map<string, ts.Expression[]>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
      initializers.set(node.name.text, [...(initializers.get(node.name.text) ?? []), node.initializer]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return initializers;
}

/**
 * A loader is a value that loads a module when it is called: `require`, a name bound to a `createRequire(...)` result, that
 * result itself, `x.require` (`module.require`), and vitest's `x.importActual` and `x.importMock`. A factory is `createRequire`
 * (imported from `node:module`, possibly renamed, or `x.createRequire`): its call makes a loader.
 * Rule: a loader or a factory may only be the callee of a direct call, and a `createRequire(...)` result may also be bound to a
 * name (which is then a loader). Every other use, `.call`, `.apply`, an alias copy, a destructuring, an argument, a stored value,
 * is a computed load at that place, so no way of holding a loader can hide a load, and a form that is not listed fails closed.
 */
const LOADER_PROPERTIES = new Set(["require", "importActual", "importMock"]);
const FACTORY_PROPERTY = "createRequire";

const MODULE_BUILTIN = /^(?:node:)?module$/;

/** `createRequire` as this file names it: imported from `node:module` (possibly renamed), or the bare name. */
function createRequireNames(source: ts.SourceFile): Set<string> {
  const names = new Set([FACTORY_PROPERTY]);
  for (const statement of source.statements)
    if (
      ts.isImportDeclaration(statement) &&
      isStringLike(statement.moduleSpecifier) &&
      MODULE_BUILTIN.test(statement.moduleSpecifier.text)
    ) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if ((element.propertyName ?? element.name).text === FACTORY_PROPERTY) names.add(element.name.text);
    }
  return names;
}

/** The expression of `(a, b)` and `(a)` that is the callee: the last operand. */
function calleeOf(expression: ts.Expression): ts.Expression {
  if (ts.isParenthesizedExpression(expression)) return calleeOf(expression.expression);
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.CommaToken)
    return calleeOf(expression.right);
  return expression;
}

/** The call a node is the callee of, through `(a)` and `(0, a)`. */
function calledBy(node: ts.Node): ts.CallExpression | undefined {
  let current = node;
  let parent = node.parent;
  while (
    ts.isParenthesizedExpression(parent) ||
    (ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.CommaToken &&
      parent.right === current)
  ) {
    current = parent;
    parent = parent.parent;
  }
  return ts.isCallExpression(parent) && parent.expression === current ? parent : undefined;
}

/** The name a node is bound to as `const name = node` or `name = node`. */
function boundName(node: ts.Node): string | undefined {
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name))
    return parent.name.text;
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.right === node &&
    ts.isIdentifier(parent.left)
  )
    return parent.left.text;
  return undefined;
}

/** An identifier that reads a binding: not a property name, a declared name, an assignment target or a type position. */
function isValueReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isExportSpecifier(parent)) return true;
  if (ts.isImportSpecifier(parent) && parent.propertyName === node) return false;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return false;
  if ("name" in parent && parent.name === node) return false;
  if (ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent) || ts.isTypeReferenceNode(parent)) return false;
  return !(
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.left === node
  );
}

type Held = "loader" | "factory";

/** What a node is, when it holds a loader or a factory: a name, a property `x.require`, or the call `createRequire(...)`. */
function heldBy(node: ts.Node, loaders: Set<string>, creators: Set<string>): Held | undefined {
  if (ts.isIdentifier(node) && isValueReference(node))
    return loaders.has(node.text) ? "loader" : creators.has(node.text) ? "factory" : undefined;
  const property = ts.isPropertyAccessExpression(node)
    ? node.name.text
    : ts.isElementAccessExpression(node) && isStringLike(node.argumentExpression)
      ? node.argumentExpression.text
      : undefined;
  if (property !== undefined)
    return LOADER_PROPERTIES.has(property) ? "loader" : property === FACTORY_PROPERTY ? "factory" : undefined;
  if (ts.isCallExpression(node) && heldBy(calleeOf(node.expression), loaders, creators) === "factory") return "loader";
  return undefined;
}

/** Names bound to a `createRequire(...)` result: calling one loads a module like `require` does. */
function requireAliases(source: ts.SourceFile, creators: Set<string>): Set<string> {
  const names = new Set(["require"]);
  const visit = (node: ts.Node): void => {
    const name = ts.isCallExpression(node) && heldBy(node, names, creators) === "loader" ? boundName(node) : undefined;
    if (name) names.add(name);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/**
 * The targets an expression names: the literal itself (a package name or a path), or a relative literal inside
 * `new URL("<literal>", import.meta.url)`, `pathToFileURL(resolve(dir, "<literal>"))`, or a `const` that holds one. Nothing found
 * means the target is not a literal. A string in a larger expression that is not a relative file name (`resolve(dir, "dist")`,
 * `"../.."`) is a part of a path, not the target.
 */
function literalPaths(
  expression: ts.Node,
  constants: Map<string, ts.Expression[]>,
  whole = true,
  seen = new Set<string>(),
): string[] {
  if (isStringLike(expression))
    return whole || (isRelative(expression.text) && FILE_NAME.test(expression.text)) ? [expression.text] : [];
  if (ts.isIdentifier(expression)) {
    if (seen.has(expression.text)) return [];
    seen.add(expression.text);
    return (constants.get(expression.text) ?? []).flatMap((initializer) =>
      literalPaths(initializer, constants, whole, seen),
    );
  }
  return collectChildren(expression, constants, seen);
}

function collectChildren(node: ts.Node, constants: Map<string, ts.Expression[]>, seen: Set<string>): string[] {
  const paths: string[] = [];
  ts.forEachChild(node, (child) => {
    paths.push(...literalPaths(child, constants, false, seen));
  });
  return paths;
}

/** moduleFacts of a file, once: keyed by path, valid while the text is the one it was read from. */
const factsCache = new Map<string, { text: string; facts: ModuleFacts }>();

/** `parsed` is the file's syntax tree when the caller has parsed it already, so the file is parsed once. */
export function moduleFacts(file: string, text: string, parsed?: ts.SourceFile[]): ModuleFacts {
  const cached = factsCache.get(file);
  if (cached?.text === text) return cached.facts;
  const facts = readFacts(parsed ?? sourceFilesOf(file, text));
  factsCache.set(file, { text, facts });
  return facts;
}

function readFacts(sources: ts.SourceFile[]): ModuleFacts {
  const facts: ModuleFacts = { exportsSomething: false, computed: [], loads: [] };
  for (const source of sources) {
    const constants = constantInitializers(source);
    const creators = createRequireNames(source);
    const loaders = requireAliases(source, creators);
    const text = (node: ts.Node): string => node.getText(source).replace(/\s+/g, " ");
    const computed = (node: ts.Node): void => {
      facts.computed.push(text(node));
    };
    for (const statement of source.statements)
      if (
        ts.isExportDeclaration(statement) ||
        ts.isExportAssignment(statement) ||
        (ts.canHaveModifiers(statement) &&
          ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))
      )
        facts.exportsSomething = true;
    const loadBy = (call: ts.CallExpression): void => {
      const argument = call.arguments[0];
      if (!argument) facts.computed.push("");
      else if (!isStringLike(argument)) computed(argument);
      if (argument) facts.loads.push(...literalPaths(argument, constants));
    };
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && isStringLike(node.moduleSpecifier))
        facts.loads.push(node.moduleSpecifier.text);
      else if (
        ts.isExportDeclaration(node) &&
        !node.isTypeOnly &&
        node.moduleSpecifier &&
        isStringLike(node.moduleSpecifier)
      )
        facts.loads.push(node.moduleSpecifier.text);
      else if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        isStringLike(node.moduleReference.expression)
      )
        facts.loads.push(node.moduleReference.expression.text);
      else if (ts.isCallExpression(node) && calleeOf(node.expression).kind === ts.SyntaxKind.ImportKeyword)
        loadBy(node);
      // A loader or a factory is only ever a direct callee; a `createRequire(...)` result may also be bound to a name.
      const held = heldBy(node, loaders, creators);
      if (held) {
        const call = calledBy(node);
        if (call) {
          if (held === "loader") loadBy(call);
        } else if (!(held === "loader" && ts.isCallExpression(node) && boundName(node))) computed(node);
      }
      if (ts.isBindingElement(node) && !ts.isArrayBindingPattern(node.parent)) {
        const property = (node.propertyName ?? node.name).getText(source);
        if (LOADER_PROPERTIES.has(property) || property === FACTORY_PROPERTY) computed(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return facts;
}

const withoutExtension = (path: string): string => path.replace(SOURCE_EXTENSION, "");

export interface LoadEdge {
  from: string;
  to: string;
}

/** A load whose argument is not a string literal, at one place in one file: the unit a declaration names. */
export interface ComputedLoad {
  file: string;
  /** The argument as written, whitespace collapsed. */
  argument: string;
}

export interface UnresolvedLoad {
  from: string;
  specifier: string;
}

export interface LoadGraph {
  /** E: scripts that run their work when they are loaded, a script that exports nothing. */
  runOnLoad: string[];
  edges: LoadEdge[];
  /** {(a, b) : b ∈ E ∧ a ∉ E}: the loads that start a program inside a file that is not one. */
  launches: LoadEdge[];
  /** {(a, text) : a ∈ scripts ∖ E, a has a load whose argument is not a string literal, or a use of a loader that is not a direct call, written `text`}. */
  computed: ComputedLoad[];
  /** Relative specifiers, and names of workspace packages, that name no tracked file and no asset. */
  unresolved: UnresolvedLoad[];
}

interface WorkspacePackage {
  directory: string;
  main?: string;
  exports?: unknown;
}

/** The files an `exports` target names: every string in it, for any condition but `types`; `*` is replaced by the matched part. */
function exportLeaves(target: unknown, star: string): string[] {
  if (typeof target === "string") return [target.replace("*", star)];
  if (Array.isArray(target)) return target.flatMap((entry) => exportLeaves(entry, star));
  if (target && typeof target === "object")
    return Object.entries(target).flatMap(([condition, entry]) =>
      condition === "types" ? [] : exportLeaves(entry, star),
    );
  return [];
}

/**
 * The files a workspace package's subpath names (`"."`, `"./run"`): an exact `exports` key, else the one `*` pattern that
 * matches, else `exports` read as the target of `"."`, else `main`. Every condition counts: the edge set is the union.
 */
function packageFiles(entry: WorkspacePackage, subpath: string): string[] {
  const exported = entry.exports;
  const subpaths = exported && typeof exported === "object" && !Array.isArray(exported) ? Object.keys(exported) : [];
  const conditional = subpaths.length > 0 && subpaths.every((key) => key.startsWith("."));
  const targets = conditional ? (exported as Record<string, unknown>) : { ".": exported ?? entry.main };
  if (subpath in targets) return exportLeaves(targets[subpath], "");
  for (const [key, target] of Object.entries(targets)) {
    const [before = "", after = ""] = key.split("*");
    if (key.includes("*") && subpath.startsWith(before) && subpath.endsWith(after) && subpath.length >= key.length - 1)
      return exportLeaves(target, subpath.slice(before.length, subpath.length - after.length));
  }
  return exported === undefined && subpath !== "." ? [subpath.slice(2)] : [];
}

/** The workspace packages by name, from their `package.json` (path → text). */
function workspacePackages(manifests: ReadonlyMap<string, string>): Map<string, WorkspacePackage> {
  const packages = new Map<string, WorkspacePackage>();
  for (const [path, text] of manifests) {
    const manifest = JSON.parse(text) as { name?: string; main?: string; exports?: unknown };
    if (manifest.name)
      packages.set(manifest.name, { directory: posix.dirname(path), main: manifest.main, exports: manifest.exports });
  }
  return packages;
}

/** `@scope/name/sub` is the package `@scope/name`, `name/sub` the package `name`. */
const packageName = (specifier: string): string => specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");

const ASSET_EXTENSION = /\.(?:json|css|scss|svg|png|jpe?g|ico|node|wasm|md|txt|html|sql|ya?ml)$/;

/**
 * The load graph of a set of files (path → text), and the sets the invariants are written over. With E = {scripts that export
 * nothing}, every load a→b, wherever in a it stands, satisfies
 *   b ∈ E ⇒ a ∈ E ∨ (a, b) ∈ Launch,
 * the declared set, so `launches` equals Launch. A load whose argument is not a literal (`computed`) is a set that is declared too.
 * Every specifier that is a relative path or a workspace package's name must name a tracked file or an asset (`unresolved`); a
 * stem that names two source files (`e.mjs` and `e.ts`) names none, so it is unresolved too.
 * The files are the sources and the `package.json` of the workspace packages, which say which file a package name is.
 * `isScript` says which files can be in E (not tests, type declarations, components).
 * A target is looked up by its path tails in a hash of the tracked files' paths without extension: `dist/X.js` is X's source under
 * `src/`, and a packaged layout (`libexec/`, `server/`) is a prefix the tails drop. Cost: one parse per file and one walk, then
 * O(path depth) lookups per load.
 */
export function loadGraph(files: ReadonlyMap<string, string>, isScript: (file: string) => boolean): LoadGraph {
  const sources = new Map([...files].filter(([file]) => SOURCE_EXTENSION.test(file) || file.endsWith(".vue")));
  const packages = workspacePackages(new Map([...files].filter(([file]) => /(?:^|\/)package\.json$/.test(file))));
  const facts = new Map([...sources].map(([file, text]) => [file, moduleFacts(file, text)] as const));
  const bySuffix = new Map<string, string[]>();
  const indexed = new Set([...sources.keys()].filter((file) => SOURCE_EXTENSION.test(file)));
  for (const file of indexed) {
    const segments = withoutExtension(file).split("/");
    for (let start = 0; start < segments.length; start++) {
      const suffix = segments.slice(start).join("/");
      bySuffix.set(suffix, [...(bySuffix.get(suffix) ?? []), file]);
    }
  }
  // The longest tail of the target that names a file: the path itself, else without a layout prefix (`libexec/`, `server/`),
  // `dist/` read as `src/`. A tail that names several files and none of them exactly is ambiguous and names none; a path with its extension that is a source file names it first.
  const lookup = (stem: string): string | undefined => {
    const segments = stem.split("/");
    for (let start = 0; start < segments.length; start++) {
      const tail = segments.slice(start).join("/");
      for (const candidate of [tail, tail.replace(/(^|\/)dist\//, "$1src/")])
        for (const path of [candidate, `${candidate}/index`]) {
          const named = bySuffix.get(path) ?? [];
          const exact = named.filter((file) => withoutExtension(file) === path);
          if (exact.length + named.length > 0)
            return exact.length === 1 ? exact[0] : named.length === 1 ? named[0] : undefined;
        }
    }
    return undefined;
  };
  /** The tracked files a specifier loads, or `undefined` for a package that is not a workspace package. */
  const targetsOf = (from: string, specifier: string): { paths: string[]; found: string[] } | undefined => {
    let paths: string[];
    if (isRelative(specifier)) paths = [posix.resolve("/", posix.dirname(from), specifier).slice(1)];
    else {
      const entry = packages.get(packageName(specifier));
      if (!entry) return undefined;
      paths = packageFiles(entry, `.${specifier.slice(packageName(specifier).length)}`).map((file) =>
        posix.join(entry.directory, file),
      );
    }
    const found = paths.flatMap((path) => (indexed.has(path) ? [path] : (lookup(withoutExtension(path)) ?? [])));
    return { paths, found };
  };

  const scripts = [...sources.keys()].filter(isScript);
  const runOnLoad = scripts.filter((file) => !facts.get(file)?.exportsSomething).sort();
  const running = new Set(runOnLoad);
  const edges: LoadEdge[] = [];
  const unresolved: UnresolvedLoad[] = [];
  for (const [from, fact] of facts)
    for (const specifier of new Set(fact.loads)) {
      const targets = targetsOf(from, specifier);
      if (!targets) continue;
      for (const to of new Set(targets.found)) if (to !== from) edges.push({ from, to });
      const named = targets.paths.some((path) => files.has(path) || ASSET_EXTENSION.test(path));
      if (targets.found.length === 0 && !named) unresolved.push({ from, specifier });
    }
  return {
    runOnLoad,
    edges,
    launches: edges.filter((edge) => running.has(edge.to) && !running.has(edge.from)),
    computed: scripts
      .filter((file) => !running.has(file))
      .flatMap((file) => (facts.get(file)?.computed ?? []).map((argument) => ({ file, argument }))),
    unresolved,
  };
}
