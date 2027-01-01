// The read-work gates on the numbers of the two regressions they were built against (#659): F3 read the timeline
// sources once per project (executions 49 -> 149 at the scale tiers, 17 -> 441 in read-paths), K2 re-attached a
// per-row trigger to the derived index tables (VM steps about 2x on the first read after 5,000 dirty documents).
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import {
  checkAgainstLedger,
  coldDifferences,
  describeWork,
  fixtureRoot,
  measureCaseWork,
  measureWork,
} from "../../packages/storage/bench/lib/work-baseline.mjs";
import { conflictKey } from "../../packages/storage/bench/lib/ledger.mjs";
import {
  clearAppliesToCaches,
  compileAppliesTo,
  createAppliesToBudget,
  setAppliesToBudgetProbe,
} from "../../packages/storage/src/applies-to-match.js";
import { withProcessReadProbe } from "../../packages/storage/src/query/read-probe.js";
import {
  CURRENT_PHASE,
  LAST_PHASE,
  compareToLedger,
  engineProblem,
  finalizeWorkGrowth,
  fold,
  knownCeilingProblems,
  liveViolations,
  phaseEnded,
  phaseProblem,
  toleranceBand,
  toleranceOf,
  LEDGER_FILES,
  MEASURED_WITH,
  recordCeilingMoves,
  updateLedger,
  workGrowth,
  type Ledger,
} from "../../packages/storage/bench/lib/work-gates.mjs";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const clock = { version: "1.7.28" };

describe("finalize work gate", () => {
  // The numbers of the finalize transaction before migration 63 (S 10,851 VM steps, M 33,381: a scan of
  // outstanding_item_events for the Session's own transitions) and after it (3,307 at both).
  it("fails a finalize whose VM steps grow with the tier, and one that writes another number of rows", () => {
    expect(finalizeWorkGrowth({ rows: 29, vmSteps: 10_851 }, { rows: 29, vmSteps: 33_381 }, "M")).toBe(
      "VM steps 10851 at S, 33381 at M",
    );
    expect(finalizeWorkGrowth({ rows: 29, vmSteps: 3_307 }, { rows: 30, vmSteps: 3_307 }, "L")).toBe(
      "rows 29 at S, 30 at L",
    );
  });

  it("allows no step of growth, the depth of a B-tree being no step, and compares rows alone without VM steps", () => {
    expect(finalizeWorkGrowth({ rows: 29, vmSteps: 3_307 }, { rows: 29, vmSteps: 3_307 }, "L")).toBeUndefined();
    expect(finalizeWorkGrowth({ rows: 29, vmSteps: 3_307 }, { rows: 29, vmSteps: 3_308 }, "L")).toMatch(/^VM steps/);
    expect(finalizeWorkGrowth({ rows: 29 }, { rows: 29 }, "L")).toBeUndefined();
  });
});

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

// The real ledger's tolerance, so the bands below are the ones the gates hold.
const realLedger = JSON.parse(
  readFileSync(new URL("../../packages/storage/bench/work-baseline.json", import.meta.url), "utf8"),
) as Ledger;
const tolerance = toleranceOf(realLedger);
const issue = "#659";
const event = (to: Record<string, unknown>, reason = "reads every kind now", extra = {}) => ({
  to,
  issue,
  reason,
  ...extra,
});
/** A work baseline holding `cases` (each a log of events) and the real tolerance. */
const ledgerOf = (cases: Record<string, unknown[]>) =>
  ({
    "(tolerance)": realLedger["(tolerance)"],
    "(measuredWith)": [event({ node: process.version, sqlite: process.versions.sqlite! })],
    "(fixture)": [event({ fixture: "0".repeat(32), sessions: 5000 })],
    ...cases,
  }) as Ledger;
/** The engine of a run in these tests: the Node that runs them, which `ledgerOf` also records as its `(measuredWith)`. */
const engine = { node: process.version, sqlite: process.versions.sqlite! };
/**
 * The engine of a run against the real ledger is the one the real ledger was measured with: engine = B((measuredWith)).
 * Taking `process.version` there would pass only on the one Node the ledger names (RT7-M1, CI run on Node 26.13.1 and
 * 24.22.3); `engine` above is for ledgers built by `ledgerOf`, whose `(measuredWith)` is the running Node.
 */
const ledgerEngine = fold(MEASURED_WITH, realLedger[MEASURED_WITH]).values as { node: string; sqlite: string };

