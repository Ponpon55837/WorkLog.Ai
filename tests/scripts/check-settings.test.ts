// The check settings themselves (#656, #702): coverage runs the same tests as the plain run, a red job uploads its
// reports, and a pass that needed a re-run says so. All read from the files, none from a second list of them.
import { globSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { spawnBounded } from "../helpers/bounded-process.js";
import { ciTestReport } from "../helpers/ci-test-report.js";
import { nearLimitReport } from "../helpers/near-limit-report.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";
import { conditionHolds } from "../helpers/workflow-steps.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface TestOptions {
  include?: string[];
  exclude?: string[];
  setupFiles?: string[];
  globalSetup?: string[];
  reporters?: unknown[];
  expect?: { requireAssertions?: boolean };
  coverage?: { reportOnFailure?: boolean };
}

const load = async (path: string) =>
  ((await import(/* @vite-ignore */ pathToFileURL(join(root, path)).href)) as { default: { test: TestOptions } })
    .default.test;
/** The config paths below are repository-relative with forward slashes on every OS. */
const configs = globSync("{apps,packages}/*/vitest*.config.ts", { cwd: root }).map((path) =>
  path.replaceAll("\\", "/"),
);
const everyConfig = [...configs, "vitest.config.ts", "tests/scripts/vitest.config.ts", "tests/stress/vitest.config.ts"];
const pairs = configs
  .filter((path) => path.endsWith("vitest.coverage.config.ts"))
  .map((coverage) => ({ coverage, plain: coverage.replace(".coverage.config.ts", ".config.ts") }))
  .filter(({ plain }) => configs.includes(plain));
const filesOf = (options: TestOptions) =>
  [...new Set(globSync(options.include ?? [], { cwd: root }).map((path) => path.replaceAll("\\", "/")))].sort();
/** Coverage of a package may add another suite's tests; every such file is named here. */
const COVERAGE_ONLY: Record<string, string[]> = {
  "packages/agent-setup/vitest.coverage.config.ts": [
    "tests/server/agent-setup-golden.test.ts",
    "tests/server/agent-setup.test.ts",
  ],
};
/** Test files the package's `test:coverage` runs on their own, uncounted (coverage-file-keys.test.ts); named here too. */
const RUN_APART: Record<string, string[]> = {
  "apps/web/vitest.coverage.config.ts": ["tests/web/stores/query-observers.test.ts"],
};

describe("coverage configs", () => {
  it("include the three that had their own copies of the list", () => {
    expect(pairs.map(({ coverage }) => coverage)).toEqual(
      expect.arrayContaining(
        ["packages/storage", "apps/server", "apps/mcp"].map((directory) => `${directory}/vitest.coverage.config.ts`),
      ),
    );
  });

  it.each(["packages/storage", "apps/server", "apps/mcp"])("%s loads the named-index guard", async (directory) => {
    for (const config of ["vitest.config.ts", "vitest.coverage.config.ts"]) {
      const { setupFiles } = await load(`${directory}/${config}`);
      expect(setupFiles?.map((file) => file.replaceAll("\\", "/"))).toEqual(
        expect.arrayContaining([expect.stringContaining("/tests/helpers/named-index-guard.ts")]),
      );
    }
  });

  it.each(configs.filter((path) => path.includes("vitest.coverage")))("%s judges a red run too", async (path) => {
    expect((await load(path)).coverage?.reportOnFailure).toBe(true);
  });

  it.each(pairs)("$coverage runs the files and setup of its plain run", async ({ coverage, plain }) => {
    const [measured, run] = [await load(coverage), await load(plain)];
    const extra = COVERAGE_ONLY[coverage] ?? [];

    expect(filesOf(run).length).toBeGreaterThan(0);
    expect(filesOf(measured)).toEqual([...filesOf(run), ...extra].sort());
    expect(measured.setupFiles).toEqual(run.setupFiles);
    expect(measured.globalSetup).toEqual(run.globalSetup);
    expect(measured.exclude?.filter((pattern) => pattern.startsWith("tests/")) ?? []).toEqual([
      ...(run.exclude ?? []),
      ...(RUN_APART[coverage] ?? []),
    ]);
  });
});

describe("a test that asserts nothing", () => {
  it.each(everyConfig)("is red under %s", async (path) => {
    expect((await load(path)).expect?.requireAssertions).toBe(true);
  });
});

interface Step {
  name?: string;
  if?: string;
  run?: string;
  uses?: string;
  shell?: string;
  with?: { path?: string; "retention-days"?: number };
  "continue-on-error"?: boolean;
}
interface Workflow {
  on: Record<string, unknown>;
  env?: Record<string, string>;
  jobs: Record<string, { steps?: Step[] }>;
}

const workflows = readdirSync(join(root, ".github/workflows")).map((file) => ({
  file,
  workflow: parse(readFileSync(join(root, ".github/workflows", file), "utf8"), { merge: true }) as Workflow,
}));
const ci = workflows.find(({ file }) => file === "ci.yml")!.workflow;

const holds = (
  condition: string,
  { failed, os = "", attempt = 1 }: { failed: boolean; os?: string; attempt?: number },
) => conditionHolds(condition, { failed, matrix: { os }, github: { run_attempt: attempt } });

