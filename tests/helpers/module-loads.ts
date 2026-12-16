// What a source file does when it is loaded, read from its syntax tree: whether it exports anything, whether it asks "was I
// started?", and which files it loads. A comment or a string is not a node, so naming `import.meta.main` in either is no
// guard, and a `/*` inside a glob string cannot swallow code (RT9-L2). Walking the tree is O(file size).
import { posix } from "node:path";
import ts from "typescript";

export interface ModuleFacts {
  /** Any export declaration or exported statement, type-only ones included: a file that exports is a library. */
  exportsSomething: boolean;
  /** An `isMainModule(...)` call or an `import.meta.main` read: the file answers "was I started?". */
  guarded: boolean;
  /**
   * Every relative path the file loads, by a static import or re-export, `import()`, `require()` or a `createRequire` function.
   * `atLoad` is false when the load stands inside a function body: it runs when the function is called, not when the file is loaded.
   */
  loads: Array<{ specifier: string; atLoad: boolean }>;
}

const SCRIPT_BLOCK = /<script\b[^>]*>([\s\S]*?)<\/script>/g;
const SOURCE_EXTENSION = /\.(?:mjs|cjs|js|mts|cts|ts)$/;

const scriptKind = (file: string): ts.ScriptKind =>
  /\.(?:mjs|cjs|js)$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;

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

/** Names bound to the result of `createRequire(...)`: calling one loads a module like `require` does. */
function requireAliases(source: ts.SourceFile): Set<string> {
  const names = new Set(["require"]);
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      node.initializer.expression.text === "createRequire"
    )
      names.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/** The relative paths an expression is made of: a literal, `new URL("<literal>", import.meta.url)`, `pathToFileURL(resolve(dir, "<literal>"))`, or a `const` that holds one. */
function literalPaths(
  expression: ts.Node,
  constants: Map<string, ts.Expression[]>,
  seen = new Set<string>(),
): string[] {
  if (isStringLike(expression)) return isRelative(expression.text) ? [expression.text] : [];
  if (ts.isIdentifier(expression)) {
    if (seen.has(expression.text)) return [];
    seen.add(expression.text);
    return (constants.get(expression.text) ?? []).flatMap((initializer) => literalPaths(initializer, constants, seen));
  }
  return collectChildren(expression, constants, seen);
}

function collectChildren(node: ts.Node, constants: Map<string, ts.Expression[]>, seen: Set<string>): string[] {
  const paths: string[] = [];
  ts.forEachChild(node, (child) => {
    paths.push(...literalPaths(child, constants, seen));
  });
  return paths;
}

/** A node whose body runs when it is called, not when the file is loaded. */
const isFunctionLike = (node: ts.Node): boolean =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node) ||
  ts.isConstructorDeclaration(node) ||
  ts.isGetAccessorDeclaration(node) ||
  ts.isSetAccessorDeclaration(node);

export function moduleFacts(file: string, text: string): ModuleFacts {
  const facts: ModuleFacts = { exportsSomething: false, guarded: false, loads: [] };
  for (const source of sourceFilesOf(file, text)) {
    const constants = constantInitializers(source);
    const loaders = requireAliases(source);
    for (const statement of source.statements) {
      if (
        ts.isExportDeclaration(statement) ||
        ts.isExportAssignment(statement) ||
        ts.getCombinedModifierFlags(statement as ts.Declaration) & ts.ModifierFlags.Export
      )
        facts.exportsSomething = true;
    }
    let functionDepth = 0;
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && isStringLike(node.moduleSpecifier))
        facts.loads.push({ specifier: node.moduleSpecifier.text, atLoad: true });
      else if (
        ts.isExportDeclaration(node) &&
        !node.isTypeOnly &&
        node.moduleSpecifier &&
        isStringLike(node.moduleSpecifier)
      )
        facts.loads.push({ specifier: node.moduleSpecifier.text, atLoad: true });
      else if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        isStringLike(node.moduleReference.expression)
      )
        facts.loads.push({ specifier: node.moduleReference.expression.text, atLoad: true });
      else if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const loads =
          callee.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(callee) && loaders.has(callee.text)) ||
          (ts.isCallExpression(callee) &&
            ts.isIdentifier(callee.expression) &&
            callee.expression.text === "createRequire");
        const argument = node.arguments[0];
        if (loads && argument)
          for (const specifier of literalPaths(argument, constants))
            facts.loads.push({ specifier, atLoad: functionDepth === 0 });
        if (ts.isIdentifier(callee) && callee.text === "isMainModule") facts.guarded = true;
      } else if (
        ts.isPropertyAccessExpression(node) &&
        node.name.text === "main" &&
        ts.isMetaProperty(node.expression) &&
        node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
      )
        facts.guarded = true;
      const isFunction = isFunctionLike(node);
      if (isFunction) functionDepth += 1;
      ts.forEachChild(node, visit);
      if (isFunction) functionDepth -= 1;
    };
    visit(source);
  }
  return facts;
}