describe("work ledger (R1, both directions)", () => {
  const ledger = ledgerOf({
    "first read after 5,000 dirty documents": [event({ executions: 31, rows: 10, bytes: 100, vmSteps: 3_305_602 })],
    "getTimeline (month)": [event({ executions: 17, rows: 464, bytes: 67_726, vmSteps: 126_902 })],
  });

  it("fails K2 (VM steps x2 at equal statements) and F3 (executions 17 -> 441) as regressions", () => {
    const { regressions, stale, missing } = compareToLedger(
      ledger,
      {
        "first read after 5,000 dirty documents": { executions: 31, rows: 10, bytes: 100, vmSteps: 6_693_913 },
        "getTimeline (month)": { executions: 441, rows: 464, bytes: 67_726, vmSteps: 126_902 },
      },
      clock,
    );
    expect(regressions).toEqual([
      expect.stringMatching(/^first read after 5,000 dirty documents: vmSteps 6693913/),
      expect.stringMatching(/^getTimeline \(month\): executions 441/),
    ]);
    expect([...stale, ...missing]).toEqual([]);
  });

  it("fails one extra full scan of 5,000 Sessions inside an existing statement of the heaviest case", () => {
    // 15,511 VM steps: the cheapest such scan the red team measured (F4); the band is capped at 5,000 + 50.
    expect(toleranceBand("vmSteps", 3_305_602, tolerance).high).toBe(3_305_602 + 5_050);
    const { regressions } = compareToLedger(
      ledger,
      {
        "first read after 5,000 dirty documents": { executions: 31, rows: 10, bytes: 100, vmSteps: 3_305_602 + 15_511 },
        "getTimeline (month)": { executions: 17, rows: 464, bytes: 67_726, vmSteps: 126_902 },
      },
      clock,
    );
    expect(regressions).toEqual([expect.stringMatching(/^first read after 5,000 dirty documents: vmSteps/)]);
    expect(toleranceBand("vmSteps", 10_000, tolerance).high).toBe(10_250);
  });

  it("fails a value below its band as stale, and lets a pending case be stale, never above its band", () => {
    const low = toleranceBand("vmSteps", 3_305_602, tolerance).low - 1;
    expect(
      compareToLedger(
        ledger,
        {
          "first read after 5,000 dirty documents": { executions: 31, rows: 10, bytes: 100, vmSteps: low },
          "getTimeline (month)": { executions: 17, rows: 464, bytes: 67_726, vmSteps: 126_902 },
        },
        clock,
      ).stale,
    ).toEqual([expect.stringMatching(/^first read after 5,000 dirty documents: vmSteps/)]);
    const marked = ledgerOf({
      "getTimeline (month)": [
        event({ executions: 17, rows: 464, bytes: 67_726, vmSteps: 126_902 }, "re-record with the timeline stream", {
          pending: { until: "1.8.0" },
        }),
      ],
    });
    const lower = { "getTimeline (month)": { executions: 9, rows: 300, bytes: 40_000, vmSteps: 90_000 } };
    expect(compareToLedger(marked, lower, clock)).toEqual({ regressions: [], stale: [], missing: [] });
    // Red team round 2 (M2): a pending mark switched the case off, so plant B's 3.4x VM steps passed.
    const planted = { "getTimeline (month)": { executions: 17, rows: 464, bytes: 67_726, vmSteps: 126_902 * 3.4 } };
    expect(compareToLedger(marked, planted, clock).regressions).toEqual([
      expect.stringMatching(/^getTimeline \(month\): vmSteps/),
    ]);
    expect(compareToLedger(marked, lower, { ...clock, version: "1.8.0" }).missing).toEqual([
      expect.stringContaining("pending ended at 1.8.0"),
    ]);
  });

  it("fails a measure on one side only, and a case missing on either side", () => {
    const one = { executions: 17, rows: 464, bytes: 67_726 };
    const withSteps = { ...one, vmSteps: 126_902 };
    expect(compareToLedger(ledgerOf({ c: [event(one)] }), { c: withSteps }, clock).missing).toEqual([
      "c: vmSteps measured but not in the ledger",
    ]);
    expect(compareToLedger(ledgerOf({ c: [event(withSteps)] }), { c: one }, clock).missing).toEqual([
      "c: vmSteps in the ledger but not measured",
    ]);
    expect(compareToLedger(ledger, { other: { executions: 1 } }, clock).missing).toHaveLength(3);
    expect(compareToLedger(ledger, { "getTimeline (month)": withSteps }, clock, "getTimeline (month)").missing).toEqual(
      [],
    );
  });

  it("holds `result` to equality, so the same work with another answer is a change, not an improvement", () => {
    const hashed = ledgerOf({ c: [event({ executions: 5, result: "a".repeat(32) })] });
    expect(compareToLedger(hashed, { c: { executions: 5, result: "a".repeat(32) } }, clock).regressions).toEqual([]);
    expect(compareToLedger(hashed, { c: { executions: 5, result: "b".repeat(32) } }, clock).regressions).toEqual([
      expect.stringMatching(/^c: result b+ against the ledger a+ \(the answer changed\)/),
    ]);
  });

  it("reads B after the last tombstone only, and fails a retired case that is measured", () => {
    const revived = ledgerOf({
      c: [event({ rows: 40, vmSteps: 100 }), { retired: true, issue, reason: "gone" }, event({ rows: 7 }, "back")],
    });
    // vmSteps of the first life is not B of the second.
    expect(compareToLedger(revived, { c: { rows: 7, vmSteps: 100 } }, clock).missing).toEqual([
      "c: vmSteps measured but not in the ledger",
    ]);
    const retired = ledgerOf({ c: [event({ rows: 40 }), { retired: true, issue, reason: "gone" }] });
    expect(compareToLedger(retired, { c: { rows: 40 } }, clock).missing).toEqual([
      expect.stringContaining("c: retired in the ledger but measured"),
    ]);
    expect(compareToLedger(retired, {}, clock).missing).toEqual([]);
  });

  it("holds the run to the Node and the data the ledger holds", () => {
    expect(engineProblem(ledgerOf({}), engine)).toBeUndefined();
    expect(engineProblem(ledgerOf({}), { node: "v0.0.0", sqlite: engine.sqlite })).toMatch(/measured with Node/);
  });
});

