// Where a Git fact can come from is a set of places, and each set is read from the syntax trees of the product (#706 A3 r5).
// A Git fact (a HEAD, a branch, a checkout, changed files, a fingerprint, the id a prefix names) is only the output of a
// Git process whose argv is the witness (`discoverArguments`) or `pin(W) ++ sub` (`pin`), and only `git-witness.ts` makes
// either. The types cannot stop a second source (another process, a read of `.git/HEAD`, a cast to a fact type), so each
// is a set that must equal the declared one, each row with its reason; a place that joins a set without a row, or a row
// whose place left it, is red. Every set is a formula over the trees of `packages/*/src` and `apps/*/src`, never a list
// found by hand; a place is (file, the top-level declaration it is in):
//   S1  Reads   = { file : a literal that holds a `.git` path segment, or names HEAD / refs / packed-refs / commondir / ... }
//   S2  Spawn   = { place : a call of exec/execFile/spawn... whose command is the literal "git" }
//   S3  Uses    = { (place, name) : an identifier of startGit, startGitSync, pin, pinnedArguments, discoverArguments, admit }
//   S4  Exports = the exported names of git-witness.ts (every export form: function, const, class, type, `export { }`, `export *`)
//   S5  Callers = { (file, name) : a file that imports a function that starts a Git process from git-witness.js }
//   S6  Casts   = { (place, type) : `as T` or `<T>x` where T names a fact type }
//   S7  Flags   = { place : a literal that starts with --git-dir or --work-tree, or is GIT_DIR or GIT_WORK_TREE }
//   Imports = { file in packages/*/src and apps/*/src : loads node:child_process by an import, a re-export, import(), require() or createRequire }
// Imports is the first layer: a process cannot be started without the module, whatever the call is named (`promisify(execFile)`,
// an alias, `.call`), so each file that holds it is a row with its reason. S2 is the second layer, for what a file that is a row does.
// A comment or a string is not a node, so neither can hide or fake a hit. What no set sees: a command built from pieces
// (`"g" + "it"`), a name bound to the literal and passed on, a module named by an expression (`import(name)`), and wrong
// logic inside a declared place; the behaviour test of the argv (`git-pinned-arguments.test.ts`) holds the last. Nor does any
// set see what the type system cannot stop: a spread that overrides the fields of a fact, a value that is `any`, an `as unknown as`.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { moduleFacts, sourceFilesOf } from "../helpers/module-loads.js";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

function productFiles(): string[] {
  const found: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== "dist" && entry.name !== "tests") walk(path);
      } else if (/\.(?:ts|mts|mjs|js|vue)$/.test(entry.name) && !/\.d\.ts$|\.test\./.test(entry.name)) {
        found.push(path);
      }
    }
  };
  for (const group of ["packages", "apps"]) {
    for (const entry of readdirSync(join(repositoryRoot, group), { withFileTypes: true })) {
      if (entry.isDirectory()) {
        try {
          walk(join(repositoryRoot, group, entry.name, "src"));
        } catch {
          // A package with no src folder has nothing to scan.
        }
      }
    }
  }
  return found.map((file) => relative(repositoryRoot, file).replaceAll("\\", "/")).sort();
}

const files = productFiles().map((file) => {
  const text = readFileSync(join(repositoryRoot, file), "utf8");
  return { file, text, trees: sourceFilesOf(file, text) };
});

function visit(node: ts.Node, action: (node: ts.Node) => void): void {
  action(node);
  ts.forEachChild(node, (child) => visit(child, action));
}

/** The files with at least one node `hit` accepts, with how many; a set of files is the keys. */
function filesWith(hit: (node: ts.Node, tree: ts.SourceFile) => boolean, only = (_file: string) => true): string[] {
  return files
    .filter(({ file, trees }) => {
      if (!only(file)) return false;
      let found = false;
      for (const tree of trees) visit(tree, (node) => void (found ||= hit(node, tree)));
      return found;
    })
    .map(({ file }) => file);
}

const calleeName = (call: ts.CallExpression): string | undefined =>
  ts.isIdentifier(call.expression)
    ? call.expression.text
    : ts.isPropertyAccessExpression(call.expression)
      ? call.expression.name.text
      : undefined;

const isText = (
  node: ts.Node,
): node is
  ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateHead | ts.TemplateMiddle | ts.TemplateTail =>
  ts.isStringLiteral(node) ||
  ts.isNoSubstitutionTemplateLiteral(node) ||
  ts.isTemplateHead(node) ||
  ts.isTemplateMiddle(node) ||
  ts.isTemplateTail(node);

