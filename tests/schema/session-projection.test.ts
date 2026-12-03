import { describe, expect, it } from "vitest";
import { SESSION_READ_FIELDS } from "../../packages/core/src/index.js";
import { sessionDetailQuerySchema } from "../../packages/schema/src/index.js";

describe("Session Agent field read input boundary", () => {
  it("keeps full legacy defaults and validates both preset and fixed custom reads", () => {
    expect(sessionDetailQuerySchema.parse({ sessionId: "synthetic" })).toEqual({
      sessionId: "synthetic",
      includeRawSnapshots: false,
    });
    for (const view of ["completion", "handoff"])
      expect(sessionDetailQuerySchema.parse({ sessionId: "synthetic", view })).toMatchObject({
        view,
        includeRawSnapshots: false,
      });
    for (const field of SESSION_READ_FIELDS)
      expect(sessionDetailQuerySchema.parse({ sessionId: "synthetic", select: [field] }).select).toEqual([field]);
    expect(
      sessionDetailQuerySchema.parse({ sessionId: "synthetic", select: [...SESSION_READ_FIELDS] }).select,
    ).toHaveLength(SESSION_READ_FIELDS.length);
    expect(
      sessionDetailQuerySchema.parse({ sessionId: "synthetic", includeRawSnapshots: true }).includeRawSnapshots,
    ).toBe(true);
    expect(
      sessionDetailQuerySchema.parse({ sessionId: "synthetic", select: ["rawSnapshots"], includeRawSnapshots: true })
        .includeRawSnapshots,
    ).toBe(true);
  });
  it("accepts only a 16-character base64url knownRevision", () => {
    expect(
      sessionDetailQuerySchema.parse({ sessionId: "synthetic", knownRevision: "Ab0_-cD1eF2gH3iJ" }).knownRevision,
    ).toBe("Ab0_-cD1eF2gH3iJ");
    for (const knownRevision of ["A".repeat(15), "A".repeat(17), "Ab0+/cD1eF2gH3iJ", "Ab0_-cD1eF2gH3i="])
      expect(sessionDetailQuerySchema.safeParse({ sessionId: "synthetic", knownRevision }).success).toBe(false);
  });
  it("takes linksCursor only with sessionId", () => {
    const linksCursor = "synthetic-cursor";
    expect(sessionDetailQuerySchema.parse({ sessionId: "synthetic", linksCursor }).linksCursor).toBe(linksCursor);
    for (const extra of [
      { view: "handoff" },
      { select: ["links"] },
      { knownRevision: "Ab0_-cD1eF2gH3iJ" },
      { includeRawSnapshots: true },
    ]) {
      const parsed = sessionDetailQuerySchema.safeParse({ sessionId: "synthetic", linksCursor, ...extra });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues.some((issue) => issue.path[0] === "linksCursor")).toBe(true);
    }
  });
  it("rejects contradictory modes, duplicates and implicit raw content", () => {
    for (const input of [
      { view: "completion", select: ["events"] },
      { select: ["events", "events"] },
      { view: "handoff", includeRawSnapshots: true },
      { select: ["events"], includeRawSnapshots: true },
      { view: "completion", includeRawSnapshots: true },
    ])
      expect(sessionDetailQuerySchema.safeParse({ sessionId: "synthetic", ...input }).success).toBe(false);
  });
  it("rejects unknown paths, parent groups, empty or oversized selections and invalid scalar types", () => {
    for (const input of [
      { select: [] },
      { select: ["session"] },
      { select: ["session.workSummary"] },
      { select: ["*"] },
      { select: ["events; DROP TABLE sessions"] },
      { select: Array(19).fill("events") },
      { view: "unsupported" },
      { select: "events" },
      { includeRawSnapshots: "true" },
      { sessionId: "" },
    ])
      expect(sessionDetailQuerySchema.safeParse({ sessionId: "synthetic", ...input }).success).toBe(false);
  });
});