/** Runs vitest: a `pnpm` test script, or vitest itself. */
const RUNS_TESTS = /\bpnpm\b[^\n]*\btest(?![:\w-])|\bpnpm\b[^\n]*\btest:(?!e2e)|\bvitest run\b/;

describe("a red CI job", () => {
  const testing = Object.entries(ci.jobs).filter(([, job]) =>
    job.steps?.some((step) => RUNS_TESTS.test(step.run ?? "")),
  );

  it.each(testing)("%s uploads the report folder", (_name, job) => {
    const upload = job.steps!.find(
      (step) => step.uses?.startsWith("actions/upload-artifact@") && step.with?.path?.includes("test-reports/"),
    );

    expect(upload).toBeDefined();
    expect(upload!.with?.["retention-days"]).toBe(14);
    for (const os of ["ubuntu-latest", "windows-latest", "macos-latest"]) {
      expect(holds(upload!.if ?? "true", { failed: true, os }), os).toBe(true);
    }
  });

  it("covers the jobs that run tests", () => {
    expect(testing.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        "quality-part-ubuntu-latest",
        "quality-part-windows-latest",
        "quality-part-macos-latest",
        "storage-part-ubuntu-latest",
        "storage-part-windows-latest",
        "storage-part-macos-latest",
        "storage-coverage",
        "storage-node-next-tests",
        "storage-node-next-work",
        "work-cold-stable",
        "sqlite-stress",
      ]),
    );
    expect(ci.env?.WI_TEST_REPORT_DIR).toBe("test-reports");
  });

  it("keeps the output of the steps that are not vitest, without hiding their failure", () => {
    const measuring = Object.values(ci.jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => /pnpm run test:(performance|work)\b/.test(step.run ?? ""));

    expect(measuring.length).toBeGreaterThanOrEqual(4);
    for (const step of measuring) {
      // `shell: bash` is the one with pipefail: without it the pipe's status is tee's, always 0.
      expect(step.shell, step.name).toBe("bash");
      expect(step.run, step.name).toMatch(/2>&1 \| tee "\$WI_TEST_REPORT_DIR\/[\w-]+\.log"/);
    }
  });

  it("gets a JUnit report from every config, and only when the folder is asked for", async () => {
    expect(ciTestReport({})).toEqual({});
    const named = ciTestReport({ WI_TEST_REPORT_DIR: "out", npm_package_name: "@a/b", npm_lifecycle_event: "t:c" });
    expect(JSON.stringify(named.reporters)).toMatch(/"default",\["junit".*out.{1,2}a-b-t-c-\d+\.xml/);
    expect(named.reporters).toContain(nearLimitReport);
    // Every config either spreads the helper itself or is built on one that does.
    const without = everyConfig.filter((path) => {
      const source = readFileSync(join(root, path), "utf8");
      return !source.includes("...ciTestReport()") && !/mergeConfig\(\s*(?:base|coverage),/.test(source);
    });
    expect(without).toEqual([]);
  });
});

describe("a pass that needed a re-run", () => {
  const NOTE = "./.github/actions/note-rerun";
  // A job that only sums up others checks nothing out and tests nothing: the job it sums up says it.
  const jobs = workflows
    .filter(({ workflow }) => ["push", "pull_request"].some((event) => event in workflow.on))
    .filter(({ file }) => file !== "release.yml")
    .flatMap(({ file, workflow }) =>
      Object.entries(workflow.jobs).map(([name, job]) => ({ at: `${file} ${name}`, steps: job.steps ?? [] })),
    )
    .filter(({ steps }) => steps.some((step) => step.uses?.startsWith("actions/checkout@")));

  it("is noted by the last step of every job, on a later attempt that passed and only then", () => {
    expect(jobs.length).toBeGreaterThan(10);
    for (const { at, steps } of jobs) {
      const note = steps.at(-1)!;
      expect(note.uses, at).toBe(NOTE);
      expect(holds(note.if!, { failed: false, attempt: 1 }), at).toBe(false);
      expect(holds(note.if!, { failed: false, attempt: 2 }), at).toBe(true);
      expect(holds(note.if!, { failed: true, attempt: 2 }), at).toBe(false);
      expect(note["continue-on-error"], at).toBeUndefined();
    }
  });

  it("writes one summary line and one warning, and does not fail", async () => {
    const directory = makeTemporaryDirectory("wi-rerun-note-");
    directories.push(directory);
    const summary = join(directory, "summary.md").replaceAll("\\", "/");
    const action = parse(readFileSync(join(root, NOTE, "action.yml"), "utf8")) as { runs: { steps: Step[] } };
    const script = action.runs.steps[0]!.run!;

    const result = await spawnBounded("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], {
      env: { ...process.env, GITHUB_STEP_SUMMARY: summary, GITHUB_RUN_ATTEMPT: "3", GITHUB_JOB: "quality" },
    });

    expect(result.status).toBe(0);
    expect(readFileSync(summary, "utf8").trim().split("\n")).toEqual([expect.stringContaining("attempt 3")]);
    expect(result.stdout.trim()).toMatch(/^::warning title=Passed only on a re-run::.*attempt 3.*\(quality\)/);
  });
});
