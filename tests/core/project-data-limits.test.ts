import { describe, expect, it } from "vitest";
import {
  jsonTextExceedsDepth,
  jsonValueExceedsDepth,
  MAX_PROJECT_DATA_ROW_BYTES,
  MAX_PROJECT_DATA_VALUE_LENGTH,
  MAX_STORED_JSON_DEPTH,
  projectDataRowExcess,
} from "../../packages/core/src/project-data-limits.js";

/** `depth` arrays inside one another around an empty string. */
function nested(depth: number): unknown {
  let value: unknown = "";
  for (let level = 0; level < depth; level += 1) value = [value];
  return value;
}

describe("JSON depth", () => {
  it("measures text and value alike, at the limit and one past it", () => {
    for (const depth of [0, 1, MAX_STORED_JSON_DEPTH, MAX_STORED_JSON_DEPTH + 1]) {
      const over = depth > MAX_STORED_JSON_DEPTH;
      expect(jsonValueExceedsDepth(nested(depth))).toBe(over);
      expect(jsonTextExceedsDepth(JSON.stringify(nested(depth)))).toBe(over);
    }
    expect(jsonValueExceedsDepth({ a: { b: null }, c: 1 }, 1)).toBe(true);
    expect(jsonValueExceedsDepth(null, 0)).toBe(false);
  });

  it("skips brackets inside strings and survives unbalanced text", () => {
    expect(jsonTextExceedsDepth(JSON.stringify({ a: '[[[ \\" {{{' }), 1)).toBe(false);
    expect(jsonTextExceedsDepth("]]}[", 1)).toBe(false);
    // Containers side by side are no deeper than one of them.
    expect(jsonTextExceedsDepth("[[],{}]", 2)).toBe(false);
  });
});

describe("a row over the import limits", () => {
  it("is named by column for a long or a deep value", () => {
    const long = "x".repeat(MAX_PROJECT_DATA_VALUE_LENGTH + 1);
    expect(projectDataRowExcess("sessions", { id: "s", title: long, summary: null })).toEqual([
      { column: "title", limit: "length", size: long.length, max: MAX_PROJECT_DATA_VALUE_LENGTH },
    ]);
    const deep = JSON.stringify(nested(MAX_STORED_JSON_DEPTH + 2));
    expect(projectDataRowExcess("work_events", { id: "e", details_json: deep })).toEqual([
      { column: "details_json", limit: "depth", size: MAX_STORED_JSON_DEPTH + 2, max: MAX_STORED_JSON_DEPTH },
    ]);
    // A column that is not JSON may hold anything that looks like it.
    expect(projectDataRowExcess("sessions", { id: "s", title: deep })).toEqual([]);
  });

  it("counts the whole row in the bytes JSON takes, without a single value over", () => {
    // Every kind of UTF-16 unit: two-byte escape, six-byte escape, quote, backslash, 1 to 4 bytes, lone surrogates.
    const unit = '\n\u0001"\\aé中😀\udc00\ud800';
    const value = unit.repeat(Math.floor(MAX_PROJECT_DATA_VALUE_LENGTH / unit.length));
    const row = { id: "s", title: value, summary: value, void_reason: value, work_summary_json: null };
    const columns = ["title", "summary", "void_reason"] as const;
    const bytesOf = (filled: Record<string, unknown>) => Buffer.byteLength(JSON.stringify(filled));
    expect(bytesOf(row)).toBeLessThan(MAX_PROJECT_DATA_ROW_BYTES);
    expect(projectDataRowExcess("sessions", row)).toEqual([]);

    const wide = "\u0001".repeat(MAX_PROJECT_DATA_VALUE_LENGTH);
    const over = { ...row, ...Object.fromEntries(columns.map((column) => [column, wide])) };
    const [excess, ...rest] = projectDataRowExcess("sessions", over);
    expect(rest).toEqual([]);
    expect(excess).toMatchObject({ limit: "bytes", max: MAX_PROJECT_DATA_ROW_BYTES });
    expect(excess?.size).toBeGreaterThanOrEqual(bytesOf({ id: "s", title: wide, summary: wide, void_reason: wide }));

    // Past the shortcut and still under the limit.
    const near = { ...over, void_reason: "" };
    expect(projectDataRowExcess("sessions", near)).toEqual([]);
  });

  it("measures mixed text the way JSON writes it", () => {
    const unit = '\n\u0001"\\aé中😀\udc00\ud800x';
    const value = unit.repeat(Math.ceil(MAX_PROJECT_DATA_ROW_BYTES / (Buffer.byteLength(JSON.stringify(unit)) - 2)));
    const [...found] = projectDataRowExcess("sessions", { id: "s", title: value });
    const bytes = found.find((excess) => excess.limit === "bytes");
    const written = Buffer.byteLength(JSON.stringify({ id: "s", title: value }));
    // Every other column counts its name and a placeholder, so M sits just above what was written.
    expect(bytes!.size - written).toBeGreaterThan(0);
    expect(bytes!.size - written).toBeLessThan(2_000);
  });
});
