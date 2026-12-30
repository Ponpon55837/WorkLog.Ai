import { describe, expect, it } from "vitest";
import {
  databaseBackupFileNameSchema,
  insightQuestionsSchema,
  storedKnowledgePageSectionsSchema,
  storedKnowledgeReviewSchema,
  storedShapeOf,
  verificationSchema,
  workSummaryInputSectionsSchema,
} from "../../packages/schema/src/index.js";

describe("the shape a stored JSON schema gives its masking", () => {
  it("reads names from enums, literals, ISO times and registered strings, and text from everything else", () => {
    // A refined object is still an object; optional, nullable and strict wrappers are looked through.
    expect(storedShapeOf(verificationSchema)).toEqual({
      props: { status: { names: { oneOf: ["passed", "failed", "in_progress", "not_run"] } } },
    });
    expect(storedShapeOf(storedKnowledgeReviewSchema)).toEqual({
      props: {
        reason: { names: { oneOf: ["contradicted"] } },
        sessionId: { names: { maxLength: 200 } },
        at: { names: { format: "datetime" } },
      },
    });
    expect(storedShapeOf(storedKnowledgePageSectionsSchema)?.item?.props?.sourcedThrough).toEqual({
      names: { format: "datetime" },
    });
    // A union, a record, a pattern and a plain string are text, even with an enum inside.
    expect(storedShapeOf(workSummaryInputSectionsSchema)).toBeUndefined();
    expect(storedShapeOf(insightQuestionsSchema)).toBeUndefined();
    expect(storedShapeOf(databaseBackupFileNameSchema)).toBeUndefined();
  });
});
