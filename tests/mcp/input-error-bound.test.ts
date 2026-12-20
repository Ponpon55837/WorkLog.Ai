import { describe, expect, it } from "vitest";
import { parseMcpInput } from "../../apps/mcp/src/input.js";
import { BOUNDED_MESSAGE_UNITS } from "@work-intelligence/core";
import { z } from "zod";
import {
  finalizeSessionInputSchema,
  flattenInputError,
  safeParseStrict,
  type UnrecognizedKeys,
} from "@work-intelligence/schema";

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

describe("flattenInputError lists the first issue of each field before a field's further issues", () => {
  const finalizeBase = { projectRoot: "/p", idempotencyKey: "k", title: "t", summary: "s" };
  const tooLong = (count: number) => Array.from({ length: count }, () => "p".repeat(1_001));
  const fieldsOf = (flat: ReturnType<typeof flattenInputError>) => Object.keys(flat.fieldErrors).sort();

  it("lists a field that fails once when another field fails 50 times (A, real finalize schema)", () => {
    const flat = details(finalizeSessionInputSchema, { ...finalizeBase, changedFiles: tooLong(50) });
    expect(fieldsOf(flat)).toEqual(["changedFiles", "verification"]);
    expect(flat.fieldErrors.changedFiles).toHaveLength(9);
    expect(flat.fieldErrors.verification).toHaveLength(1);
    expect(flat.formErrors).toEqual(["41 more issue(s) are not listed."]);
  });

  it("lists each kind of failure of one field before repeating a kind (C: 1,000 too big and one wrong type)", () => {
    const schema = z.object({ f: z.array(z.string().max(1)) });
    const value = { f: [...Array.from({ length: 1_000 }, () => "xx"), 5] };
    const flat = details(schema, value);
    expect(flat.fieldErrors.f).toHaveLength(10);
    expect(flat.fieldErrors.f?.filter((message) => message.includes("received number"))).toHaveLength(1);
    expect(flat.formErrors).toEqual(["991 more issue(s) are not listed."]);
  });

  it("lists another field's first issue when one field has 100 kinds of failure (D)", () => {
    const kinds = z.object({
      a: z.array(z.object({ k: z.string() })),
      b: z.string(),
    });
    // 100 issues in `a` of the same kind plus a missing `b`: the kinds are not the point, the fields are.
    const flat = details(kinds, { a: Array.from({ length: 100 }, () => ({})) });
    expect(fieldsOf(flat)).toEqual(["a", "b"]);
    expect(flat.fieldErrors.a).toHaveLength(9);
    expect(flat.formErrors).toEqual(["91 more issue(s) are not listed."]);
  });

  it("treats the form level as a field of its own and never names it as unlisted", () => {
    const issue = (path: string[], message: string): z.core.$ZodIssue => ({ code: "custom", path, message });
    const withForm = flattenInputError(
      new z.ZodError([...Array.from({ length: 12 }, (_, index) => issue([], `form ${index}`)), issue(["z"], "field")]),
    );
    expect(withForm.fieldErrors.z).toEqual(["field"]);
    expect(withForm.formErrors.slice(0, -1)).toHaveLength(9);
    expect(withForm.formErrors.at(-1)).toBe("3 more issue(s) are not listed.");
    // Eleven fields and then one form-level issue: the form level has no place in the first tier, and is not a field.
    const late = flattenInputError(
      new z.ZodError([...Array.from({ length: 11 }, (_, index) => issue([`f${index}`], "field")), issue([], "form")]),
    );
    expect(late.formErrors).toEqual(["2 more issue(s) are not listed. No issue is listed for: f10."]);
  });

  it("names the fields with no issue listed, at most 10, each a bounded name, and counts the rest (boundary table)", () => {
    const fields = (count: number, length = 3) =>
      z.object(
        Object.fromEntries(Array.from({ length: count }, (_, index) => [`f${index}`.padEnd(length, "_"), z.string()])),
      );
    const noteFor = (count: number, length?: number) => details(fields(count, length), {}).formErrors;
    expect(noteFor(1)).toEqual([]);
    expect(noteFor(10)).toEqual([]);
    expect(noteFor(11)).toEqual(["1 more issue(s) are not listed. No issue is listed for: f10."]);
    expect(noteFor(21)).toEqual([
      "11 more issue(s) are not listed. No issue is listed for: f10, f11, f12, f13, f14, f15, f16, f17, f18, f19 and 1 more field(s).",
    ]);
    // 65 and 100,000 units give notes of one size, and the names are cut at 64.
    expect(noteFor(11, 100_000)[0]?.length).toBe(noteFor(11, 65)[0]?.length);
    expect(noteFor(11, 100_000)[0]).toContain(`${"f10".padEnd(64, "_")}…`);
    // A schema of 100,000 fields is too much for Zod itself, so the 100,000 failing fields are issues made directly.
    const many = flattenInputError(
      new z.ZodError(
        Array.from({ length: 100_000 }, (_, index) => ({
          code: "custom" as const,
          path: [`f${index}`],
          message: "field",
        })),
      ),
    );
    expect(many.formErrors).toEqual([
      `99990 more issue(s) are not listed. No issue is listed for: ${Array.from({ length: 10 }, (_, index) => `f${index + 10}`).join(", ")} and 99980 more field(s).`,
    ]);
  });

  it("gives the same answer for the same input, and lists min(N, 10) issues for every N", () => {
    const schema = z.object({ rows: z.array(z.number()), other: z.array(z.number()) });
    for (let count = 0; count <= 25; count += 1) {
      const value = {
        rows: Array.from({ length: count }, () => "x"),
        other: Array.from({ length: count % 4 }, () => "y"),
      };
      const total = count + (count % 4);
      if (total === 0) continue;
      const first = details(schema, value);
      expect(JSON.stringify(details(schema, value))).toBe(JSON.stringify(first));
      expect(listed(first) - (total > 10 ? 1 : 0)).toBe(Math.min(total, 10));
    }
  });
});

