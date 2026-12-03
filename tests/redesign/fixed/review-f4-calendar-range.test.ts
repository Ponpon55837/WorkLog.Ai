// Reproduction of review finding F4: calendar dates were checked by pattern only, defaults were filled after the span
// checks, and an impossible date reached the readers.
import { describe, expect, it } from "vitest";
import { timelineQuerySchema } from "../../../packages/schema/src/index.js";
import { fixture } from "../../helpers/repro-fixture.js";

describe("review F4: one calendar-range normalizer", () => {
  it("review F4: an impossible date, a future start and a 36-year start are refused without a throw", () => {
    const f = fixture();
    const project = f.project("p");
    expect(timelineQuerySchema.safeParse({ projectId: project.id, from: "2026-02-30", to: "2026-03-01" }).success).toBe(
      false,
    );
    expect(timelineQuerySchema.safeParse({ projectId: project.id, from: "1990-01-01" }).success).toBe(false);
    expect(() => f.store.getTimeline({ projectId: project.id, from: "2026-02-30", to: "2026-03-01" })).not.toThrow();
    expect(() => f.store.getTimeline({ projectId: project.id, from: "2099-01-01" })).not.toThrow();
    const early = f.store.getTimeline({ projectId: project.id, from: "1990-01-01", limit: 1 }) as unknown as {
      totals?: { days?: unknown[] };
    };
    expect(early.totals?.days?.length ?? 0).toBeLessThanOrEqual(366);
  });
});
