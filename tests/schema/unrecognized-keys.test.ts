import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  findUnrecognizedKeys,
  flattenInputError,
  objectFieldSchema,
  safeParseStrict,
  updateSessionWorkSummaryInputSchema,
  validationIssueMessage,
} from "../../packages/schema/src/index.js";

describe("safeParseStrict finds the keys a schema does not accept", () => {
  it("allows keys that the schema explicitly accepts: passthrough objects, catchall, and record values", () => {
    const open = z.object({
      loose: z.object({ a: z.string() }).passthrough(),
      extra: z.object({ a: z.string() }).catchall(z.number()),
      details: z.record(z.string(), z.unknown()),
    });
    expect(
      safeParseStrict(open, {
        loose: { a: "x", b: { arbitrary: { deep: true } } },
        extra: { a: "x", b: 2 },
        details: { anything: { deep: true } },
      }).success,
    ).toBe(true);
  });

  it("allows catchall keys but checks nested catchall values and record value objects", () => {
    const catchallValues = z.object({ fixed: z.string() }).catchall(z.object({ id: z.string() }));
    expect(safeParseStrict(catchallValues, { fixed: "ok", custom: { id: "one" } }).success).toBe(true);

    const invalidCatchall = safeParseStrict(catchallValues, {
      fixed: "ok",
      custom: { id: "one", typo: true },
    });
    expect(invalidCatchall.success).toBe(false);
    if (!invalidCatchall.success) {
      expect(invalidCatchall.error.issues[0]?.path).toEqual(["custom"]);
      expect(invalidCatchall.error.issues[0]?.message).toContain("in custom: typo");
    }

    const recordValues = z.record(z.string(), z.object({ id: z.string() }));
    expect(safeParseStrict(recordValues, { arbitraryKey: { id: "one" } }).success).toBe(true);
    const invalidRecord = safeParseStrict(recordValues, { arbitraryKey: { id: "one", typo: true } });
    expect(invalidRecord.success).toBe(false);
    if (!invalidRecord.success) expect(invalidRecord.error.issues[0]?.message).toContain("in arbitraryKey: typo");
  });

  it("checks the union branch Zod selects so an earlier object cannot silently strip a key", () => {
    const decisions = z.array(z.union([z.string(), z.object({ text: z.string() })]));
    expect(safeParseStrict(decisions, ["plain", { text: "ok" }]).success).toBe(true);
    const rejected = safeParseStrict(decisions, [{ text: "ok", why: "extra" }]);
    expect(rejected.success).toBe(false);
    if (!rejected.success) expect(rejected.error.issues[0]?.message).toContain("in 0: why");

    const shorterBranchFirst = z.union([z.object({ a: z.string() }), z.object({ a: z.string(), b: z.string() })]);
    const strippedByFirstBranch = safeParseStrict(shorterBranchFirst, { a: "x", b: "y" });
    expect(strippedByFirstBranch.success).toBe(false);
    if (!strippedByFirstBranch.success) {
      expect(strippedByFirstBranch.error.issues[0]?.message).toContain("Unknown field(s): b");
    }

    const preservingBranchFirst = z.union([z.object({ a: z.string(), b: z.string() }), z.object({ a: z.string() })]);
    const preservedByFirstBranch = safeParseStrict(preservingBranchFirst, { a: "x", b: "y" });
    expect(preservedByFirstBranch).toMatchObject({ success: true, data: { a: "x", b: "y" } });

    const discriminated = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("one"), one: z.string() }),
      z.object({ kind: z.literal("two"), two: z.string() }),
    ]);
    const wrongDiscriminatorField = safeParseStrict(discriminated, {
      kind: "one",
      one: "selected",
      two: "belongs to another branch",
    });
    expect(wrongDiscriminatorField.success).toBe(false);
    if (!wrongDiscriminatorField.success) {
      expect(wrongDiscriminatorField.error.issues[0]?.message).toContain("Unknown field(s): two");
    }
  });

  it("checks unknown keys through Zod 4 object wrappers in their input direction", () => {
    const objectSchema = z.object({ name: z.string() });
    const wrappedSchemas: Record<string, z.ZodType> = {
      strict: objectSchema.strict(),
      optional: objectSchema.optional(),
      default: objectSchema.default({ name: "default" }),
      readonly: objectSchema.readonly(),
      lazy: z.lazy(() => objectSchema),
      transform: objectSchema.transform((value) => ({ name: value.name })),
      preprocess: z.preprocess((value) => value, objectSchema),
    };

    for (const [wrapper, wrappedSchema] of Object.entries(wrappedSchemas)) {
      expect(safeParseStrict(wrappedSchema, { name: "valid" }).success, wrapper).toBe(true);
      const rejected = safeParseStrict(wrappedSchema, { name: "valid", typo: true });
      expect(rejected.success, wrapper).toBe(false);
      if (!rejected.success) {
        expect(rejected.error.issues[0]?.code, wrapper).toBe("unrecognized_keys");
        expect(rejected.error.issues[0]?.message, wrapper).toContain("typo");
      }
    }
  });

  it("says nothing of keys when a value has the wrong shape, and leaves that to Zod", () => {
    const row = z.object({ id: z.string() });
    for (const [schema, value] of [
      [row, "text"],
      [z.array(row), { id: "one" }],
      [z.record(z.string(), row), ["one"]],
      [z.discriminatedUnion("kind", [z.object({ kind: z.literal("one") })]), "text"],
    ] as const) {
      expect(findUnrecognizedKeys(schema, value)).toEqual([]);
      expect(safeParseStrict(schema, value).success).toBe(false);
    }
    // JSON never carries `undefined`, so a key without a value is not one the caller lost.
    expect(safeParseStrict(row, { id: "one", typo: undefined }).success).toBe(true);
  });

  it("names the fewest unknown keys among the branches that could hold the value, when no branch accepts it", () => {
    const inner = z.object({ id: z.string() });
    const union = z.union([
      z.string(),
      z.array(inner),
      z.object({ a: z.number(), list: z.array(inner) }),
      z.object({ a: z.number(), b: z.string(), list: z.array(z.unknown()) }),
    ]);
    const value = { a: "not a number", b: "x", typo: 1, list: [{ id: "one", extra: 1 }] };
    expect(findUnrecognizedKeys(union, value).map(({ path, keys }) => ({ path, keys }))).toEqual([
      { path: [], keys: ["typo"] },
    ]);
    // A branch that knows every key leaves only its own failure to report.
    const { typo: _typo, ...known } = value;
    expect(findUnrecognizedKeys(union, known)).toEqual([]);
    // A nested union and a branch of any value could hold it too.
    expect(findUnrecognizedKeys(z.union([z.string(), z.union([inner])]), { id: 1, typo: 1 })).toHaveLength(1);
    expect(findUnrecognizedKeys(z.union([z.any().refine(() => false), inner]), { id: 1, typo: 1 })).toEqual([]);
  });

  it("finds the schema of a key one level down, through wrappers and unions", () => {
    const field = z.string();
    const holder = z.object({ inside: field });
    expect(objectFieldSchema(holder.optional(), "inside")).toBe(field);
    expect(objectFieldSchema(z.union([z.string(), holder]), "inside")).toBe(field);
    expect(objectFieldSchema(holder, "elsewhere")).toBeUndefined();
    expect(objectFieldSchema(field, "inside")).toBeUndefined();
  });

  it("words one issue: its own message, or the bounded one of unknown keys", () => {
    expect(validationIssueMessage(undefined)).toBeUndefined();
    expect(validationIssueMessage({ code: "custom", message: "said", path: [] })).toBe("said");
    const unknown = { code: "unrecognized_keys", message: "raw", path: ["a"] };
    expect(validationIssueMessage({ ...unknown, keys: ["b"] })).toBe(
      "Unknown field(s) in a: b. Unknown fields are rejected, not ignored.",
    );
  });
});

