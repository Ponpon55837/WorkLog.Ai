import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  calibrationOf,
  COMPONENTS,
  contractOf,
  deliveredOf,
  deltaOf,
  DIRECTIONAL,
  gateCalibration,
  gridOf,
  judgeCell,
  lacksOf,
  leafPathsOf,
  measureWindow,
  endedOpen,
  recordCalls,
  sameContract,
  saysMoreFollows,
  sameVector,
  unprovenDowns,
  upReasonOf,
  vectorOf,
} from "../../packages/storage/bench/equivalence/endpoint.mjs";
import { CLASSES, judge as ledgerJudge } from "../../packages/storage/bench/equivalence/classify.mjs";
import { CASES, settled, windowed } from "../../packages/storage/bench/equivalence/cases.mjs";
import {
  coverageDifference,
  gapsOf,
  READ_PATHS_COVERAGE,
  readPathsNames,
  verifyCoverage,
} from "../../packages/storage/bench/equivalence/coverage.mjs";
import {
  caseCalls,
  localFunctions,
  parseSource,
  readPathsCalls,
  signaturesOf,
} from "../../packages/storage/bench/equivalence/calls.mjs";
import { ftsSegments } from "../../packages/storage/bench/lib/work-baseline.mjs";
import { setAppliesToBudgetProbe } from "../../packages/storage/src/applies-to-match.js";
import { withProcessReadProbe } from "../../packages/storage/src/query/read-probe.js";

const databases: DatabaseSync[] = [];
const restores: Array<() => void> = [];

afterEach(() => {
  for (const restore of restores.splice(0)) restore();
  for (const db of databases.splice(0)) db.close();
});

function setup(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
  const insert = db.prepare("INSERT INTO t (id, name) VALUES (?, ?)");
  for (let id = 1; id <= 7; id += 1) insert.run(id, `row ${id}`);
  return db;
}

/**
 * A counter that knows nothing of the probe: it wraps the statement methods themselves and counts what they return, for
 * the statements of the table the test reads (the probe's own plan and schema queries are not the read).
 */
function independentCounter(db: DatabaseSync): { executions: number; rows: number } {
  const prototype = Object.getPrototypeOf(db.prepare("SELECT 1")) as StatementSync;
  const counted = { executions: 0, rows: 0 };
  for (const method of ["all", "get"] as const) {
    const original = prototype[method] as (...args: unknown[]) => unknown;
    (prototype as unknown as Record<string, unknown>)[method] = function (this: StatementSync, ...args: unknown[]) {
      const result = original.apply(this, args);
      if (/^\s*SELECT\b[^;]*\bFROM t\b/i.test(this.sourceSQL)) {
        counted.executions += 1;
        counted.rows += Array.isArray(result) ? result.length : result === undefined ? 0 : 1;
      }
      return result;
    };
    restores.push(() => {
      (prototype as unknown as Record<string, unknown>)[method] = original;
    });
  }
  return counted;
}

const window = (db: DatabaseSync, run: () => unknown) =>
  measureWindow({
    run,
    probe: withProcessReadProbe,
    setBudgetProbe: setAppliesToBudgetProbe,
    segmentsOf: ftsSegments,
    now: () => performance.now(),
  });

describe("the endpoint window counts the work of the read, and only that", () => {
  it("counts non-zero work that equals what an independent counter saw", async () => {
    const db = setup();
    const independent = independentCounter(db);
    const measured = await window(db, () => {
      db.prepare("SELECT id FROM t WHERE id > ?").all(2);
      db.prepare("SELECT name FROM t WHERE id = ?").get(1);
      db.prepare("SELECT name FROM t WHERE id = ?").get(99);
    });
    expect(measured.counted).toBe(true);
    if (!measured.counted) return;
    expect(measured.vector.executions).toBeGreaterThan(0);
    expect(measured.vector.executions).toBe(independent.executions);
    expect(measured.vector.rows).toBe(independent.rows);
    expect(measured.vector.rows).toBe(6);
  });

  it("reports work in an exec call as uncounted, so it cannot pass as zero", async () => {
    const db = setup();
    const measured = await window(db, () => db.exec("SELECT id FROM t"));
    expect(measured).toMatchObject({ counted: false });
    expect(measured.counted ? [] : measured.uncounted).not.toHaveLength(0);
  });

  it("reports a statement built before the window and run inside it as uncounted", async () => {
    const db = setup();
    const prebuilt = db.prepare("SELECT id FROM t");
    const measured = await window(db, () => prebuilt.all());
    expect(measured).toMatchObject({ counted: false });
  });

  it("leaves sortedRows out of rows, so a plan estimate cannot read as a returned row", () => {
    const vector = vectorOf(
      { executions: 1, rows: 10, sortedRows: 4, aggregatedRows: 2, bytes: 5, changes: 0 },
      3,
      undefined,
    );
    expect(vector).toMatchObject({ rows: 6, sortedRows: 4, aggregatedRows: 2, appliesToUnits: 3 });
    expect(vector).not.toHaveProperty("vmSteps");
  });
});

