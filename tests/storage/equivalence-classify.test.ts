import { describe, expect, it } from "vitest";
import { classify, judge, type Projection } from "../../packages/storage/bench/equivalence/classify.mjs";
import { formatTable, formatTotals } from "../../packages/storage/bench/equivalence/printer.mjs";
import { assertKnownCases, CASES, selectCases } from "../../packages/storage/bench/equivalence/cases.mjs";

const rows = (ids: string[], extra: Partial<Projection> = {}): Projection => ({ ids, ...extra });

describe("equivalence classifier", () => {
  it("calls identical projections equal, also when both are empty", () => {
    expect(classify({ base: rows(["a", "b"]), branch: rows(["a", "b"]) }).equal).toBe(1);
    const empty = classify({ base: rows([]), branch: rows([]), truth: rows([]) });
    expect(empty.equal).toBe(1);
  });

  it("counts rows the old path dropped and the new path recovered", () => {
    const result = classify({ base: rows(["a"]), branch: rows(["a", "b", "c"]), truth: rows(["a", "b", "c"]) });
    expect(result.old_dropped).toBe(2);
    expect(result.equal).toBe(0);
  });

  it("counts rows the old path returned against the truth and the new path no longer returns", () => {
    const result = classify({ base: rows(["a", "x"]), branch: rows(["a"]), truth: rows(["a"]) });
    expect(result.old_extra).toBe(1);
    expect(result.new_dropped).toBe(0);
    expect(result.truth_disagrees_base).toBe(0);
    expect(result.equal).toBe(0);
    expect(classify({ base: rows(["a", "x"]), branch: rows(["a"]), truth: rows(["a", "x"]) })).toMatchObject({
      old_extra: 0,
      new_dropped: 1,
    });
    expect(classify({ base: rows(["a", "x"]), branch: rows(["a"]) })).toMatchObject({ old_extra: 0, new_dropped: 1 });
    expect(
      judge({
        counts: classify({ base: rows(["a", "x"]), branch: rows(["a"]), truth: rows(["a"]) }),
        entry: { allowed: ["old_extra"], exact: { W: { old_extra: 1 } } },
        tier: "W",
      }).ok,
    ).toBe(true);
  });

  it("counts rows both sides miss, which is the state before a conversion", () => {
    const result = classify({ base: rows(["a"]), branch: rows(["a"]), truth: rows(["a", "b"]) });
    expect(result.both_missed).toBe(1);
    expect(result.old_dropped).toBe(0);
  });

  it("forbids a row that disappeared, appeared from nowhere or contradicts the truth", () => {
    expect(classify({ base: rows(["a", "b"]), branch: rows(["a"]) }).new_dropped).toBe(1);
    expect(classify({ base: rows(["a"]), branch: rows(["a", "x"]) }).new_extra).toBe(1);
    expect(classify({ base: rows(["a"]), branch: rows(["a", "x"]), truth: rows(["a"]) }).new_extra).toBe(1);
    expect(
      classify({ base: rows(["a", "z"]), branch: rows(["a", "z"]), truth: rows(["a"]) }).truth_disagrees_base,
    ).toBe(1);
  });

  it("separates duplicates the old path produced from duplicates that remain or are new", () => {
    expect(classify({ base: rows(["a", "b", "a", "b"]), branch: rows(["a", "b"]) }).old_duplicated).toBe(2);
    expect(
      classify({ base: rows(["a", "b", "a", "b"]), branch: rows(["a", "b", "a", "b"]), truth: rows(["a", "b"]) })
        .both_duplicated,
    ).toBe(2);
    expect(classify({ base: rows(["a", "b"]), branch: rows(["a", "b", "b"]) }).new_duplicated).toBe(1);
  });

  it("treats the same multiplicity on both sides as equal when there is no truth or the truth holds the id twice", () => {
    const same = classify({ base: rows(["a", "a", "b"]), branch: rows(["a", "a", "b"]) });
    expect(same.both_duplicated).toBe(0);
    expect(same.equal).toBe(1);
    const twice = classify({ base: rows(["a", "a"]), branch: rows(["a", "a"]), truth: rows(["a", "a"]) });
    expect(twice.both_duplicated).toBe(0);
    expect(twice.equal).toBe(1);
  });

  it("allows an order change only among rows that are tied on every key", () => {
    const base = rows(["a", "b", "c"], { groups: ["g1", "g1", "g2"] });
    const tied = rows(["b", "a", "c"], { groups: ["g1", "g1", "g2"] });
    const moved = rows(["c", "a", "b"], { groups: ["g2", "g1", "g1"] });
    expect(classify({ base, branch: tied, compare: "sequence" }).tie_reorder).toBe(2);
    expect(classify({ base, branch: moved, compare: "sequence" }).order_changed).toBe(3);
    expect(classify({ base: rows(["a", "b"]), branch: rows(["b", "a"]), compare: "sequence" }).order_changed).toBe(2);
    expect(classify({ base: rows(["a", "b"]), branch: rows(["b", "a"]), compare: "set" }).equal).toBe(1);
  });

  it("lets an ordered truth decide the order, also where both builds agree on another", () => {
    const [right, wrong] = [rows(["a", "b", "c"]), rows(["b", "a", "c"])];
    const truth = rows(["a", "b", "c"], { ordered: true });
    const classes = (base: Projection, branch: Projection, compare: "set" | "sequence" = "sequence") =>
      classify({ base, branch, truth, compare });
    expect(classes(wrong, right)).toMatchObject({ order_corrected: 2, order_changed: 0, equal: 0 });
    expect(classes(right, wrong)).toMatchObject({ order_corrected: 0, order_changed: 2 });
    expect(classes(wrong, wrong)).toMatchObject({ order_corrected: 0, order_changed: 2 });
    expect(classes(right, wrong, "set")).toMatchObject({ order_changed: 2 });
    expect(classes(right, right).equal).toBe(1);
    // Ties do not excuse a place the truth decides.
    const tied = { groups: ["g", "g", "g"] };
    expect(classes({ ...right, ...tied }, { ...wrong, ...tied })).toMatchObject({ tie_reorder: 0, order_changed: 2 });
    expect(classify({ base: wrong, branch: right, truth: rows(right.ids), compare: "sequence" })).toMatchObject({
      order_corrected: 0,
      order_changed: 2,
    });
  });

  it("judges by a truth of some sections only what they list, and the rest by the other build", () => {
    const truth = rows(["a", "b"], { ordered: true, covers: ["own"] });
    const answer = (own: string[], beside: string[]) =>
      rows([...own, ...beside], { sections: [...own.map(() => "own"), ...beside.map(() => "beside")] });
    const classes = (base: Projection, branch: Projection) => classify({ base, branch, truth, compare: "sequence" });
    const right = answer(["a", "b"], ["x", "y"]);
    expect(classes(right, right).equal).toBe(1);
    expect(classes(right, answer(["a", "b"], ["y", "x"]))).toMatchObject({ order_changed: 2 });
    expect(classes(right, answer(["a", "b"], ["x"]))).toMatchObject({ new_dropped: 1, old_extra: 0 });
    expect(classes(right, answer(["a", "b"], ["x", "y", "z"]))).toMatchObject({ new_extra: 1 });
    expect(classes(right, answer(["b", "a"], ["x", "y"]))).toMatchObject({ order_changed: 2 });
    expect(classes(answer(["a", "b", "c"], []), answer(["a", "b", "c"], []))).toMatchObject({
      truth_disagrees_base: 1,
    });
  });

  it("compares numbers against the truth", () => {
    const base = rows([], { facts: { total: 3 } });
    expect(
      classify({ base, branch: rows([], { facts: { total: 5 } }), truth: rows([], { facts: { total: 5 } }) })
        .fact_corrected,
    ).toBe(1);
    expect(
      classify({ base, branch: rows([], { facts: { total: 4 } }), truth: rows([], { facts: { total: 5 } }) })
        .fact_wrong,
    ).toBe(1);
    expect(classify({ base, branch: base, truth: rows([], { facts: { total: 5 } }) }).both_fact_wrong).toBe(1);
    expect(classify({ base, branch: base, truth: rows([], { facts: { total: 3 } }) }).equal).toBe(1);
  });

  it("accepts a marker only where the truth has rows the old path did not return", () => {
    const base = rows(["a"], { facts: { partial: 0 } });
    const marked = rows(["a"], { facts: { partial: 1, unresumable: 1, examined: 2000, limit: 2000 } });
    expect(classify({ base, branch: marked, truth: rows(["a", "b"]) }).marker_added).toBe(1);
    expect(classify({ base, branch: marked, truth: rows(["a"]) }).fact_wrong).toBe(1);
    expect(classify({ base: marked, branch: base, truth: rows(["a"]) }).fact_wrong).toBe(1);
  });

  it("counts a record a byte budget popped as budget_moved, and one it did not pop as new_dropped", () => {
    const shown = rows(["a", "b"], { popped: { "": 0 } });
    const trimmed = rows(["a"], { popped: { "": 1 } });
    expect(classify({ base: shown, branch: trimmed, compare: "sequence" })).toMatchObject({
      budget_moved: 1,
      new_dropped: 0,
      equal: 0,
    });
    expect(classify({ base: trimmed, branch: shown, compare: "sequence" })).toMatchObject({
      budget_moved: 1,
      new_extra: 0,
    });
    expect(classify({ base: shown, branch: rows(["a"], { popped: { "": 0 } }) }).new_dropped).toBe(1);
    expect(classify({ base: shown, branch: rows(["a"], { popped: { "": 2 } }) }).new_dropped).toBe(1);
    expect(classify({ base: shown, branch: rows(["a"]) }).new_dropped).toBe(1);
    expect(judge({ counts: classify({ base: shown, branch: trimmed }), entry: undefined, tier: "S" }).problems).toEqual(
      ["count:budget_moved:0:1"],
    );
  });

  describe("budget trims, every counter-case from rounds 1 to 3", () => {
    const pending = ["o1", "o2", "o3", "o4", "o5", "o6", "o7", "o8"];
    const recent = ["r1", "r2", "r3", "r4", "r5", "r6", "r7"];
    type Omissions = Pick<Projection, "popped" | "omitted">;
    const shown = (ids: string[], omissions: Omissions) =>
      rows(ids, { sections: ids.map((id) => id.slice(0, 1)), ...omissions });
    const counted = (ids: string[], popped: Record<string, number>) => shown(ids, { popped });
    const knowledge = (ids: string[], named: string[], more = 0) => shown(ids, { omitted: { k: { named, more } } });
    const verdict = (base: Projection, branch: Projection) => {
      const result = classify({ base, branch, compare: "sequence" });
      return {
        budget_moved: result.budget_moved,
        forbidden: judge({ counts: result, real: true }).forbidden,
      };
    };
    const base = counted(["k1", "k2", ...pending], { o: 1 });
    const without = (id: string) => ["k1", "k2", ...pending.filter((other) => other !== id)];

    it("forbids a drop from the head or the middle, a swap, a shift and a replaced section", () => {
      for (const dropped of ["o1", "o4"]) expect(verdict(base, counted(without(dropped), { o: 2 })).forbidden).toBe(1);
      expect(verdict(base, counted(["k1", "k2", ...pending.slice(1), "o9"], { o: 1 }))).toEqual({
        budget_moved: 0,
        forbidden: 2,
      });
      expect(verdict(counted(["r1", "r2", "r3"], { r: 0 }), counted(["r1", "r2", "rX"], { r: 1 })).forbidden).toBe(2);
      expect(verdict(base, counted(["k1", "k2", ...pending.slice(2)], { o: 3 }))).toEqual({
        budget_moved: 0,
        forbidden: 2,
      });
      expect(verdict(counted(["k1", "o1", "o2"], { o: 2 }), counted(["k1", "o4"], { o: 3 }))).toEqual({
        budget_moved: 0,
        forbidden: 3,
      });
    });

    it("forbids a tail record no budget pop accounts for", () => {
      expect(verdict(base, counted(without("o8"), { o: 1 })).forbidden).toBe(1);
      expect(verdict(counted(recent.slice(0, 6), { r: 3 }), counted(recent.slice(0, 5), { r: 3 })).forbidden).toBe(1);
      expect(verdict(counted(recent.slice(0, 6), { r: 3 }), counted(recent.slice(0, 4), { r: 4 })).forbidden).toBe(2);
    });

    it("forbids a smaller pending page, whose omitted count rises by itself, through the popped count and its fact", () => {
      const page = (size: number) => counted(pending.slice(0, size), { o: 0 });
      const withFact = (projection: Projection) => ({
        ...projection,
        facts: { pendingTotal: 12, pendingShownOrPopped: projection.ids.length + (projection.popped?.o ?? 0) },
      });
      const result = classify({ base: withFact(page(5)), branch: withFact(page(4)), compare: "sequence" });
      expect(result).toMatchObject({ budget_moved: 0, new_dropped: 1, fact_wrong: 1 });
    });

    it("forbids the last shown recent Session deduplicated in one build, which raises only the duplicate count", () => {
      expect(verdict(counted(["r1", "r2", "r3"], { r: 0 }), counted(["r1", "r2"], { r: 0 }))).toEqual({
        budget_moved: 0,
        forbidden: 1,
      });
    });

    it("forbids a relevant Knowledge tail drop that a popped recent path Knowledge would mask in a count", () => {
      expect(verdict(knowledge(["k1", "k2", "k3"], ["p9"]), knowledge(["k1", "k2"], ["p9", "p8"]))).toEqual({
        budget_moved: 0,
        forbidden: 1,
      });
      expect(verdict(knowledge(["k1", "k2", "k3"], []), shown(["k1", "k2"], {})).forbidden).toBe(1);
    });

    it("counts a trim past the 3 named ids as budget_moved, alone and with a pending trim", () => {
      const trimmedTo = (count: number, popped: number) => counted(recent.slice(0, count), { r: popped });
      expect(verdict(trimmedTo(6, 3), trimmedTo(5, 4))).toEqual({ budget_moved: 1, forbidden: 0 });
      expect(verdict(trimmedTo(6, 3), trimmedTo(3, 6))).toEqual({ budget_moved: 3, forbidden: 0 });
      expect(
        verdict(
          counted(["r1", "r2", "r3", "r4", "o1", "o2"], { r: 3, o: 0 }),
          counted(["r1", "r2", "r3", "o1"], { r: 4, o: 1 }),
        ),
      ).toEqual({ budget_moved: 2, forbidden: 0 });
    });

    it("counts several sections trimmed at once, and base and branch trimming different sections", () => {
      expect(
        verdict(
          counted(["k1", "k2", "r1", "r2", "o1"], { r: 0 }),
          shown(["k1", "r1"], { popped: { r: 1, o: 1 }, omitted: { k: { named: ["k2"], more: 0 } } }),
        ),
      ).toEqual({ budget_moved: 3, forbidden: 0 });
      expect(verdict(counted(["r1", "o1", "o2"], { r: 1, o: 0 }), counted(["r1", "r2", "o1"], { r: 0, o: 1 }))).toEqual(
        {
          budget_moved: 2,
          forbidden: 0,
        },
      );
    });

    it("counts the first relevant Knowledge trim while path pointers remain as budget_moved", () => {
      const before = knowledge(["k1", "k2", "k3"], ["p8", "p9"]);
      expect(verdict(before, knowledge(["k1", "k2"], ["k3"]))).toEqual({ budget_moved: 1, forbidden: 0 });
      expect(verdict(knowledge(["k1", "k2", "k3"], []), knowledge(["k1", "k2"], ["p8", "k3"]))).toEqual({
        budget_moved: 1,
        forbidden: 0,
      });
      expect(
        verdict(
          knowledge(["k1", "k2", "k3", "k4"], ["p1", "p2", "p3"]),
          knowledge(["k1", "k2"], ["p1", "p2", "p3"], 2),
        ),
      ).toEqual({
        budget_moved: 2,
        forbidden: 0,
      });
    });

    it("counts only a section's own tail, so another section's record never moves", () => {
      expect(
        verdict(base, shown(["k1", ...pending], { popped: { o: 1 }, omitted: { k: { named: ["k2"], more: 0 } } })),
      ).toEqual({
        budget_moved: 1,
        forbidden: 0,
      });
      expect(
        verdict(base, shown(["k2", ...pending], { popped: { o: 1 }, omitted: { k: { named: ["k1"], more: 0 } } }))
          .forbidden,
      ).toBe(1);
    });
  });
});

