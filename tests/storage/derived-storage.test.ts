// What the derived tables may hold (packages/storage/bench/lib/derived-storage.mjs): each planted copy of a fact, as a
// column, an index, a table or more bytes in what is there already, is named.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  derivedStorage,
  derivedStorageProblems,
  readRegisteredStorage,
} from "../../packages/storage/bench/lib/derived-storage.mjs";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";

const registered = readRegisteredStorage();
let db: DatabaseSync;
beforeEach(() => {
  db = new DatabaseSync(":memory:");
  initializeWorkIntelligenceDatabase(db, ":memory:");
});
afterEach(() => db.close());

const problems = (tables: readonly string[] = DERIVED_TABLES) =>
  derivedStorageProblems("a tier with no registered bytes", derivedStorage(db, tables), registered);

describe("the columns and indexes of the derived tables", () => {
  it("are the registered ones", () => {
    expect(problems()).toEqual([]);
  });

  it.each([
    ["a column", "ALTER TABLE session_paths ADD COLUMN session_id TEXT", "session_paths"],
    ["a generated column", "ALTER TABLE session_path_sets ADD COLUMN copy AS (paths_hash)", "session_path_sets"],
    ["an index", "CREATE INDEX idx_copy ON search_paths(path)", "search_paths"],
    [
      "a column of an index",
      `DROP INDEX idx_session_paths_key;
       CREATE INDEX idx_session_paths_key ON session_paths(key_hash, counted, completed_at, path_exact)`,
      "session_paths",
    ],
  ])("name %s that was added", (_, sql, table) => {
    db.exec(sql);
    expect(problems()).toEqual([expect.stringContaining(`${table} is {`)]);
  });

  it("name a table that was added, and one that is gone", () => {
    db.exec("CREATE TABLE copies (text TEXT)");
    expect(problems([...DERIVED_TABLES, "copies"])).toEqual([expect.stringContaining("copies is {")]);
    expect(problems(DERIVED_TABLES.filter((table) => table !== "path_stats"))).toEqual([
      expect.stringContaining("path_stats is not there"),
    ]);
  });
});

describe("the bytes of the derived B-trees", () => {
  const measured = (change: Record<string, number>) =>
    derivedStorageProblems("S", { layout: registered.layout, bytes: { ...registered.bytes.S, ...change } }, registered);
  const stored = registered.bytes.S!.session_paths!;

  it("are the registered ones, to the byte", () => {
    expect(measured({})).toEqual([]);
    for (const change of [-1, 1])
      expect(measured({ session_paths: stored + change })).toEqual([expect.stringContaining("session_paths takes")]);
  });

  it("are owed by every registered tree and by no other", () => {
    expect(measured({ session_paths: 0 })).toHaveLength(1);
    expect(measured({ idx_copy: 1_000_000 })).toHaveLength(1);
  });
});
