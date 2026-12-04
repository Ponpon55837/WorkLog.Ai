// The read-work gates on the numbers of the two regressions they were built against (#659): F3 read the timeline
// sources once per project (executions 49 -> 149 at the scale tiers, 17 -> 441 in read-paths), K2 re-attached a
// per-row trigger to the derived index tables (VM steps about 2x on the first read after 5,000 dirty documents).
import { describe, expect, it } from "vitest";
import { compareToBaseline, toleranceBand, workGrowth } from "../../packages/storage/bench/lib/work-gates.mjs";

describe("scale growth gate", () => {
  it("fails F3: more statements at the larger tier", () => {
    expect(workGrowth({ statements: 49, vmSteps: 100_000 }, { statements: 149, vmSteps: 110_000 })).toMatch(
      /^executions 49 -> 149/,
    );
    expect(workGrowth({ statements: 49 }, { statements: 51 })).toBeUndefined();
  });

  it("fails a read whose VM steps grow with the history, and passes a bounded one", () => {
    expect(workGrowth({ statements: 4, vmSteps: 9_699 }, { statements: 4, vmSteps: 36_159 })).toMatch(/^VM steps/);
    expect(workGrowth({ statements: 4, vmSteps: 9_699 }, { statements: 4, vmSteps: 12_623 })).toBeUndefined();
    // Without VM steps (Node before 26.8) only the statements are compared.
    expect(workGrowth({ statements: 4 }, { statements: 4, vmSteps: 36_159 })).toBeUndefined();
  });
});

describe("work baseline", () => {
  const baseline = {
    "first read after 5,000 dirty documents": { executions: 31, rows: 10, bytes: 100, vmSteps: 3_305_602 },
    "getTimeline (month)": { executions: 17, rows: 464, bytes: 67_726, vmSteps: 126_902 },
  };

  it("fails K2 (VM steps x2 at equal statements) and F3 (executions 17 -> 441) as regressions", () => {
    const { regressions, stale, missing } = compareToBaseline(baseline, {
      "first read after 5,000 dirty documents": { executions: 31, rows: 10, bytes: 100, vmSteps: 6_693_913 },
      "getTimeline (month)": { executions: 441, rows: 464, bytes: 67_726, vmSteps: 126_902 },
    });
    expect(regressions).toEqual([
      expect.stringMatching(/^first read after 5,000 dirty documents: vmSteps 6693913/),
      expect.stringMatching(/^getTimeline \(month\): executions 441/),
    ]);
    expect([...stale, ...missing]).toEqual([]);
  });

  it("fails a value below its band as stale, and skips a pending case", () => {
    const low = toleranceBand("vmSteps", 3_305_602).low - 1;
    expect(
      compareToBaseline(baseline, {
        "first read after 5,000 dirty documents": { executions: 31, rows: 10, bytes: 100, vmSteps: low },
        "getTimeline (month)": { executions: 17, rows: 464, bytes: 67_726, vmSteps: 126_902 },
      }).stale,
    ).toEqual([expect.stringMatching(/^first read after 5,000 dirty documents: vmSteps/)]);
    expect(
      compareToBaseline(
        { "getTimeline (month)": { ...baseline["getTimeline (month)"], pending: "re-record, #659" } },
        { "getTimeline (month)": { executions: 441 } },
      ),
    ).toEqual({ regressions: [], stale: [], missing: [] });
  });

  it("lists a case missing on either side", () => {
    expect(compareToBaseline(baseline, { other: { executions: 1 } }).missing).toHaveLength(3);
  });
});