describe("flattenInputError words an unrecognized_keys finding of its own, whoever raised it", () => {
  const strict = z.strictObject({ a: z.string() });
  const bad = (length: number) => ({ a: "x", ["k".repeat(length)]: 1 });
  const lengthFor = (schema: z.ZodType, value: (length: number) => unknown, through: "zod" | "strict") => {
    const result = through === "zod" ? schema.safeParse(value(100_000)) : safeParseStrict(schema, value(100_000));
    const short = through === "zod" ? schema.safeParse(value(65)) : safeParseStrict(schema, value(65));
    if (result.success || short.success) throw new Error("expected a rejection");
    return {
      long: JSON.stringify(flattenInputError(result.error)),
      short: JSON.stringify(flattenInputError(short.error)),
    };
  };

  it("words Zod's own finding with the bounded wording, the same for 65 and 100,000 units", () => {
    const { long, short } = lengthFor(strict, bad, "zod");
    expect(long.length).toBe(short.length);
    expect(long).toContain(`Unknown field(s): ${"k".repeat(64)}…. Unknown fields are rejected, not ignored.`);
    expect(long).not.toContain("Unrecognized key");
  });

  it("holds for the shapes the walker does not follow (tuple, prefault, nonoptional, enum-keyed record)", () => {
    const shapes: Array<[string, z.ZodType, (length: number) => unknown]> = [
      ["tuple", z.tuple([strict]), (length) => [bad(length)]],
      ["prefault", strict.prefault({ a: "x" }), bad],
      ["nonoptional", strict.optional().nonoptional(), bad],
      ["enum-keyed record", z.record(z.enum(["a", "b"]), z.number()), (length) => ({ a: 1, ["k".repeat(length)]: 1 })],
    ];
    for (const [name, schema, value] of shapes) {
      const { long, short } = lengthFor(schema, value, "strict");
      expect(long, name).toContain("Unknown field(s)");
      expect(long.length, name).toBe(short.length);
      expect(long.length, name).toBeLessThan(400);
    }
  });

  it("keeps the wording of a finding `safeParseStrict` built, by identity, and words a copy of it again", () => {
    const describeFinding = ({ keys }: UnrecognizedKeys) => `HINT for ${keys.join(",")}`;
    const parsed = safeParseStrict(strict, bad(5), describeFinding);
    if (parsed.success) throw new Error("expected a rejection");
    expect(flattenInputError(parsed.error).formErrors).toEqual(["HINT for kkkkk"]);
    const copied = new z.ZodError(parsed.error.issues.map((issue) => ({ ...issue })));
    expect(flattenInputError(copied).formErrors).toEqual([
      "Unknown field(s): kkkkk. Unknown fields are rejected, not ignored.",
    ]);
  });

  it("words a finding beyond the tenth with its keys when the listing reaches it", () => {
    const item = z.strictObject({ k: z.string() });
    const schema = z.object({ a: z.array(item), b: item });
    const value = { a: Array.from({ length: 11 }, () => ({ k: "x", extra: 1 })), b: { k: "x", beyond: 1 } };
    const parsed = safeParseStrict(schema, value, () => "WORDED");
    if (parsed.success) throw new Error("expected a rejection");
    const flat = flattenInputError(parsed.error);
    // `b` is the 12th finding: it is listed (first of its field) and worded again, not left as the placeholder.
    expect(flat.fieldErrors.b).toEqual(["Unknown field(s) in b: beyond. Unknown fields are rejected, not ignored."]);
    expect(flat.fieldErrors.a).toEqual(Array.from({ length: 9 }, () => "WORDED"));
  });
});

