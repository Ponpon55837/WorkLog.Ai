import { afterEach, describe, expect, it } from "vitest";
import { EMPTY_REPORT_LISTS } from "../helpers/report-page.js";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { useDashboardStore } from "../../../apps/web/src/stores/dashboard.js";
import { useGraphStore } from "../../../apps/web/src/stores/graph.js";
import { useRelatedWorkStore } from "../../../apps/web/src/stores/related-work.js";
import { useReportsStore } from "../../../apps/web/src/stores/reports.js";
import { eventually } from "../../helpers/eventually.js";

const pending = { state: "pending", projection: "session_paths", reason: "behind" };
const complete = { state: "complete" };

let harness: ReturnType<typeof createStoreHarness>;
let caughtUp = false;

function responder({ url }: StoreRequest): unknown {
  const completeness = caughtUp ? complete : pending;
  const text = caughtUp ? "caught up" : "behind";
  if (url.pathname.endsWith("/related")) {
    const coverage = { partial: !caughtUp, examined: 0 };
    return { outcome: "related_work", sessionId: "s1", state: "ready", items: [], coverage };
  }
  if (url.pathname === "/api/graph/path") {
    return { outcome: "graph_path", found: false, steps: [], searchedNodes: 0, reason: text, completeness };
  }
  if (url.pathname.startsWith("/api/reports")) {
    const range = { from: "2030-06-01", to: "2030-06-07" };
    return {
      outcome: "report",
      range,
      risks: [{ label: text }],
      completeness,
      totals: {},
      ...EMPTY_REPORT_LISTS,
    };
  }
  return { pageInfo: { page: 1 }, items: [] };
}

afterEach(async () => harness.cleanup());

describe("a screen whose answer waited for an index", () => {
  it.each([
    [
      "related work",
      () => {
        const store = useRelatedWorkStore();
        store.setSource("s1");
        return () => (store.data ? store.data.coverage.partial : undefined);
      },
      true,
      false,
    ],
    [
      "a graph path",
      () => {
        const store = useGraphStore();
        store.findGraphPath("a", "b");
        return () => store.graphPath?.reason;
      },
      "behind",
      "caught up",
    ],
    [
      "a report",
      () => {
        const store = useReportsStore();
        store.setReportsActive(true);
        return () => store.report?.risks[0]?.label;
      },
      "behind",
      "caught up",
    ],
    [
      "the week on the dashboard",
      () => {
        const store = useDashboardStore();
        store.setCycleActive(true);
        return () => store.weekReport?.risks[0]?.label;
      },
      "behind",
      "caught up",
    ],
  ])("is asked again on the server's change event: %s", async (_name, open, before, after) => {
    caughtUp = false;
    harness = createStoreHarness(responder);
    const shown = open();
    await eventually(() => expect(shown()).toBe(before));
    caughtUp = true;
    await harness.invalidateAll();
    await eventually(() => expect(shown()).toBe(after));
  });
});
