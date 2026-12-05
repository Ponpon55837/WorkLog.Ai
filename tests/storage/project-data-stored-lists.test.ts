import { describe, expect, it } from "vitest";
import { MAX_STORED_APPLIES_TO_ENTRY_LENGTH, MAX_STORED_APPLIES_TO_JSON_BYTES } from "../../packages/core/src/index.js";
import { compactStoredLists, storedListIssue } from "../../packages/storage/src/project-data-stored-lists.js";

describe("stored lists an import writes (#659 mcp-a round 5)", () => {
  it("compacts only an array, keeps the row otherwise, and leaves other tables and columns alone", () => {
    const row = { id: "k", applies_to_json: '[ "b" , "a" ]', references_json: '[ "x" ]' };
    expect(compactStoredLists("knowledge", row)).toEqual({ ...row, applies_to_json: '["b","a"]' });
    for (const kept of ['{ "a": 1 }', "not json", "[]"]) {
      const unchanged = { id: "k", applies_to_json: kept };
      expect(compactStoredLists("knowledge", unchanged)).toBe(unchanged);
    }
    const other = { id: "p", tags_json: '[ "a" ]' };
    expect(compactStoredLists("knowledge_pages", other)).toBe(other);
  });

  it("names a compact appliesTo list above the byte bound by table, row and column, and passes one at it", () => {
    const escapes = (entries: number) =>
      JSON.stringify(Array.from({ length: entries }, () => "\u0001".repeat(MAX_STORED_APPLIES_TO_ENTRY_LENGTH)));
    const atBound = escapes(100);
    // The largest compact list within the structural bound: 2,457,901 bytes (the formula counts a 100th comma).
    expect(Buffer.byteLength(atBound)).toBe(MAX_STORED_APPLIES_TO_JSON_BYTES - 1);
    expect(storedListIssue("knowledge_candidates", { applies_to_json: atBound }, 3)).toBeUndefined();
    const over = `${atBound.slice(0, -1)},"xx"]`;
    expect(Buffer.byteLength(over)).toBeGreaterThan(MAX_STORED_APPLIES_TO_JSON_BYTES);
    expect(storedListIssue("knowledge_candidates", { applies_to_json: over }, 3)).toMatchObject({
      path: ["tables", "knowledge_candidates", 3, "applies_to_json"],
    });
  });
});
