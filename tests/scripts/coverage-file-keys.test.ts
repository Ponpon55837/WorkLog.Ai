import { globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface Coverage {
  include?: string[];
  exclude?: string[];
  thresholds?: Record<string, unknown>;
}

const inRepository = (pattern: string): string[] => globSync(pattern, { cwd: repositoryRoot });

// Vitest ignores a per-file threshold, an include or an exclude that matches nothing, so a moved file loses its floor
// (or enters or leaves the measure) without a failure. Valid ⟺ every such entry matches a file.
it("names a file with every include, exclude and per-file threshold of every coverage config", async () => {
  const configs = inRepository("{apps,packages}/*/vitest*.coverage.config.ts");
  const packagesWithCoverage = inRepository("{apps,packages}/*/package.json").filter(
    (manifest) =>
      (JSON.parse(readFileSync(resolve(repositoryRoot, manifest), "utf8")) as { scripts?: Record<string, string> })
        .scripts?.["test:coverage"] !== undefined,
  );
  expect(configs).toHaveLength(packagesWithCoverage.length);

  const stale: string[] = [];
  let fileKeys = 0;
  for (const config of configs) {
    const loaded = (await import(pathToFileURL(resolve(repositoryRoot, config)).href)) as {
      default: { test: { coverage: Coverage } };
    };
    const { include = [], exclude = [], thresholds = {} } = loaded.default.test.coverage;
    for (const pattern of [...include, ...exclude]) {
      if (inRepository(pattern).length === 0) stale.push(`${config}: ${pattern}`);
    }
    const excluded = new Set(exclude.flatMap(inRepository));
    const measured = new Set(include.flatMap(inRepository).filter((file) => !excluded.has(file)));
    for (const [key, value] of Object.entries(thresholds)) {
      // A number or a flag is a floor of the whole package; an object is the floor of the files its key matches.
      if (typeof value !== "object") continue;
      fileKeys += 1;
      if (!inRepository(key).some((file) => measured.has(file))) stale.push(`${config}: threshold ${key}`);
    }
  }
  expect(stale).toEqual([]);
  expect(fileKeys).toBeGreaterThan(0);
});
