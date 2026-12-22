import { createSSRApp, h, reactive, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia } from "pinia";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { EvidenceRecord, SessionDetail } from "@work-intelligence/core";
import SessionPanelActivity from "../../../apps/web/src/components/domain/SessionPanelActivity.vue";
import type { EvidenceFocus } from "../../../apps/web/src/stores/sessions.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const evidenceFocus = ref<EvidenceFocus | null>(null);

// Related work reads its own store; an empty stand-in keeps this render to the Evidence section.
vi.mock("../../../apps/web/src/components/domain/RelatedWorkBox.vue", async () => {
  const { defineComponent, h: render } = await import("vue");
  return { default: defineComponent({ setup: () => () => render("div") }) };
});
vi.mock("vue-router", () => ({ useRoute: () => ({ query: {} }) }));
vi.mock("../../../apps/web/src/router", () => ({ router: { replace: () => undefined } }));
vi.mock("../../../apps/web/src/stores/sessions", () => ({
  useSessionsStore: () =>
    reactive({
      evidenceFocus,
      selectedLinks: ref([]),
      linksHaveMore: ref(false),
      linksCheckedNothing: ref(false),
      linksLoading: ref(false),
      linksError: ref(""),
    }),
}));

function evidence(id: string, summary: string, extra: Partial<EvidenceRecord> = {}): EvidenceRecord {
  // The same kind and reference on both: the selected one is told apart by its id alone.
  return {
    id,
    sessionId: "session-1",
    projectId: "project-1",
    kind: "test",
    reference: "artifacts/boundary.txt",
    summary,
    capturedAt: "2031-03-01T00:00:00.000Z",
    ...extra,
  };
}

function detail(items: EvidenceRecord[]): SessionDetail {
  return {
    session: {
      id: "session-1",
      title: "Boundary",
      changedFiles: [],
      changedFileChanges: [],
      completedAt: "2031-03-01T00:00:00.000Z",
    },
    project: { id: "project-1", name: "Orchard", status: "tracked" },
    events: [],
    rawSnapshots: [],
    evidence: items,
    knowledge: [],
    decisions: [],
    voidHistory: [],
    verificationHistory: [],
    links: { items: [] },
    diagrams: [],
  } as unknown as SessionDetail;
}

function render(items: EvidenceRecord[], evidenceId: string | null): Promise<string> {
  evidenceFocus.value = evidenceId ? { evidenceId, request: 1 } : null;
  const app = createSSRApp({ render: () => h(SessionPanelActivity, { detail: detail(items) }) });
  app.use(createPinia());
  return renderToString(app);
}

function evidenceSection(html: string): string {
  const start = html.lastIndexOf("<details", html.indexOf('data-testid="session-evidence"'));
  return html.slice(start, html.indexOf("</details>", start));
}

function selectedSummaries(html: string): string[] {
  return [
    ...html.matchAll(/<div[^>]*aria-current="true"[^>]*data-testid="session-evidence"[^>]*>([\s\S]*?)<code/g),
  ].map((match) => [...match[1]!.matchAll(/<p[^>]*>([^<]*)<\/p>/g)].at(-1)?.[1] ?? "");
}

const before = evidence("evidence-before", "Before the fix.");
const after = evidence("evidence-after", "After the fix.");

beforeAll(async () => {
  await loadCatalog(locale.value);
});

describe("a Session opened at the attachment a report selected", () => {
  it("opens the Evidence section and marks the one selected, from either direction", async () => {
    for (const [selected, summary] of [
      [before, "Before the fix."],
      [after, "After the fix."],
    ] as const) {
      const html = await render([before, after], selected.id);
      expect(evidenceSection(html)).toMatch(/^<details[^>]*\sopen/);
      expect(selectedSummaries(html)).toEqual([summary]);
    }
  });

  it("keeps the Evidence section closed and marks nothing when nothing was selected", async () => {
    const html = await render([before, after], null);
    expect(evidenceSection(html)).not.toMatch(/^<details[^>]*\sopen/);
    expect(selectedSummaries(html)).toEqual([]);
    expect(html).not.toContain('data-testid="session-evidence-missing"');
  });

  it("says a voided attachment is voided, with its reason, and still points at it", async () => {
    const voided = evidence("evidence-after", "After the fix.", {
      voided: { reason: "Wrong build.", at: "2031-03-02T00:00:00.000Z" },
    });
    const html = await render([before, voided], voided.id);
    expect(html).toContain('data-testid="session-evidence-voided"');
    expect(html).toContain(t("session.selectedEvidenceVoided", { reason: "Wrong build." }));
    expect(selectedSummaries(html)).toEqual(["After the fix."]);
  });

  it("says an attachment the Session no longer holds was removed or cannot be read, and keeps the Session", async () => {
    for (const items of [[before], []]) {
      const html = await render(items, "evidence-after");
      expect(html).toContain('data-testid="session-evidence-missing"');
      expect(html).toContain(t("session.selectedEvidenceMissing"));
      expect(selectedSummaries(html)).toEqual([]);
    }
  });
});

describe("SessionPanelActivity Git section", () => {
  beforeAll(() => loadCatalog(locale.value));

  async function gitSection(git: Partial<Record<string, string>>): Promise<string> {
    const withGit = detail([]);
    Object.assign(withGit.session, git);
    const app = createSSRApp({ render: () => h(SessionPanelActivity, { detail: withGit }) });
    app.use(createPinia());
    const html = await renderToString(app);
    const start = html.indexOf('data-testid="session-git-source"');
    return start < 0 ? "" : html.slice(start);
  }

  it.each([
    { git: { gitBranch: "feat/a" }, key: "session.gitNotObserved" as const },
    { git: { gitBranch: "feat/a", checkout: "main" }, key: "session.gitObservedMain" as const },
    { git: { checkout: "main" }, key: "session.gitObservedMain" as const },
  ])("states the source of $git", async ({ git, key }) => {
    expect(await gitSection(git)).toContain(t(key));
  });

  it("names the linked worktree", async () => {
    expect(await gitSection({ checkout: "linked:feature-x" })).toContain(
      t("session.gitObservedLinked", { name: "feature-x" }),
    );
  });

  it("is absent when nothing was recorded", async () => {
    expect(await gitSection({})).toBe("");
  });
});
