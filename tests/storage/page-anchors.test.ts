// A page's anchor list as a connection-local table: who owns it, when its reads close, and where its name may appear.
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { PAGE_ANCHORS, withPageAnchors } from "../../packages/storage/src/query/page-anchors.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const LIST_SQL = `SELECT a.pos, a.id, a.after FROM ${PAGE_ANCHORS} a ORDER BY a.pos`;
const ENTRIES = [
  ["a", 0],
  ["b", 7],
  ["c", 0],
] as const;
const ROOT = join(import.meta.dirname, "..", "..");

const directories: string[] = [];

function inRead<T>(db: DatabaseSync, body: () => T): T {
  db.exec("BEGIN");
  try {
    return body();
  } finally {
    db.exec("ROLLBACK");
  }
}

function pulled(iterator: Iterator<unknown>): unknown[] {
  const rows: unknown[] = [];
  for (let next = iterator.next(); !next.done; next = iterator.next()) rows.push(next.value);
  return rows;
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (name === "node_modules" || name === "dist") return [];
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|mts|mjs|js|py)$/.test(name) ? [path] : [];
  });
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("withPageAnchors", () => {
  it("reads the list in its order with each anchor's own after", () => {
    const db = new DatabaseSync(":memory:");
    const rows = inRead(db, () => withPageAnchors(db, ENTRIES, (anchors) => pulled(anchors.iterate(LIST_SQL))));
    expect(rows).toEqual([
      { pos: 0, id: "a", after: 0 },
      { pos: 1, id: "b", after: 7 },
      { pos: 2, id: "c", after: 0 },
    ]);
  });

  it("runs no statement for an empty list", () => {
    const db = new DatabaseSync(":memory:");
    const { value, totals } = withReadProbe(db, () =>
      inRead(db, () => withPageAnchors(db, [], (anchors) => pulled(anchors.iterate(LIST_SQL)))),
    );
    expect(value).toEqual([]);
    expect(totals.executions).toBe(0);
  });

  it("refuses a second list on the connection inside the scope, and still closes the first one's reads", () => {
    const db = new DatabaseSync(":memory:");
    let first: Iterator<unknown> | undefined;
    inRead(db, () => {
      expect(() =>
        withPageAnchors(db, ENTRIES, (anchors) => {
          first = anchors.iterate(LIST_SQL);
          first.next();
          return withPageAnchors(db, [["z", 0]], () => undefined);
        }),
      ).toThrow(/already holds/);
      expect(() => first!.next()).toThrow(/after its scope ended/);
      // The connection is free again, and the table holds this list only.
      expect(withPageAnchors(db, [["z", 0]], (anchors) => pulled(anchors.iterate(LIST_SQL)))).toEqual([
        { pos: 0, id: "z", after: 0 },
      ]);
    });
  });

  it("makes a read that escaped its scope throw instead of reading another list", () => {
    const db = new DatabaseSync(":memory:");
    inRead(db, () => {
      const escaped = withPageAnchors(db, ENTRIES, (anchors) => anchors.iterate(LIST_SQL));
      withPageAnchors(db, [["z", 0]], () => undefined);
      expect(() => escaped.next()).toThrow(/after its scope ended/);
    });
  });

  it("opens a new statement per read, so two reads of one text pulled in turn each read the whole list", () => {
    const db = new DatabaseSync(":memory:");
    const [left, right] = inRead(db, () =>
      withPageAnchors(db, ENTRIES, (anchors) => {
        const one = anchors.iterate(LIST_SQL);
        const two = anchors.iterate(LIST_SQL);
        const a: unknown[] = [];
        const b: unknown[] = [];
        for (let index = 0; index < ENTRIES.length + 1; index += 1) {
          const x = one.next();
          const y = two.next();
          if (!x.done) a.push(x.value);
          if (!y.done) b.push(y.value);
        }
        return [a, b];
      }),
    );
    expect(left).toHaveLength(ENTRIES.length);
    expect(right).toEqual(left);
  });

  it("works inside a write transaction already open and leaves no rows once that rolls back", () => {
    const db = new DatabaseSync(":memory:");
    inRead(db, () => withPageAnchors(db, [["seed", 0]], () => undefined));
    // The first read rolled back, and the table with it: each scope creates it when absent.
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS page_anchors (pos INTEGER PRIMARY KEY, id TEXT NOT NULL, after INTEGER NOT NULL) STRICT",
    );
    db.exec("BEGIN IMMEDIATE");
    const rows = withPageAnchors(db, ENTRIES, (anchors) => pulled(anchors.iterate(LIST_SQL)));
    db.exec("ROLLBACK");
    expect(rows).toHaveLength(ENTRIES.length);
    expect(db.prepare(`SELECT COUNT(*) AS total FROM ${PAGE_ANCHORS}`).get()).toEqual({ total: 0 });
  });

  it("refuses to run outside a transaction", () => {
    const db = new DatabaseSync(":memory:");
    expect(() => withPageAnchors(db, ENTRIES, () => undefined)).toThrow(/inside one transaction/);
    // The refusal does not hold the connection.
    expect(inRead(db, () => withPageAnchors(db, [], () => "ok"))).toBe("ok");
  });

  it("recreates the table after the transaction that first created it rolled back on an error", () => {
    const db = new DatabaseSync(":memory:");
    expect(() =>
      inRead(db, () =>
        withPageAnchors(db, ENTRIES, () => {
          throw new Error("boom");
        }),
      ),
    ).toThrow("boom");
    expect(db.prepare("SELECT name FROM sqlite_temp_master WHERE name = 'page_anchors'").get()).toBeUndefined();
    expect(inRead(db, () => withPageAnchors(db, ENTRIES, (anchors) => pulled(anchors.iterate(LIST_SQL))))).toHaveLength(
      3,
    );
  });
});

describe("the premises of the anchor list", () => {
  it("opens no store connection with query_only, which refuses the list's temporary table", () => {
    const directory = makeTemporaryDirectory("work-intelligence-page-anchors-");
    directories.push(directory);
    const path = join(directory, "store.sqlite");
    for (const mode of ["initialize", "existing", "read-only"] as const) {
      const store = new WorkIntelligenceStore(path, { mode, expectedSchemaVersion: LATEST_SCHEMA_VERSION });
      try {
        const db = (store as unknown as { db: DatabaseSync }).db;
        expect(db.prepare("PRAGMA query_only").get()).toEqual({ query_only: 0 });
      } finally {
        store.close();
      }
    }
  });

  it("names the anchor table only in page-anchors.ts: every other reader goes through its scope", () => {
    const owner = join("packages", "storage", "src", "query", "page-anchors.ts");
    const naming = ["packages", "apps"]
      .flatMap((top) => sourceFiles(join(ROOT, top)))
      .filter((path) => /page_anchors/.test(readFileSync(path, "utf8")))
      .map((path) => relative(ROOT, path));
    expect(naming).toEqual([owner]);
  });
});
