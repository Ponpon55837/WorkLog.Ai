import { beforeAll, describe, expect, it } from "vitest";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { listPosition } from "../../../apps/web/src/utils/list-position.js";
import { timelineEntryTotal } from "../../../apps/web/src/utils/timeline-entries.js";

describe("a place in a list", () => {
  beforeAll(() => loadCatalog(locale.value));

  it("names the place and the total when the total holds it", () => {
    expect(listPosition(1, 1)).toBe(t("attention.position", { index: 1, total: 1 }));
    expect(listPosition(30, 338)).toBe(t("attention.position", { index: 30, total: 338 }));
  });

  it("says nothing without a place or a total, and never “30 of 29”", () => {
    expect(listPosition(0, 5)).toBe("");
    expect(listPosition(3, undefined)).toBe("");
    expect(listPosition(30, 29)).toBe("");
  });
});

describe("the entries of a period", () => {
  it("counts every Session of the stream and every Knowledge event", () => {
    const counts = { passed: 0, failed: 0, partial: 0, inProgress: 0 };
    expect(
      timelineEntryTotal({
        days: [
          { date: "2031-03-01", sessions: 300, ...counts },
          { date: "2031-03-02", sessions: 36, ...counts },
        ],
        completedAfterRange: { sessions: 2, ...counts },
        knowledgeEvents: { created: 5, confirmed: 4, contradicted: 3, superseded: 2 },
      }),
    ).toBe(352);
  });
});