describe("equivalence ledger", () => {
  const dropped = classify({ base: rows(["a"]), branch: rows(["a", "b"]), truth: rows(["a", "b"]) });

  it("needs the exact count on a synthetic tier", () => {
    const entry = { allowed: ["old_dropped"], exact: { W: { old_dropped: 1 } } };
    expect(judge({ counts: dropped, entry, tier: "W" }).ok).toBe(true);
    expect(judge({ counts: dropped, entry, tier: "S" }).problems).toEqual(["count:old_dropped:0:1"]);
    expect(
      judge({ counts: dropped, entry: { allowed: ["old_dropped"], exact: { W: { old_dropped: 2 } } }, tier: "W" })
        .problems,
    ).toEqual(["count:old_dropped:2:1"]);
  });

  it("needs only a listed class on a real copy", () => {
    expect(judge({ counts: dropped, entry: { allowed: ["old_dropped"] }, real: true }).ok).toBe(true);
    expect(judge({ counts: dropped, real: true }).problems).toEqual(["unlisted:old_dropped"]);
  });

  it("never lets a forbidden class through", () => {
    const wrong = classify({ base: rows(["a", "b"]), branch: rows(["a"]) });
    const entry = { allowed: ["new_dropped"], exact: { S: { new_dropped: 1 } } };
    expect(judge({ counts: wrong, entry, tier: "S" })).toMatchObject({ forbidden: 1, ok: false });
    expect(judge({ counts: wrong, entry, real: true }).problems).toEqual(["forbidden:new_dropped"]);
  });
});