const withoutExtension = (path: string): string => path.replace(SOURCE_EXTENSION, "");

export interface LoadEdge {
  from: string;
  to: string;
  /** The load runs when the importer is loaded (not inside a function body). */
  atLoad: boolean;
}

export interface LoadGraph {
  /** Scripts that run their work when they are loaded: export nothing and have no `isMainModule` / `import.meta.main` guard. */
  runOnLoad: string[];
  edges: LoadEdge[];
  /** Load-time edges a→b where b runs on load and a does not: loading a would run b inside it. */
  violations: LoadEdge[];
}

/**
 * The load graph of a set of files (path → text), and the invariant on it: for every load-time edge a→b
 * (one that stands in no function body), `b ∈ runs-on-load ⇒ a ∈ runs-on-load`. An entry may start an entry at its top level
 * (start.mjs → server/dist/index.js); a library may load one only inside a function, where it runs when called
 * (standalone-cli.ts → mcp/dist/index.js).
 * `isScript` says which files can be run-on-load (not tests, type declarations, components). `dist/X.js` is X's source under `src/`, and `libexec/` is the packaged root.
 * Cost: one parse per file with a walk that counts the function nodes on the ancestor chain, O(file size); then O(edges).
 */
export function loadGraph(files: ReadonlyMap<string, string>, isScript: (file: string) => boolean): LoadGraph {
  const facts = new Map([...files].map(([file, text]) => [file, moduleFacts(file, text)] as const));
  const byStem = new Map<string, string>();
  for (const file of files.keys()) if (SOURCE_EXTENSION.test(file)) byStem.set(withoutExtension(file), file);
  const resolveTarget = (from: string, specifier: string): string | undefined => {
    // The nodes are git's paths (always `/`): the path algebra is posix on every platform (RT10-H1).
    const target = withoutExtension(posix.resolve("/", posix.dirname(from), specifier)).slice(1);
    // The packaged layout puts the built apps and packages under `libexec/` (scripts/standalone/work-intelligence.mjs).
    const inPackage = target.includes("libexec/")
      ? target.slice(target.lastIndexOf("libexec/") + "libexec/".length)
      : target;
    for (const candidate of [target, inPackage].flatMap((path) => [path, path.replace(/\/dist\//, "/src/")]))
      for (const path of [candidate, `${candidate}/index`]) {
        const found = byStem.get(path);
        if (found) return found;
      }
    return undefined;
  };

  const runOnLoad = [...files.keys()]
    .filter((file) => isScript(file) && !facts.get(file)?.exportsSomething && !facts.get(file)?.guarded)
    .sort();
  const edges: LoadEdge[] = [];
  for (const [from, fact] of facts)
    for (const { specifier, atLoad } of fact.loads) {
      const to = resolveTarget(from, specifier);
      if (to && to !== from) edges.push({ from, to, atLoad });
    }

  const running = new Set(runOnLoad);
  return {
    runOnLoad,
    edges,
    violations: edges.filter((edge) => edge.atLoad && running.has(edge.to) && !running.has(edge.from)),
  };
}
