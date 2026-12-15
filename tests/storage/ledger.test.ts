// The ledger algebra (packages/storage/bench/lib/ledger.mjs, work-gates.mjs): B, the subsequence match of R2, the shape
// rules of R3 and the files in the repository. The counterexamples are the red team's of the ledger card (#659):
// sc1 a stale value authorized again by a record the history already had, sc2 its mirror, a copy pasted at the tail,
// a tombstone and a revival, a key order that differs.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  canonical,
  firstMissing,
  foldLog,
  historyProblems,
  logProblems,
} from "../../packages/storage/bench/lib/ledger.mjs";
import { LEDGER_FILES, legacyProblems } from "../../packages/storage/bench/lib/work-gates.mjs";

type Event = { to?: Record<string, unknown>; retired?: true; issue: string; reason: string };
const issue = "#659";
const up = (value: number, reason = `to ${value}`): Event => ({ to: { vmSteps: value }, issue, reason });
const tomb = (reason = "gone"): Event => ({ retired: true, issue, reason });
const table = (log: Event[], name = "search") => new Map([[name, log]]);
const judge = (versions: Event[][], head: Event[]) =>
  historyProblems(
    versions.map((log, index) => ({ label: `v${index + 1}`, sequences: table(log) })),
    table(head),
  );
const count = (_measure: string, value: unknown) => (typeof value === "number" ? undefined : "is not a number");

describe("B, the value a log ends at", () => {
  it("is the last event that has the measure, per measure", () => {
    const log: Event[] = [{ to: { rows: 40, vmSteps: 100 }, issue, reason: "born" }, up(200), up(100, "back")];
    expect(foldLog(log).values).toEqual({ rows: 40, vmSteps: 100 });
    expect(foldLog(log.slice(0, 2)).values).toEqual({ rows: 40, vmSteps: 200 });
  });

  it("starts again after the last tombstone, so a revival does not inherit the case it replaces (N-L1)", () => {
    const log: Event[] = [
      { to: { rows: 40, vmSteps: 100 }, issue, reason: "born" },
      tomb(),
      { to: { rows: 7 }, issue, reason: "back" },
    ];
    expect(foldLog(log)).toEqual({ values: { rows: 7 }, retired: false, pending: undefined });
    expect(foldLog(log.slice(0, 2))).toEqual({ values: {}, retired: true, pending: undefined });
  });

  it("carries the pending mark of the last event only: any later event ends it", () => {
    const marked = { to: { rows: 1 }, issue, reason: "waits", pending: { until: "1.8.0" } };
    expect(foldLog([marked]).pending).toEqual({ until: "1.8.0", reason: "waits", issue });
    expect(foldLog([marked, up(1)]).pending).toBeUndefined();
  });
});

