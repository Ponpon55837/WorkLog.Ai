// Every query has a scenario or is listed (docs/testing.md, "每一句查詢都有情境"): the lists against the product source,
// and each way the check must go red, or stay green, on small programs of its own.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";
import {
  classifySites,
  observationProblems,
  readCallSiteLists,
  registrationProblems,
  repeatCount,
  type Lists,
} from "../../packages/storage/bench/lib/call-site-lists.mjs";
import { scanCallSites, type Scan } from "../../packages/storage/bench/lib/call-sites.mjs";
import { pointReads, readsOneRow } from "../../packages/storage/bench/lib/point-reads.mjs";

/** Node's own loader: the observer reads stack frames, whose files and positions Vitest's loader would rewrite. */
const load = createRequire(import.meta.url);
const { observeCallSites } = load(
  "../../packages/storage/bench/lib/call-site-observer.mjs",
) as typeof import("../../packages/storage/bench/lib/call-site-observer.mjs");

// A stack frame names the real path, and the temporary directory of macOS is a link.
const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-call-sites-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FILE = "packages/app/src/store.ts";
const SOURCE = `import type { DatabaseSync } from "node:sqlite";
export class Store {
  constructor(private readonly db: DatabaseSync) {}
  list(ids: string[]) {
    return this.db.prepare(\`SELECT n.id, n.title FROM notes n WHERE n.id IN (\${ids.map(() => "?").join(", ")})\`).all(...ids);
  }
  byTitle(title: string) {
    return this.db.prepare("SELECT id FROM notes WHERE title = ?").all(title);
  }
  twice(title: string) {
    return [this.byTitle(title), this.byTitle(title)];
  }
  rename(title: string, next: string) {
    const before = this.byTitle(title);
    this.db.prepare("UPDATE notes SET title = ? WHERE title = ?").run(next, title);
    return [before, this.byTitle(title)];
  }
  walk() {
    return [...this.db.prepare("SELECT id FROM notes ORDER BY id").iterate()].length;
  }
  count() {
    this.db.exec("SELECT count(*) FROM notes");
  }
}
export function outside(db: DatabaseSync) {
  return db.prepare("SELECT 1 AS one").get();
}
`;

const scans = new Map<string, Scan & { root: string; file: string }>();

/** `source` as the one file of a repository of its own, scanned once however many tests ask. */
function scanned(source = SOURCE) {
  const held = scans.get(source);
  if (held) return held;
  const own = join(root, String(scans.size));
  const file = join(own, FILE);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, source);
  const scan = { ...scanCallSites([file], own), root: own, file };
  scans.set(source, scan);
  return scan;
}

const keysOf = (source?: string) => scanned(source).sites.map(({ key }) => key);
const edited = (from: string, to: string) => {
  expect(SOURCE).toContain(from);
  return SOURCE.replace(from, to);
};

/** Lists that account for `keys` by the work bench alone. */
const listsFor = (keys: string[], change: Partial<Lists> = {}): Lists => ({
  measured: { scale: [], work: keys },
  maintenance: {},
  ledger: { most: 0, sites: {} },
  repeats: { most: 0, scale: {}, work: {} },
  wrappers: [],
  ...change,
});
const problemsOf = (keys: string[], lists: Lists, wrappers: string[] = []) =>
  registrationProblems({ keys, wrappers, points: new Set(), lists });

