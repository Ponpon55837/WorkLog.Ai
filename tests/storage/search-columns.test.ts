import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import {
  CHANGED_FILES_NORMAL,
  SEARCH_INDEXED_COLUMNS,
  SEARCH_UNINDEXED_COLUMNS,
} from "../../packages/storage/src/search-documents.js";
import { tokenize } from "../../packages/storage/src/search-text.js";

/** The tables a Search document is read from, and Knowledge pages, whose text a reader could expect it to hold. */
const SOURCE_TABLES = ["sessions", "work_events", "raw_snapshots", "knowledge", "knowledge_pages"];

const FIXED_TEXTS = [
  "HTTPServer queenCell snake_case v1.7.36",
  "查詢索引的同分先後，蜂",
  "カタカナとひらがな エラー",
  "packages/storage/src/search-text.ts:12 ./src\\Hive.TS",
  "TypeError: Cannot read properties of undefined (reading 'id') at C++ c# F# ＡＰＩ 한국어",
];

describe("the text columns of the search index", () => {
  it("indexes or leaves out, with a reason, every text column of its source tables", () => {
    const db = new DatabaseSync(":memory:");
    initializeWorkIntelligenceDatabase(db, ":memory:");
    const stored = SOURCE_TABLES.flatMap((table) =>
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; type: string }>)
        .filter((column) => /TEXT|^$/i.test(column.type))
        .map((column) => `${table}.${column.name}`),
    );
    db.close();
    const listed = [
      ...Object.values(SEARCH_INDEXED_COLUMNS)
        .flat()
        .map((entry) => `${entry.table}.${entry.column}`),
      ...Object.values(SEARCH_UNINDEXED_COLUMNS).flat(),
    ];
    expect(listed.sort()).toEqual(stored.sort());
  });

  /*
   * What the rows of a document depend on besides its facts: how words are cut, which columns are indexed in which
   * order, and their weights. A change of any of them changes rows already written, so it must raise the version of
   * the search projection (and, until there is one, rebuild the index by a migration) before this value is updated.
   */
  it("keeps the word cutting, the column list and the weights of the pinned fingerprint", () => {
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          cut: FIXED_TEXTS.map((text) => tokenize(text)),
          columns: Object.entries(SEARCH_INDEXED_COLUMNS).map(([type, entries]) => [
            type,
            entries.map(({ table, column, field, weight }) => [table, column, field, weight]),
          ]),
          changedFilesNormal: CHANGED_FILES_NORMAL,
        }),
      )
      .digest("hex");
    expect(fingerprint).toBe("be1e05a024c70068a071bb3d49ed947ea12ab4bf79e68e4f4fd78cc3b20883ff");
  });
});
