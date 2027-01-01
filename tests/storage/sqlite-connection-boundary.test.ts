import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { openAttached, openWriteLock } from "../../packages/storage/src/database-open.js";
import { COMPUTED_LOADS, isProductSource, loadPointKey } from "../helpers/load-declarations.js";
import { moduleFacts, sourceFilesOf } from "../helpers/module-loads.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * The WAL size limit (#672) is a setting of the connection that rewinds the WAL, so a writable connection opened
 * anywhere but the factory would leave the file at its largest size again. The rule is enforced at the import: in
 * product source (`packages/*\/src`, `apps/*\/src`, every TypeScript and JavaScript extension) the module "node:sqlite"
 * may be imported as a value only by the factory and by the modules listed in ROLES; everywhere else only as a type,
 * and a type-only binding may appear only in type positions. A listed module may use the module only in the shape its
 * role allows, with literal arguments, and may not name ATTACH. Aliases, namespaces, subclasses, Reflect.construct,
 * spread options and .mjs files are therefore all refused at the import or at the use, without following data flow.
 * A connection's class is reachable from any connection, so every file is also refused the two shapes that construct
 * from a value rather than a name: reading a `constructor` property and `Reflect.construct` (#672 fifth red team, L1).
 */

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const SQLITE = "node:sqlite";
const FACTORY = "packages/storage/src/database-open.ts";
/*
 * memory: only `new DatabaseSync(":memory:")`. call: only calls of the listed functions, no connection. A connection to a
 * file, read-only ones included, comes only from the factory, which holds S on its name from before the open, so it is
 * handed over attached to the file at its path (#659 p1x6, rules R1, R2).
 */
type Role = { kind: "memory" | "call"; members: readonly string[]; why: string };
const ROLES = new Map<string, Role>([
  [
    "apps/server/src/sqlite-runtime.ts",
    { kind: "memory", members: ["DatabaseSync"], why: "loads node:sqlite lazily to report a Node without it" },
  ],
  [
    "apps/server/src/doctor-core.ts",
    { kind: "memory", members: ["DatabaseSync"], why: "probes SQLite and FTS5 on a Node that may lack node:sqlite" },
  ],
  [
    "packages/desktop-core/src/runtime/launcher-main.ts",
    { kind: "memory", members: ["DatabaseSync"], why: "desktop-core does not depend on storage" },
  ],
  [
    "apps/mcp/src/recall-evaluation.ts",
    { kind: "call", members: ["backup"], why: "evaluation snapshot of a source the factory opened read-only" },
  ],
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
  return role.kind === "memory" && args.length === 1 && ts.isStringLiteral(args[0]!) && args[0].text === ":memory:";
}

/** How a listed module uses one value binding: `new DatabaseSync(<literal>)`, `ns.DatabaseSync` the same, `backup(...)`. */
function useViolation(reference: ts.Identifier, binding: Binding, role: Role): string | undefined {
  let member = binding.member;
  let expression: ts.Expression = reference;
  if (member === undefined) {
    const parent = reference.parent;
    if (!ts.isPropertyAccessExpression(parent) || parent.expression !== reference) return "namespace used whole";
    member = parent.name.text;
    expression = parent;
  }
  if (!role.members.includes(member)) return `uses ${member}`;
  const parent = expression.parent;
  if (member !== "DatabaseSync")
    return (ts.isCallExpression(parent) && parent.expression === expression) || ts.isTypeOfExpression(parent)
      ? undefined
      : `${member} not called`;
  if (!ts.isNewExpression(parent) || parent.expression !== expression) return "DatabaseSync used other than by new";
  return literalArguments(parent, role) ? undefined : `DatabaseSync arguments are not the ${role.kind} literal`;
}

/*
 * Module loads whose specifier is computed at run time cannot be read by this check, so `import()`, `require()` and a
 * `createRequire(...)` loader must name a literal everywhere but at the load points declared in COMPUTED_LOADS (the table shared
 * with tests/scripts/thin-entry-imports.test.ts, which has the rows of the other scope); the load points that do compute one,
 * (file, argument), equal the declared rows of this scope. Whether a load computes its name is read by one detector, `moduleFacts` of the load graph,
 * on the syntax tree this function walks: a file is parsed once (RT13-L-b), and its facts are the ones the second test reads again.
 */
export function boundaryViolations(file: string, text: string): string[] {
  const parsed = sourceFilesOf(file, text);
  const source = parsed[0]!;
  const role = ROLES.get(file);
  const problems: string[] = [];
  const line = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const bindings: Binding[] = [];
  for (const argument of moduleFacts(file, text, parsed).computed)
    if (!COMPUTED_LOADS.some((row) => loadPointKey(row) === loadPointKey({ file, argument })))
      problems.push(`${file} loads a module by a computed name: ${argument}`);
  walk(source, (node) => {
    if (ts.isIdentifier(node) && node.text === "getBuiltinModule")
      problems.push(`${file}:${line(node)} getBuiltinModule`);
    if (
      (ts.isPropertyAccessExpression(node) && node.name.text === "constructor") ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === "constructor")
    )
      problems.push(`${file}:${line(node)} reads a constructor property`);
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Reflect" &&
      node.name.text === "construct"
    )
      problems.push(`${file}:${line(node)} Reflect.construct`);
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

/** The functions of the factory that make a connection, by the `new DatabaseSync` inside them. */
function connectionMakers(): string[] {
  const source = sourceFilesOf(FACTORY, readFileSync(join(repositoryRoot, FACTORY), "utf8"))[0]!;
  const makers: string[] = [];
  walk(source, (node) => {
    if (!ts.isNewExpression(node) || node.expression.getText() !== "DatabaseSync") return;
    let current: ts.Node = node;
    while (!ts.isFunctionDeclaration(current)) current = current.parent;
    makers.push(current.name!.text);
  });
  return makers.sort();
}

describe("SQLite connection boundary", () => {
  // Product files are connected only by the factory (above), so its makers are every connection there is: `connect` and
  // `openWriteLock` to a database, `lockDatabase` to an empty lock file.
  it("has every connection that can write a database zero what it frees", () => {
    expect(connectionMakers()).toEqual(["connect", "lockDatabase", "openWriteLock"]);
    const directory = makeTemporaryDirectory("wi-connection-");
    const setting = (db: DatabaseSync) => db.prepare("PRAGMA secure_delete").get()?.["secure_delete"];
    const connections: DatabaseSync[] = [];
    try {
      const path = join(directory, "a.sqlite");
      const plain = new DatabaseSync(path);
      connections.push(plain);
      plain.exec("CREATE TABLE t (x)");
      const writable = openAttached(path);
      connections.push(writable);
      expect(setting(writable)).toBe(1);
      const readOnly = openAttached(path, { readOnly: true });
      connections.push(readOnly);
      // Left as SQLite gives it: a read-only connection frees nothing.
      expect(setting(readOnly)).toBe(setting(plain));

      // The write lock hands out no connection, so it is met at the statement it prepares.
      const lock = openWriteLock(path, 0);
      const used = new Set<DatabaseSync>();
      const prepare = DatabaseSync.prototype.prepare;
      const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql) {
        used.add(this);
        return prepare.call(this, sql);
      });
      try {
        expect(lock.acquire()).toBe(true);
      } finally {
        spy.mockRestore();
      }
      const held = [...used].filter((db) => db.location()?.endsWith("a.sqlite"));
      expect(held).toHaveLength(1);
      expect(setting(held[0]!)).toBe(1);
      lock.release();
    } finally {
      for (const db of connections) db.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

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

  it("computes a module load in exactly the product source files declared for it", () => {
    const computing = productSourceFiles()
      .map((path) => relative(repositoryRoot, path).split(sep).join("/"))
      .flatMap((file) =>
        moduleFacts(file, readFileSync(join(repositoryRoot, file), "utf8")).computed.map((argument) =>
          loadPointKey({ file, argument }),
        ),
      );
    expect(computing.sort()).toEqual(
      COMPUTED_LOADS.filter((row) => isProductSource(row.file))
        .map(loadPointKey)
        .sort(),
    );
  });

  // #659 M-r2 X9: the name lock file is made and opened by SQLite only and never removed, so product source names it
  // in two places: where the mark is defined (and kept out of other uses, `isReservedName`) and the module that locks.
  it("names the lock file only where it is defined and where it is locked", () => {
    const naming = productSourceFiles()
      .map((path) => ({ file: relative(repositoryRoot, path).split(sep).join("/"), text: readFileSync(path, "utf8") }))
      .filter(({ text }) => /NAME_LOCK_MARK|\.name-lock/.test(text))
      .map(({ file }) => file)
      .sort();
    expect(naming).toEqual(["packages/shared/src/database-path.ts", FACTORY]);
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
  const call = "apps/mcp/src/recall-evaluation.ts";
  const unlisted = "apps/server/src/database-inspection.ts";
  const readProbe = "packages/storage/src/query/read-probe.ts";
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
    // #659 p1x6 (rule R2): a read-only connection opened outside the factory holds no S on its name.
    [
      "a read-only connection outside the factory",
      unlisted,
      `const s = await import("node:sqlite"); new s.DatabaseSync(p, { readOnly: true });`,
    ],
    [
      "call module opens a read-only connection",
      call,
      `import { DatabaseSync } from "node:sqlite"; new DatabaseSync(p, { readOnly: true });`,
    ],
    ["call module passes the function", call, `import { backup } from "node:sqlite"; use(backup);`],
    ["call module passes the namespace", call, `const s = await import("node:sqlite"); use(s);`],
    ["call module unbound import", call, `new (await import("node:sqlite")).DatabaseSync(p);`],
    // #672 fourth red team (S/redesign/redteam-672d.md, M1): the read probe takes node:sqlite's prototypes from instances
    // the factory opens, so it is an ordinary module: a value import there is refused, however it is used.
    [
      "read probe casts the namespace",
      readProbe,
      `import * as ns from "node:sqlite"; export const all = ns as unknown as object;`,
    ],
    [
      "read probe reads a prototype",
      readProbe,
      `import { DatabaseSync } from "node:sqlite"; export const P = DatabaseSync.prototype;`,
    ],
    ["read probe opens memory", readProbe, `import { DatabaseSync } from "node:sqlite"; new DatabaseSync(":memory:");`],
    [
      "type-only binding constructed",
      ordinary,
      `import type { DatabaseSync } from "node:sqlite"; new DatabaseSync(p);`,
    ],
    ["getBuiltinModule", ordinary, `const s = process.getBuiltinModule("node:sq" + "lite");`],
    // #672 fifth red team (S/redesign/redteam-672e.md, L1): a connection's class, taken from a connection.
    [
      "constructor of a factory connection",
      ordinary,
      `const m = openDatabaseConnection(":memory:"); export const c = (p: string) => new (m.constructor as any)(p);`,
    ],
    [
      "constructor of a prototype",
      ordinary,
      `export const c = (p: string) => new (Object.getPrototypeOf(openDatabaseConnection(":memory:")).constructor)(p);`,
    ],
    [
      "constructor by a literal key",
      ordinary,
      `export const c = (db: object, p: string) => new (db as any)["constructor"](p);`,
    ],
    [
      "Reflect.construct of a connection's class",
      ordinary,
      `export const c = (db: any, p: string) => Reflect.construct(db.constructor, [p]);`,
    ],
    ["Reflect.construct alone", ordinary, `export const c = (C: any, p: string) => Reflect.construct(C, [p]);`],
    [
      "constructor in the read probe",
      readProbe,
      `export const c = (p: string) => new ((sqlitePrototypes().database as any).constructor)(p);`,
    ],
    [
      "Reflect.construct in the read probe",
      readProbe,
      `export const c = (C: any, p: string) => Reflect.construct(C, [p]);`,
    ],
  ];

  for (const [name, file, text] of [...bypasses, ...loads, ...inListed])
    it(`refuses: ${name}`, () => {
      expect(boundaryViolations(file, text)).not.toEqual([]);
    });

  // One detector: the same text gets the same answer here and in the load graph (tests/scripts/thin-entry-imports.test.ts).
  it.each([
    ["import(name)", "export const a = () => import(name);", true],
    ["require(name)", "const a = require(name);", true],
    ["module.require(name)", "module.require(name);", true],
    ["a template with a substitution", "export const a = () => import(`./${name}.js`);", true],
    [
      "a createRequire function",
      `import { createRequire } from "node:module";\nconst r = createRequire(import.meta.url);\nr(name);`,
      true,
    ],
    ["module.createRequire(url)(name)", `import module from "node:module";\nmodule.createRequire(url)(name);`, true],
    [
      "a renamed createRequire function",
      `import { createRequire as make } from "node:module";\nconst r = make(import.meta.url);\nr(name);`,
      true,
    ],
    [
      "(0, r)(name)",
      `import { createRequire } from "node:module";\nconst r = createRequire(url);\n(0, r)(name);`,
      true,
    ],
    ["vi.importActual(name)", "export const a = () => vi.importActual(name);", true],
    ["a literal import", `export const a = () => import("./x.js");`, false],
    ["a backquoted literal", "export const a = () => import(`./x.js`);", false],
  ])("judges %s as the load graph does", (_name, text, computed) => {
    const file = "packages/storage/src/zz-probe.ts";
    const refused = boundaryViolations(file, text).some((problem) => problem.includes("computed name"));
    expect(refused).toBe(computed);
    expect(moduleFacts(file, text).computed.length > 0).toBe(refused);
  });

  // RT12-M1: a row declares one load point; a second computed load in the same file is not covered by it.
  it("refuses a second computed load in a file that has a declared one", () => {
    const declared = "packages/desktop-core/src/runtime/launcher-entry.ts";
    expect(boundaryViolations(declared, `export const a = () => import(url);`)).toEqual([]);
    expect(
      boundaryViolations(declared, `export const a = () => import(url);\nexport const b = () => import(other);`),
    ).toEqual([`${declared} loads a module by a computed name: other`]);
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
    expect(boundaryViolations(call, `import { backup } from "node:sqlite"; await backup(source, target);`)).toEqual([]);
    // A class's own constructor declaration is not a property read.
    expect(boundaryViolations(ordinary, `export class K { public constructor(readonly n: number) {} }`)).toEqual([]);
  });
});
