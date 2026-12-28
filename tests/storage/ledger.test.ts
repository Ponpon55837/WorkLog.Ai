// The ledger algebra (packages/storage/bench/lib/ledger.mjs, work-gates.mjs): B, R2a (every earlier event is kept), R2b
// (the events no later event was written knowing agree), the shape rules of R3 and the files in the repository. The
// counterexamples are the red team's of the ledger card (#659) and the advisor's (adv-ledger3, 5.2): sc1 a stale value
// authorized again by a record the history already had, its mirror, a copy pasted at the tail, a tombstone and a
// revival, a key order that differs; the merge order that decided the value (external 1); a log that no append could
// repair (a repeated event, a malformed one, [x,y] against [y,x]).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  PENDING,
  canonical,
  eventProblems,
  foldLog,
  historyProblems,
  isValid,
  logProblems,
  logShapeProblems,
  valueConflicts,
} from "../../packages/storage/bench/lib/ledger.mjs";
import {
  LEDGER_FILES,
  fold,
  foldExcuse,
  foldTier,
  legacyProblems,
  scopeOf,
} from "../../packages/storage/bench/lib/work-gates.mjs";

type Event = { to?: Record<string, unknown>; retired?: true; issue: string; reason: string };
type Log = Event[];
const issue = "#659";
const move = (measure: string, value: number, reason = `${measure} ${value}`): Event => ({
  to: { [measure]: value },
  issue,
  reason,
});
const up = (value: number, reason = `to ${value}`): Event => move("vmSteps", value, reason);
const tomb = (reason = "gone"): Event => ({ retired: true, issue, reason });
const table = (log: Log, name = "search") => new Map([[name, log]]);
const versionsOf = (logs: Log[]) => logs.map((log, index) => ({ label: `v${index + 1}`, sequences: table(log) }));
/** Every value is acceptable: the events are judged by their shape alone. */
const anyValue = () => undefined;
/** valid(s, e) for a sequence that holds any value: the event is well formed. */
const structural = (_sequence: string, event: unknown) => isValid(event, anyValue);
const foldAny = (log: unknown) => foldLog(log, anyValue);
/** The problems of `head` against earlier versions of one sequence (R2a and R2b, every event valid). */
const judge = (versions: Log[], head: Log) => historyProblems(versionsOf(versions), table(head), structural);
const count = (_measure: string, value: unknown) => (typeof value === "number" ? undefined : "is not a number");
/** What is left of a log in B: the values of its valid events. */
const stateOf = (log: Log) => foldLog(log, count).values;

describe("B, the value a log ends at", () => {
  it("is the last event that has the measure, per measure", () => {
    const log: Log = [{ to: { rows: 40, vmSteps: 100 }, issue, reason: "born" }, up(200), up(100, "back")];
    expect(foldAny(log).values).toEqual({ rows: 40, vmSteps: 100 });
    expect(foldAny(log.slice(0, 2)).values).toEqual({ rows: 40, vmSteps: 200 });
  });

  it("starts again after the last tombstone, so a revival does not inherit the case it replaces (N-L1)", () => {
    const log: Log = [
      { to: { rows: 40, vmSteps: 100 }, issue, reason: "born" },
      tomb(),
      { to: { rows: 7 }, issue, reason: "back" },
    ];
    expect(foldAny(log)).toEqual({ values: { rows: 7 }, retired: false, pending: undefined });
    expect(foldAny(log.slice(0, 2))).toEqual({ values: {}, retired: true, pending: undefined });
  });

  it("carries the pending mark of the last valid event only: any later valid event ends it", () => {
    const marked = { to: { rows: 1 }, issue, reason: "waits", pending: { until: "1.8.0" } };
    expect(foldAny([marked]).pending).toEqual({ until: "1.8.0", reason: "waits", issue });
    expect(foldAny([marked, up(1)]).pending).toBeUndefined();
    expect(foldAny([marked, { to: { rows: 2 }, issue, reason: "" }]).pending).toEqual({
      until: "1.8.0",
      reason: "waits",
      issue,
    });
  });

  it("skips an invalid event: it is in the log and sets no value, a tombstone included (I-H1 b)", () => {
    const bad = { to: { vmSteps: "5000" }, issue, reason: "quoted" } as unknown as Event;
    expect(stateOf([up(100), bad])).toEqual({ vmSteps: 100 });
    expect(stateOf([up(100), bad, up(150, "the correction")])).toEqual({ vmSteps: 150 });
    expect(foldAny([up(100), { retired: true, issue: "659", reason: "no hash" } as unknown as Event]).retired).toBe(
      false,
    );
    expect(eventProblems(bad, count)).toEqual(["vmSteps is not a number"]);
  });
});

