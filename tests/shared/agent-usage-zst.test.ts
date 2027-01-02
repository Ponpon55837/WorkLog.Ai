import { mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { constants, zstdCompressSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  formatForAgent,
  formatTable,
  resolveProjectSources,
  summarizeFiles,
  UsageCache,
  UsageScanAbortedError,
  type UsageReport,
} from "../../packages/shared/src/agent-usage/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const PARENT = "aaaaaaaa-0000-4000-8000-000000000001";
const CHILD = "bbbbbbbb-0000-4000-8000-000000000002";
const OTHER = "cccccccc-0000-4000-8000-000000000003";
const PROJECT_ROOT = "/home/fictional/project-x";
const DAY1 = Date.parse("2026-02-01T12:00:00Z");
const DAY2 = Date.parse("2026-02-02T12:00:00Z");
const at = (base: number, second: number) => new Date(base + second * 1000).toISOString();

type Raw = Record<string, unknown>;
const usage = (input: number, output: number) => ({
  input_tokens: input,
  cached_input_tokens: 0,
  output_tokens: output,
  reasoning_output_tokens: 0,
  total_tokens: input + output,
});
const meta = (time: string, id: string, extra: Raw = {}) => ({
  timestamp: time,
  type: "session_meta",
  payload: { id, cwd: PROJECT_ROOT, source: "cli", ...extra },
});
const tokenCount = (time: string, total: Raw, last?: Raw) => ({
  timestamp: time,
  type: "event_msg",
  payload: { type: "token_count", info: { total_token_usage: total, last_token_usage: last ?? total } },
});
const serialize = (lines: unknown[]) => lines.map((line) => JSON.stringify(line)).join("\n") + "\n";
const conversation = (id: string, base = DAY1, extra: Raw = {}) =>
  serialize([meta(at(base, 0), id, extra), tokenCount(at(base, 1), usage(100, 10))]);
const rolloutName = (id: string) => `rollout-2026-02-01T12-00-00-${id}.jsonl`;

let root = "";
let caseNo = 0;

function newDir(): string {
  caseNo += 1;
  const dir = join(root, `case-${caseNo}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeRollout(dir: string, id: string, text: string, compressed: boolean): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, compressed ? `${rolloutName(id)}.zst` : rolloutName(id));
  writeFileSync(path, compressed ? zstdCompressSync(Buffer.from(text)) : text);
  return path;
}

function shape(report: UsageReport) {
  return {
    tokens: report.total.tokens,
    messages: report.total.assistantMessages,
    daily: report.total.daily.map((day) => [day.date, day.tokens.input, day.tokens.output]),
    forked: report.codexForkedSessions,
    sessions: report.total.sessions,
  };
}

beforeAll(() => {
  root = makeTemporaryDirectory("wi-usage-zst-");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("Codex rollouts compressed to .jsonl.zst", () => {
  it("finds and counts a compressed rollout like a plain one", async () => {
    const results: UsageReport[] = [];
    for (const compressed of [false, true]) {
      const dir = newDir();
      writeRollout(join(dir, "2026", "02", "01"), PARENT, conversation(PARENT), compressed);
      const [found] = await resolveProjectSources([{ id: "p", name: "x", root: PROJECT_ROOT }], {
        claudeProjectsDir: join(dir, "none"),
        codexSessionsDir: dir,
      });
      expect(found?.codexFiles).toHaveLength(1);
      results.push(await summarizeFiles(found?.codexFiles ?? []));
    }
    for (const report of results) {
      expect(report.total.assistantMessages).toBe(1);
      expect(report.total.tokens).toMatchObject({ input: 100, output: 10 });
    }
    expect(shape(results[1] as UsageReport)).toEqual(shape(results[0] as UsageReport));
  });

  it("scans a directory holding both kinds", async () => {
    const dir = newDir();
    writeRollout(dir, PARENT, conversation(PARENT), false);
    writeRollout(dir, OTHER, conversation(OTHER), true);
    const report = await summarizeFiles([dir]);
    expect(report.total.assistantMessages).toBe(2);
    expect(report.total.tokens).toMatchObject({ input: 200, output: 20 });
  });

  it("counts a rollout once when the plain file and its archive coexist", async () => {
    const dir = newDir();
    writeRollout(dir, PARENT, conversation(PARENT), false);
    writeRollout(dir, PARENT, conversation(PARENT), true);
    const report = await summarizeFiles([dir]);
    expect(report.total.assistantMessages).toBe(1);
    expect(report.total.tokens).toMatchObject({ input: 100, output: 10 });
    expect(report.unreadableFiles).toBe(0);
  });

  it("counts two conversations with different ids and identical content each", async () => {
    const dir = newDir();
    writeRollout(dir, PARENT, conversation(PARENT), false);
    writeRollout(dir, OTHER, conversation(OTHER), true);
    const report = await summarizeFiles([dir]);
    expect(report.total.tokens).toMatchObject({ input: 200, output: 10 * 2 });
  });

  it("gives the same totals after a plain rollout is replaced by its archive, with a cache", async () => {
    const dir = newDir();
    const plain = writeRollout(dir, PARENT, conversation(PARENT), false);
    const cache = new UsageCache();
    const first = await summarizeFiles([dir], { cache });
    rmSync(plain);
    writeRollout(dir, PARENT, conversation(PARENT), true);
    const second = await summarizeFiles([dir], { cache });
    const third = await summarizeFiles([dir], { cache });
    expect(shape(second)).toEqual(shape(first));
    expect(shape(third)).toEqual(shape(first));
  });

  it("links forks whichever of parent and child is compressed, in both scan orders", async () => {
    const parent = conversation(PARENT);
    const child = serialize([
      meta(at(DAY2, 0), CHILD, { forked_from_id: PARENT }),
      tokenCount(at(DAY2, 1), usage(100, 10)),
      tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
    ]);
    async function run(parentZst: boolean, childZst: boolean, childFirst: boolean, options = {}) {
      const dirs = [newDir(), newDir()];
      const parentDir = writeRollout(dirs[0] as string, PARENT, parent, parentZst);
      const childDir = writeRollout(dirs[1] as string, CHILD, child, childZst);
      return shape(await summarizeFiles(childFirst ? [childDir, parentDir] : [parentDir, childDir], options));
    }
    for (const options of [{}, { since: at(DAY2, -3600) }]) {
      const control = await run(false, false, false, options);
      expect(control.forked).toBe(1);
      for (const [parentZst, childZst] of [
        [true, false],
        [false, true],
        [true, true],
      ] as const) {
        for (const childFirst of [false, true]) {
          expect(await run(parentZst, childZst, childFirst, options)).toEqual(control);
        }
      }
    }
  });

  it("counts a compressed parent read before since by its decompressed bytes", async () => {
    const dir = newDir();
    const parent = conversation(PARENT);
    const parentPath = writeRollout(dir, PARENT, parent, true);
    utimesSync(parentPath, new Date(DAY1), new Date(DAY1));
    writeRollout(
      dir,
      CHILD,
      serialize([
        meta(at(DAY2, 0), CHILD, { forked_from_id: PARENT }),
        tokenCount(at(DAY2, 1), usage(100, 10)),
        tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
      ]),
      false,
    );
    const report = await summarizeFiles([dir], { since: at(DAY2, -3600) });
    expect(report.cache).toMatchObject({ parsed: 1, parentProbes: 1, parentProbeBytes: Buffer.byteLength(parent) });
    expect(report.total.tokens).toMatchObject({ input: 50, output: 5 });
    expect(formatTable(report)).toContain(`parent probes: 1 files, ${Buffer.byteLength(parent)} bytes`);
  });

  describe("a fork whose compressed parent is cut off", () => {
    const head = serialize([meta(at(DAY1, 0), PARENT)]);
    const body = serialize([tokenCount(at(DAY1, 1), usage(100, 10))]);
    const zstd = (text: string) => zstdCompressSync(Buffer.from(text));
    const whole = Buffer.concat([zstd(head), zstd(body)]);
    const cut = Buffer.concat([zstd(head), zstd(body).subarray(0, -8)]);
    const fork = (id: string) =>
      serialize([
        meta(at(DAY2, 0), id, { forked_from_id: PARENT }),
        tokenCount(at(DAY2, 1), usage(100, 10)),
        tokenCount(at(DAY2, 5), usage(150, 15), usage(50, 5)),
      ]);
    const since = { since: at(DAY2, -3600) };

    function setUp(parent: Buffer | null, forks = [CHILD]): string[] {
      const files = forks.map((id) => writeRollout(newDir(), id, fork(id), false));
      if (parent === null) return files;
      const path = join(newDir(), `${rolloutName(PARENT)}.zst`);
      writeFileSync(path, parent);
      utimesSync(path, new Date(DAY1), new Date(DAY1));
      return [path, ...files];
    }

    function flags(report: UsageReport) {
      return {
        input: report.total.tokens.input,
        unreadableFiles: report.unreadableFiles,
        unreadableParents: report.unreadableParentFiles,
        unverified: report.codexForksUnverified,
        probes: report.cache.parentProbes,
      };
    }

    it.each([
      ["whole", whole, since, { input: 50, unreadableFiles: 0, unreadableParents: 0, unverified: 0, probes: 1 }],
      ["cut off", cut, since, { input: 150, unreadableFiles: 0, unreadableParents: 1, unverified: 1, probes: 1 }],
      [
        "cut off and in range",
        cut,
        {},
        { input: 150, unreadableFiles: 1, unreadableParents: 0, unverified: 1, probes: 0 },
      ],
      ["missing", null, since, { input: 150, unreadableFiles: 0, unreadableParents: 0, unverified: 1, probes: 0 }],
    ])("reports a %s parent in either scan order", async (_name, parent, options, expected) => {
      const paths = setUp(parent);
      for (const order of [paths, [...paths].reverse()]) {
        expect(flags(await summarizeFiles(order, options))).toEqual(expected);
      }
    });

    it("says in the CLI texts that the usage may be overcounted", async () => {
      const report = await summarizeFiles(setUp(cut), since);
      expect(formatTable(report)).toContain("fork parents: unreadable files=1, unverified forks=1");
      expect(formatForAgent(report)).toContain("replayed usage may be counted twice");
      expect(formatForAgent(report, { locale: "zh-TW" })).toContain("找不到完整父對話的分叉對話：1");
    });

    it("counts a parent shared by two forks once and both forks", async () => {
      const report = await summarizeFiles(setUp(cut, [CHILD, OTHER]), since);
      expect(flags(report)).toMatchObject({ unreadableParents: 1, unverified: 2 });
    });

    it("stays quiet when the cut came after every replayed request", async () => {
      const late = Buffer.concat([zstd(head), zstd(body), zstd(body).subarray(0, -8)]);
      const paths = setUp(late, []);
      const replayOnly = serialize([
        meta(at(DAY2, 0), CHILD, { forked_from_id: PARENT }),
        tokenCount(at(DAY2, 1), usage(100, 10)),
      ]);
      paths.push(writeRollout(newDir(), CHILD, replayOnly, false));
      expect(flags(await summarizeFiles(paths, since))).toMatchObject({ unreadableParents: 1, unverified: 0 });
    });

    it("stays quiet for a parent read to its end that never recorded usage", async () => {
      const paths = setUp(zstd(head));
      for (const options of [{}, since]) {
        expect(flags(await summarizeFiles(paths, options))).toMatchObject({ unverified: 0 });
      }
    });
  });

  it("counts the rest and reports the scan as incomplete when an archive is truncated", async () => {
    const dir = newDir();
    writeRollout(dir, PARENT, conversation(PARENT), false);
    const bad = writeRollout(dir, OTHER, conversation(OTHER) + "x".repeat(5000), true);
    const full = zstdCompressSync(Buffer.from(conversation(OTHER) + "x".repeat(5000)));
    writeFileSync(bad, full.subarray(0, Math.floor(full.length / 2)));
    const clean = await summarizeFiles([join(dir, rolloutName(PARENT))]);
    const cache = new UsageCache();
    const report = await summarizeFiles([dir], { cache });
    expect(report.total.assistantMessages).toBeGreaterThanOrEqual(1);
    expect(report.total.tokens.input).toBeGreaterThanOrEqual(100);
    expect(report.unreadableFiles).toBe(1);
    expect(report.skippedLines).toBe(clean.skippedLines);
    expect(cache.get(bad)).toBeUndefined();
  });

  it("reports a garbage archive as skipped, not as zero usage", async () => {
    const dir = newDir();
    writeRollout(dir, PARENT, conversation(PARENT), false);
    writeFileSync(join(dir, rolloutName(OTHER) + ".zst"), "not zstd at all");
    const report = await summarizeFiles([dir]);
    expect(report.total.tokens).toMatchObject({ input: 100, output: 10 });
    expect(report.unreadableFiles).toBe(1);
    expect(report.skippedLines).toBe(0);
    expect(formatTable(report)).toContain("unreadable compressed rollouts: 1");
    expect(formatForAgent(report, { locale: "zh-TW" })).toContain("無法完整讀取的壓縮對話紀錄：1");
  });

  it("still honours cancellation while streaming an archive", async () => {
    const dir = newDir();
    writeRollout(dir, PARENT, conversation(PARENT), true);
    const controller = new AbortController();
    controller.abort();
    await expect(summarizeFiles([dir], { signal: controller.signal })).rejects.toBeInstanceOf(UsageScanAbortedError);
    await expect(summarizeFiles([dir], { deadlineMs: Date.now() - 1 })).rejects.toThrow();
  });

  it("tells a cut-off multi-block, multi-frame, checksummed archive from a finished one", async () => {
    const filler = Array.from({ length: 4000 }, (_, index) =>
      JSON.stringify({ timestamp: at(DAY1, 2), type: "noise", payload: { n: index, text: `line ${index * 7919}` } }),
    ).join("\n");
    const text = conversation(PARENT) + filler + "\n";
    const options = { params: { [constants.ZSTD_c_checksumFlag]: 1, [constants.ZSTD_c_windowLog]: 10 } };
    const whole = Buffer.concat([
      zstdCompressSync(Buffer.from(text), options),
      zstdCompressSync(Buffer.from(conversation(OTHER)), options),
    ]);
    const dir = newDir();
    const path = join(dir, `${rolloutName(PARENT)}.zst`);
    writeFileSync(path, whole);
    const finished = await summarizeFiles([dir]);
    expect(finished.skippedLines).toBe(0);
    expect(finished.unreadableFiles).toBe(0);
    expect(finished.total.tokens.input).toBeGreaterThanOrEqual(100);
    for (const cut of [1, 3, 5, 9, 40, Math.floor(whole.length / 2), whole.length - 5, whole.length - 1]) {
      writeFileSync(path, whole.subarray(0, cut));
      const report = await summarizeFiles([dir]);
      expect(report.unreadableFiles, `cut at ${cut}`).toBe(1);
    }
  });
});
