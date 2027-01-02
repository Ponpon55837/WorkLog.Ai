import { useQueryCache } from "@pinia/colada";
import { getActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryAnswer, readEnded } from "../../../apps/web/src/stores/query-answer.js";
import { useQuery } from "../../../apps/web/src/composables/useStoreQuery.js";
import { withinTime } from "../../../apps/web/src/utils/within-time.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { nextTask } from "../../helpers/waits.js";

interface Read {
  answer: (value: string) => void;
  fail: (error: Error) => void;
}

let harness: ReturnType<typeof createStoreHarness>;
let reads: Read[];
/** Whether a cancelled read ends at once, as `fetch` does, or answers all the same. */
let heedsCancel: boolean;

function setUp() {
  const query = useQuery<string>({
    key: ["fictional"],
    query: ({ signal }) =>
      new Promise((answer, fail) => {
        reads.push({ answer, fail });
        if (heedsCancel) signal.addEventListener("abort", () => fail(signal.reason as Error));
      }),
  });
  return { query, cache: useQueryCache(getActivePinia()!) };
}

/** Every promise that can settle without a further answer has. */
const quiet = nextTask;

beforeEach(() => {
  harness = createStoreHarness();
  reads = [];
  heedsCancel = true;
});

afterEach(async () => {
  vi.useRealTimers();
  await harness.cleanup();
});

describe.each([true, false])("the answer of a read asked for now (a cancelled read ends at once: %s)", (heeds) => {
  beforeEach(() => void (heedsCancel = heeds));

  it("is that of the last of the reads that took each other's place", async () => {
    const { query, cache } = setUp();
    const ended = vi.fn();
    const answer = queryAnswer(cache, query, ["fictional"]);
    void answer.then(ended);
    await quiet();
    for (let change = 0; change < 3; change += 1) {
      void cache.invalidateQueries({ key: ["fictional"] }, "all");
      reads.at(-2)!.answer("old");
      await quiet();
      expect(ended).not.toHaveBeenCalled();
    }
    reads.at(-1)!.answer("new");
    await expect(answer).resolves.toBe("new");
  });

  it("is that of a read that ended before the one it took the place of", async () => {
    const { query, cache } = setUp();
    const answer = queryAnswer(cache, query, ["fictional"]);
    void cache.invalidateQueries({ key: ["fictional"] }, "all");
    reads.at(-1)!.answer("new");
    await quiet();
    reads.at(-2)!.answer("old");
    await expect(answer).resolves.toBe("new");
  });

  it("is nothing when the read was cancelled and none followed", async () => {
    const { query, cache } = setUp();
    const answer = queryAnswer(cache, query, ["fictional"]);
    cache.cancelQueries();
    reads.at(-1)!.answer("old");
    await expect(answer).resolves.toBeUndefined();
  });

  it("is the failure of the read that took the place of a cancelled one", async () => {
    const { query, cache } = setUp();
    const answer = queryAnswer(cache, query, ["fictional"]);
    void cache.invalidateQueries({ key: ["fictional"] }, "all").catch(() => undefined);
    reads.at(-2)!.answer("old");
    await quiet();
    reads.at(-1)!.fail(new Error("Fictional failure"));
    await expect(answer).rejects.toThrow("Fictional failure");
  });
});

it("says that no read has ended for an entry that nobody reads", async () => {
  await expect(readEnded({ pending: null })).resolves.toBe(false);
});

it("gives up at the time limit and leaves no timer behind", async () => {
  vi.useFakeTimers();
  const late = withinTime(new Promise(() => undefined), 1_000);
  await vi.advanceTimersByTimeAsync(1_000);
  await expect(late).resolves.toBe(false);
  await expect(withinTime(Promise.resolve(true), 1_000)).resolves.toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
