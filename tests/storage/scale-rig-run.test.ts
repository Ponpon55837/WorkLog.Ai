// The scale rig from end to end (docs/testing.md, "大量資料試跑"), on a file small enough for a test, and what it keeps of
// its looks at the disk and the memory.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { peaksOf, shortageOf, type ResourceSample } from "../../packages/storage/bench/lib/resource-samples.mjs";
import { spawnBounded } from "../helpers/bounded-process.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const RIG = fileURLToPath(new URL("../../packages/storage/bench/scale-rig.bench.mjs", import.meta.url));

function rig(...options: string[]) {
  const directory = makeTemporaryDirectory("wi-scale-rig-run-");
  const out = join(directory, "out");
  const { status, stdout, stderr } = spawnBounded(process.execPath, [
    RIG,
    "--",
    "--tier=500",
    "--paths=slash",
    `--workspace=${directory}`,
    `--out=${out}`,
    ...options,
  ]);
  const read = (name: string) => readFileSync(join(out, name), "utf8");
  const report = JSON.parse(read("report.json")) as Record<string, unknown>;
  return { status, stdout, stderr, report, read, left: readdirSync(directory) };
}

describe("the scale rig", () => {
  it("runs a tier to its end and hands over the numbers, the samples behind them and one page", () => {
    const { status, stdout, report, read, left } = rig(
      "--runs=1,rare-list=2,first=1,saves=1",
      "--load-seconds=1",
      "--reserve-disk-gib=0.5",
      "--reserve-memory-gib=0.1",
    );

    expect(report["problems"]).toEqual([]);
    expect(status).toBe(0);
    expect(report["load"]).toMatchObject({
      write: { planned: 4, unsent: 0, unknown: 0, balanced: true },
      read: { planned: 10, unsent: 0, unknown: 0, balanced: true },
    });
    expect(report["rows"]).toMatchObject({ sessions: 712, knowledge: 110, work_events: 5110 });
    expect(report["found"]).toMatchObject({ "background caught up": { count: 1 } });
    expect(Object.keys(report["peaks"] as object)).toEqual(
      expect.arrayContaining(["database", "wal", "temporary", "backups", "memory: all processes"]),
    );
    expect(read("operations.ndjson").match(/"kind":"write"/g)).toHaveLength(4);
    expect(read("summary.md")).toBe(stdout);
    expect(left).toEqual(["out"]);
  });

  it("stops before the disk is full and names the tier and the stage", () => {
    const { status, stdout, report, left } = rig("--reserve-disk-gib=1000000");

    expect(status).toBe(2);
    expect(report["stopped"]).toMatchObject({ tier: "500", stage: "generate (slash)", resource: "disk" });
    expect(stdout).toContain('STOPPED at tier 500, stage "generate (slash)"');
    expect(left).toEqual(["out"]);
  });
});

describe("the looks at the disk and the memory", () => {
  const sample = (atMs: number, wal: number, writer: number): ResourceSample => ({
    atMs,
    stage: `stage ${atMs}`,
    files: { database: 100, wal, temporary: 0, backups: 0 },
    memory: { rig: 10, writer },
    freeDisk: 1_000,
    freeMemory: 500,
  });

  it("keep the largest of each with its moment", () => {
    expect(peaksOf([sample(1, 5, 7), sample(2, 9, 3), sample(3, 9, 4)])).toMatchObject({
      database: { bytes: 100, atMs: 1 },
      wal: { bytes: 9, atMs: 2, stage: "stage 2" },
      "memory: writer": { bytes: 7, atMs: 1 },
      "memory: all processes": { bytes: 17, atMs: 1 },
    });
  });

  it.each([
    [{ reserveDisk: 1_000, reserveMemory: 500 }, undefined],
    [
      { reserveDisk: 1_000, reserveMemory: 500, needDisk: 1 },
      { resource: "disk", free: 1_000, needed: 1_001 },
    ],
    [
      { reserveDisk: 0, reserveMemory: 501 },
      { resource: "memory", free: 500, needed: 501 },
    ],
  ])("are short with %o when less is free than asked for", (limits, short) => {
    const expected = short && { tier: "XL", stage: "stage 1", ...short };
    expect(shortageOf(sample(1, 0, 0), { tier: "XL", ...limits })).toEqual(expected);
  });
});
