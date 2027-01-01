import { describe, expect, it } from "vitest";
import { GRAPH_TABS } from "../../../apps/web/src/utils/graph-tabs.js";
import { hotspotKey } from "../../../apps/web/src/utils/hotspots.js";
import { verifyMarks } from "../../../apps/web/src/utils/verify-marks.js";
import { t } from "../../../apps/web/src/i18n/index.js";

describe("graph tabs", () => {
  it("opens on the graph itself", () => {
    expect(GRAPH_TABS).toEqual(["graph", "timeline", "hotspots"]);
  });
});

describe("hotspotKey", () => {
  it("tells the same path of two projects apart", () => {
    const keys = ["p-1", "p-2"].map((projectId) => hotspotKey({ projectId, path: "a.ts" } as never));
    expect(new Set(keys).size).toBe(2);
  });
});

describe("verifyMarks", () => {
  it("draws the four results in the order they stack, in the words of the report", () => {
    const counts = { passed: 1, partial: 0, failed: 0, none: 0, unreadable: 0 };
    expect(verifyMarks([counts, null]).map(({ key }) => key)).toEqual(["passed", "partial", "failed", "none"]);
    expect(verifyMarks([]).at(-1)!.label).toBe(t("reports.notChecked"));
    expect(verifyMarks([counts, { ...counts, unreadable: 2 }]).map(({ key }) => key)).toEqual([
      "passed",
      "partial",
      "failed",
      "none",
      "unreadable",
    ]);
  });
});
