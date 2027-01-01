import { mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { summarizeFiles, type UsageReport } from "../../packages/shared/src/agent-usage/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const PARENT = "aaaaaaaa-0000-4000-8000-000000000001";
const CHILD = "bbbbbbbb-0000-4000-8000-000000000002";
const SIBLING = "cccccccc-0000-4000-8000-000000000003";
const OTHER = "dddddddd-0000-4000-8000-000000000004";
const DAY1 = Date.parse("2026-02-01T12:00:00Z");
const DAY2 = Date.parse("2026-02-02T12:00:00Z");
const DAY3 = Date.parse("2026-02-03T12:00:00Z");
const at = (base: number, second: number) => new Date(base + second * 1000).toISOString();

type Raw = Record<string, unknown>;
const meta = (time: string, id: string, extra: Raw = {}) => ({
  timestamp: time,
  type: "session_meta",
  payload: { id, cwd: "/home/fictional/project-x", source: "cli", ...extra },
});
const usage = (input: number, output: number) => ({
  input_tokens: input,
  cached_input_tokens: 0,
  output_tokens: output,
  reasoning_output_tokens: 0,
  total_tokens: input + output,
});
const tokenCount = (time: string, total: Raw, last?: Raw) => ({
  timestamp: time,
  type: "event_msg",
  payload: { type: "token_count", info: { total_token_usage: total, last_token_usage: last ?? total } },
});

const record = (time: string, id: string, tokens: Raw) => ({
  timestamp: time,
  type: "token_usage_record",
  payload: { response_id: id, usage: tokens },
});
const FORK = { forked_from_id: PARENT };
const SPAWN = { ...FORK, source: { subagent: { thread_spawn: { parent_thread_id: PARENT } } } };

let root = "";
let caseNo = 0;

function projects(files: [string, unknown[]][]): string[] {
  caseNo += 1;
  return files.map(([name, lines], index) => {
    const dir = join(root, `case-${caseNo}`, `project-${index}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), lines.map((line) => JSON.stringify(line)).join("\n"));
    return dir;
  });
}

const rollout = (id: string) => `rollout-2026-02-01T12-00-00-${id}.jsonl`;

function shape(report: UsageReport) {
  return {
    tokens: report.total.tokens,
    messages: report.total.assistantMessages,
    daily: report.total.daily.map((day) => [day.date, day.tokens.input, day.tokens.output]),
    models: report.total.models.map((model) => [model.model, model.responses, model.tokens.input, model.tokens.output]),
    forked: report.codexForkedSessions,
  };
}

async function inBothOrders(parent: unknown[], child: unknown[], options: Parameters<typeof summarizeFiles>[1] = {}) {
  const parentFirst = shape(
    await summarizeFiles(
      projects([
        [rollout(PARENT), parent],
        [rollout(CHILD), child],
      ]),
      options,
    ),
  );
  const childFirst = shape(
    await summarizeFiles(
      projects([
        [rollout(CHILD), child],
        [rollout(PARENT), parent],
      ]),
      options,
    ),
  );
  expect(childFirst).toEqual(parentFirst);
  return parentFirst;
}

describe("Codex forked usage does not depend on scan order", () => {
  beforeAll(() => {
    root = makeTemporaryDirectory("wi-codex-fork-order-");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const parentLines = [meta(at(DAY1, 0), PARENT), tokenCount(at(DAY1, 1), usage(100, 10))];

  it("counts replayed parent history once", async () => {
    const child = [
      meta(at(DAY2, 0), CHILD, FORK),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
    ];
    const result = await inBothOrders(parentLines, child);
    expect(result.tokens).toMatchObject({ input: 150, output: 15 });
    expect(result.messages).toBe(2);
    expect(result.daily).toEqual([
      ["2026-02-01", 100, 10],
      ["2026-02-02", 50, 5],
    ]);
    expect(result.models).toEqual([["", 2, 150, 15]]);
    expect(result.forked).toBe(1);
  });

  it("keeps a spawned child's own request that has the same totals as its parent's", async () => {
    const parent = [
      meta(at(DAY1, 0), PARENT),
      record(at(DAY1, 1), "resp-p", usage(100, 10)),
      tokenCount(at(DAY1, 1), usage(100, 10)),
    ];
    const child = [
      meta(at(DAY1, 10), CHILD, SPAWN),
      record(at(DAY1, 11), "resp-c", usage(100, 10)),
      tokenCount(at(DAY1, 11), usage(100, 10)),
    ];
    const result = await inBothOrders(parent, child);
    expect(result.tokens).toMatchObject({ input: 200, output: 20 });
    expect(result.messages).toBe(2);
  });

  it("removes a user fork's copied request that carries the parent's response id", async () => {
    const parent = [
      meta(at(DAY1, 0), PARENT),
      record(at(DAY1, 1), "resp-p", usage(100, 10)),
      tokenCount(at(DAY1, 1), usage(100, 10)),
    ];
    const child = [
      meta(at(DAY2, 0), CHILD, FORK),
      record(at(DAY2, 1), "resp-p", usage(100, 10)),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      record(at(DAY2, 5), "resp-c", usage(50, 5)),
      tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
    ];
    const result = await inBothOrders(parent, child);
    expect(result.tokens).toMatchObject({ input: 150, output: 15 });
    expect(result.messages).toBe(2);
    expect(result.daily).toEqual([
      ["2026-02-01", 100, 10],
      ["2026-02-02", 50, 5],
    ]);
  });

  it("does not move a parent outside the date range onto the child's day", async () => {
    const child = [
      meta(at(DAY2, 0), CHILD, FORK),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
    ];
    const result = await inBothOrders(parentLines, child, { since: at(DAY2, -3600) });
    expect(result.tokens).toMatchObject({ input: 50, output: 5 });
    expect(result.messages).toBe(1);
    expect(result.daily).toEqual([["2026-02-02", 50, 5]]);
  });

  it("still removes the copy when the parent file was last written before since", async () => {
    const child = [
      meta(at(DAY2, 0), CHILD, FORK),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
    ];
    const options = { since: at(DAY2, -3600) };
    const oldTime = new Date(DAY1);
    const results = [];
    for (const parentFirst of [true, false]) {
      const files: [string, unknown[]][] = [
        [rollout(PARENT), parentLines],
        [rollout(CHILD), child],
      ];
      const dirs = projects(parentFirst ? files : [files[1]!, files[0]!]);
      const parentDir = dirs[parentFirst ? 0 : 1]!;
      const parentFile = join(parentDir, rollout(PARENT));
      utimesSync(parentFile, oldTime, oldTime);
      const report = await summarizeFiles(dirs, options);
      expect(report.cache).toMatchObject({ parsed: 1, parentProbes: 1, parentProbeBytes: statSync(parentFile).size });
      results.push(shape(report));
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[0]!.tokens).toMatchObject({ input: 50, output: 5 });
    expect(results[0]!.messages).toBe(1);
    expect(results[0]!.daily).toEqual([["2026-02-02", 50, 5]]);
  });

  it("reads a parent shared by two forks once, and an old file no fork names not at all", async () => {
    const forkOf = (id: string) => [
      meta(at(DAY2, 0), id, FORK),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
    ];
    const unrelated = [meta(at(DAY1, 0), OTHER), tokenCount(at(DAY1, 1), usage(7, 7))];
    const dirs = projects([
      [rollout(PARENT), parentLines],
      [rollout(CHILD), forkOf(CHILD)],
      [rollout(SIBLING), forkOf(SIBLING)],
      [rollout(OTHER), unrelated],
    ]);
    utimesSync(join(dirs[0]!, rollout(PARENT)), new Date(DAY1), new Date(DAY1));
    utimesSync(join(dirs[3]!, rollout(OTHER)), new Date(DAY1), new Date(DAY1));
    const report = await summarizeFiles(dirs, { since: at(DAY2, -3600) });
    expect(report.cache).toMatchObject({ parsed: 2, parentProbes: 1 });
    expect(report.total.tokens).toMatchObject({ input: 100, output: 10 });
  });

  it("does not subtract a replay that falls outside the range", async () => {
    const child = [
      meta(at(DAY2, 0), CHILD, FORK),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY3, 0), usage(150, 15), usage(50, 5)),
    ];
    const result = await inBothOrders(parentLines, child, { since: at(DAY3, -3600) });
    expect(result.tokens).toMatchObject({ input: 50, output: 5 });
    expect(result.daily).toEqual([["2026-02-03", 50, 5]]);
  });

  it("credits the child's own usage on the days it happens, across midnight", async () => {
    const child = [
      meta(at(DAY2, 0), CHILD, FORK),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
      tokenCount(at(DAY3, 0), usage(200, 20), usage(50, 5)),
    ];
    const result = await inBothOrders(parentLines, child);
    expect(result.tokens).toMatchObject({ input: 200, output: 20 });
    expect(result.messages).toBe(3);
    expect(result.daily).toEqual([
      ["2026-02-01", 100, 10],
      ["2026-02-02", 50, 5],
      ["2026-02-03", 50, 5],
    ]);
  });

  it("without response ids, treats a total the parent reached before the fork as a copy", async () => {
    const parent = [meta(at(DAY1, 0), PARENT), tokenCount(at(DAY1, 5), usage(100, 10))];
    const afterParent = [meta(at(DAY1, 10), CHILD, SPAWN), tokenCount(at(DAY1, 11), usage(100, 10))];
    const beforeParent = [meta(at(DAY1, 0), CHILD, SPAWN), tokenCount(at(DAY1, 2), usage(100, 10))];
    expect((await inBothOrders(parent, afterParent)).tokens).toMatchObject({ input: 100, output: 10 });
    expect((await inBothOrders(parent, beforeParent)).tokens).toMatchObject({ input: 200, output: 20 });
  });

  it("keeps a later child total that equals a parent total once the child has its own request", async () => {
    const parent = [
      meta(at(DAY1, 0), PARENT),
      tokenCount(at(DAY1, 1), usage(100, 10)),
      tokenCount(at(DAY1, 2), usage(300, 30), usage(200, 20)),
    ];
    const child = [
      meta(at(DAY2, 0), CHILD, FORK),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 2), usage(150, 15), usage(50, 5)),
      tokenCount(at(DAY2, 3), usage(300, 30), usage(150, 15)),
    ];
    const result = await inBothOrders(parent, child);
    expect(result.tokens).toMatchObject({ input: 500, output: 50 });
    expect(result.messages).toBe(4);
  });

  it("counts everything when the parent file is missing", async () => {
    const child = [
      meta(at(DAY2, 0), CHILD, FORK),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
    ];
    const report = await summarizeFiles(projects([[rollout(CHILD), child]]));
    expect(report.total.tokens).toMatchObject({ input: 150, output: 15 });
    expect(report.total.assistantMessages).toBe(2);
    expect(report.codexForksUnverified).toBe(1);
  });

  it("keeps a counter reset that follows the replay", async () => {
    const child = [
      meta(at(DAY2, 0), CHILD, FORK),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 5), usage(30, 3)),
    ];
    const result = await inBothOrders(parentLines, child);
    expect(result.tokens).toMatchObject({ input: 130, output: 13 });
    expect(result.messages).toBe(2);
  });

  it("leaves the removed copy out of the 5-hour block", async () => {
    const child = [
      meta(at(DAY2, 0), CHILD, FORK),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
    ];
    const now = DAY2 + 3600 * 1000;
    for (const order of [
      [parentLines, child],
      [child, parentLines],
    ]) {
      const names = [order[0] === child ? CHILD : PARENT, order[0] === child ? PARENT : CHILD];
      const report = await summarizeFiles(
        projects([
          [rollout(names[0]!), order[0]!],
          [rollout(names[1]!), order[1]!],
        ]),
        { now },
      );
      expect(report.blocks).toHaveLength(1);
      expect(report.blocks[0]).toMatchObject({ firstActivity: DAY2 + 5000, tokens: { input: 50, output: 5 } });
    }
  });

  it.each([
    ["in range", {}, { input: 350, output: 35 }],
    ["outside the range", { since: at(DAY2, -3600) }, { input: 50, output: 5 }],
  ])("matches a parent id written in capitals, the parent %s", async (_name, options, tokens) => {
    const parent = [
      meta(at(DAY1, 0), PARENT),
      tokenCount(at(DAY1, 1), usage(100, 10)),
      tokenCount(at(DAY1, 2), usage(300, 30), usage(200, 20)),
    ];
    const child = [
      meta(at(DAY2, 0), CHILD, { forked_from_id: PARENT.toUpperCase() }),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 2), usage(300, 30), usage(200, 20)),
      tokenCount(at(DAY2, 3), usage(350, 35), usage(50, 5)),
    ];
    const dirs = projects([
      [rollout(PARENT), parent],
      [rollout(CHILD), child],
    ]);
    utimesSync(join(dirs[0]!, rollout(PARENT)), new Date(DAY1), new Date(DAY1));
    const report = await summarizeFiles(dirs, options);
    expect(report.total.tokens).toMatchObject(tokens);
    expect(report.codexForksUnverified).toBe(0);
  });

  it("removes both copies when two forks write their parent's id in different cases", async () => {
    const forkOf = (id: string, parentId: string) => [
      meta(at(DAY2, 0), id, { forked_from_id: parentId }),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
    ];
    const dirs = projects([
      [rollout(PARENT.toUpperCase()), parentLines],
      [rollout(CHILD), forkOf(CHILD, PARENT)],
      [rollout(SIBLING), forkOf(SIBLING, PARENT.toUpperCase())],
    ]);
    utimesSync(join(dirs[0]!, rollout(PARENT.toUpperCase())), new Date(DAY1), new Date(DAY1));
    const report = await summarizeFiles(dirs, { since: at(DAY2, -3600) });
    expect(report.total.tokens).toMatchObject({ input: 100, output: 10 });
    expect(report.codexForksUnverified).toBe(0);
  });

  it("links a compaction whose thread id is written in capitals", async () => {
    const child = [
      meta(at(DAY2, 0), CHILD),
      {
        timestamp: at(DAY2, 1),
        type: "compacted",
        payload: { latest_token_usage_record: { thread_id: PARENT.toUpperCase() } },
      },
      tokenCount(at(DAY2, 2), usage(100, 10)),
    ];
    const report = await summarizeFiles(
      projects([
        [rollout(PARENT), parentLines],
        [rollout(CHILD), child],
      ]),
    );
    expect(report).toMatchObject({ codexCompactionLinked: 1, codexCompactionCarryovers: 0 });
    expect(report.total.tokens).toMatchObject({ input: 100, output: 10 });
  });
});
