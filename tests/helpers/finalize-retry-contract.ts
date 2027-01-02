/*
 * What a finalize sent again under its idempotencyKey must hold, through whichever entry it is sent. For the k-th write
 * step of a finalize, k = 1, 2, ... until one finishes without reaching its k-th step:
 *
 *   the entry refuses the call  =>  the database is as before it, and the same call sent again leaves exactly what one
 *                                   successful call leaves, and answers what that call answers
 *   the entry answers the call  =>  the database holds exactly what one successful call leaves
 *   sent again once stored      =>  nothing is written; the answer says so and holds every field of the first
 *   other content, same key     =>  refused, nothing is written
 */
import { inspect } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { fingerprintConnection, type DatabaseFingerprint } from "./database-fingerprint.js";
import { RetryBase, SHAPES, type Shape } from "./finalize-retry-world.js";
import { holdClock } from "./held-clock.js";
import { atFixedTime, expectCaughtUpProjections, factsOf, sweepSteps } from "./retry-facts.js";
import { FAULTS, watchWrites, type Fault } from "./write-faults.js";

export type Reply = { answer: Record<string, unknown> } | { refused: unknown };

/** One way to send a finalize, over a store opened on a database file. */
export interface Entry {
  readonly store: WorkIntelligenceStore;
  send(input: FinalizeSessionInput): Promise<Reply>;
  close(): Promise<void>;
}
export type OpenEntry = (databasePath: string) => Promise<Entry>;

const FIRST = Date.UTC(2031, 0, 1);
const AGAIN = FIRST + 60_000;
/** What only the call that wrote can say; everything else of its answer comes back when it is sent again. */
const SAID_ONCE = new Set(["startedAtSource"]);

const sendAt = (entry: Entry, time: number, input: FinalizeSessionInput): Promise<Reply> =>
  atFixedTime(time, () => entry.send(input));

function answered(reply: Reply): Record<string, unknown> {
  if ("refused" in reply) throw new Error(`Expected an answer, got a refusal: ${inspect(reply.refused)}`);
  return reply.answer;
}

function withoutSaidOnce(answer: Record<string, unknown>): Record<string, unknown> {
  const kept = (value: object) => Object.fromEntries(Object.entries(value).filter(([key]) => !SAID_ONCE.has(key)));
  return { ...kept(answer), session: kept(answer.session as object) };
}

/** The same request sent once more to a store that holds it. */
async function expectReplay(entry: Entry, input: FinalizeSessionInput, first: Record<string, unknown>): Promise<void> {
  const before = factsOf(entry.store);
  const answer = answered(await sendAt(entry, AGAIN + 60_000, input));
  expect(answer).toEqual({ ...withoutSaidOnce(first), duplicate: true });
  expect(factsOf(entry.store)).toEqual(before);
}

interface Success {
  answer: Record<string, unknown>;
  facts: DatabaseFingerprint;
  factsButQueue: DatabaseFingerprint;
  steps: readonly string[];
}

export function describeFinalizeRetries(name: string, open: OpenEntry): void {
  let base: RetryBase;
  const entries: Array<{ entry: Entry; path: string }> = [];

  const openCopy = async (): Promise<Entry> => {
    const path = base.copy();
    const entry = await open(path);
    entries.push({ entry, path });
    return entry;
  };
  const closeCopies = async (): Promise<void> => {
    for (const { entry, path } of entries.splice(0)) {
      await entry.close();
      base.discard(path);
    }
  };

  /** What one call, sent at `time` to a fresh copy, leaves and answers. */
  const succeed = async (shape: Shape, time: number): Promise<Success> => {
    const entry = await openCopy();
    const watched = watchWrites(entry.store.databaseHandle);
    const answer = answered(await sendAt(entry, time, base.requests[shape]));
    expect(answer).toMatchObject({ outcome: "finalized", duplicate: false });
    expect(watched.uncounted()).toBe(0);
    return {
      answer,
      facts: factsOf(entry.store),
      factsButQueue: factsOf(entry.store, { queue: false }),
      steps: watched.steps,
    };
  };

  /** One fresh copy whose `step`-th write fails; false when the call had no such step. */
  const failAt = async (step: number, shape: Shape, fault: Fault, once: Record<"first" | "again", Success>) => {
    const entry = await openCopy();
    const { store } = entry;
    const input = base.requests[shape];
    const before = fingerprintConnection(store.databaseHandle);
    const watched = watchWrites(store.databaseHandle, step, fault);
    const reply = await sendAt(entry, FIRST, input);
    if (!watched.fired) return false;

    if ("refused" in reply) {
      expect(fingerprintConnection(store.databaseHandle)).toEqual(before);
      expect(answered(await sendAt(entry, AGAIN, input))).toEqual(once.again.answer);
      expect(factsOf(store)).toEqual(once.again.facts);
    } else {
      expect(factsOf(store, { queue: false })).toEqual(once.first.factsButQueue);
    }
    expectCaughtUpProjections(store);
    await expectReplay(entry, input, "refused" in reply ? once.again.answer : once.first.answer);
    return true;
  };

  beforeAll(() => {
    base = new RetryBase();
  });
  afterAll(() => base.remove());
  beforeEach(() => {
    holdClock();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await closeCopies();
  });

  describe(`a finalize through ${name}`, () => {
    describe.each(SHAPES)("%s", (shape) => {
      it.each(FAULTS)(
        "leaves nothing or everything when any write step fails (%s)",
        { timeout: 120_000 },
        async (fault) => {
          const once = { first: await succeed(shape, FIRST), again: await succeed(shape, AGAIN) };
          const failed = await sweepSteps(async (step) => {
            const reached = await failAt(step, shape, fault, once);
            await closeCopies();
            return reached;
          });
          expect(failed).toBe(once.first.steps.length);
        },
      );

      it("writes nothing for the same request, and answers what the lost reply said", async () => {
        const entry = await openCopy();
        const first = answered(await sendAt(entry, FIRST, base.requests[shape]));
        await expectReplay(entry, base.requests[shape], first);
        expectCaughtUpProjections(entry.store);
      });

      it("refuses other content under the same key, and writes nothing", async () => {
        const entry = await openCopy();
        answered(await sendAt(entry, FIRST, base.requests[shape]));
        const before = factsOf(entry.store);
        const other = { ...base.requests[shape], summary: "Other fictional work." };
        expect(answered(await sendAt(entry, AGAIN, other))).toMatchObject({ outcome: "idempotency_conflict" });
        expect(factsOf(entry.store)).toEqual(before);
      });
    });
  });
}