describe("the calibration of the probe", () => {
  const counted = { executions: 36, rows: 570 };

  it("believes the probe only when an independent count of the same case equals it, zero included", () => {
    expect(calibrationOf({ counted, vector: { executions: 36, rows: 570 } }).equal).toBe(true);
    // A probe that drops executions, or rows, or has nothing to say, is not to be believed.
    expect(calibrationOf({ counted, vector: { executions: 32, rows: 570 } }).equal).toBe(false);
    expect(calibrationOf({ counted, vector: { executions: 36, rows: 500 } }).equal).toBe(false);
    expect(calibrationOf({ counted, vector: undefined }).equal).toBe(false);
    // A candidate may read without one statement (a cached answer): 0 = 0 is equal, not a failed calibration (RT3 L5).
    expect(calibrationOf({ counted: { executions: 0, rows: 0 }, vector: { executions: 0, rows: 0 } }).equal).toBe(true);
    expect(calibrationOf({ counted: { executions: 0, rows: 0 }, vector: { executions: 1, rows: 0 } }).equal).toBe(
      false,
    );
  });

  // The boundary table of "every component that decides a direction is equal on the cell" (RT2 M1: only recall's
  // executions and rows were checked, so a halved vmSteps or a statement that was not counted stayed green).
  const full = { executions: 36, rows: 570, bytes: 9_000, vmSteps: 10_670, changes: 4, ftsSegments: 3 };
  const table: Array<[string, Parameters<typeof calibrationOf>[0], boolean, string[]]> = [
    ["every component equal", { counted: full, vector: { ...full } }, true, []],
    ["vmSteps halved (RT injection A)", { counted: full, vector: { ...full, vmSteps: 5_335 } }, false, ["vmSteps"]],
    ["bytes short", { counted: full, vector: { ...full, bytes: 8_999 } }, false, ["bytes"]],
    [
      "changes missed (an FTS write the probe did not see)",
      { counted: full, vector: { ...full, changes: 0 } },
      false,
      ["changes"],
    ],
    // ftsSegments is listed and decides nothing (RT3 M2), so a difference in it is not a failed calibration.
    ["ftsSegments differ (listed only)", { counted: full, vector: { ...full, ftsSegments: 2 } }, true, []],
    [
      "one statement kind not counted (RT injection B): executions and rows both short",
      { counted: full, vector: { ...full, executions: 30, rows: 500 } },
      false,
      ["executions", "rows"],
    ],
    [
      "a component only one side has",
      { counted: { executions: 1, rows: 1 }, vector: { executions: 1, rows: 1, vmSteps: 9 } },
      false,
      ["vmSteps"],
    ],
    [
      "no vmSteps on either (Node before 26.8)",
      { counted: { executions: 1, rows: 1 }, vector: { executions: 1, rows: 1 } },
      true,
      [],
    ],
    [
      "no statement ran at all (a zero-SQL candidate)",
      { counted: { executions: 0, rows: 0 }, vector: { executions: 0, rows: 0 } },
      true,
      [],
    ],
    [
      "the probe saw a statement the counter did not, on a zero-SQL read",
      { counted: { executions: 0, rows: 0 }, vector: { executions: 2, rows: 0 } },
      false,
      ["executions"],
    ],
  ];
  for (const [name, input, equal, differing] of table)
    it(`${name}: ${equal ? "equal" : "not equal"}`, () => {
      const result = calibrationOf(input);
      expect(result.equal).toBe(equal);
      expect(result.differing).toEqual(differing);
    });

  it("names the components that decide a direction, and leaves out the ones nothing counts apart from the probe", () => {
    expect(DIRECTIONAL).toEqual(["executions", "rows", "bytes", "vmSteps", "changes"]);
    // ftsSegments is read by the one function both the probe's vector and a second count would call, so it only lists.
    expect(COMPONENTS).toContain("ftsSegments");
    expect(DIRECTIONAL).not.toContain("ftsSegments");
  });

  it("makes the independent counter out of nothing the probe is made of (RT3 M2: a counter that calls the same function is no second source)", () => {
    const child = readFileSync(
      fileURLToPath(new URL("../../packages/storage/bench/equivalence/child.mjs", import.meta.url)),
      "utf8",
    );
    const start = child.indexOf("async function endpointCalibrate()");
    const body = child.slice(start, child.indexOf("\n}\n", start));
    expect(body.length).toBeGreaterThan(500);
    for (const shared of [
      "withProcessReadProbe",
      "measureWindow",
      "ftsSegments",
      "setAppliesToBudgetProbe",
      "work-baseline",
    ])
      expect(body, shared).not.toContain(shared);
    // and it reports exactly the components that decide a direction
    for (const name of DIRECTIONAL)
      expect(body + child.slice(child.indexOf("function installCallCounter")), name).toContain(name);
  });

  it("makes every cell of a tier missing evidence, and red, when any calibration failed", () => {
    const compared = { state: "compared", reason: "none", red: false } as const;
    const cells = new Map<string, typeof compared | { state: "pending"; reason: string; red: boolean }>([
      ["W|one", compared],
      ["W|two", { state: "pending", reason: "no_data", red: false }],
    ]);
    expect(gateCalibration({ cells: cells as never, failures: [] })).toBe(cells);
    const gated = gateCalibration({ cells: cells as never, failures: ["one on the anchor: vmSteps"] });
    expect([...gated.values()]).toEqual([
      { state: "pending", reason: "uncalibrated", red: true, gap: "one on the anchor: vmSteps" },
      { state: "pending", reason: "uncalibrated", red: true, gap: "one on the anchor: vmSteps" },
    ]);
    expect(gridOf({ cases: ["one", "two"], tiers: ["W"], cells: gated }).red).toBe(2);
  });
});

describe("W¹ = W² and the delta", () => {
  const base = { executions: 4, rows: 9, vmSteps: 100, changes: 0 };

  it("is equal only when every component is equal, a missing component included", () => {
    expect(sameVector(base, { ...base })).toBe(true);
    expect(sameVector(base, { ...base, vmSteps: 101 })).toBe(false);
    expect(sameVector(base, { executions: 4, rows: 9, changes: 0 })).toBe(false);
  });

  it("is the candidate minus the anchor on the components both have", () => {
    expect(deltaOf(base, { ...base, executions: 3, rows: 12 })).toEqual({
      executions: -1,
      rows: 3,
      vmSteps: 0,
      changes: 0,
    });
  });
});

describe("the contract facts", () => {
  class Store {
    readonly #pages = [2, 1];
    private cursor = 0;
    list(query: { limit?: number; cursor?: string }) {
      const length = this.#pages[this.cursor] ?? 0;
      this.cursor += 1;
      return {
        items: Array.from({ length }),
        completeness: { state: this.cursor < 2 ? "partial" : "complete" },
        query,
      };
    }
  }
  /** The same method, asked the same way, answering more than it was asked for (a build that ignores `limit`). */
  class IgnoringStore {
    list(query: { limit: number }) {
      return { items: Array.from({ length: query.limit + 5 }) };
    }
  }
  const read = (calls: (store: Store) => void) => {
    const recorder = recordCalls(new Store());
    calls(recorder.store);
    return contractOf({ trace: recorder.trace, input: "i" });
  };

  it("keeps private fields working and records only how each method was first asked", () => {
    const contract = read((store) => {
      store.list({ limit: 2 });
      store.list({ limit: 2, cursor: "c" });
    });
    expect(contract).toEqual({ input: "i", first: "list|once|2|limit", methods: { list: "once|2|limit" } });
  });

  it("does not make an answer a part of the contract: a longer or an honestly partial answer is the same request", () => {
    const honoring = read((store) => void store.list({ limit: 2 }));
    // The same call on a store that ignores the limit: the answers differ in length, the request does not.
    const greedy = recordCalls(new IgnoringStore());
    const answer = greedy.store.list({ limit: 2 });
    const honest = new Store().list({ limit: 2 });
    expect(answer.items.length).toBeGreaterThan(honest.items.length);
    const ignoring = contractOf({ trace: greedy.trace, input: "i" });
    expect(ignoring).toEqual(honoring);
    expect(sameContract(honoring, ignoring)).toBe(true);
    // And the test can fail: a request for another size is another contract.
    expect(
      sameContract(
        honoring,
        read((store) => void store.list({ limit: 3 })),
      ),
    ).toBe(false);
    const complete = read((store) => {
      store.list({ limit: 2 });
      store.list({ limit: 2 });
    });
    expect(sameContract(honoring, complete)).toBe(true);
  });

  it("says a walk ended open when an answer says more follows at any depth", () => {
    expect(saysMoreFollows({ completeness: { state: "partial" } })).toBe(true);
    expect(saysMoreFollows({ history: { completeness: { state: "partial" } } })).toBe(true);
    expect(saysMoreFollows([{ pageInfo: { hasNext: true } }])).toBe(true);
    expect(saysMoreFollows({ nextCursor: "c" })).toBe(true);
    expect(saysMoreFollows({ completeness: { state: "complete" }, pageInfo: { hasNext: false } })).toBe(false);
    const recorder = recordCalls(new Store());
    recorder.store.list({ limit: 2 });
    expect(endedOpen(recorder.trace)).toBe(true);
    recorder.store.list({ limit: 2, cursor: "c" });
    expect(endedOpen(recorder.trace)).toBe(false);
  });

  it("calls a page walk and a cursor walk different contracts, and a different input too", () => {
    const paged = read((store) => void store.list({ limit: 2 }));
    const cursored = read((store) => void store.list({ limit: 2, cursor: undefined }));
    expect(sameContract(paged, cursored)).toBe(false);
    expect(sameContract(paged, { ...paged, input: "other" })).toBe(false);
    expect(sameContract(paged, { ...paged })).toBe(true);
  });

  it("lets a build call extra methods the other does not have, since their work is counted", () => {
    const one = read((store) => void store.list({ limit: 2 }));
    const more = { ...one, methods: { ...one.methods, count: "once||" } };
    expect(sameContract(one, more)).toBe(true);
  });

  it("records a property the build does not have", () => {
    const recorder = recordCalls(new Store());
    expect((recorder.store as unknown as Record<string, unknown>).countSomething).toBeUndefined();
    expect([...recorder.absent]).toContain("countSomething");
  });
});

