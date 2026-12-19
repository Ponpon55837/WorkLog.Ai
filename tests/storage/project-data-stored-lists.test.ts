import { describe, expect, it } from "vitest";
import { MAX_STORED_APPLIES_TO_ENTRY_LENGTH } from "../../packages/core/src/index.js";
import {
  MAX_STORED_APPLIES_TO_JSON_BYTES,
  MAX_STORED_CHANGED_FILES_JSON_BYTES,
} from "../../packages/storage/src/applies-to-match.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { redactRow } from "../../packages/storage/src/project-data-export.js";
import { importedForm, storedRowIssue } from "../../packages/storage/src/project-data-stored-lists.js";
import { UNSETTLED } from "./fixtures/unsettled-redaction.js";

/** The row an import stores for `row`, as both import paths compute it. */
function stored(table: Parameters<typeof importedForm>[0], row: Record<string, string>) {
  return importedForm(table, row).row;
}

describe("the row an import stores (#659 mcp-a rounds 5 and 6)", () => {
  it("compacts only a list of strings, keeps the row otherwise, and leaves other tables and columns alone", () => {
    const row = { id: "k", applies_to_json: '[ "b" , "a" ]', references_json: '[ "x" ]' };
    expect(stored("knowledge", row)).toEqual({ ...row, applies_to_json: '["b","a"]' });
    for (const kept of ['{ "a": 1 }', "not json", "[]"]) {
      const unchanged = { id: "k", applies_to_json: kept };
      expect(stored("knowledge", unchanged)).toBe(unchanged);
    }
    const other = { id: "p", tags_json: '[ "a" ]' };
    expect(stored("knowledge_pages", other)).toBe(other);
  });

  it("L-1: keeps a list with any entry that is not a string as it is, so no number changes", () => {
    for (const kept of ["[1e2, 1.0, 12345678901234567890]", '[ "a", 1 ]', '[["a"]]', "[ null ]"]) {
      const row = { id: "s", changed_files_json: kept };
      expect(stored("sessions", row)).toBe(row);
    }
    expect(stored("sessions", { changed_files_json: '[ "\\u0041\\/b" ]' })).toEqual({ changed_files_json: '["A/b"]' });
  });

  it("masks the compact row once, and what it stores is masked to itself", () => {
    // Lists redaction changed again before #675 (round 6 invariants advice). Masking is a fixed point since #675, so
    // one masking of the row in its one spelling is what is stored, and masking it again returns the same object.
    for (const entries of UNSETTLED) {
      for (const list of [JSON.stringify(entries), JSON.stringify(entries, null, 1)]) {
        const compact = { applies_to_json: JSON.stringify(entries) };
        const once = redactRow("knowledge", compact, redactArchitectureDiagramSource);
        const result = importedForm("knowledge", { applies_to_json: list });
        expect(result.row.applies_to_json).toBe(once.row.applies_to_json);
        expect(result.redactions).toEqual(once.redactions);
        const again = redactRow("knowledge", result.row, redactArchitectureDiagramSource);
        expect(again.row).toBe(result.row);
        expect(again.redactions.total).toBe(0);
        expect(JSON.stringify(JSON.parse(result.row.applies_to_json as string))).toBe(result.row.applies_to_json);
      }
    }
  });

  it("M-1: checks appliesTo's structure on the stored value and names the row; changed files are never refused", () => {
    const escapes = (entries: number, length = MAX_STORED_APPLIES_TO_ENTRY_LENGTH) =>
      JSON.stringify(Array.from({ length: entries }, () => "\u0001".repeat(length)));
    // The largest list within the structural bound is below the byte bound (2,457,901 bytes; the formula counts a
    // 100th comma), so the structural check alone keeps every stored list loadable.
    const atBound = escapes(100);
    expect(Buffer.byteLength(atBound)).toBe(MAX_STORED_APPLIES_TO_JSON_BYTES - 1);
    // Every character a six-byte escape makes that text 2,457,901 characters, past the 2,000,000 a stored value may
    // be (round 7), so the value bound refuses it first; the same list of plain characters passes the structure.
    expect(storedRowIssue("knowledge_candidates", { applies_to_json: atBound }, 3)).toMatchObject({
      message: "tables.knowledge_candidates[3].applies_to_json 超過每個值 2,000,000 字元的大小上限。",
    });
    const plain = JSON.stringify(Array.from({ length: 100 }, () => "a".repeat(MAX_STORED_APPLIES_TO_ENTRY_LENGTH)));
    expect(storedRowIssue("knowledge_candidates", { applies_to_json: plain }, 3)).toBeUndefined();
    for (const refused of [
      escapes(101, 1),
      escapes(1, MAX_STORED_APPLIES_TO_ENTRY_LENGTH + 1),
      '["a", 1]',
      '{"a": "b"}',
      "not json",
    ]) {
      expect(storedRowIssue("knowledge_candidates", { applies_to_json: refused }, 3)).toMatchObject({
        path: ["tables", "knowledge_candidates", 3, "applies_to_json"],
        message: expect.stringContaining("tables.knowledge_candidates[3].applies_to_json"),
      });
    }
    // Above the changed-files read bound and within the 2,000,000-character value bound.
    const huge = JSON.stringify(Array.from({ length: 1_900 }, (_, index) => `src/m${index}/${"y".repeat(990)}.ts`));
    expect(Buffer.byteLength(huge)).toBeGreaterThan(MAX_STORED_CHANGED_FILES_JSON_BYTES);
    expect(huge.length).toBeLessThan(2_000_000);
    expect(storedRowIssue("sessions", { changed_files_json: huge }, 0)).toBeUndefined();
  });
});