const SPAWNERS = new Set(["exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync", "fork"]);
const DOT_GIT_SEGMENT = /(?:^|[\\/])\.git(?:$|[\\/])/;
const METADATA_NAMES = new Set(["HEAD", "packed-refs", "commondir", "gitdir", "worktrees", "config", "objects"]);
const PATH_CALLS = new Set([
  "join",
  "resolve",
  "safeExistingProjectPath",
  "readFileSync",
  "openSync",
  "statSync",
  "lstatSync",
  "opendirSync",
  "readSmall",
  "readRegularFileUtf8",
  "existsSync",
  "readdirSync",
  "readFile",
  "access",
]);
/** The types only git-witness.ts makes (no other file declares a function that returns one). */
const WITNESS_TYPES = new Set(["GitScope", "ConfirmedScope", "HeadObservation", "ObservedCommit", "Witnessed"]);
/** Every type that stands for something a Git process printed, and is written as a fact: a cast to one is a place in a table. */
const FACT_TYPES = new Set([...WITNESS_TYPES, "GitObservedChanges", "CapturedFingerprint"]);
const WITNESS_FILE = "packages/storage/src/git-witness.ts";
const PROCESS_FUNCTIONS = new Set(["witnessGit", "witnessGitSync", "pinnedGit", "pinnedGitSync"]);
const ARGV_NAMES = new Set(["startGit", "startGitSync", "pin", "pinnedArguments", "discoverArguments", "admit"]);

const spawnsGit = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  SPAWNERS.has(calleeName(node) ?? "") &&
  node.arguments[0] !== undefined &&
  isText(node.arguments[0]) &&
  node.arguments[0].text === "git";

const readsGitFiles = (node: ts.Node): boolean => {
  if (isText(node) && DOT_GIT_SEGMENT.test(node.text)) return true;
  if (isText(node) && node.text === ".git") return true;
  if (!ts.isCallExpression(node) || !PATH_CALLS.has(calleeName(node) ?? "")) return false;
  return node.arguments.some(
    (argument) => isText(argument) && (METADATA_NAMES.has(argument.text) || argument.text.startsWith("refs/")),
  );
};

const namesFactType = (type: ts.TypeNode, names: ReadonlySet<string> = FACT_TYPES): boolean => {
  let found = false;
  visit(type, (node) => void (found ||= ts.isTypeReferenceNode(node) && names.has(node.typeName.getText())));
  return found;
};