describe("judging one cell", () => {
  const contract = { input: "i", first: "m|once||", methods: { m: "once||" } };
  const run = (vector: Record<string, number>, ids = ["a", "b"]) => ({
    vector,
    contract,
    wallMs: 5,
    projection: { ids },
    leaves: ["m id", "m name"],
  });
  const pair = (counts: Record<string, number> = {}, problems: string[] = []) => ({ counts, problems });
  const judge = (
    anchor: Array<ReturnType<typeof run> | Record<string, unknown> | undefined>,
    candidate: Array<ReturnType<typeof run> | Record<string, unknown> | undefined>,
    classified = pair(),
  ) => judgeCell({ anchor, candidate, classifyPair: () => classified });
  const a = { executions: 10, rows: 8, vmSteps: 100 };

  it("compares two stable, counted, same-contract builds and says which way the work moved", () => {
    const cell = judge([run(a), run(a)], [run({ ...a, executions: 4 }), run({ ...a, executions: 4 })]);
    expect(cell).toMatchObject({ state: "compared", direction: "down", red: false, upReason: "none" });
    expect(judge([run(a), run(a)], [run(a), run(a)])).toMatchObject({ direction: "same" });
    expect(
      judge([run(a), run(a)], [run({ ...a, executions: 4, rows: 9 }), run({ ...a, executions: 4, rows: 9 })]),
    ).toMatchObject({ direction: "mixed" });
  });

  it("is red when a run is missing, which is a case that was left out", () => {
    expect(judge([run(a), run(a)], [run(a)])).toMatchObject({ state: "pending", reason: "missing", red: true });
    expect(judge([run(a), undefined], [run(a), run(a)])).toMatchObject({ reason: "missing", red: true });
  });

  it("is red when the candidate returns fewer rows, however much less work it did", () => {
    const cell = judge(
      [run(a), run(a)],
      [run({ ...a, executions: 1 }), run({ ...a, executions: 1 })],
      pair({ new_dropped: 2 }, ["forbidden:new_dropped"]),
    );
    expect(cell).toMatchObject({ state: "pending", reason: "result", red: true });
  });

  it("does not compare work that was not fully counted, and does not read a lower bound as a value", () => {
    const uncounted = { ...run(a), uncounted: ["exec: SELECT 1"] };
    expect(judge([uncounted, uncounted], [run(a), run(a)])).toMatchObject({ state: "pending", reason: "uncounted" });
    expect(judge([run(a), run(a)], [uncounted, uncounted])).toMatchObject({ reason: "uncounted" });
  });

  it("does not compare a side whose two new processes disagree, and is red only when it is the candidate", () => {
    const moved = run({ ...a, vmSteps: 101 });
    expect(judge([run(a), moved], [run(a), run(a)])).toMatchObject({ reason: "unstable", red: false });
    expect(judge([run(a), run(a)], [run(a), moved])).toMatchObject({ reason: "unstable", red: true });
  });

  it("sets contracts apart, and names the method an anchor does not have", () => {
    const other = { ...run(a), contract: { ...contract, first: "n|cursor|" } };
    expect(judge([run(a), run(a)], [other, other])).toMatchObject({
      state: "no_equivalent",
      reason: "contract_differs",
    });
    const lacking = { error: { name: "TypeError", message: "store.x is not a function" }, absent: ["x"] };
    expect(judge([lacking, lacking], [run(a), run(a)])).toMatchObject({
      state: "no_equivalent",
      reason: "anchor_lacks_method",
    });
    const threw = { error: { name: "Error", message: "boom" } };
    expect(judge([threw, threw], [run(a), run(a)])).toMatchObject({ reason: "error", red: true });
  });

  it("lists a selector that found nothing and a result that is empty on both sides as missing evidence", () => {
    const skipped = { skipped: true };
    expect(judge([skipped, skipped], [skipped, skipped])).toMatchObject({ state: "pending", reason: "no_data" });
    expect(judge([run(a, []), run(a, [])], [run(a, []), run(a, [])])).toMatchObject({ reason: "empty" });
    // Both empty while the truth holds the row: both missed it, and what each spent to miss it is compared.
    const missed = pair({ both_missed: 1, marker_added: 1 });
    expect(judge([run(a, []), run(a, [])], [run(a, []), run(a, [])], missed)).toMatchObject({ state: "compared" });
  });

  // The bound on an Up was removed (RT2 M4, the advisor's review): one measurement per build cannot separate the fixed cost
  // of a read from the cost of each row, so every average-cost bound was wrong in some direction. An Up is `unexplained`,
  // with the facts beside it. Each row of the table is a boundary of a formula that no longer exists; none may be explained.
  const upTable: Array<
    [
      string,
      {
        anchorIds: string[];
        candidateIds: string[];
        counts: Record<string, number>;
        a: Record<string, number>;
        h: Record<string, number>;
      },
    ]
  > = [
    [
      "empty anchor, a huge Δ",
      {
        anchorIds: [],
        candidateIds: ["x"],
        counts: { old_dropped: 1 },
        a: { executions: 0, vmSteps: 0 },
        h: { executions: 1_000_000, vmSteps: 50_000_000 },
      },
    ],
    [
      "d = n: every row the candidate returns is one the anchor dropped",
      {
        anchorIds: ["a"],
        candidateIds: ["a", "b", "c"],
        counts: { old_dropped: 2 },
        a: { executions: 5 },
        h: { executions: 7 },
      },
    ],
    [
      "the anchor has rows of its own (old_extra > 0): 100 against 2",
      {
        anchorIds: ["t1", ...Array.from({ length: 99 }, (_, i) => `x${i}`)],
        candidateIds: ["t1", "t2"],
        counts: { old_dropped: 1, old_extra: 99 },
        a: { executions: 100, vmSteps: 10_000 },
        h: { executions: 199, vmSteps: 19_900 },
      },
    ],
    [
      "a fixed cost dominates: one row with 5 executions against two rows with 10",
      {
        anchorIds: ["a"],
        candidateIds: ["a", "b"],
        counts: { old_dropped: 1 },
        a: { executions: 5 },
        h: { executions: 10 },
      },
    ],
    [
      "a single row on both sides, nothing returned more",
      { anchorIds: ["a"], candidateIds: ["a"], counts: {}, a: { executions: 1 }, h: { executions: 9 } },
    ],
  ];
  for (const [name, row] of upTable)
    it(`leaves an Up unexplained, and states the facts without a ratio: ${name}`, () => {
      const cell = judge(
        [run(row.a, row.anchorIds), run(row.a, row.anchorIds)],
        [run(row.h, row.candidateIds), run(row.h, row.candidateIds)],
        pair(row.counts),
      );
      expect(cell).toMatchObject({
        state: "compared",
        upReason: "unexplained",
        facts: {
          anchorRows: row.anchorIds.length,
          candidateRows: row.candidateIds.length,
          oldDropped: row.counts.old_dropped ?? 0,
          oldExtra: row.counts.old_extra ?? 0,
        },
      });
      expect(JSON.stringify(cell.facts)).not.toMatch(/ratio|perRow|\//);
    });

  it("names an Up only where a component that is confirmed went up", () => {
    expect(upReasonOf({ delta: { executions: -1 } })).toBe("none");
    expect(upReasonOf({ delta: { executions: 0, rows: 0 } })).toBe("none");
    expect(upReasonOf({ delta: { executions: 1 } })).toBe("unexplained");
    expect(upReasonOf({ delta: { sortedRows: 5, aggregatedRows: 5, appliesToUnits: 5 } })).toBe("none");
  });

  it("decides a direction on the components an independent counter confirms: an uncalibrated component alone is no Down", () => {
    const listed = { ...a, aggregatedRows: 100, appliesToUnits: 50 };
    expect(
      judge(
        [run(listed), run(listed)],
        [run({ ...a, aggregatedRows: 0, appliesToUnits: 0 }), run({ ...a, aggregatedRows: 0, appliesToUnits: 0 })],
      ),
    ).toMatchObject({ state: "compared", direction: "same" });
  });

  it("decides a direction on the measured components only: a plan estimate alone is no Down", () => {
    const withSort = { ...a, sortedRows: 100 };
    expect(
      judge([run(withSort), run(withSort)], [run({ ...a, sortedRows: 0 }), run({ ...a, sortedRows: 0 })]),
    ).toMatchObject({
      state: "compared",
      direction: "same",
    });
  });

  it("compares the same request whose answers differ in completeness, and says which side ended open", () => {
    const open = { ...run(a), open: true };
    expect(judge([run(a), run(a)], [open, open])).toMatchObject({
      state: "compared",
      open: { anchor: false, candidate: true },
    });
  });
});

describe("the grid", () => {
  const compared = { state: "compared", reason: "none", red: false } as const;

  it("gives every case on every tier one cell, and a case that was not run is red", () => {
    const cells = new Map<string, { state: "compared" | "pending"; reason: string; red: boolean }>([
      ["W|one", compared],
      ["S|one", compared],
      ["W|two", { state: "pending", reason: "no_data", red: false }],
    ]);
    const grid = gridOf({ cases: ["one", "two"], tiers: ["W", "S"], cells });
    expect(grid.rows).toHaveLength(4);
    expect(Object.values(grid.tally).reduce((sum, count) => sum + count, 0)).toBe(4);
    expect(grid.red).toBe(1);
    expect(grid.rows.find((row) => row.name === "two" && row.tier === "S")?.cell).toMatchObject({ reason: "missing" });
  });

  it("counts a Down as proven only when two tiers deliver it and one of them is the appliesTo window (W)", () => {
    const down = (tier: string, name: string, delivered = true) => ({
      name,
      tier,
      cell: { ...compared, direction: "down", delivered } as const,
    });
    const rows = [
      down("W", "both"),
      down("S", "both"),
      down("W", "one tier"),
      down("S", "no window"),
      down("M", "no window"),
      down("W", "no truth", false),
      down("S", "no truth"),
    ];
    expect(unprovenDowns({ rows }).sort()).toEqual(["no truth", "no window", "one tier"]);
  });

  it("does not prove a Down from a tier where both builds missed the truth row (RT H1: W both_missed + S equal)", () => {
    const truth = { ids: ["k"] };
    const missedBoth = deliveredOf({
      truth,
      candidate: { ids: [] },
      counts: { both_missed: 1, marker_added: 1 },
      ledgerOk: true,
      lacks: [],
    });
    expect(missedBoth).toBe(false);
    const rows = [
      { name: "appliesTo", tier: "W", cell: { ...compared, direction: "down", delivered: missedBoth } as const },
      { name: "appliesTo", tier: "S", cell: { ...compared, direction: "down", delivered: true } as const },
    ];
    expect(unprovenDowns({ rows })).toEqual(["appliesTo"]);
  });
});

describe("delivered ⇔ |truth| > 0 ∧ |ids_h ∩ truth| > 0 ∧ new_dropped = 0 ∧ both_missed = 0 ∧ judge.ok ∧ fields_a ⊆ fields_h (boundary table)", () => {
  const table: Array<
    [
      string,
      { truth?: string[]; candidate: string[]; counts?: Record<string, number>; ledgerOk?: boolean; lacks?: string[] },
      boolean,
    ]
  > = [
    [
      "the ledger does not allow what the cell found (RT3 M1: old_dropped where the exact is {})",
      { truth: ["a"], candidate: ["a"], counts: { old_dropped: 1 }, ledgerOk: false },
      false,
    ],
    [
      "the candidate's answer lacks a field of the anchor's (RT3 H1)",
      { truth: ["a"], candidate: ["a"], lacks: ["m pageInfo.total"] },
      false,
    ],
    ["no truth at all", { truth: undefined, candidate: ["a"] }, false],
    ["empty truth", { truth: [], candidate: ["a"] }, false],
    [
      "both sides missed the only truth row (d = n)",
      { truth: ["k"], candidate: [], counts: { both_missed: 1 } },
      false,
    ],
    [
      "the candidate dropped a row the anchor had",
      { truth: ["a", "b"], candidate: ["a"], counts: { new_dropped: 1 } },
      false,
    ],
    [
      "the candidate hit one row and both missed another",
      { truth: ["a", "b"], candidate: ["a"], counts: { both_missed: 1 } },
      false,
    ],
    ["the candidate returned only rows outside the truth", { truth: ["a"], candidate: ["x"] }, false],
    ["a single row, hit", { truth: ["a"], candidate: ["a"] }, true],
    [
      "the anchor had extra rows (old_extra), the candidate hit all of the truth",
      { truth: ["a"], candidate: ["a"], counts: { old_extra: 99 } },
      true,
    ],
    [
      "very large work does not matter, only rows",
      { truth: ["a", "b"], candidate: ["a", "b", "c"], counts: { old_dropped: 1 } },
      true,
    ],
  ];
  for (const [name, input, expected] of table)
    it(name, () => {
      expect(
        deliveredOf({
          truth: input.truth === undefined ? undefined : { ids: input.truth },
          candidate: { ids: input.candidate },
          counts: input.counts ?? {},
          ledgerOk: input.ledgerOk ?? true,
          lacks: input.lacks ?? [],
        }),
      ).toBe(expected);
    });

  it("is put on a judged cell: W both_missed is compared but not delivered", () => {
    const contract = { input: "i", first: "m|once||", methods: { m: "once||" } };
    const v = { executions: 50, rows: 10 };
    const run = (vector: Record<string, number>) => ({
      vector,
      contract,
      projection: { ids: [] as string[] },
      leaves: [] as string[],
      truth: { ids: ["k"] },
    });
    const cell = judgeCell({
      anchor: [run(v), run(v)],
      candidate: [run({ executions: 5, rows: 1 }), run({ executions: 5, rows: 1 })],
      classifyPair: () => ({ counts: { both_missed: 1, marker_added: 1 }, problems: [] }),
    });
    expect(cell).toMatchObject({ state: "compared", direction: "down", delivered: false });
  });
});

describe("the projection is what the window read (info(projection) ⊆ info(window))", () => {
  const versions = CASES.find((entry) => entry.name === "knowledgePage.versions");
  const reads = { version: 0, count: 0 };
  const store = {
    listKnowledgePageVersions: () => ({
      outcome: "ok",
      versions: [{ id: "v1" }, { id: "v2" }],
      completeness: { state: "complete" },
      versionCount: 2,
    }),
    getKnowledgePageVersion: () => {
      reads.version += 1;
      return { outcome: "ok", version: { sections: [] } };
    },
    countKnowledgePageVersions: () => {
      reads.count += 1;
      return { outcome: "ok", versionCount: 2 };
    },
  };

  it("keeps the facts of a read after the window out of the projection, and makes no such read", async () => {
    const answer = await versions?.branch(store, { pageId: "p" }, {});
    // The red: `settled` is what the endpoint mode used, and it reads after the window and puts the result in the projection.
    const after = settled(answer, store);
    expect(after.facts).toHaveProperty("versionCount");
    expect(reads.version + reads.count).toBeGreaterThan(0);
    reads.version = 0;
    reads.count = 0;
    const inWindow = windowed(answer);
    expect(inWindow).not.toHaveProperty("later");
    expect(inWindow.facts).toBeUndefined();
    expect(inWindow.ids).toEqual(["v1", "v2"]);
    expect(reads).toEqual({ version: 0, count: 0 });
  });
});

describe("smoke: the endpoint mode on the synthetic W tier", () => {
  const repository = fileURLToPath(new URL("../..", import.meta.url));
  const runScript = fileURLToPath(new URL("../../packages/storage/bench/equivalence/run.mjs", import.meta.url));
  const endpoint = (cases: string[], extra: string[] = []) =>
    spawnSync(process.execPath, [runScript, "--endpoint", "--tier=W", `--cases=${cases.join("|")}`, ...extra], {
      encoding: "utf8",
      env: { ...process.env, WI_EQUIVALENCE_BASE_ROOT: repository },
    });
  /** One cell of the work table: the row of `name` under the column `column`. */
  const workCell = (output: string, name: string, column: string) => {
    const lines = output.split("\n");
    const at = lines.findIndex((line) => line.startsWith("case") && line.includes("executions_a"));
    const names = (lines[at] ?? "").trim().split(/ {2,}/);
    const row = lines.slice(at + 1).find((line) => line.startsWith(`${name} `));
    return Number(row?.trim().split(/ {2,}/)[names.indexOf(column)]);
  };

  it("compares a build with itself and finds no difference (the identity), and leaves a case out of no cell", () => {
    expect(existsSync(`${repository}packages/storage/dist/index.js`), "build the workspace first (pnpm build)").toBe(
      true,
    );
    const run = endpoint(
      [
        "recall",
        "sessions.list (cursor, all projects)",
        "outstanding.selectAll",
        "previewProjectDataImport",
        "relatedWork",
        "search (first read after a dirty document)",
      ],
      ["--check"],
    );
    expect(run.status, run.stderr).toBe(0);
    // The probe is calibrated on each build and on every compared cell: an independent count equals it, component by component.
    expect(
      run.stdout.match(
        /calibration (anchor|candidate): independent counter equal to the probe on [a-zA-Z, ]+ for 4 of 4 compared cells/g,
      ),
    ).toHaveLength(2);
    expect(run.stdout).not.toContain("NOT EQUAL");
    expect(run.stdout).toMatch(/recall\s+compared\s+none\s+same/);
    expect(run.stdout).toMatch(/sessions\.list \(cursor, all projects\)\s+no_equivalent\s+contract_differs/);
    expect(run.stdout).toMatch(/outstanding\.selectAll\s+pending\s+write_path/);
    // A product both builds read is made once, by the anchor, and sealed: the same bundle on both sides.
    expect(run.stdout).toMatch(/previewProjectDataImport\s+compared\s+none\s+same/);
    // A deferred write is counted by the window: a read that fills a cache shows changes > 0 on both builds.
    expect(workCell(run.stdout, "relatedWork", "changes_a")).toBeGreaterThan(0);
    expect(workCell(run.stdout, "relatedWork", "changes_h")).toBeGreaterThan(0);
    // The fixture of a deferred derived write: a document marked dirty is re-indexed by the first search, so the window
    // holds that work (changes > 0). The anchor build re-indexes with exec, which the probe cannot count, so against it
    // the same cell reads "uncounted" and names the statements, which this identity run cannot show.
    expect(run.stdout).toMatch(/search \(first read after a dirty document\)\s+compared\s+none\s+same/);
    expect(workCell(run.stdout, "search (first read after a dirty document)", "changes_h")).toBeGreaterThan(0);
    expect(run.stdout).toContain("compared: 4   no_equivalent: 1   excluded: 0   pending: 1   red: 0   dataDrift: 0");
  }, 180_000);

  it("measures the same work vector on every run of the same fixture, the wall clock aside", () => {
    const measure = () => endpoint(["recall", "knowledgePages.list"]);
    // The last two columns of the work table are the wall clock of each build.
    const withoutWall = (output: string) => output.replace(/ +[0-9-]+ +[0-9-]+ *$/gm, "");
    const first = measure();
    const second = measure();
    expect(first.status, first.stderr).toBe(0);
    expect(withoutWall(second.stdout)).toBe(withoutWall(first.stdout));
    expect(first.stdout).toMatch(/recall\s+\d+\s+\d+/);
  }, 240_000);

  it("refuses a real copy, which it does not measure", () => {
    const run = spawnSync(process.execPath, [runScript, "--endpoint", "--real-copy", "x.sqlite"], { encoding: "utf8" });
    expect(run.status).toBe(1);
  });
});

describe("a walk reads to the end in the endpoint mode (M3)", () => {
  const total = 3_000;
  const store = {
    listSessionsPage: ({ page, pageSize }: { page: number; pageSize: number }) => {
      const from = (page - 1) * pageSize;
      const items = Array.from({ length: Math.max(0, Math.min(pageSize, total - from)) }, (_, index) => ({
        id: `s${from + index}`,
      }));
      return { items, pageInfo: { total, hasNext: from + pageSize < total } };
    },
  };
  const entry = CASES.find((candidate) => candidate.name === "sessions.list (all projects)");

  it("stops at the row cap of the comparison, and at nothing but the end of the list in the endpoint mode", async () => {
    expect(entry).toBeDefined();
    const capped = await entry?.base(store, {}, {});
    const whole = await entry?.base(store, {}, { exhaustive: true });
    expect(capped.ids).toHaveLength(2_500);
    expect(whole.ids).toHaveLength(total);
  });

  it("fails on a page that is empty and still says more follow, instead of looping", async () => {
    const stuck = { listSessionsPage: () => ({ items: [], pageInfo: { total: 1, hasNext: true } }) };
    await expect(Promise.resolve().then(() => entry?.base(stuck, {}, { exhaustive: true }))).rejects.toThrow(/no rows/);
  });
});

describe("the coverage of the read-paths baseline, by a set difference", () => {
  const source = readFileSync(
    fileURLToPath(new URL("../../packages/storage/bench/read-paths.bench.mjs", import.meta.url)),
    "utf8",
  );
  const names = readPathsNames(source);

  it("reads the baseline's case names from its source, and none of them is missing from the table or stale in it", () => {
    expect(names.length).toBeGreaterThan(100);
    expect(coverageDifference(names)).toEqual({ uncovered: [], stale: [] });
  });

  it("notices a case the baseline gains and a case it loses", () => {
    expect(coverageDifference([...names, "a new baseline case"]).uncovered).toEqual(["a new baseline case"]);
    expect(coverageDifference(names.slice(1)).stale).toEqual([names[0]]);
  });

  it("maps every covered behaviour to a case that exists, and every gap to the evidence it needs", () => {
    const known = new Set(CASES.map((entry) => entry.name));
    for (const [name, entry] of Object.entries(READ_PATHS_COVERAGE)) {
      if ("case" in entry) expect(known.has(entry.case), `${name} -> ${entry.case}`).toBe(true);
      if ("gap" in entry) expect(entry.gap.length, name).toBeGreaterThan(0);
    }
    expect(gapsOf().length).toBeGreaterThan(0);
  });
});

describe("the coverage table is checked against the code (RT2 M3)", () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
  const baseline = readPathsCalls(read("../../packages/storage/bench/read-paths.bench.mjs"));
  const cases = caseCalls({ source: read("../../packages/storage/bench/equivalence/cases.mjs"), cases: CASES });

  it("finds no claim of the table that the store calls of the sources contradict", () => {
    expect(baseline.size).toBeGreaterThan(100);
    expect(cases.size).toBe(CASES.length);
    expect(verifyCoverage({ baseline, cases })).toEqual([]);
  });

  it("reads the four mismatches the red team found as differences in structure (they were mapped by hand before)", () => {
    // getContext with the task-path inference off sets a flag no case sets.
    expect([...(baseline.get("getContext (task only, no inference)") ?? [])]).toContain("set:inferTaskPaths");
    // getGraph({}) over every project has no parameter; the case passes projectId, pageSize and cursor.
    expect([...(baseline.get("getGraph") ?? [])]).toEqual(["getGraph(;)"]);
    expect([...(cases.get("graph (first page to last page)") ?? [])].some((call) => call.includes("projectId"))).toBe(
      true,
    );
    // searchKnowledge by project root and limit is not the page-numbered list by project id.
    expect([...(baseline.get("searchKnowledge (staleness)") ?? [])]).toEqual([
      "searchKnowledge(;limit=20,projectRoot=?)",
    ]);
    expect([...(cases.get("knowledge.list") ?? [])]).toEqual(["searchKnowledge(;page=?,pageSize=?,projectId=?)"]);
    // getAgentReviewContext has no case, so it cannot be a stress fixture of one.
    expect(
      [...cases.values()].some((calls) => [...calls].some((call) => call.startsWith("getAgentReviewContext"))),
    ).toBe(false);
    const table = {
      "getContext (task only, no inference)": { case: "getContext (task)" },
      getGraph: { case: "graph (first page to last page)" },
      "searchKnowledge (staleness)": { case: "knowledge.list" },
      "agentReview (500 pending decisions: snapshot, first context page)": { stress: true },
    } as const;
    expect(verifyCoverage({ table, baseline, cases }).map((problem) => problem.name)).toEqual(Object.keys(table));
  });

  // The boundary table of "every store call of the baseline case is a call of the case".
  const claim = (entry: object, baselineCalls: string[], caseCalls: string[] | undefined) =>
    verifyCoverage({
      table: { b: entry } as never,
      baseline: new Map([["b", new Set(baselineCalls)]]),
      cases: new Map(caseCalls === undefined ? [] : [["c", new Set(caseCalls)]]),
    }).map((problem) => problem.problem);

  it("a case claim: equal, a superset in the case and an empty baseline set differ", () => {
    expect(claim({ case: "c" }, ["a(;x=1)"], ["a(;x=1)"])).toEqual([]);
    expect(claim({ case: "c" }, ["a(;x=1)"], ["a(;x=1)", "b(;)"])).toEqual([]);
    expect(claim({ case: "c" }, [], ["a(;x=1)"])).toEqual(["makes no store call to compare with the case"]);
    expect(claim({ case: "c" }, ["a(;x=1)", "d(;)"], ["a(;x=1)"])).toEqual(['calls d(;), which "c" does not']);
    expect(claim({ case: "c" }, ["a(;x=1)"], ["a(;x=1,y=2)"])).toEqual(['calls a(;x=1), which "c" does not']);
    expect(claim({ case: "c" }, ["a(;x=1)"], undefined)).toEqual(['names the case "c", which does not exist']);
  });

  it("a stress claim needs store calls that some case makes; an outside claim needs none", () => {
    expect(claim({ stress: true }, ["a(;x=1)"], ["a(;x=1)"])).toEqual([]);
    expect(claim({ stress: true }, ["a(;x=1)"], ["b(;)"])).toEqual(["calls a(;x=1), which no case does"]);
    expect(claim({ stress: true }, [], ["a(;x=1)"])).toEqual(["makes no store call, so no case can trigger it"]);
    expect(claim({ outside: "files" }, [], [])).toEqual([]);
    expect(claim({ outside: "files" }, ["a(;x=1)"], [])).toEqual(["is outside the store but calls a(;x=1)"]);
  });

  it("reads a call as its method, its positional arguments and its parameter names, following helpers and spreads", () => {
    const source = `
      const helper = (store, options) => store.getHotspots({ ...options, limit: 5 });
      function walk(read) { return read(1); }
      const one = (store) => helper(store, { from: 1 });
      const two = (store) => walk((page) => store.listThings({ page, pageSize: 10 }));
      const three = (benchStore) => { benchStore.contextRecallService.inferTaskPaths = false; return benchStore.getContext("root", { task: "t" }); };
    `;
    const file = parseSource(source);
    const functions = localFunctions(file);
    const calls = (name: string) => [...signaturesOf(functions.get(name)!, functions)];
    expect(calls("one")).toEqual(["getHotspots(;from=1,limit=5)"]);
    expect(calls("two")).toEqual(["listThings(;page=?,pageSize=10)"]);
    expect(calls("three").sort()).toEqual(['getContext("root";task="t")', "set:inferTaskPaths"]);
  });

  // RT3 M3: a signature carries the literal values, a call that only runs after the window is not a call of the window,
  // the case's candidate build is the one read, and a value only the data decides proves nothing.
  const fromSource = (source: string, name: string) => {
    const functions = localFunctions(parseSource(source));
    return [...signaturesOf(functions.get(name)!, functions)].sort();
  };

  it("tells two literal values of one parameter apart (the red team's swaps: week and year, completion and handoff)", () => {
    const source = `
      const week = (store) => store.getReport({ date: "2026-03-11", period: "week" });
      const year = (store) => store.getReport({ date: "2026-03-11", period: "year" });
      const completion = (store) => store.getSessionDetailForAgent({ sessionId: "s", view: "completion" });
      const handoff = (store) => store.getSessionDetailForAgent({ sessionId: "s", view: "handoff" });
      const term = (store) => store.search("renderer");
      const other = (store) => store.search("zzqx");
    `;
    const table = (entries: Array<[string, string]>) =>
      Object.fromEntries(entries.map(([name, caseName]) => [name, { case: caseName }]));
    const names = ["week", "year", "completion", "handoff", "term", "other"];
    const calls = new Map(names.map((name) => [name, new Set(fromSource(source, name))]));
    const verify = (entries: Array<[string, string]>) =>
      verifyCoverage({ table: table(entries) as never, baseline: calls, cases: calls }).map((problem) => problem.name);
    expect(verify(names.map((name) => [name, name]))).toEqual([]);
    expect(verify([["week", "year"]])).toEqual(["week"]);
    expect(verify([["year", "week"]])).toEqual(["year"]);
    expect(verify([["completion", "handoff"]])).toEqual(["completion"]);
    expect(verify([["term", "other"]])).toEqual(["term"]);
  });

  it("counts a literal the baseline passes against a value the case takes from the fixture as not proven", () => {
    expect(claim({ case: "c" }, ['a(;period="week")'], ["a(;period=?)"])).toEqual([
      'calls a(;period="week"), which "c" does not',
    ]);
    expect(claim({ case: "c" }, ["a(;projectId=?)"], ["a(;projectId=?)"])).toEqual([]);
  });

  it("leaves a `later` closure out: only the calls the window makes are the case's calls", () => {
    const source = `
      const versions = (store) => ({ ids: store.listVersions({ limit: 1 }), later: async () => store.readVersion({ id: 1 }) });
      const method = (reader) => ({ ids: [], later: () => reader.getBody("x") });
    `;
    expect(fromSource(source, "versions")).toEqual(["listVersions(;limit=1)"]);
    expect(fromSource(source, "method")).toEqual([]);
    // a stress claim whose only calls are in a `later` closure is not borne out
    expect(claim({ stress: true }, ["readVersion(;id=1)"], fromSource(source, "versions"))).toEqual([
      "calls readVersion(;id=1), which no case does",
    ]);
  });

  it("follows one helper once per way it is called, so two literal arguments are two calls", () => {
    const source = `
      const one = (store, view) => store.get({ view });
      const both = (store) => [one(store, "a"), one(store, "b")];
    `;
    expect(fromSource(source, "both")).toEqual(['get(;view="a")', 'get(;view="b")']);
  });

  it("reads the candidate build of a case only", () => {
    const entry = {
      name: "c",
      base: (store: { baseOnly: () => void }) => store.baseOnly(),
      branch: (store: { candidate: () => void }) => store.candidate(),
    };
    const result = caseCalls({ source: "", cases: [entry as never] });
    expect([...(result.get("c") ?? [])]).toEqual(["candidate(;)"]);
  });
});