describe("R2a: every event of an earlier version is in the head", () => {
  const history = [up(100, "created"), up(150, "raised"), up(100, "lowered")];

  it("accepts the log appended to, and names the first event of an earlier version the head lacks", () => {
    expect(judge([history.slice(0, 2), history], [...history, up(120, "next")])).toEqual([]);
    expect(judge([history], [history[0]!, history[2]!])).toEqual([expect.stringContaining("event 2 of v1")]);
    expect(
      judge([[move("vmSteps", 1), move("rows", 2)]], [move("vmSteps", 1), move("rows", 3), move("rows", 2)]),
    ).toEqual([expect.stringContaining("rows is 3")]);
    expect(judge([[]], [])).toEqual([]);
  });

  it("(a) takes an earlier version as its distinct events: [a, b, b] is held by [a, b]", () => {
    const [a, b] = [up(1, "a"), up(2, "b")];
    expect(judge([[a, b, b]], [a, b])).toEqual([]);
    expect(logShapeProblems("search", [a, b, b])).toEqual([expect.stringContaining("the same event is listed twice")]);
    expect(logShapeProblems("search", [a, b])).toEqual([]);
  });

  it("sc1: deleting any one event of an earlier version fails", () => {
    for (let drop = 0; drop < history.length; drop += 1)
      expect(
        judge(
          [history],
          history.filter((_, index) => index !== drop),
        ),
      ).not.toEqual([]);
  });

  it("sc1: the value cannot go back to 150 silently; the record that said so is not a new one", () => {
    // The head's last event decides B, and it is one an ancestor did not have; a copy of the old one is no event.
    expect(stateOf([...history, up(150, "raised")]).vmSteps).toBe(150);
    expect(logShapeProblems("search", [...history, up(150, "raised")])).toEqual([
      expect.stringContaining("the same event is listed twice"),
    ]);
    expect(logProblems("search", [...history, up(150, "raised again, now for #700")], count)).toEqual([]);
  });

  it("sc2: the mirror, a stale value that returns to what an ancestor held with a record of its own, is judged the same way", () => {
    expect(
      judge(
        [[up(100, "created"), up(150, "raised")]],
        [up(100, "created"), up(150, "raised"), up(100, "a new reason")],
      ),
    ).toEqual([]);
    expect(judge([[up(100, "created"), up(150, "raised")]], [up(100, "created")])).not.toEqual([]);
  });

  it("fails a sequence that vanishes, and a tombstone is how one ends", () => {
    expect(historyProblems([{ label: "v1", sequences: table(history) }], new Map(), structural)).toEqual([
      expect.stringContaining("gone from the head"),
    ]);
    expect(judge([history], [...history, tomb()])).toEqual([]);
  });

  it("holds when a tombstone and a revival sit among the events, and fails the revival taken away", () => {
    const revived = [...history, tomb(), up(70, "revived")];
    expect(judge([history, [...history, tomb()]], revived)).toEqual([]);
    expect(judge([revived], [...history, tomb()])).not.toEqual([]);
  });

  it("matches events as canonical JSON, so another key order is the same event (N-L3)", () => {
    const reordered = JSON.parse('{"reason":"to 100","issue":"#659","to":{"vmSteps":100}}') as Event;
    expect(canonical(reordered)).toBe(canonical(up(100)));
    expect(judge([[up(100)]], [reordered, up(200)])).toEqual([]);
  });
});

