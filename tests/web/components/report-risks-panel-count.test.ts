import { createPinia, setActivePinia } from "pinia";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeEach, describe, expect, it } from "vitest";
import type { ReportInsight, WorkReport, WorkSessionRecord } from "../../../packages/core/src/index.js";
import ReportRisksPanel from "../../../apps/web/src/components/domain/ReportRisksPanel.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const listed = {
  id: "s1",
  title: "Fictional work",
  changedFiles: ["a.ts"],
  verification: { status: "failed" },
} as WorkSessionRecord;

function render(risk: Partial<ReportInsight>, sessions = [listed]): Promise<string> {
  const report = {
    risks: [{ kind: "risk", label: "Risk label", detail: "Risk detail", sourceSessionIds: [], ...risk }],
    sessions,
    decisions: [],
    agentAutonomousDecisions: { total: 0, pending: 0, pendingItems: [] },
  } as unknown as WorkReport;
  const pinia = createPinia();
  setActivePinia(pinia);
  return renderToString(createSSRApp({ render: () => h(ReportRisksPanel as object, { report }) }).use(pinia));
}

/** The reminders of the panel, without the lists above them. */
const reminders = (html: string) => html.split('data-testid="report-record-gaps"')[1] ?? "";

describe("report risks panel source count", () => {
  beforeEach(() => loadCatalog(locale.value));

  it("shows the whole period's count, not how many of its Sessions are listed", async () => {
    const risk = { sourceSessionIds: ["s1"], sourceSessionCount: 201 };
    const failed = reminders(await render({ ...risk, kind: "verification" }));
    expect(failed).toContain(t("reports.reminderFailed", { count: 201 }));
    const noFiles = reminders(await render({ ...risk, kind: "metadata" }));
    expect(noFiles).toContain(t("reports.reminderNoFiles", { count: 201 }));
  });

  it("leaves out a verification risk whose Sessions are all in the list above", async () => {
    const html = await render({ kind: "verification", sourceSessionIds: ["s1"], sourceSessionCount: 1 });
    expect(html).toContain("Fictional work");
    expect(reminders(html)).toBe("");
  });

  it("says a risk none of whose Sessions is listed in the server's words, with nothing to open", async () => {
    const html = reminders(await render({ kind: "verification", sourceSessionIds: [], sourceSessionCount: 3 }));
    expect(html).toContain("Risk label");
    expect(html).toContain("Risk detail");
    expect(html).not.toContain("<button");
  });

  it("takes a hotspot's failed count from the server unless every Session of it is named", async () => {
    const hotspot = { kind: "hotspot" as const, label: "Hotspot: a.ts", sourceSessionIds: ["s1"] };
    const part = reminders(await render({ ...hotspot, sourceSessionCount: 40 }));
    expect(part).toContain(t("reports.reminderHotspot", { path: "a.ts" }));
    expect(part).toContain("Risk detail");
    const all = reminders(await render({ ...hotspot, sourceSessionCount: 1 }));
    expect(all).toContain(t("reports.reminderHotspotFailed", { count: 1, failed: 1 }));
  });
});
