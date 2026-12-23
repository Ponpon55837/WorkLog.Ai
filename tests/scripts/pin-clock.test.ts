// The logical clock of the work bench (packages/storage/bench/lib/work-baseline.mjs): a step charged a constant number of
// reads leaves the instants after it where they were, however often it reads the clock itself.
import { afterEach, describe, expect, it } from "vitest";
import { FIXTURE_NOW, pinClock } from "../../packages/storage/bench/lib/work-baseline.mjs";

const RealDate = Date;
const SLOTS = 70;
const START = RealDate.parse(FIXTURE_NOW);

afterEach(() => {
  globalThis.Date = RealDate;
});

describe("the logical clock, within a constant number of reads", () => {
  it.each([0, 1, SLOTS - 1, SLOTS, SLOTS + 1, 500])("starts what follows %i reads at the same instant", (count) => {
    const clock = pinClock(undefined, { logical: true });
    Date.now();
    const stamped = clock.within(SLOTS, () => Array.from({ length: count }, () => Date.now()));
    const next = Date.now();

    expect(stamped).toEqual(Array.from({ length: count }, (_, read) => START + 1 + Math.min(read, SLOTS - 1)));
    expect(next).toBe(START + 1 + SLOTS);
    expect(Date.now()).toBe(next + 1);
  });

  it("charges the same reads for a step that fails", () => {
    const clock = pinClock(undefined, { logical: true });
    expect(() =>
      clock.within(SLOTS, () => {
        Date.now();
        throw new Error("no database");
      }),
    ).toThrow("no database");
    expect(Date.now()).toBe(START + SLOTS);
  });
});