describe("R2b: the events no later event was written knowing agree on the value", () => {
  const created = up(100, "created");

  it("external 1: [c, a, b] and [c, b, a] against the branches [c, a] and [c, b] are red; one event that states the value makes both green", () => {
    const [a, b] = [up(130, "branch a"), up(80, "branch b")];
    const sides = [
      [created, a],
      [created, b],
    ];
    for (const merged of [
      [created, a, b],
      [created, b, a],
    ]) {
      expect(judge(sides, merged)).toEqual([expect.stringContaining("no later event was written knowing it")]);
      const decided = [...merged, up(110, "merged: measured again")];
      expect(judge(sides, decided)).toEqual([]);
      expect(stateOf(decided).vmSteps).toBe(110);
    }
  });

  it("a new event ahead of an older event of another value is red (the old one never knew it); of the same value it is green", () => {
    const [old, fresh] = [up(130, "old"), up(80, "new")];
    expect(judge([[created, old]], [created, fresh, old])).toEqual([expect.stringContaining("vmSteps")]);
    expect(judge([[created, old]], [created, up(130, "same value, new reason"), old])).toEqual([]);
  });

  it("moves of different measures merge in either order; two sides that end on one value need no event", () => {
    const base: Event = { to: { vmSteps: 100, rows: 5 }, issue, reason: "created" };
    const [steps, rows] = [move("vmSteps", 120, "the line's steps"), move("rows", 7, "the card's rows")];
    for (const merged of [
      [base, steps, rows],
      [base, rows, steps],
    ])
      expect(
        judge(
          [
            [base, steps],
            [base, rows],
          ],
          merged,
        ),
      ).toEqual([]);
    const [one, other] = [up(90, "one way"), up(90, "another way")];
    for (const merged of [
      [created, one, other],
      [created, other, one],
    ])
      expect(
        judge(
          [
            [created, one],
            [created, other],
          ],
          merged,
        ),
      ).toEqual([]);
  });

  it("a side that holds the other is green; the same events in another order are not", () => {
    const [a, b] = [up(130, "a"), up(80, "b")];
    expect(judge([[created, a]], [created, a, b])).toEqual([]);
    expect(judge([[created, a, b]], [created, a, b])).toEqual([]);
    expect(judge([[created, a, b]], [created, b, a])).toEqual([expect.stringContaining("vmSteps")]);
  });

  it("sc1, E1c, E1d: two old events swapped are red, also through an earlier version that listed a copy; a deletion hidden in an earlier version is still red", () => {
    const history = [up(100, "created"), up(150, "raised"), up(100, "lowered")];
    expect(judge([history], [history[0]!, history[2]!, history[1]!])).toEqual([expect.stringContaining("vmSteps")]);
    const [high, low] = [up(15_000, "up"), up(5_000, "down")];
    expect(judge([[high, low]], [low, high])).toEqual([expect.stringContaining("vmSteps")]);
    // E1c: a red version in the history (the event twice) does not make the swap an authorization.
    expect(
      judge(
        [
          [high, low],
          [high, low, high],
        ],
        [low, high],
      ),
    ).toEqual([expect.stringContaining("vmSteps")]);
    // E1d: a red version that dropped an event is no excuse for the head that keeps it dropped; putting it back is.
    expect(judge([[high, low], [high]], [high])).toEqual([expect.stringContaining("event 2 of v1")]);
    expect(judge([[high, low], [high]], [high, low])).toEqual([]);
  });

  it("(c) [a, x, y] against [a, y, x]: the head alone is red either way, one appended event makes it green, other measures need none", () => {
    const [a, x, y] = [up(100, "a"), up(130, "x"), up(80, "y")];
    const sides = [
      [a, x, y],
      [a, y, x],
    ];
    for (const head of sides) {
      expect(judge(sides, head)).toEqual([expect.stringContaining("no later event was written knowing it")]);
      expect(judge(sides, [...head, up(110, "z")])).toEqual([]);
    }
    const [steps, rows] = [move("vmSteps", 130, "x"), move("rows", 80, "y")];
    expect(
      judge(
        [
          [a, steps, rows],
          [a, rows, steps],
        ],
        [a, steps, rows],
      ),
    ).toEqual([]);
  });

  it("a tombstone against a move: red in either order, green once an event after both decides", () => {
    const [moved, gone] = [up(130, "the card moves it"), tomb("the line retires it")];
    const sides = [
      [created, moved],
      [created, gone],
    ];
    for (const merged of [
      [created, moved, gone],
      [created, gone, moved],
    ]) {
      expect(judge(sides, merged)).not.toEqual([]);
      expect(judge(sides, [...merged, { to: { vmSteps: 90 }, issue, reason: "back, measured" }])).toEqual([]);
    }
  });

  // M1 (rt-ledger-impl2): B's mark is the last valid event's, so every event states it, as it states `to` for a measure.
  it("pending is a value of R2b: a branch that sets the mark against one that does not is red in either merge order", () => {
    const marked: Event & { pending: { until: string } } = {
      to: { vmSteps: 90 },
      pending: { until: "1.8.0" },
      issue,
      reason: "below its band until the work lands",
    };
    const other = move("rows", 6, "another branch");
    const sides = [
      [created, marked],
      [created, other],
    ];
    for (const merged of [
      [created, marked, other],
      [created, other, marked],
    ]) {
      const problems = judge(sides, merged);
      expect(problems).toEqual([expect.stringContaining(`${PENDING} is`)]);
      expect(valueConflicts(versionsOf(sides), table(merged), structural).map(({ measure }) => measure)).toEqual([
        PENDING,
      ]);
      // One event after both, with no mark, covers them and ends it; B has no mark whichever the order was.
      const decided = [...merged, move("vmSteps", 90, "re-recorded: the mark ends")];
      expect(judge(sides, decided)).toEqual([]);
      expect(foldAny(decided).pending).toBeUndefined();
    }
  });

  it("pending: two marks that differ are red, no marks need no event, and a tombstone states none", () => {
    const mark = (reason: string, until = "1.8.0") => ({ ...move("vmSteps", 90, reason), pending: { until } });
    const [a, b] = [mark("a"), mark("b")];
    const sides = [
      [created, a],
      [created, b],
    ];
    // B's mark carries the last event's reason, so two marks with other reasons are two values.
    expect(judge(sides, [created, a, b])).toEqual([expect.stringContaining(PENDING)]);
    expect(judge(sides, [created, a, b, up(95, "decided")])).toEqual([]);
    const [plain, other] = [up(95, "one"), up(96, "two")];
    expect(
      judge(
        [
          [created, plain],
          [created, other],
        ],
        [created, plain, other],
      ).filter((problem) => problem.includes(PENDING)),
    ).toEqual([]);
    // A tombstone states no mark, so a mark set on the other side is a difference.
    expect(
      valueConflicts(
        versionsOf([
          [created, a],
          [created, tomb()],
        ]),
        table([created, a, tomb()]),
        structural,
      ).map(({ measure }) => measure),
    ).toContain(PENDING);
  });

  it("is one function for the check and the writer: valueConflicts names the sequence and measure the next event owes", () => {
    const [a, b] = [up(130, "a"), up(80, "b")];
    const conflicts = valueConflicts(
      versionsOf([
        [created, a],
        [created, b],
      ]),
      table([created, a, b]),
      structural,
    );
    expect(conflicts.map(({ sequence, measure, index }) => [sequence, measure, index])).toEqual([
      ["search", "vmSteps", 1],
    ]);
  });

  it("an event valid() rejects is not a measure's value and decides nothing", () => {
    const bad = { to: { vmSteps: "5000" }, issue, reason: "quoted" } as unknown as Event;
    const valid = (_sequence: string, event: unknown) => eventProblems(event, count).length === 0;
    expect(valueConflicts(versionsOf([[created, up(130, "a")]]), table([created, bad, up(130, "a")]), valid)).toEqual(
      [],
    );
  });
});