describe("work ledger update", () => {
  const search = { executions: 10, rows: 40, bytes: 900, vmSteps: 100_000, changes: 0, appliesToUnits: 0 };
  const recorded = ledgerOf({
    search: [event(search)],
    recall: [event({ executions: 5, rows: 5, bytes: 50, vmSteps: 1_000, changes: 0, appliesToUnits: 0 })],
  });
  const update = (measured: Record<string, object>, options: object = {}) =>
    updateLedger(recorded, measured, { clock, engine, ...options });
  const logOf = (result: { ledger?: Ledger }, name: string) => result.ledger?.[name];

  it("does not write a move inside the band either way, so steps inside it cannot add up to a drift", () => {
    for (const factor of [1.02, 0.98]) {
      let current = recorded;
      for (let step = 0; step < 40; step += 1) {
        const was = fold("search", current.search).values.vmSteps as number;
        const vmSteps = Math.floor(was * factor) + Math.sign(factor - 1) * 40;
        const result = updateLedger(current, { search: { ...search, vmSteps } }, { clock, engine });
        expect(result.refusals).toEqual([]);
        current = result.ledger as Ledger;
      }
      expect(fold("search", current.search).values.vmSteps).toBe(100_000);
      expect(current.search).toHaveLength(1);
    }
  });

  it("appends a move beyond the band only with a reason and an issue, listing the measures that moved", () => {
    const moved = { search: { ...search, vmSteps: 200_000 } };
    expect(update(moved).refusals).toEqual([expect.stringContaining("vmSteps left the band")]);
    const written = update(moved, { reason: "reads every kind", issue });
    expect(logOf(written, "search")).toEqual([event(search), event({ vmSteps: 200_000 }, "reads every kind")]);
    // A move the other way is an event as well, and the earlier events stay.
    const lowered = updateLedger(
      written.ledger as Ledger,
      { search: { ...search, vmSteps: 90_000 } },
      { clock, engine, reason: "reads one kind again", issue },
    );
    expect(lowered.ledger?.search).toEqual([
      event(search),
      event({ vmSteps: 200_000 }, "reads every kind"),
      event({ vmSteps: 90_000 }, "reads one kind again"),
    ]);
  });

  // #699 card 3c: a lower count is a change like a higher one. One result fewer (rows 40 -> 39) once passed in silence.
  it("needs a reason for a lowering of an exact count too", () => {
    const fewer = { search: { ...search, rows: 39 } };
    const refused = update(fewer);
    expect(refused.refusals).toEqual(["search: rows left the band; pass --reason and --issue=#n"]);
    expect(refused.ledger).toBeUndefined();
    expect(logOf(update(fewer, { reason: "one project row read no more", issue: "#699" }), "search")?.at(-1)).toEqual({
      to: { rows: 39 },
      issue: "#699",
      reason: "one project row read no more",
    });
  });

  it("appends a new case's first event with every measure, a changed answer, and a retirement", () => {
    expect(update({ search, fresh: { executions: 1, rows: 2 } }).refusals).toEqual([
      "fresh: executions, rows are new; pass --reason and --issue=#n",
    ]);
    const options = { reason: "new read", issue };
    expect(logOf(update({ search, fresh: { executions: 1, rows: 2 } }, options), "fresh")).toEqual([
      event({ executions: 1, rows: 2 }, "new read"),
    ]);
    const hashed = updateLedger(
      ledgerOf({ c: [event({ rows: 1, result: "a".repeat(32) })] }),
      { c: { rows: 1, result: "b".repeat(32) } },
      { clock, engine, ...options },
    );
    expect(hashed.ledger?.c?.at(-1)).toEqual(event({ result: "b".repeat(32) }, "new read"));
    expect(update({ search }, { retire: ["recall"] }).refusals).toEqual([
      expect.stringContaining('--retire "recall" needs --reason'),
    ]);
    const retired = update({ search }, { retire: ["recall"], ...options });
    expect(logOf(retired, "recall")?.at(-1)).toEqual({ retired: true, issue, reason: "new read" });
    const recall = { executions: 5, rows: 5, bytes: 50, vmSteps: 1_000, changes: 0, appliesToUnits: 0 };
    expect(update({ search, recall }, { retire: ["recall"], ...options }).refusals).toEqual([
      '--retire "recall": still measured',
    ]);
  });

  it("keeps a case the run did not measure, and refuses to drop a recorded measure the run did not take", () => {
    expect(logOf(update({ search }), "recall")).toEqual(recorded.recall);
    const { vmSteps: _vmSteps, ...withoutSteps } = search;
    expect(update({ search: withoutSteps }).refusals).toEqual(["search: vmSteps is recorded but was not measured"]);
  });

  it("appends a move of the Node, SQLite or seeded data to its own sequence, with a reason", () => {
    const other = { node: "v0.0.0", sqlite: "0.0.0" };
    expect(update({ search }, { engine: other }).refusals).toEqual([
      expect.stringContaining("the Node and SQLite moved"),
    ]);
    expect(logOf(update({ search }, { engine: other, reason: "new Node", issue }), "(measuredWith)")?.at(-1)).toEqual(
      event(other, "new Node"),
    );
    const fixture = { fixture: "1".repeat(32), sessions: 5000 };
    expect(logOf(update({ search }, { fixture, reason: "other seed", issue }), "(fixture)")?.at(-1)).toEqual(
      event(fixture, "other seed"),
    );
  });
});

describe("known scale violations", () => {
  const ceiling = (to: Record<string, number>) => [event(to)];
  const entry = {
    gate: "growth",
    excuse: [event({ phase: 3 }, "listed")],
    at: { L: ceiling({ executions: 40, vmSteps: 2_000_000 }) },
  };
  const work = (vmSteps: number, statements = 40) => ({ statements, vmSteps, rows: 900 });
  const problems = (now: object, tier = "L", known: object = entry) =>
    knownCeilingProblems("hotspots (all time)", known as never, tier, now, tolerance);

  it("still bounds a listed case: twice its recorded work, or one more statement, fails", () => {
    expect(problems(work(2_004_000))).toEqual([]);
    expect(problems(work(4_000_000))).toEqual([
      expect.stringContaining("grew past its recorded ceiling at L: vmSteps 4000000"),
    ]);
    // One extra full scan of 5,000 Sessions (15,511 VM steps) is outside the capped band too.
    expect(problems(work(2_015_511))).toHaveLength(1);
    expect(problems(work(2_000_000, 41))).toHaveLength(1);
  });

  it("holds the other side too: a case that fell below its ceiling has a stale record", () => {
    expect(problems(work(1_000_000))).toEqual([
      expect.stringContaining("is below its recorded ceiling at L: vmSteps 1000000"),
    ]);
    // The ceiling the red team's case needed: 117,373 recorded, 60,000 measured, 117,000 later.
    const high = { ...entry, at: { L: ceiling({ executions: 3, vmSteps: 117_373 }) } };
    expect(problems(work(60_000, 3), "L", high)).toHaveLength(1);
    expect(problems(work(117_000, 3), "L", high)).toEqual([]);
  });

  it("fails a listed case without a recorded ceiling at the tier, and ignores the measures of the other gate", () => {
    expect(problems(work(1), "M")).toEqual([expect.stringContaining("has no recorded ceiling at M")]);
    expect(problems(work(9_000_000, 99), "L", { ...entry, gate: "rows", at: { L: ceiling({ rows: 900 }) } })).toEqual(
      [],
    );
  });

  it("reads B after the last tombstone, and a retired entry no longer excuses its gate", () => {
    const retired = {
      ...entry,
      at: {
        L: [...ceiling({ executions: 40, vmSteps: 2_000_000 }), { retired: true as const, issue, reason: "fixed" }],
      },
    };
    expect(problems(work(2_000_000), "L", retired)).toEqual([expect.stringContaining("has no recorded ceiling at L")]);
    expect(liveViolations({ a: [retired], b: [entry] })).toEqual({ b: [entry] });
  });

  it("fails an entry whose phase has ended", () => {
    expect(phaseEnded(CURRENT_PHASE)).toBeUndefined();
    expect(phaseEnded(CURRENT_PHASE - 1)).toMatch(/has ended/);
    expect(phaseEnded(undefined)).toMatch(/no phase/);
  });

  it("bounds a phase by the last phase: phase <= LAST_PHASE, or an entry would never end (I-L2)", () => {
    expect(CURRENT_PHASE).toBeLessThanOrEqual(LAST_PHASE);
    expect(phaseProblem(LAST_PHASE)).toBeUndefined();
    expect(phaseProblem(LAST_PHASE + 1)).toMatch(/beyond the last phase/);
    expect(phaseProblem(99)).toMatch(/would never end/);
    expect(phaseEnded(99)).toMatch(/beyond the last phase/);
    expect(phaseProblem(2.5)).toMatch(/no phase/);
  });
});

