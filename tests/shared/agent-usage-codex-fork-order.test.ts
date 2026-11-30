import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { summarizeFiles } from "../../packages/shared/src/agent-usage/index.js";

const PARENT = "aaaaaaaa-0000-4000-8000-000000000001";
const CHILD = "bbbbbbbb-0000-4000-8000-000000000002";
const DAY1 = Date.parse("2026-02-01T12:00:00Z");
const DAY2 = Date.parse("2026-02-02T12:00:00Z");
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

let root = "";
let caseNo = 0;

/** Writes each file into its own project directory, in the given order, and returns the directories. */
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

describe("Codex forked usage does not depend on scan order", () => {
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "wi-codex-fork-order-"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  // Parent: 100/10 on day 1. Child forked on day 2 replays the parent's history, then uses 50/5 more.
  const parentLines = [meta(at(DAY1, 0), PARENT), tokenCount(at(DAY1, 1), usage(100, 10))];
  const childLines = [
    meta(at(DAY2, 0), CHILD, { forked_from_id: PARENT }),
    tokenCount(at(DAY2, 1), usage(100, 10)),
    tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
  ];

  for (const [label, order] of [
    ["parent first", [[rollout(PARENT), parentLines], [rollout(CHILD), childLines]]],
    ["child first", [[rollout(CHILD), childLines], [rollout(PARENT), parentLines]]],
  ] as const) {
    it(`counts replayed parent history once (${label})`, async () => {
      const report = await summarizeFiles(projects(order as unknown as [string, unknown[]][]));
      expect(report.total.tokens).toMatchObject({ input: 150, output: 15 });
      expect(report.total.assistantMessages).toBe(2);
      expect(report.total.byDay["2026-02-01"]).toMatchObject({ input: 100, output: 10 });
      expect(report.total.byDay["2026-02-02"]).toMatchObject({ input: 50, output: 5 });
    });
  }
});
