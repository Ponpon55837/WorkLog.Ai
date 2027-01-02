// The load the scale rig sends (docs/testing.md, "大量資料試跑"), on a clock the test moves: what it counts, from when.
import { describe, expect, it } from "vitest";
import {
  runOpenLoad,
  settleWrites,
  summarizeLoad,
  type Clock,
  type Stream,
} from "../../packages/storage/bench/lib/open-load.mjs";
import { describeSamples } from "../../packages/storage/bench/lib/samples.mjs";

/** Time passes only when everything waits: the earliest sleeper is woken at its own moment. */
function heldClock(): Clock {
  let now = 0;
  const sleepers: Array<{ at: number; wake: () => void }> = [];
  const advance = () => {
    sleepers.sort((left, right) => left.at - right.at);
    const next = sleepers.shift();
    if (!next) return;
    now = Math.max(now, next.at);
    next.wake();
    setImmediate(advance);
  };
  return {
    now: () => now,
    sleepUntil: (at) =>
      at <= now
        ? Promise.resolve()
        : new Promise((wake) => {
            if (sleepers.push({ at, wake }) === 1) setImmediate(advance);
          }),
  };
}

const INTERVAL = 10;
type Answer = Awaited<ReturnType<Stream["send"]>>;

/** 300 operations, one each 10 ms, of which `script` says how long one takes and what it answers. */
async function load(script: (id: string, attempt: number) => { ms: number; answer?: Answer }, graceMs = 5_000) {
  const clock = heldClock();
  const attempts = new Map<string, number>();
  const stream: Stream = {
    kind: "write",
    intervalMs: INTERVAL,
    retryMs: 5,
    async send(id) {
      attempts.set(id, (attempts.get(id) ?? 0) + 1);
      const { ms, answer = "succeeded" } = script(id, attempts.get(id)!);
      await clock.sleepUntil(clock.now() + ms);
      return answer;
    },
  };
  const { operations, cutoffMs } = await runOpenLoad({ clock, streams: [stream], durationMs: 3_000, graceMs });
  const summary = summarizeLoad(operations, { cutoffMs, intervalMs: INTERVAL, planned: 300 });
  return { operations, summary };
}

describe("a load on a fixed schedule", () => {
  it("counts every operation a stalled sender delayed, not one slow one", async () => {
    const { summary } = await load((id) => ({ ms: id === "write-50" ? 1_000 : 0 }));

    expect(summary).toMatchObject({ planned: 300, succeeded: 300, balanced: true, delayed: 99 });
    expect(summary.wait).toMatchObject({ count: 300, median: 0, p95: 850, max: 1_000 });
    expect(summary.processing).toMatchObject({ count: 300, p95: 0, p99: 0, max: 1_000 });
  });

  it("counts a write sent three times as one, from the moment it was planned", async () => {
    const { operations, summary } = await load((id, attempt) => ({
      ms: 1,
      answer: id === "write-7" && attempt < 3 ? "busy" : "succeeded",
    }));

    expect(operations[7]).toMatchObject({ attempts: 3, plannedMs: 70, sentMs: 70, receivedMs: 83, state: "succeeded" });
    expect(summary).toMatchObject({ planned: 300, succeeded: 300, retried: 1, balanced: true });
    expect(summary.wait).toMatchObject({ count: 300, max: 13 });
  });

  it("leaves an operation nobody answered unknown, those behind it unsent, and counts their wait to the cutoff", async () => {
    const { operations, summary } = await load((id) => ({ ms: id === "write-290" ? 60_000 : 0 }), 500);

    expect(summary).toMatchObject({ succeeded: 290, unknown: 1, unsent: 9, failed: 0, balanced: true, unanswered: 10 });
    expect(summary.wait).toMatchObject({ count: 300, max: 600 });
    expect(settleWrites(operations, (id) => Number(Number(id.slice(6)) <= 290))).toEqual([]);
    expect(operations[290]).toMatchObject({ state: "unknown", done: true });
  });

  it("names a write the database does not hold as its answer says", async () => {
    const { operations } = await load((id) => ({ ms: 0, answer: id === "write-4" ? "failed" : "succeeded" }));

    expect(settleWrites(operations, (id) => ({ "write-2": 0, "write-3": 2 })[id] ?? 1)).toEqual([
      "write-2 succeeded, and the database has it 0 times",
      "write-3 succeeded, and the database has it 2 times",
      "write-4 failed, and the database has it 1 times",
    ]);
  });

  it("does not balance when an operation is missing", () => {
    expect(summarizeLoad([], { cutoffMs: 0, intervalMs: INTERVAL, planned: 1 })).toMatchObject({ balanced: false });
  });
});

describe("the numbers of a few samples", () => {
  const upTo = (count: number) => describeSamples(Array.from({ length: count }, (_, index) => count - index));

  it.each([
    [0, { count: 0 }],
    [1, { count: 1, median: 1, max: 1 }],
    [19, { count: 19, median: 10, max: 19 }],
    [20, { count: 20, median: 10, p95: 19, max: 20 }],
    [99, { count: 99, median: 50, p95: 95, max: 99 }],
    [100, { count: 100, median: 50, p95: 95, p99: 99, max: 100 }],
  ])("gives of %i only what they can show", (count, expected) => {
    expect(upTo(count)).toEqual(expected);
  });
});
