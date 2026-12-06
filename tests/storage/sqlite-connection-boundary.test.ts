import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import { openDatabaseConnection, WAL_SIZE_LIMIT_BYTES } from "../../packages/storage/src/database-connection.js";

/*
 * The WAL size limit (#672) is a setting of the connection that rewinds the WAL, so a writable connection opened
 * anywhere but the factory would leave the file at its largest size again. The rule is enforced at the import: in
 * product source (`packages/*\/src`, `apps/*\/src`, every TypeScript and JavaScript extension) the module "node:sqlite"
 * may be imported as a value only by the factory and by the modules listed in ROLES; everywhere else only as a type,
 * and a type-only binding may appear only in type positions. A listed module may use the module only in the shape its
 * role allows, with literal arguments, and may not name ATTACH. Aliases, namespaces, subclasses, Reflect.construct,
 * spread options and .mjs files are therefore all refused at the import or at the use, without following data flow.
 */

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const SQLITE = "node:sqlite";
const FACTORY = "packages/storage/src/database-connection.ts";
/*
 * memory: only `new DatabaseSync(":memory:")`. read-only: only `new DatabaseSync(<path>, { readOnly: true })`.
 * instrument: wraps node:sqlite's methods to count the work of connections opened elsewhere; it may read a listed
 * class's `prototype` (not its `constructor`), open `:memory:`, and cast the namespace (`ns as …`) to look up a class
 * some Nodes lack. What it does with a prototype or the cast namespace afterwards is data flow, which this check does
 * not follow.
 */
type Role = { kind: "memory" | "read-only" | "instrument"; members: readonly string[]; why: string };
const ROLES = new Map<string, Role>([
  [
    "apps/server/src/sqlite-runtime.ts",
    { kind: "memory", members: ["DatabaseSync"], why: "loads node:sqlite lazily to report a Node without it" },
  ],
  [
    "apps/server/src/doctor.ts",
    { kind: "memory", members: ["DatabaseSync"], why: "probes SQLite and FTS5 on a Node that may lack node:sqlite" },
  ],
  [
    "packages/desktop-core/src/runtime/launcher-main.ts",
    { kind: "memory", members: ["DatabaseSync"], why: "desktop-core does not depend on storage" },
  ],
  [
    "apps/server/src/database-inspection.ts",
    { kind: "read-only", members: ["DatabaseSync"], why: "dynamic import so `pnpm check` reports an old Node" },
  ],
  [
    "apps/mcp/src/finalize-reminder.ts",
    { kind: "read-only", members: ["DatabaseSync"], why: "the Stop hook entry is bundled without storage" },
  ],
  [
    "apps/mcp/src/recall-evaluation.ts",
    { kind: "read-only", members: ["DatabaseSync", "backup"], why: "evaluation snapshot of a read-only source" },
  ],
  [
    "packages/storage/src/query/read-probe.ts",
    {
      kind: "instrument",
      members: ["DatabaseSync", "StatementSync"],
      why: "the read probe counts every statement by wrapping the prototypes (docs/testing.md, 讀取工作量)",
    },
  ],
]);
/*
 * Module loads whose specifier is computed at run time cannot be read by this check, so `import()`, `require()` and a
 * `createRequire(...)` loader must name a literal everywhere but here; each entry loads only its own compiled files.
 */
const COMPUTED_LOADS = new Map<string, string>([
  [
    "packages/desktop-core/src/runtime/launcher-entry.ts",
    "importModule(url) loads the runtime bundle the launcher resolved inside its own installation",
  ],
  ["apps/server/src/standalone-cli.ts", "loads the sibling MCP bundle by a URL relative to import.meta.url"],
]);
const SCRIPT_EXTENSIONS = /\.(?:ts|mts|cts|tsx|js|mjs|cjs)$/;

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return SCRIPT_EXTENSIONS.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

function productSourceFiles(): string[] {
  return ["packages", "apps"].flatMap((group) =>
    readdirSync(join(repositoryRoot, group), { withFileTypes: true }).flatMap((entry) => {
      try {
        return sources(join(repositoryRoot, group, entry.name, "src"));
      } catch {
        return [];
      }
    }),
  );
}

function scriptKind(file: string): ts.ScriptKind {
  return /\.(?:js|mjs|cjs)$/.test(file)
    ? ts.ScriptKind.JS
    : file.endsWith(".tsx")
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function isTypePosition(node: ts.Node): boolean {
  const parent = node.parent;
  return ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent);
}

