// Small cases with hand-written answers. A case is a list of steps and expectations in order; ids name Sessions.
// `raw` writes the stored JSON as given: rows an import or an older version can hold, which finalize would normalize.
// `product` on an expectation says how the read at bfda28ba differs: "product" (its answer is wrong by the contract
// and by the recorded facts) or "normalization" (its path rule is another one, on purpose).
const day = (n, hour = 12) => new Date(Date.UTC(2026, 0, n, hour)).toISOString();
const numbered = (count, prefix) => Array.from({ length: count }, (_, index) => `${prefix}-${index}.ts`);
const renamed = (from, to) => ({ path: to, previousPath: from, status: "renamed" });

const project = (name = "alpha", status) => ({ op: "project", project: name, status });
const done = (id, n, files, more = {}) => ({ op: "finalize", project: "alpha", id, at: day(n), files, ...more });
const moved = (id, n, pairs, more = {}) => done(id, n, [], { changes: pairs.map(([a, b]) => renamed(a, b)), ...more });
const expect = (mode, path, members, more = {}) => ({ expect: { project: "alpha", mode, path, members, ...more } });
const key = (path, members, more) => expect("key", path, members, more);
const exact = (path, members, more) => expect("exact", path, members, more);
const hint = (session, n, previousPaths, uncertain = false) => ({
  [session]: { previousPaths, uncertain, until: { session, completedAt: day(n) } },
});

const LONG_OLD = `src/${"deep-".repeat(180)}/lamp.ts`;