describe("ledger pending state", () => {
  const entry = {
    pending: true,
    phase: 1,
    allowed: ["old_dropped"],
    before: { W: { both_missed: 3 } },
    exact: { W: { old_dropped: 3 } },
  };
  const counts = (extra: Record<string, number>) => ({ ...classify({ base: rows([]), branch: rows([]) }), ...extra });

  it("judges a pending entry against its pre-fix counts and a flipped one against the post-fix counts", () => {
    expect(judge({ counts: counts({ both_missed: 3 }), entry, tier: "W" }).ok).toBe(true);
    expect(judge({ counts: counts({ old_dropped: 3 }), entry, tier: "W" }).ok).toBe(false);
    const flipped = { ...entry, pending: false };
    expect(judge({ counts: counts({ old_dropped: 3 }), entry: flipped, tier: "W" }).ok).toBe(true);
    expect(judge({ counts: counts({ both_missed: 3 }), entry: flipped, tier: "W" }).ok).toBe(false);
  });

  it("allows on a real copy every class the ledger expects on a synthetic tier", () => {
    expect(judge({ counts: counts({ both_missed: 2 }), entry, real: true }).ok).toBe(true);
    expect(judge({ counts: counts({ both_duplicated: 2 }), entry, real: true }).ok).toBe(false);
  });

  it("lists the entries that keep a phase from ending", async () => {
    const { pendingEntries } = await import("../../packages/storage/bench/equivalence/run.mjs");
    expect(pendingEntries({ a: entry, b: { ...entry, pending: false }, c: { ...entry, phase: 2 } }, 1)).toEqual(["a"]);
  });
});

