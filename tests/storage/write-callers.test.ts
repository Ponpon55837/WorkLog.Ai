/*
 *   Opens = { (file, function) : it takes the write lock itself } = the rows below, each with its reason
 *   a write a project can refuse ∉ Opens: it goes through `writeFor` or `writeAdmitted`, which ask the project under the
 *   lock and answer a call sent again without it
 *
 * Read from the syntax trees, so a renamed import counts, a comment does not, and a second use in a listed function is a
 * second row. The two ways past the name are closed too: the module is loaded by a named import only, and "BEGIN
 * IMMEDIATE" is written out only by the files that work on a whole database file, or that only try its lock.
 */
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { notIn, pathsUnder } from "../helpers/listed-files.js";
import { sourceFilesOf } from "../helpers/module-loads.js";

const storageRoot = join(dirname(fileURLToPath(import.meta.url)), "../../packages/storage/src");
const OPENERS = ["runImmediateTransaction", "runImmediateTransactionWithBackup"];
const DEFINED_IN = ["sqlite-transaction", "pre-write-backup"];

/** Who opens a write transaction itself, once each, and why no project can refuse that write. */
const OPENS: Readonly<Record<string, string>> = {
  "observation-stamp.ts#writeAdmitted": "the entry every other write goes through",
  "agent-read-audit-service.ts#record": "the log of a read, which the read's own gate let through or refused",
  "agent-read-audit-service.ts#prune": "drops log rows past their age, of every project",
  "session-record-service.ts#pruneWorkSummaryUpdateHistory": "drops replies past their age, of every project",
  "stalled-requests.ts#failStalledRequests": "gives up requests by their age alone, whatever the project",
  "project-git-source-service.ts#write": "the user's own change of the grant a gate reads",
  "project-location-service.ts#updateLocation": "the user's own move of the folder a gate reads",
  "project-repository.ts#add": "makes the project's row: none is there to refuse",
  "project-repository.ts#update": "the user's own change of the status a gate reads",
  "project-deletion-service.ts#removeProject": "the user deletes the project, whatever its status",
  "session-deletion-service.ts#removeSession": "the user deletes a Session, whatever its project's status",
  "project-data-transfer.ts#writePlanned": "the user's import, which may make the project",
  "pre-write-backup.ts#copyThenWrite": "opens it for those three, in a database with no file",
  "pre-write-backup.ts#writeWithBackup": "opens it for those three, once the backup is made",
  "file-rewrite.ts#clearFileRewriteDebt": "a mark on the whole file",
  "database-initialization.ts#openOrUpgrade": "the schema of the whole file",
  "database-initialization.ts#settleFailedUpgrade":
    "decides whether the backup of the whole file goes, after an upgrade that failed",
  "projector/maintenance.ts#rebuildProjectionOn": "derived rows of every project",
  "projector/projector.ts#sliceTransaction": "derived rows of every project",
};

/** The files that write the statement out; `long-write.ts` rolls it back at once, to see whether the lock is free. */
const WRITES_BEGIN = [
  "backup.ts",
  "database-open.ts",
  "database-redaction.ts",
  "long-write.ts",
  "sqlite-transaction.ts",
];

const files = pathsUnder(storageRoot).filter((path) => path.endsWith(".ts"));
const trees = files.flatMap((file) =>
  sourceFilesOf(join(storageRoot, file), readFileSync(join(storageRoot, file), "utf8")).map((tree) => ({ file, tree })),
);

function nodesOf(root: ts.Node): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

/** The named function or method around a node. */
function functionAround(node: ts.Node): string {
  for (let at = node.parent; at; at = at.parent) {
    if ((ts.isFunctionDeclaration(at) || ts.isMethodDeclaration(at)) && at.name) return at.name.getText();
    if (ts.isConstructorDeclaration(at)) return "constructor";
  }
  return "(top level)";
}

const loadsOpener = (node: ts.ImportDeclaration | ts.ExportDeclaration): boolean =>
  node.moduleSpecifier !== undefined &&
  ts.isStringLiteral(node.moduleSpecifier) &&
  DEFINED_IN.includes(basename(node.moduleSpecifier.text, ".js"));

/** The names a file has the openers under: what it defines, and what it imports, renamed or not. */
function openersIn(nodes: readonly ts.Node[]): Set<string> {
  return new Set(
    nodes.flatMap((node) => {
      if (ts.isFunctionDeclaration(node) && node.name && OPENERS.includes(node.name.text)) return [node.name.text];
      if (ts.isImportSpecifier(node) && OPENERS.includes((node.propertyName ?? node.name).text))
        return [node.name.text];
      return [];
    }),
  );
}

function opened(): string[] {
  return trees.flatMap(({ file, tree }) => {
    const nodes = nodesOf(tree);
    const names = openersIn(nodes);
    return nodes
      .filter((node) => ts.isIdentifier(node) && names.has(node.text))
      .filter(({ parent }) => !ts.isImportSpecifier(parent) && !ts.isFunctionDeclaration(parent))
      .map((node) => `${file}#${functionAround(node)}`);
  });
}

describe("who opens a write transaction itself", () => {
  it("is each function listed here, once, and no other", () => {
    expect(opened().sort()).toEqual(Object.keys(OPENS).sort());
  });

  it("loads the openers by a named import, and hands them on to no other module", () => {
    const others = trees.flatMap(({ file, tree }) =>
      nodesOf(tree).flatMap((node) => {
        if (ts.isExportDeclaration(node) && loadsOpener(node)) return [`${file} exports them`];
        if (ts.isImportDeclaration(node) && loadsOpener(node)) {
          const named = node.importClause?.namedBindings;
          return named && ts.isNamedImports(named) ? [] : [`${file} imports the whole module`];
        }
        const text = ts.isStringLiteralLike(node) && ts.isCallExpression(node.parent) ? node.text : "";
        return DEFINED_IN.includes(basename(text, ".js")) ? [`${file} loads it by a call`] : [];
      }),
    );
    expect(others).toEqual([]);
  });

  it("writes the statement out only in the files that own a database file", () => {
    const writers = trees
      .filter(({ tree }) =>
        nodesOf(tree).some(
          (node) => ts.isStringLiteralLike(node) && /^\s*BEGIN\s+(IMMEDIATE|EXCLUSIVE)/i.test(node.text),
        ),
      )
      .map(({ file }) => file);
    expect(writers).toEqual(WRITES_BEGIN);
    expect(notIn(WRITES_BEGIN, files)).toEqual([]);
  });
});