const castsToFactType = (node: ts.Node): boolean =>
  (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && namesFactType(node.type);

const CHILD_PROCESS_MODULE = /^(?:node:)?child_process$/;

/** Every file that loads `node:child_process` as a value, in any form `moduleFacts` reads (a type-only import cannot start a process). */
const loadsChildProcess = (file: string, text: string, trees?: ts.SourceFile[]): boolean =>
  moduleFacts(file, text, trees).loads.some((specifier) => CHILD_PROCESS_MODULE.test(specifier));

/** Why each file that can start a process holds the module. Only `git-witness.ts` starts Git for a fact. */
const CHILD_PROCESS_IMPORTERS: Readonly<Record<string, string>> = {
  "apps/mcp/src/launcher.ts": "the stdio launcher starts the MCP server's own child process (node), not Git",
  "apps/server/src/backup-worker-client.ts": "forks the backup worker",
  "apps/server/src/doctor-core.ts": "the doctor asks for the pnpm version",
  "apps/server/src/folder-picker.ts": "runs the operating system's folder picker",
  "apps/server/src/usage-worker-client.ts": "forks the usage worker",
  "apps/server/src/user-service.ts": "installs and queries the operating system's service manager",
  "packages/agent-setup/src/plan.ts":
    "reads the repository the installer was installed from (L-7: not a fact of an observed project)",
  "packages/desktop-core/src/agents/handshake.ts": "starts the Agent client programs of the desktop shell",
  "packages/desktop-core/src/backend/node-dependencies.ts":
    "starts the backend of the desktop shell and kills its process tree",
  "packages/desktop-core/src/legacy-service/detect.ts": "asks the service manager for a legacy service",
  "packages/desktop-core/src/runtime/windows-acl.ts": "runs the Windows tools that read and set a folder's access list",
  "packages/shared/src/process-start.ts": "asks ps or PowerShell when a process started, not Git",
  "packages/shared/src/storage-risk-node.ts":
    "asks the operating system whether a database folder is on a network drive",
  [WITNESS_FILE]: "the one place a Git process starts for a fact (S2 names its two functions)",
};

/** The top-level declaration a node is in: its name, or `(top level)` for a statement that declares nothing. */
function declarationOf(node: ts.Node): string {
  let current = node;
  while (current.parent && !ts.isSourceFile(current.parent)) current = current.parent;
  if (ts.isFunctionDeclaration(current) || ts.isClassDeclaration(current)) return current.name?.text ?? "(anonymous)";
  if (ts.isVariableStatement(current)) {
    const declaration = current.declarationList.declarations[0];
    return declaration && ts.isIdentifier(declaration.name) ? declaration.name.text : "(pattern)";
  }
  return "(top level)";
}

/** `file#declaration` of every node `hit` accepts, one entry per node (a second hit in the same place is a second entry). */
function placesWith(hit: (node: ts.Node) => boolean): string[] {
  const found: string[] = [];
  for (const { file, trees } of files) {
    for (const tree of trees) visit(tree, (node) => void (hit(node) && found.push(`${file}#${declarationOf(node)}`)));
  }
  return found.sort();
}

const hasExport = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true;

/** Every name a file exports, in every form (declarations, `export { }`, `export *`, `export default`). */
function exportsOf(file: string): string[] {
  const names: string[] = [];
  for (const { file: name, trees } of files) {
    if (name !== file) continue;
    for (const tree of trees) {
      for (const statement of tree.statements) {
        if (ts.isExportDeclaration(statement)) {
          if (statement.exportClause && ts.isNamedExports(statement.exportClause))
            for (const element of statement.exportClause.elements) names.push(element.name.text);
          else names.push("*");
        } else if (ts.isExportAssignment(statement)) {
          names.push("default");
        } else if (hasExport(statement)) {
          if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations)
              names.push(ts.isIdentifier(declaration.name) ? declaration.name.text : "(pattern)");
          } else if (
            (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
            statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)
          ) {
            names.push("default");
          } else if (
            ts.isFunctionDeclaration(statement) ||
            ts.isClassDeclaration(statement) ||
            ts.isTypeAliasDeclaration(statement) ||
            ts.isInterfaceDeclaration(statement) ||
            ts.isEnumDeclaration(statement)
          ) {
            names.push(statement.name?.text ?? "(anonymous)");
          } else {
            names.push("(other)");
          }
        }
      }
    }
  }
  return names.sort();
}

/** (file, name) of every function that starts a Git process taken from git-witness: by import, namespace import, or dynamic import. */
function processCallers(): string[] {
  const found: string[] = [];
  const isWitnessModule = (specifier: string) => /(?:^|\/)git-witness(?:\.js)?$/.test(specifier);
  for (const { file, trees } of files) {
    if (file === WITNESS_FILE) continue;
    for (const tree of trees) {
      visit(tree, (node) => {
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier) &&
          isWitnessModule(node.moduleSpecifier.text)
        ) {
          const clause = ts.isImportDeclaration(node) ? node.importClause : node.exportClause;
          if (clause === undefined) return;
          if (ts.isImportClause(clause) && clause.isTypeOnly) return;
          if (ts.isExportDeclaration(node) && node.isTypeOnly) return;
          const bindings = ts.isImportClause(clause) ? clause.namedBindings : clause;
          if (bindings === undefined || ts.isNamespaceImport(bindings) || ts.isNamespaceExport(bindings))
            found.push(`${file}#*`);
          else
            for (const element of bindings.elements)
              if (!element.isTypeOnly && PROCESS_FUNCTIONS.has((element.propertyName ?? element.name).text))
                found.push(`${file}#${(element.propertyName ?? element.name).text}`);
        } else if (
          ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword &&
          node.arguments[0] !== undefined &&
          isText(node.arguments[0]) &&
          isWitnessModule(node.arguments[0].text)
        ) {
          found.push(`${file}#*`);
        }
      });
    }
  }
  return found.sort();
}

/** (place, name) of every use of a name that makes an argv or starts a process, inside git-witness.ts. */
function argvUses(): string[] {
  const found = new Set<string>();
  for (const { file, trees } of files) {
    if (file !== WITNESS_FILE) continue;
    for (const tree of trees) {
      visit(tree, (node) => {
        if (!ts.isIdentifier(node) || !ARGV_NAMES.has(node.text)) return;
        const parent = node.parent;
        const declaresIt =
          (ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent) || ts.isParameter(parent)) &&
          parent.name === node;
        if (!declaresIt) found.add(`${declarationOf(node)} -> ${node.text}`);
      });
    }
  }
  return [...found].sort();
}