describe("R2: every earlier version's log is a subsequence of the head's", () => {
  const history = [up(100, "created"), up(150, "raised"), up(100, "lowered")];

  it("accepts the log appended to, and a merge that interleaves two branches' events in their own order", () => {
    expect(judge([history.slice(0, 2), history], [...history, up(120, "next")])).toEqual([]);
    const [a, b] = [up(110, "branch a"), up(90, "branch b")];
    const main = [...history, a];
    const side = [...history, b];
    for (const merged of [
      [...history, a, b],
      [...history, b, a],
    ])
      expect(judge([main, side], merged)).toEqual([]);
  });

  it("sc1: the value cannot go back to 150 silently; the record that said so is not a new one", () => {
    // The head's last event decides B, and it is one an ancestor did not have; a copy of the old one is no event.
    expect(foldLog([...history, up(150, "raised")]).values.vmSteps).toBe(150);
    expect(logProblems("search", [...history, up(150, "raised")], count)).toEqual([
      expect.stringContaining("the same event is listed twice"),
    ]);
    expect(logProblems("search", [...history, up(150, "raised again, now for #700")], count)).toEqual([]);
  });

  it("sc1: swapping two old events fails, and so does deleting any one of them", () => {
    expect(judge([history], [history[0], history[2], history[1]] as Event[])).toEqual([
      expect.stringContaining("event 3 of v1"),
    ]);
    for (let drop = 0; drop < history.length; drop += 1)
      expect(
        judge(
          [history],
          history.filter((_, index) => index !== drop),
        ),
      ).not.toEqual([]);
  });

  it("sc2: the mirror, a stale value that returns to what an ancestor held without a record, is judged the same way", () => {
    // B is the head's last event; it equals an ancestor's B only if the head holds that ancestor's events.
    expect(
      judge(
        [[up(100, "created"), up(150, "raised")]],
        [up(100, "created"), up(150, "raised"), up(100, "a new reason")],
      ),
    ).toEqual([]);
    expect(judge([[up(100, "created"), up(150, "raised")]], [up(100, "created")])).not.toEqual([]);
  });

  it("fails a sequence that vanishes, and a tombstone is how one ends", () => {
    expect(historyProblems([{ label: "v1", sequences: table(history) }], new Map())).toEqual([
      expect.stringContaining("gone from the head"),
    ]);
    expect(judge([history], [...history, tomb()])).toEqual([]);
  });

  it("holds when the head repeats nothing, whichever way a tombstone and a revival sit among the events", () => {
    const revived = [...history, tomb(), up(70, "revived")];
    expect(judge([history, [...history, tomb()]], revived)).toEqual([]);
    expect(judge([revived], [...history, tomb()])).not.toEqual([]);
  });

  it("matches events as canonical JSON, so another key order is the same event (N-L3)", () => {
    const reordered = JSON.parse('{"reason":"to 100","issue":"#659","to":{"vmSteps":100}}') as Event;
    expect(canonical(reordered)).toBe(canonical(up(100)));
    expect(judge([[up(100)]], [reordered, up(200)])).toEqual([]);
  });

  // A seeded generator: every version of a random history is a subsequence of a random order-preserving merge of two
  // continuations of it, and the merge with one event dropped never is.
  it("holds for random histories and merges, and fails for each with one event dropped", () => {
    let state = 0x5eed;
    const random = (limit: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % limit;
    };
    for (let round = 0; round < 200; round += 1) {
      let serial = 0;
      const fresh = () => up(random(5) * 100, `event ${(serial += 1)}`);
      const base = Array.from({ length: 1 + random(5) }, fresh);
      const left = [...base, ...Array.from({ length: random(4) }, fresh)];
      const right = [...base, ...Array.from({ length: 1 + random(4) }, fresh)];
      const merged = [...base];
      let [i, j] = [base.length, base.length];
      while (i < left.length || j < right.length)
        merged.push(j >= right.length || (i < left.length && random(2) === 0) ? left[i++]! : right[j++]!);
      const versions = [base.slice(0, 1 + random(base.length)), base, left, right];
      expect(judge(versions, merged), `round ${round}`).toEqual([]);
      const dropped = random(merged.length);
      expect(
        judge(
          [merged],
          merged.filter((_, index) => index !== dropped),
        ),
        `round ${round} drop ${dropped}`,
      ).not.toEqual([]);
    }
  });

  it("matches two pointers: the position of the first event the head lacks", () => {
    expect(firstMissing([up(1), up(2)], [up(1), up(3), up(2)])).toBe(-1);
    expect(firstMissing([up(1), up(2)], [up(2), up(1)])).toBe(1);
    expect(firstMissing([], [])).toBe(-1);
  });
});

