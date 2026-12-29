import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { ReportPage, ReportSpanningSession } from "../../../packages/core/src/index.js";
import type { ReportList } from "../../../apps/web/src/composables/useReportLists.js";
import ReportWorkPanel from "../../../apps/web/src/components/domain/ReportWorkPanel.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { reportList } from "../helpers/report-page.js";

const report = {
  outcome: "report",
  range: { from: "2026-01-01", to: "2026-01-07" },
  period: "day",
  sessions: [],
  totals: { sessions: 0, passedWithGaps: 0, verification: { passed: 0, failed: 0, not_run: 0, not_supplied: 0 } },
  inProgress: { total: 0, sessions: [] },
} as unknown as ReportPage;

function render(inProgress: ReportList<ReportSpanningSession>): Promise<string> {
  const none = reportList<ReportSpanningSession>([]);
  const lists = {
    sessions: reportList([]),
    startedEarlier: none,
    continuedLater: none,
    updatedInPeriod: none,
    inProgress,
  };
  return renderToString(createSSRApp({ render: () => h(ReportWorkPanel as object, { report, lists }) }));
}

const started = {
  id: "s1",
  title: "Fictional start record",
  startedAt: "2031-03-10T09:00:00.000Z",
  completedAt: "2031-03-10T09:00:00.000Z",
  updatedAt: "2031-03-10T09:00:00.000Z",
};

describe("report work panel in-progress group", () => {
  it("lists start records under their own group instead of the completed count", async () => {
    await loadCatalog(locale.value);
    const html = await render(reportList([started]));

    expect(html).toContain(t("reports.inProgressNotCounted"));
    expect(html).toContain("Fictional start record");
    expect(html).toContain('data-testid="report-spanning"');
    expect(html).not.toContain('data-testid="inProgress-shown"');
  });

  it("says how many of a longer group it shows, and offers the rest", async () => {
    await loadCatalog(locale.value);
    const html = await render({ ...reportList([started]), total: 25, paged: true, hasMore: true });
    expect(html).toContain(t("attention.shownOf", { shown: 1, count: 25 }));
    expect(html).toContain('data-testid="inProgress-more"');
  });

  it("hides the group when nothing is in progress", async () => {
    await loadCatalog(locale.value);
    expect(await render(reportList([]))).not.toContain(t("reports.inProgressNotCounted"));
  });
});