/** An identifier that refers to a binding, not a property name or the binding's own declaration. */
function isReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) && parent.name === node) return false;
  if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent) || ts.isNamespaceImport(parent)) return false;
  if (ts.isExportSpecifier(parent) && (parent.isTypeOnly || parent.parent.parent.isTypeOnly)) return false;
  if (ts.isImportClause(parent) || ts.isVariableDeclaration(parent)) return parent.name !== node;
  return true;
}

type Binding = { local: string; member?: string; typeOnly: boolean };

/** The names a reference to "node:sqlite" binds: from an import, or from `const … = await import(…)` / `require(…)`. */
function bindingsOf(literal: ts.Node): Binding[] | undefined {
  const parent = literal.parent;
  if (ts.isImportDeclaration(parent)) {
    const clause = parent.importClause;
    if (!clause) return undefined;
    const bindings: Binding[] = [];
    if (clause.name) bindings.push({ local: clause.name.text, typeOnly: clause.isTypeOnly });
    const named = clause.namedBindings;
    if (named && ts.isNamespaceImport(named)) bindings.push({ local: named.name.text, typeOnly: clause.isTypeOnly });
    if (named && ts.isNamedImports(named))
      for (const element of named.elements)
        bindings.push({
          local: element.name.text,
          member: (element.propertyName ?? element.name).text,
          typeOnly: clause.isTypeOnly || element.isTypeOnly,
        });
    return bindings;
  }
  let current: ts.Node = parent;
  while (current && !ts.isVariableDeclaration(current)) {
    if (ts.isStatement(current) || ts.isFunctionLike(current)) return undefined;
    current = current.parent;
  }
  if (!current) return undefined;
  const name = current.name;
  if (ts.isIdentifier(name)) return [{ local: name.text, typeOnly: false }];
  if (ts.isObjectBindingPattern(name))
    return name.elements.map((element) => ({
      local: (element.name as ts.Identifier).text,
      member: (element.propertyName ?? element.name).getText(),
      typeOnly: false,
    }));
  return undefined;
}

function literalArguments(node: ts.NewExpression, role: Role): boolean {
  const args = node.arguments ?? [];
  if (role.kind !== "read-only")
    return args.length === 1 && ts.isStringLiteral(args[0]!) && args[0].text === ":memory:";
  const options = args[1];
  return (
    args.length === 2 &&
    options !== undefined &&
    ts.isObjectLiteralExpression(options) &&
    options.properties.length === 1 &&
    ts.isPropertyAssignment(options.properties[0]!) &&
    options.properties[0].name.getText() === "readOnly" &&
    options.properties[0].initializer.kind === ts.SyntaxKind.TrueKeyword
  );
}

/** How a listed module uses one value binding: `new DatabaseSync(<literal>)`, `ns.DatabaseSync` the same, `backup(...)`. */
function useViolation(reference: ts.Identifier, binding: Binding, role: Role): string | undefined {
  let member = binding.member;
  let expression: ts.Expression = reference;
  if (member === undefined) {
    const parent = reference.parent;
    if (role.kind === "instrument" && ts.isAsExpression(parent) && parent.expression === reference) return undefined;
    if (!ts.isPropertyAccessExpression(parent) || parent.expression !== reference) return "namespace used whole";
    member = parent.name.text;
    expression = parent;
  }
  if (!role.members.includes(member)) return `uses ${member}`;
  const parent = expression.parent;
  if (role.kind === "instrument" && ts.isPropertyAccessExpression(parent) && parent.expression === expression) {
    if (parent.name.text !== "prototype") return `reads ${member}.${parent.name.text}`;
    const next = parent.parent;
    return ts.isPropertyAccessExpression(next) && next.name.text === "constructor"
      ? `reads ${member}.prototype.constructor`
      : undefined;
  }
  if (member !== "DatabaseSync")
    return (ts.isCallExpression(parent) && parent.expression === expression) || ts.isTypeOfExpression(parent)
      ? undefined
      : `${member} not called`;
  if (!ts.isNewExpression(parent) || parent.expression !== expression) return "DatabaseSync used other than by new";
  return literalArguments(parent, role) ? undefined : `DatabaseSync arguments are not the ${role.kind} literal`;
}

function isCreateRequireCall(node: ts.Node): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "createRequire";
}