describe("a log that no append could repair now can be (I-H1)", () => {
  const bad = { to: { vmSteps: -1 }, issue, reason: "a typo" } as Event;
  const countNonNegative = (_measure: string, value: unknown) =>
    Number.isSafeInteger(value) && (value as number) >= 0 ? undefined : "is not a count";

  it("(b) a malformed event in the history stays and is inert; a correction is a new event, and the in-place edit fails R2a", () => {
    const history = [up(100, "created"), bad];
    expect(foldLog(history, countNonNegative).values).toEqual({ vmSteps: 100 });
    // R3 refuses it as a new event (eventProblems); once an ancestor holds it, it is not judged again (the files test).
    expect(eventProblems(bad, countNonNegative)).toEqual(["vmSteps is not a count"]);
    const kept = [...history, up(150, "the typo corrected")];
    expect(judge([history], kept)).toEqual([]);
    expect(foldLog(kept, countNonNegative).values).toEqual({ vmSteps: 150 });
    const inPlace = [up(100, "created"), up(120, "a typo, corrected in place")];
    expect(judge([history], inPlace)).toEqual([expect.stringContaining("event 2 of v1")]);
  });

  it("valid() tightened: events that fail it turn inert, and the completeness check turns red instead of the old value standing", () => {
    const [baseline] = LEDGER_FILES;
    const file = JSON.parse(readFileSync(new URL(`../../${baseline!.path}`, import.meta.url), "utf8")) as Record<
      string,
      Event[]
    >;
    expect(baseline!.problems(file)).toEqual([]);
    const tolerance = file["(tolerance)"]![0]!;
    const widened = { ...tolerance, to: { ...tolerance.to, vmSteps: { factor: -1, cap: 1, slack: 1 } } };
    // The band of vmSteps is no longer a band: the event is invalid, so B(tolerance, vmSteps) is gone with it.
    const valid = baseline!.valid(file);
    expect(valid("(tolerance)", tolerance)).toBe(true);
    expect(valid("(tolerance)", widened)).toBe(false);
    expect(baseline!.problems({ ...file, "(tolerance)": [widened] })).toContain("(tolerance): no band for vmSteps");
  });

  it("(a)–(c) repair: a seeded run of random histories, a repair by appending, stability and authorization", () => {
    let state = 0x7e57;
    const random = (limit: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % limit;
    };
    const measures = ["vmSteps", "rows"];
    // K by its definition: the events a version lists before e, intersected over the versions that hold e.
    const known = (versions: Log[], head: Log) => {
      const out = new Map<string, Set<string> | undefined>();
      for (const version of [...versions, head]) {
        const prefix = new Set<string>();
        const seen = new Set<string>();
        for (const event of version) {
          const key = canonical(event);
          if (seen.has(key)) continue;
          seen.add(key);
          const before = new Set(prefix);
          const was = out.get(key);
          out.set(key, was === undefined ? before : new Set([...was].filter((other) => before.has(other))));
          prefix.add(key);
        }
      }
      return out;
    };
    const stateIn = (log: Log, measure: string) => {
      const distinct = [...new Map(log.map((event) => [canonical(event), event])).values()];
      return distinct.reduce<string | undefined>((value, event) => {
        if (event.retired) return undefined;
        return measure in (event.to ?? {}) ? canonical(event.to![measure]) : value;
      }, undefined);
    };
    let conflicted = 0;
    let authorized = 0;
    for (let round = 0; round < 400; round += 1) {
      let serial = 0;
      const pool: Log = Array.from({ length: 2 + random(6) }, () =>
        random(7) === 0
          ? tomb(`gone ${(serial += 1)}`)
          : move(measures[random(2)]!, random(4) * 10, `event ${(serial += 1)}`),
      );
      const pick = () => pool.filter(() => random(3) > 0).sort(() => random(3) - 1);
      const versions: Log[] = Array.from({ length: 1 + random(4) }, pick).filter((log) => log.length > 0);
      // Repair: put back what the versions had and the head lacks, drop the repeats, then state each red measure.
      const held = new Map<string, Event>();
      for (const version of [...versions, pick()]) for (const event of version) held.set(canonical(event), event);
      let head: Log = [...held.values()];
      const red = valueConflicts(versionsOf(versions), table(head), structural);
      // The definition, event by event: an event whose value is not B and that no event of E_m covers.
      const order0 = known(versions, head);
      const expected = new Set<string>();
      for (const measure of measures) {
        const own = head.filter((event) => event.retired || measure in (event.to ?? {}));
        if (!head.some((event) => measure in (event.to ?? {}))) continue;
        const valueOf = (event: Event) => (event.retired ? "gone" : canonical(event.to![measure]));
        for (const event of own)
          if (
            valueOf(event) !== valueOf(own.at(-1)!) &&
            !own.some((other) => order0.get(canonical(other))?.has(canonical(event)))
          )
            expected.add(`${measure}:${head.indexOf(event)}`);
      }
      expect(new Set(red.map(({ measure, index }) => `${measure}:${index}`)), `oracle, round ${round}`).toEqual(
        expected,
      );
      conflicted += red.length;
      if (red.length > 0) {
        const to: Record<string, number> = {};
        for (const { measure } of red) to[measure] = random(4) * 10 + 5;
        head = [...head, { to, issue, reason: `decided ${round}` }];
      }
      expect(judge(versions, head), `repair, round ${round}`).toEqual([]);
      // Stability: another event, on any measures, leaves it green.
      const more: Log = [...head, move(measures[random(2)]!, random(4) * 10 + 7, `more ${round}`)];
      expect(judge(versions, more), `stability, round ${round}`).toEqual([]);
      // Authorization: a measure whose B moved from an earlier version has an event that version did not have, and it
      // says the head's value, after the version's own last event for the measure.
      const order = known(versions, head);
      for (const version of versions)
        for (const measure of measures) {
          const was = stateIn(version, measure);
          const now = stateIn(head, measure);
          if (was === now) continue;
          const mine = new Set(version.map(canonical));
          const own = head.filter((event) => event.retired || measure in (event.to ?? {}));
          const lastOfVersion = version.filter((event) => event.retired || measure in (event.to ?? {})).at(-1);
          const authorizing = own.filter(
            (event) =>
              !mine.has(canonical(event)) &&
              (event.retired ? undefined : canonical(event.to![measure])) === now &&
              (lastOfVersion === undefined || order.get(canonical(event))?.has(canonical(lastOfVersion))),
          );
          expect(authorizing.length, `authorization, round ${round}, ${measure}`).toBeGreaterThan(0);
          authorized += 1;
        }
    }
    // The run is not empty: it met conflicts to repair and moved values to authorize.
    expect(conflicted).toBeGreaterThan(100);
    expect(authorized).toBeGreaterThan(100);
  });
});

