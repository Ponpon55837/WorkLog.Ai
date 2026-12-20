import { describe, expect, it } from "vitest";
import { z } from "zod";
import { finalizeSessionInputSchema, flattenInputError, safeParseStrict } from "@work-intelligence/schema";

// Invariant: an invalid-input response does not grow with the input. One error lists at most 10 issues (the rest are
// a count), and every path segment is a bounded name (<= 64 units plus "…"). Whatever Zod does with a failing array
// and whatever the schema's shape allows, the serialized details stay under
//   10 * (PATH_SEGMENTS * 66 + LONGEST_MESSAGE) + COUNT_NOTE.
const LISTED = 10;
const PATH_SEGMENTS = 4;
const LONGEST_MESSAGE = 300;
const COUNT_NOTE = 80;
const BOUND = LISTED * (PATH_SEGMENTS * 66 + LONGEST_MESSAGE) + COUNT_NOTE;

function details(schema: z.ZodType, value: unknown) {
  const result = safeParseStrict(schema, value);
  expect(result.success).toBe(false);
  if (result.success) throw new Error("expected a rejection");
  return flattenInputError(result.error);
}

function listed(flat: ReturnType<typeof flattenInputError>): number {
  return flat.formErrors.length + Object.values(flat.fieldErrors).reduce((sum, list) => sum + (list?.length ?? 0), 0);
}

describe("flattenInputError lists at most 10 issues and counts the rest", () => {
  const rows = z.object({ rows: z.array(z.number()) });
  const bad = (count: number) => ({ rows: Array.from({ length: count }, () => "x") });

  it("lists 0, 10 and 11 issues as they are, then a count (boundary table)", () => {
    expect(details(rows, { rows: [1, 2], extra: 1 }).formErrors).toHaveLength(1);
    const ten = details(rows, bad(10));
    expect(ten.fieldErrors.rows).toHaveLength(10);
    expect(ten.formErrors).toEqual([]);
    const eleven = details(rows, bad(11));
    expect(eleven.fieldErrors.rows).toHaveLength(10);
    expect(eleven.formErrors).toEqual(["1 more issue(s) are not listed."]);
  });

  it("holds for an array with a max, filled with failing elements inside that max (real finalize schema)", () => {
    const payload = {
      projectRoot: "/p",
      idempotencyKey: "k",
      title: "t",
      summary: "s",
      changedFiles: Array.from({ length: 200 }, () => "p".repeat(1_001)),
      verification: { status: "passed" },
    };
    const flat = details(finalizeSessionInputSchema, payload);
    expect(flat.fieldErrors.changedFiles).toHaveLength(10);
    expect(flat.formErrors).toEqual(["190 more issue(s) are not listed."]);
    expect(JSON.stringify(flat).length).toBeLessThanOrEqual(BOUND);
  });

  it("holds for an array without a max: 1,000 and 100,000 failing elements give the same output but the count", () => {
    const small = details(rows, bad(1_000));
    const large = details(rows, bad(100_000));
    expect(small.fieldErrors.rows).toEqual(large.fieldErrors.rows);
    expect(small.formErrors).toEqual(["990 more issue(s) are not listed."]);
    expect(large.formErrors).toEqual(["99990 more issue(s) are not listed."]);
    expect(JSON.stringify(large).length).toBeLessThanOrEqual(BOUND);
  });

  it("holds for nested arrays of objects with several failing fields each", () => {
    const nested = z.object({
      groups: z.array(z.object({ items: z.array(z.object({ a: z.string(), b: z.string(), c: z.string() })) })),
    });
    const value = { groups: Array.from({ length: 50 }, () => ({ items: Array.from({ length: 50 }, () => ({})) })) };
    const flat = details(nested, value);
    expect(listed(flat)).toBe(11);
    expect(flat.formErrors).toEqual(["7490 more issue(s) are not listed."]);
    expect(JSON.stringify(flat).length).toBeLessThanOrEqual(BOUND);
  });

  it("names a record key in a path at most 64 units long, as a field name and inside a message", () => {
    const record = z.object({ map: z.record(z.string(), z.object({ inner: z.record(z.string(), z.number()) })) });
    const sizeFor = (length: number) => {
      const key = "k".repeat(length);
      const flat = details(record, { map: { [key]: { inner: { [key]: "x" } } } });
      return JSON.stringify(flat).length;
    };
    expect(sizeFor(100_000)).toBe(sizeFor(65));
    const topLevel = z.record(z.string(), z.number());
    const flat = details(topLevel, { ["k".repeat(100_000)]: "x" });
    expect(Object.keys(flat.fieldErrors)).toEqual([`${"k".repeat(64)}…`]);
  });
});
