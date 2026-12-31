import { createSSRApp, h, reactive, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageRecord, ProjectRecord } from "@work-intelligence/core";
import KnowledgePages from "../../../apps/web/src/components/domain/KnowledgePages.vue";
import { projectDisplayNames } from "../../../apps/web/src/utils/project-names.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const pages = ref<KnowledgePageRecord[]>([]);
const pagesLoaded = ref(true);

/** The list the projects store would hold: every project handed to the page under test. */
let registered: ProjectRecord[] = [];
vi.mock("../../../apps/web/src/stores/projects", () => ({
  useProjectsStore: () => ({
    displayName: (id: string, name: string) => projectDisplayNames(registered).get(id) ?? name,
  }),
}));
vi.mock("../../../apps/web/src/stores/knowledge-pages", () => ({
  useKnowledgePagesStore: () =>
    reactive({
      pages,
      pagesLoading: false,
      pagesLoaded,
      pagesError: "",
      openPageId: ref(null),
      openPage: ref(null),
      sectionTarget: ref(null),
      showPage: vi.fn(),
      closePage: vi.fn(),
      previewPage: vi.fn(),
      requestUpdate: vi.fn(),
    }),
}));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
// The column layout measures the screen; a plain wrapper renders the list on the server.
vi.mock("../../../apps/web/src/components/layout/Workbench.vue", async () => {
  const { defineComponent, h: render } = await import("vue");
  return {
    default: defineComponent({
      setup:
        (_, { slots }) =>
        () =>
          render("div", [slots.head?.(), slots.default?.()]),
    }),
  };
});
vi.mock("../../../apps/web/src/components/domain/KnowledgePageEditorDialog.vue", () => ({
  default: { render: () => null },
}));
vi.mock("../../../apps/web/src/components/domain/KnowledgePageReader.vue", () => ({ default: { render: () => null } }));
vi.mock("../../../apps/web/src/components/domain/KnowledgePageRequestDialog.vue", () => ({
  default: { render: () => null },
}));

const project = {
  id: "project-1",
  name: "Orchard",
  rootPath: "/work/orchard",
  createdAt: "2030-01-02",
} as ProjectRecord;

function page(slug: string, updateRequestedAt?: string, projectId = "project-1"): KnowledgePageRecord {
  return {
    id: `page-${projectId}-${slug}`,
    projectId,
    slug,
    title: `Page ${slug}`,
    question: `What is ${slug}?`,
    status: "fresh",
    version: 1,
    newSessionCount: 0,
    sections: [],
    ...(updateRequestedAt ? { updateRequestedAt } : {}),
  } as unknown as KnowledgePageRecord;
}

function render(projects = [project], projectId = "project-1"): Promise<string> {
  registered = projects;
  return renderToString(createSSRApp({ render: () => h(KnowledgePages, { projects, projectId }) }));
}

function headings(html: string): string[] {
  return [...html.matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((match) => match[1]!);
}

function customButton(html: string): string {
  return html.match(new RegExp(`<button[^>]*>(?:(?!</button>).)*${t("knowledge.newPageRow")}`))?.[0] ?? "";
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

beforeEach(() => {
  pages.value = [];
  pagesLoaded.value = true;
});

describe("the title of the Knowledge page list", () => {
  it("counts every row listed, the pages not created yet included", async () => {
    pages.value = [page("architecture"), page("one-of-its-own")];
    const html = await render();

    const rows = html.match(/data-testid="knowledge-page-row"/g)!.length;
    expect(rows).toBeGreaterThan(2);
    expect(html).toContain(t("knowledge.listTotal", { total: rows }));
  });

  it("gives no number before the list is known", async () => {
    pagesLoaded.value = false;

    expect(await render()).not.toMatch(/knowledge-list-title__count/);
  });
});

describe("the default pages in English", () => {
  const saved = (title: string): KnowledgePageRecord => ({ ...page("pitfalls"), title, question: "在哪裡？" });

  it("are called what the interface calls them, written or not, and one somebody renamed by its own name", async () => {
    pages.value = [saved("常見陷阱")];
    const html = await render();
    for (const name of ["Architecture and conventions", "Work in progress and open items", "Common gotchas"])
      expect(html).toContain(name);
    expect(html).not.toContain("架構與慣例");
    expect(html).not.toContain("常見陷阱");
    expect(pages.value[0]!.title).toBe("常見陷阱");

    pages.value = [saved("果園的陷阱")];
    expect(await render()).toContain("果園的陷阱");
  });
});

describe("KnowledgePages handoff", () => {
  it("shows the command and the waiting count once an update was requested", async () => {
    pages.value = [page("architecture", "2030-01-01T00:00:00.000Z"), page("testing")];

    const html = await render();

    expect(html).toContain('data-testid="knowledge-pages-handoff"');
    expect(html).toContain(t("knowledge.pagesCommand"));
    expect(html).toContain(t("knowledge.knowledgePagesAreWaitingFor", { waitingCount: 1 }));
  });

  it("shows no handoff block while nothing is requested", async () => {
    pages.value = [page("architecture")];

    expect(await render()).not.toContain("knowledge-pages-handoff");
  });

  it("says on its row that a page's update was requested", async () => {
    pages.value = [page("architecture", "2030-01-01T00:00:00.000Z"), page("testing")];

    const html = await render();

    expect(html.split(t("knowledge.updateRequested")).length).toBeGreaterThan(1);
    expect(html).toContain(t("knowledge.version", { version: 1 }));
  });

  it("keeps the custom page button clickable without a project filter", async () => {
    const other = { ...project, id: "project-2", name: "Harbor" } as ProjectRecord;

    expect(customButton(await render([project], ""))).not.toContain("disabled");
    expect(customButton(await render([project, other], ""))).not.toContain("disabled");
  });

  it("disables the custom page button only when no project is tracked", async () => {
    const button = customButton(await render([], ""));

    expect(button).toContain("disabled");
    expect(button).toContain(`title="${t("projects.noTrackedProjects")}"`);
  });

  it("groups pages under one heading per project, in the order the projects were added", async () => {
    const other = { ...project, id: "project-2", name: "Harbor", createdAt: "2030-01-01" } as ProjectRecord;
    pages.value = [page("testing", undefined, "project-1"), page("testing", undefined, "project-2")];

    const html = await render([project, other], "");

    expect(headings(html)).toEqual(["Harbor", "Orchard"]);
    expect(html.match(/data-testid="knowledge-page-row"/g)).toHaveLength(2);
  });

  it("tells projects with the same name apart by their folder", async () => {
    const other = { ...project, id: "project-2", rootPath: "/other/orchard", createdAt: "2030-01-01" } as ProjectRecord;
    pages.value = [page("testing", undefined, "project-1"), page("testing", undefined, "project-2")];

    expect(headings(await render([project, other], ""))).toEqual(["Orchard · other/orchard", "Orchard · work/orchard"]);
  });

  it("lists the default pages a filtered project does not have yet, as rows that can be chosen", async () => {
    pages.value = [page("testing")];

    const html = await render();

    expect(html.match(/data-testid="knowledge-page-row"/g)).toHaveLength(4);
    expect(html.match(/class="ui-box-row__link"/g)).toHaveLength(4);
    expect(html).toContain(t("common.notCreatedYet"));
  });
});
