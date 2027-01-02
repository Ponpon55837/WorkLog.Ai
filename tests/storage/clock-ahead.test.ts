// One storage job of CI runs with its clock years ahead (docs/testing.md), so a date written into a test is found before it
// comes. These keep that job from running by the real clock unseen: the clock of every process and worker is as far ahead
// as TEST_CLOCK_AHEAD_DAYS says, and the workflow says it for that job alone.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const DAY = 86_400_000;
const AHEAD = Number(process.env.TEST_CLOCK_AHEAD_DAYS ?? 0);

/** Days from the real time, which `performance` keeps whatever `Date` is, to what a clock read just now. */
const daysAhead = (read: number): number => (read - performance.timeOrigin - performance.now()) / DAY;

describe("the clock of this run", () => {
  it("is as far ahead as asked, however it is read", () => {
    for (const read of [Date.now(), new Date().getTime(), Date.parse(Date())]) {
      expect(daysAhead(read)).toBeCloseTo(AHEAD, 1);
    }
  });

  it("is as far ahead in a process and in a worker a test starts", async () => {
    const child = Number(execFileSync(process.execPath, ["-p", "Date.now()"], { encoding: "utf8" }));
    expect(daysAhead(child)).toBeCloseTo(AHEAD, 1);

    const worker = new Worker("require('node:worker_threads').parentPort.postMessage(Date.now())", { eval: true });
    const [read] = (await once(worker, "message")) as [number];
    expect(daysAhead(read)).toBeCloseTo(AHEAD, 1);
  });

  it("leaves a given time as it is", () => {
    expect(new Date("2030-01-02T03:04:05.678Z").getTime()).toBe(Date.UTC(2030, 0, 2, 3, 4, 5, 678));
    expect(new Date(0)).toBeInstanceOf(Date);
  });
});

it("is set years ahead by one step of CI, the storage tests on Node 26", () => {
  type Step = { run?: string; env?: Record<string, string> };
  const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  const { jobs } = parse(workflow) as { jobs: Record<string, { steps?: Step[] }> };
  const moved = Object.entries(jobs).flatMap(([job, { steps = [] }]) =>
    steps
      .filter(({ env }) => env?.TEST_CLOCK_AHEAD_DAYS !== undefined || env?.NODE_OPTIONS?.includes("clock-ahead"))
      .map(({ run, env }) => ({ job, run, days: env?.TEST_CLOCK_AHEAD_DAYS, options: env?.NODE_OPTIONS })),
  );

  expect(moved).toEqual([
    {
      job: "storage-node-next-tests",
      run: "pnpm --filter @work-intelligence/storage test --shard=${{ matrix.shard }}/${{ strategy.job-total }}",
      days: "5200",
      options: "--require=${{ github.workspace }}/tests/helpers/clock-ahead.mjs",
    },
  ]);
});