// L5 (rt-ledger-impl2): the seeded run above builds its versions from one pool of valid, distinct events and so could no
// longer tell R2a from nothing, nor meet the two inputs that broke H1. This one has invalid events and repeats in the
// pool, marks (pending) among the events, and asks the reverse of R2a too: drop any one event an earlier version holds
// and the head is red.
describe("a seeded run with invalid and repeated events, marks, and every event dropped in turn (L5)", () => {
  it("an invalid event or a repeat decides nothing, a repair by appending is green, and dropping any held event is red", () => {
    let state = 0x15eed;
    const random = (limit: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % limit;
    };
    const measures = ["vmSteps", "rows"];
    const valid = (_sequence: string, event: unknown) => eventProblems(event, count).length === 0;
    let dropped = 0;
    let inert = 0;
    let marks = 0;
    for (let round = 0; round < 300; round += 1) {
      let serial = 0;
      const pool: Log = Array.from({ length: 3 + random(6) }, () => {
        const kind = random(10);
        const reason = `event ${(serial += 1)}`;
        if (kind === 0) return tomb(reason);
        // Not valid: a reason that is empty, or a value that is no count.
        if (kind === 1) return { to: { vmSteps: 1 + random(9) }, issue, reason: " " };
        if (kind === 2) return { to: { rows: "7" }, issue, reason } as unknown as Event;
        const event = move(measures[random(2)]!, random(4) * 10, reason);
        return kind === 3 ? ({ ...event, pending: { until: "1.8.0" } } as Event) : event;
      });
      const pick = () => {
        const chosen = pool.filter(() => random(3) > 0).sort(() => random(3) - 1);
        // A repeat: an event listed twice in one version.
        return random(4) === 0 && chosen.length > 0 ? [...chosen, chosen[random(chosen.length)]!] : chosen;
      };
      const versions: Log[] = Array.from({ length: 1 + random(4) }, pick).filter((log) => log.length > 0);
      const held = new Map<string, Event>();
      for (const version of [...versions, pick()]) for (const event of version) held.set(canonical(event), event);
      let head: Log = [...held.values()];
      const check = (log: Log) => historyProblems(versionsOf(versions), table(log), valid);
      const red = valueConflicts(versionsOf(versions), table(head), valid);
      // An event that is not valid is in no conflict, whichever its place.
      for (const { event } of red)
        expect(valid("search", event), `round ${round}: an invalid event conflicts`).toBe(true);
      if (red.length > 0) {
        const to: Record<string, number> = {};
        for (const { measure } of red) if (measure !== PENDING) to[measure] = random(4) * 10 + 5;
        if (Object.keys(to).length === 0) to.vmSteps = random(4) * 10 + 5;
        head = [...head, { to, issue, reason: `decided ${round}` }];
      }
      expect(check(head), `repair, round ${round}`).toEqual([]);
      marks += head.filter((event) => "pending" in event).length;
      // An invalid event sets no value, a mark included: B is that of the valid events alone.
      expect(stateOf(head), `B, round ${round}`).toEqual(stateOf(head.filter((event) => valid("search", event))));
      expect(foldLog(head, count).pending, `mark, round ${round}`).toEqual(
        foldLog(
          head.filter((event) => valid("search", event)),
          count,
        ).pending,
      );
      inert += head.filter((event) => !valid("search", event)).length;
      // A repeat of an event is the same event: R2 is unchanged, and R3 names it.
      const repeated = [...head, head[random(head.length)]!];
      expect(check(repeated), `repeat, round ${round}`).toEqual([]);
      expect(logShapeProblems("search", repeated), `repeat in R3, round ${round}`).not.toEqual([]);
      // R2a in reverse: leaving out any one event an earlier version holds is red, valid or not.
      for (const event of new Set(versions.flat().map(canonical))) {
        expect(
          check(head.filter((other) => canonical(other) !== event)),
          `dropping ${event}, round ${round}`,
        ).not.toEqual([]);
        dropped += 1;
      }
    }
    expect(dropped).toBeGreaterThan(500);
    expect(inert).toBeGreaterThan(100);
    expect(marks).toBeGreaterThan(50);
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
    expect(logShapeProblems("c", [up(1), up(2), copy])).toEqual([
      "c, event 3: the same event is listed twice; a repeat needs its own reason",
    ]);
  });
});