describe("R3: a log is well formed", () => {
  it("wants issue and reason on every event, counts as counts, a tombstone alone, and no field it does not know", () => {
    expect(logProblems("c", [up(1)], count)).toEqual([]);
    expect(logProblems("c", [], count)).toEqual(["c: a sequence is a non-empty list of events"]);
    expect(logProblems("c", [{ to: { vmSteps: 1 }, issue: "659", reason: " " } as Event], count)).toEqual([
      'c, event 1: needs an issue ("#n") and a reason',
    ]);
    expect(logProblems("c", [{ to: { vmSteps: "5000" }, issue, reason: "quoted" } as unknown as Event], count)).toEqual(
      ["c, event 1: vmSteps is not a number"],
    );
    expect(logProblems("c", [{ ...tomb(), to: { vmSteps: 1 } } as Event], count)).toEqual([
      "c, event 1: a tombstone has no to and no pending",
    ]);
    expect(logProblems("c", [{ ...up(1), from: 0 } as Event], count)).toEqual(['c, event 1: unknown field "from"']);
  });

  it("refuses the same event twice, even with its keys in another order (N-M1)", () => {
    const copy = JSON.parse('{"reason":"to 1","issue":"#659","to":{"vmSteps":1}}') as Event;
    expect(logProblems("c", [up(1), up(2), copy], count)).toEqual([
      "c, event 3: the same event is listed twice; a repeat needs its own reason",
    ]);
  });
});

describe("the record files of the repository", () => {
  const read = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")) as unknown;

  it.each(LEDGER_FILES.map((file) => [file.path, file] as const))(
    "%s is in the ledger format and well formed",
    (path, layout) => {
      const file = read(path);
      expect(layout.isLegacy(file)).toBe(false);
      expect(layout.problems(file)).toEqual([]);
    },
  );

  it("refuses a work baseline without its tolerance, with a band that is not one, or with a case named like a meta sequence", () => {
    const [baseline] = LEDGER_FILES;
    const file = read(baseline!.path) as Record<string, unknown>;
    const { "(tolerance)": _tolerance, ...without } = file;
    expect(baseline!.problems(without)).toEqual(["(tolerance): the ledger needs this sequence"]);
    const widened = {
      ...file,
      "(tolerance)": [{ to: { vmSteps: { factor: "2", cap: 1, slack: 1 } }, issue, reason: "x" }],
    };
    expect(baseline!.problems(widened)).toEqual(
      expect.arrayContaining([
        "(tolerance), event 1: vmSteps needs a factor (a number from 0), a cap and a slack (counts)",
      ]),
    );
    expect(baseline!.problems({ ...file, "(other)": [up(1)] })).toEqual([
      "(other): a sequence in parentheses is one of (tolerance), (measuredWith), (fixture)",
    ]);
  });
});

describe("the phase of a known violation (I-L2)", () => {
  const known = LEDGER_FILES[1]!;
  const file = JSON.parse(readFileSync(new URL(`../../${known.path}`, import.meta.url), "utf8")) as Record<
    string,
    Array<{ phase: unknown }>
  >;
  const withPhase = (phase: unknown) => {
    const [name, entries] = Object.entries(file)[0]!;
    return { ...file, [name]: [{ ...entries[0]!, phase }, ...entries.slice(1)] };
  };

  it("refuses a phase beyond the last one, which no phase would ever end, and one that is not an integer", () => {
    expect(known.problems(withPhase(3))).toEqual([]);
    expect(known.problems(withPhase(99))).toEqual([expect.stringContaining("beyond the last phase")]);
    expect(known.problems(withPhase("3"))).toEqual([expect.stringContaining("has no phase")]);
  });
});

describe("a branch that forked before the ledger format (N-M5)", () => {
  const head = table([up(100, "kept"), up(150, "the line's own")]);
  const legacy = (reason: string) => ({ sequence: "search", measure: "vmSteps", to: 100, issue, reason });

  it("must find every record's reason among the head's events", () => {
    expect(legacyProblems([legacy("kept")], head)).toEqual([]);
    expect(legacyProblems([legacy("the branch's own")], head)).toEqual([
      expect.stringContaining("search: a record of the earlier format (vmSteps -> 100, #659) is not an event"),
    ]);
    expect(
      legacyProblems([{ sequence: "old", retired: true, issue, reason: "gone" }], new Map([["old", [tomb()]]])),
    ).toEqual([]);
    expect(legacyProblems([{ sequence: "old", retired: true, issue, reason: "gone" }], head)).not.toEqual([]);
  });
});
