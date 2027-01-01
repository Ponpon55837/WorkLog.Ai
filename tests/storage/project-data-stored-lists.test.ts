import { describe, expect, it } from "vitest";
import { MAX_STORED_APPLIES_TO_ENTRY_LENGTH } from "../../packages/core/src/index.js";
import {
  MAX_STORED_APPLIES_TO_JSON_BYTES,
  MAX_STORED_CHANGED_FILES_JSON_BYTES,
} from "../../packages/storage/src/applies-to-match.js";
import { redactArchitectureDiagramSource } from "../../packages/storage/src/diagram-source-redaction.js";
import { redactRow } from "../../packages/storage/src/project-data-export.js";
import { importedForm, importedRow, storedRowIssue } from "../../packages/storage/src/project-data-stored-lists.js";
import { UNSETTLED } from "./fixtures/unsettled-redaction.js";

/** The row an import stores for `row`, as both import paths compute it. */
function stored(table: Parameters<typeof importedForm>[0], row: Record<string, string>) {
  return importedForm(table, row).row;
}

describe("a value an older version stored", () => {
  const token = `ghp_${"C".repeat(36)}`;
  const hex = "ABCDEF0123456789ABCDEF0123456789ABCDEF01";

  it.each([
    ["a branch Git refuses", { git_branch: "bad..branch" }, { git_branch: null }],
    ["an empty branch", { git_branch: "" }, { git_branch: null }],
    ["an empty commit", { commit_sha: "" }, { commit_sha: null }],
    ["a commit of too few digits", { commit_sha: "abc12" }, { commit_sha: null }],
    ["a commit that is no hex", { commit_sha: "not-a-commit" }, { commit_sha: null }],
    ["a commit in upper case", { commit_sha: hex }, { commit_sha: hex.toLowerCase() }],
    [
      "a time with an offset",
      { completed_at: "2026-01-01T08:00:00+08:00" },
      { completed_at: "2026-01-01T00:00:00.000Z" },
    ],
    [
      "a time without milliseconds",
      { completed_at: "2026-01-01T00:00:00Z" },
      { completed_at: "2026-01-01T00:00:00.000Z" },
    ],
    ["a list with spaces", { changed_files_json: '[ "a" ]' }, { changed_files_json: '["a"]' }],
    ["a JSON null", { verification_json: "null" }, { verification_json: null }],
    ["a token", { summary: `S ${token}` }, { summary: "S [REDACTED:github_token]" }],
  ])("reads the same from a file and beside one: %s", (_name, value, read) => {
    const row = { id: "s", title: "T", ...value };
    expect(importedForm("sessions", row).row).toEqual({ ...row, ...read });
    expect(importedRow("sessions", row, 0)).toMatchObject({ row: { ...row, ...read } });
    // What was read once reads as itself: the row an import stored is the row its own file holds.
    expect(importedForm("sessions", { ...row, ...read }).row).toEqual({ ...row, ...read });
  });
});

describe("the row an import stores (#659 mcp-a rounds 5 and 6)", () => {
  it("stores every JSON column as JSON.stringify(JSON.parse(v)), and leaves other columns and text that is not JSON", () => {
    const row = { id: "k", title: '[ "t" ]', applies_to_json: '[ "b" , "a" ]', references_json: '[ "x" ]' };
    expect(stored("knowledge", row)).toEqual({ ...row, applies_to_json: '["b","a"]', references_json: '["x"]' });
    for (const kept of ['{"a":1}', "not json", "[]"]) {
      const unchanged = { id: "k", applies_to_json: kept };
      expect(stored("knowledge", unchanged)).toBe(unchanged);
    }
  });

  it("writes numbers and escapes of a list as JSON.stringify does, whatever its entries are", () => {
    for (const [given, written] of [
      ["[1e2, 1.0, 12345678901234567890]", "[100,1,12345678901234567000]"],
      ['[ "a", 1 ]', '["a",1]'],
      ['[["a"]]', '[["a"]]'],
      ["[ null ]", "[null]"],
      ['[ "\\u0041\\/b" ]', '["A/b"]'],
    ]) {
      expect(stored("sessions", { changed_files_json: given! })).toEqual({ changed_files_json: written });
    }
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

  it("M-1: takes an appliesTo of another structure as it is and says so; only a limit refuses a row", () => {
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
    // The limits of a write say nothing of what another version stored: a longer list still reads.
    for (const long of [escapes(101, 1), escapes(1, MAX_STORED_APPLIES_TO_ENTRY_LENGTH + 1)])
      expect(importedRow("knowledge_candidates", { applies_to_json: long }, 3)).not.toHaveProperty("unread.0");
    for (const unread of ['["a", 1]', '{"a": "b"}', "not json"]) {
      const taken = importedRow("knowledge_candidates", { applies_to_json: unread }, 3);
      expect(taken).toMatchObject({ row: { applies_to_json: unread }, unread: ["applies_to_json"] });
    }
    // Above the changed-files read bound and within the 2,000,000-character value bound.
    const huge = JSON.stringify(Array.from({ length: 1_900 }, (_, index) => `src/m${index}/${"y".repeat(990)}.ts`));
    expect(Buffer.byteLength(huge)).toBeGreaterThan(MAX_STORED_CHANGED_FILES_JSON_BYTES);
    expect(huge.length).toBeLessThan(2_000_000);
    expect(storedRowIssue("sessions", { changed_files_json: huge }, 0)).toBeUndefined();
  });
});
