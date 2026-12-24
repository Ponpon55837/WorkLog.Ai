// A file name a lint list excuses has to name a file, and the file still has to need the excuse: an exemption that
// matches nothing, or that excuses nothing, stays green forever and covers whatever later takes the name.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint, type Linter } from "eslint";
import { describe, expect, it } from "vitest";
import configuration from "../../eslint.config.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const RESTRICTED_IMPORTS = "@typescript-eslint/no-restricted-imports";

const blocks = configuration as unknown as Linter.Config[];
const isGlob = (path: string): boolean => /[*?{}[\]!]/.test(path);
const isOff = (setting: unknown): boolean => {
  const severity = Array.isArray(setting) ? setting[0] : setting;
  return severity === "off" || severity === 0;
};

/** Every file the configuration names by its path, not by a pattern. */
const namedFiles = [
  ...new Set(
    blocks.flatMap((block) => [...(block.files ?? []).flat(), ...(block.ignores ?? [])]).filter((p) => !isGlob(p)),
  ),
];

/** Every (file, rule) the configuration excuses: a rule block's `ignores`, and a rule switched off for named files. */
const exemptions = blocks.flatMap((block) => {
  const rules = Object.entries(block.rules ?? {});
  if (rules.length === 0) return [];
  const ignored = (block.ignores ?? []).flatMap((file) =>
    rules.map(([rule, setting]) => ({ file, rule, setting: setting! })),
  );
  const files = (block.files ?? []).flat();
  if (files.some(isGlob)) return ignored;
  const off = rules
    .filter(([, setting]) => isOff(setting))
    .flatMap(([rule]) => {
      const on = blocks.map((other) => other.rules?.[rule]).find((value) => value !== undefined && !isOff(value));
      return files.map((file) => ({ file, rule, setting: on! }));
    });
  return [...ignored, ...off];
});

describe("the files eslint.config.js names", () => {
  it("all exist", () => {
    expect(namedFiles.length).toBeGreaterThan(0);
    expect(namedFiles.filter((file) => !existsSync(join(ROOT, file)))).toEqual([]);
  });

  it("are excused from a rule they would still break", async () => {
    expect([...new Set(exemptions.map(({ rule }) => rule))].sort()).toEqual([
      RESTRICTED_IMPORTS,
      "no-restricted-syntax",
      "worklog/script-path",
    ]);
    const needless: string[] = [];
    for (const { file, rule, setting } of exemptions) {
      if (isGlob(file)) needless.push(`${file}: ${rule} is excused by a pattern, which no file can be checked against`);
      else if (existsSync(join(ROOT, file))) {
        const eslint = new ESLint({
          cwd: ROOT,
          allowInlineConfig: false,
          overrideConfig: [{ files: [file], rules: { [rule]: setting } }],
        });
        const [result] = await eslint.lintFiles([join(ROOT, file)]);
        if (!result?.messages.some((message) => message.ruleId === rule)) needless.push(`${file}: ${rule}`);
      }
    }
    expect(needless).toEqual([]);
  }, 60_000);
});

// The resolved configuration, not the block as written: a later block that sets the same rule replaces its options.
describe("the child_process restriction of the storage package", () => {
  const WITNESS = "packages/storage/src/git-witness.ts";
  const eslint = new ESLint({ cwd: ROOT });
  const files = execFileSync("git", ["ls-files", "--", "packages/storage/src"], { cwd: ROOT, encoding: "utf8" })
    .split("\n")
    .filter((file) => file.endsWith(".ts"));

  it("is in force in every product file but the witness", async () => {
    expect(files.length).toBeGreaterThan(1);
    const unrestricted: string[] = [];
    for (const file of files) {
      const config = (await eslint.calculateConfigForFile(join(ROOT, file))) as Linter.Config;
      const setting = config.rules?.[RESTRICTED_IMPORTS];
      const [severity, options] = Array.isArray(setting) ? setting : [setting];
      const names = (options as { paths?: { name: string }[] } | undefined)?.paths?.map((path) => path.name) ?? [];
      if (severity !== 2 || !names.includes("node:child_process") || !names.includes("child_process"))
        unrestricted.push(file);
    }
    expect(unrestricted).toEqual([WITNESS]);
  }, 60_000);

  it.each(["node:child_process", "child_process"])("refuses an import of %s", async (name) => {
    const hits = async (file: string): Promise<number> => {
      const code = `import { spawn } from "${name}";\nvoid spawn;\n`;
      const [result] = await eslint.lintText(code, { filePath: join(ROOT, file) });
      return (result?.messages ?? []).filter((message) => message.ruleId === RESTRICTED_IMPORTS).length;
    };
    expect(await hits("packages/storage/src/store.ts")).toBe(1);
    expect(await hits("packages/storage/src/query/session-parts.ts")).toBe(1);
    expect(await hits(WITNESS)).toBe(0);
  });
});

// The read cases are filtered by --case and the call cases of finalize are not, so a filter that names nothing still
// measured something and passed with no item owed.
describe("the Scale bench", () => {
  it("fails when --case names no case", () => {
    const run = spawnSync(
      process.execPath,
      ["packages/storage/bench/scale.bench.mjs", "--tier=S", "--case=no-such-case", "--check"],
      { cwd: ROOT, encoding: "utf8", env: { ...process.env, GITHUB_JOB: "" } },
    );
    expect(run.stderr).toContain("No scale case matched --case=no-such-case.");
    expect(run.status).not.toBe(0);
  }, 120_000);
});