describe("the fields of an answer: fields_a ⊆ fields_h or the cell is contract_differs (RT3 H1, boundary table)", () => {
  const table: Array<[string, unknown, string[]]> = [
    ["an empty answer has no field", {}, []],
    ["an empty array holds no leaf", { rows: [] }, []],
    ["a null field is a field", { total: null, name: "x" }, ["name", "total"]],
    ["an undefined field is not on the wire", { total: undefined, name: "x" }, ["name"]],
    ["rows of one shape are one path, however many come back", { rows: [{ id: 1 }, { id: 2 }, { id: 3 }] }, ["id"]],
    ["a leaf outside every array keeps its whole path", { page: { info: { total: 3 } } }, ["page.info.total"]],
    [
      "nested arrays keep what follows the last one",
      { versions: [{ sections: [{ content: "a" }, { content: "b" }], id: 1 }] },
      ["content", "id"],
    ],
    ["an array of scalars is a leaf of its own", { tags: ["a", "b"] }, ["tags[]"]],
    [
      "an array of scalars inside rows is named by its own array, not by the list that holds the rows",
      { history: { items: [{ changedFields: ["a"] }, { changedFields: ["b", "c"] }] } },
      ["changedFields[]"],
    ],
    [
      "the list that moves under an envelope is the same field",
      { history: { items: [{ after: { id: 1 } }] } },
      ["after.id"],
    ],
  ];
  for (const [name, value, expected] of table)
    it(name, () => {
      expect(leafPathsOf(value)).toEqual(expected);
    });

  it("is the same fields for history[] and history.items[], but not for a field that went away", () => {
    expect(leafPathsOf({ history: [{ changedFields: ["a"] }] })).toEqual(
      leafPathsOf({ history: { items: [{ changedFields: ["b"] }] } }),
    );
    expect(leafPathsOf({ history: [{ after: { id: 1 } }] })).toEqual(
      leafPathsOf({ history: { items: [{ after: { id: 9 } }] } }),
    );
    expect(
      lacksOf(leafPathsOf({ pageInfo: { total: 1 }, rows: [{ id: 1 }] }), leafPathsOf({ rows: [{ id: 1 }] })),
    ).toEqual(["pageInfo.total"]);
  });

  const contract = { input: "i", first: "m|once||", methods: { m: "once||" } };
  const v = { executions: 10, rows: 8 };
  const run = (leaves: string[], vector: Record<string, number> = v, ids = ["a"]) => ({
    vector,
    contract,
    wallMs: 1,
    projection: { ids },
    leaves,
  });
  const cellOf = (anchor: string[], candidate: string[], candidateVector = v) =>
    judgeCell({
      anchor: [run(anchor), run(anchor)],
      candidate: [run(candidate, candidateVector), run(candidate, candidateVector)],
      classifyPair: () => ({ counts: {}, problems: [] }),
    });

  it("a candidate with fewer fields is contract_differs, however little work it did, and every missing path is listed", () => {
    const cell = cellOf(["m page.id", "m page.title", "m versionCount", "m id"], ["m id"], { executions: 1, rows: 1 });
    expect(cell).toMatchObject({ state: "no_equivalent", reason: "contract_differs", red: false });
    expect(cell.gap).toContain("lacks 3 field(s)");
    for (const path of ["m page.id", "m page.title", "m versionCount"]) expect(cell.gap).toContain(path);
  });

  it("the same rule decides a search that lost pageInfo.total, with no case named", () => {
    const anchor = ["searchKnowledgeForAgent pageInfo.total", "searchKnowledgeForAgent id"];
    const cell = cellOf(anchor, ["searchKnowledgeForAgent id"]);
    expect(cell).toMatchObject({ state: "no_equivalent", reason: "contract_differs" });
    expect(cell.gap).toContain("searchKnowledgeForAgent pageInfo.total");
    expect(
      readFileSync(
        fileURLToPath(new URL("../../packages/storage/bench/equivalence/endpoint.mjs", import.meta.url)),
        "utf8",
      ),
    ).not.toMatch(/searchKnowledgeForAgent|listKnowledgePageVersions|knowledgePage\.versions|versionCount/);
  });

  it("a candidate with extra fields, and one with the same fields, is compared and delivers", () => {
    expect(cellOf(["m id"], ["m id", "m completeness.state"], { executions: 1, rows: 1 })).toMatchObject({
      state: "compared",
      direction: "down",
    });
    expect(cellOf(["m id"], ["m id"])).toMatchObject({ state: "compared", direction: "same" });
  });

  it("two empty answers have nothing to lack and stay missing evidence (empty)", () => {
    const cell = judgeCell({
      anchor: [{ ...run([], v, []) }, { ...run([], v, []) }],
      candidate: [{ ...run([], v, []) }, { ...run([], v, []) }],
      classifyPair: () => ({ counts: {}, problems: [] }),
    });
    expect(cell).toMatchObject({ state: "pending", reason: "empty", red: false });
  });

  it("a field the anchor has as null is lacking when the candidate drops it, and kept when the candidate fills it", () => {
    expect(cellOf(["m total"], ["m other"])).toMatchObject({ reason: "contract_differs" });
    expect(cellOf(["m total"], ["m total"])).toMatchObject({ state: "compared" });
  });

  it("a candidate that reads with no statement at all is compared, and a Down", () => {
    expect(cellOf(["m id"], ["m id"], { executions: 0, rows: 0 })).toMatchObject({
      state: "compared",
      direction: "down",
    });
  });

  it("a run that has no fields is a harness error, not a pass", () => {
    const cell = judgeCell({
      anchor: [
        { ...run(["m id"]), leaves: undefined },
        { ...run(["m id"]), leaves: undefined },
      ],
      candidate: [run(["m id"]), run(["m id"])],
      classifyPair: () => ({ counts: {}, problems: [] }),
    });
    expect(cell).toMatchObject({ state: "pending", reason: "error", red: true });
  });

  it("records the fields of every answer a method gave, a promise included", async () => {
    class Reader {
      list() {
        return { rows: [{ id: 1, name: null }], pageInfo: { total: 1 } };
      }
      async later() {
        return { rows: [{ id: 2 }], cursor: "c" };
      }
    }
    const recorder = recordCalls(new Reader());
    recorder.store.list();
    await recorder.store.later();
    expect(recorder.leaves()).toEqual(["later cursor", "later id", "list id", "list name", "list pageInfo.total"]);
  });
});

