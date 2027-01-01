import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { foldForSearch } from "../../packages/core/src/fold-for-search.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { foldedSql } from "../../packages/storage/src/search-fold.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function open(path: string, readOnly = false): DatabaseSync {
  const db = openDatabaseConnection(path, { readOnly });
  cleanups.push(() => db.close());
  return db;
}

const folded = (db: DatabaseSync, value: string) =>
  (db.prepare(`SELECT ${foldedSql(value)} AS text`).get() as { text: unknown }).text;

describe("the fold in SQL", () => {
  it("is on every connection to a file, a read-only one too, and is the fold of the words", () => {
    const directory = makeTemporaryDirectory("work-intelligence-search-fold-");
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const path = join(directory, "fold.sqlite");
    const written = "Исправить ΟΔΟΣ İstanbul ẞ";
    open(":memory:").prepare("VACUUM INTO ?").run(path);
    for (const db of [open(path), open(path, true), open(":memory:")]) {
      expect(folded(db, `'${written}'`)).toBe(foldForSearch(written));
    }
  });

  it("takes a value that is no text as the text it is written as, and NULL as NULL", () => {
    const db = open(":memory:");
    expect(folded(db, "5")).toBe("5");
    expect(folded(db, "9007199254740993")).toBe("9007199254740993");
    expect(folded(db, "1.5")).toBe("1.5");
    expect(folded(db, "x'4142'")).toBe("ab");
    expect(folded(db, "NULL")).toBeNull();
  });
});
