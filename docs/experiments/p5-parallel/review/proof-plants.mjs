// proof-plants.mjs <moved and built tree>: one planted difference at a time, given to the proofs of the phase 5 kit
// (`prove/*.mjs`, `move-modules.mjs verify`) on small trees of their own. Each has to answer with a failure.
// Exit 1 when one says that nothing changed.
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const tree = resolve(process.argv[2]);
const kit = resolve(import.meta.dirname, "..");
const SRC = "packages/storage/src";
const scratch = mkdtempSync(join(tmpdir(), "p5-proofs-"));

const run = (command, ...args) =>
  new Promise((done) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (status) => done({ status, out }));
  });
const must = async (...args) => {
  const { status, out } = await run(...args);
  if (status !== 0) throw new Error(`${args.join(" ")}: ${out}`);
};
const write = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};
function place(files) {
  const root = mkdtempSync(join(scratch, "tree-"));
  write(root, { "package.json": '{ "type": "module" }\n', ".gitignore": "node_modules\n", ...files });
  symlinkSync(join(tree, "node_modules"), join(root, "node_modules"));
  return root;
}
const commit = async (root) => {
  await must("git", "-C", root, "init", "-q");
  await must("git", "-C", root, "add", "-A");
  await must("git", "-C", root, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
};

// ---- two builds with the same public surface
const built = ([js, types]) => ({ "packages/toy/dist/index.js": js, "packages/toy/dist/index.d.ts": types });
const exportsSay = async (before, after) => {
  const [a, b] = [place(built(before)), place(built(after))];
  return run(process.execPath, join(kit, "prove/exports.mjs"), a, b, "toy");
};

// ---- a reader card that swaps columns for what publishes them
const COLUMNS = "export const TITLE = (alias: string): string => `${alias}.title`;\n";
const inverseSays = async (before, after) => {
  const root = place(Object.fromEntries(Object.entries(before).map(([path, text]) => [`${SRC}/${path}`, text])));
  await commit(root);
  write(root, Object.fromEntries(Object.entries(after).map(([path, text]) => [`${SRC}/${path}`, text])));
  return run(process.execPath, join(kit, "prove/inverse.mjs"), root, "HEAD");
};

// ---- the keys of every SQL call site, before and after
const SITE = (text) => `import type { DatabaseSync } from "node:sqlite";\n${text}\n`;
const keysSay = async (before, after) => {
  const keys = async (text) => {
    const root = place({ "apps/none/README": "", [`${SRC}/reader.ts`]: SITE(text) });
    cpSync(join(tree, "packages/storage/bench/lib"), join(root, "packages/storage/bench/lib"), { recursive: true });
    const { status, out } = await run(process.execPath, join(kit, "prove/call-site-keys.mjs"), root);
    if (status !== 0 || out.trim() === "") throw new Error(`no keys: ${out}`);
    return out;
  };
  const [a, b] = await Promise.all([keys(before), keys(after)]);
  return { status: a === b ? 0 : 1, out: b };
};

// ---- a move, and a file that changed with it
const verifySays = async (before, after) => {
  const root = place({ [`${SRC}/alpha.ts`]: before });
  await commit(root);
  rmSync(join(root, SRC, "alpha.ts"));
  write(root, { [`${SRC}/one/alpha.ts`]: after });
  return run(process.execPath, join(tree, "scripts/move-modules.mjs"), "verify", "--base", "HEAD", "--root", root);
};

// ---- a suite that ends badly though no test of it is called failed: `redo.mjs` compares the failed tests alone
const redoSays = async (test) => {
  const root = place({
    "late.test.ts": test,
    "vitest.config.mjs": 'export default { test: { include: ["*.test.ts"] } };\n',
  });
  const report = join(root, "report.json");
  const vitest = ["run", "--root", root, "--config", join(root, "vitest.config.mjs"), "--reporter=json"];
  const { status } = await run(join(root, "node_modules/.bin/vitest"), ...vitest, `--outputFile.json=${report}`);
  if (status === 0) throw new Error("the suite was to end badly");
  const failed = JSON.parse(readFileSync(report, "utf8")).testResults.filter(
    (file) => file.status === "failed" || file.assertionResults.some((result) => result.status === "failed"),
  );
  return { status: failed.length, out: `vitest ended with ${status}, tests called failed: ${failed.length}` };
};

const FN = "export declare function rank(a: number): number;\n";
const RULE = "export declare const RULE: RegExp;\n";
const TABLE = "export declare const TABLE: { run: (a: number) => number };\n";
const read = (body) => `import { TITLE } from "./session-columns.js";\nexport const READ = \`SELECT ${body}\`;\n`;
/** Differences each proof does see: without them a harness that never reaches the proof would look like a miss. */
const CONTROLS = {
  "exports: a function takes one more": () =>
    exportsSay(["export function rank(a) { return a; }", FN], ["export function rank(a, b) { return a + b; }", FN]),
  "inverse: the text of a statement": () =>
    inverseSays({ "reader.ts": read("n.title FROM notes n") }, { "reader.ts": read("n.body FROM notes n") }),
  "keys: the text of a statement": () =>
    keysSay(
      'export const read = (db: DatabaseSync) => db.prepare("SELECT 1 AS n").get();',
      'export const read = (db: DatabaseSync) => db.prepare("SELECT 2 AS n").get();',
    ),
  "verify: a name": () => verifySays("export const x = 1;\n", "export const y = 1;\n"),
};
const PLANTS = {
  "exports: the body of a function": () =>
    exportsSay(["export function rank(a) { return a; }", FN], ["export function rank(a) { return -a; }", FN]),
  "exports: a regular expression": () =>
    exportsSay(["export const RULE = /secret/;", RULE], ["export const RULE = /nothing/;", RULE]),
  "exports: a function inside a value": () =>
    exportsSay(["export const TABLE = { run: (a) => a };", TABLE], ["export const TABLE = { run: (a) => -a };", TABLE]),
  "exports: nothing to compare": () => exportsSay(["export {};", "export {};\n"], ["export {};", "export {};\n"]),

  "inverse: an import that now names another file": () =>
    inverseSays(
      { "reader.ts": 'import { RULE } from "./rule.js";\nexport const X = RULE;\n' },
      { "reader.ts": 'import { RULE } from "./other-rule.js";\nexport const X = RULE;\n' },
    ),
  "inverse: a file that is new": () =>
    inverseSays(
      { "reader.ts": read("n.title FROM notes n"), },
      {
        "reader.ts": read('${TITLE("n")} FROM notes n'),
        "session-columns.ts": COLUMNS,
        "extra.ts": 'export const X = "DELETE FROM notes";\n',
      },
    ),
  "inverse: a function that publishes two columns of one name": () =>
    inverseSays(
      { "reader.ts": read("n.title FROM notes n") },
      {
        "reader.ts": read('${TITLE("n")} FROM notes n'),
        "a-columns.ts": "export const TITLE = (alias: string): string => `${alias}.body`;\n",
        "session-columns.ts": COLUMNS,
      },
    ),

  "keys: a constant inside a longer statement": () =>
    keysSay(
      'const C = "n.title";\nexport const read = (db: DatabaseSync) => db.prepare(`SELECT ${C} FROM notes n`).get();',
      'const C = "n.body";\nexport const read = (db: DatabaseSync) => db.prepare(`SELECT ${C} FROM notes n`).get();',
    ),
  "keys: the values of an IN list": () =>
    keysSay(
      `export const read = (db: DatabaseSync) => db.prepare("SELECT 1 AS n WHERE 'a' IN ('a')").get();`,
      `export const read = (db: DatabaseSync) => db.prepare("SELECT 1 AS n WHERE 'a' IN ('b')").get();`,
    ),
  "keys: what a statement is given": () =>
    keysSay(
      'export const read = (db: DatabaseSync, a: string, b: string) => [b, db.prepare("SELECT ? AS n").get(a)];',
      'export const read = (db: DatabaseSync, a: string, b: string) => [a, db.prepare("SELECT ? AS n").get(b)];',
    ),

  "verify: the text of a statement": () =>
    verifySays('export const X = "SELECT title FROM notes";\n', 'export const X = "DELETE FROM notes";\n'),
  "redo: an error after the last assertion": () =>
    redoSays(
      'import { it } from "vitest";\nit("ends early", () => void setTimeout(() => { throw new Error("late"); }, 5));\n' +
        'it("waits", () => new Promise((done) => setTimeout(done, 100)));\n',
    ),
  "verify: a template": () =>
    verifySays("export const x = (n: number) => `LIMIT ${n}`;\n", "export const x = (n: number) => `OFFSET ${n}`;\n"),
};

const ask = (plants) =>
  Promise.all(Object.entries(plants).map(async ([name, say]) => ({ name, ...(await say()) })));
try {
  const blind = (await ask(CONTROLS)).filter(({ status }) => status === 0);
  if (blind.length > 0) throw new Error(`the harness does not reach: ${blind.map(({ name }) => name).join(", ")}`);
  const answers = await ask(PLANTS);
  for (const { name, status, out } of answers)
    console.log(`${status === 0 ? "MISSED" : "ok    "} ${name}: ${out.trim().split("\n")[0]}`);
  const missed = answers.filter(({ status }) => status === 0).length;
  console.log(`${answers.length} plants, ${missed} missed`);
  process.exitCode = missed ? 1 : 0;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