/** (place, type) of every cast to a fact type: the type names a cast mentions. */
function castTypes(): string[] {
  const found = new Set<string>();
  for (const { file, trees } of files) {
    for (const tree of trees) {
      visit(tree, (node) => {
        if (!castsToFactType(node)) return;
        const cast = node as ts.AsExpression | ts.TypeAssertion;
        visit(cast.type, (inner) => {
          if (ts.isTypeReferenceNode(inner) && FACT_TYPES.has(inner.typeName.getText()))
            found.add(`${file}#${declarationOf(node)} as ${inner.typeName.getText()}`);
        });
      });
    }
  }
  return [...found].sort();
}

/** (file, name) of every exported function or constant outside git-witness that is declared to return a fact type. */
function outsideMakers(): string[] {
  const found: string[] = [];
  for (const { file, trees } of files) {
    if (file === WITNESS_FILE) continue;
    for (const tree of trees) {
      for (const statement of tree.statements) {
        if (ts.isFunctionDeclaration(statement) && statement.name && hasExport(statement)) {
          if (statement.type !== undefined && namesFactType(statement.type, WITNESS_TYPES))
            found.push(`${file}#${statement.name.text}`);
        } else if (ts.isVariableStatement(statement) && hasExport(statement)) {
          for (const declaration of statement.declarationList.declarations)
            if (declaration.type !== undefined && namesFactType(declaration.type, WITNESS_TYPES))
              found.push(`${file}#${declaration.name.getText()}`);
        }
      }
    }
  }
  return found.sort();
}