describe("the ledger's judgement is the endpoint's own (RT3 M1)", () => {
  const contract = { input: "i", first: "m|once||", methods: { m: "once||" } };
  const v = { executions: 10, rows: 8 };
  const run = (vector: Record<string, number>) => ({
    vector,
    contract,
    wallMs: 1,
    projection: { ids: ["a"] },
    leaves: ["m id"],
    truth: { ids: ["a"] },
  });
  const cellWith = (found: Record<string, number>, entry: object | undefined, tier: string) => {
    const counts = { ...Object.fromEntries(CLASSES.map((name) => [name, 0])), ...found };
    return judgeCell({
      anchor: [run(v), run(v)],
      candidate: [run({ executions: 2, rows: 1 }), run({ executions: 2, rows: 1 })],
      classifyPair: () => ({ counts, problems: ledgerJudge({ counts, entry, tier, real: false } as never).problems }),
    });
  };

  it("a silent window cut (marker_added where the ledger's exact says none) is red, not a Down", () => {
    const cell = cellWith({ marker_added: 1 }, { exact: { W: {} } }, "W");
    expect(cell).toMatchObject({ state: "pending", reason: "result", red: true });
    expect(cell.gap).toBe("count:marker_added:0:1");
  });

  it("an old_dropped the ledger does not allow (exact S is {}) is red and does not deliver", () => {
    const cell = cellWith({ old_dropped: 1 }, { exact: { S: {} } }, "S");
    expect(cell).toMatchObject({ state: "pending", reason: "result", red: true });
    expect(cell.delivered).toBeUndefined();
  });

  it("the count the ledger lists is passed and delivers; a count that is missing is red too", () => {
    expect(cellWith({ old_dropped: 1 }, { exact: { S: { old_dropped: 1 } } }, "S")).toMatchObject({
      state: "compared",
      delivered: true,
    });
    expect(cellWith({}, { exact: { S: { old_dropped: 1 } } }, "S")).toMatchObject({ reason: "result", red: true });
  });

  it("an entry with no exact for the tier means an empty exact, and a forbidden class is red whatever the ledger says", () => {
    expect(cellWith({}, undefined, "S")).toMatchObject({ state: "compared" });
    expect(cellWith({ new_dropped: 1 }, { allowed: ["new_dropped"] }, "S")).toMatchObject({
      reason: "result",
      red: true,
    });
  });
});