describe("compareRuns fails closed: every selected case is on every side that ran", () => {
  const answer: Projection = { ids: ["a"], facts: {} };
  const every = (): Record<string, Projection> => Object.fromEntries(CASES.map((entry) => [entry.name, answer]));
  const run = (sides: {
    base?: Record<string, Projection>;
    branch?: Record<string, Projection>;
    truth?: Record<string, Projection>;
  }) =>
    import("../../packages/storage/bench/equivalence/run.mjs").then(({ compareRuns }) =>
      compareRuns({
        base: { cases: sides.base ?? every() },
        branch: { cases: sides.branch ?? every() },
        truth: sides.truth === undefined ? undefined : { cases: sides.truth },
        ledger: {},
        tier: "S",
        real: false,
      }),
    );
  const without = (name: string) => {
    const { [name]: _left, ...rest } = every();
    return rest;
  };
  const first = CASES[0]!.name;
  const withTruth = CASES.find((entry) => entry.truth !== undefined)!.name;

  it("passes when every case is on both sides", async () => {
    const result = await run({});
    expect(result).toMatchObject({ threw: 0, forbidden: 0, mismatched: 0 });
    expect(result.rows).toHaveLength(CASES.length);
  });

  it("makes a case that one build did not answer an error, whichever build it was", async () => {
    // Before the fix a case missing on one side was skipped: no row, no error, exit 0.
    const branchOnly = await run({ branch: without(first) });
    expect(branchOnly.threw).toBe(1);
    expect(branchOnly.problems).toEqual([{ name: first, problem: "missing:branch" }]);
    expect(branchOnly.rows).toHaveLength(CASES.length - 1);
    const baseOnly = await run({ base: without(first) });
    expect(baseOnly.problems).toEqual([{ name: first, problem: "missing:base" }]);
    const neither = await run({ base: without(first), branch: without(first) });
    expect(neither.problems).toEqual([{ name: first, problem: "missing:base+branch" }]);
  });

  it("asks truth only for the cases that have a SQL answer of their own", async () => {
    const truth = Object.fromEntries(CASES.filter((entry) => entry.truth).map((entry) => [entry.name, answer]));
    expect((await run({ truth })).threw).toBe(0);
    const { [withTruth]: _dropped, ...short } = truth;
    expect((await run({ truth: short })).problems).toEqual([{ name: withTruth, problem: "missing:truth" }]);
  });

  it("has a base and a branch function on every case (child.mjs throws on a case without one)", () => {
    for (const entry of CASES) {
      expect(typeof entry.base, entry.name).toBe("function");
      expect(typeof entry.branch, entry.name).toBe("function");
    }
  });
});