describe("work mode", () => {
  it("measures a selected case exactly as the full run does, whatever the cases before it wrote (red team M3)", async () => {
    // A writer before the reader changes what the reader sees, as the finalize cases change later reads in read-paths.
    const run = async (only?: string) => {
      let sessions = 0;
      const cases = { finalize: () => (sessions += 1), getContext: () => sessions };
      return measureWork({ cases, only, measure: async (name, caseRun) => ({ rows: Number(caseRun()) }) });
    };
    const full = await run();
    const selected = await run("getContext");
    expect(full.measured.getContext).toEqual({ rows: 1 });
    expect(selected.measured).toEqual({ getContext: full.measured.getContext });
  });

  it("counts the same appliesTo units for a case whatever the process compiled before it (#678 round 2)", async () => {
    // 600 distinct globs, more than the bounded compile cache keeps: like the attention case, every run evicts, so
    // the units of a run follow the cache state it starts from (one extra miss was +272 on CI).
    const run = () => {
      const budget = createAppliesToBudget();
      for (let index = 0; index < 600; index += 1)
        compileAppliesTo(`src/area-${index}/*.ts`, budget)(`src/area-${index}/file.ts`, budget);
    };
    const measure = async (earlier: number) => {
      for (let index = 0; index < earlier; index += 1) compileAppliesTo(`src/earlier-${index}/*.ts`);
      for (let index = 0; index < earlier; index += 7) compileAppliesTo(`src/area-${index}/*.ts`);
      return (
        await measureCaseWork({
          run,
          probe: withProcessReadProbe,
          setAppliesToBudgetProbe,
          clearAppliesToCaches,
          advance: () => undefined,
        })
      ).appliesToUnits;
    };
    const units = [];
    for (const earlier of [0, 100, 511, 900]) units.push(await measure(earlier));
    expect(new Set(units).size).toBe(1);
    expect(units[0]).toBeGreaterThan(0);
  });

  it("counts FTS5 segments, so a merge policy that writes less and reads more is a regression (red team M5)", async () => {
    const sync = (automerge: boolean) => {
      const db = new DatabaseSync(":memory:");
      db.prepare("CREATE VIRTUAL TABLE search_fts USING fts5(body)").run();
      if (!automerge) db.prepare("INSERT INTO search_fts (search_fts, rank) VALUES ('automerge', 0)").run();
      let seed = 7;
      const word = () => `w${((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 5000).toString()}`;
      return {
        db,
        run: () => {
          const insert = db.prepare("INSERT INTO search_fts (body) VALUES (?)");
          for (let index = 0; index < 600; index += 1) {
            db.prepare("BEGIN").run();
            insert.run(Array.from({ length: 20 }, word).join(" "));
            db.prepare("COMMIT").run();
          }
        },
      };
    };
    const measure = async (automerge: boolean) => {
      const { db, run } = sync(automerge);
      try {
        return await measureCaseWork({
          run,
          probe: withProcessReadProbe,
          setAppliesToBudgetProbe: () => undefined,
          clearAppliesToCaches: () => undefined,
          advance: () => undefined,
        });
      } finally {
        db.close();
      }
    };
    const merged = await measure(true);
    const unmerged = await measure(false);
    expect(unmerged.ftsSegments).toBeGreaterThan(merged.ftsSegments!);
    // Fewer merges write fewer rows: on `changes` alone the planted policy reads as an improvement.
    expect(unmerged.changes).toBeLessThan(merged.changes!);
    const { regressions } = compareToLedger(ledgerOf({ sync: [event({ ...merged })] }), { sync: unmerged }, clock);
    expect(regressions).toEqual([expect.stringMatching(/^sync: ftsSegments/)]);
  });
});

