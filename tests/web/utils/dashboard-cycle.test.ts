import { describe, expect, it } from "vitest";
import type { KnowledgePageRecord, TimelineTotals } from "@work-intelligence/core";
import { countKnowledgeEvents, countRevisedPages } from "../../../apps/web/src/utils/dashboard-cycle.js";

function totals(knowledgeEvents: TimelineTotals["knowledgeEvents"]): TimelineTotals {
  return { days: [], completedAfterRange: { sessions: 0, passed: 0, failed: 0, partial: 0 }, knowledgeEvents };
}

function page(version: number, sourcedThrough?: string): KnowledgePageRecord {
  return { version, sourcedThrough } as KnowledgePageRecord;
}

describe("dashboard cycle counts", () => {
  it("reads created, confirmed and contradicted events from the range totals and ignores superseded ones", () => {
    expect(countKnowledgeEvents(totals({ created: 2, confirmed: 1, contradicted: 1, superseded: 4 }))).toEqual({
      created: 2,
      confirmed: 1,
      contradicted: 1,
    });
  });

  it("counts pages written in the range once, skipping unwritten pages", () => {
    const noon = (day: string) => new Date(`${day}T12:00:00`).toISOString();
    expect(
      countRevisedPages(
        [
          page(3, noon("2026-11-09")),
          page(1, noon("2026-11-15")),
          page(2, noon("2026-11-08")),
          page(0, noon("2026-11-10")),
          page(1, undefined),
        ],
        "2026-11-09",
        "2026-11-15",
      ),
    ).toBe(2);
  });
});
