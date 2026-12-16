// What a source file does when it is loaded, read from its syntax tree: whether it exports anything and which files it loads,
// wherever in the file the load stands. A comment or a string is not a node, so a `/*` inside a glob string cannot swallow
// code (RT9-L2). Walking the tree is O(file size).
import { posix } from "node:path";
import ts from "typescript";

export interface ModuleFacts {
  /** Any export declaration or exported statement, type-only ones included: a file that exports is a library. */
  exportsSomething: boolean;
  /**
   * The argument, as written (whitespace collapsed), of every load whose argument is not a string literal: a load point is
   * (file, this text). `""` is a load with no argument.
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
function sourceFilesOf(file: string, text: string): ts.SourceFile[] {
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

/** `x.require(...)`, and vitest's `vi.importActual(...)` and `vi.importMock(...)`, load the module their argument names. */
const LOADER_METHODS = new Set(["require", "importActual", "importMock"]);

const MODULE_BUILTIN = /^(?:node:)?module$/;

/** `createRequire` as this file names it: imported from `node:module` (possibly renamed), or the bare name. */
function createRequireNames(source: ts.SourceFile): Set<string> {
  const names = new Set(["createRequire"]);
  for (const statement of source.statements)
    if (
      ts.isImportDeclaration(statement) &&
      isStringLike(statement.moduleSpecifier) &&
      MODULE_BUILTIN.test(statement.moduleSpecifier.text)
    ) {
      const bindings = statement.importClause?.namedBindings;
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          if ((element.propertyName ?? element.name).text === "createRequire") names.add(element.name.text);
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

/** `createRequire(...)`, `cr(...)` for a renamed import, or `module.createRequire(...)`. */
function isCreateRequireCall(node: ts.Node, names: Set<string>): boolean {
  if (!ts.isCallExpression(node)) return false;
  const callee = calleeOf(node.expression);
  return (
    (ts.isIdentifier(callee) && names.has(callee.text)) ||
    (ts.isPropertyAccessExpression(callee) && callee.name.text === "createRequire")
  );
}

/** Names bound to the result of a `createRequire` call, by a declaration or an assignment: calling one loads a module like `require` does. */
function requireAliases(source: ts.SourceFile, creators: Set<string>): Set<string> {
  const names = new Set(["require"]);
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isCreateRequireCall(node.initializer, creators)
    )
      names.add(node.name.text);
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) &&
      isCreateRequireCall(node.right, creators)
    )
      names.add(node.left.text);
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

export function moduleFacts(file: string, text: string): ModuleFacts {
  const cached = factsCache.get(file);
  if (cached?.text === text) return cached.facts;
  const facts = readFacts(file, text);
  factsCache.set(file, { text, facts });
  return facts;
}

function readFacts(file: string, text: string): ModuleFacts {
  const facts: ModuleFacts = { exportsSomething: false, computed: [], loads: [] };
  for (const source of sourceFilesOf(file, text)) {
    const constants = constantInitializers(source);
    const creators = createRequireNames(source);
    const loaders = requireAliases(source, creators);
    for (const statement of source.statements)
      if (
        ts.isExportDeclaration(statement) ||
        ts.isExportAssignment(statement) ||
        (ts.canHaveModifiers(statement) &&
          ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword))
      )
        facts.exportsSomething = true;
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
      else if (ts.isCallExpression(node)) {
        const callee = calleeOf(node.expression);
        const loads =
          callee.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(callee) && loaders.has(callee.text)) ||
          (ts.isPropertyAccessExpression(callee) && LOADER_METHODS.has(callee.name.text)) ||
          isCreateRequireCall(callee, creators);
        const argument = node.arguments[0];
        if (loads && (!argument || !isStringLike(argument)))
          facts.computed.push(argument ? argument.getText(source).replace(/\s+/g, " ") : "");
        if (loads && argument) facts.loads.push(...literalPaths(argument, constants));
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
  /** {(a, argument) : a ∈ scripts ∖ E, a has a load whose argument is not a string literal, written `argument`}. */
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
      const named = targets.paths.some((path) => (files.has(path) && !indexed.has(path)) || ASSET_EXTENSION.test(path));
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
