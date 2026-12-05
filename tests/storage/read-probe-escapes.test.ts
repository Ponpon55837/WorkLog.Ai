// Routes to SQL work the read probes must count or refuse (#659 work gates, red team round 2, M1): each test ran work
// that measured as zero before round 3. "Refused" means the probe ends with ReadProbeUncountedError, so the work can
// never pass a gate as zero. Synthetic data only.
import * as nodeSqlite from "node:sqlite";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { vmStepsAvailable, withProcessReadProbe, withReadProbe } from "../../packages/storage/src/query/read-probe.js";

const opened: DatabaseSync[] = [];

// Node 24.7.0 has none of these routes (no tag store, no serialize, no exported Session), so there is nothing to refuse.
const database = DatabaseSync.prototype as unknown as Record<string, unknown>;
const hasTagStore = typeof database.createTagStore === "function";
const hasSerialize = ["serialize", "deserialize", "createSession", "applyChangeset"].every(
  (name) => typeof database[name] === "function",
);

afterEach(() => {
  for (const db of opened.splice(0)) if (db.isOpen) db.close();
});

function setup() {
  const db = new DatabaseSync(":memory:");
  opened.push(db);
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); CREATE TABLE u (id INTEGER PRIMARY KEY, v TEXT)");
  const insert = db.prepare("INSERT INTO t (v) VALUES (?)");
  for (let index = 0; index < 3000; index += 1) insert.run(`x${index % 97}`);
  return db;
}

const QUADRATIC = "SELECT COUNT(*) AS n FROM t a, t b WHERE a.v = b.v AND a.id < 300";

/** What a probe made of `run`: its counts, or that it refused the run as uncounted. */
async function probed(run: () => unknown) {
  try {
    const { totals } = await withProcessReadProbe(run);
    return { refused: false, executions: totals.executions, vmSteps: totals.vmSteps ?? 0, changes: totals.changes };
  } catch (error) {
    if ((error as Error).name !== "ReadProbeUncountedError") throw error;
    return { refused: true, executions: 0, vmSteps: 0, changes: 0 };
  }
}