describe("flattenInputError keeps a whole message under the structural limit, whoever worded it", () => {
  it("cuts a message nobody bounded, in a field and at the form level, and keeps its newlines", () => {
    const planted = `first line\n${"x".repeat(100_000)}\u0001`;
    const flat = flattenInputError(
      new z.ZodError([
        { code: "custom", path: ["a"], message: planted },
        { code: "custom", path: ["a", "b"], message: planted },
        { code: "custom", path: [], message: planted },
      ]),
    );
    const messages = [...(flat.fieldErrors.a ?? []), ...flat.formErrors];
    expect(messages).toHaveLength(3);
    for (const message of messages) {
      expect(message.length).toBe(BOUNDED_MESSAGE_UNITS);
      expect(message).toContain("first line\n");
      expect(message.endsWith("…")).toBe(true);
    }
    expect(Buffer.byteLength(JSON.stringify(flat))).toBeLessThan(3 * 2 * BOUNDED_MESSAGE_UNITS + 100);
  });
});

describe("an unknown-key finding keeps the count of its keys wherever it is listed", () => {
  const BASE = {
    projectRoot: "/p",
    idempotencyKey: "k",
    title: "t",
    summary: "s",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
  };
  // `verification` carries 15 unknown keys after `events` carries `eventFindings` findings of one unknown key each, so
  // the verification finding is the 1st to 10th finding (worded by the caller's `describe`) or the 11th or later (worded
  // again from its keys and path when the listing reaches it).
  const payload = (eventFindings: number) => ({
    ...BASE,
    events: Array.from({ length: eventFindings }, (_, index) => ({ type: "execution", summary: `e${index}`, junk: 1 })),
    verification: {
      status: "passed",
      ...Object.fromEntries(Array.from({ length: 15 }, (_, index) => [`x${index}`, 1])),
    },
  });

  it.each([0, 9, 10, 30])("says 'and 5 more' in MCP and REST wording with %i findings before it", (eventFindings) => {
    for (const parse of [
      (value: unknown) => parseMcpInput(finalizeSessionInputSchema, value),
      (value: unknown) => safeParseStrict(finalizeSessionInputSchema, value),
    ]) {
      const parsed = parse(payload(eventFindings));
      if (parsed.success) throw new Error("expected a rejection");
      const message = flattenInputError(parsed.error).fieldErrors.verification?.join("\n") ?? "";
      expect(message).toContain("in verification: ");
      expect(message).toContain("and 5 more");
    }
  });
});
