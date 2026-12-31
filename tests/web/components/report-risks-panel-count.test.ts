import { createPinia, setActivePinia } from "pinia";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it } from "vitest";
import type { ReportPage, ReportPageRisk, WorkSessionRecord } from "../../../packages/core/src/index.js";
import ReportRisksPanel from "../../../apps/web/src/components/domain/ReportRisksPanel.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { reportList } from "../helpers/report-page.js";

const listed = {
  id: "s1",
  title: "Fictional work",
  changedFiles: ["a.ts"],
  verification: { status: "failed" },
} as WorkSessionRecord;

function render(
  risk: Partial<ReportPageRisk>,
  unverified = reportList([listed]),
  notes: { total?: number; items: object[] } = { total: 0, items: [] },
): Promise<string> {
  const report = {
    risks: [{ kind: "verification", label: "Risk label", detail: "Risk detail", newestSessionId: "s1", ...risk }],
    notes,
    agentAutonomousDecisions: { total: 0, pending: 0, pendingItems: [] },
  } as unknown as ReportPage;
  const lists = { unverified, pendingDecisions: reportList([]), decidedDecisions: reportList([]) };
  const pinia = createPinia();
  setActivePinia(pinia);
  return renderToString(createSSRApp({ render: () => h(ReportRisksPanel as object, { report, lists }) }).use(pinia));
}

/** The reminders of the panel, without the lists above them. */
const reminders = (html: string) => html.split('data-testid="report-record-gaps"')[1] ?? "";

describe("report risks panel source count", () => {
  beforeEach(() => loadCatalog(locale.value));

  it("shows the whole period's count, not how many of its Sessions are listed", async () => {
    const failed = reminders(await render({ code: "failed", sourceSessionCount: 201, withoutFiles: 3 }));
    expect(failed).toContain(t("reports.reminderFailed", { count: 201 }));
    const noFiles = reminders(await render({ kind: "metadata", code: "no_files", sourceSessionCount: 201 }));
    expect(noFiles).toContain(t("reports.reminderNoFiles", { count: 201 }));
  });

  it("leaves out a verification risk whose Sessions are all of the list above, however many of them are read", async () => {
    const html = await render({ code: "failed", sourceSessionCount: 300, withoutFiles: 0 });
    expect(html).toContain("Fictional work");
    expect(reminders(html)).toBe("");
  });

  it("says a hotspot in its own words, with the failed ones of the whole period", async () => {
    const hotspot = { kind: "hotspot", code: "hotspot", label: "Hotspot: a.ts", sourceSessionCount: 40 } as const;
    const failed = reminders(await render({ ...hotspot, failedCount: 12 }));
    expect(failed).toContain(t("reports.reminderHotspot", { path: "a.ts" }));
    expect(failed).toContain(t("reports.reminderHotspotFailed", { count: 40, failed: 12 }));
    expect(reminders(await render({ ...hotspot, failedCount: 0 }))).toContain(
      t("reports.reminderHotspotDetail", { count: 40 }),
    );
  });

  it("says how many of the list it shows, and offers the rest, only when there is more than one page", async () => {
    const risk = { code: "failed", sourceSessionCount: 300, withoutFiles: 0 } as const;
    expect(await render(risk)).not.toContain('data-testid="unverified-shown"');
    const html = await render(risk, { ...reportList([listed]), total: 300, paged: true, hasMore: true });
    expect(html).toContain(t("attention.shownOf", { shown: 1, count: 300 }));
    expect(html).toContain('data-testid="unverified-more"');
  });

  it("says how many of the notes it lists, only when it lists a part, and nothing of a total nobody knows", async () => {
    const items = Array.from({ length: 20 }, (_, at) => ({
      summary: `Fictional note ${at}`,
      sessionId: "s1",
      sessionTitle: "Fictional work",
      occurredAt: "2031-03-01T00:00:00.000Z",
    }));
    const notes = (total?: number) => render({ code: "failed" }, undefined, { total, items });
    const sentence = (count: string) => t("reports.notesListed", { shown: "20", count });
    expect(await notes(20)).not.toContain("report-notes-listed");
    expect(await notes(21)).toContain(sentence("21"));
    expect(await notes(1234)).toContain(sentence("1,234"));
    expect(await notes(undefined)).not.toContain("report-notes-listed");
    expect(await render({ code: "failed" })).not.toContain("report-notes-listed");
  });
});
