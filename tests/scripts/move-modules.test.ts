import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(new URL("../../scripts/move-modules.mjs", import.meta.url));
const SRC = "packages/storage/src";

/** A repository with one spelling of every kind of reference the script rewrites. */
const FIXTURE: Readonly<Record<string, string>> = {
  "packages/storage/package.json": `{ "exports": { "./opened": { "import": "./dist/opened.js" } } }\n`,
  [`${SRC}/index.ts`]: `export * from "./alpha.js";\nexport { beta } from "./beta.js";\n`,
  [`${SRC}/store.ts`]: `export const store = 1;\n`,
  [`${SRC}/opened.ts`]: `export const opened = 1;\n`,
  [`${SRC}/query/scan.ts`]: `import { beta } from "../beta.js";\nexport const scan = beta;\n`,
  [`${SRC}/alpha.ts`]: [
    `import { beta } from "./beta.js";`,
    `import { scan } from "./query/scan.js";`,
    `export const alpha = [beta, scan, import("./beta.js"), new URL("./beta.js", import.meta.url), new URL("..", import.meta.url)];`,
    "",
  ].join("\n"),
  [`${SRC}/beta.ts`]: `export const beta = 2;\n`,
  [`${SRC}/gamma.ts`]: `export const beta = 3;\n`,
  "packages/storage/bench/run.mjs": [
    `/** @typedef {import("../src/beta.js").beta} Beta */`,
    `export const load = (join) => [join("dist", "beta.js"), import("../dist/beta.js"), "packages/storage/src/beta.ts"];`,
    "",
  ].join("\n"),
  "tests/storage/alpha.test.ts": [
    `import { vi } from "vitest";`,
    `import { beta } from "../../packages/storage/src/beta.js";`,
    `vi.mock("../../packages/storage/src/beta.js");`,
    `export type Alpha = typeof import("../../packages/storage/src/alpha.js");`,
    `export const floors = { "alpha.ts": 1, "beta.ts table column": 2 };`,
    `export const keys = ["packages/storage/src/beta.ts#beta", beta];`,
    "",
  ].join("\n"),
  "lists.json": `["packages/storage/src/beta.ts#beta"]\n`,
  "docs/record.md": `packages/storage/src/beta.ts\n`,
};
const TABLE = "alpha.ts\tone\nbeta.ts\ttwo/deep\n";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function repository(extra: Readonly<Record<string, string>> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "wi-move-"));
  roots.push(root);
  for (const [path, text] of Object.entries({ ...FIXTURE, ...extra })) write(root, path, text);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  return root;
}

function run(root: string, ...args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args, "--root", root], { encoding: "utf8" });
}

function apply(root: string, table = TABLE) {
  write(root, ".git/table.tsv", table);
  return run(root, "apply", "--table", join(root, ".git/table.tsv"));
}

const verify = (root: string) => run(root, "verify", "--base", "HEAD");
const read = (root: string, path: string) => readFileSync(join(root, path), "utf8");
function edit(root: string, path: string, from: string, to: string): void {
  const text = read(root, path);
  expect(text).toContain(from);
  write(root, path, text.replace(from, to));
}

