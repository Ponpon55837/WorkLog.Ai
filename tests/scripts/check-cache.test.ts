// `pnpm lint` and `pnpm format:check` keep their results between two runs (`--cache`). A kept result must not hide a
// fault: a file that changed, a setting that changed and a rule written here that changed are all read again.
import { copyFileSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { spawnBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
const RULE = "scripts/eslint-script-path.mjs";
const FILES = [".prettierrc.json", "eslint.config.js", "pnpm-lock.yaml", RULE, "scripts/eslint-test-guards.mjs"];
const PACKAGES = ["@eslint/js", "eslint-plugin-vue", "typescript-eslint", "vue-eslint-parser"];
const BIN = { eslint: "eslint/bin/eslint.js", prettier: "prettier/bin/prettier.cjs" };

/** A folder with the settings of the repository and `a.mjs`, and the repository's own command run in it. */
function folder(script: "lint:eslint" | "format:check") {
  const cwd = makeTemporaryDirectory("wi-check-cache-");
  for (const file of FILES) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    copyFileSync(join(root, file), join(cwd, file));
  }
  for (const name of PACKAGES) {
    mkdirSync(dirname(join(cwd, "node_modules", name)), { recursive: true });
    symlinkSync(realpathSync.native(join(root, "node_modules", name)), join(cwd, "node_modules", name), "junction");
  }
  const [tool, ...args] = scripts[script]!.split(" ");
  const only = args.map((arg) => (arg === "." ? "a.mjs" : arg));
  return {
    rewrite: (file: string, change: (text: string) => string) =>
      writeFileSync(join(cwd, file), change(readFileSync(join(cwd, file), "utf8"))),
    write: (text: string) => writeFileSync(join(cwd, "a.mjs"), text),
    run: async () => {
      const bin = join(root, "node_modules", BIN[tool as keyof typeof BIN]);
      const { status, stdout, stderr } = await spawnBounded(process.execPath, [bin, ...only], { cwd });
      if (status !== 0 && status !== 1) throw new Error(stdout + stderr);
      return status === 0 ? "green" : "red";
    },
  };
}

it.each([
  ["lint:eslint", "debugger;\n"],
  ["format:check", "void  0;\n"],
] as const)(
  "%s is red for a file that changed, and stays red until it is put right",
  commands(5),
  async (script, bad) => {
    const { run, write } = folder(script);
    const seen: string[] = [];
    for (const text of ["void 0;\n", bad, bad, "void 0;\n", bad]) {
      write(text);
      seen.push(await run());
    }
    expect(seen).toEqual(["green", "red", "red", "green", "red"]);
  },
);

it("lint:eslint reads every file again when a rule written here or a setting changes", commands(3), async () => {
  const { rewrite, run, write } = folder("lint:eslint");
  const rule = 'export default { rules: { "script-path": scriptPathRule } };';
  rewrite(RULE, (text) => {
    expect(text).toContain(rule);
    return text.replace(rule, 'export default { rules: { "script-path": { create: () => ({}) } } };');
  });
  write("export const path = globalThis.process.argv[1];\n");
  const loose = await run();
  rewrite(RULE, () => readFileSync(join(root, RULE), "utf8"));
  expect([loose, await run()]).toEqual(["green", "red"]);
  rewrite("eslint.config.js", (text) => text.replace('"worklog/script-path": "error"', '"worklog/script-path": "off"'));
  expect(await run()).toBe("green");
});

it("format:check reads every file again when a setting changes", commands(2), async () => {
  const { rewrite, run, write } = folder("format:check");
  write("void 0;\n");
  const before = await run();
  rewrite(".prettierrc.json", (text) => text.replace('"semi": true', '"semi": false'));
  expect([before, await run()]).toEqual(["green", "red"]);
});
