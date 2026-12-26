import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/*
 * On POSIX, closing any descriptor of a file drops every lock the process holds on it (fcntl(2)), SQLite's included. So a
 * process that has the live database open never opens it by another handle: not to hash it, size its header or copy it
 * (#676: what another program then saved was lost and the indexes damaged). Read it through the connection. The rule
 * cannot be read from a path, so every way product code opens or reads a file is listed here with what it opens, and a
 * new one is added only with a reason why it is never the live database.
 */

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const SOURCES = ["packages/storage/src", "apps/server/src", "apps/mcp/src"];
const OPENERS = new Set([
  "openSync",
  "open",
  "readFileSync",
  "readFile",
  "createReadStream",
  "copyFileSync",
  "copyFile",
]);
const FS = new Set(["node:fs", "node:fs/promises", "fs", "fs/promises"]);

const DECLARED: Record<string, readonly [readonly string[], string]> = {
  "apps/mcp/src/agent-observation.ts": [["readFile×1"], "the Agent observation file"],
  "apps/mcp/src/agent-resources.ts": [["readFileSync×1"], "a document of the repository"],
  "apps/mcp/src/codex-finalize-reminder-core.ts": [["openSync×2", "readFileSync×1"], "its own marker files"],
  "apps/mcp/src/eval-recall-core.ts": [["readFileSync×1"], "a question file"],
  "apps/mcp/src/launcher.ts": [["readFileSync×3"], "program files"],
  "apps/mcp/src/regular-file-read.ts": [["openSync×1"], "a changed file of a tracked project"],
  "apps/mcp/src/supervision.ts": [["readFileSync×1"], "a program file"],
  "apps/server/src/desktop-child.ts": [["readFileSync×1"], "the App's operation journal"],
  "apps/server/src/doctor-core.ts": [["readFileSync×4"], "configuration and package files"],
  "apps/server/src/routes/system.ts": [["createReadStream×2"], "an export in the API's private transfer folder"],
  "apps/server/src/static-files.ts": [["createReadStream×1"], "a file of the web build"],
  "apps/server/src/transfer-workspace.ts": [["readFileSync×1"], "a marker file"],
  "apps/server/src/user-service.ts": [["readFileSync×1"], "the service configuration"],
  "packages/storage/src/backup.ts": [["openSync×4"], "a backup, a staged copy, or a name it reserves"],
  "packages/storage/src/baseline-fingerprint.ts": [["readFile×1"], "a file of a tracked project"],
  "packages/storage/src/checkout-location.ts": [["openSync×1"], "a file of a Git folder"],
  "packages/storage/src/database-file-permissions.ts": [["openSync×1"], "a new database, created before it is opened"],
  "packages/storage/src/project-data-export-stream.ts": [["openSync×2"], "the export and its spill files"],
  "packages/storage/src/project-data-import-stream.ts": [["openSync×1"], "the file being imported"],
  "packages/storage/src/project-data-spill.ts": [["openSync×1"], "a spill file"],
  "packages/storage/src/regular-file-read.ts": [["openSync×1"], "a changed file of a tracked project"],
  "packages/storage/src/restore-keys.ts": [["openSync×1"], "a restore's source, or the database under its name lock"],
};

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.ts$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

/**
 * `opener×uses` for each opener a file takes from `node:fs`, so a second open in a listed file is seen too. A
 * whole-module import takes them all and is `*`.
 */
function openersOf(path: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ESNext, true);
  const uses = new Map<string, number>();
  let whole = false;
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    if (!FS.has(statement.moduleSpecifier.text) || !clause || clause.isTypeOnly) continue;
    if (clause.name || (clause.namedBindings && ts.isNamespaceImport(clause.namedBindings))) whole = true;
    else if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const element of clause.namedBindings.elements) {
        const name = (element.propertyName ?? element.name).text;
        if (OPENERS.has(name)) uses.set(element.name.text, 0);
        if (name === "promises") whole = true;
      }
    }
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [specifier] = node.arguments;
      if (specifier && ts.isStringLiteral(specifier) && FS.has(specifier.text)) whole = true;
    }
    if (ts.isIdentifier(node) && uses.has(node.text)) {
      // `db.open()` and `{ open: ... }` name something else.
      const parent = node.parent;
      const isMemberName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent)) && parent.name === node);
      if (!isMemberName) uses.set(node.text, uses.get(node.text)! + 1);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return [...(whole ? ["*"] : []), ...[...uses].map(([name, count]) => `${name}×${count}`)].sort();
}

describe("no product code opens the live database by another handle (#676)", () => {
  it("lists every file that can open one, with what it opens", () => {
    const found = Object.fromEntries(
      SOURCES.flatMap((root) => sources(join(repositoryRoot, root)))
        .map((path) => [relative(repositoryRoot, path).split(sep).join("/"), openersOf(path)] as const)
        .filter(([, openers]) => openers.length > 0),
    );
    // One more open, anywhere, is a line to add here with what it opens.
    expect(found).toEqual(Object.fromEntries(Object.entries(DECLARED).map(([file, [openers]]) => [file, openers])));
  });

  // `serialize()` holds the whole database in memory: an upgrade of a large one is then ended by the system (#676).
  it("never reads a whole database into memory", () => {
    const found = SOURCES.flatMap((root) => sources(join(repositoryRoot, root))).filter((path) =>
      /\.serialize\s*\(/.test(readFileSync(path, "utf8")),
    );
    expect(found).toEqual([]);
  });
});
