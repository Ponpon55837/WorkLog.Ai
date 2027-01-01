import { createSSRApp, h, reactive, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeCandidateBacklog, KnowledgeCandidateRequest, ProjectRecord } from "@work-intelligence/core";
import KnowledgeCandidateRequests from "../../../apps/web/src/components/domain/KnowledgeCandidateRequests.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const openCandidateRequests = ref<KnowledgeCandidateRequest[]>([]);
const elsewhereCandidateRequests = ref<KnowledgeCandidateRequest[]>([]);
const candidateBacklog = ref<KnowledgeCandidateBacklog[]>([]);
const candidatesLoaded = ref(true);
const candidateRequesting = ref(false);

vi.mock("../../../apps/web/src/stores/projects", () => ({
  useProjectsStore: () => ({ displayName: (_id: string, name: string) => name }),
}));
vi.mock("../../../apps/web/src/stores/knowledge", () => ({
  useKnowledgeStore: () => reactive({ candidatesLoaded, candidateBacklog }),
}));
vi.mock("../../../apps/web/src/composables/useKnowledgeCandidates", () => ({
  useKnowledgeCandidates: () => ({
    openCandidateRequests,
    elsewhereCandidateRequests,
    candidateRequesting,
    requestCandidates: vi.fn(),
    cancelCandidateRequest: vi.fn(),
  }),
}));
vi.mock("../../../apps/web/src/components/ui/UiActionMenu.vue", () => ({
  default: {
    props: ["label", "header", "items"],
    setup(props: { header?: string; items?: unknown[] }) {
      return () =>
        h("div", {
          "data-testid": "organize-menu",
          "data-header": props.header,
          "data-items": JSON.stringify(props.items),
        });
    },
  },
}));

const projects = [
  { id: "orchard", name: "Orchard", rootPath: "/work/orchard" },
  { id: "harbor", name: "Harbor", rootPath: "/work/harbor" },
] as ProjectRecord[];

function openRequest(
  projectId: string,
  status: "pending" | "failed" | "elsewhere",
  sessions: number,
): KnowledgeCandidateRequest {
  return {
    id: `request-${projectId}`,
    projectId,
    projectName: projects.find((project) => project.id === projectId)!.name,
    status,
    requestedAt: "2030-01-01T00:00:00.000Z",
    sourceSessionIds: Array.from({ length: sessions }, (_, index) => `session-${index}`),
    candidateCount: 0,
  };
}

function menuItems(html: string): Array<Record<string, unknown>> {
  const raw = /data-items="([^"]*)"/.exec(html)?.[1] ?? "[]";
  return JSON.parse(raw.replaceAll("&quot;", '"')) as Array<Record<string, unknown>>;
}