describe("read probe escapes", () => {
  it.skipIf(!hasTagStore)(
    "refuses a tag store's statements, from a store made before (Node 26) or inside the probe",
    async () => {
      const db = setup();
      type TagStore = { all(strings: TemplateStringsArray, ...values: unknown[]): unknown };
      const before = (db as unknown as { createTagStore(): TagStore }).createTagStore();
      before.all`SELECT 1`;
      // Node 24 gives each tag store its own prototype, so a store made before the probe is not seen there.
      if (Object.getPrototypeOf(before) === Object.getPrototypeOf(db.createTagStore()))
        expect(
          await probed(() => before.all`SELECT COUNT(*) AS n FROM t a, t b WHERE a.v = b.v AND a.id < ${300}`),
        ).toMatchObject({ refused: true });
      expect(
        await probed(() => (db as unknown as { createTagStore(): TagStore }).createTagStore().all`SELECT ${1}`),
      ).toMatchObject({ refused: true });
    },
  );

  it("counts an iterate() pulled by hand and never returned, with the rows it pulled", async () => {
    const db = setup();
    const { totals } = await withProcessReadProbe(() => {
      const rows = db.prepare(`${QUADRATIC} UNION ALL SELECT id FROM t`).iterate();
      for (let index = 0; index < 5; index += 1) rows.next();
    });
    expect(totals).toMatchObject({ executions: 1, rows: 5 });
    if (vmStepsAvailable()) expect(totals.vmSteps).toBeGreaterThan(10_000);
  });

  it("records an unfinished iteration before the same statement runs again", () => {
    const db = setup();
    const { totals } = withReadProbe(db, () => {
      const statement = db.prepare("SELECT id FROM t");
      const rows = statement.iterate();
      rows.next();
      rows.next();
      statement.all();
    });
    expect(totals).toMatchObject({ executions: 2, rows: 2 + 3000 });
  });

  it("refuses a statement cached from an earlier probe", async () => {
    const db = setup();
    let cached: StatementSync | undefined;
    await withProcessReadProbe(() => {
      cached = db.prepare(QUADRATIC);
      cached.all();
    });
    expect(await probed(() => cached!.all())).toMatchObject({ refused: true });
  });

  it("counts the writes of a connection closed with Symbol.dispose", async () => {
    const result = await probed(() => {
      const db = new DatabaseSync(":memory:");
      db.prepare("CREATE TABLE z (v)").run();
      const insert = db.prepare("INSERT INTO z VALUES (1)");
      for (let index = 0; index < 1000; index += 1) insert.run();
      (db as unknown as { [Symbol.dispose](): void })[Symbol.dispose]();
    });
    expect(result).toMatchObject({ refused: false });
    expect(result.changes).toBeGreaterThanOrEqual(1000);
  });

  it("withReadProbe refuses exec on another connection inside the probe", () => {
    const db = setup();
    const other = new DatabaseSync(":memory:");
    opened.push(other);
    expect(() =>
      withReadProbe(db, () => {
        other.exec(
          "CREATE TABLE q (v); WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 100000) INSERT INTO q SELECT i FROM c",
        );
        db.prepare("SELECT 1").get();
      }),
    ).toThrow(expect.objectContaining({ name: "ReadProbeUncountedError" }));
  });

  it.skipIf(!hasSerialize)("refuses serialize, deserialize, a changeset and a session's changeset", async () => {
    const db = setup();
    const copy = db.serialize();
    expect(await probed(() => db.serialize())).toMatchObject({ refused: true });
    const target = new DatabaseSync(":memory:");
    opened.push(target);
    expect(await probed(() => target.deserialize(copy))).toMatchObject({ refused: true });
    const session = db.createSession();
    db.prepare("INSERT INTO t (v) VALUES ('y')").run();
    const changes = session.changeset();
    expect(await probed(() => session.changeset())).toMatchObject({ refused: true });
    expect(await probed(() => target.applyChangeset(changes))).toMatchObject({ refused: true });
  });

  it("classifies every method of node:sqlite's classes, so a method a new Node adds fails here first", () => {
    // counted: the probe counts it. refused: tested above. none: runs no SQL of its own (a JavaScript callback a
    // statement calls is counted through that statement's VM steps; its JavaScript is not, docs/testing.md).
    const classified: Record<string, { counted?: string[]; refused?: string[]; none: string[] }> = {
      DatabaseSync: {
        counted: ["prepare", "close", "Symbol(Symbol.dispose)"],
        refused: ["exec", "createTagStore", "applyChangeset", "serialize", "deserialize"],
        none: [
          "open",
          "function",
          "aggregate",
          "createModule",
          "location",
          "createSession",
          "enableLoadExtension",
          "enableDefensive",
          "loadExtension",
          "setAuthorizer",
          "constructor",
        ],
      },
      StatementSync: {
        counted: ["all", "get", "iterate", "run"],
        none: [
          "columns",
          "stat",
          "resetStats",
          "setAllowBareNamedParameters",
          "setAllowUnknownNamedParameters",
          "setReadBigInts",
          "setReturnArrays",
          "close",
          "Symbol(Symbol.dispose)",
          "constructor",
        ],
      },
      "tag store": { refused: ["all", "get", "iterate", "run"], none: ["clear", "constructor"] },
      Session: { refused: ["changeset", "patchset"], none: ["close", "Symbol(Symbol.dispose)", "constructor"] },
    };
    const db = new DatabaseSync(":memory:");
    opened.push(db);
    const prototypes: Record<string, object> = {
      DatabaseSync: DatabaseSync.prototype,
      StatementSync: StatementSync.prototype,
      ...(hasTagStore ? { "tag store": Object.getPrototypeOf(db.createTagStore()) as object } : {}),
      ...(typeof db.createSession === "function"
        ? { Session: Object.getPrototypeOf(db.createSession()) as object }
        : {}),
    };
    // Node 26 exports Database and Statement as the same classes as DatabaseSync and StatementSync; a separate class
    // would be a route the probe does not watch.
    // (The storage tests' DatabaseSync is a subclass of the real one, sqlite-no-flush.ts, which Database still names.)
    const known = new Set<unknown>([
      DatabaseSync,
      Object.getPrototypeOf(DatabaseSync),
      StatementSync,
      "Session" in nodeSqlite ? (nodeSqlite as Record<string, unknown>).Session : undefined,
    ]);
    const classes = Object.entries(nodeSqlite).filter(
      ([, value]) => typeof value === "function" && value !== nodeSqlite.backup,
    );
    expect(classes.filter(([, value]) => !known.has(value)).map(([name]) => name)).toEqual([]);
    for (const [name, prototype] of Object.entries(prototypes)) {
      const methods = Reflect.ownKeys(prototype).map(String);
      const { counted = [], refused = [], none } = classified[name]!;
      const unknown = methods.filter((method) => ![...counted, ...refused, ...none].includes(method));
      expect(unknown, `${name}: classify these methods in the read probe`).toEqual([]);
    }
  });
});
