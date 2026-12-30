import { describe, expect, it } from "vitest";
import { z } from "zod";
import { finalizeSessionInputSchema, flattenInputError, safeParseStrict } from "@work-intelligence/schema";
import { MAX_INPUT_PAYLOAD_BYTES, parseMcpInput } from "../../apps/mcp/src/input.js";

describe("MCP input boundary", () => {
  const schema = z.object({ payload: z.string() });

  it("accepts valid bounded input", () => {
    expect(parseMcpInput(schema, { payload: "small" })).toMatchObject({
      success: true,
      data: { payload: "small" },
    });
  });

  it("rejects an oversized serialized payload before schema processing", () => {
    const result = parseMcpInput(schema, { payload: "x".repeat(MAX_INPUT_PAYLOAD_BYTES) });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain("must not exceed");
    }
  });

  it("rejects non-serializable input", () => {
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    const result = parseMcpInput(schema, cyclic);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain("JSON serializable");
    }
  });

  it("rejects unknown keys at the top level and inside nested objects, arrays, and effects", () => {
    const nested = z
      .object({ items: z.array(z.object({ id: z.string() })), meta: z.object({ tag: z.string() }).optional() })
      .superRefine(() => undefined);
    const result = parseMcpInput(nested, {
      items: [{ id: "a" }, { id: "b", extra: 1 }],
      meta: { tag: "x", typo: 2 },
      top: 3,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => [issue.code, issue.path.join("."), issue.message])).toEqual([
        ["unrecognized_keys", "", expect.stringContaining("Unknown argument(s): top")],
        ["unrecognized_keys", "items.1", expect.stringContaining("in items.1: extra")],
        ["unrecognized_keys", "meta", expect.stringContaining("in meta: typo")],
      ]);
    }
  });

  it("explains a wrong decision origin in a finalize payload", () => {
    const payload = {
      projectRoot: "/p",
      idempotencyKey: "k",
      title: "t",
      summary: "s",
      changedFiles: [],
      verification: { status: "passed" },
      workSummary: {
        outcomes: [],
        scope: [],
        verification: [],
        nextSteps: [],
        decisions: [{ text: "x", origin: "user_directed" }],
      },
    };
    const parsed = parseMcpInput(finalizeSessionInputSchema, payload);
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(flattenInputError(parsed.error).fieldErrors.workSummary?.join(" ")).toContain("decisions.0.origin");
  });

  describe("an unknown-key error does not grow with the input", () => {
    const strictShape = z.object({ cursor: z.string().optional(), limit: z.number().optional() });
    const bytesOf = (input: unknown): number => {
      const result = parseMcpInput(strictShape, input);
      expect(result.success).toBe(false);
      if (result.success) throw new Error("expected a rejection");
      return JSON.stringify(flattenInputError(result.error)).length;
    };

    it("names one key at most 64 units long, the same for 65 and 100,000", () => {
      const edge = bytesOf({ ["k".repeat(65)]: 1 });
      expect(bytesOf({ ["k".repeat(64)]: 1 })).toBe(edge - 1);
      expect(bytesOf({ ["k".repeat(100_000)]: 1 })).toBe(edge);
      const message = (() => {
        const result = parseMcpInput(strictShape, { ["k".repeat(100_000)]: 1 });
        return result.success ? "" : (result.error.issues[0]?.message ?? "");
      })();
      expect(message).toContain(`${"k".repeat(64)}…`);
      expect(message).not.toContain("k".repeat(65));
      expect(message).toContain("Accepted keys: cursor, limit.");
    });

    it("names at most 10 keys and counts the rest (0, 10 and 11 keys)", () => {
      const keys = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, 1]));
      const messageOf = (count: number) => {
        const result = parseMcpInput(strictShape, keys(count));
        return result.success ? "" : (result.error.issues[0]?.message ?? "");
      };
      expect(messageOf(10)).toContain("k0, k1, k2, k3, k4, k5, k6, k7, k8, k9.");
      expect(messageOf(10)).not.toContain("more");
      expect(messageOf(11)).toContain("k9 and 1 more.");
      expect(messageOf(10_000)).toContain("k9 and 9990 more.");
      // Only the digits of the count differ between 11 and 10,000 keys.
      expect(bytesOf(keys(10_000)) - bytesOf(keys(11))).toBe("9990".length - "1".length);
    });

    it("looks for a retired key among all keys, not only the ones it names", () => {
      const keys = Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`k${i}`, 1]));
      const result = parseMcpInput(strictShape, { ...keys, page: 2 });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0]?.message).toContain("`page` is not a key here: use `cursor`");
      }
    });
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
