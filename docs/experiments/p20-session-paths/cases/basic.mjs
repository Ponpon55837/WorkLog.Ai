import { M1, M2, M3, renamed, session, T1, T2, T3 } from "./_shape.mjs";

const five = ["f1", "f2", "f3", "f4", "f5"];
const sixty = Array.from({ length: 60 }, (_, i) => `f${i + 1}`);
const fiveRows = five.map((f) => ["s", f, null, 1, null, null, 0, 0, 5]);
const fiveStats = five.map((f) => [f, 1, 0, M1]);
const twenty = Array.from({ length: 20 }, (_, i) => `g${i + 10}`);
const broad = [...twenty, "g30"];

export default [
  {
    name: "5 files, then 60, then 5 again",
    steps: [
      {
        upsert: [session("s", 1, T1, five)],
        of: { s: [M1, 1, 0, 0, 0, 1] },
        rows: fiveRows,
        stats: fiveStats,
      },
      {
        upsert: [session("s", 1, T1, sixty)],
        of: { s: [M1, 1, 0, 0, 0, 1] },
        rows: sixty.map((f) => ["s", f, null, 1, null, null, 0, 0, 60]),
        stats: [],
      },
      {
        upsert: [session("s", 1, T1, five)],
        of: { s: [M1, 1, 0, 0, 0, 1] },
        rows: fiveRows,
        stats: fiveStats,
      },
    ],
  },
  {
    name: "rename chain a -> b -> c across two Sessions, both names listed",
    steps: [
      {
        upsert: [
          session("x", 1, T1, ["b", "a"], { changes: [renamed("a", "b")] }),
          session("y", 2, T2, ["c", "b"], { changes: [renamed("b", "c")] }),
        ],
        of: { x: [M1, 1, 0, 0, 0, 1], y: [M2, 2, 0, 0, 0, 1] },
        rows: [
          ["x", "a", null, 1, null, "b", 4, 0, 2],
          ["x", "b", null, 1, "a", null, 4, 0, 2],
          ["y", "b", null, 1, null, "c", 4, 0, 2],
          ["y", "c", null, 1, "b", null, 4, 0, 2],
        ],
        stats: [
          ["a", 1, 0, M1],
          ["b", 2, 0, M2],
          ["c", 1, 0, M2],
        ],
      },
    ],
  },
  {
    name: "chain inside one Session, and an old name that only the change list holds",
    steps: [
      {
        upsert: [session("x", 1, T1, ["c"], { changes: [renamed("a", "b"), renamed("b", "c")] })],
        of: { x: [M1, 1, 0, 0, 0, 1] },
        rows: [
          ["x", "a", null, 1, null, "b", 4, 1, 1],
          ["x", "b", null, 1, "a", "c", 4, 1, 1],
          ["x", "c", null, 1, "b", null, 4, 0, 1],
        ],
        stats: [["c", 1, 0, M1]],
      },
    ],
  },
  {
    name: "two spellings of one key: two rows, one head, one count",
    steps: [
      {
        upsert: [
          session("s", 1, T1, ["src/a.ts", "Src/A.ts", "./src\\a.ts"], { status: "failed" }),
          session("t", 2, T2, ["docs/cafe\u0301", "docs/caf\u00e9"]),
        ],
        of: { s: [M1, 1, 2, 0, 0, 1], t: [M2, 2, 0, 0, 0, 1] },
        rows: [
          ["s", "Src/A.ts", "src/a.ts", 1, null, null, 0, 0, 3],
          ["s", "src/a.ts", null, 0, null, null, 0, 0, 3],
          ["t", "docs/cafe\u0301", "docs/caf\u00e9", 1, null, null, 0, 0, 2],
          ["t", "docs/caf\u00e9", null, 0, null, null, 0, 0, 2],
        ],
        stats: [
          ["docs/caf\u00e9", 1, 0, M2],
          ["src/a.ts", 1, 1, M1],
        ],
      },
    ],
  },
  {
    name: "case-only rename where the old name is not listed: the listed spelling heads",
    steps: [
      {
        upsert: [session("s", 1, T1, ["a.ts"], { changes: [renamed("A.ts", "a.ts")] })],
        of: { s: [M1, 1, 0, 0, 0, 1] },
        rows: [
          ["s", "A.ts", "a.ts", 0, null, "a.ts", 4, 1, 1],
          ["s", "a.ts", null, 1, "A.ts", null, 4, 0, 1],
        ],
        stats: [["a.ts", 1, 0, M1]],
      },
    ],
  },
  {
    name: "20 files count, 21 do not (rows are kept)",
    steps: [
      {
        upsert: [session("n", 1, T1, twenty), session("b", 2, T2, broad)],
        of: { n: [M1, 1, 0, 0, 0, 1], b: [M2, 2, 0, 0, 0, 1] },
        rows: [
          ...twenty.map((f) => ["n", f, null, 1, null, null, 0, 0, 20]),
          ...broad.map((f) => ["b", f, null, 1, null, null, 0, 0, 21]),
        ],
        stats: twenty.map((f) => [f, 1, 0, M1]),
      },
    ],
  },
  {
    name: "void, restore, in progress, completed; unconfirmed list",
    steps: [
      {
        upsert: [session("a", 1, T1, ["k"]), session("b", 2, T2, ["k"], { status: "in_progress", confirmed: 0 })],
        of: { a: [M1, 1, 0, 0, 0, 1], b: [M2, 2, 4, 0, 1, 0] },
        rows: [
          ["a", "k", null, 1, null, null, 0, 0, 1],
          ["b", "k", null, 1, null, null, 0, 0, 1],
        ],
        stats: [["k", 2, 0, M2]],
      },
      {
        upsert: [session("b", 2, T3, ["k"], { status: "failed", voided: true })],
        of: { a: [M1, 1, 0, 0, 0, 1], b: [M3, 2, 2, 1, 0, 1] },
        rows: [
          ["a", "k", null, 1, null, null, 0, 0, 1],
          ["b", "k", null, 1, null, null, 0, 0, 1],
        ],
        stats: [["k", 1, 0, M1]],
      },
      {
        upsert: [session("b", 2, T3, ["k"], { status: "passed" })],
        of: { a: [M1, 1, 0, 0, 0, 1], b: [M3, 2, 1, 0, 0, 1] },
        rows: [
          ["a", "k", null, 1, null, null, 0, 0, 1],
          ["b", "k", null, 1, null, null, 0, 0, 1],
        ],
        stats: [["k", 2, 0, M3]],
      },
    ],
  },
  {
    name: "two Sessions on one instant, then the newer of two instants goes away",
    steps: [
      {
        upsert: [session("a", 1, T2, ["k"]), session("b", 2, T2, ["k"]), session("o", 3, T1, ["k"])],
        of: { a: [M2, 1, 0, 0, 0, 1], b: [M2, 2, 0, 0, 0, 1], o: [M1, 3, 0, 0, 0, 1] },
        rows: ["a", "b", "o"].map((s) => [s, "k", null, 1, null, null, 0, 0, 1]),
        stats: [["k", 3, 0, M2]],
      },
      {
        remove: ["a"],
        of: { b: [M2, 2, 0, 0, 0, 1], o: [M1, 3, 0, 0, 0, 1] },
        rows: ["b", "o"].map((s) => [s, "k", null, 1, null, null, 0, 0, 1]),
        stats: [["k", 2, 0, M2]],
      },
      {
        remove: ["b"],
        of: { o: [M1, 3, 0, 0, 0, 1] },
        rows: [["o", "k", null, 1, null, null, 0, 0, 1]],
        stats: [["k", 1, 0, M1]],
      },
    ],
  },
  {
    name: "Sessions with no files have no rows",
    steps: [
      {
        upsert: [session("e", 1, T1, []), session("u", 2, T1, [], { confirmed: 0 })],
        of: {},
        rows: [],
        stats: [],
      },
    ],
  },
  {
    name: "root prefix and a folder named like the project",
    steps: [
      {
        upsert: [session("s", 1, T1, ["/Work/Proj/src/a", "proj/src/a"])],
        of: { s: [M1, 1, 0, 0, 0, 1] },
        rows: [
          ["s", "proj/src/a", null, 1, null, null, 0, 0, 2],
          ["s", "src/a", null, 1, null, null, 0, 0, 2],
        ],
        stats: [
          ["proj/src/a", 1, 0, M1],
          ["src/a", 1, 0, M1],
        ],
      },
    ],
  },
];