// #680: a case that writes also records what it did while it held the write lock; the bands are those of the counts
// those measures partition, so the ledger's (tolerance) sequence holds no new value.
describe("work ledger write-lock measures", () => {
  const measured = (run: () => void) =>
    measureCaseWork({
      run,
      probe: withProcessReadProbe,
      setAppliesToBudgetProbe: () => undefined,
      clearAppliesToCaches: () => undefined,
      advance: () => undefined,
    });

  it("records the three measures for a case that writes in a transaction, and none for a read", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY)");
      const read = () => db.prepare("SELECT id FROM t").all();
      const writing = await measured(() => {
        read();
        db.exec("BEGIN IMMEDIATE");
        read();
        read();
        db.exec("COMMIT");
      });
      expect(writing).toMatchObject({ executions: 3, lockTransactions: 1, lockExecutions: 2 });
      if (writing.vmSteps !== undefined) expect(writing.lockVmSteps).toBeGreaterThan(0);
      const reading = await measured(() => void read());
      expect(Object.keys(reading).filter((key) => key.startsWith("lock"))).toEqual([]);
    } finally {
      db.close();
    }
  });

  // #680: a new instance reads its connection's identity once, and may do so under the lock; `--verify-cold` takes that
  // one-time work out of the lock measures as it does out of the totals.
  it("takes the identity statement's share out of the lock measures too", async () => {
    const identitySql = "SELECT 1 AS identity";
    const db = new DatabaseSync(":memory:");
    try {
      const side = async (reads: number) => ({
        ...(await measureCaseWork({
          run: () => {
            db.exec("BEGIN IMMEDIATE");
            db.prepare("SELECT 2").get();
            for (let index = 0; index < reads; index += 1) db.prepare(identitySql).get();
            db.exec("COMMIT");
          },
          probe: withProcessReadProbe,
          setAppliesToBudgetProbe: () => undefined,
          clearAppliesToCaches: () => undefined,
          advance: () => undefined,
          identitySql,
        })),
        connections: reads,
      });
      const renewed = await side(1);
      expect(renewed.identity).toMatchObject({ executions: 1, lockExecutions: 1 });
      expect(coldDifferences("write", { advanced: await side(0), renewed }, tolerance)).toEqual([]);
    } finally {
      db.close();
    }
  });

  const locked = { executions: 21, vmSteps: 100_000, lockTransactions: 1, lockExecutions: 11, lockVmSteps: 100_000 };
  const ledger = () => ledgerOf({ write: [event(locked)] });

  it("holds the lock counts exactly and gives the lock's VM steps the band of the VM steps", () => {
    expect(toleranceBand("lockTransactions", 1, tolerance)).toEqual({ low: 1, high: 1 });
    expect(toleranceBand("lockExecutions", 11, tolerance)).toEqual({ low: 11, high: 11 });
    expect(toleranceBand("lockVmSteps", 100_000, tolerance)).toEqual(toleranceBand("vmSteps", 100_000, tolerance));
    const moved = { ...locked, lockTransactions: 2, lockExecutions: 12, lockVmSteps: 102_051 };
    expect(compareToLedger(ledger(), { write: moved }, clock).regressions).toEqual([
      expect.stringMatching(/^write: lockTransactions 2/),
      expect.stringMatching(/^write: lockExecutions 12/),
      expect.stringMatching(/^write: lockVmSteps 102051/),
    ]);
    expect(compareToLedger(ledger(), { write: { ...locked, lockVmSteps: 102_050 } }, clock).regressions).toEqual([]);
  });

  it("fails a lock measure on one side only", () => {
    const { lockTransactions, lockExecutions, lockVmSteps, ...unlocked } = locked;
    expect([lockTransactions, lockExecutions, lockVmSteps]).not.toContain(undefined);
    expect(compareToLedger(ledger(), { write: unlocked }, clock).missing).toHaveLength(3);
    expect(compareToLedger(ledgerOf({ write: [event(unlocked)] }), { write: locked }, clock).missing).toHaveLength(3);
  });

  it("lets a run on another engine record the lock's VM steps, but not its counts", () => {
    const other = { node: "v0.0.0", sqlite: "0.0.0" };
    const update = (values: object) =>
      updateLedger(ledger(), { write: values }, { clock, engine: other, reason: "engine", issue });
    expect(update({ ...locked, lockVmSteps: 200_000 }).refusals).toEqual([]);
    expect(update({ ...locked, lockExecutions: 12 }).refusals).toEqual([
      expect.stringContaining("lockExecutions moved in a run on another Node or SQLite"),
    ]);
  });
});

