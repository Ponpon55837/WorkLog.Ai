// The read-work gates on the numbers of the two regressions they were built against (#659): F3 read the timeline
// sources once per project (executions 49 -> 149 at the scale tiers, 17 -> 441 in read-paths), K2 re-attached a
// per-row trigger to the derived index tables (VM steps about 2x on the first read after 5,000 dirty documents).
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import {
  fixtureRoot,
  measureCaseWork,
  measureWork,
  updateBaseline,
} from "../../packages/storage/bench/lib/work-baseline.mjs";
import {
  clearAppliesToCaches,
  compileAppliesTo,
  createAppliesToBudget,
  setAppliesToBudgetProbe,
} from "../../packages/storage/src/applies-to-match.js";
import { withProcessReadProbe } from "../../packages/storage/src/query/read-probe.js";
import {
  CURRENT_PHASE,
  compareToBaseline,
  finalizeWorkGrowth,
  knownCeilingProblems,
  phaseEnded,
  toleranceBand,
  workGrowth,
} from "../../packages/storage/bench/lib/work-gates.mjs";

const clock = { version: "1.7.28" };
const pending = { reason: "re-record with the timeline stream", issue: "#659", until: "1.8.0" };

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

describe("work baseline", () => {
  const baseline = {
    "first read after 5,000 dirty documents": { executions: 31, rows: 10, bytes: 100, vmSteps: 3_305_602 },
    "getTimeline (month)": { executions: 17, rows: 464, bytes: 67_726, vmSteps: 126_902 },
  };

  it("fails K2 (VM steps x2 at equal statements) and F3 (executions 17 -> 441) as regressions", () => {
    const { regressions, stale, missing } = compareToBaseline(
      baseline,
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
    expect(toleranceBand("vmSteps", 3_305_602).high).toBe(3_305_602 + 5_050);
    const { regressions } = compareToBaseline(
      baseline,
      {
        "first read after 5,000 dirty documents": { executions: 31, rows: 10, bytes: 100, vmSteps: 3_305_602 + 15_511 },
        "getTimeline (month)": baseline["getTimeline (month)"],
      },
      clock,
    );
    expect(regressions).toEqual([expect.stringMatching(/^first read after 5,000 dirty documents: vmSteps/)]);
    expect(toleranceBand("vmSteps", 10_000).high).toBe(10_250);
  });

  it("fails a value below its band as stale, and lets a pending case be stale, never above its band", () => {
    const low = toleranceBand("vmSteps", 3_305_602).low - 1;
    expect(
      compareToBaseline(
        baseline,
        {
          "first read after 5,000 dirty documents": { executions: 31, rows: 10, bytes: 100, vmSteps: low },
          "getTimeline (month)": { executions: 17, rows: 464, bytes: 67_726, vmSteps: 126_902 },
        },
        clock,
      ).stale,
    ).toEqual([expect.stringMatching(/^first read after 5,000 dirty documents: vmSteps/)]);
    const marked = { "getTimeline (month)": { ...baseline["getTimeline (month)"], pending } };
    const lower = { "getTimeline (month)": { executions: 9, rows: 300, bytes: 40_000, vmSteps: 90_000 } };
    expect(compareToBaseline(marked, lower, clock)).toEqual({ regressions: [], stale: [], missing: [] });
    // Red team round 2 (M2): a pending mark switched the case off, so plant B's 3.4x VM steps passed.
    const planted = { "getTimeline (month)": { ...baseline["getTimeline (month)"], vmSteps: 126_902 * 3.4 } };
    expect(compareToBaseline(marked, planted, clock).regressions).toEqual([
      expect.stringMatching(/^getTimeline \(month\): vmSteps/),
    ]);
    expect(compareToBaseline(marked, lower, { ...clock, version: "1.8.0" }).missing).toEqual([
      expect.stringContaining("pending ended at 1.8.0"),
    ]);
  });

  it("fails a measure on one side only, and a case missing on either side", () => {
    const { vmSteps: _vmSteps, ...withoutSteps } = baseline["getTimeline (month)"];
    expect(
      compareToBaseline(
        { "getTimeline (month)": withoutSteps },
        { "getTimeline (month)": baseline["getTimeline (month)"] },
        clock,
      ).missing,
    ).toEqual(["getTimeline (month): vmSteps measured but not in the baseline"]);
    expect(
      compareToBaseline(
        { "getTimeline (month)": baseline["getTimeline (month)"] },
        { "getTimeline (month)": withoutSteps },
        clock,
      ).missing,
    ).toEqual(["getTimeline (month): vmSteps in the baseline but not measured"]);
    expect(compareToBaseline(baseline, { other: { executions: 1 } }, clock).missing).toHaveLength(3);
  });
});

describe("work baseline update", () => {
  const recorded = {
    fixture: { bench: "read-paths", sessions: 5000 },
    measuredWith: { node: process.version, sqlite: process.versions.sqlite! },
    cases: {
      search: { executions: 10, rows: 40, bytes: 900, vmSteps: 100_000, changes: 0, appliesToUnits: 0 },
      recall: { executions: 5, rows: 5, bytes: 50, vmSteps: 1_000, changes: 0, appliesToUnits: 0 },
    },
  };

  it("does not write a move inside the band either way, so steps inside it cannot add up to a drift", () => {
    for (const factor of [1.02, 0.98]) {
      let current = recorded;
      for (let step = 0; step < 40; step += 1) {
        const vmSteps = Math.floor(current.cases.search.vmSteps * factor) + Math.sign(factor - 1) * 40;
        const result = updateBaseline(current, { search: { ...current.cases.search, vmSteps } }, { clock });
        expect(result.refusals).toEqual([]);
        current = result.baseline as typeof recorded;
      }
      expect(current.cases.search.vmSteps).toBe(100_000);
    }
  });

  it("writes a raise beyond the band only with a reason and an issue, as a raised entry", () => {
    const raised = { search: { ...recorded.cases.search, vmSteps: 200_000 } };
    expect(updateBaseline(recorded, raised, { clock }).refusals).toEqual([expect.stringContaining("is a raise")]);
    const written = updateBaseline(recorded, raised, { clock, reason: "reads every kind", issue: "#659" });
    expect(written.baseline?.cases.search).toMatchObject({
      vmSteps: 200_000,
      raised: [{ measure: "vmSteps", from: 100_000, to: 200_000, issue: "#659", reason: "reads every kind" }],
    });
    // raised is append-only (the history check fails a deleted record), so a value going back down keeps it; going
    // down beyond the band is a lowering, recorded the same way.
    const lowered = updateBaseline(
      written.baseline as typeof recorded,
      { search: { ...recorded.cases.search, vmSteps: 90_000 } },
      { clock, reason: "reads one kind again", issue: "#659" },
    );
    expect(lowered.baseline?.cases.search).toMatchObject({
      vmSteps: 90_000,
      raised: [{ from: 100_000 }],
      lowered: [{ measure: "vmSteps", from: 200_000, to: 90_000, issue: "#659", reason: "reads one kind again" }],
    });
  });

  // #699 card 3c: a lower count is a change like a higher one. One result fewer (rows 40 -> 39) was written in silence,
  // as if it were less work; it now needs a reason and an issue and leaves a lowered record.
  it("writes a lowering beyond the band only with a reason and an issue, as a lowered entry", () => {
    const fewer = { search: { ...recorded.cases.search, rows: 39 } };
    const refused = updateBaseline(recorded, fewer, { clock });
    expect(refused.refusals).toEqual(["search: rows 40 -> 39 is a lowering; pass --reason and --issue=#n"]);
    expect(refused.baseline).toBeUndefined();
    const written = updateBaseline(recorded, fewer, { clock, reason: "one project row read no more", issue: "#699" });
    expect(written.baseline?.cases.search).toMatchObject({
      rows: 39,
      lowered: [{ measure: "rows", from: 40, to: 39, issue: "#699", reason: "one project row read no more" }],
    });
    expect(written.baseline?.cases.search).not.toHaveProperty("raised");
  });

  it("keeps a case the run did not measure, and retires it only with a record", () => {
    const measured = { search: recorded.cases.search };
    expect(updateBaseline(recorded, measured, { clock }).baseline?.cases.recall).toEqual(recorded.cases.recall);
    expect(updateBaseline(recorded, measured, { clock, retire: ["recall"] }).refusals).toEqual([
      expect.stringContaining('--retire "recall" needs --reason'),
    ]);
    const renamed = updateBaseline(
      recorded,
      { ...measured, "recall (task)": { ...recorded.cases.recall, vmSteps: 9_000 } },
      { clock, retire: ["recall"], renamedTo: "recall (task)", reason: "split by mode", issue: "#659" },
    );
    expect(renamed.baseline?.retired).toEqual([
      { name: "recall", issue: "#659", reason: "split by mode", renamedTo: "recall (task)" },
    ]);
    expect(renamed.baseline?.cases["recall (task)"]?.raised).toEqual([
      { measure: "vmSteps", from: 1_000, to: 9_000, issue: "#659", reason: "split by mode" },
    ]);
  });

  it("refuses to drop a recorded measure the run did not take", () => {
    const { vmSteps: _vmSteps, ...withoutSteps } = recorded.cases.search;
    expect(updateBaseline(recorded, { search: withoutSteps }, { clock }).refusals).toEqual([
      "search: vmSteps is recorded but was not measured",
    ]);
  });
});

describe("known scale violations", () => {
  const entry = {
    gate: "growth",
    phase: 3,
    at: {
      L: { statements: 40, vmSteps: 2_000_000, rows: 900 },
    },
  };
  const work = (vmSteps: number, statements = 40) => ({ statements, vmSteps, rows: 900 });

  it("still bounds a listed case: twice its recorded work, or one more statement, fails", () => {
    expect(knownCeilingProblems("hotspots (all time)", entry, "L", work(2_004_000))).toEqual([]);
    expect(knownCeilingProblems("hotspots (all time)", entry, "L", work(4_000_000))).toEqual([
      expect.stringContaining("grew past its recorded ceiling at L: vmSteps 4000000"),
    ]);
    // One extra full scan of 5,000 Sessions (15,511 VM steps) is outside the capped band too.
    expect(knownCeilingProblems("hotspots (all time)", entry, "L", work(2_015_511))).toHaveLength(1);
    expect(knownCeilingProblems("hotspots (all time)", entry, "L", work(1_000_000, 41))).toHaveLength(1);
  });

  it("fails a listed case without a recorded ceiling at the tier, and ignores the measures of the other gate", () => {
    expect(knownCeilingProblems("hotspots (all time)", entry, "M", work(1))).toEqual([
      expect.stringContaining("has no recorded ceiling at M"),
    ]);
    expect(knownCeilingProblems("x", { ...entry, gate: "rows" }, "L", work(9_000_000, 99))).toEqual([]);
  });

  it("fails an entry whose phase has ended", () => {
    expect(phaseEnded(CURRENT_PHASE)).toBeUndefined();
    expect(phaseEnded(CURRENT_PHASE - 1)).toMatch(/has ended/);
    expect(phaseEnded(undefined)).toMatch(/no phase/);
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
    const { regressions } = compareToBaseline({ sync: merged }, { sync: unmerged }, clock);
    expect(regressions).toEqual([expect.stringMatching(/^sync: ftsSegments/)]);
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
    const outer = mkdtempSync(join(tmpdir(), "wi-root-"));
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
    const outer = mkdtempSync(join(tmpdir(), "wi-root-"));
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