/** `import(x)`, `require(x)`, `module.require(x)`, `createRequire(...)(x)` and a call to a createRequire loader. */
function isModuleLoad(node: ts.CallExpression, loaders: ReadonlySet<string>): boolean {
  const callee = node.expression;
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isIdentifier(callee)) return callee.text === "require" || loaders.has(callee.text);
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === "require";
  return isCreateRequireCall(callee);
}

export function boundaryViolations(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const role = ROLES.get(file);
  const problems: string[] = [];
  const line = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const bindings: Binding[] = [];
  const loaders = new Set<string>();
  walk(source, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isCreateRequireCall(node.initializer)
    )
      loaders.add(node.name.text);
  });
  walk(source, (node) => {
    if (ts.isCallExpression(node) && isModuleLoad(node, loaders) && !COMPUTED_LOADS.has(file)) {
      const specifier = node.arguments[0];
      if (!specifier || !(ts.isStringLiteral(specifier) || ts.isNoSubstitutionTemplateLiteral(specifier)))
        problems.push(`${file}:${line(node)} loads a module by a computed name`);
    }
    if (ts.isIdentifier(node) && node.text === "getBuiltinModule")
      problems.push(`${file}:${line(node)} getBuiltinModule`);
    const literalText =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateLiteralToken(node)
        ? node.text
        : undefined;
    if (literalText === undefined) return;
    if (role && /\battach\b/i.test(literalText)) problems.push(`${file}:${line(node)} names ATTACH`);
    // Every literal piece counts, backquoted ones included: `node:sqlite` in backquotes is the same import.
    if (literalText !== SQLITE) return;
    if (ts.isLiteralTypeNode(node.parent) && ts.isImportTypeNode(node.parent.parent)) return;
    if (ts.isExportDeclaration(node.parent) && node.parent.isTypeOnly) return;
    const bound = bindingsOf(node);
    const typeOnly = bound !== undefined && bound.length > 0 && bound.every((binding) => binding.typeOnly);
    if (typeOnly) {
      bindings.push(...bound);
      return;
    }
    if (file === FACTORY) return;
    if (!role) {
      problems.push(`${file}:${line(node)} imports ${SQLITE} as a value outside the connection factory`);
      return;
    }
    if (!bound || bound.length === 0) problems.push(`${file}:${line(node)} uses ${SQLITE} without a named binding`);
    else bindings.push(...bound);
  });
  for (const binding of bindings) {
    walk(source, (node) => {
      if (!ts.isIdentifier(node) || node.text !== binding.local || !isReference(node) || isTypePosition(node)) return;
      const problem = binding.typeOnly ? "type-only binding used as a value" : useViolation(node, binding, role!);
      if (problem) problems.push(`${file}:${line(node)} ${binding.local}: ${problem}`);
    });
  }
  return problems;
}

const temporary = mkdtempSync(join(tmpdir(), "work-intelligence-connection-boundary-"));

