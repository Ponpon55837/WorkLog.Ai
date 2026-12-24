// A per-file coverage threshold whose key matches no file is not enforced, and the run stays green.
// Every such key of every coverage config has to match at least one file.
import { execFileSync } from "node:child_process";
import { globSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

type CoverageConfig = { default: { test: { coverage: { thresholds: Record<string, unknown> } } } };

// The coverage scripts run with the repository as their root, so the keys are relative to it.
const matchingFiles = (key: string): string[] =>
  globSync(key, { cwd: ROOT }).filter((path) => statSync(join(ROOT, path)).isFile());

it("matches every per-file coverage threshold to a file", async () => {
  const configs = execFileSync("git", ["ls-files", "--", "*/vitest.coverage.config.ts"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  expect(configs.length).toBeGreaterThanOrEqual(10);

  let checked = 0;
  const unmatched: string[] = [];
  for (const config of configs) {
    const loaded = (await import(pathToFileURL(join(ROOT, config)).href)) as CoverageConfig;
    // A global floor is a number; a per-file entry is an object of floors.
    for (const [key, value] of Object.entries(loaded.default.test.coverage.thresholds)) {
      if (typeof value !== "object") continue;
      checked += 1;
      if (matchingFiles(key).length === 0) unmatched.push(`${config}: ${key}`);
    }
  }
  expect(checked).toBeGreaterThan(0);
  expect(unmatched).toEqual([]);
});
