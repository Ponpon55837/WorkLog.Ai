import { describe, expect, it } from "vitest";
import { AGENT_REVIEW_PAGE_REASONS } from "../../packages/core/src/index.js";
import {
  databaseBackupFileNameSchema,
  insightQuestionsSchema,
  storedKnowledgePageSectionsSchema,
  storedAgentReviewPagesSchema,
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
    // A list or an object: each form has its own names.
    const reasons = { props: { reasons: { item: { names: { oneOf: [...AGENT_REVIEW_PAGE_REASONS] } } } } };
    expect(storedShapeOf(storedAgentReviewPagesSchema)).toEqual({ item: reasons, props: { items: { item: reasons } } });
    // Any other union, a record, a pattern and a plain string are text, even with an enum inside.
    expect(storedShapeOf(workSummaryInputSectionsSchema)).toBeUndefined();
    expect(storedShapeOf(insightQuestionsSchema)).toBeUndefined();
    expect(storedShapeOf(databaseBackupFileNameSchema)).toBeUndefined();
  });
});