describe("SQLite connection boundary", () => {
  afterAll(() => rmSync(temporary, { recursive: true, force: true }));

  it("product source imports node:sqlite as a value only in the factory and the listed modules", () => {
    const files = productSourceFiles().map((path) => ({
      file: relative(repositoryRoot, path).split(sep).join("/"),
      text: readFileSync(path, "utf8"),
    }));
    expect(files.some(({ file }) => file === FACTORY)).toBe(true);
    expect(files.flatMap(({ file, text }) => boundaryViolations(file, text))).toEqual([]);
    const present = new Set(files.map(({ file }) => file));
    expect([...ROLES.keys()].filter((file) => !present.has(file))).toEqual([]);
  });

  // The nine shapes from the #672 red team (S/redesign/redteam-672.md, F3), each in an ordinary module.
  const ordinary = "packages/storage/src/zz-probe.ts";
  const bypasses: Array<[string, string, string]> = [
    [
      "A namespace",
      ordinary,
      `import * as sqlite from "node:sqlite"; export const a = (p: string) => new sqlite.DatabaseSync(p);`,
    ],
    [
      "B alias",
      ordinary,
      `import { DatabaseSync as Db } from "node:sqlite"; export const b = (p: string) => new Db(p);`,
    ],
    [
      "C setup after the write",
      ordinary,
      `import { DatabaseSync } from "node:sqlite"; export function c(p: string) { const w = new DatabaseSync(p); w.exec("DELETE FROM x"); return w; }`,
    ],
    [
      "D spread readOnly",
      ordinary,
      `import { DatabaseSync } from "node:sqlite"; export const d = (p: string, o = { readOnly: false }) => new DatabaseSync(p, { readOnly: true, ...o });`,
    ],
    [
      "E shadowed setup",
      ordinary,
      `import { DatabaseSync } from "node:sqlite"; export function e(p: string) { const w = new DatabaseSync(p); const f = (w: DatabaseSync) => w; f(w); return w; }`,
    ],
    ["F subclass", ordinary, `import { DatabaseSync } from "node:sqlite"; export class Sub extends DatabaseSync {}`],
    [
      "G memory then ATTACH",
      ordinary,
      'import { DatabaseSync } from "node:sqlite"; export const g = (p: string) => new DatabaseSync(":memory:").exec(`ATTACH \'${p}\' AS m`);',
    ],
    [
      "H Reflect.construct",
      ordinary,
      `import { DatabaseSync } from "node:sqlite"; export const h = (p: string) => Reflect.construct(DatabaseSync, [p]);`,
    ],
    [
      "J JavaScript module",
      "packages/storage/src/zz-probe.mjs",
      `import { DatabaseSync } from "node:sqlite"; export const j = (p) => new DatabaseSync(p);`,
    ],
  ];
  // #672 third round (S/redesign/redteam-672b.md, N3): a backquoted specifier and specifiers computed at run time.
  const loads: Array<[string, string, string]> = [
    [
      "K backquoted import",
      ordinary,
      "export const k = async () => new (await import(`node:sqlite`)).DatabaseSync(p);",
    ],
    [
      "K2 backquoted createRequire",
      "packages/storage/src/zz-probe.mjs",
      'import { createRequire } from "node:module"; const { DatabaseSync } = createRequire(import.meta.url)(`node:sqlite`);',
    ],
    ["L concatenated import", ordinary, `export const l = () => import("node:" + "sqlite");`],
    ["M concatenated require", "packages/storage/src/zz-probe.cjs", `const s = require("node:" + "sqlite");`],
    [
      "N import by a variable",
      ordinary,
      `const spec = ["node", "sqlite"].join(":"); export const n = () => import(spec);`,
    ],
    [
      "N2 createRequire loader by a variable",
      ordinary,
      `import { createRequire } from "node:module"; const load = createRequire(import.meta.url); load(name);`,
    ],
    ["N3 module.require by a variable", "packages/storage/src/zz-probe.cjs", `module.require(name);`],
    ["N4 template with a placeholder", ordinary, "export const n4 = () => import(`node:${'sqlite'}`);"],
    ["N5 placeholder after the name", ordinary, "export const n5 = () => import(`node:sqlite${''}`);"],
  ];
  // The same shapes inside listed modules, where the import itself is allowed.
  const memory = "apps/server/src/sqlite-runtime.ts";
  const readOnly = "apps/server/src/database-inspection.ts";
  const instrument = "packages/storage/src/query/read-probe.ts";
  const inListed: Array<[string, string, string]> = [
    ["memory module opens a file", memory, `import { DatabaseSync } from "node:sqlite"; new DatabaseSync(path);`],
    [
      "memory module ATTACHes",
      memory,
      'import { DatabaseSync } from "node:sqlite"; new DatabaseSync(":memory:").exec(`ATTACH \'${p}\' AS m`);',
    ],
    [
      "memory module aliases",
      memory,
      `import { DatabaseSync } from "node:sqlite"; const D = DatabaseSync; new D(":memory:");`,
    ],
    ["memory module subclasses", memory, `import { DatabaseSync } from "node:sqlite"; class S extends DatabaseSync {}`],
    [
      "memory module uses Reflect",
      memory,
      `import { DatabaseSync } from "node:sqlite"; Reflect.construct(DatabaseSync, [":memory:"]);`,
    ],
    [
      "read-only module spreads options",
      readOnly,
      `const s = await import("node:sqlite"); new s.DatabaseSync(p, { readOnly: true, ...o });`,
    ],
    [
      "read-only module passes options",
      readOnly,
      `const s = await import("node:sqlite"); new s.DatabaseSync(p, options);`,
    ],
    ["read-only module writes", readOnly, `const s = await import("node:sqlite"); new s.DatabaseSync(p);`],
    ["read-only module passes the namespace", readOnly, `const s = await import("node:sqlite"); use(s);`],
    ["read-only module unbound import", readOnly, `new (await import("node:sqlite")).DatabaseSync(p);`],
    ["instrument module opens a file", instrument, `import { DatabaseSync } from "node:sqlite"; new DatabaseSync(p);`],
    [
      "instrument module reads past the prototype",
      instrument,
      `import { DatabaseSync } from "node:sqlite"; const D = DatabaseSync.prototype.constructor;`,
    ],
    [
      "instrument module passes a class",
      instrument,
      `import { StatementSync } from "node:sqlite"; use(StatementSync);`,
    ],
    [
      "instrument module constructs through the namespace",
      instrument,
      `import * as s from "node:sqlite"; new s.DatabaseSync(p);`,
    ],
    ["instrument module uses backup", instrument, `import { backup } from "node:sqlite"; backup(db, p);`],
    [
      "type-only binding constructed",
      ordinary,
      `import type { DatabaseSync } from "node:sqlite"; new DatabaseSync(p);`,
    ],
    ["getBuiltinModule", ordinary, `const s = process.getBuiltinModule("node:sq" + "lite");`],
  ];

  for (const [name, file, text] of [...bypasses, ...loads, ...inListed])
    it(`refuses: ${name}`, () => {
      expect(boundaryViolations(file, text)).not.toEqual([]);
    });

  it("accepts type-only imports and the listed shapes", () => {
    expect(
      boundaryViolations(
        ordinary,
        `import type { DatabaseSync } from "node:sqlite"; import { type StatementSync } from "node:sqlite"; let d: DatabaseSync; type T = typeof import("node:sqlite"); export type { DatabaseSync as Db } from "node:sqlite";`,
      ),
    ).toEqual([]);
    expect(
      boundaryViolations(memory, `import { DatabaseSync } from "node:sqlite"; new DatabaseSync(":memory:");`),
    ).toEqual([]);
    expect(
      boundaryViolations(ordinary, 'export const x = () => import("./x.js"); const y = () => import(`./y.js`);'),
    ).toEqual([]);
    expect(
      boundaryViolations(readOnly, `const s = await import("node:sqlite"); new s.DatabaseSync(p, { readOnly: true });`),
    ).toEqual([]);
    expect(
      boundaryViolations(
        instrument,
        `import * as ns from "node:sqlite"; import { DatabaseSync, StatementSync } from "node:sqlite"; const all = ns as unknown as object; const p = [DatabaseSync.prototype, StatementSync.prototype]; new DatabaseSync(":memory:");`,
      ),
    ).toEqual([]);
  });

  // #672 N1: the wait is set before any setting that reads the schema, so a caller's 0 holds under an exclusive lock.
  it("the factory waits no longer than asked while another connection holds an exclusive lock", () => {
    const path = join(temporary, "locked.sqlite");
    openDatabaseConnection(path).close();
    const holder = new DatabaseSync(path);
    try {
      holder.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; COMMIT;");
      const started = performance.now();
      expect(() => openDatabaseConnection(path, { busyTimeoutMs: 0 })).toThrow(/database is locked/);
      expect(performance.now() - started).toBeLessThan(1_000);
    } finally {
      holder.close();
    }
  });

  it("the factory configures every writable connection and gives a read-only one only the wait it asks for", () => {
    const path = join(temporary, "factory.sqlite");
    const writable = openDatabaseConnection(path);
    const quick = openDatabaseConnection(path, { busyTimeoutMs: 0 });
    const readOnlyConnection = openDatabaseConnection(path, { readOnly: true });
    const waitingReader = openDatabaseConnection(path, { readOnly: true, busyTimeoutMs: 1234 });
    try {
      expect(readOnlyConnection.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 0 });
      expect(waitingReader.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 1234 });
      expect(waitingReader.prepare("PRAGMA journal_size_limit").get()).toEqual({ journal_size_limit: -1 });
      for (const db of [writable, quick]) {
        expect(db.prepare("PRAGMA journal_size_limit").get()).toEqual({ journal_size_limit: WAL_SIZE_LIMIT_BYTES });
        expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
      }
      expect(writable.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
      expect(quick.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 0 });
      expect(readOnlyConnection.prepare("PRAGMA journal_size_limit").get()).toEqual({ journal_size_limit: -1 });
    } finally {
      for (const db of [waitingReader, readOnlyConnection, quick, writable]) db.close();
    }
  });
});
