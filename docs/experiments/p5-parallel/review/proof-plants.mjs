// proof-plants.mjs <built tree>: one planted difference at a time, given to `prove/same-code.mjs` as two small trees,
// and to the reading of a test run. The plants are the independent review's, which showed them to pass the
// four proofs this one replaces. `same` rows changed nothing and must stay green. Exit 1 when a row is answered wrongly.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { failingTests } from "../test-run.mjs";

const tree = resolve(process.argv[2]);
const SRC = "packages/storage/src";
const scratch = mkdtempSync(join(tmpdir(), "p5-proofs-"));

const run = (command, ...args) => {
  const { status, stdout, stderr } = spawnSync(command, args, { cwd: tree, encoding: "utf8" });
  return { status, out: stdout + stderr };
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
/** Two trees in, the differences out. A path that starts with "/" is from the root, any other from the source. */
function compared(before, after) {
  const rooted = (files) =>
    Object.fromEntries(
      Object.entries(files).map(([path, text]) => [path[0] === "/" ? path.slice(1) : `${SRC}/${path}`, text]),
    );
  return run(
    process.execPath,
    join(import.meta.dirname, "../prove/same-code.mjs"),
    ...[before, after].map((files) => place(rooted(files))),
  );
}
const one = (before, after) => () => compared({ "alpha.ts": before }, { "one/alpha.ts": after });

/** A suite that ends badly though no test of it is called failed must stop the run. */
async function late() {
  const root = place({
    "tests/late.test.ts":
      'import { it } from "vitest";\nit("ends early", () => void setTimeout(() => { throw new Error("late"); }, 5));\n' +
      'it("waits", () => new Promise((done) => setTimeout(done, 100)));\n',
    "vitest.config.mjs": 'export default { test: { include: ["tests/*.test.ts"] } };\n',
  });
  const report = join(root, "report.json");
  const args = ["run", "--root", root, "--config", join(root, "vitest.config.mjs"), "--reporter=json"];
  const vitest = async () => run(join(root, "node_modules/.bin/vitest"), ...args, `--outputFile.json=${report}`).status;
  try {
    const failed = await failingTests("late", report, ["tests/late.test.ts"], vitest);
    return { status: failed.length, out: "" };
  } catch (error) {
    return { status: 1, out: error.message };
  }
}

const COLUMNS = "export const TITLE = (alias: string): string => `${alias}.title`;\n";
const read = (body) => `import { TITLE } from "./session-columns.js";\nexport const READ = \`SELECT ${body}\`;\n`;
const prepared = (text) => `export const read = (db: DatabaseSync, a: string, b: string) => ${text};\n`;
const RULES = { "rule.ts": "export const RULE = 1;\n", "other-rule.ts": "export const RULE = 2;\n" };
/** The storage package exports alpha.ts, which moves to one/; `to` is what it exports then. */
const exported = (to) => () => {
  const manifest = (path) => ({ "/packages/storage/package.json": `{ "exports": { "./a": "${path}" } }\n` });
  const beta = { "beta.ts": "export {};\n" };
  return compared(
    { "alpha.ts": COLUMNS, ...beta, ...manifest("./dist/alpha.js") },
    { "one/alpha.ts": COLUMNS, ...beta, ...manifest(to) },
  );
};
const PLANTS = {
  "a move that changed paths alone": [
    "same",
    () =>
      compared(
        {
          "alpha.ts": 'import { b } from "./beta.js";\nexport const x = [b, import("./beta.js")];\n',
          "beta.ts": "export const b = 1;\n",
        },
        {
          "one/alpha.ts":
            'import { b } from "../two/beta.js";\nexport const x = [\n  b,\n  import("../two/beta.js"),\n];\n',
          "two/beta.ts": "export const b = 1;\n",
        },
      ),
  ],
  "exports: a function takes one more": [
    "bad",
    one("export const f = (a: number) => a;\n", "export const f = (a: number, b: number) => a + b;\n"),
  ],
  "exports: the body of a function": [
    "bad",
    one("export const f = (a: number) => a;\n", "export const f = (a: number) => -a;\n"),
  ],
  "exports: a regular expression": ["bad", one("export const RULE = /secret/;\n", "export const RULE = /nothing/;\n")],
  "exports: a function inside a value": [
    "bad",
    one("export const T = { run: (a: number) => a };\n", "export const T = { run: (a: number) => -a };\n"),
  ],
  "exports: nothing to compare": ["bad", () => compared({}, {})],
  "inverse: the text of a statement": ["bad", one(read("n.title FROM notes n"), read("n.body FROM notes n"))],
  "inverse: an import that now names another file": [
    "bad",
    () =>
      compared(
        { "reader.ts": 'import { RULE } from "./rule.js";\nexport const X = RULE;\n', ...RULES },
        { "reader.ts": 'import { RULE } from "./other-rule.js";\nexport const X = RULE;\n', ...RULES },
      ),
  ],
  "inverse: a file that is new": [
    "bad",
    () => compared({ "a.ts": COLUMNS }, { "a.ts": COLUMNS, "extra.ts": 'export const X = "DELETE FROM notes";\n' }),
  ],
  "inverse: a function that publishes two columns of one name": [
    "bad",
    () => compared({ "a.ts": COLUMNS }, { "a.ts": COLUMNS, "a-columns.ts": COLUMNS.replace("title", "body") }),
  ],
  "keys: the text of a statement": [
    "bad",
    one(prepared('db.prepare("SELECT 1").get()'), prepared('db.prepare("SELECT 2").get()')),
  ],
  "keys: a constant inside a longer statement": ["bad", one('const C = "n.title";\n', 'const C = "n.body";\n')],
  "keys: the values of an IN list": [
    "bad",
    one(prepared(`db.prepare("SELECT 'a' IN ('a')").get()`), prepared(`db.prepare("SELECT 'a' IN ('b')").get()`)),
  ],
  "keys: what a statement is given": [
    "bad",
    one(prepared('[b, db.prepare("SELECT ?").get(a)]'), prepared('[a, db.prepare("SELECT ?").get(b)]')),
  ],
  "verify: a name": ["bad", one("export const x = 1;\n", "export const y = 1;\n")],
  "verify: the text of a statement": [
    "bad",
    one('export const X = "SELECT title FROM notes";\n', 'export const X = "DELETE FROM notes";\n'),
  ],
  "verify: a template": [
    "bad",
    one("export const x = (n: number) => `LIMIT ${n}`;\n", "export const x = (n: number) => `OFFSET ${n}`;\n"),
  ],
  "a moved file that knows its own place": [
    "bad",
    one("export const HERE = import.meta.dirname;\n", "export const HERE = import.meta.dirname;\n"),
  ],
  "a package.json that follows the move": ["same", exported("./dist/one/alpha.js")],
  "a package.json that names another file": ["bad", exported("./dist/beta.js")],
  "a package.json that still names the old place": ["bad", exported("./dist/alpha.js")],
  "a .sql file": [
    "bad",
    () => compared({ "a.ts": COLUMNS, "up.sql": "SELECT 1" }, { "a.ts": COLUMNS, "up.sql": "SELECT 2" }),
  ],
  "redo: an error after the last assertion": ["bad", late],
};

let wrong = 0;
try {
  for (const [name, [kind, say]] of Object.entries(PLANTS)) {
    const { status, out } = await say();
    const right = (status === 0) === (kind === "same");
    wrong += !right;
    console.log(
      `${right ? "ok    " : kind === "bad" ? "MISSED" : "FALSE "} ${kind} ${name}: ${out.trim().split("\n").at(-1).trim()}`,
    );
  }
  console.log(`${Object.keys(PLANTS).length} plants, ${wrong} answered wrongly`);
  process.exitCode = wrong ? 1 : 0;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
