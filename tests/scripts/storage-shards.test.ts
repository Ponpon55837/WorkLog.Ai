// The storage suite in shards (ci.yml): on every system the shards together run every file of the suite, each once, and
// the coverage of the Ubuntu ones is judged only when every one of them sent its own.
import { globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { spawnBounded } from "../helpers/bounded-process.js";
import { commands } from "../helpers/process-limit.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";
import { stepsThatRun, type WorkflowStep } from "../helpers/workflow-steps.js";

interface Step extends WorkflowStep {
  with?: Record<string, unknown>;
}
interface Job {
  strategy?: { matrix?: { os?: string[]; shard?: number[] } };
  steps: Step[];
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const text = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
const jobsOf = (workflow: string) => (parse(workflow, { merge: true }) as { jobs: Record<string, Job> }).jobs;
const load = async (path: string) =>
  ((await import(/* @vite-ignore */ pathToFileURL(join(root, path)).href)) as { default: { test: Options } }).default
    .test;
interface Options {
  include: string[];
  setupFiles: string[];
  reporters?: unknown[];
  coverage: { reporter: string[]; thresholds?: Record<string, unknown> };
}

/** A step that runs the storage suite, whole or in part: the scripts of its package, by either way to them. */
const RUNS_STORAGE = /\btest:storage\b|--filter @work-intelligence\/storage test(?!:coverage --merge-reports)\b/;
const merges = (step: Step) => step.run?.includes("--merge-reports") === true;

/** The `--shard` of every runner that runs the storage suite, by job. GitHub's `strategy.job-total` is the matrix size. */
function shardsOf(workflow: string): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const [name, { strategy, steps }] of Object.entries(jobsOf(workflow))) {
    const { os = [""], shard = [] } = strategy?.matrix ?? {};
    const total = os.length * shard.length;
    for (const step of steps.filter(({ run }) => RUNS_STORAGE.test(run ?? "") && !merges({ run: run! }))) {
      const given = /--shard=(.*)$/m.exec(step.run!)?.[1] ?? "1/1";
      const runs =
        shard.length === 0 ? [given] : shard.map((value) => given.replace("${{ matrix.shard }}", `${value}`));
      const shown = runs.map((run) => run.replace("${{ strategy.job-total }}", `${total}`));
      if (found[name] && found[name].join() !== shown.join())
        throw new Error(`${name} has two ways to split the suite`);
      found[name] = shown;
    }
  }
  return found;
}

/** The jobs whose shards are not 1/n, 2/n … n/n, each once. */
const incomplete = (workflow: string) =>
  Object.entries(shardsOf(workflow))
    .filter(([, shards]) => shards.join() !== shards.map((_, index) => `${index + 1}/${shards.length}`).join())
    .map(([name]) => name);

const listed = async (shard: string) => {
  const config = join(root, "packages/storage/vitest.config.ts");
  const { status, stdout, stderr } = await spawnBounded(
    process.execPath,
    ["node_modules/vitest/vitest.mjs", "list", "--filesOnly", "--root", ".", "--config", config, `--shard=${shard}`],
    { cwd: root, env: { ...process.env, NO_COLOR: "1" } },
  );
  if (status !== 0) throw new Error(stderr);
  return stdout
    .split(/\r?\n/)
    .filter((line) => line.endsWith(".test.ts"))
    .map((line) => line.replaceAll("\\", "/"));
};