describe("equivalence printer", () => {
  const allowedNames = ["sessions.list"];

  it("prints case names and integers", () => {
    const text = formatTable({
      columns: ["base", "branch"],
      rows: [{ name: "sessions.list", cells: [3, -1] }],
      allowedNames,
    });
    expect(text).toContain("sessions.list");
    expect(text).toMatch(/3\s+-/);
    expect(formatTotals({ forbidden: 0, schemaTo: 47 })).toBe("forbidden: 0   schemaTo: 47");
  });

  it("refuses anything that is not an integer or a registered case", () => {
    const print = (name: string, cell: unknown) =>
      formatTable({ columns: ["base"], rows: [{ name, cells: [cell as number] }], allowedNames });
    expect(() => print("sessions.list", 1.5)).toThrow("not an integer");
    expect(() => print("sessions.list", "secret" as unknown as number)).toThrow("not an integer");
    expect(() => print("a project name", 1)).toThrow("not a registered case");
    expect(() => formatTotals({ "a path": 1 })).toThrow("unexpected label");
    expect(() => formatTotals({ total: "x" as unknown as number })).toThrow("not an integer");
    expect(() =>
      formatTable({ columns: ["base"], rows: [{ name: "sessions.list", cells: [1, 2] }], allowedNames }),
    ).toThrow("one cell per column");
  });
});