describe("the record files of the repository", () => {
  const read = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")) as unknown;
  // The rules ask the shape of new events only, and a ledger takes no event back: this one, whose `to` is a bare hash,
  // reached the history before it was judged and stays there without effect. The event after it states the value.
  const malformed = canonical({
    to: "b355c3ebbad5608a5eb0c06f20790630",
    issue,
    reason:
      "The hash of the seeded data: the previous version of phase 2 had moved it, and keeping every derived fact once changed the derived tables in it again.",
  });
  const isMalformedHistory = (sequence: string, event: unknown) =>
    sequence === "(fixture)" && canonical(event) === malformed;

  it.each(LEDGER_FILES.map((file) => [file.path, file] as const))(
    "%s is in the ledger format and well formed",
    (path, layout) => {
      const file = read(path);
      expect(layout.isLegacy(file)).toBe(false);
      expect(layout.problems(file)).toEqual([]);
      expect(layout.newEventProblems(file, isMalformedHistory)).toEqual([]);
    },
  );

  it("corrects the malformed event of (fixture) by a later one, and excuses no other event", () => {
    const [baseline] = LEDGER_FILES;
    const file = read(baseline!.path) as Record<string, Log>;
    const log = file["(fixture)"]!;
    const at = log.findIndex((event) => isMalformedHistory("(fixture)", event));
    const correction = log[at + 1];
    expect(baseline!.valid(file)("(fixture)", correction)).toBe(true);
    expect(fold("(fixture)", log.slice(0, at + 2)).values).toEqual(correction!.to);

    const event = log[at]!;
    const reworded = { ...event, reason: `${event.reason} ` };
    expect(baseline!.newEventProblems({ ...file, "(fixture)": [...log, reworded] }, isMalformedHistory)).toEqual([
      expect.stringContaining(`(fixture), event ${log.length + 1}: `),
    ]);
    expect(baseline!.newEventProblems({ ...file, search: [event] }, isMalformedHistory)).toEqual([
      expect.stringContaining("search, event 1: "),
    ]);
  });

  it("refuses a meta sequence whose events are all invalid: B reads nothing from it (the CI run that found (fixture) read as undefined)", () => {
    const [baseline] = LEDGER_FILES;
    const file = read(baseline!.path) as Record<string, unknown>;
    const notAHash = [{ to: { fixture: "x", sessions: 5000 }, issue, reason: "x" }];
    expect(baseline!.problems({ ...file, "(fixture)": notAHash })).toEqual([
      "(fixture): no value for fixture",
      "(fixture): no value for sessions",
    ]);
    const noSqlite = [{ to: { node: "v26.15.1" }, issue, reason: "x" }];
    expect(baseline!.problems({ ...file, "(measuredWith)": noSqlite })).toEqual([
      "(measuredWith): no value for sqlite",
    ]);
  });

  it("refuses a work baseline without its tolerance, with a band that is not one, or with a case named like a meta sequence", () => {
    const [baseline] = LEDGER_FILES;
    const file = read(baseline!.path) as Record<string, unknown>;
    const { "(tolerance)": _tolerance, ...without } = file;
    expect(baseline!.problems(without)).toEqual(["(tolerance): the ledger needs this sequence"]);
    const widened = {
      ...file,
      "(tolerance)": [{ to: { vmSteps: { factor: "2", cap: 1, slack: 1 } }, issue, reason: "x" }],
    };
    expect(baseline!.newEventProblems(widened, isMalformedHistory)).toEqual([
      "(tolerance), event 1: vmSteps needs a factor (a number from 0), a cap and a slack (counts)",
    ]);
    expect(baseline!.problems(widened)).toContain("(tolerance): no band for vmSteps");
    expect(baseline!.problems({ ...file, "(other)": [up(1)] })).toEqual([
      "(other): a sequence in parentheses is one of (tolerance), (measuredWith), (fixture)",
    ]);
  });

  it("judges only the events no ancestor holds, so one that got into the history is not asked for again", () => {
    const [baseline] = LEDGER_FILES;
    const file = read(baseline!.path) as Record<string, unknown>;
    const bad = { to: { vmSteps: "5000" }, issue, reason: "quoted" };
    const withBad = { ...file, search: [bad] };
    expect(baseline!.newEventProblems(withBad, isMalformedHistory)).toEqual([
      expect.stringContaining('search, event 1: vmSteps "5000" is not a count'),
    ]);
    expect(
      baseline!.newEventProblems(
        withBad,
        (name, event) => isMalformedHistory(name, event) || (name === "search" && canonical(event) === canonical(bad)),
      ),
    ).toEqual([]);
  });
});

