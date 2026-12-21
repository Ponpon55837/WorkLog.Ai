// Where a Git fact can come from is a set of files, and the set is read from the syntax trees of the product (#706 A3 r4).
// A Git fact (a HEAD, a branch, a checkout, changed files, a fingerprint, the id a prefix names) is only the rest of a Git
// process that passed the three-line witness, and only `git-witness.ts` makes one. The types cannot stop a second source
// (another process, a read of `.git/HEAD`, a cast to a fact type), so each is a set that must equal the declared one, each
// row with its reason; a file that joins a set without a row, or a row whose file left it, is red. Every set is a formula
// over the trees of `packages/*/src` and `apps/*/src`, never a list of file names found by hand:
//   Spawn   = { file : a call of exec/execFile/spawn… whose command is the literal "git" }
//   Reads   = { file : a literal that holds a `.git` path segment, or names HEAD / refs / packed-refs / commondir / gitdir /
//               worktrees / config / objects as the segment of a path call }
//   Casts   = { file : `as T` or `<T>x` where T names GitScope, ConfirmedScope, HeadObservation or ObservedCommit }
//   Imports = { file in packages/storage/src : imports node:child_process }
//   Makers  = { (file, name) : an exported function that returns one of those four types, or the witnessed rest }
// A comment or a string is not a node, so neither can hide or fake a hit.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { sourceFilesOf } from "../helpers/module-loads.js";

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

const files = productFiles().map((file) => ({
  file,
  trees: sourceFilesOf(file, readFileSync(join(repositoryRoot, file), "utf8")),
}));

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
const FACT_TYPES = new Set(["GitScope", "ConfirmedScope", "HeadObservation", "ObservedCommit"]);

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

const namesFactType = (type: ts.TypeNode): boolean => {
  let found = false;
  visit(type, (node) => void (found ||= ts.isTypeReferenceNode(node) && FACT_TYPES.has(node.typeName.getText())));
  return found;
};

const castsToFactType = (node: ts.Node): boolean =>
  (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && namesFactType(node.type);

const importsChildProcess = (node: ts.Node): boolean =>
  ts.isImportDeclaration(node) &&
  ts.isStringLiteral(node.moduleSpecifier) &&
  /^(?:node:)?child_process$/.test(node.moduleSpecifier.text);

/** (file, name) of every exported function whose declared result is a fact type, and every exported one of git-witness. */
function makers(): string[] {
  const found: string[] = [];
  for (const { file, trees } of files) {
    for (const tree of trees) {
      for (const statement of tree.statements) {
        if (
          ts.isFunctionDeclaration(statement) &&
          statement.name &&
          statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
        ) {
          const returnsFact = statement.type !== undefined && namesFactType(statement.type);
          if (returnsFact || file === "packages/storage/src/git-witness.ts")
            found.push(`${file}#${statement.name.text}`);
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

  it("only git-witness.ts (and the installer's read of its own source) starts a `git` process", () => {
    expect(filesWith(spawnsGit)).toEqual([
      // The installer reads the repository it was installed from, not the project it observes (L-7, a card of its own).
      "packages/agent-setup/src/plan.ts",
      "packages/storage/src/git-witness.ts",
    ]);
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

  it("only git-witness.ts says a value is a GitScope, ConfirmedScope, HeadObservation or ObservedCommit", () => {
    expect(filesWith(castsToFactType)).toEqual(["packages/storage/src/git-witness.ts"]);
  });

  it("only git-witness.ts imports node:child_process inside the storage package", () => {
    expect(filesWith(importsChildProcess, (file) => file.startsWith("packages/storage/src/"))).toEqual([
      "packages/storage/src/git-witness.ts",
    ]);
  });

  it("the functions that make a fact are four, in git-witness.ts, and no other file declares one", () => {
    const witness = "packages/storage/src/git-witness.ts";
    const exported = makers().filter((entry) => entry.startsWith(`${witness}#`));
    // The four constructors, and nothing else that exports a function there would be a fifth way to a fact.
    for (const name of ["observeHead", "witnessedRest", "gitScope", "confirmedScope"])
      expect(exported).toContain(`${witness}#${name}`);
    expect(exported).toEqual(
      ["confirmedScope", "baseArguments", "gitScope", "observeHead", "scopeEnvironment", "witnessedRest"]
        .map((name) => `${witness}#${name}`)
        .sort(),
    );
    expect(makers().filter((entry) => !entry.startsWith(`${witness}#`))).toEqual([]);
  });
});
