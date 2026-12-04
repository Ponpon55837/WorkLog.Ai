import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/*
 * The WAL size limit (#672) is a setting of the connection that rewinds the WAL, so a writable connection opened
 * without configureWorkIntelligenceDatabaseConnection would leave the file at its largest size again. Every
 * `new DatabaseSync(...)` in product source must be read-only, in memory, handed to the setup function (directly or
 * through initializeWorkIntelligenceDatabase), or listed below as a connection that never writes a page.
 */

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const SETUP_CALLS = new Set(["configureWorkIntelligenceDatabaseConnection", "initializeWorkIntelligenceDatabase"]);
// restoreDatabase takes the initializer as a parameter; every caller passes initializeWorkIntelligenceDatabase.
const SETUP_PARAMETERS = new Set(["initializeStaging"]);
/** `file#function:variable` of writable connections that only take a lock or checkpoint, and why. */
const NEVER_WRITE_A_PAGE = new Map([
  ["packages/storage/src/backup.ts#isInUse:probe", "an empty BEGIN EXCLUSIVE; COMMIT to test the lock"],
  [
    "packages/storage/src/backup.ts#restoreDatabase:current",
    "reads the revisions, copies a backup out and runs wal_checkpoint(TRUNCATE)",
  ],
  ["apps/server/src/database-preflight.ts#waitForWriteLock:writer", "holds BEGIN IMMEDIATE and rolls back"],
]);

type Opening = { site: string; line: number; kind: "read-only" | "memory" | "configured" | "unconfigured" };

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return /\.(?:ts|mts|cts)$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

function productSourceFiles(): string[] {
  return ["packages", "apps"].flatMap((group) =>
    readdirSync(join(repositoryRoot, group), { withFileTypes: true }).flatMap((entry) => {
      const source = join(repositoryRoot, group, entry.name, "src");
      try {
        return sources(source);
      } catch {
        return [];
      }
    }),
  );
}

function isReadOnlyOptions(node: ts.Expression | undefined): boolean {
  return (
    node !== undefined &&
    ts.isObjectLiteralExpression(node) &&
    node.properties.some(
      (property) =>
        ts.isPropertyAssignment(property) &&
        property.name.getText() === "readOnly" &&
        property.initializer.kind === ts.SyntaxKind.TrueKeyword,
    )
  );
}

/** The name the connection is stored under: `const x = new …`, `x = new …` or `this.db = new …`, through `a ? new … : …`. */
function boundName(node: ts.Node): string | undefined {
  let current = node.parent;
  while (ts.isConditionalExpression(current) || ts.isParenthesizedExpression(current)) current = current.parent;
  if (ts.isVariableDeclaration(current)) return current.name.getText();
  if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    return current.left.getText();
  return undefined;
}

function enclosingFunction(node: ts.Node): ts.Node | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current && !ts.isFunctionLike(current)) current = current.parent;
  return current;
}

function functionName(node: ts.Node | undefined): string {
  if (!node) return "<module>";
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) return node.name.getText();
  if (ts.isConstructorDeclaration(node)) return "constructor";
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent)) return parent.name.getText();
  return "<anonymous>";
}

function passesToSetup(scope: ts.Node, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(node) && node.arguments[0]?.getText() === name) {
      const callee = node.expression;
      const calleeName = ts.isPropertyAccessExpression(callee) ? callee.name.getText() : callee.getText();
      if (SETUP_CALLS.has(calleeName) || SETUP_PARAMETERS.has(calleeName)) found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return found;
}

function openings(): Opening[] {
  return productSourceFiles().flatMap((path) => {
    const text = readFileSync(path, "utf8");
    if (!text.includes("new DatabaseSync(")) return [];
    const file = relative(repositoryRoot, path).split(sep).join("/");
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const found: Opening[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isNewExpression(node) && node.expression.getText() === "DatabaseSync") {
        const [location, options] = node.arguments ?? [];
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        const scope = enclosingFunction(node);
        const name = boundName(node);
        const site = `${file}#${functionName(scope)}:${name ?? "<unbound>"}`;
        let kind: Opening["kind"];
        if (location && ts.isStringLiteral(location) && location.text === ":memory:") kind = "memory";
        else if (isReadOnlyOptions(options)) kind = "read-only";
        else kind = scope && name && passesToSetup(scope, name) ? "configured" : "unconfigured";
        found.push({ site, line, kind });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });
}

describe("writable SQLite connections", () => {
  const all = openings();

  it("finds the connection openings it checks", () => {
    expect(all.filter((opening) => opening.kind === "configured").map((opening) => opening.site)).toEqual(
      expect.arrayContaining([
        "packages/storage/src/store.ts#constructor:this.db",
        "packages/storage/src/database-maintenance.ts#maintainDatabase:database",
        "packages/storage/src/database-maintenance.ts#repairStoredTimes:database",
        "packages/storage/src/database-redaction.ts#redactDatabase:database",
        "packages/storage/src/backup.ts#restoreDatabase:db",
      ]),
    );
  });

  it("every writable connection goes through the connection setup function", () => {
    const unconfigured = all
      .filter((opening) => opening.kind === "unconfigured" && !NEVER_WRITE_A_PAGE.has(opening.site))
      .map((opening) => `${opening.site} (line ${opening.line})`);
    expect(unconfigured).toEqual([]);
  });

  it("lists only connections that still exist and are not configured", () => {
    const unconfiguredSites = new Set(
      all.filter((opening) => opening.kind === "unconfigured").map((opening) => opening.site),
    );
    expect([...NEVER_WRITE_A_PAGE.keys()].filter((site) => !unconfiguredSites.has(site))).toEqual([]);
  });

  it("every restore passes the database initializer as the staging setup", () => {
    const callers = productSourceFiles().flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/initializeStaging: \((\w+)\) => (\w+)\(\1,/g)].map((match) => match[2]),
    );
    expect(callers.length).toBeGreaterThan(0);
    expect(new Set(callers)).toEqual(new Set(["initializeWorkIntelligenceDatabase"]));
  });
});
