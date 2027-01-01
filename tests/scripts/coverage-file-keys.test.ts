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

/** The files of a pattern, named with `/` as the configs name them; Windows gives `\`. */
const inRepository = (pattern: string): string[] =>
  globSync(pattern, { cwd: repositoryRoot }).map((file) => file.replaceAll("\\", "/"));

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
      // `perFile` is the floor of each file, not a pattern.
      if (key === "perFile" || typeof value !== "object") continue;
      fileKeys += 1;
      if (!inRepository(key).some((file) => measured.has(file))) stale.push(`${config}: threshold ${key}`);
    }
  }
  expect(stale).toEqual([]);
  expect(fileKeys).toBeGreaterThan(0);
});

// The web config names what it leaves out, so a narrowed include or an exclusion without a reason is a failure here; a
// new file needs no entry anywhere, and its per-file threshold fails the coverage run until a test runs it.
it("measures every web source file, or lists why not", async () => {
  const loaded = (await import(pathToFileURL(resolve(repositoryRoot, "apps/web/vitest.coverage.config.ts")).href)) as {
    default: { test: { coverage: Coverage & { thresholds: { perFile?: unknown } } } };
    unmeasured: Record<string, string>;
  };
  const { include = [], exclude = [], thresholds } = loaded.default.test.coverage;
  const excluded = new Set(exclude.flatMap(inRepository));
  const measured = new Set(include.flatMap(inRepository).filter((file) => !excluded.has(file)));
  const unaccounted = inRepository("apps/web/src/**/*.ts").filter(
    (file) => !measured.has(file) && !(file in loaded.unmeasured),
  );
  expect(unaccounted).toEqual([]);
  expect(Object.entries(loaded.unmeasured).filter(([, reason]) => !reason.trim())).toEqual([]);
  expect(thresholds.perFile).toEqual({ statements: 1, functions: 1 });
});

// A test that imports sources by pattern runs files no test names, which would count a new one as tested.
it("keeps every sweep of web sources out of the measure, and still runs it", async () => {
  const { sweeps } = (await import(
    pathToFileURL(resolve(repositoryRoot, "apps/web/vitest.coverage.config.ts")).href
  )) as { sweeps: string[] };
  const sweeping = inRepository("tests/web/**/*.test.ts").filter((file) =>
    /import\.meta\.glob\(\s*\[?\s*"[^"]*apps\/web\/src\//.test(readFileSync(resolve(repositoryRoot, file), "utf8")),
  );
  expect(sweeping.sort()).toEqual([...sweeps].sort());

  const { scripts } = JSON.parse(readFileSync(resolve(repositoryRoot, "apps/web/package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  // `test:coverage` runs every script named under it (independent-checks.test.ts).
  const plainRun = scripts["test:coverage:sweeps"]!;
  expect(plainRun).toContain("apps/web/vitest.config.ts");
  for (const sweep of sweeps) expect(plainRun).toContain(sweep.slice("tests/web/".length, -".test.ts".length));
});