describe("a table or a filter keyed by case name may only name cases (RT6-L7)", () => {
  const names = CASES.map((entry) => entry.name);

  it("accepts every key the tables hold today", () => {
    expect(() =>
      assertKnownCases(
        "t",
        CASES.filter((entry) => entry.truth).map((entry) => entry.name),
      ),
    ).not.toThrow();
    expect(() => assertKnownCases("t", [])).not.toThrow();
  });

  it("refuses a key that names no case, so a renamed case cannot leave a silent gap behind", () => {
    expect(() => assertKnownCases("TRUTH", [names[0]!, "a case that was renamed"])).toThrow(
      /TRUTH names a case that does not exist: a case that was renamed/,
    );
    expect(() => assertKnownCases("ledger", ["x", "y"])).toThrow(/names cases that do not exist: x, y/);
  });

  it("holds for the ledger file and for TRUTH themselves, not only for the checks", async () => {
    const { readFileSync } = await import("node:fs");
    const ledger = JSON.parse(
      readFileSync(
        new URL("../../packages/storage/bench/equivalence/expected-differences.json", import.meta.url),
        "utf8",
      ),
    ) as Record<string, unknown>;
    expect(() => assertKnownCases("expected-differences.json", Object.keys(ledger))).not.toThrow();
  });

  it("refuses a ledger that describes a case that does not exist, in the comparison itself", async () => {
    const { compareRuns } = await import("../../packages/storage/bench/equivalence/run.mjs");
    const every = { cases: Object.fromEntries(CASES.map((entry) => [entry.name, { ids: ["a"], facts: {} }])) };
    const entry = { allowed: [], phase: 1 } as never;
    expect(() =>
      compareRuns({ base: every, branch: every, ledger: { "a renamed case": entry }, tier: "S", real: false }),
    ).toThrow(/expected-differences.json names a case that does not exist: a renamed case/);
  });

  it("selects every case without a filter and only the named ones with one, in the order of CASES", () => {
    expect(selectCases(undefined)).toBe(CASES);
    expect(selectCases([names[2]!, names[0]!]).map((entry) => entry.name)).toEqual([names[0], names[2]]);
  });

  it("refuses a filter that names an unknown case or selects nothing, instead of comparing nothing", () => {
    expect(() => selectCases(["no.such.case"])).toThrow(/--cases names a case that does not exist: no.such.case/);
    expect(() => selectCases([names[0]!, "no.such.case"])).toThrow(/no.such.case/);
    expect(() => selectCases([])).toThrow(/--cases selects no case/);
  });
});

