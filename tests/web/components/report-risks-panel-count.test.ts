import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { ReportInsight, WorkReport } from "../../../packages/core/src/index.js";
import ReportRisksPanel from "../../../apps/web/src/components/domain/ReportRisksPanel.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

function render(risk: Partial<ReportInsight>): Promise<string> {
  const report = {
    risks: [{ id: "r1", kind: "risk", text: "Fictional risk", sourceSessionIds: [], ...risk }],
    range: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-08T00:00:00.000Z" },
    projects: [],
    decisions: [],
    agentAutonomousDecisions: { total: 0, pending: 0, pendingItems: [] },
  } as unknown as WorkReport;
  return renderToString(createSSRApp({ render: () => h(ReportRisksPanel as object, { report }) }));
}

describe("report risks panel source count", () => {
  it("shows the whole period's count, not how many of its Sessions are listed", async () => {
    await loadCatalog(locale.value);

    const html = await render({ sourceSessionIds: ["s1"], sourceSessionCount: 201 });
    expect(html).toContain(t("reports.sourceSessionCount", { length: 201 }));
  });
});
