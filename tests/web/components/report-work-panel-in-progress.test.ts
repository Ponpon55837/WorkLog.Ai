import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { WorkReport } from "../../../packages/core/src/index.js";
import ReportWorkPanel from "../../../apps/web/src/components/domain/ReportWorkPanel.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

function report(inProgress: WorkReport["inProgress"]): WorkReport {
  return {
    outcome: "report",
    range: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-08T00:00:00.000Z" },
    period: "day",
    totals: {
      sessions: 0,
      events: 0,
      changedFiles: 0,
      changedFilesOversizedSessions: 0,
      passedWithGaps: 0,
      verification: { passed: 0, failed: 0, in_progress: 0, not_run: 0, not_supplied: 0 },
    },
    sessions: [],
    completedWork: [],
    spanning: { startedEarlier: [], continuedLater: [], updatedInPeriod: [] },
    inProgress,
  } as unknown as WorkReport;
}

function render(props: Record<string, unknown>): Promise<string> {
  return renderToString(createSSRApp({ render: () => h(ReportWorkPanel as object, props) }));
}

describe("report work panel in-progress group", () => {
  it("lists start records under their own group instead of the completed count", async () => {
    await loadCatalog(locale.value);
    const html = await render({
      report: report({
        total: 1,
        sessions: [
          {
            id: "s1",
            title: "Fictional start record",
            startedAt: "2031-03-10T09:00:00.000Z",
            completedAt: "2031-03-10T09:00:00.000Z",
            updatedAt: "2031-03-10T09:00:00.000Z",
          },
        ],
      }),
    });

    expect(html).toContain(t("reports.inProgressNotCounted"));
    expect(html).toContain("Fictional start record");
    expect(html).toContain('data-testid="report-spanning"');
  });

  it("hides the group when nothing is in progress", async () => {
    await loadCatalog(locale.value);
    const html = await render({ report: report({ total: 0, sessions: [] }) });

    expect(html).not.toContain(t("reports.inProgressNotCounted"));
  });
});