describe("a real copy on which nothing was compared is an error (RT6-L7)", () => {
  const skipped: Projection = { ids: [], facts: { skipped: 1 } };
  const answer: Projection = { ids: ["a"], facts: {} };
  const compare = (projection: Projection, real: boolean) =>
    import("../../packages/storage/bench/equivalence/run.mjs").then(({ compareRuns }) => {
      const every = { cases: Object.fromEntries(CASES.map((entry) => [entry.name, projection])) };
      return compareRuns({ base: every, branch: every, ledger: {}, tier: "real", real });
    });

  it("throws when every selected case is empty or skipped", async () => {
    await expect(compare(skipped, true)).rejects.toThrow(/nothing was compared/);
  });

  it("still lists the empties of a synthetic run (it has its own every-tier check) and passes a real copy with data", async () => {
    expect((await compare(skipped, false)).empties).toHaveLength(CASES.length);
    expect((await compare(answer, true)).empties).toEqual([]);
  });
});

describe("a synthetic run on which a case had no row on any tier", () => {
  it("names that case, and not one that had a row on some tier", async () => {
    const { emptyOnEvery } = await import("../../packages/storage/bench/equivalence/run.mjs");
    const emptyOn = new Map([
      ["never", 3],
      ["on two", 2],
    ]);
    expect(emptyOnEvery(emptyOn, ["W", "S", "M"])).toEqual(["never"]);
  });
});