async function render(): Promise<string> {
  return renderToString(createSSRApp({ render: () => h(KnowledgeCandidateRequests, { projects }) }));
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

beforeEach(() => {
  openCandidateRequests.value = [];
  elsewhereCandidateRequests.value = [];
  candidateBacklog.value = [];
  candidatesLoaded.value = true;
  candidateRequesting.value = false;
});

describe("KnowledgeCandidateRequests", () => {
  it("shows one row per project with high-value Sessions and an organize button each", async () => {
    candidateBacklog.value = [
      { projectId: "orchard", uncoveredSessions: 40, highValueSessions: 12 },
      { projectId: "harbor", uncoveredSessions: 3, highValueSessions: 1 },
    ];
    const html = await render();
    expect(html).toContain(t("knowledge.candidateBacklogTitle"));
    expect(html).toContain(t("knowledge.candidateBacklogHint"));
    expect(html).toContain(t("knowledge.candidateBacklogExplainer"));
    expect(html.match(/data-testid="knowledge-candidates-backlog-row"/g)).toHaveLength(2);
    expect(html).toContain("Orchard");
    expect(html).toContain(t("knowledge.candidateBacklogCount", { n: 12 }));
    expect(html).toContain(t("knowledge.candidateBacklogCount", { n: 1 }));
    // Icon path data is all digits, so the uncovered count is looked for outside the drawings.
    expect(html.replace(/<svg[\s\S]*?<\/svg>/g, "")).not.toContain("40");
    expect(html).toContain(t("knowledge.organizeProjectLabel", { project: "Harbor" }));
    expect(html).not.toContain(t("unreadable.backlog", { count: 2 }));
    candidateBacklog.value = [
      { projectId: "orchard", uncoveredSessions: 40, highValueSessions: 12, unreadableRequests: 2 },
    ];
    expect(await render()).toContain(t("unreadable.backlog", { count: 2 }));
  });

  it("replaces the button with the waiting count when the project has an open request", async () => {
    candidateBacklog.value = [{ projectId: "orchard", uncoveredSessions: 15, highValueSessions: 5 }];
    openCandidateRequests.value = [openRequest("orchard", "pending", 10)];
    const html = await render();
    expect(html).toContain(t("knowledge.candidateBacklogOpen", { project: "Orchard", length: 10, n: 5 }));
    expect(html).not.toContain(t("knowledge.organizeProjectLabel", { project: "Orchard" }));
    expect(html).toContain(t("knowledge.candidateRequestCommand"));
    expect(html).toContain(t("knowledge.candidateRequestMessage"));
  });

  it("keeps the request notice of a project that has no row", async () => {
    openCandidateRequests.value = [openRequest("harbor", "failed", 4)];
    const html = await render();
    expect(html).toContain("Harbor");
    expect(html).toContain(t("knowledge.candidateRequestWaiting", { project: "Harbor", length: 4 }));
    expect(html).toContain(t("knowledge.interruptedLastTimeCanBe"));
    expect(html).toContain(t("knowledge.candidateRequestCommand"));
    expect(html).toContain(t("knowledge.candidateRequestStopLabel", { project: "Harbor" }));
    expect(html).not.toContain("knowledge-candidates-backlog");
  });

  it("shows nothing when no project has high-value Sessions or while loading", async () => {
    expect(await render()).not.toContain("knowledge-candidates-backlog");
    candidateBacklog.value = [{ projectId: "orchard", uncoveredSessions: 3, highValueSessions: 1 }];
    candidatesLoaded.value = false;
    expect(await render()).not.toContain("knowledge-candidates-backlog");
  });

  it("disables the row buttons while a request is in flight", async () => {
    candidateBacklog.value = [{ projectId: "orchard", uncoveredSessions: 3, highValueSessions: 1 }];
    const label = t("knowledge.organizeProjectLabel", { project: "Orchard" });
    const idle = await render();
    expect(idle).not.toMatch(new RegExp(`disabled[^>]*aria-label="${label}"|aria-label="${label}"[^>]*disabled`));
    candidateRequesting.value = true;
    const busy = await render();
    expect(busy).toMatch(new RegExp(`disabled[^>]*aria-label="${label}"|aria-label="${label}"[^>]*disabled`));
  });

  it("titles the organize menu and shows the Session count of each project that has a backlog", async () => {
    candidateBacklog.value = [
      { projectId: "orchard", uncoveredSessions: 40, highValueSessions: 12 },
      { projectId: "harbor", uncoveredSessions: 3, highValueSessions: 1 },
    ];
    openCandidateRequests.value = [openRequest("harbor", "pending", 1)];

    const html = await render();

    expect(html).toContain(`data-header="${t("knowledge.chooseAProjectToSynthesize")}"`);
    expect(menuItems(html)).toEqual([
      { value: "orchard", label: "Orchard", count: t("knowledge.candidateBacklogCount", { n: 12 }) },
      {
        value: "harbor",
        label: "Harbor",
        count: t("knowledge.candidateBacklogCount", { n: 1 }),
        disabled: true,
        description: t("knowledge.candidateMenuOpen"),
      },
    ]);
  });

  it("keeps a project without a backlog selectable, because a manual request still organizes its other Sessions", async () => {
    candidateBacklog.value = [{ projectId: "orchard", uncoveredSessions: 40, highValueSessions: 12 }];

    expect(menuItems(await render())[1]).toEqual({ value: "harbor", label: "Harbor" });
  });
});

describe("KnowledgeCandidateRequests requests of another computer", () => {
  it("lists them with no command and no stop, and the project can still be organized here", async () => {
    candidateBacklog.value = [{ projectId: "orchard", uncoveredSessions: 40, highValueSessions: 12 }];
    elsewhereCandidateRequests.value = [openRequest("orchard", "elsewhere", 2)];

    const html = await render();

    expect(html).toContain('data-testid="knowledge-candidates-elsewhere"');
    expect(html).toContain(t("status.elsewhere"));
    expect(html).toContain(t("common.requestElsewhereMessage"));
    expect(html).toContain(t("knowledge.candidateRequestElsewhere", { project: "Orchard", length: 2 }));
    expect(html).not.toContain(t("knowledge.candidateRequestCommand"));
    expect(html).not.toContain(t("knowledge.candidateRequestStopLabel", { project: "Orchard" }));
    expect(html).toContain(t("knowledge.organizeProjectLabel", { project: "Orchard" }));
    expect(menuItems(html)[0]).not.toHaveProperty("disabled");
  });
});
