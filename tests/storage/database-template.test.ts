// The template gives a test the database the product would have built: every table, index and trigger, every row, the
// pages and the settings, with the values that no two databases share made anew (tests/helpers/database-template.ts).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { createDatabaseFile } from "../../packages/storage/src/database-file-permissions.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import type * as Initialization from "../../packages/storage/src/database-initialization.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Kind = "memory" | "file";
type Cells = Map<string, unknown>;

const product = await vi.importActual<typeof Initialization>("../../packages/storage/src/database-initialization.js");
const open: DatabaseSync[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const db of open.splice(0)) db.close();
});

function connected(path: string): DatabaseSync {
  const db = openDatabaseConnection(path);
  open.push(db);
  return db;
}

/** A new database as a test gets it: from the template. */
function copied(kind: Kind): DatabaseSync {
  if (kind === "file") {
    const path = join(makeTemporaryDirectory("wi-template-copy-"), "db.sqlite");
    expect(createDatabaseFile(path)).toBe(true);
    return connected(path);
  }
  const db = connected(":memory:");
  initializeWorkIntelligenceDatabase(db, ":memory:");
  return db;
}

/** One that the product built from nothing. */
function built(kind: Kind): DatabaseSync {
  const path = kind === "memory" ? ":memory:" : join(makeTemporaryDirectory("wi-template-built-"), "db.sqlite");
  if (kind === "file") writeFileSync(path, "");
  const db = connected(path);
  product.initializeWorkIntelligenceDatabase(db, path);
  return db;
}

const SETTINGS =
  "page_size page_count freelist_count auto_vacuum encoding user_version application_id schema_version journal_mode " +
  "foreign_keys secure_delete cache_size recursive_triggers synchronous journal_size_limit locking_mode busy_timeout " +
  "wal_autocheckpoint mmap_size temp_store max_page_count trusted_schema";

/** Every cell of every table, the full-text index's own and the schema's (root pages too), and every setting. */
function cellsOf(db: DatabaseSync): Cells {
  const cells: Cells = new Map();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  for (const { name } of [{ name: "sqlite_master" }, ...tables]) {
    const rows = db.prepare(`SELECT * FROM "${name}"`).all();
    cells.set(`${name}: rows`, rows.length);
    for (const [index, row] of rows.entries())
      for (const [column, value] of Object.entries(row)) cells.set(`${name}.${column} #${index}`, value);
  }
  for (const setting of SETTINGS.split(" ")) cells.set(setting, db.prepare(`PRAGMA ${setting}`).get());
  return cells;
}

/** The columns in which two databases differ. */
function differing(left: Cells, right: Cells): string[] {
  const names = [...new Set([...left.keys(), ...right.keys()])];
  const shown = (cells: Cells, name: string) => JSON.stringify(cells.get(name)) ?? "none";
  return [
    ...new Set(names.filter((name) => shown(left, name) !== shown(right, name)).map((n) => n.replace(/ #\d+$/, ""))),
  ];
}

const NEW_EACH_TIME = ["schema_migrations.applied_at", "change_revisions.database_id", "change_revisions.author"];

describe.each(["memory", "file"] as const)("a new database in a test (%s)", (kind) => {
  it("is the one the product builds, but for the values that differ between two it builds", () => {
    const [first, second] = [cellsOf(built(kind)), cellsOf(built(kind))];
    const copy = cellsOf(copied(kind));

    expect(first.size).toBeGreaterThan(3_000);
    expect(differing(first, second)).toEqual(NEW_EACH_TIME);
    expect(differing(first, copy)).toEqual(NEW_EACH_TIME);
    expect(copy.get("change_revisions.database_id #0")).toMatch(/^[0-9a-f]{32}$/);
    expect(copy.get("change_revisions.author #0")).toMatch(/^[\w-]{11}$/);
  });

  it("has an ID and an author of its own, and the time of the test's clock", () => {
    vi.useFakeTimers({ now: new Date("2031-05-06T07:08:09.010Z"), toFake: ["Date"] });
    const copies = [cellsOf(copied(kind)), cellsOf(copied(kind))];

    for (const column of ["database_id", "author"])
      expect(new Set(copies.map((copy) => copy.get(`change_revisions.${column} #0`))).size).toBe(2);
    expect(copies[0]!.get("schema_migrations.applied_at #0")).toBe("2031-05-06T07:08:09.010Z");
  });

  it.runIf(process.env.TEST_DATABASES_FROM_NOTHING !== "1")("is copied, not built", () => {
    const prepared = vi.spyOn(Object.getPrototypeOf(connected(":memory:")) as DatabaseSync, "exec");
    copied(kind);
    expect(prepared.mock.calls.filter(([sql]) => /CREATE TABLE/i.test(sql))).toEqual([]);
    prepared.mockRestore();
  });
});