describe("flattenInputError names the part of the input at fault", () => {
  it("names the nested key of a field error and leaves top-level and unknown-key messages as they are", () => {
    const nested = z.object({
      title: z.string(),
      workSummary: z.object({ outcomes: z.array(z.string()), scope: z.array(z.string()) }),
    });
    const missing = safeParseStrict(nested, { workSummary: { outcomes: [] } });
    const unknown = safeParseStrict(nested, { title: "t", workSummary: { outcomes: [], scope: [], extra: 1 } });
    expect(missing.success || unknown.success).toBe(false);
    if (missing.success || unknown.success) return;

    const details = flattenInputError(missing.error);
    expect(details.fieldErrors.workSummary).toEqual([expect.stringMatching(/^scope: /)]);
    expect(details.fieldErrors.title?.[0]).not.toMatch(/^title: /);
    expect(flattenInputError(unknown.error).fieldErrors.workSummary?.[0]).toMatch(
      /^Unknown field\(s\) in workSummary: extra/,
    );
  });

  it("reports the nested cause of a failed union instead of 'Invalid input'", () => {
    const decisionsSchema = z.object({
      workSummary: z.object({
        decisions: z.array(
          z.union([
            z.string(),
            z.strictObject({ text: z.string(), origin: z.enum(["user_requested", "agent_autonomous"]) }),
          ]),
        ),
      }),
    });
    const wrong = safeParseStrict(decisionsSchema, {
      workSummary: { decisions: [{ text: "x", origin: "user_directed" }] },
    });
    const plain = safeParseStrict(decisionsSchema, { workSummary: { decisions: ["plain"] } });
    expect(plain.success).toBe(true);
    expect(wrong.success).toBe(false);
    if (wrong.success) return;

    const message = flattenInputError(wrong.error).fieldErrors.workSummary?.[0] ?? "";
    expect(message).toMatch(/^decisions\.0\.origin: /);
    expect(message).toContain("user_requested");
    expect(message).toContain("agent_autonomous");
    expect(message).not.toBe("decisions.0: Invalid input");
  });

  it("reports the branch with fewer issues when union branches fail at the same depth", () => {
    const parsed = safeParseStrict(updateSessionWorkSummaryInputSchema, {
      sessionId: "s",
      idempotencyKey: "k",
      mode: "patch",
      workSummary: { outcomes: ["a"], decisions: [{ text: "x", origin: "bad" }] },
    });
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    const messages = flattenInputError(parsed.error).fieldErrors.workSummary ?? [];
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^decisions\.0\.origin: /);
  });
});
