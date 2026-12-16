// What a source file does when it is loaded, read from its syntax tree: whether it exports anything, whether it asks "was I
// started?", and which files it loads. A comment or a string is not a node, so naming `import.meta.main` in either is no
// guard, and a `/*` inside a glob string cannot swallow code (RT9-L2). Walking the tree is O(file size).
import { dirname, resolve } from "node:path";
import ts from "typescript";

export interface ModuleFacts {
  /** Any export declaration or exported statement, type-only ones included: a file that exports is a library. */
  exportsSomething: boolean;
  /** An `isMainModule(...)` call or an `import.meta.main` read: the file answers "was I started?". */
  guarded: boolean;
  /** Every relative path the file loads, by a static import or re-export, `import()`, `require()` or a `createRequire` function. */
  loads: Array<{ specifier: string; kind: "static" | "dynamic" }>;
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
    const visit = (node: ts.Node): void => {
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && isStringLike(node.moduleSpecifier))
        facts.loads.push({ specifier: node.moduleSpecifier.text, kind: "static" });
      else if (
        ts.isExportDeclaration(node) &&
        !node.isTypeOnly &&
        node.moduleSpecifier &&
        isStringLike(node.moduleSpecifier)
      )
        facts.loads.push({ specifier: node.moduleSpecifier.text, kind: "static" });
      else if (
        ts.isImportEqualsDeclaration(node) &&
        ts.isExternalModuleReference(node.moduleReference) &&
        isStringLike(node.moduleReference.expression)
      )
        facts.loads.push({ specifier: node.moduleReference.expression.text, kind: "static" });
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
          for (const specifier of literalPaths(argument, constants)) facts.loads.push({ specifier, kind: "dynamic" });
        if (ts.isIdentifier(callee) && callee.text === "isMainModule") facts.guarded = true;
      } else if (
        ts.isPropertyAccessExpression(node) &&
        node.name.text === "main" &&
        ts.isMetaProperty(node.expression) &&
        node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
      )
        facts.guarded = true;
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
  kind: "static" | "dynamic";
}

export interface LoadGraph {
  /** Scripts that run their work when they are loaded: export nothing and have no `isMainModule` / `import.meta.main` guard. */
  runOnLoad: string[];
  /** The run-on-load scripts and every file one of them loads by a delegating `import()` / `require()`, followed transitively. */
  startedByAScript: Set<string>;
  edges: LoadEdge[];
  /** Edges a→b where b runs on load and a is not started by a script: the importer would run b inside itself. */
  violations: LoadEdge[];
}

/**
 * The load graph of a set of files (path → text), and the invariant on it: for every load edge a→b,
 * `b ∈ runs-on-load ⇒ a ∈ started-by-a-script`. An entry may start an entry (start.mjs → server/dist/index.js), a file an entry
 * launches may start another entry (work-intelligence.mjs → standalone-cli.js → mcp/dist/index.js), a library may not.
 * `isScript` says which files can be run-on-load (not tests, type declarations, components). `dist/X.js` is X's source under `src/`, and `libexec/` is the packaged root.
 * Cost: one parse per file, then O(edges) to resolve and one breadth-first pass over the dynamic edges.
 */
export function loadGraph(files: ReadonlyMap<string, string>, isScript: (file: string) => boolean): LoadGraph {
  const facts = new Map([...files].map(([file, text]) => [file, moduleFacts(file, text)] as const));
  const byStem = new Map<string, string>();
  for (const file of files.keys()) if (SOURCE_EXTENSION.test(file)) byStem.set(withoutExtension(file), file);
  const resolveTarget = (from: string, specifier: string): string | undefined => {
    const target = withoutExtension(resolve("/", dirname(from), specifier)).slice(1);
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
    for (const { specifier, kind } of fact.loads) {
      const to = resolveTarget(from, specifier);
      if (to && to !== from) edges.push({ from, to, kind });
    }

  const delegates = new Map<string, string[]>();
  for (const edge of edges)
    if (edge.kind === "dynamic") delegates.set(edge.from, [...(delegates.get(edge.from) ?? []), edge.to]);
  const startedByAScript = new Set(runOnLoad);
  const queue = [...runOnLoad];
  for (const file of queue)
    for (const target of delegates.get(file) ?? [])
      if (!startedByAScript.has(target)) {
        startedByAScript.add(target);
        queue.push(target);
      }
  const running = new Set(runOnLoad);
  return {
    runOnLoad,
    startedByAScript,
    edges,
    violations: edges.filter((edge) => running.has(edge.to) && !startedByAScript.has(edge.from)),
  };
}
