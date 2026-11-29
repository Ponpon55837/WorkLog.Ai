import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vitest";
import type { SessionDetail, WorkSessionRecord } from "../../../packages/core/src/index.js";
import SessionPanelSummary from "../../../apps/web/src/components/domain/SessionPanelSummary.vue";
import SessionRow from "../../../apps/web/src/components/domain/SessionRow.vue";
import VerificationBreakdown from "../../../apps/web/src/components/domain/VerificationBreakdown.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const session = {
  id: "s1",
  projectId: "p1",
  projectName: "Orchard",
  title: "Fix the parser",
  summary: "Handled empty input.",
  completedAt: "2026-11-01T10:00:00Z",
  updatedAt: "2026-11-01T10:00:00Z",
  changedFiles: [],
  workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
} as unknown as WorkSessionRecord;

function render(component: object, props: Record<string, unknown>): Promise<string> {
  return renderToString(createSSRApp({ render: () => h(component, props) }));
}

const partial = { ...session, verification: { status: "passed", gaps: ["實機未測 <b>x</b>", "Safari 未測"] } };

describe("partial verification in Session components", () => {
  it("shows 部分驗證 instead of 通過 on the row for passed with gaps", async () => {
    await loadCatalog(locale.value);
    const html = await render(SessionRow, { session: partial });

    expect(html).toContain(t("common.partiallyVerified"));
    expect(html).not.toContain(`>${t("common.passed")}<`);
  });

  it("keeps 通過 on the row for passed with no gaps", async () => {
    await loadCatalog(locale.value);
    for (const verification of [{ status: "passed" }, { status: "passed", gaps: [] }]) {
      const html = await render(SessionRow, { session: { ...session, verification } });
      expect(html).toContain(t("common.passed"));
      expect(html).not.toContain(t("common.partiallyVerified"));
    }
  });

  it("lists every gap, escaped, with the coverage note in the Session panel", async () => {
    await loadCatalog(locale.value);
    const html = await render(SessionPanelSummary, {
      detail: { session: partial, project: { name: "Orchard" } } as unknown as SessionDetail,
    });

    expect(html).toContain(t("common.partiallyVerified"));
    expect(html).toContain(t("session.verificationGaps"));
    expect(html).toContain("實機未測 &lt;b&gt;x&lt;/b&gt;");
    expect(html).toContain("Safari 未測");
    expect(html).toContain(t("session.partiallyVerifiedNote"));
  });

  it("shows no gap block or note without gaps", async () => {
    await loadCatalog(locale.value);
    const html = await render(SessionPanelSummary, {
      detail: {
        session: { ...session, verification: { status: "passed", gaps: [] } },
        project: { name: "Orchard" },
      } as unknown as SessionDetail,
    });

    expect(html).not.toContain("verification-gaps");
    expect(html).not.toContain(t("session.partiallyVerifiedNote"));
  });

  it("adds the partially verified count to the breakdown footer only when it is above zero", async () => {
    await loadCatalog(locale.value);
    const counts = { passed: 3, failed: 0, inProgress: 0, notRun: 0, notSupplied: 0 };
    const withGaps = await render(VerificationBreakdown, { counts: { ...counts, passedWithGaps: 2 } });
    expect(withGaps).toContain(t("reports.partiallyVerifiedCount", { count: 2 }));
    const without = await render(VerificationBreakdown, { counts: { ...counts, passedWithGaps: 0 } });
    expect(without).not.toContain(t("reports.partiallyVerifiedCount", { count: 0 }));
    expect(without).toContain(t("session.noFailuresOrGaps"));
    expect(withGaps).toMatch(new RegExp(`aria-label="[^"]*${t("common.partiallyVerified")} 2`));
  });
});
