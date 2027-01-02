// Which test files may start from the database template (tests/helpers/database-template.ts), and that every suite that
// opens a store has it in both of its configs and builds every database from nothing in one CI run.
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { databaseTemplateGlobalSetup, databaseTemplateSetup } from "../helpers/database-template-setup.js";
import { BUILT_FROM_NOTHING, buildsFromNothing } from "../helpers/database-template-files.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");
const names = (text: string, name: string) => new RegExp(`\\b${name.replaceAll("/", "\\/")}\\b`).test(text);
/** The test of the template itself compares both kinds. */
const COMPARES_BOTH = "tests/storage/database-template.test.ts";

/** The suites whose tests open a store. */
const SUITES = { storage: "packages/storage", server: "apps/server", mcp: "apps/mcp" };

describe("the template", () => {
  it.each(Object.values(SUITES))("is the start of a new database in %s, with and without coverage", async (suite) => {
    for (const config of ["vitest.config.ts", "vitest.coverage.config.ts"]) {
      const { default: loaded } = (await import(pathToFileURL(join(root, suite, config)).href)) as {
        default: { test: { setupFiles: string[]; globalSetup: string[] } };
      };
      expect(loaded.test.setupFiles, config).toContain(databaseTemplateSetup);
      expect(loaded.test.globalSetup, config).toEqual([databaseTemplateGlobalSetup]);
    }
  });

  it("is left out of one CI run of every suite, and of no other", () => {
    const { jobs } = parse(read(".github/workflows/ci.yml"), { merge: true }) as {
      jobs: Record<string, { steps?: Array<{ run?: string; env?: Record<string, string> }> }>;
    };
    const without = Object.entries(jobs).flatMap(([job, { steps = [] }]) =>
      steps
        .filter(({ env }) => env?.TEST_DATABASES_FROM_NOTHING !== undefined)
        .map(({ run, env }) => ({ job, runs: run!.split(" --shard")[0], when: env!.TEST_DATABASES_FROM_NOTHING })),
    );
    // The steps of the Quality legs are shared, so the condition is in each of the three.
    const onMac = "${{ matrix.os == 'macos-latest' && '1' || '' }}";
    expect(without).toEqual([
      ...["ubuntu", "windows", "macos"].map((os) => ({
        job: `quality-part-${os}-latest`,
        runs: "pnpm run test:rest",
        when: onMac,
      })),
      { job: "storage-node-next-tests", runs: "pnpm --filter @work-intelligence/storage test", when: "1" },
    ]);
  });
});

describe("the files that build every database from nothing", () => {
  const tests = globSync(["tests/{storage,server,mcp}/**/*.test.ts", "tests/redesign/fixed/**/*.test.ts"], {
    cwd: root,
  })
    .map((path) => path.replaceAll("\\", "/"))
    .filter((path) => path !== COMPARES_BOTH);
  const reasons = Object.values(BUILT_FROM_NOTHING);

  it("are all those that name what a reason is about, each listed once and still there", () => {
    const due = tests.filter((path) => {
      const text = read(path);
      return reasons.some((reason) => reason.names.some((name) => names(text, name)));
    });
    expect(due.length).toBeGreaterThan(100);
    expect(reasons.flatMap(({ files }) => files).sort()).toEqual(due.sort());
  });

  it("are known by the path Vitest gives, on every system", () => {
    expect(buildsFromNothing("/w/worklog/tests/storage/schema-migrations.test.ts")).toBe(true);
    expect(buildsFromNothing("D:\\a\\tests\\worklog\\tests\\storage\\schema-migrations.test.ts")).toBe(true);
    expect(buildsFromNothing("/w/worklog/tests/storage/store.test.ts")).toBe(false);
  });
});