// The benches' project root has one length whatever TMPDIR is (red team gates round 3, L4; round 4, L5): a longer
// temporary directory moved the measured bytes of every row that carries a project path.
describe("fixture root", () => {
  // os.tmpdir() reads TMPDIR, and TEMP and TMP on Windows.
  function under(directory: string, run: () => void) {
    const names = ["TMPDIR", "TEMP", "TMP"] as const;
    const saved = names.map((name) => process.env[name]);
    for (const name of names) process.env[name] = directory;
    try {
      run();
    } finally {
      names.forEach((name, index) => {
        if (saved[index] === undefined) delete process.env[name];
        else process.env[name] = saved[index];
      });
    }
  }

  it("is 128 ASCII characters under a short and a long TMPDIR, unchanged by the store's normalization", () => {
    const outer = makeTemporaryDirectory("wi-root-");
    // Longer than the short one but short enough for macOS's /var/folders/…/T/ to leave room under 128 characters.
    const long = join(outer, "a-longer-temporary", "dir");
    mkdirSync(long, { recursive: true });
    try {
      const roots: string[] = [];
      for (const directory of [outer, long, join(long, "/")])
        under(directory, () => {
          const { directory: created, root } = fixtureRoot("wi-test-");
          roots.push(root);
          expect(existsSync(root)).toBe(true);
          rmSync(created, { recursive: true, force: true });
        });
      for (const root of roots) {
        expect(root).toHaveLength(128);
        expect(Buffer.byteLength(root, "utf8")).toBe(128);
        expect(join(root)).toBe(root);
      }
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });

  it("refuses a TMPDIR that leaves no room, is not ASCII or needs escaping in JSON", () => {
    const outer = makeTemporaryDirectory("wi-root-");
    const accented = join(outer, "tëmp");
    mkdirSync(accented);
    try {
      const tooLong = join(outer, "x".repeat(130));
      mkdirSync(tooLong);
      under(tooLong, () =>
        expect(() => fixtureRoot("wi-test-")).toThrow(
          process.platform === "win32" ? /set TEMP \(and TMP\)/ : /set TMPDIR/,
        ),
      );
      under(accented, () => expect(() => fixtureRoot("wi-test-")).toThrow(/ASCII/));
      // A quote or a backslash is escaped in JSON, so its serialized length would differ.
      // Windows cannot name a directory with a quote, and a backslash is its separator, so these run elsewhere.
      if (process.platform !== "win32")
        for (const name of ['te"mp', "te\\mp"]) {
          mkdirSync(join(outer, name));
          under(join(outer, name), () => expect(() => fixtureRoot("wi-test-")).toThrow(/no quote, backslash/));
        }
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });
});

describe("the conflicts R2b finds, as the writer takes them (I-M2 of the ledger card, adv-ledger3 1.6)", () => {
  const search = { executions: 10, rows: 40, bytes: 900, vmSteps: 100_000, changes: 0, appliesToUnits: 0 };
  const recorded = ledgerOf({ search: [event(search)] });
  const options = { clock, engine, reason: "merged: measured again", issue };

  it("appends an event for a measure inside its band when the history leaves its value undecided, and only that one", () => {
    expect(updateLedger(recorded, { search }, options).ledger?.search).toHaveLength(1);
    const conflicts = new Set([conflictKey("search", "vmSteps")]);
    const written = updateLedger(recorded, { search }, { ...options, conflicts });
    expect(written.ledger?.search?.at(-1)).toEqual(event({ vmSteps: 100_000 }, "merged: measured again"));
    // Without a reason the event is refused, as any other.
    expect(updateLedger(recorded, { search }, { clock, engine, conflicts }).refusals).toEqual([
      "search: vmSteps left the band; pass --reason and --issue=#n",
    ]);
    // The engine's sequence is one too.
    const meta = new Set([conflictKey("(measuredWith)", "node")]);
    expect(updateLedger(recorded, { search }, { ...options, conflicts: meta }).ledger?.["(measuredWith)"]).toHaveLength(
      2,
    );
  });

  it("appends a known violation's ceiling again for the tier whose value is undecided", () => {
    const known = {
      hotspot: [
        { gate: "growth", excuse: [event({ phase: 3 })], at: { L: [event({ executions: 4, vmSteps: 9_000 }, "r")] } },
      ],
    };
    const tiers = () => ({ L: { statements: 4, vmSteps: 9_000 } });
    expect(recordCeilingMoves(known, tiers, { reason: "x", issue }).knownViolations.hotspot?.[0]?.at?.L).toHaveLength(
      1,
    );
    const conflicts = new Set([conflictKey("hotspot (growth) at L", "vmSteps")]);
    const written = recordCeilingMoves(known, tiers, { reason: "decided", issue, conflicts });
    expect(written.knownViolations.hotspot?.[0]?.at?.L?.at(-1)).toEqual(event({ vmSteps: 9_000 }, "decided"));
  });

  it("a tier of a known violation that ends in a tombstone against an undecided move gets another tombstone, which covers both", () => {
    const gone = { retired: true as const, issue, reason: "the violation was fixed" };
    const known = {
      hotspot: [
        {
          gate: "growth",
          excuse: [event({ phase: 3 })],
          at: { L: [event({ executions: 4, vmSteps: 9_000 }, "r"), gone] },
        },
      ],
    };
    const tiers = () => ({ L: { statements: 4, vmSteps: 9_000 } });
    const conflicts = new Set([conflictKey("hotspot (growth) at L", "vmSteps")]);
    // A tombstone with no conflict is the end of the tier: nothing is written for it, as before.
    expect(recordCeilingMoves(known, tiers, { reason: "x", issue }).knownViolations.hotspot?.[0]?.at?.L).toHaveLength(
      2,
    );
    const written = recordCeilingMoves(known, tiers, { reason: "decided", issue, conflicts });
    expect(written.refusals).toEqual([]);
    expect(written.knownViolations.hotspot?.[0]?.at?.L?.at(-1)).toEqual({
      retired: true,
      issue,
      reason: "decided",
    });
    expect(recordCeilingMoves(known, tiers, { conflicts }).refusals).toEqual([
      "hotspot (growth) at L: retired against a conflict; pass --reason and --issue=#n",
    ]);
  });

  it("a conflict no appended event states is a refusal, not a silent success", () => {
    // A sequence the run does not measure, one with no writer (the tolerance), a measure the case no longer has.
    for (const [sequence, measure] of [
      ["(tolerance)", "vmSteps"],
      ["not measured", "rows"],
      ["search", "result"],
    ] as const) {
      const refused = updateLedger(
        recorded,
        { search },
        {
          ...options,
          conflicts: new Set([conflictKey(sequence, measure)]),
        },
      ).refusals;
      expect(refused, sequence).toEqual([expect.stringContaining(`${sequence}: ${measure} is left undecided`)]);
    }
  });

  it("a conflict on the pending mark is settled by re-recording the case, and the log never gets the same event twice", () => {
    const pending = { to: search, pending: { until: "1.8.0" }, issue, reason: "waits for the timeline work" };
    const marked = ledgerOf({ search: [pending] });
    const conflicts = new Set([conflictKey("search", "(pending)")]);
    const written = updateLedger(marked, { search }, { ...options, conflicts });
    expect(written.refusals).toEqual([]);
    expect(written.ledger?.search?.at(-1)).toEqual(event(search, "merged: measured again"));
    // The held event has a mark, so the same reason is another event; one the log holds as it is would be listed twice.
    expect(updateLedger(marked, { search }, { ...options, reason: pending.reason, conflicts }).refusals).toEqual([]);
    const sameAgain = ledgerOf({ search: [event(search, "merged: measured again")] });
    expect(updateLedger(sameAgain, { search }, { ...options, conflicts }).refusals).toEqual([
      "search: the log has this event already; give this one its own --reason",
    ]);
  });

  // I-L1 (red team ledger-impl, D): VM steps follow the SQLite bundled with Node; nothing else a case records does.
  describe("a run on another Node or SQLite", () => {
    const other = { node: "v26.99.0", sqlite: "3.99.0" };
    const moved = { ...search, vmSteps: 140_000, ftsSegments: 6, rows: 41 };
    const recordedFts = ledgerOf({ search: [event({ ...search, ftsSegments: 5 })] });

    it("records the engine and the measures that follow it, and nothing else", () => {
      const run = updateLedger(
        recordedFts,
        { search: { ...search, vmSteps: 140_000, ftsSegments: 6 } },
        {
          ...options,
          engine: other,
        },
      );
      expect(run.refusals).toEqual([]);
      expect(run.ledger?.["(measuredWith)"]?.at(-1)).toEqual(event(other, "merged: measured again"));
      expect(run.ledger?.search?.at(-1)).toEqual(event({ vmSteps: 140_000, ftsSegments: 6 }, "merged: measured again"));
    });

    it("refuses a count of the read itself that moved in the same run, and says to record the engine alone first", () => {
      const run = updateLedger(recordedFts, { search: moved }, { ...options, engine: other });
      expect(run.ledger).toBeUndefined();
      expect(run.refusals).toEqual([
        expect.stringMatching(
          /^search: rows moved in a run on another Node or SQLite than the ledger's; only vmSteps and ftsSegments and lockVmSteps follow the engine/,
        ),
      ]);
      // On the engine the ledger holds, the same measurement is the ordinary event.
      expect(updateLedger(recordedFts, { search: moved }, options).refusals).toEqual([]);
    });
  });

  it("reads B without an invalid event: a band that is not one is not the tolerance", () => {
    const widened = event({
      ...(realLedger["(tolerance)"]![0]!.to as object),
      vmSteps: { factor: "2", cap: 1, slack: 1 },
    });
    const tolerant = { ...recorded, "(tolerance)": [...realLedger["(tolerance)"]!, widened] } as Ledger;
    expect(toleranceOf(tolerant)).toEqual(tolerance);
    expect(LEDGER_FILES[0]!.valid(tolerant)("(tolerance)", widened)).toBe(false);
  });
});

describe("the check of a run against the repository's ledger (read-paths.bench.mjs --work --check)", () => {
  // The CI run 49567101124 found `fold(ledger[FIXTURE])` (one argument, since `fold(name, log)`) reading every ledger as
  // holding no (fixture): nothing called these two functions outside the five-minute bench.
  const ledger = JSON.parse(
    readFileSync(new URL("../../packages/storage/bench/work-baseline.json", import.meta.url), "utf8"),
  ) as Ledger;
  const recorded = fold("(fixture)", ledger["(fixture)"]).values as { fixture: string; sessions: number };
  const seeded = (fixture: { fixture: string; sessions: number }) =>
    checkAgainstLedger(ledger, {}, { clock, fixture, only: "none" }).filter((line) =>
      line.startsWith("the seeded data"),
    );

  it("accepts the seeded data the ledger records, and names the recorded hash and Session count when they differ", () => {
    expect(recorded.fixture).toMatch(/^[0-9a-f]{32}$/);
    expect(seeded(recorded)).toEqual([]);
    const other = "0".repeat(32);
    expect(seeded({ fixture: other, sessions: recorded.sessions })).toEqual([
      `the seeded data is ${other} (${recorded.sessions} Sessions), the ledger holds ${recorded.fixture} (${recorded.sessions}); append an event to (fixture) (--update-baseline --reason --issue)`,
    ]);
    expect(seeded({ fixture: recorded.fixture, sessions: recorded.sessions + 1 })).toHaveLength(1);
  });

  it("prints each case beside the ledger's value where it differs", () => {
    const [name] = Object.keys(ledger).filter((key) => !key.startsWith("("));
    const held = fold(name!, ledger[name!]).values as { executions: number };
    const lines = describeWork({ [name!]: { executions: held.executions + 1 } } as never, ledger);
    expect(lines).toEqual([expect.stringContaining(`executions ${held.executions + 1} (ledger ${held.executions})`)]);
  });
});

// RT3-M1: a band is a value the gates compare with, so a wrong one is refused where it is read, not compared with.
describe("a wrong band or tolerance is refused", () => {
  it("toleranceBand throws on a band that is not { factor, cap, slack } of finite non-negative numbers", () => {
    expect(() => toleranceBand("vmSteps", 100, { vmSteps: 7 } as never)).toThrow();
    expect(() =>
      toleranceBand("vmSteps", 100, { vmSteps: { factor: Number.NaN, cap: 1, slack: 1 } } as never),
    ).toThrow();
    expect(() => toleranceBand("vmSteps", 100, { vmSteps: { factor: -1, cap: 1, slack: 1 } } as never)).toThrow();
    expect(() => toleranceBand("vmSteps", 100, {} as never)).toThrow();
  });

  it("knownCeilingProblems throws on the same wrong tolerance instead of judging with it", () => {
    const entry = { gate: "growth", at: { L: [{ to: { executions: 2, vmSteps: 10 }, issue, reason: "x" }] } };
    expect(() =>
      knownCeilingProblems(
        "recall",
        entry as never,
        "L",
        { executions: 2, vmSteps: 10 } as never,
        { vmSteps: 7 } as never,
      ),
    ).toThrow();
  });
});

// RT3-L3: one rule for the three ledger files, "B(s) is defined for every sequence s", and the keys of `at` are tiers.
describe("B is defined for every sequence of every ledger file", () => {
  const excuse = [{ to: { phase: 3 }, issue, reason: "x" }];
  const bad = [{ to: { executions: "a" }, issue, reason: "x" }];
  const good = [{ to: { executions: 2 }, issue, reason: "x" }];

  it("a log with no valid event is red in the file, for all three files", () => {
    const [baseline, scale, budgets] = LEDGER_FILES;
    const cases = JSON.parse(JSON.stringify(realLedger)) as Record<string, unknown>;
    cases["a case with no valid event"] = bad;
    expect(baseline!.problems(cases)).toEqual([expect.stringContaining("a case with no valid event: no valid event")]);
    for (const file of [scale!, budgets!])
      expect(file.problems({ recall: [{ gate: "growth", excuse, at: { L: bad } }] })).toEqual([
        expect.stringContaining("recall (growth) at L: no valid event"),
      ]);
    expect(scale!.problems({ recall: [{ gate: "growth", excuse, at: { L: good } }] })).toEqual([]);
  });

  // RT4-M1: a case or a tier may retire, a sequence that must hold a value may not: B reads nothing from it, and the
  // bench that needs it fails only when it runs (an excuse's file is not read by any pull request).
  it("a meta sequence or an excuse that ends in a tombstone is red in the file", () => {
    const [baseline, scale] = LEDGER_FILES;
    const tombstone = { retired: true, issue, reason: "gone" };
    for (const name of ["(tolerance)", "(measuredWith)", "(fixture)"]) {
      const cases = JSON.parse(JSON.stringify(realLedger)) as Record<string, unknown[]>;
      cases[name]!.push(tombstone);
      expect(baseline!.problems(cases), name).toEqual([expect.stringContaining(`${name}: retired, but B must hold`)]);
      // RT5-L6: the write tool reads the same table: it refuses to append that tombstone, instead of writing a red file.
      const refused = updateLedger(
        realLedger,
        {},
        { clock, engine: ledgerEngine, retire: [name], reason: "gone", issue },
      );
      expect(refused.refusals, name).toEqual([`--retire "${name}": not a case of the ledger`]);
    }
    const entry = { gate: "growth", excuse: [...excuse, tombstone], at: { L: good } };
    expect(scale!.problems({ recall: [entry] })).toEqual([expect.stringContaining("retired, but B must hold phase")]);
    expect(scale!.problems({ recall: [{ ...entry, excuse }] })).toEqual([]);
    // A case and a tier are the sequences that may retire.
    const cases = JSON.parse(JSON.stringify(realLedger)) as Record<string, unknown[]>;
    cases["a case that is gone"] = [...good, tombstone];
    expect(baseline!.problems(cases)).toEqual([]);
    expect(scale!.problems({ recall: [{ gate: "growth", excuse, at: { L: [...good, tombstone] } }] })).toEqual([]);
  });

  // RT6-L9: the table of "must have a value" is keyed by the name of a meta sequence only, and found with a Map. A case
  // may be called `excuse` (that is the kind of an entry's excuse, not a name), and a name that Object.prototype has
  // (`constructor`) is a case like any other: before, the first could not retire and the second threw in the file check.
  it("a case named like a kind or like an Object.prototype member is a case: it may retire and the file is green", () => {
    const [baseline] = LEDGER_FILES;
    const tombstone = { retired: true, issue, reason: "gone" };
    for (const name of ["excuse", "constructor", "hasOwnProperty", "toString", "__proto__"]) {
      const cases = JSON.parse(JSON.stringify(realLedger)) as Record<string, unknown[]>;
      Object.defineProperty(cases, name, {
        value: [...good, tombstone],
        enumerable: true,
        configurable: true,
        writable: true,
      });
      expect(baseline!.problems(cases), name).toEqual([]);
      const ledger = Object.defineProperty(JSON.parse(JSON.stringify(realLedger)) as Ledger, name, {
        value: good,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      const retired = updateLedger(ledger, {}, { clock, engine: ledgerEngine, retire: [name], reason: "gone", issue });
      expect(retired.refusals, name).toEqual([]);
      expect(Object.getOwnPropertyDescriptor(retired.ledger, name)?.value, name).toHaveLength(good.length + 1);
    }
  });

  it("a name that is in no ledger is refused as not a case, never a TypeError", () => {
    for (const name of ["constructor", "hasOwnProperty", "toString", "excuse"]) {
      const refused = updateLedger(
        realLedger,
        {},
        { clock, engine: ledgerEngine, retire: [name], reason: "gone", issue },
      );
      expect(refused.refusals, name).toEqual([`--retire "${name}": not a case of the ledger`]);
    }
  });

  it("a measured case with an Object.prototype name gets its first event, and the ledger has its own entry for it", () => {
    const measured = { constructor: { executions: 3 } } as never;
    const written = updateLedger(realLedger, measured, { clock, engine: ledgerEngine, reason: "first", issue });
    expect(written.refusals).toEqual([]);
    expect(Object.getOwnPropertyDescriptor(written.ledger, "constructor")?.value).toHaveLength(1);
  });

  // RT7-L5: `next[name] = ...` with the name `__proto__` sets the prototype of the table instead of an entry, so the first
  // event of a case called `__proto__` was lost and the run still reported no refusal. The write is an own property now.
  it("a measured case called __proto__ gets its first event as an own entry, and the table keeps its prototype", () => {
    const measured = JSON.parse('{"__proto__": {"executions": 3, "rows": 1, "bytes": 10}}') as never;
    expect(Object.keys(measured)).toEqual(["__proto__"]);
    const written = updateLedger(realLedger, measured, { clock, engine: ledgerEngine, reason: "first", issue });
    expect(written.refusals).toEqual([]);
    expect(Object.getPrototypeOf(written.ledger)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(written.ledger, "__proto__")?.value).toHaveLength(1);
    // The next run finds it again: the ledger written to a file and read back holds the case, and a repeat is no move.
    const reread = JSON.parse(JSON.stringify(written.ledger)) as Ledger;
    expect(Object.keys(reread)).toContain("__proto__");
    expect(updateLedger(reread, measured, { clock, engine: ledgerEngine, reason: "again", issue }).ledger).toEqual(
      reread,
    );
  });

  it("measureWork keeps a case called __proto__ as an own entry of what it measured", async () => {
    const cases = JSON.parse("{}") as Record<string, () => number>;
    Object.defineProperty(cases, "__proto__", { value: () => 7, enumerable: true, configurable: true, writable: true });
    const { measured } = await measureWork({
      cases,
      measure: async (_name, caseRun) => ({ rows: Number(caseRun()) }),
    });
    expect(Object.keys(measured)).toEqual(["__proto__"]);
    expect(Object.getOwnPropertyDescriptor(measured, "__proto__")?.value).toEqual({ rows: 7 });
  });

  it("a key of at that is no tier above S and no size is red, where two keys could name one sequence", () => {
    const [, scale, budgets] = LEDGER_FILES;
    for (const key of ["Z", "S", "l", "05", "1e3"])
      expect(scale!.problems({ recall: [{ gate: "growth", excuse, at: { [key]: good } }] }), key).toEqual([
        expect.stringContaining("is not a tier of its at"),
      ]);
    expect(budgets!.problems({ recall: [{ gate: "growth", excuse, at: { "5000": good } }] })).toEqual([]);
  });
});
