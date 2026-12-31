import { createSSRApp, h, type Component } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { renderToString } from "vue/server-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { NextStepStatus, SessionDetail, WorkSessionRecord } from "../../../packages/core/src/index.js";
import SessionPanelFacts from "../../../apps/web/src/components/domain/SessionPanelFacts.vue";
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

function withNextSteps(nextSteps: string[], statuses: NextStepStatus["status"][]): SessionDetail {
  return detail(
    { workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps } },
    statuses.map((status) => ({ status })),
  );
}

/** The execution status above the list reads "Completed" too, so the labels are counted by their own element. */
const statusLabels = (html: string): number => html.split('class="next-step-status"').length - 1;

async function render(value: SessionDetail, narrow = false, part: Component = SessionPanelSummary): Promise<string> {
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: narrow, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/", component: { render: () => null } }],
  });
  await router.push("/?session=session-0001&view=list");
  return renderToString(createSSRApp({ render: () => h(part, { detail: value }) }).use(router));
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
      withNextSteps(["Done step", "Dropped step", "Old step"], ["completed", "not_needed", "unknown"]),
    );

    for (const text of [
      "Done step",
      t("common.completedStatus"),
      "Dropped step",
      t("common.noLongerNeeded"),
      "Old step",
      t("session.nextStepStatusUnknown"),
    ]) {
      expect(html).toContain(text);
    }
    expect(statusLabels(html)).toBe(3);
    expect(html).not.toContain(t("common.pending"));
  });

  it("links the later Session that closed a step, in the same panel, with what its checks say", async () => {
    const value = withNextSteps(["Done step"], ["completed"]);
    value.nextStepStatuses = [
      {
        status: "completed",
        closedBy: "later_session",
        closedBySession: { id: "session-0002", title: "Finish it", completedAt: COMPLETED_AT, verification: "failed" },
      },
    ];
    const html = await render(value);

    expect(html).toContain('href="/?session=session-0002&amp;view=list"');
    expect(html).toContain(t("outstanding.closedBySession", { title: "Finish it" }));
    expect(html).toContain(t("outstanding.closerFailed"));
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

describe("SessionPanelFacts duration", () => {
  const label = (): string => t("session.duration");

  it.each([
    ["wide", false],
    ["narrow", true],
  ])("has no duration label in the %s panel when the start is after the completion", async (_name, narrow) => {
    const html = await render(detail({ startedAt: "2026-03-06T09:30:00.000Z" }), narrow, SessionPanelFacts);

    expect(html).not.toContain(label());
  });

  it.each([
    ["wide", false],
    ["narrow", true],
  ])("labels a duration it can work out in the %s panel", async (_name, narrow) => {
    const html = await render(detail({ startedAt: "2026-03-04T08:30:00.000Z" }), narrow, SessionPanelFacts);

    expect(html).toContain(label());
  });
});
