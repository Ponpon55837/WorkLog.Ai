// A per-file coverage threshold, an included path or an excluded path that matches no file does nothing, and the run
// stays green. Every one of every coverage config has to match at least one file.
import { execFileSync } from "node:child_process";
import { globSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

type Coverage = { thresholds: Record<string, unknown>; include?: string[]; exclude?: string[] };
type CoverageConfig = { default: { test: { coverage: Coverage } } };

// The coverage scripts run with the repository as their root, so the keys are relative to it.
const matchingFiles = (key: string): string[] =>
  globSync(key, { cwd: ROOT }).filter((path) => statSync(join(ROOT, path)).isFile());

it("matches every per-file coverage threshold, included and excluded path to a file", async () => {
  const configs = execFileSync("git", ["ls-files", "--", "*/vitest.coverage.config.ts"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  expect(configs.length).toBeGreaterThanOrEqual(10);

  let checked = 0;
  let paths = 0;
  const unmatched: string[] = [];
  for (const config of configs) {
    const loaded = (await import(pathToFileURL(join(ROOT, config)).href)) as CoverageConfig;
    // A global floor is a number; a per-file entry is an object of floors.
    const { thresholds, include = [], exclude = [] } = loaded.default.test.coverage;
    for (const path of [...include, ...exclude]) {
      paths += 1;
      if (matchingFiles(path).length === 0) unmatched.push(`${config}: ${path}`);
    }
    for (const [key, value] of Object.entries(thresholds)) {
      if (typeof value !== "object") continue;
      checked += 1;
      if (matchingFiles(key).length === 0) unmatched.push(`${config}: ${key}`);
    }
  }
  expect(checked).toBeGreaterThan(0);
  expect(paths).toBeGreaterThan(0);
  expect(unmatched).toEqual([]);
});