describe("the sources of a Git fact are the declared files (#706 A3 r4: the third time cannot be a new reader)", () => {
  it("the scan reads the product: a known file of each kind is in it", () => {
    const names = files.map(({ file }) => file);
    expect(names).toContain("packages/storage/src/store.ts");
    expect(names).toContain("apps/mcp/src/server.ts");
    expect(names.some((name) => name.endsWith(".vue"))).toBe(true);
    expect(names.some((name) => /\.test\./.test(name))).toBe(false);
  });

  it("S2: a `git` process starts in two places of git-witness.ts (one asynchronous, one synchronous), and in the installer", () => {
    expect(placesWith(spawnsGit)).toEqual(
      [
        // The installer reads the repository it was installed from, not the project it observes (L-7, a card of its own).
        "packages/agent-setup/src/plan.ts#publishedSkillHashes",
        `${WITNESS_FILE}#startGit`,
        `${WITNESS_FILE}#startGitSync`,
      ].sort(),
    );
    // Neither place is exported: a caller starts a process only by the functions that make its argv.
    expect(exportsOf(WITNESS_FILE)).not.toContain("startGit");
    expect(exportsOf(WITNESS_FILE)).not.toContain("startGitSync");
  });

  it("S3: the two places that start a process are reached only by the functions that make an argv, and an argv is made in two", () => {
    expect(argvUses()).toEqual([
      "pinnedArguments -> pin",
      "pinnedGit -> pinnedArguments",
      "pinnedGit -> startGit",
      "pinnedGitSync -> pinnedArguments",
      "pinnedGitSync -> startGitSync",
      "witnessGit -> admit",
      "witnessGit -> discoverArguments",
      "witnessGit -> startGit",
      "witnessGitSync -> admit",
      "witnessGitSync -> discoverArguments",
      "witnessGitSync -> startGitSync",
    ]);
  });

  it("S4: git-witness.ts exports five types and seven functions, and nothing that starts a process or makes an argv", () => {
    expect(exportsOf(WITNESS_FILE)).toEqual(
      [
        "ConfirmedScope",
        "GitScope",
        "HeadObservation",
        "ObservedCommit",
        "Witnessed",
        "confirmedScope",
        "gitScope",
        "observeHead",
        "pinnedGit",
        "pinnedGitSync",
        "witnessGit",
        "witnessGitSync",
      ].sort(),
    );
  });

  it("S5: the functions that start a process are used by the three readers, each by its own pair, and by the check of a grant", () => {
    expect(processCallers()).toEqual(
      [
        "packages/storage/src/baseline-fingerprint.ts#pinnedGit",
        "packages/storage/src/baseline-fingerprint.ts#witnessGit",
        "packages/storage/src/git-change-observation.ts#pinnedGit",
        "packages/storage/src/git-change-observation.ts#witnessGit",
        "packages/storage/src/git-facts.ts#pinnedGitSync",
        "packages/storage/src/git-facts.ts#witnessGitSync",
        // The user's grant of a checkout is checked by the witness alone; it reads no fact.
        "packages/storage/src/project-git-source-service.ts#witnessGit",
      ].sort(),
    );
  });

  it("S7: `--git-dir`, `--work-tree`, GIT_DIR and GIT_WORK_TREE are written in `pin` and nowhere else", () => {
    const flag = (node: ts.Node): boolean =>
      isText(node) &&
      (/^--(?:git-dir|work-tree)/.test(node.text) || node.text === "GIT_DIR" || node.text === "GIT_WORK_TREE");
    expect(placesWith(flag)).toEqual([`${WITNESS_FILE}#pin`, `${WITNESS_FILE}#pin`]);
  });

  it("only checkout-location.ts reads the files inside `.git`: the pointer, the config, the commondir, the worktree list", () => {
    expect(filesWith(readsGitFiles)).toEqual(["packages/storage/src/checkout-location.ts"]);
  });

  it("checkout-location.ts names the files it reads, and HEAD, refs and objects are not among them", () => {
    const names = new Set<string>();
    for (const { file, trees } of files) {
      if (file !== "packages/storage/src/checkout-location.ts") continue;
      for (const tree of trees) {
        visit(tree, (node) => {
          if (ts.isCallExpression(node) && calleeName(node) === "join") {
            for (const argument of node.arguments) if (isText(argument)) names.add(argument.text);
          }
        });
      }
    }
    expect([...names].sort()).toEqual([".git", "commondir", "config", "gitdir", "worktrees"]);
  });

  it("S6: a value is said to be a fact type in eight places: five in git-witness.ts, one per reader that gives a read", () => {
    expect(castTypes()).toEqual(
      [
        "packages/storage/src/baseline-fingerprint.ts#captureBaselineFingerprint as CapturedFingerprint",
        "packages/storage/src/git-change-observation.ts#observeGitChangedFileChanges as GitObservedChanges",
        // Read back from a note only `origin = 'server'` wrote, which only takes an `ObservedCommit`.
        "packages/storage/src/segment-base.ts#readSegmentBase as ObservedCommit",
        `${WITNESS_FILE}#admit as Witnessed`,
        `${WITNESS_FILE}#confirmedScope as ConfirmedScope`,
        `${WITNESS_FILE}#gitScope as GitScope`,
        `${WITNESS_FILE}#observeHead as HeadObservation`,
        `${WITNESS_FILE}#observeHead as ObservedCommit`,
      ].sort(),
    );
  });

  it("Imports: the files of the whole product that load node:child_process are the declared ones, each with its reason", () => {
    const found = files.filter(({ file, text, trees }) => loadsChildProcess(file, text, trees)).map(({ file }) => file);
    expect(found).toContain(WITNESS_FILE);
    expect(found.sort()).toEqual(Object.keys(CHILD_PROCESS_IMPORTERS).sort());
    for (const reason of Object.values(CHILD_PROCESS_IMPORTERS)) expect(reason.length).toBeGreaterThan(10);
    expect(found.filter((file) => file.startsWith("packages/storage/src/"))).toEqual([WITNESS_FILE]);
  });

  it("Imports sees every way to load the module, so a reader written with `promisify`, an alias, a dynamic import or `.call` is a row", () => {
    const sources = {
      promisify: `import { execFile } from "node:child_process"; const run = promisify(execFile); run("git", ["rev-parse"]);`,
      alias: `import * as cp from "child_process"; cp.execFileSync.call(undefined, "git", ["rev-parse"]);`,
      dynamic: `const { execFileSync: run } = await import("node:child_process"); run("git", ["rev-parse"]);`,
      require: `const run = require("node:child_process").execFileSync; run("git", ["rev-parse"]);`,
      createRequire: `import { createRequire } from "node:module"; const load = createRequire(import.meta.url); load("child_process");`,
      reexport: `export { execFile as run } from "node:child_process";`,
      equals: `import cp = require("child_process"); cp.execFileSync("git", ["rev-parse"]);`,
    };
    for (const [name, text] of Object.entries(sources))
      expect(loadsChildProcess(`probe-${name}.ts`, text), name).toBe(true);
    expect(loadsChildProcess("probe-type.ts", `import type { ChildProcess } from "node:child_process";`)).toBe(false);
    expect(loadsChildProcess("probe-other.ts", `import { join } from "node:path"; join("a", "b");`)).toBe(false);
  });

  it("no other file declares a function or a constant that returns a fact type", () => {
    expect(outsideMakers()).toEqual([]);
  });
});