// RT7-L6: a command line that compares nothing must not exit 0 like a comparison that passed.
describe("the command line is a closed set", () => {
  const parse = (...args: string[]) =>
    import("../../packages/storage/bench/equivalence/run.mjs").then(({ parseRunArguments }) => parseRunArguments(args));
  const refused = (...args: string[]) => expect(parse(...args)).rejects;

  it("reads every flag the documented commands use", async () => {
    expect(await parse("--check", "--tier=W,S,M")).toMatchObject({ checkMode: true, tiers: ["W", "S", "M"] });
    expect(await parse()).toMatchObject({ tiers: ["S", "M"], checkMode: false, realCopy: undefined });
    expect(await parse("--tier=S", "--reveal", "someCase")).toMatchObject({ tiers: ["S"], revealCase: "someCase" });
    expect(await parse("--check", "--real-copy", "/some/copy.sqlite", "--time")).toMatchObject({
      checkMode: true,
      timeMode: true,
      realCopy: "/some/copy.sqlite",
    });
    expect(await parse("--cases=a|b", "--phase-end=2")).toMatchObject({ caseFilter: ["a", "b"], phaseEnd: 2 });
  });

  it("refuses --tier= with no value, a trailing comma and an unknown tier: no tier would be compared", async () => {
    await refused("--tier=").toThrow(/empty/);
    await refused("--tier=S,").toThrow(/--tier takes/);
    await refused("--tier=S,L").toThrow(/not L/);
  });

  it("refuses --real-copy without a path, or with a flag where the path goes: it would run on synthetic data", async () => {
    await refused("--check", "--real-copy").toThrow(/needs a value/);
    await refused("--real-copy", "--time").toThrow(/needs a value/);
    await refused("--reveal").toThrow(/needs a value/);
  });

  it("refuses --time without --real-copy: it times a copy of a real database and would otherwise do nothing", async () => {
    await refused("--time").toThrow(/--time needs --real-copy/);
    await refused("--check", "--tier=S", "--time").toThrow(/--time needs --real-copy/);
  });

  it("refuses an empty --cases=, an empty case name, a phase that is no number, and any flag it does not know", async () => {
    await refused("--cases=").toThrow(/empty/);
    await refused("--cases=a||b").toThrow(/empty case name/);
    await refused("--phase-end=two").toThrow(/phase number/);
    await refused("--phase-end=").toThrow(/empty/);
    await refused("--tier", "S").toThrow(/Unknown argument/);
    await refused("--chek").toThrow(/Unknown argument/);
    await refused("--check=1").toThrow(/Unknown argument/);
  });
});

describe("timing: a case that some build did not time is a failure, not a row that is left out", () => {
  const round = (timing: Record<string, number>) => ({
    timing: Object.fromEntries(Object.entries(timing).map(([name, medianUs]) => [name, { medianUs }])),
  });
  const untimed = (builds: Array<{ id: string; rounds: Array<ReturnType<typeof round>> }>) =>
    import("../../packages/storage/bench/equivalence/run.mjs").then((run) => run.untimedCases(builds));

  it("is empty when every case that was tried has a time on all three builds, in some round", async () => {
    const builds = ["base", "branch", "aa"].map((id) => ({
      id,
      rounds: [round({ a: 5, b: 7 }), round({ a: 6, b: -1 })],
    }));
    expect(await untimed(builds)).toEqual([]);
  });

  it("names the builds on which a case threw in every round (-1) or has no entry at all", async () => {
    const builds = [
      { id: "base", rounds: [round({ a: 5, b: 7 })] },
      { id: "branch", rounds: [round({ a: -1, b: 7 })] },
      { id: "aa", rounds: [round({ b: 7 })] },
    ];
    expect(await untimed(builds)).toEqual([{ name: "a", builds: ["branch", "aa"] }]);
  });

  it("does not ask for a case no build tried (a write case, or a read with nothing to select)", async () => {
    expect(await untimed(["base", "branch", "aa"].map((id) => ({ id, rounds: [round({ a: 5 })] })))).toEqual([]);
  });
});
