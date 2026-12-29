import type { ReportHeadList, ReportListHead } from "../../../packages/core/src/index.js";
import type { ReportList } from "../../../apps/web/src/composables/useReportLists.js";

/** What a report page holds of its lists when the period is empty. */
export const EMPTY_REPORT_LISTS = {
  sessions: [],
  spanning: { startedEarlier: [], continuedLater: [], updatedInPeriod: [] },
  inProgress: { total: 0, sessions: [] },
  days: [],
  lists: {
    sessions: { total: 0 },
    startedEarlier: { total: 0 },
    continuedLater: { total: 0 },
    updatedInPeriod: { total: 0 },
    inProgress: { total: 0 },
  } satisfies Record<ReportHeadList, ReportListHead>,
};

/** A list read whole. */
export function reportList<Item>(items: Item[]): ReportList<Item> {
  return {
    items,
    total: items.length,
    loaded: true,
    paged: false,
    hasMore: false,
    loading: false,
    error: "",
    loadMore: async () => undefined,
  };
}
