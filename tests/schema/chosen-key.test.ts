import { describe, expect, it } from "vitest";
import * as schemas from "../../packages/schema/src/index.js";

// `record:<id>` is the key of one existing Session. Only a finalize may name one; an input that makes a row under a
// key the caller chose refuses it. The inputs are found by their shape, so a new one is held to the rule by itself.

type KeySchema = { safeParse(value: unknown): { success: boolean } };

/** The object schemas of the package that take an idempotencyKey, by name. */
const keyed = Object.entries(schemas).flatMap(([name, schema]) => {
  const key = (schema as { shape?: { idempotencyKey?: KeySchema } } | null)?.shape?.idempotencyKey;
  return key && name.includes("InputSchema") ? [{ name, key }] : [];
});
const takesAnAddress = (name: string) => /^(mcp)?finalizeSessionInputSchema/i.test(name);

describe("a key a caller chooses", () => {
  it("is asked for by the inputs this test knows how to find", () => {
    expect(keyed.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "finalizeSessionInputSchema",
        "recordKnowledgeInputSchema",
        "createAgentReviewRequestInputSchema",
        "createOutstandingCleanupRequestInputSchema",
        "createMetadataBackfillRequestInputSchema",
      ]),
    );
  });

  it.each(keyed)("$name: only a finalize takes the address of a record", ({ name, key }) => {
    expect(key.safeParse("a-key-of-mine").success).toBe(true);
    expect(key.safeParse("record:00000000-0000-4000-8000-000000000001").success).toBe(takesAnAddress(name));
    expect(key.safeParse("  record:x").success, "the prefix is looked for after the trim").toBe(takesAnAddress(name));
  });
});