export const FIXTURES = [
  {
    name: "#572 five Sessions: rename, and the old name reused later",
    script: [
      project(),
      done("s1", 1, ["src/ancienne.ts"]),
      done("s2", 2, ["src/ancienne.ts"]),
      moved("s3", 3, [["src/ancienne.ts", "src/current.ts"]]),
      done("s4", 4, ["src/current.ts"]),
      done("s5", 5, ["src/ancienne.ts"]),
      key("src/ancienne.ts", ["s5", "s3", "s2", "s1"], { hints: {} }),
      key("src/current.ts", ["s4", "s3"], {
        hints: hint("s3", 3, ["src/ancienne.ts"]),
        earlier: { via: "s3", members: ["s2", "s1"] },
      }),
    ],
  },
  {
    name: "rename chain a -> b -> c over Sessions",
    script: [
      project(),
      done("s1", 1, ["src/a.ts"]),
      moved("s2", 2, [["src/a.ts", "src/b.ts"]]),
      moved("s3", 3, [["src/b.ts", "src/c.ts"]]),
      done("s4", 4, ["src/c.ts"]),
      key("src/c.ts", ["s4", "s3"], { hints: hint("s3", 3, ["src/b.ts"]) }),
      key("src/b.ts", ["s3", "s2"], { hints: hint("s2", 2, ["src/a.ts"]) }),
      key("src/a.ts", ["s2", "s1"], { hints: {} }),
    ],
  },
  {
    name: "a -> b and x -> a in one Session: no recorded order",
    script: [
      project(),
      done("s1", 1, ["src/a.ts"]),
      done("s2", 2, ["src/x.ts"]),
      moved("s3", 3, [
        ["src/a.ts", "src/b.ts"],
        ["src/x.ts", "src/a.ts"],
      ]),
      key("src/a.ts", ["s3", "s1"], { hints: hint("s3", 3, ["src/x.ts"], true) }),
      key("src/b.ts", ["s3"], { hints: hint("s3", 3, ["src/a.ts"], true) }),
      key("src/x.ts", ["s3", "s2"], { hints: {} }),
    ],
  },
  {
    name: "independent renames, and two sources of one destination",
    script: [
      project(),
      moved("s1", 1, [
        ["src/p.ts", "src/q.ts"],
        ["src/r.ts", "src/t.ts"],
      ]),
      moved("s2", 2, [
        ["src/m1.ts", "src/m.ts"],
        ["src/m2.ts", "src/m.ts"],
      ]),
      key("src/q.ts", ["s1"], { hints: hint("s1", 1, ["src/p.ts"]) }),
      key("src/t.ts", ["s1"], { hints: hint("s1", 1, ["src/r.ts"]) }),
      key("src/m.ts", ["s2"], { hints: hint("s2", 2, ["src/m1.ts", "src/m2.ts"], true) }),
    ],
  },
  {
    name: "a rename voided, then restored",
    script: [
      project(),
      done("s1", 1, ["src/a.ts"]),
      moved("s2", 2, [["src/a.ts", "src/b.ts"]], { status: "failed", pending: 1 }),
      done("s3", 3, ["src/b.ts"]),
      { op: "void", id: "s2" },
      key("src/b.ts", ["s3"], { hints: {}, verification: { passed: 1 }, pending: 0, attention: [] }),
      key("src/a.ts", ["s1"]),
      { op: "restore", id: "s2" },
      key("src/b.ts", ["s3", "s2"], {
        hints: hint("s2", 2, ["src/a.ts"]),
        verification: { passed: 1, failed: 1 },
        pending: 1,
        attention: ["s2"],
      }),
    ],
  },
  {
    name: "the same file names in two projects",
    script: [
      project(),
      project("beta"),
      done("s1", 1, ["src/a.ts"]),
      { op: "finalize", project: "beta", id: "b1", at: day(2), files: [], changes: [renamed("src/a.ts", "src/b.ts")] },
      done("s2", 3, ["src/b.ts"], { status: "failed", pending: 1 }),
      key("src/a.ts", ["s1"]),
      key("src/b.ts", ["s2"], { hints: {} }),
      key("src/b.ts", ["b1"], {
        project: "beta",
        hints: hint("b1", 2, ["src/a.ts"]),
        pending: 0,
        attention: [],
      }),
    ],
  },
  {
    name: "a long previous path is given whole, and its beginning finds nothing",
    script: [
      project(),
      moved("s1", 1, [[LONG_OLD, "src/short.ts"]]),
      key("src/short.ts", ["s1"], { hints: hint("s1", 1, [LONG_OLD]) }),
      key(LONG_OLD, ["s1"], { hints: {} }),
      key(LONG_OLD.slice(0, 500), []),
    ],
  },
  {
    name: "#592 two spellings of one key",
    script: [
      project(),
      done("s1", 1, ["src/Rules.ts"], { status: "failed", pending: 1 }),
      done("s2", 2, ["src/rules.ts"]),
      done("s3", 3, ["src/Unique.ts"]),
      ...["src/Rules.ts", "src/rules.ts", "SRC/RULES.TS"].map((path) =>
        key(path, ["s2", "s1"], {
          verification: { failed: 1, passed: 1 },
          pending: 1,
          attention: ["s1"],
          spellings: ["src/Rules.ts", "src/rules.ts"],
        }),
      ),
      exact("src/Rules.ts", ["s1"], { verification: { failed: 1 }, pending: 1, attention: ["s1"] }),
      exact("src/rules.ts", ["s2"], { verification: { passed: 1 }, pending: 0, attention: [] }),
      exact("SRC/RULES.TS", []),
      key("SRC/UNIQUE.TS", ["s3"], { spellings: ["src/Unique.ts"] }),
      { expectFiles: { project: "alpha", mode: "exact", paths: ["src/Rules.ts", "src/rules.ts"], ids: [["s1"], ["s2"]] } },
      { expectFiles: { project: "alpha", mode: "key", paths: ["src/Rules.ts", "src/rules.ts"], ids: [["s2", "s1"]] } },
    ],
  },
  {
    name: "a case-only rename",
    script: [
      project(),
      done("s1", 1, ["src/Lamp.ts"]),
      moved("s2", 2, [["src/Lamp.ts", "src/lamp.ts"]]),
      done("s3", 3, ["src/lamp.ts"]),
      key("src/lamp.ts", ["s3", "s2", "s1"], { hints: {}, spellings: ["src/Lamp.ts", "src/lamp.ts"] }),
      exact("src/lamp.ts", ["s3", "s2"], { hints: hint("s2", 2, ["src/Lamp.ts"]) }),
      exact("src/Lamp.ts", ["s2", "s1"], { hints: {} }),
    ],
  },
  {
    name: "one Session with two files that differ only by case",
    script: [
      project(),
      done("s1", 1, ["docs/README.md", "docs/readme.md"], { status: "not_run", pending: 2 }),
      done("s2", 2, ["docs/other.md"]),
      key("docs/readme.md", ["s1"], { verification: { not_run: 1 }, pending: 2, attention: ["s1"] }),
      exact("docs/README.md", ["s1"]),
      exact("docs/readme.md", ["s1"]),
      exact("docs/Readme.md", []),
    ],
  },
  {
    name: "NFC and NFD, dotted capital I",
    script: [
      project(),
      done("s1", 1, ["src/caf\u00e9.ts"]),
      done("s2", 2, ["src/cafe\u0301.ts"]),
      done("s3", 3, ["src/\u0130.ts"]),
      done("s4", 4, ["src/i.ts"]),
      key("src/caf\u00e9.ts", ["s2", "s1"], { product: "product", why: "no NFC in the key" }),
      exact("src/caf\u00e9.ts", ["s1"]),
      exact("src/cafe\u0301.ts", ["s2"]),
      key("src/\u0130.ts", ["s3"]),
      key("src/i.ts", ["s4"]),
      key("src/I.ts", ["s4"]),
      done("s5", 5, ["src/J\u030c.ts"]),
      done("s6", 6, ["src/\u01f0.ts"]),
      key("src/J\u030c.ts", ["s6", "s5"], { product: "product", why: "no NFC in the key" }),
      key("src/\u01f0.ts", ["s6", "s5"], { product: "product", why: "no NFC in the key" }),
      exact("src/J\u030c.ts", ["s5"]),
    ],
  },
  {
    name: "separators: backslash, ./, //, a trailing /, and .. kept",
    script: [
      project(),
      done("s1", 1, ["src\\win.ts"], { raw: true }),
      done("s2", 2, ["./src/win.ts"], { raw: true }),
      done("s3", 3, ["src/win.ts/"], { raw: true }),
      done("s4", 4, ["src/sub/../win.ts"], { raw: true }),
      key("src/win.ts", ["s3", "s2", "s1"], { spellings: ["src/win.ts"] }),
      exact("src\\win.ts", ["s3", "s2", "s1"]),
      key("src/sub/../win.ts", ["s4"]),
      done("s5", 5, ["src//win.ts"], { raw: true }),
      done("s6", 6, ["././src/win.ts"], { raw: true }),
      done("s7", 7, [".//src/win.ts"], { raw: true }),
      key("src/win.ts", ["s7", "s6", "s5", "s3", "s2", "s1"], { product: "normalization", why: "// is kept, one ./ is cut" }),
      exact(".\\src//win.ts", ["s7", "s6", "s5", "s3", "s2", "s1"]),
    ],
  },
  {
    name: "a file name that ends in :12, and a line anchor",
    script: [
      project(),
      done("s1", 1, ["src/note.ts"]),
      done("s2", 2, ["src/note.ts:12"]),
      done("s3", 3, ["src/note.ts#L7"]),
      key("src/note.ts", ["s1"], { product: "normalization", why: "a line suffix is cut" }),
      key("src/note.ts:12", ["s2"], { product: "normalization", why: "a line suffix is cut" }),
      exact("src/note.ts#L7", ["s3"]),
    ],
  },
  {
    name: "a folder named like the project",
    script: [
      project(),
      done("s1", 1, ["src/a.ts"]),
      done("s2", 2, ["alpha/src/a.ts"]),
      key("src/a.ts", ["s1"], { product: "normalization", why: "a leading project name is cut" }),
      key("alpha/src/a.ts", ["s2"], { product: "normalization", why: "a leading project name is cut" }),
    ],
  },
  {
    name: "in progress, four Sessions at one instant, a paused project",
    script: [
      project(),
      done("s1", 1, ["src/a.ts"], { status: "in_progress" }),
      done("t1", 2, ["src/a.ts"], { status: "failed" }),
      done("t2", 2, ["src/a.ts"]),
      done("t3", 2, ["src/a.ts"], { status: "not_run" }),
      done("t4", 2, ["src/a.ts"]),
      key("src/a.ts", ["t4", "t3", "t2", "t1", "s1"], {
        verification: { in_progress: 1, failed: 1, not_run: 1, passed: 2 },
        attention: ["t3", "t1"],
      }),
      project("alpha", "paused"),
      { expect: { project: "alpha", mode: "key", path: "src/a.ts", outcome: "skipped" } },
      project("alpha", "tracked"),
      key("src/a.ts", ["t4", "t3", "t2", "t1", "s1"]),
    ],
  },
  {
    name: "rename ends that only the rename list records",
    script: [
      project(),
      moved("s1", 1, [["src/old.ts", "src/new.ts"]], { raw: true }),
      key("src/old.ts", ["s1"], { product: "product", why: "the rename list is not read" }),
      key("src/new.ts", ["s1"], {
        hints: hint("s1", 1, ["src/old.ts"]),
        product: "product",
        why: "the rename list is not read",
      }),
    ],
  },
  {
    name: "one file added and one deleted is no rename",
    script: [
      project(),
      done("s1", 1, ["src/old.ts", "src/new.ts"], {
        changes: [
          { path: "src/new.ts", status: "added" },
          { path: "src/old.ts", status: "deleted" },
        ],
      }),
      key("src/new.ts", ["s1"], { hints: {} }),
      key("src/old.ts", ["s1"], { hints: {} }),
    ],
  },
  {
    name: "K and K + 1 path rows",
    script: [
      project(),
      project("beta"),
      done("s1", 1, ["src/a.ts"]),
      done("full", 2, [...numbered(799, "src/file"), "src/a.ts"]),
      { op: "finalize", project: "beta", id: "b1", at: day(1), files: ["src/a.ts"] },
      key("src/a.ts", ["full", "s1"], { complete: true }),
      done("over", 3, [...numbered(800, "src/file"), "src/a.ts"], { status: "failed", pending: 1 }),
      key("src/a.ts", ["full", "s1"], { complete: false, attention: [], pending: 0, product: "oversize" }),
      exact("src/a.ts", ["full", "s1"], { complete: false }),
      key("src/never.ts", [], { complete: false }),
      key("src/a.ts", ["b1"], { project: "beta", complete: true }),
      { op: "files", id: "over", files: ["src/a.ts"] },
      key("src/a.ts", ["over", "full", "s1"], { complete: true, attention: ["over"], pending: 1 }),
      { op: "files", id: "full", files: numbered(801, "src/file") },
      key("src/a.ts", ["over", "s1"], { complete: false }),
      { op: "void", id: "full" },
      key("src/a.ts", ["over", "s1"], { complete: true }),
    ],
  },
  {
    name: "K counts both lists together",
    script: [
      project(),
      done("s1", 1, ["src/a.ts"]),
      done("both", 2, [...numbered(789, "src/file"), "src/a.ts"], {
        changes: Array.from({ length: 5 }, (_, n) => renamed(`src/old-${n}.ts`, `src/new-${n}.ts`)),
        raw: true,
      }),
      key("src/a.ts", ["both", "s1"], { complete: true }),
      done("renames", 3, [], {
        changes: Array.from({ length: 401 }, (_, n) => renamed(`src/from-${n}.ts`, `src/to-${n}.ts`)),
        raw: true,
      }),
      key("src/a.ts", ["both", "s1"], { complete: false }),
      key("src/to-1.ts", [], { complete: false }),
      { op: "void", id: "renames" },
      { op: "files", id: "both", files: [...numbered(789, "src/file"), "src/a.ts"], raw: true, changes: [
        ...Array.from({ length: 6 }, (_, n) => renamed(`src/old-${n}.ts`, `src/new-${n}.ts`)),
      ] },
      key("src/a.ts", ["s1"], { complete: false, product: "oversize" }),
    ],
  },
  {
    name: "cursors belong to one project, path and mode",
    script: [
      project(),
      project("beta"),
      ...["s1", "s2", "s3"].map((id, n) => done(id, n + 1, ["src/rules.ts", "src/lens.ts"])),
      ...["b1", "b2"].map((id, n) => ({ op: "finalize", project: "beta", id, at: day(n + 1), files: ["src/rules.ts"] })),
      key("src/rules.ts", ["s3", "s2", "s1"]),
      ...["key", "exact"].map((mode) => ({
        expectRefused: {
          from: { project: "alpha", path: "src/rules.ts", mode },
          others: [
            { project: "alpha", path: "src/rules.ts", mode: mode === "key" ? "exact" : "key" },
            { project: "alpha", path: "src/lens.ts", mode },
            { project: "beta", path: "src/rules.ts", mode },
          ],
        },
      })),
    ],
  },
];
