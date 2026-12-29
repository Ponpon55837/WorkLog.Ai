// The one forward scan of two texts' issue numbers against the pairwise comparison it stands for, by what it reads.
import { describe, expect, it } from "vitest";
import {
  issueSpansIn,
  mergedIssueSpansIn,
  spansOverlap,
} from "../../packages/storage/src/outstanding-item-relevance.js";
import { randomFrom } from "../helpers/random-text.js";

type Span = readonly [number, number];

const ROUNDS = 20_000;

/** Every pair, as the comparison was made before. */
function pairwise(left: readonly Span[], right: readonly Span[]): boolean {
  return left.some(([first, last]) => right.some(([from, to]) => first <= to && from <= last));
}

/** The answer, and how many spans were read for it. */
function scanned(left: string, right: string) {
  let reads = 0;
  const counting = (spans: readonly Span[]) =>
    new Proxy(spans, {
      get(target, key) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads += 1;
        return Reflect.get(target, key) as unknown;
      },
    });
  const [ours, theirs] = [mergedIssueSpansIn(left), mergedIssueSpansIn(right)];
  const overlap = spansOverlap(counting(ours), counting(theirs));
  return { overlap, reads, spans: ours.length + theirs.length };
}

const listed = (numbers: number[]) => numbers.map((number) => `#${number}`).join(" ");
const everyOther = (count: number, from: number) =>
  listed(Array.from({ length: count }, (_, index) => from + 4 * index));

describe("the issue numbers two texts share", () => {
  it.each([
    ["interleaved and disjoint", everyOther(1_333, 1), everyOther(1_333, 3), false],
    ["one after the other", everyOther(1_333, 1), everyOther(1_333, 100_001), false],
    ["one before the other", everyOther(1_333, 100_001), everyOther(1_333, 1), false],
    ["the last number alone", `${everyOther(1_333, 1)} #9999999`, `#9999999 ${everyOther(1_333, 3)}`, true],
    ["ranges that meet at an end", "#10–#20", "#20–#30", true],
    ["ranges side by side", "#10–#20", "#21–#30", false],
    ["a range inside another, then a later one", "#1–#50 #3–#5 #60", "#51 #60", true],
    ["descending numbers", "#30 #20 #10", "#11 #19 #30", true],
    ["none", "", everyOther(1_333, 1), false],
  ])("are found in one pass: %s", (_, left, right, wanted) => {
    expect(pairwise(issueSpansIn(left), issueSpansIn(right))).toBe(wanted);
    const { overlap, reads, spans } = scanned(left, right);
    expect(overlap).toBe(wanted);
    // Each span is read once to be passed, and once more by the span that stops at it.
    expect(reads).toBeLessThanOrEqual(3 * spans);
  });

  it("are the pairwise answer over random texts", () => {
    const pick = randomFrom(23);
    const reference = (from: number) => {
      const first = 1 + pick(from);
      return pick(3) ? `#${first}` : `#${first}–#${first + pick(55)}`;
    };
    const text = (from: number) => Array.from({ length: pick(12) }, () => reference(from)).join(pick(2) ? " " : "、");
    let shared = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      const widest = 20 + pick(2_000);
      const [left, right] = [text(widest), text(widest)];
      const wanted = pairwise(issueSpansIn(left), issueSpansIn(right));
      shared += Number(wanted);
      const { overlap, reads, spans } = scanned(left, right);
      expect(overlap, JSON.stringify([left, right])).toBe(wanted);
      expect(reads, JSON.stringify([left, right])).toBeLessThanOrEqual(3 * spans);
    }
    expect(shared).toBeGreaterThan(ROUNDS / 5);
    expect(shared).toBeLessThan((ROUNDS * 4) / 5);
  });
});
