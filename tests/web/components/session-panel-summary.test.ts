import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { NextStepStatus, SessionDetail, WorkSessionRecord } from "../../../packages/core/src/index.js";
import SessionPanelSummary from "../../../apps/web/src/components/domain/SessionPanelSummary.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const COMPLETED_AT = "2026-03-04T09:30:00.000Z";

function detail(session: Partial<WorkSessionRecord>, nextStepStatuses?: NextStepStatus[]): SessionDetail {
  return {
    session: {
      id: "session-0001",
      title: "Add the sample widget",
      summary: "Built the sample widget.",
      completedAt: COMPLETED_AT,
      updatedAt: COMPLETED_AT,
      changedFiles: [],
      ...session,
    } as WorkSessionRecord,
    project: { name: "Sample Project" },
    nextStepStatuses,
  } as SessionDetail;
}

function withNextSteps(nextSteps: string[], statuses: NextStepStatus[]): SessionDetail {
  return detail({ workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps } }, statuses);
}

/** The execution status above the list reads "Completed" too, so the labels are counted by their own element. */
const statusLabels = (html: string): number => html.split('class="next-step-status"').length - 1;

async function render(value: SessionDetail, narrow = false): Promise<string> {
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: narrow, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  return renderToString(createSSRApp({ render: () => h(SessionPanelSummary, { detail: value }) }));
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("SessionPanelSummary next steps", () => {
  it("writes each item's status in words beside the original text", async () => {
    const html = await render(
      withNextSteps(["Done step", "Replaced step", "Old step"], ["completed", "superseded", "unknown"]),
    );

    for (const text of [
      "Done step",
      t("common.completedStatus"),
      "Replaced step",
      t("common.noLongerNeeded"),
      t("outstanding.closedByLaterSession"),
      "Old step",
      t("session.nextStepStatusUnknown"),
    ]) {
      expect(html).toContain(text);
    }
    expect(statusLabels(html)).toBe(3);
    expect(html).not.toContain(t("common.pending"));
  });

  it("writes the status in a list long enough to be windowed", async () => {
    const steps = Array.from({ length: 6 }, (_, index) => `Step ${index + 1}`);
    const html = await render(
      withNextSteps(
        steps,
        steps.map(() => "completed"),
      ),
    );

    expect(html).toContain("Step 1");
    expect(statusLabels(html)).toBeGreaterThan(0);
  });
});