// H1 (rt-ledger-impl2): the validity of an event was asked two ways, per sequence by R3 and over every sequence at once
// by B and R2b, so an event R3 refuses (a count where a band belongs) took effect once an ancestor held it. Now one
// predicate, valid(s, e), is asked by all three; this runs every kind of sequence against a grid of events.
describe("valid(s, e) is one predicate for R3, B and R2b (H1)", () => {
  const read = (path: string) => JSON.parse(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")) as unknown;
  const values: unknown[] = [0, 7, -1, "5000", null, true, "0".repeat(32), "v26.15.1", { factor: 1, cap: 1, slack: 1 }];
  const measures = [
    ...["executions", "rows", "bytes", "vmSteps", "changes", "appliesToUnits", "ftsSegments", "aggregatedRows"],
    ...["result", "node", "sqlite", "fixture", "sessions", "phase", "onlyAt"],
  ];
  const candidates = [
    ...measures.flatMap((measure) =>
      values.map((value) => move(measure, value as number, `${measure} ${String(value)}`)),
    ),
    ...values.map((value) => ({ ...up(1, "a mark"), pending: value }) as unknown as Event),
  ];
  type Table = Record<string, unknown>;
  /** The file with `event` appended to the sequence `name`: a case's log, or an excuse's or tier's inside an entry. */
  const withEvent = (file: Table, name: string, event: Event): Table => {
    if (Array.isArray(file[name])) return { ...file, [name]: [...(file[name] as Event[]), event] };
    const copy = structuredClone(file) as Table;
    for (const [caseName, entries] of Object.entries(copy))
      for (const entry of entries as Array<{ gate: string; excuse: Event[]; at?: Record<string, Event[]> }>) {
        if (name === `${caseName} (${entry.gate})`) entry.excuse.push(event);
        for (const tier of Object.keys(entry.at ?? {}))
          if (name === `${caseName} (${entry.gate}) at ${tier}`) entry.at![tier]!.push(event);
      }
    return copy;
  };
  /** B of the sequence `name` in the file's own kind. */
  const foldOf = (name: string, log: Event[]) => {
    const tier = / \((\w+)\) at \w+$/.exec(name);
    if (tier) return foldTier(tier[1]!, log);
    return / \(\w+\)$/.test(name) && !name.startsWith("(") ? foldExcuse(log) : fold(name, log);
  };

  it.each(LEDGER_FILES.map((layout) => [layout.path, layout] as const))(
    "%s: what R3 refuses is inert in B and in R2b, and what it accepts is not",
    (path, layout) => {
      const file = read(path) as Table;
      const names = [...layout.sequences(file).keys()];
      const chosen = [
        ...names.filter((name) => name.startsWith("(")),
        ...names.filter((name) => !name.startsWith("(")).slice(0, 2),
      ];
      const own = (sequences: Map<string, Event[]>, name: string) => new Map([[name, sequences.get(name)!]]);
      let refused = 0;
      let accepted = 0;
      for (const name of chosen) {
        const log = layout.sequences(file).get(name)!;
        const was = foldOf(name, log);
        for (const event of candidates) {
          const head = withEvent(file, name, event);
          const r3 =
            layout.newEventProblems(head, (sequence, held) => !(sequence === name && held === event)).length === 0;
          const valid = layout.valid(head)(name, event);
          expect(valid, `${name} ${canonical(event)}`).toBe(r3);
          if (valid) {
            accepted += 1;
            continue;
          }
          expect(foldOf(name, layout.sequences(head).get(name)!), `${name} ${canonical(event)} in B`).toEqual(was);
          const conflicts = valueConflicts(
            [{ label: "v1", sequences: own(layout.sequences(file), name) }],
            own(layout.sequences(head), name),
            layout.valid(head),
          );
          expect(
            conflicts.filter((conflict) => conflict.index === log.length),
            `${name} ${canonical(event)} in R2b`,
          ).toEqual([]);
          refused += 1;
        }
      }
      // The grid has both kinds of event in every file, so neither side of the equivalence is empty.
      expect(refused).toBeGreaterThan(100);
      expect(accepted).toBeGreaterThan(0);
    },
  );
});

describe("the excuse of a known violation (I-L2): its phase and tier are events of a sequence", () => {
  const known = LEDGER_FILES[1]!;
  const file = JSON.parse(readFileSync(new URL(`../../${known.path}`, import.meta.url), "utf8")) as Record<
    string,
    Array<{ excuse: Event[]; gate: string; at: Record<string, Event[]> }>
  >;
  const [name, entries] = Object.entries(file)[0]!;
  const withExcuse = (excuse: unknown[]) => ({ ...file, [name]: [{ ...entries[0]!, excuse }, ...entries.slice(1)] });
  const phaseEvent = (phase: unknown, reason = "moved") => ({ to: { phase }, issue, reason });

  it("refuses a phase beyond the last one, which no phase would ever end, and one that is not an integer", () => {
    expect(known.problems(withExcuse([phaseEvent(3)]))).toEqual([]);
    expect(known.newEventProblems(withExcuse([phaseEvent(99)]), () => false)).toEqual([
      expect.stringContaining("phase 99 is not a phase"),
    ]);
    expect(known.problems(withExcuse([phaseEvent(99)]))).toEqual([expect.stringContaining("has no phase")]);
    expect(known.problems(withExcuse([phaseEvent("3")]))).toEqual([expect.stringContaining("has no phase")]);
  });

  it("moves with an event the history keeps: a phase put later, or a tier added, edited in place fails R2a", () => {
    const first = entries[0]!.excuse[0]!;
    const original = known.sequences(file);
    const editedFile = withExcuse([{ ...first, to: { phase: 5 } }]);
    const edited = known.sequences(editedFile);
    expect(historyProblems([{ label: "v1", sequences: original }], edited, known.valid(editedFile))).toEqual([
      expect.stringContaining(`${name} (${entries[0]!.gate}): event 1 of v1`),
    ]);
    const appended = withExcuse([first, phaseEvent(5, "moved to phase 5: the projector lands later")]);
    expect(
      historyProblems([{ label: "v1", sequences: original }], known.sequences(appended), known.valid(appended)),
    ).toEqual([]);
    expect(scopeOf((appended[name] as Array<unknown>)[0]).phase).toBe(5);
  });

  it("holds the tier a violation is checked at as a value too, and null lifts it", () => {
    const only = { to: { phase: 3, onlyAt: "L" }, issue, reason: "L only" };
    expect(scopeOf({ excuse: [only] })).toEqual({ phase: 3, onlyAt: "L" });
    expect(scopeOf({ excuse: [only, { to: { onlyAt: null }, issue, reason: "every tier now" }] })).toEqual({
      phase: 3,
      onlyAt: undefined,
    });
    expect(known.problems(withExcuse([{ to: { phase: 3, onlyAt: "X" }, issue, reason: "no such tier" }]))).toEqual([
      expect.stringContaining('onlyAt "X" must name a tier'),
    ]);
    expect(foldExcuse([only, { to: { onlyAt: 7 }, issue, reason: "not a tier" }]).values).toEqual({
      phase: 3,
      onlyAt: "L",
    });
  });
});

describe("a branch that forked before the ledger format (N-M5)", () => {
  const head = table([up(100, "kept"), up(150, "the line's own")]);
  const legacy = (reason: string) => ({ sequence: "search", measure: "vmSteps", to: 100, issue, reason });

  it("must find every record's reason among the head's events", () => {
    expect(legacyProblems([legacy("kept")], head, structural)).toEqual([]);
    expect(legacyProblems([legacy("the branch's own")], head, structural)).toEqual([
      expect.stringContaining("search: a record of the earlier format (vmSteps -> 100, #659) is not an event"),
    ]);
    expect(
      legacyProblems(
        [{ sequence: "old", retired: true, issue, reason: "gone" }],
        new Map([["old", [tomb()]]]),
        structural,
      ),
    ).toEqual([]);
    expect(legacyProblems([{ sequence: "old", retired: true, issue, reason: "gone" }], head, structural)).not.toEqual(
      [],
    );
  });

  // RT3-L1: the record was kept by an event that sets no value, so B stayed on the older, wider value.
  it("is held by a valid event only: the predicate is the one R3, B and R2b ask", () => {
    const layout = LEDGER_FILES[0]!;
    const record = { sequence: "search", measure: "vmSteps", to: 900, issue, reason: "kept" };
    const good = { to: { vmSteps: 900 }, issue, reason: "kept" };
    const withUnknownMeasure = { to: { vmSteps: 900, bogus: 1 }, issue, reason: "kept" };
    const quoted = { to: { vmSteps: "900" }, issue, reason: "kept" };
    const problems = (event: unknown) =>
      legacyProblems([record], new Map([["search", [event as Event]]]), layout.valid({ search: [event] }));
    expect(problems(good)).toEqual([]);
    for (const event of [withUnknownMeasure, quoted])
      expect(problems(event), canonical(event)).toEqual([expect.stringContaining("is not an event of the head's log")]);
    expect(() => legacyProblems([record], head, undefined as never)).toThrow(/needs valid/);
  });
});

// RT3-M1: the predicate is the one place validity is decided; a call without it judges every event valid by accident.
describe("the predicate is required", () => {
  it("valueConflicts, historyProblems and foldLog throw without it, instead of treating every event as valid", () => {
    expect(() => valueConflicts([], new Map(), undefined as never)).toThrow(TypeError);
    expect(() => historyProblems([], new Map(), undefined as never)).toThrow(TypeError);
    expect(() => foldLog([up(1)], undefined as never)).toThrow(TypeError);
  });
});
