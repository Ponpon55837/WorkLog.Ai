/*
 * Playwright has no `expect.requireAssertions`, so the syntax tree answers for it:
 *
 *   every test of a *.spec.ts file ∈ asserts ∪ EXCEPTIONS, and asserts ∩ EXCEPTIONS = ∅
 *   asserts(code) ⟺ code calls `expect`, or an `expect…` function, of its file or imported by a relative path, that asserts
 *
 * A wait is no assertion, and neither is what another helper asserts on its way to open the page: that is not what the
 * test is named for. Whether the `expect` is reached in a run is not seen.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** Each test that asserts nothing, as `file > title`, and why it may. */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  "tests/e2e/report-works.spec.ts > captures the report":
    "takes pictures for a person to look at, and only when UI_SCREENSHOTS is set",
};

type Read = (path: string) => string | undefined;

interface Module {
  readonly source: ts.SourceFile;
  /** The functions of the file by name, wherever in it they stand. */
  readonly functions: ReadonlyMap<string, readonly ts.Node[]>;
  /** The names it imports by a relative path. */
  readonly imports: ReadonlyMap<string, { readonly path: string; readonly name: string }>;
}

const isFunction = (node: ts.Node | undefined): node is ts.ArrowFunction | ts.FunctionExpression =>
  node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

function visit(node: ts.Node, each: (node: ts.Node) => void): void {
  each(node);
  ts.forEachChild(node, (child) => visit(child, each));
}

/** What `expect.poll(...)`, `test.skip(...)` or `open(...)` starts from. */
function calledName(call: ts.CallExpression): string | undefined {
  let callee: ts.Expression = call.expression;
  while (ts.isPropertyAccessExpression(callee)) callee = callee.expression;
  return ts.isIdentifier(callee) ? callee.text : undefined;
}

function moduleOf(path: string, text: string): Module {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.ESNext, true);
  const functions = new Map<string, ts.Node[]>();
  const imports = new Map<string, { path: string; name: string }>();
  const add = (name: string, body: ts.Node) => functions.set(name, [...(functions.get(name) ?? []), body]);
  visit(source, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) add(node.name.text, node.body);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && isFunction(node.initializer))
      add(node.name.text, node.initializer);
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) return;
    const from = node.moduleSpecifier.text;
    const named = node.importClause?.namedBindings;
    if (!from.startsWith(".") || !named || !ts.isNamedImports(named)) return;
    const target = posix.join(posix.dirname(path), from.replace(/\.js$/u, ".ts"));
    for (const { name, propertyName } of named.elements)
      imports.set(name.text, { path: target, name: (propertyName ?? name).text });
  });
  return { source, functions, imports };
}

/** The tests of `specs` that assert nothing, as `file > title`. */
function withoutAssertion(specs: readonly string[], read: Read): string[] {
  const modules = new Map<string, Module | undefined>();
  const load = (path: string): Module | undefined => {
    if (!modules.has(path)) {
      const text = read(path);
      modules.set(path, text === undefined ? undefined : moduleOf(path, text));
    }
    return modules.get(path);
  };
  const asserts = (path: string, code: ts.Node, seen: ReadonlySet<ts.Node>): boolean => {
    if (seen.has(code)) return false;
    const within = new Set([...seen, code]);
    const own = load(path)!;
    let found = false;
    visit(code, (node) => {
      const name = !found && ts.isCallExpression(node) ? calledName(node) : undefined;
      if (!name?.startsWith("expect")) return;
      const imported = own.imports.get(name);
      const at = imported?.path ?? path;
      const bodies = load(at)?.functions.get(imported?.name ?? name) ?? [];
      found = name === "expect" || bodies.some((body) => asserts(at, body, within));
    });
    return found;
  };
  return specs.flatMap((path) => {
    const silent: string[] = [];
    visit(load(path)!.source, (node) => {
      if (!ts.isCallExpression(node) || !/^test(?:\.(?:only|fixme|fail|skip))?$/u.test(node.expression.getText()))
        return;
      const [title] = node.arguments;
      const body = node.arguments.at(-1);
      // `test.skip(condition, reason)` inside a test declares none.
      if (!title || !isFunction(body) || node.arguments.length < 2) return;
      const name = ts.isStringLiteralLike(title) ? title.text : title.getText();
      if (!asserts(path, body, new Set())) silent.push(`${path} > ${name}`);
    });
    return silent;
  });
}

const inRepository: Read = (path) =>
  existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : undefined;

describe("a Playwright test asserts", () => {
  const specs = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "*.spec.ts"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter((path) => path !== "" && existsSync(join(ROOT, path)));

  it("in every spec file, or says here why not", () => {
    expect(specs.length).toBeGreaterThan(0);
    expect(withoutAssertion(specs, inRepository).sort()).toEqual(Object.keys(EXCEPTIONS).sort());
    for (const why of Object.values(EXCEPTIONS)) expect(why.trim()).not.toBe("");
  });

  const HELPERS = `
    import { expectDeep } from "./deep.js";
    export async function expectSeen(page) { await expect(page).toHaveURL("/"); }
    export const expectThrough = (page) => expectDeep(page);
    export async function opens(page) { await expect(page).toHaveURL("/"); }
    export async function expectWait(page) { await page.waitForTimeout(1); }
    export function expectCircle(page) { return expectCircle(page); }`;
  const DEEP = `export const expectDeep = (page) => { expect.soft(page).toBeTruthy(); };`;
  const silent = (body: string, more = "") =>
    withoutAssertion(
      ["a/x.spec.ts"],
      (path) =>
        ({
          "a/x.spec.ts": `import { expectSeen, expectThrough as expectFar, opens, expectWait, expectCircle } from "./helpers.js";\n${more}\ntest("t", async ({ page }) => { ${body} });`,
          "a/helpers.ts": HELPERS,
          "a/deep.ts": DEEP,
        })[path],
    );

  it.each([
    ["an expect", `expect(1).toBe(1);`],
    ["a polled one", `await expect.poll(() => 1).toBe(1);`],
    ["one in a callback", `await test.step("s", async () => { expect(1).toBe(1); });`],
    ["a helper of another file", `await expectSeen(page);`],
    ["a helper's helper, under another name", `expectFar(page);`],
    ["a helper of its own file", `await expectOwn(page);`],
  ])("sees %s", (_, body) => {
    expect(silent(body, `const expectOwn = async (page) => expectSeen(page);`)).toEqual([]);
  });

  it.each([
    ["nothing", ``],
    ["a wait", `await page.waitForRequest("/"); await expectWait(page);`],
    ["a helper that calls itself", `expectCircle(page);`],
    ["a helper that opens the page", `await opens(page);`],
    ["a skip", `test.skip(true, "why"); await page.goto("/");`],
    ["a comment and a string", `/* expect(1) */ await page.goto("expect(1)");`],
    ["a function it only names", `const own = expectSeen; await page.goto("/");`],
  ])("is red for %s", (_, body) => {
    expect(silent(body)).toEqual(["a/x.spec.ts > t"]);
  });
});