describe("the product source", () => {
  it("puts every call site in one class, and the lists name nothing else", async () => {
    const scan = scanCallSites();
    const points = await pointReads(scan);
    const lists = readCallSiteLists();
    const keys = scan.sites.map(({ key }) => key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(registrationProblems({ keys, wrappers: scan.wrappers, points, lists })).toEqual([]);
    const classes = [...classifySites(keys, points, lists).values()];
    expect(new Set(classes)).toEqual(new Set(["measured", "point read", "maintenance", "ledger"]));
    // Each reason is a sentence, not a mark; an audited Agent read is daily work whatever module it is in.
    for (const reason of Object.values(lists.maintenance)) expect(reason.length).toBeGreaterThan(15);
    expect(Object.keys(lists.maintenance)).not.toContain("packages/storage/src/agent-read-audit-service.ts");
  }, 60_000);
});

describe("the key of a call site", () => {
  it.each([
    ["another line", "export class Store {", "\n\n// moved\nexport class Store {"],
    ["line breaks and case", "SELECT id FROM notes WHERE title = ?", "select  id\\n from notes where TITLE = ?"],
    [
      "the alias of a table",
      "SELECT n.id, n.title FROM notes n WHERE n.id",
      "SELECT x.id, x.title FROM notes AS x WHERE x.id",
    ],
    ["the length of an IN list", '(${ids.map(() => "?").join(", ")})', "(?, ?, ?)"],
    ["a comment", "SELECT id FROM notes ORDER BY id", "SELECT id /* all */ FROM notes ORDER BY id"],
  ])("stays through %s", (_name, from, to) => {
    expect(keysOf(edited(from, to))).toEqual(keysOf());
  });

  it.each([
    ["a condition", 'WHERE title = ?").all', 'WHERE title = ? AND id > 1").all'],
    ["a column", "SELECT id FROM notes ORDER", "SELECT * FROM notes ORDER"],
    ["the function around it", "  walk() {", "  stroll() {"],
  ])("changes with %s", (_name, from, to) => {
    const [before, after] = [keysOf(), keysOf(edited(from, to))];
    expect(after).toHaveLength(before.length);
    expect(after.filter((key) => !before.includes(key))).toHaveLength(1);
  });

  it("tells two calls on one line apart, by the statement and, for one statement, by their order", () => {
    const two = (first: string, second: string) =>
      scanned(`import type { DatabaseSync } from "node:sqlite";
export const both = (db: DatabaseSync) => [db.prepare("${first}").get(), db.prepare("${second}").get()];`).sites;
    for (const sites of [two("SELECT 1", "SELECT 2"), two("SELECT 1", "SELECT 1")]) {
      expect(new Set(sites.map(({ key }) => key)).size).toBe(2);
      expect(sites[0]!.line).toBe(sites[1]!.line);
      expect(sites[0]!.column).toBeLessThan(sites[1]!.column);
    }
  });

  it("takes the SQL of db.exec, and not a regular expression's exec", () => {
    const { sites } = scanned(`import type { DatabaseSync } from "node:sqlite";
export const run = (db: DatabaseSync, text: string) => { db.exec("SELECT 1"); return /a/.exec(text); };`);
    expect(sites.map(({ method, shape }) => [method, shape])).toEqual([["exec", "select 1"]]);
  });
});

describe("a wrapper", () => {
  const WRAPPED = `import type { DatabaseSync } from "node:sqlite";
const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all();
const first = (db: DatabaseSync, sql: string) => rows(db, sql)[0];
export const one = (db: DatabaseSync) => first(db, "SELECT 1");
export const all = (db: DatabaseSync) => rows(db, "SELECT 2");
`;

  it("is no site: the calls that give it the text are, however many wrappers out", () => {
    const { sites, wrappers } = scanned(WRAPPED);
    expect(sites.map(({ shape }) => shape)).toEqual(["select 1", "select 2"]);
    expect(wrappers).toEqual([`${FILE}#first`, `${FILE}#rows`]);
  });

  it("is red until it is registered, and red when the registered one is gone", () => {
    const { sites, wrappers } = scanned(WRAPPED);
    const keys = sites.map(({ key }) => key);
    const lists = listsFor(keys, { wrappers: [`${FILE}#rows`] });
    expect(problemsOf(keys, lists, wrappers)).toEqual([`unregistered wrapper (its SQL is a parameter): ${FILE}#first`]);
    expect(problemsOf(keys, lists, [])).toEqual([`registered wrapper that is none any more: ${FILE}#rows`]);
  });
});

describe("a point read", () => {
  const database = new DatabaseSync(":memory:");
  database.exec(`CREATE TABLE notes (id INTEGER PRIMARY KEY, slug TEXT UNIQUE, project TEXT, place INTEGER, title TEXT,
    UNIQUE (project, place)); CREATE INDEX idx_notes_title ON notes (title)`);

  it.each([
    ["the rowid", "SELECT title FROM notes WHERE id = ?", true],
    ["a whole unique key", "SELECT title FROM notes WHERE project = ? AND place = ?", true],
    ["a unique key read twice", "SELECT (SELECT title FROM notes WHERE id = ?) FROM notes WHERE slug = ?", true],
    ["part of a unique key", "SELECT title FROM notes WHERE project = ?", false],
    ["an index that is not unique", "SELECT id FROM notes WHERE title = ?", false],
    ["a scan", "SELECT id FROM notes", false],
    ["a list of keys", "SELECT title FROM notes WHERE id IN (?, ?)", false],
    ["either of two keys", "SELECT title FROM notes WHERE id = ? OR id = ?", false],
    ["no value, of which a unique index holds many", "SELECT title FROM notes WHERE slug IS NULL", false],
    ["an insert, whose plan is empty", "INSERT INTO notes (id) VALUES (?)", false],
    ["an update by key, whose triggers no plan shows", "UPDATE notes SET title = ? WHERE id = ?", false],
  ])("%s", (_name, sql, expected) => {
    expect(readsOneRow(database, sql)).toBe(expected);
  });
});

describe("the registration", () => {
  const keys = keysOf();
  const [first, ...rest] = keys as [string, ...string[]];

  it("holds when every site is accounted for", () => {
    expect(problemsOf(keys, listsFor(keys))).toEqual([]);
    expect(problemsOf(keys, listsFor([], { maintenance: { [FILE]: "Only the upgrade runs it." } }))).toEqual([]);
  });

  it("is red for a new query without a scenario", () => {
    const added = keysOf(
      edited(
        "  walk() {",
        '  added() {\n    return this.db.prepare("SELECT title FROM notes").all();\n  }\n  walk() {',
      ),
    );
    const [key] = added.filter((one) => !keys.includes(one));
    expect(problemsOf(added, listsFor(keys))).toEqual([`query without a scenario or an entry: ${key}`]);
  });

  it("is red for a ledger entry too many, for one without a query, and for one that is measured", () => {
    const owed = { [first]: "count" };
    const ledger = (most: number, sites: Record<string, string>) => listsFor(rest, { ledger: { most, sites } });
    expect(problemsOf(keys, ledger(1, owed))).toEqual([]);
    expect(problemsOf(keys, ledger(0, owed))).toEqual(['ledger.json holds 1, its "most" says 0']);
    expect(problemsOf(keys, ledger(2, owed))).toEqual(['ledger.json holds 1, its "most" says 2: lower it']);
    expect(problemsOf(keys, ledger(2, { ...owed, "gone.ts#gone:0": "gone" }))).toEqual([
      "listed query that is not in the source: gone.ts#gone:0",
    ]);
    expect(problemsOf(keys, ledger(2, { ...owed, [rest[0]!]: "list" }))).toEqual([
      `ledger entry that is measured, take it out: ${rest[0]}`,
    ]);
  });

  it("is red for an empty scan, a measured site that is gone and a maintenance module without a query", () => {
    expect(problemsOf([], listsFor([]))).toEqual(["the scan found no call site"]);
    expect(problemsOf(rest, listsFor(keys))).toEqual([`listed query that is not in the source: ${first}`]);
    expect(problemsOf(keys, listsFor(keys, { maintenance: { "gone.ts": "Repair." } }))).toEqual([
      "maintenance module without a query: gone.ts",
    ]);
  });
});

describe("what a run reaches and asks again", () => {
  /** SOURCE built with a source map, as tsc builds a package, and its scan. */
  function built(source = SOURCE) {
    const scan = scanned(source);
    const { root, file } = scan;
    const dist = join(dirname(dirname(file)), "dist", "store.js");
    if (!existsSync(dist)) {
      const output = ts.transpileModule(source, {
        fileName: "store.ts",
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, sourceMap: true },
      });
      mkdirSync(dirname(dist));
      writeFileSync(join(dirname(dist), "package.json"), '{ "type": "module" }');
      writeFileSync(dist, output.outputText);
      writeFileSync(`${dist}.map`, output.sourceMapText!);
    }
    const module = load(dist);
    const database = new DatabaseSync(":memory:");
    database.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT); INSERT INTO notes (title) VALUES ('a')");
    return { module, scan, root, database, store: new module.Store(database) };
  }

  /** What `run` is seen to do. */
  function seen(run: (context: ReturnType<typeof built>) => unknown, source?: string) {
    const context = built(source);
    const observer = observeCallSites({ scan: context.scan, entries: context.module.Store, root: context.root });
    observer.watchNow(context.database, () => run(context));
    const keys = context.scan.sites.map(({ key }) => key);
    const keyOf = (name: string) => keys.find((key) => key.startsWith(`${FILE}#${name}:`))!;
    return { observed: observer.observed(), keys, keyOf };
  }

  it("names the site of each statement, through prepare, iterate and exec", () => {
    const { observed, keyOf } = seen(({ store }) => [store.byTitle("a"), store.walk(), store.count()]);
    expect(observed.stray).toEqual([]);
    expect(observed.reached).toEqual(["Store.byTitle", "Store.count", "Store.walk"].map(keyOf).sort());
  });

  it("names each site of one text whose statement is kept between calls", () => {
    const { observed, keyOf } = seen(
      ({ store }) => {
        store.db.exec("BEGIN");
        store.titles();
        store.titlesAgain();
        store.db.exec("COMMIT");
      },
      `import type { DatabaseSync, StatementSync } from "node:sqlite";
let kept: { prepare: unknown; statements: Map<string, StatementSync> } | undefined;
function prepared(db: DatabaseSync, sql: string): StatementSync {
  if (kept?.prepare !== db.prepare) kept = { prepare: db.prepare, statements: new Map() };
  const statement = kept.statements.get(sql) ?? db.prepare(sql);
  kept.statements.set(sql, statement);
  return statement;
}
export class Store {
  constructor(readonly db: DatabaseSync) {}
  titles() {
    return prepared(this.db, "SELECT title FROM notes").all();
  }
  titlesAgain() {
    return prepared(this.db, "SELECT title FROM notes").all();
  }
}
`,
    );
    expect(observed.stray).toEqual([]);
    expect(observed.reached).toEqual(["Store.titles", "Store.titlesAgain"].map(keyOf).sort());
  });

  it("is red when a scenario is gone: the sites only it reached are named", () => {
    const whole = seen(({ store }) => [store.byTitle("a"), store.walk()]);
    const less = seen(({ store }) => store.byTitle("a"));
    const lists = listsFor(whole.observed.reached);
    expect(observationProblems("work", whole.observed, lists)).toEqual([]);
    expect(observationProblems("work", less.observed, lists)).toEqual([
      `no work scenario reaches it any more: ${less.keyOf("Store.walk")}`,
    ]);
    expect(observationProblems("work", whole.observed, listsFor(less.observed.reached))).toEqual([
      `reached by work, not in measured.json: ${whole.keyOf("Store.walk")}`,
    ]);
  });

  it("is red when the observer was not attached", () => {
    const { scan, module, root, store } = built();
    const observer = observeCallSites({ scan, entries: module.Store, root });
    store.byTitle("a");
    expect(observationProblems("scale", observer.observed(), listsFor([]))).toEqual([
      "no call site was reached: the scale bench's observer was not attached",
    ]);
  });

  it("is red when a statement runs from a place the scan does not list", () => {
    const context = built();
    const sites = context.scan.sites.filter(({ key }) => !key.includes("byTitle"));
    const observer = observeCallSites({
      scan: { sites, passages: context.scan.passages },
      entries: context.module.Store,
      root: context.root,
    });
    observer.watchNow(context.database, () => [context.store.byTitle("a"), context.store.walk()]);
    const { stray, reached } = observer.observed();
    expect(stray).toEqual([expect.stringMatching(/store\.ts:8:20 ran SELECT id FROM notes WHERE title = \?$/)]);
    expect(observationProblems("work", observer.observed(), listsFor(reached))).toEqual([
      `a query ran from a place the scan does not know: ${stray[0]}`,
    ]);
  });

  it("counts the questions of an inherited method under its name, for each call", () => {
    const { observed, keyOf } = seen(
      ({ store }) => [store.twice("a"), store.twice("a")],
      `${edited(
        "    return [this.byTitle(title), this.byTitle(title)];",
        '    this.db.exec("BEGIN");\n    const read = [this.byTitle(title), this.byTitle(title)];\n    this.db.exec("COMMIT");\n    return read;',
      ).replace("export class Store", "class Inherited")}
export class Store extends Inherited {}
`,
    );
    expect(observed.repeats).toEqual({ twice: { [keyOf("Inherited.byTitle")]: 1 } });
  });

  it("counts a question one entry asks again, and is red above and below the listed number", () => {
    const transaction = (run: string) => edited("    return [this.byTitle(title), this.byTitle(title)];", run);
    const { observed, keyOf } = seen(
      ({ store }) => store.twice("a"),
      transaction(
        '    this.db.exec("BEGIN");\n    const read = [this.byTitle(title), this.byTitle(title), this.byTitle("b")];\n    this.db.exec("COMMIT");\n    return read;',
      ),
    );
    const site = keyOf("Store.byTitle");
    expect(observed.repeats).toEqual({ twice: { [site]: 1 } });
    const listed = (times: number) =>
      listsFor(observed.reached, { repeats: { most: times, scale: {}, work: { twice: { [site]: times } } } });
    expect(repeatCount(listed(3).repeats)).toBe(3);
    expect(observationProblems("work", observed, listed(1))).toEqual([]);
    expect(observationProblems("work", observed, listsFor(observed.reached))).toEqual([
      `twice asks the same question 1 time(s) again, 0 listed: ${site}`,
    ]);
    expect(observationProblems("work", observed, listed(2))).toEqual([
      `twice asks again 1 time(s), lower the 2 in repeats.json: ${site}`,
    ]);
  });

  it("lets the connection's change count be asked again, by that one text; any question to a table is red", () => {
    const asks = (sql: string) =>
      seen(
        ({ store, database }) => {
          database.exec("BEGIN");
          store.twice("a");
          database.exec("COMMIT");
        },
        edited(
          "    return [this.byTitle(title), this.byTitle(title)];",
          `    const ask = () => this.db.prepare("${sql}").all();\n    return [ask(), ask()];`,
        ),
      ).observed.sameSnapshot;
    expect(asks("SELECT total_changes() AS changes")).toBe(0);
    for (const sql of [
      "SELECT id FROM notes",
      "SELECT 1 FROM notes LIMIT 1",
      "SELECT total_changes() AS changes FROM notes",
      "SELECT total_changes() AS changes, (SELECT max(id) FROM notes) AS last",
    ])
      expect(asks(sql)).toBe(1);
  });

  it("takes a read before and one after a write for two questions, in one transaction too", () => {
    const { observed } = seen(({ store, database }) => {
      store.rename("a", "b");
      database.exec("BEGIN");
      store.rename("b", "c");
      database.exec("COMMIT");
    });
    expect(observed).toMatchObject({ repeats: {}, sameSnapshot: 0, acrossSnapshots: 0 });
  });

  it("only reports the same question in two snapshots, and does not carry one entry's reads to the next", () => {
    const apart = seen(({ store }) => store.twice("a"));
    expect(apart.observed).toMatchObject({ repeats: {}, sameSnapshot: 0, acrossSnapshots: 1 });
    const calls = seen(({ store, database }) => {
      database.exec("BEGIN");
      store.byTitle("a");
      store.byTitle("a");
      database.exec("COMMIT");
    });
    expect(calls.observed).toMatchObject({ repeats: {}, sameSnapshot: 0, acrossSnapshots: 0 });
  });

  it("gives SQL run outside every entry to the function the bench called", () => {
    const { observed, keyOf } = seen(({ module, database }) => {
      database.exec("BEGIN");
      module.outside(database);
      module.outside(database);
      database.exec("COMMIT");
    });
    expect(observed.repeats).toEqual({ "outside()": { [keyOf("outside")]: 1 } });
  });
});