describe("the shards of the storage suite", () => {
  const shards = shardsOf(text);
  const totals = [...new Set(Object.values(shards).map(({ length }) => length))];

  it("are the whole of it on every system and on Node 26", () => {
    expect(Object.keys(shards)).toEqual([
      "storage-part-ubuntu-latest",
      "storage-part-windows-latest",
      "storage-part-macos-latest",
      "storage-node-next-tests",
    ]);
    expect(incomplete(text)).toEqual([]);
  });

  it.each(totals)(
    "in %i run every file of the suite, and no file twice",
    commands(Math.max(...totals)),
    async (total) => {
      const { include } = await load("packages/storage/vitest.config.ts");
      const suite = globSync(include, { cwd: root }).map((path) => path.replaceAll("\\", "/"));
      const parts = await Promise.all(Array.from({ length: total }, (_, index) => listed(`${index + 1}/${total}`)));
      expect(Math.min(...parts.map(({ length }) => length))).toBeGreaterThan(0);
      expect(parts.flat().sort()).toEqual(suite.sort());
    },
  );

  it.each([
    ["a shard left out", "shard: [1, 2, 3]", "shard: [1, 3]", ["storage-part-ubuntu-latest"]],
    ["a shard run twice", "shard: [1, 2, 3]", "shard: [1, 2, 2]", ["storage-part-ubuntu-latest"]],
    ["a shard too many", "shard: [1]", "shard: [1, 3]", ["storage-part-macos-latest"]],
    [
      "a total written down that is not the number of runners",
      "storage test --shard=${{ matrix.shard }}/${{ strategy.job-total }}",
      "storage test --shard=${{ matrix.shard }}/2",
      ["storage-node-next-tests"],
    ],
    [
      "the whole suite on every runner",
      "storage test --shard=${{ matrix.shard }}/${{ strategy.job-total }}",
      "storage test",
      ["storage-node-next-tests"],
    ],
  ])("are red with %s", (_, from, to, jobs) => {
    const changed = text.replace(from, () => to);
    expect(changed).not.toBe(text);
    expect(incomplete(changed)).toEqual(jobs);
  });
});

describe("the coverage of the shards", () => {
  const { steps } = jobsOf(text)["storage-coverage"]!;
  const check = steps.find(({ name }) => name === "Every shard sent its coverage")!.run!;

  it("is measured as the whole suite's, and no floor is judged before it is put together", async () => {
    const whole = await load("packages/storage/vitest.coverage.config.ts");
    const shard = await load("packages/storage/vitest.coverage-shard.config.ts");
    expect(shard.reporters).toContain("blob");
    expect(shard.coverage).toEqual({ ...whole.coverage, reporter: [], thresholds: undefined });
    expect({ ...shard, reporters: whole.reporters, coverage: whole.coverage }).toEqual(whole);
    expect(Object.keys(whole.coverage.thresholds!).length).toBeGreaterThan(4);
    // The run that judges is the one a person runs, with every floor.
    expect(steps.find(merges)!.run).toMatch(
      /^pnpm --filter @work-intelligence\/storage test:coverage --merge-reports=/,
    );
  });

  it.each([
    ["Storage tests with coverage", true],
    ["build", false],
  ])("is sent from a shard whose red step is %s: %s", (red, sent) => {
    const part = jobsOf(text)["storage-part-ubuntu-latest"]!.steps;
    const ran = stepsThatRun(
      part,
      { matrix: { os: "ubuntu-latest" } },
      part.find(({ id, name }) => red === (id ?? name)),
    );
    expect(ran.map(({ name }) => name).includes("Send the coverage of this shard")).toBe(sent);
  });

  it.each([
    ["every one", ["blob-1-3.json", "blob-2-3.json", "blob-3-3.json"], true],
    ["one missing", ["blob-1-3.json", "blob-3-3.json"], false],
    ["none", [], false],
    ["two of different totals", ["blob-1-2.json", "blob-2-3.json"], false],
    ["something else", ["blob-1-1.json", "notes.txt"], false],
  ])("is checked for %s", async (_, files, passes) => {
    const folder = makeTemporaryDirectory("wi-shard-coverage-");
    mkdirSync(join(folder, "storage-coverage"));
    for (const file of files) writeFileSync(join(folder, "storage-coverage", file), "{}");
    const { status } = await spawnBounded("bash", ["--noprofile", "--norc", "-e", "-c", check], { cwd: folder });
    expect(status === 0).toBe(passes);
  });
});
