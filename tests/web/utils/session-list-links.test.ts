import { describe, expect, it } from "vitest";
import type { WorkReport } from "../../../packages/core/src/index.js";
import { partiallyVerifiedSessions } from "../../../apps/web/src/utils/session-list-links.js";

const totals = { passedWithGaps: 2 } as WorkReport["totals"];
const range = { from: "2026-09-07", to: "2026-09-13" } as WorkReport["range"];

describe("partiallyVerifiedSessions", () => {
  it("names the report's dates, the filter and no page", () => {
    expect(partiallyVerifiedSessions({ range, totals })).toEqual({
      name: "sessions",
      query: { verification: "partial", from: "2026-09-07", to: "2026-09-13" },
    });
  });

  it("names nothing when the report counts none", () => {
    expect(partiallyVerifiedSessions({ range, totals: { ...totals, passedWithGaps: 0 } })).toBeUndefined();
  });

  it("keeps the report's project", () => {
    const project = { id: "p1" } as WorkReport["project"];
    expect(partiallyVerifiedSessions({ range, project, totals })).toMatchObject({ query: { project: "p1" } });
  });
});