describe("move-modules", () => {
  it("rewrites every spelling, keeps the reference graph, and changes nothing the second time", () => {
    const root = repository();
    const result = apply(root);
    expect(result.status, result.stderr).toBe(0);
    const alpha = read(root, `${SRC}/one/alpha.ts`);
    expect(alpha).toContain(`from "../two/deep/beta.js"`);
    expect(alpha).toContain(`from "../query/scan.js"`);
    expect(alpha).toContain(`import("../two/deep/beta.js")`);
    expect(alpha).toContain(`new URL("../two/deep/beta.js", import.meta.url)`);
    expect(alpha).toContain(`new URL("../..", import.meta.url)`);
    expect(read(root, `${SRC}/query/scan.ts`)).toContain(`from "../two/deep/beta.js"`);
    const bench = read(root, "packages/storage/bench/run.mjs");
    expect(bench).toContain(`import("../src/two/deep/beta.js")`);
    expect(bench).toContain(`join("dist", "two/deep/beta.js")`);
    expect(bench).toContain(`import("../dist/two/deep/beta.js")`);
    expect(bench).toContain(`"packages/storage/src/two/deep/beta.ts"`);
    const test = read(root, "tests/storage/alpha.test.ts");
    expect(test).toContain(`vi.mock("../../packages/storage/src/two/deep/beta.js")`);
    expect(test).toContain(`typeof import("../../packages/storage/src/one/alpha.js")`);
    expect(test).toContain(`"one/alpha.ts": 1, "two/deep/beta.ts table column": 2`);
    expect(test).toContain(`"packages/storage/src/two/deep/beta.ts#beta"`);
    expect(read(root, "lists.json")).toContain("src/two/deep/beta.ts#beta");
    expect(read(root, "docs/record.md")).toBe(FIXTURE["docs/record.md"]);

    const checked = verify(root);
    expect(checked.status, checked.stdout).toBe(0);
    execFileSync("git", ["add", "-A"], { cwd: root });
    const again = apply(root);
    expect(again.stdout).toContain("moved\t0");
    expect(again.stdout).toContain("rewritten places\t0");
    expect(execFileSync("git", ["diff", "--name-only"], { cwd: root, encoding: "utf8" })).toBe("");
  });

  // Each row is a rewrite that went wrong in one way; the verification, which shares no code with it, has to say so.
  it.each([
    [
      "one spelling left as it was",
      "tests/storage/alpha.test.ts",
      `mock("../../packages/storage/src/two/deep/beta.js`,
      `mock("../../packages/storage/src/beta.js`,
    ],
    ["one level too deep", `${SRC}/one/alpha.ts`, `from "../two/deep/beta.js"`, `from "../../two/deep/beta.js"`],
    [
      "an import repointed to a file with the same export",
      "tests/storage/alpha.test.ts",
      `src/two/deep/beta.js";`,
      `src/gamma.js";`,
    ],
    ["a bare file name left as it was", "packages/storage/bench/run.mjs", `"two/deep/beta.js"`, `"beta.js"`],
    ["a listed path that no longer exists", "lists.json", "src/two/deep/beta.ts", "src/two/beta.ts"],
    ["a change that is not a path", `${SRC}/one/alpha.ts`, "export const alpha", "export let alpha"],
  ])("fails the verification on %s", (_name, path, from, to) => {
    const root = repository();
    expect(apply(root).status).toBe(0);
    expect(verify(root).status).toBe(0);
    edit(root, path, from, to);
    const checked = verify(root);
    expect(checked.status, checked.stdout).toBe(1);
  });

  // Files of one name in two folders: only the whole path tells them apart.
  it("fails the verification on an import repointed to a file of the same name in another folder", () => {
    const root = repository({
      [`${SRC}/query/index.ts`]: `export { scan as beta } from "./scan.js";\n`,
      "tests/storage/barrel.test.ts": `export { beta } from "../../packages/storage/src/index.js";\n`,
    });
    expect(apply(root).status).toBe(0);
    expect(verify(root).status).toBe(0);
    edit(root, "tests/storage/barrel.test.ts", "src/index.js", "src/query/index.js");
    const checked = verify(root);
    expect(checked.status, checked.stdout).toBe(1);
  });

  it("reports two files of one name that left, instead of pairing the first", () => {
    const root = repository({ [`${SRC}/query/beta.ts`]: `export const beta = 2;\n` });
    write(root, `${SRC}/two/beta.ts`, read(root, `${SRC}/beta.ts`));
    rmSync(join(root, `${SRC}/beta.ts`));
    rmSync(join(root, `${SRC}/query/beta.ts`));
    const checked = verify(root);
    expect(checked.status).toBe(1);
    expect(checked.stdout).toContain("more than one file of this name");
  });

  it.each([
    [
      "two files with one name",
      "alpha.ts\tone\n",
      { [`${SRC}/query/alpha.ts`]: "export {};\n" },
      "not a unique file name",
    ],
    ["a name twice in the table", "alpha.ts\tone\nalpha.ts\ttwo\n", {}, "twice"],
    ["an entry file", "opened.ts\tone\n", {}, "entry file"],
    ["a name that is not there", "delta.ts\tone\n", {}, "is not under"],
    ["a folder that leaves the source", "alpha.ts\t../out\n", {}, "Bad row"],
  ])("refuses %s and moves nothing", (_name, table, extra, message) => {
    const root = repository(extra);
    const result = apply(root, table);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(message);
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })).toBe("");
  });
});
