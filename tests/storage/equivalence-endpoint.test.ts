import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPONENTS,
  coverageOf,
  deltaOf,
  COUNTED,
  NONZERO,
  gridOf,
  judgeCell,
  lacksOf,
  leafPathsOf,
  measureWindow,
  probeOf,
  endedOpen,
  recordCalls,
  sameScope,
  saysMoreFollows,
  sameVector,
  sumOf,
  downsOf,
  wrappedOf,
  uncalibratedCells,
  risesOf,
  fallsOf,
  vectorOf,
} from "../../packages/storage/bench/equivalence/endpoint.mjs";
import { CLASSES, judge as ledgerJudge } from "../../packages/storage/bench/equivalence/classify.mjs";
import { CASES, isWriteCase, settled, windowed } from "../../packages/storage/bench/equivalence/cases.mjs";
import { PROBE_CASES, verdictOf } from "../../packages/storage/bench/equivalence/run.mjs";
import { coverageDifference, gapsOf, READ_PATHS_COVERAGE } from "../../packages/storage/bench/equivalence/coverage.mjs";
import { readPathsNames } from "../helpers/read-paths-names.js";
import { ftsSegments } from "../../packages/storage/bench/lib/work-baseline.mjs";
import { setAppliesToBudgetProbe } from "../../packages/storage/src/applies-to-match.js";
import { withProcessReadProbe, withReadProbe } from "../../packages/storage/src/query/read-probe.js";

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

  it("hands back the answer of an uncounted window, so the ledger's judgement still sees the rows it read", async () => {
    const db = setup();
    const measured = await window(db, () => db.exec("SELECT id FROM t") ?? ["a", "b"]);
    expect(measured).toMatchObject({ counted: false, value: ["a", "b"] });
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

describe("the probe check: every component equal to an independent count, and not zero (boundary table)", () => {
  // The probe case reads on every tier: every component but `changes` is above zero.
  const full = { executions: 36, rows: 570, bytes: 9_000, vmSteps: 10_670, changes: 0 };
  const table: Array<[string, Parameters<typeof probeOf>[0], boolean, string[], string[]]> = [
    ["every component equal and above zero", { counted: full, vector: { ...full } }, true, [], []],
    ["vmSteps halved (RT injection A)", { counted: full, vector: { ...full, vmSteps: 5_335 } }, false, ["vmSteps"], []],
    ["bytes short", { counted: full, vector: { ...full, bytes: 8_999 } }, false, ["bytes"], []],
    [
      "changes missed (a write the probe did not see)",
      { counted: { ...full, changes: 4 }, vector: { ...full, changes: 0 } },
      false,
      ["changes"],
      [],
    ],
    [
      "one statement kind not counted (RT injection B): executions and rows both short",
      { counted: full, vector: { ...full, executions: 30, rows: 500 } },
      false,
      ["executions", "rows"],
      [],
    ],
    [
      "a component only the probe has",
      { counted: { executions: 1, rows: 1, bytes: 1 }, vector: { executions: 1, rows: 1, bytes: 1, vmSteps: 9 } },
      false,
      ["vmSteps"],
      [],
    ],
    [
      "no vmSteps on either (Node before 26.8): not required",
      {
        counted: { executions: 1, rows: 1, bytes: 1, changes: 0 },
        vector: { executions: 1, rows: 1, bytes: 1, changes: 0 },
      },
      true,
      [],
      [],
    ],
    [
      "the probe counts nothing and the counter counts nothing (zero equals zero): red",
      {
        counted: { executions: 0, rows: 0, bytes: 0, vmSteps: 0, changes: 0 },
        vector: { executions: 0, rows: 0, bytes: 0, vmSteps: 0, changes: 0 },
      },
      false,
      [],
      ["executions", "rows", "bytes", "vmSteps"],
    ],
    [
      "one component of the probe is zero while the counter agrees",
      { counted: { ...full, bytes: 0 }, vector: { ...full, bytes: 0 } },
      false,
      [],
      ["bytes"],
    ],
    ["the probe saw nothing of the case (no vector)", { counted: full, vector: undefined }, false, ["missing"], []],
    ["the counter saw nothing of the case", { counted: undefined, vector: full }, false, ["missing"], []],
  ];
  for (const [name, input, ok, differing, zero] of table)
    it(`${name}: ${ok ? "ok" : "not ok"}`, () => {
      const result = probeOf(input);
      expect(result.ok).toBe(ok);
      expect(result.differing).toEqual(differing);
      expect(result.zero).toEqual(zero);
    });

  it("names the components counted apart from the probe, and the ones that must be above zero", () => {
    expect(COUNTED).toEqual(["executions", "rows", "bytes", "vmSteps", "changes"]);
    expect(NONZERO).toEqual(["executions", "rows", "bytes", "vmSteps"]);
    // ftsSegments, sortedRows, aggregatedRows and appliesToUnits are measured and listed; nothing counts them apart from the probe.
    expect(COMPONENTS).toEqual(
      expect.arrayContaining(["ftsSegments", "sortedRows", "aggregatedRows", "appliesToUnits"]),
    );
    expect(COUNTED).not.toContain("ftsSegments");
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
    // and it reports every component it is set against
    for (const name of COUNTED)
      expect(body + child.slice(child.indexOf("function installCallCounter")), name).toContain(name);
  });

  it("makes every case of a tier red when the probe check failed", () => {
    const cells = uncalibratedCells({
      cases: ["one", "two"],
      tier: "W",
      failures: ["the probe on the anchor: vmSteps"],
    });
    expect([...cells.keys()]).toEqual(["W|one", "W|two"]);
    expect([...cells.values()]).toEqual([
      { state: "pending", reason: "uncalibrated", red: true, gap: "the probe on the anchor: vmSteps" },
      { state: "pending", reason: "uncalibrated", red: true, gap: "the probe on the anchor: vmSteps" },
    ]);
    expect(gridOf({ cases: ["one", "two"], tiers: ["W"], cells }).red).toBe(2);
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

describe("the calls a store records", () => {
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

  it("keeps private fields working and records the method of each call", () => {
    const recorder = recordCalls(new Store());
    recorder.store.list({ limit: 2 });
    recorder.store.list({ limit: 2, cursor: "c" });
    expect(recorder.trace).toEqual([
      { method: "list", open: true },
      { method: "list", open: false },
    ]);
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

  it("records a property the build does not have", () => {
    const recorder = recordCalls(new Store());
    expect((recorder.store as unknown as Record<string, unknown>).countSomething).toBeUndefined();
    expect([...recorder.absent]).toContain("countSomething");
  });
});

describe("the probe is believed on the ways of reading it wraps: wrapped ⊆ walked (RT5 M1, boundary table)", () => {
  const all = ["all", "get", "iterate", "run"];
  const table: Array<[string, { wrapped?: string[]; walked?: string[] }, string[]]> = [
    ["every wrapped method walked", { wrapped: all, walked: all }, []],
    ["walked more than the probe wraps", { wrapped: ["all"], walked: all }, []],
    [
      "iterate wrapped and no case iterated (RT5 M1: the recall-only probe)",
      { wrapped: all, walked: ["all", "get", "run"] },
      ["iterate"],
    ],
    ["two wrapped ways not walked", { wrapped: all, walked: ["all", "get"] }, ["iterate", "run"]],
    [
      "the probe wraps a new way of reading and the counter never saw it",
      { wrapped: [...all, "columns"], walked: all },
      ["columns"],
    ],
    ["nothing wrapped, nothing to cover", { wrapped: [], walked: [] }, []],
    ["no wrapped set is known", { walked: all }, ["missing"]],
    ["no walked set is known", { wrapped: all }, ["missing"]],
  ];
  for (const [name, input, uncovered] of table) it(name, () => expect(coverageOf(input)).toEqual(uncovered));

  it("reads the wrapped methods from the probe itself, so a method it starts to wrap is listed with no edit here", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const wrapped = withReadProbe(db, () => wrappedOf(db.prepare("SELECT 1"))).value;
      expect(wrapped).toEqual(expect.arrayContaining(all));
      // A statement that hands one more method back as something other than the engine's bound function is wrapped.
      const more = withReadProbe(db, () => {
        const statement = db.prepare("SELECT 1");
        return wrappedOf(
          new Proxy(statement, {
            get: (target, property) => (property === "columns" ? () => [] : Reflect.get(target, property, target)),
          }),
        );
      }).value;
      expect(more).toEqual([...wrapped, "columns"].sort());
      expect(coverageOf({ wrapped: more, walked: all })).toEqual(["columns"]);
    } finally {
      db.close();
    }
  });

  it("makes every way the probe wraps one the independent counter can walk", () => {
    const child = readFileSync(
      fileURLToPath(new URL("../../packages/storage/bench/equivalence/child.mjs", import.meta.url)),
      "utf8",
    );
    const listed =
      /for \(const method of \[([^\]]*)\]\)/.exec(child.slice(child.indexOf("function installCallCounter")))?.[1] ?? "";
    const counter = [...listed.matchAll(/"(\w+)"/g)].map((match) => match[1]);
    const db = new DatabaseSync(":memory:");
    try {
      for (const method of withReadProbe(db, () => wrappedOf(db.prepare("SELECT 1"))).value)
        expect(counter, method).toContain(method);
    } finally {
      db.close();
    }
  });

  it("names probe cases that are reads without a prepare, each once", () => {
    expect(new Set(PROBE_CASES).size).toBe(PROBE_CASES.length);
    for (const name of PROBE_CASES) {
      const entry = CASES.find((candidate) => candidate.name === name);
      expect(entry, name).toBeDefined();
      expect(isWriteCase(name), name).toBe(false);
      expect(entry?.prepare, name).toBeUndefined();
    }
  });

  const sums: Array<[string, Array<Record<string, number> | undefined>, Record<string, number> | undefined]> = [
    [
      "two cases add component by component",
      [
        { executions: 1, rows: 2 },
        { executions: 3, rows: 4 },
      ],
      { executions: 4, rows: 6 },
    ],
    ["one case is itself", [{ executions: 5 }], { executions: 5 }],
    ["a component one case lacks is left out", [{ executions: 1, vmSteps: 9 }, { executions: 2 }], { executions: 3 }],
    ["a case that saw nothing leaves nothing to add", [{ executions: 1 }, undefined], undefined],
    ["no case, no sum", [], undefined],
  ];
  for (const [name, parts, sum] of sums) it(`sumOf: ${name}`, () => expect(sumOf(parts)).toEqual(sum));
});

describe("the same scope ⇔ sorted(ids_a) = sorted(ids_h) ∧ open_a = open_h (boundary table)", () => {
  const table: Array<[string, { ids: string[]; open: boolean }, { ids: string[]; open: boolean }, boolean]> = [
    ["the same rows, the same completeness", { ids: ["a", "b"], open: false }, { ids: ["a", "b"], open: false }, true],
    [
      "the same rows in another order (a page walk and a cursor walk)",
      { ids: ["a", "b"], open: false },
      { ids: ["b", "a"], open: false },
      true,
    ],
    ["both answers empty", { ids: [], open: false }, { ids: [], open: false }, true],
    ["the candidate read fewer rows", { ids: ["a", "b"], open: false }, { ids: ["a"], open: false }, false],
    [
      "the candidate read more rows (a build that ignores limit)",
      { ids: ["a"], open: false },
      { ids: ["a", "b"], open: false },
      false,
    ],
    ["the same count of other rows", { ids: ["a"], open: false }, { ids: ["b"], open: false }, false],
    ["a row that one side returned twice", { ids: ["a", "a"], open: false }, { ids: ["a", "b"], open: false }, false],
    ["the same rows, one side ended open", { ids: ["a"], open: false }, { ids: ["a"], open: true }, false],
    ["both ended open on the same rows", { ids: ["a"], open: true }, { ids: ["a"], open: true }, true],
  ];
  for (const [name, a, h, same] of table)
    it(name, () => {
      expect(sameScope(a, h)).toBe(same);
      expect(sameScope(h, a)).toBe(same);
    });
});

describe("the same scope with a marker the ledger registers: only an added marker (RT5 M2, boundary table)", () => {
  type Side = { ids: string[]; open: boolean };
  // name, anchor, candidate, marker registered, same scope, same scope with the two sides swapped (the opposite direction)
  const table: Array<[string, Side, Side, boolean, boolean, boolean]> = [
    [
      "open on the candidate only, no marker",
      { ids: ["a"], open: false },
      { ids: ["a"], open: true },
      false,
      false,
      false,
    ],
    [
      "open on the candidate only, marker registered: the candidate adds the marker",
      { ids: ["a"], open: false },
      { ids: ["a"], open: true },
      true,
      true,
      false,
    ],
    [
      "open on the anchor only, marker registered: the anchor has the marker, the candidate lost it",
      { ids: ["a"], open: true },
      { ids: ["a"], open: false },
      true,
      false,
      true,
    ],
    [
      "a marker does not excuse a row fewer",
      { ids: ["a", "b"], open: false },
      { ids: ["a"], open: true },
      true,
      false,
      false,
    ],
    [
      "a marker does not excuse another row",
      { ids: ["a"], open: false },
      { ids: ["b"], open: true },
      true,
      false,
      false,
    ],
    [
      "the same rows and completeness, marker registered",
      { ids: ["a"], open: true },
      { ids: ["a"], open: true },
      true,
      true,
      true,
    ],
    ["both empty, the candidate adds the marker", { ids: [], open: false }, { ids: [], open: true }, true, true, false],
  ];
  for (const [name, a, h, marker, same, swapped] of table)
    it(name, () => {
      expect(sameScope(a, h, marker)).toBe(same);
      expect(sameScope(h, a, marker)).toBe(swapped);
    });

  const ledger = {
    "knowledge.appliesTo (recall)": {
      allowed: ["marker_added"],
      issue: "#612",
      exact: { W: { marker_added: 1 }, S: {} },
    },
    "knowledge.list": { allowed: [] },
  };
  const side = (ids: string[]) => ({ projection: { ids }, leaves: ["m id"], truth: { ids } });
  it("reads the registration from the ledger's count of the case on the tier, with no case named", () => {
    const of = (name: string, tier: string, entry = ledger) =>
      verdictOf({ name, anchor: side(["a"]), candidate: side(["a"]), ledger: entry as never, tier }).marker;
    expect(of("knowledge.appliesTo (recall)", "W")).toBe("#612");
    expect(of("knowledge.appliesTo (recall)", "S")).toBeUndefined();
    expect(of("knowledge.list", "W")).toBeUndefined();
    // A pending entry holds its `before` counts, which are what the build is judged against until it is no longer pending.
    const pending = {
      "knowledge.appliesTo (recall)": { issue: "#612", pending: true, before: { W: { marker_added: 1 } }, exact: {} },
    };
    expect(of("knowledge.appliesTo (recall)", "W", pending as never)).toBe("#612");
  });

  const run = (ids: string[], open: boolean) => ({
    vector: { executions: 3, rows: 2 },
    wallMs: 1,
    projection: { ids },
    leaves: ["m id"],
    open,
  });
  it("compares a candidate that ends open on the same rows when the ledger registers it, and says on what ground", () => {
    const judged = (marker?: string, ids = ["a"]) =>
      judgeCell({
        anchor: [run(["a"], false), run(["a"], false)],
        candidate: [run(ids, true), run(ids, true)],
        verdict: { counts: {}, problems: [], ...(marker ? { marker } : {}) },
      });
    expect(judged("#612")).toMatchObject({ state: "compared", reason: "none", scopeBy: "#612", hit: true });
    expect(judged()).toMatchObject({ state: "no_equivalent", reason: "answers_differ" });
    expect(judged("#612", ["b"])).toMatchObject({ state: "no_equivalent", reason: "answers_differ" });
    // The marker is the candidate's: an anchor that says more follows against a candidate that does not is not compared.
    expect(
      judgeCell({
        anchor: [run(["a"], true), run(["a"], true)],
        candidate: [run(["a"], false), run(["a"], false)],
        verdict: { counts: {}, problems: [], marker: "#612" },
      }),
    ).toMatchObject({ state: "no_equivalent", reason: "answers_differ" });
    // The same completeness needs no ground.
    expect(
      judgeCell({
        anchor: [run(["a"], true), run(["a"], true)],
        candidate: [run(["a"], true), run(["a"], true)],
        verdict: { counts: {}, problems: [], marker: "#612" },
      }),
    ).not.toHaveProperty("scopeBy");
  });
});

describe("judging one cell", () => {
  const run = (vector: Record<string, number>, ids = ["a", "b"]) => ({
    vector,
    wallMs: 5,
    projection: { ids },
    leaves: ["m id", "m name"],
  });
  const pair = (counts: Record<string, number> = {}, problems: string[] = []) => ({ counts, problems });
  const judge = (
    anchor: Array<ReturnType<typeof run> | Record<string, unknown> | undefined>,
    candidate: Array<ReturnType<typeof run> | Record<string, unknown> | undefined>,
    classified = pair(),
  ) => judgeCell({ anchor, candidate, verdict: classified });
  const a = { executions: 10, rows: 8, vmSteps: 100 };

  it("compares two stable, counted, same-scope builds and says which way the work moved", () => {
    const cell = judge([run(a), run(a)], [run({ ...a, executions: 4 }), run({ ...a, executions: 4 })]);
    expect(cell).toMatchObject({ state: "compared", direction: "down", red: false });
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

  it("lists two builds that answered different rows with both vectors and no direction", () => {
    const fewer = (vector: Record<string, number>) => run(vector, ["a"]);
    const cell = judge(
      [run(a), run(a)],
      [fewer({ ...a, executions: 3 }), fewer({ ...a, executions: 3 })],
      pair({ old_dropped: 1 }),
    );
    expect(cell).toMatchObject({
      state: "no_equivalent",
      reason: "answers_differ",
      red: false,
      anchor: a,
      candidate: { ...a, executions: 3 },
      counts: { old_dropped: 1 },
    });
    expect(cell).not.toHaveProperty("direction");
    expect(cell).not.toHaveProperty("delta");
  });

  it("names the method an anchor does not have", () => {
    const lacking = { error: { name: "TypeError", message: "store.x is not a function" }, absent: ["x"] };
    expect(judge([lacking, lacking], [run(a), run(a)])).toMatchObject({
      state: "no_equivalent",
      reason: "anchor_lacks_method",
    });
    const threw = { error: { name: "Error", message: "boom" } };
    expect(judge([threw, threw], [run(a), run(a)])).toMatchObject({ reason: "error", red: true });
  });

  it("lists a selector that found nothing as missing evidence, and two empty answers as compared without a hit", () => {
    const skipped = { skipped: true };
    expect(judge([skipped, skipped], [skipped, skipped])).toMatchObject({ state: "pending", reason: "no_data" });
    // Two empty answers are the same scope: compared, with no hit, so they prove no Down.
    expect(judge([run(a, []), run(a, [])], [run(a, []), run(a, [])])).toMatchObject({
      state: "compared",
      direction: "same",
      hit: false,
    });
    expect(judge([run(a), run(a)], [run(a), run(a)])).toMatchObject({ state: "compared", hit: true });
  });

  it("lists rows that differ with both vectors and no direction, whatever the delta", () => {
    const huge = { executions: 1_000_000, vmSteps: 50_000_000 };
    for (const [anchorIds, candidateIds] of [
      [[], ["x"]],
      [["a"], ["a", "b", "c"]],
      [["a", "b"], ["a"]],
    ] as const) {
      const cell = judge(
        [run({ executions: 0, vmSteps: 0 }, [...anchorIds]), run({ executions: 0, vmSteps: 0 }, [...anchorIds])],
        [run(huge, [...candidateIds]), run(huge, [...candidateIds])],
        pair({ old_dropped: 1 }),
      );
      expect(cell).toMatchObject({
        state: "no_equivalent",
        reason: "answers_differ",
        anchor: { executions: 0 },
        candidate: huge,
      });
      expect(cell).not.toHaveProperty("direction");
    }
  });

  it("states an Up on the same rows as the components that went up, with no ratio and no cause", () => {
    const cell = judge(
      [run({ executions: 5 }), run({ executions: 5 })],
      [run({ executions: 10 }), run({ executions: 10 })],
    );
    expect(cell).toMatchObject({ state: "compared", direction: "up", delta: { executions: 5 } });
    expect(Object.keys(cell).join(" ")).not.toMatch(/ratio|perRow|reason.*up|facts|upReason/i);
  });

  const risesTable: Array<[string, Record<string, number>, Array<[string, number]>, Array<[string, number]>]> = [
    ["no component moved", { executions: 0, rows: 0 }, [], []],
    ["an empty delta", {}, [], []],
    ["one component up", { executions: 1 }, [["executions", 1]], []],
    ["one component down", { executions: -1 }, [], [["executions", -1]]],
    [
      "a plan estimate and appliesToUnits up",
      { sortedRows: 5, appliesToUnits: 7 },
      [
        ["sortedRows", 5],
        ["appliesToUnits", 7],
      ],
      [],
    ],
    [
      "mixed, in component order",
      { appliesToUnits: -2, executions: 3, vmSteps: -1 },
      [["executions", 3]],
      [
        ["vmSteps", -1],
        ["appliesToUnits", -2],
      ],
    ],
  ];
  for (const [name, delta, up, down] of risesTable)
    it(`risesOf and fallsOf: ${name}`, () => {
      expect(risesOf(delta)).toEqual(up);
      expect(fallsOf(delta)).toEqual(down);
    });

  it("decides a direction on every measured component, appliesToUnits and the plan estimates included", () => {
    const listed = { ...a, aggregatedRows: 100, appliesToUnits: 50, sortedRows: 100, ftsSegments: 4 };
    const gone = { ...a, aggregatedRows: 0, appliesToUnits: 0, sortedRows: 0, ftsSegments: 4 };
    expect(judge([run(listed), run(listed)], [run(gone), run(gone)])).toMatchObject({
      state: "compared",
      direction: "down",
    });
    expect(judge([run(gone), run(gone)], [run(listed), run(listed)])).toMatchObject({
      state: "compared",
      direction: "up",
    });
    const mixed = { ...gone, appliesToUnits: 60 };
    expect(judge([run(listed), run(listed)], [run(mixed), run(mixed)])).toMatchObject({ direction: "mixed" });
  });

  it("lists the same rows that differ in completeness without a direction, and says which side ended open", () => {
    const open = { ...run(a), open: true };
    expect(judge([run(a), run(a)], [open, open])).toMatchObject({
      state: "no_equivalent",
      reason: "answers_differ",
      open: { anchor: false, candidate: true },
    });
    expect(judge([open, open], [open, open])).toMatchObject({
      state: "compared",
      open: { anchor: true, candidate: true },
    });
  });
});

describe("the ledger's judgement is given first, to every cell that has answers (RT4 H1, the guards)", () => {
  const ledger = {};
  // A case without a truth query.
  const name = "sessions.list (cursor)";
  const v = { executions: 10, rows: 8 };
  const less = { executions: 1, rows: 1 };
  type Side = Parameters<typeof verdictOf>[0]["anchor"];
  const side = (ids: string[], vector: Record<string, number> = v, more: Record<string, unknown> = {}): Side => ({
    projection: { ids },
    leaves: ["m id"],
    vector,
    wallMs: 1,
    ...more,
  });
  const verdict = (anchor: Side, candidate: Side, caseName = name) =>
    verdictOf({ name: caseName, anchor, candidate, ledger, tier: "W" });
  const three = ["a", "b", "c"];

  it("a candidate that returns no row at all is a forbidden new_dropped", () => {
    expect(verdict(side(three), side([]))).toMatchObject({
      counts: { new_dropped: 3 },
      problems: ["forbidden:new_dropped"],
    });
  });

  it("a candidate that returns one row fewer is a forbidden new_dropped too", () => {
    expect(verdict(side(three), side(["a", "b"]))).toMatchObject({
      counts: { new_dropped: 1 },
      problems: ["forbidden:new_dropped"],
    });
  });

  it("the same rows are equal, and no problem", () => {
    expect(verdict(side(three), side(three))).toMatchObject({ counts: { equal: 1 }, problems: [] });
  });

  it("a case with a truth query and no truth is a missing side, not a pass", () => {
    expect(verdict(side(["a"]), side(["a"]), "knowledgePage.versions")).toEqual({
      counts: {},
      problems: ["missing:truth"],
    });
    const withTruth = (ids: string[]) => side(ids, v, { truth: { ids: ["a", "b"] } });
    expect(verdict(withTruth(["a", "b"]), withTruth([]), "knowledgePage.versions").problems).toEqual([
      "forbidden:new_dropped",
    ]);
  });

  // Every condition that used to end a cell before the ledger's judgement is a row here: whatever else is true of the cell,
  // a candidate that returns no row, or one row fewer, is red, and the reason is the ledger's.
  const early: Array<[string, (candidate: Side) => Side, (anchor: Side) => Side]> = [
    ["the answers differ (the fewer rows themselves)", (c) => c, (a) => a],
    ["the candidate's work was not fully counted", (c) => ({ ...c, uncounted: ["exec: SELECT 1"] }), (a) => a],
    ["the anchor's work was not fully counted", (c) => c, (a) => ({ ...a, uncounted: ["exec: SELECT 1"] })],
    ["the candidate's two runs disagree", (c) => ({ ...c, vector: { ...less, rows: 2 } }), (a) => a],
    ["the anchor's two runs disagree", (c) => c, (a) => ({ ...a, vector: { ...v, rows: 9 } })],
    ["the candidate ended open", (c) => ({ ...c, open: true }), (a) => a],
    ["the candidate lacks fields", (c) => ({ ...c, leaves: [] }), (a) => ({ ...a, leaves: ["m id", "m total"] })],
  ];
  for (const ids of [[], ["a", "b"]])
    for (const [label, forCandidate, forAnchor] of early)
      it(`is red whatever else is true: ${label}, candidate rows ${ids.length}`, () => {
        const anchor = forAnchor(side(three));
        const candidate = forCandidate(side(ids, less));
        const second = label.includes("two runs disagree") ? { ...candidate, vector: less } : candidate;
        const secondAnchor = label.includes("anchor's two runs") ? { ...anchor, vector: v } : anchor;
        const cell = judgeCell({
          anchor: [anchor, secondAnchor],
          candidate: [candidate, second],
          verdict: verdict(anchor, candidate),
        });
        expect(cell).toMatchObject({ state: "pending", reason: "result", red: true, gap: "forbidden:new_dropped" });
      });

  // Every path a cell can take, each with a verdict that failed: the judgement comes before all of them, so all are red.
  // (RT5 H1: a selector that found nothing and a method the anchor lacks ended the cell before the judgement.)
  const failed = { counts: { new_dropped: 1 }, problems: ["forbidden:new_dropped"] };
  const skipped = { skipped: true };
  const lacking = { error: { name: "TypeError", message: "x is not a function" }, absent: ["x"] };
  const threw = { error: { name: "Error", message: "boom" } };
  const ok = side(three);
  const paths: Array<[string, Array<Side | undefined>, Array<Side | undefined>]> = [
    ["a missing run", [ok, undefined], [ok, ok]],
    ["a selector that found nothing on the anchor", [skipped, skipped], [ok, ok]],
    ["a selector that found nothing on the candidate", [ok, ok], [skipped, skipped]],
    ["a selector that found nothing on both", [skipped, skipped], [skipped, skipped]],
    ["a method the anchor does not have", [lacking, lacking], [ok, ok]],
    ["a read that threw on the anchor", [threw, threw], [ok, ok]],
    ["a read that threw on the candidate", [ok, ok], [threw, threw]],
    ["work that was not counted", [ok, ok], [{ ...ok, uncounted: ["exec: x"] }, ok]],
    ["two runs that disagree", [ok, { ...ok, vector: { ...v, rows: 9 } }], [ok, ok]],
    [
      "answers that differ in completeness",
      [ok, ok],
      [
        { ...ok, open: true },
        { ...ok, open: true },
      ],
    ],
    ["answers that are the same", [ok, ok], [ok, ok]],
  ];
  for (const [label, anchor, candidate] of paths)
    it(`a failed judgement is red on this path: ${label}`, () => {
      expect(judgeCell({ anchor: anchor as never, candidate: candidate as never, verdict: failed })).toMatchObject({
        state: "pending",
        reason: "result",
        red: true,
      });
    });

  // The sides that have no answer are the empty answer, as the Equivalence mode reads them, so the real ledger judges them.
  it("a side that found nothing, or threw, is the empty answer to the ledger's judgement", () => {
    for (const none of [skipped, lacking, threw]) {
      expect(verdict(none as Side, side(three)).problems).toContain("forbidden:new_extra");
      expect(verdict(side(three), none as Side).problems).toContain("forbidden:new_dropped");
    }
    expect(verdict(skipped as Side, skipped as Side)).toMatchObject({ problems: [] });
  });

  it("a cell that has answers and no verdict is a harness error, not a pass", () => {
    const run = side(three);
    expect(judgeCell({ anchor: [run, run], candidate: [run, run] })).toMatchObject({
      state: "pending",
      reason: "error",
      red: true,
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
});

describe("Down proven ⇔ a down cell ∧ |{t : compared_t ∧ hit_t}| ≥ 2 (boundary table)", () => {
  type Row = Parameters<typeof downsOf>[0]["rows"][number];
  const row = (tier: string, name: string, extra: Record<string, unknown> = {}): Row => ({
    name,
    tier,
    cell: { state: "compared", reason: "none", red: false, direction: "down", hit: true, ...extra } as Row["cell"],
  });
  const table: Array<[string, Row[], string[]]> = [
    ["two tiers hit", [row("W", "c"), row("S", "c")], []],
    ["one tier only (a run of one tier)", [row("W", "c")], ["c"]],
    ["the same tier twice is one tier", [row("S", "c"), row("S", "c")], ["c"]],
    ["S and M prove it without W", [row("S", "c"), row("M", "c")], []],
    ["one tier has no hit (two empty answers)", [row("W", "c", { hit: false }), row("S", "c")], ["c"]],
    ["one tier's answers differ", [row("W", "c", { state: "no_equivalent", hit: undefined }), row("S", "c")], ["c"]],
    [
      "one tier failed the ledger's judgement (red, not compared)",
      [row("W", "c", { state: "pending", reason: "result", red: true, hit: undefined }), row("S", "c")],
      ["c"],
    ],
    [
      "one tier was never measured (pending)",
      [row("W", "c", { state: "pending", reason: "missing", red: true, hit: undefined }), row("S", "c")],
      ["c"],
    ],
    [
      "both_missed on W is accepted: the hit stands",
      [row("W", "c", { counts: { both_missed: 1 } }), row("S", "c")],
      [],
    ],
    [
      "a mixed and an up claim no Down, so there is nothing to prove",
      [row("W", "c", { direction: "mixed" }), row("S", "c", { direction: "up" })],
      [],
    ],
    [
      "a case with no Down needs no proof",
      [row("W", "c", { direction: "same" }), row("S", "c", { direction: "up" })],
      [],
    ],
    ["each case on its own", [row("W", "a"), row("S", "a"), row("W", "b")], ["b"]],
  ];
  for (const [name, rows, expected] of table)
    it(name, () => {
      expect(downsOf({ rows }).unproven).toEqual(expected);
    });

  // Only a cell whose direction is down claims a Down (RT5 L6): what the proven list holds, with the mixed and the up apart.
  const listed: Array<[string, Row[], string[]]> = [
    ["two down cells that hit", [row("W", "c"), row("S", "c")], ["c"]],
    [
      "a down on one tier and a mixed on the other is not proven: the mixed tier did not go down, so it witnesses nothing (RT M-a)",
      [row("W", "c"), row("S", "c", { direction: "mixed" })],
      [],
    ],
    [
      "a mixed and an up alone are not listed",
      [row("W", "c", { direction: "mixed" }), row("S", "c", { direction: "up" })],
      [],
    ],
    ["a down on one tier only is not proven", [row("W", "c"), row("S", "c", { hit: false })], []],
    ["a same is not listed", [row("W", "c", { direction: "same" }), row("S", "c", { direction: "same" })], []],
  ];
  for (const [name, rows, expected] of listed)
    it(`lists as proven: ${name}`, () => {
      expect(downsOf({ rows }).proven).toEqual(expected);
    });
});

describe("Down proven ⇔ |{t : compared_t ∧ hit_t ∧ direction_t = down}| ≥ 2 (M-a, the advisor's 13 rows and three more)", () => {
  type Row = Parameters<typeof downsOf>[0]["rows"][number];
  type Spec = "down" | "mixed" | "up" | "same" | "down, no hit" | "answers differ" | "red" | undefined;
  const cellOf = (spec: Exclude<Spec, undefined>): Row["cell"] => {
    const compared = { state: "compared", reason: "none", red: false, hit: true } as const;
    if (spec === "down, no hit") return { ...compared, direction: "down", hit: false };
    if (spec === "answers differ") return { state: "no_equivalent", reason: "answers_differ", red: false };
    if (spec === "red") return { state: "pending", reason: "result", red: true };
    return { ...compared, direction: spec };
  };
  const rowsOf = (tiers: Record<string, Spec>): Row[] =>
    Object.entries(tiers).flatMap(([tier, spec]) =>
      spec === undefined ? [] : [{ name: "c", tier, cell: cellOf(spec) }],
    );
  // W, S, M; undefined is a tier that was not run. Expected: [claimed and proven, claimed and not proven, the witnessing tiers].
  const table: Array<[string, Record<string, Spec>, "proven" | "unproven" | "unlisted", string[]]> = [
    ["1 down, down", { W: "down", S: "down" }, "proven", ["S", "W"]],
    ["2 down, mixed: only W witnesses", { W: "down", S: "mixed" }, "unproven", ["W"]],
    ["3 down, up: S went down nowhere", { W: "down", S: "up" }, "unproven", ["W"]],
    ["4 down, same: S did the same work", { W: "down", S: "same" }, "unproven", ["W"]],
    ["5 down, down, mixed: the mixed M does not veto", { W: "down", S: "down", M: "mixed" }, "proven", ["S", "W"]],
    ["6 down, down with no hit", { W: "down", S: "down, no hit" }, "unproven", ["W"]],
    ["7 down on one tier only", { W: "down" }, "unproven", ["W"]],
    ["8 down, same, down: a same tier does not veto", { W: "down", S: "same", M: "down" }, "proven", ["M", "W"]],
    ["9 down with no hit, mixed, up: no witness at all", { W: "down, no hit", S: "mixed", M: "up" }, "unproven", []],
    ["10 down, answers differ, down", { W: "down", S: "answers differ", M: "down" }, "proven", ["M", "W"]],
    ["11 down, down, down with no hit", { W: "down", S: "down", M: "down, no hit" }, "proven", ["S", "W"]],
    ["12 mixed, up claims no Down", { W: "mixed", S: "up" }, "unlisted", []],
    ["13 down, down, a red tier", { W: "down", S: "down", M: "red" }, "proven", ["S", "W"]],
  ];
  for (const [name, tiers, listed, witnesses] of table)
    it(name, () => {
      const found = downsOf({ rows: rowsOf(tiers) });
      expect(found.proven).toEqual(listed === "proven" ? ["c"] : []);
      expect(found.unproven).toEqual(listed === "unproven" ? ["c"] : []);
      expect(found.witnesses.get("c") ?? []).toEqual(witnesses);
    });

  // RT L1: three rows the table above leaves out.
  const v = { executions: 10, rows: 8 };
  const down = { executions: 2, rows: 1 };
  const answered = (ids: string[], vector: Record<string, number>, open = false, marker?: string) => ({
    vector,
    wallMs: 1,
    projection: { ids },
    leaves: ["m id"],
    open,
    ...(marker ? { marker } : {}),
  });
  const judged = (ids: string[], candidateOpen: boolean, marker?: string): Row["cell"] =>
    judgeCell({
      anchor: [answered(ids, v), answered(ids, v)],
      candidate: [answered(ids, down, candidateOpen), answered(ids, down, candidateOpen)],
      verdict: { counts: {}, problems: [], ...(marker ? { marker } : {}) },
    });

  it("a hit that is always true (fixed ids, not data rows) is a hit by the formula: EP-HIT-1 is a limit of the ids, not of this predicate", () => {
    const fixed = judged(["totals"], false);
    expect(fixed).toMatchObject({ state: "compared", direction: "down", hit: true });
    const found = downsOf({
      rows: [
        { name: "c", tier: "W", cell: fixed },
        { name: "c", tier: "S", cell: fixed },
      ],
    });
    expect(found.proven).toEqual(["c"]);
  });

  it("a cell compared on the ledger's marker_added witnesses a Down", () => {
    const marked = judged(["a"], true, "#612");
    expect(marked).toMatchObject({ state: "compared", direction: "down", hit: true, scopeBy: "#612" });
    const found = downsOf({
      rows: [
        { name: "c", tier: "W", cell: marked },
        { name: "c", tier: "S", cell: judged(["a"], false) },
      ],
    });
    expect(found.proven).toEqual(["c"]);
    expect(found.witnesses.get("c")).toEqual(["S", "W"]);
  });

  it("a cell that was not compared witnesses nothing even when its direction says down", () => {
    const rows: Row[] = [
      { name: "c", tier: "W", cell: { state: "pending", reason: "result", red: true, direction: "down", hit: true } },
      { name: "c", tier: "S", cell: cellOf("down") },
    ];
    const found = downsOf({ rows });
    expect(found.proven).toEqual([]);
    expect(found.unproven).toEqual(["c"]);
    expect(found.witnesses.get("c")).toEqual(["S"]);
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

describe("the first search after a dirty document", () => {
  const { branch } = CASES.find(({ name }) => name === "search (first read after a dirty document)")!;

  it.each(["answers", "throws"])("is not bounded by the wall clock, which is back once the read %s", (how) => {
    const wall = performance.now;
    let took = Infinity;
    const search = () => {
      const from = performance.now();
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60);
      took = performance.now() - from;
      if (how === "throws") throw new Error("Synthetic.");
      return [];
    };
    const read = () => branch({ search }, { word: "synthetic" });
    if (how === "throws") expect(read).toThrow("Synthetic.");
    else expect(read()).toEqual({ ids: [] });
    expect(took).toBeGreaterThan(0);
    expect(took).toBeLessThan(1);
    expect(performance.now).toBe(wall);
    expect(Object.hasOwn(performance, "now")).toBe(false);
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

  it("compares a build with itself (the same rows in, the same work out unless a case reads a list two ways), and leaves a case out of no cell", () => {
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
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    // The probe is checked on each build before any case: an independent count equals it, component by component, and none is zero.
    expect(
      run.stdout.match(/probe on the (anchor|candidate): the independent counter equals the probe and none is zero/g),
    ).toHaveLength(2);
    expect(run.stdout).not.toContain("NOT OK");
    // and the probe cases go down every way of reading the probe wraps.
    expect(run.stdout).toMatch(/walk every way the probe wraps \(all, get, iterate, run\)/);
    expect(run.stdout).toMatch(/recall\s+compared\s+none\s+same/);
    // The case reads one list by pages with the anchor's call and by a cursor with the candidate's: the same 113 rows, so it
    // is compared; the cursor walk spends more statements and fewer aggregated rows, which the cell lists as mixed.
    expect(run.stdout).toMatch(/sessions\.list \(cursor, all projects\)\s+compared\s+none\s+mixed/);
    expect(run.stdout).toMatch(/outstanding\.selectAll\s+pending\s+write_path/);
    // A product both builds read is made once, by the anchor, and sealed: the same bundle on both sides.
    expect(run.stdout).toMatch(/previewProjectDataImport\s+compared\s+none\s+same/);
    // Related work reads the paths projection and writes nothing.
    expect(workCell(run.stdout, "relatedWork", "changes_a")).toBe(0);
    expect(workCell(run.stdout, "relatedWork", "changes_h")).toBe(0);
    // The fixture of a deferred derived write: a document marked dirty is re-indexed by the first search, so the window
    // holds that work (changes > 0). The anchor build re-indexes with exec, which the probe cannot count, so against it
    // the same cell reads "uncounted" and names the statements, which this identity run cannot show.
    expect(run.stdout).toMatch(/search \(first read after a dirty document\)\s+compared\s+none\s+same/);
    expect(workCell(run.stdout, "search (first read after a dirty document)", "changes_h")).toBeGreaterThan(0);
    expect(run.stdout).toContain("compared: 5   no_equivalent: 0   excluded: 0   pending: 1   red: 0   dataDrift: 0");
  }, 180_000);

  it("measures the same work vector on every run of the same fixture, the wall clock aside", () => {
    const measure = () => endpoint(["recall", "knowledgePages.list"]);
    // The last two columns of the work table are the wall clock of each build.
    const withoutWall = (output: string) => output.replace(/ +[0-9-]+ +[0-9-]+ *$/gm, "");
    const first = measure();
    const second = measure();
    expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0);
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
  const names = ["read-paths.bench.mjs", "lib/daily-cases.mjs"].flatMap((file) =>
    readPathsNames(
      readFileSync(fileURLToPath(new URL(`../../packages/storage/bench/${file}`, import.meta.url)), "utf8"),
    ),
  );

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

describe("the fields of an answer are a report: A \\ H is listed on the cell and decides nothing (boundary table)", () => {
  const table: Array<[string, unknown, string[]]> = [
    ["an empty answer has no field", {}, []],
    ["an empty array holds no leaf", { rows: [] }, []],
    ["a null field is a field", { total: null, name: "x" }, ["name", "total"]],
    ["an undefined field is not on the wire", { total: undefined, name: "x" }, ["name"]],
    [
      "rows of one shape are one path, however many come back",
      { rows: [{ id: 1 }, { id: 2 }, { id: 3 }] },
      ["rows[].id"],
    ],
    ["a leaf outside every array keeps its whole path", { page: { info: { total: 3 } } }, ["page.info.total"]],
    [
      "nested arrays keep every step of the path",
      { versions: [{ sections: [{ content: "a" }, { content: "b" }], id: 1 }] },
      ["versions[].id", "versions[].sections[].content"],
    ],
    ["an array of scalars is a leaf of its own", { tags: ["a", "b"] }, ["tags[]"]],
  ];
  for (const [name, value, expected] of table)
    it(name, () => {
      expect(leafPathsOf(value)).toEqual(expected);
    });

  it("lists a field that went away, and a list that moved under an envelope is two names, not a normalized one", () => {
    const of = (method: string, value: unknown) => leafPathsOf(value).map((path) => `${method} ${path}`);
    expect(lacksOf(of("m", { pageInfo: { total: 1 }, rows: [{ id: 1 }] }), of("m", { rows: [{ id: 1 }] }))).toEqual([
      "m pageInfo.total",
    ]);
    expect(lacksOf(of("m", { history: [{ id: 1 }] }), of("m", { history: { items: [{ id: 1 }] } }))).toEqual([
      "m history[].id",
    ]);
  });

  // lacks = ∪_{m ∈ M_a} (P_a(m) ∖ Q(m)): a method both builds called is compared with itself, one only the anchor called with all of
  // the candidate's paths (RT M1 of the second step back).
  const leaves: Array<[string, string[], string[], string[]]> = [
    ["one method returns one field fewer", ["m id", "m title"], ["m id"], ["m title"]],
    [
      "two methods both builds called, one of them lost items[].title: it is listed though the other still has it",
      ["a items[].id", "a items[].title", "b items[].id", "b items[].title"],
      ["a items[].id", "a items[].title", "b items[].id"],
      ["b items[].title"],
    ],
    [
      "the candidate read it another way (another method), same fields: nothing lacks",
      ["old id", "old title"],
      ["new id", "new title"],
      [],
    ],
    ["another method and one field fewer: that field is listed", ["old id", "old title"], ["new id"], ["old title"]],
    ["fields only the candidate has are not listed", ["m id"], ["m id", "m extra", "other more"], []],
    [
      "a method only the anchor called, its field returned by a method both called: not listed",
      ["m id", "old id"],
      ["m id"],
      [],
    ],
    ["no field on either side", [], [], []],
  ];
  for (const [name, anchor, candidate, expected] of leaves)
    it(`lacksOf: ${name}`, () => expect(lacksOf(anchor, candidate)).toEqual(expected));

  const v = { executions: 10, rows: 8 };
  const run = (leaves: string[], vector: Record<string, number> = v, ids = ["a"]) => ({
    vector,
    wallMs: 1,
    projection: { ids },
    leaves,
  });
  const cellOf = (anchor: string[], candidate: string[], candidateVector = v) =>
    judgeCell({
      anchor: [run(anchor), run(anchor)],
      candidate: [run(candidate, candidateVector), run(candidate, candidateVector)],
      verdict: { counts: {}, problems: [] },
    });

  it("a candidate with fewer fields is compared, and every missing path is listed on the cell, a Down included", () => {
    const cell = cellOf(["m page.id", "m page.title", "m versionCount", "m id"], ["m id"], { executions: 1, rows: 1 });
    expect(cell).toMatchObject({ state: "compared", direction: "down", red: false });
    expect(cell.lacks).toEqual(["m page.id", "m page.title", "m versionCount"]);
  });

  it("the same rule lists a search that lost pageInfo.total, with no case named", () => {
    const anchor = ["searchKnowledgeForAgent pageInfo.total", "searchKnowledgeForAgent id"];
    const cell = cellOf(anchor, ["searchKnowledgeForAgent id"]);
    expect(cell).toMatchObject({ state: "compared", direction: "same" });
    expect(cell.lacks).toEqual(["searchKnowledgeForAgent pageInfo.total"]);
    expect(
      readFileSync(
        fileURLToPath(new URL("../../packages/storage/bench/equivalence/endpoint.mjs", import.meta.url)),
        "utf8",
      ),
    ).not.toMatch(/searchKnowledgeForAgent|listKnowledgePageVersions|knowledgePage\.versions|versionCount/);
  });

  it("a candidate with extra fields, and one with the same fields, is compared and lacks nothing", () => {
    const more = cellOf(["m id"], ["m id", "m completeness.state"], { executions: 1, rows: 1 });
    expect(more).toMatchObject({ state: "compared", direction: "down", lacks: [] });
    expect(cellOf(["m id"], ["m id"])).toMatchObject({ state: "compared", direction: "same", lacks: [] });
  });

  it("two empty answers have nothing to lack and are compared without a hit", () => {
    const cell = judgeCell({
      anchor: [{ ...run([], v, []) }, { ...run([], v, []) }],
      candidate: [{ ...run([], v, []) }, { ...run([], v, []) }],
      verdict: { counts: {}, problems: [] },
    });
    expect(cell).toMatchObject({ state: "compared", hit: false, lacks: [], red: false });
  });

  it("a field the anchor has as null is listed when the candidate drops it, and not when the candidate keeps it", () => {
    expect(cellOf(["m total"], ["m other"]).lacks).toEqual(["m total"]);
    expect(cellOf(["m total"], ["m total"]).lacks).toEqual([]);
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
      verdict: { counts: {}, problems: [] },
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
    expect(recorder.leaves()).toEqual([
      "later cursor",
      "later rows[].id",
      "list pageInfo.total",
      "list rows[].id",
      "list rows[].name",
    ]);
  });
});

describe("the ledger's judgement is the endpoint's own (RT3 M1)", () => {
  const v = { executions: 10, rows: 8 };
  const run = (vector: Record<string, number>) => ({
    vector,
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
      verdict: { counts, problems: ledgerJudge({ counts, entry, tier, real: false } as never).problems },
    });
  };

  it("a silent window cut (marker_added where the ledger's exact says none) is red, not a Down", () => {
    const cell = cellWith({ marker_added: 1 }, { exact: { W: {} } }, "W");
    expect(cell).toMatchObject({ state: "pending", reason: "result", red: true });
    expect(cell.gap).toBe("count:marker_added:0:1");
  });

  it("an old_dropped the ledger does not allow (exact S is {}) is red and has no hit", () => {
    const cell = cellWith({ old_dropped: 1 }, { exact: { S: {} } }, "S");
    expect(cell).toMatchObject({ state: "pending", reason: "result", red: true });
    expect(cell.hit).toBeUndefined();
  });

  it("the count the ledger lists is passed and compared; a count that is missing is red too", () => {
    expect(cellWith({ old_dropped: 1 }, { exact: { S: { old_dropped: 1 } } }, "S")).toMatchObject({
      state: "compared",
      hit: true,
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

// I': for a fixed input x, ids(x, D) is not a constant function of the database D, and |ids| = 0 exactly when the answer holds no
// row that depends on D. Each case below is called twice with a fake store: an empty D (nothing, or an answer with no rows) and a D
// that has rows. The ids must differ, and the non-empty ones must be values read from the answer, never from the input or a label.
describe("a projection's ids are rows of the answer (EP-HIT-1, I')", () => {
  const project = (name: string, store: Record<string, unknown>, input: Record<string, unknown> = {}) => {
    const entry = CASES.find((candidate) => candidate.name === name);
    expect(entry).toBeDefined();
    return Promise.resolve().then(() => entry?.base(store, input, {}));
  };
  const zeroTotals = { needsBackfill: 0, changedFilesMissing: 0, verificationMissing: 0, verificationNotRun: 0 };
  const noGroups = { additions: {}, skipped: {}, conflicts: {}, updates: {}, keptLocal: {} };

  it("getSessionDetailForAgent (unchanged revision): the id is the answer's, and a read with no record is an error", async () => {
    const name = "getSessionDetailForAgent (unchanged revision)";
    await expect(
      project(name, { getSessionDetailForAgent: () => ({ outcome: "not_found" }) }, { sessionId: "s1" }),
    ).rejects.toThrow(/did not return data/);
    const answered = { getSessionDetailForAgent: () => ({ outcome: "session_unchanged", session: { id: "s2" } }) };
    expect((await project(name, answered, { sessionId: "s1" })).ids).toEqual(["s2"]);
  });

  it("previewMetadataBackfill: no items is no rows, and the rows are the items' sessions", async () => {
    const name = "previewMetadataBackfill";
    const preview = (items: Array<{ sessionId: string }>) => ({
      previewMetadataBackfill: () => ({ items, totals: { needsBackfill: items.length } }),
    });
    expect((await project(name, preview([]))).ids).toEqual([]);
    expect((await project(name, preview([{ sessionId: "a" }, { sessionId: "b" }]))).ids).toEqual(["a", "b"]);
  });

  it("countMetadataBackfillFollowUps: the rows are the non-zero counts, and the facts are all of them", async () => {
    const name = "countMetadataBackfillFollowUps";
    const counting = (counts: Record<string, number>) => ({ countMetadataBackfillFollowUps: () => counts });
    expect(await project(name, counting(zeroTotals))).toMatchObject({ ids: [], facts: zeroTotals });
    const some = { ...zeroTotals, needsBackfill: 3, verificationMissing: 3 };
    expect(await project(name, counting(some))).toMatchObject({
      ids: ["needsBackfill", "verificationMissing"],
      facts: some,
    });
  });

  it("attention (grouped): the rows say how many reminders each stands for, and one alone counts as one", async () => {
    const name = "attention (grouped)";
    const attention = (items: unknown[], total: number) => ({ getAttention: () => ({ items, total }) });
    expect(await project(name, attention([], 0))).toMatchObject({ ids: [], facts: { total: 0, reminders: 0 } });
    const grouped = { id: "g", count: 2, preview: [{ id: "a" }, { id: "b" }] };
    expect(await project(name, attention([grouped, { id: "c", count: 7 }], 3))).toEqual({
      ids: ['["g",2,["a","b"]]', "c"],
      facts: { total: 3, reminders: 3 },
    });
    // Only the first page gives the total.
    const pages = {
      getAttention: ({ cursor }: { cursor?: string }) =>
        cursor
          ? { items: [{ id: "c" }], completeness: {} }
          : { items: [grouped], total: 3, completeness: { nextCursor: "next" } },
    };
    expect(await project(name, pages)).toMatchObject({ facts: { total: 3, reminders: 3 } });
  });

  it("getContext (no focus): the rows are the pages asked for, the unfinished items wherever shown, and the lists", async () => {
    const name = "getContext (no focus)";
    const empty = {
      outcome: "context",
      recentSessions: [],
      recentDecisions: [],
      recentKnowledge: [],
      pendingOutstandingItems: [],
      pendingOutstandingItemsOmitted: 0,
    };
    const context = (more: Record<string, unknown>) => ({ getContext: () => ({ ...empty, ...more }) });
    expect(await project(name, context({}))).toMatchObject({ ids: [], facts: { waiting: 0 } });
    const shown = await project(
      name,
      context({
        recentSessions: [{ id: "s1", openItems: ["first"] }],
        pendingOutstandingItems: [{ id: "i2", sourceSessionId: "s2", text: "second" }],
        pendingRequests: { knowledgePages: [{ slug: "page" }], morePagesWaiting: 4 },
      }),
    );
    expect(shown).toMatchObject({
      ids: ["p:page", "o:s1|first", "o:s2|second", "recentSessions:s1"],
      sections: ["waiting", "items", "items", "recentSessions"],
      facts: { waiting: 5 },
    });
  });

  it("previewProjectDataImport: the rows are the dispositions' non-zero tables, whatever the bundle selects", async () => {
    const name = "previewProjectDataImport";
    const previewing = (plan: Record<string, Record<string, number>>) => ({
      previewProjectDataImport: () => ({ ...plan, selectedProjects: [{ id: "p" }] }),
    });
    // The bundle selects project "p" in both: only the database decides whether anything is read.
    expect((await project(name, previewing(noGroups))).ids).toEqual([]);
    expect(
      (
        await project(
          name,
          previewing({ ...noGroups, additions: { sessions: 2, events: 0 }, keptLocal: { sessions: 1 } }),
        )
      ).ids,
    ).toEqual(["additions:sessions", "keptLocal:sessions"]);
  });

  it("previewProjectDataImport: the same bundle gives different ids on an empty and a non-empty database", async () => {
    const entry = CASES.find((candidate) => candidate.name === "previewProjectDataImport");
    const upload = { bundle: {}, strategy: "newer-wins" };
    const empty = await entry?.base(
      { previewProjectDataImport: () => ({ ...noGroups, selectedProjects: [{ id: "p" }] }) },
      { upload },
      {},
    );
    const full = await entry?.base(
      { previewProjectDataImport: () => ({ ...noGroups, skipped: { sessions: 4 }, selectedProjects: [{ id: "p" }] }) },
      { upload },
      {},
    );
    expect(empty.ids).not.toEqual(full.ids);
  });

  it("an answer whose counts are all zero has no hit, so its Down proves nothing", async () => {
    const zeros = await project("countMetadataBackfillFollowUps", { countMetadataBackfillFollowUps: () => zeroTotals });
    const run = (vector: Record<string, number>) => ({
      vector,
      wallMs: 5,
      projection: zeros,
      leaves: ["m id", "m name"],
    });
    const high = { executions: 10, rows: 8, vmSteps: 100 };
    const cell = judgeCell({
      anchor: [run(high), run(high)],
      candidate: [run({ ...high, executions: 4 }), run({ ...high, executions: 4 })],
      verdict: { counts: {}, problems: [] },
    });
    expect(cell).toMatchObject({ state: "compared", direction: "down", hit: false });
    const found = downsOf({
      rows: [
        { tier: "W", name: "c", cell },
        { tier: "S", name: "c", cell },
      ] as never,
    });
    expect(found).toMatchObject({ proven: [], unproven: ["c"] });
  });
});
