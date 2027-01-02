import { createSSRApp, h, reactive, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { KnowledgePageRecord, KnowledgePageVersionRecord } from "@work-intelligence/core";
import KnowledgePageReader from "../../../apps/web/src/components/domain/KnowledgePageReader.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const openPage = ref<KnowledgePageRecord | null>(null);
const shownVersionId = ref<string | null>(null);
const shownVersion = ref<KnowledgePageVersionRecord | undefined>();
const shownVersionUnavailable = ref(false);
const versionsLoading = ref(false);

// The menu teleports its entries only while open; the stub lists them.
vi.mock("../../../apps/web/src/components/ui/UiActionMenu.vue", async () => {
  const { defineComponent, h: render } = await import("vue");
  return {
    default: defineComponent({
      props: { items: { type: Array, required: true } },
      setup: (props) => () =>
        render(
          "ul",
          (props.items as { label: string; disabled?: boolean }[]).map((item) =>
            render("li", { "data-disabled": String(Boolean(item.disabled)) }, item.label),
          ),
        ),
    }),
  };
});
vi.mock("../../../apps/web/src/stores/knowledge-pages", () => ({
  useKnowledgePagesStore: () =>
    reactive({
      openPage,
      sectionTarget: ref(null),
      versions: ref([]),
      currentVersionId: ref(undefined),
      versionsLoading,
      versionsError: ref(""),
      sources: ref([]),
      shownVersionId,
      shownVersion,
      shownVersionLoading: ref(false),
      shownVersionUnavailable,
      previousVersionId: ref(undefined),
      previousVersion: ref(undefined),
      previousVersionLoading: ref(false),
      comparing: ref(false),
      hasOlderVersions: ref(false),
      olderVersionsLoading: ref(false),
      olderVersionsError: ref(""),
      deleteOpenPage: vi.fn(),
    }),
}));
// The version list reads more of the store; these tests are about the page itself.
vi.mock("../../../apps/web/src/components/domain/KnowledgePageHistory.vue", () => ({
  default: { render: () => null },
}));
vi.mock("../../../apps/web/src/stores/sessions", () => ({ useSessionsStore: () => ({}) }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: () => undefined }) }));

const listed = { recordId: "page-1", position: 1, total: 1, hasPrevious: false, hasNext: false };

function pageWithSlug(slug: string, sections?: KnowledgePageRecord["sections"]): KnowledgePageRecord {
  return {
    id: `page-${slug}`,
    projectId: "project-1",
    slug,
    title: slug,
    question: "What is moored where?",
    sections: sections ?? [{ heading: "Moorings", content: "資料不足", sourceSessionIds: [] }],
    version: 1,
    status: "fresh",
    newSessionCount: 0,
    needsReview: false,
    createdAt: "2030-01-01T00:00:00.000Z",
    updatedAt: "2030-01-01T00:00:00.000Z",
  } as unknown as KnowledgePageRecord;
}

async function renderReader(slug: string, sections?: KnowledgePageRecord["sections"]): Promise<string> {
  openPage.value = pageWithSlug(slug, sections);
  shownVersionId.value = null;
  shownVersion.value = undefined;
  shownVersionUnavailable.value = false;
  return renderToString(createSSRApp({ render: () => h(KnowledgePageReader, { projects: [], ...listed }) }));
}

beforeAll(async () => {
  await loadCatalog("zh-TW");
  locale.value = "zh-TW";
});

describe("KnowledgePageReader's title", () => {
  it.each([
    ["zh-TW", "常見陷阱", "常見陷阱"],
    ["en-US", "常見陷阱", "Common gotchas"],
    ["en-US", "果園的陷阱", "果園的陷阱"],
  ] as const)("in %s reads %s as %s", async (language, stored, shown) => {
    await loadCatalog(language);
    locale.value = language;
    try {
      openPage.value = { ...pageWithSlug("pitfalls"), title: stored };
      const html = await renderToString(
        createSSRApp({ render: () => h(KnowledgePageReader, { projects: [], ...listed }) }),
      );
      expect(html.match(/<h2[^>]*>([^<]*)<\/h2>/)?.[1]).toBe(shown);
    } finally {
      locale.value = "zh-TW";
    }
  });
});

describe("KnowledgePageReader sources to check", () => {
  it.each([
    ["zh-TW", "來源無法存取"],
    ["en-US", "Source not accessible"],
  ] as const)("names a source that is gone in %s, and any other by its own title", async (language, gone) => {
    await loadCatalog(language);
    locale.value = language;
    try {
      openPage.value = {
        ...pageWithSlug("architecture", [
          { heading: "Moorings", content: "Two lines.", sourceSessionIds: ["gone", "changed"] },
        ]),
        reviewSections: [
          {
            heading: "Moorings",
            sources: [
              { sourceSessionId: "gone", title: "來源無法存取", reasons: ["source_missing"] },
              { sourceSessionId: "changed", title: "繫泊檢查", reasons: ["source_updated_after_save"] },
            ],
          },
        ],
      };
      const html = await renderToString(
        createSSRApp({ render: () => h(KnowledgePageReader, { projects: [], ...listed }) }),
      );
      expect(html).toContain(gone);
      expect(html).toContain("繫泊檢查");
      if (language === "en-US") expect(html).not.toContain("來源無法存取");
    } finally {
      locale.value = "zh-TW";
    }
  });
});

describe("KnowledgePageReader actions", () => {
  it("offers deletion on a custom page", async () => {
    expect(await renderReader("harbour-moorings")).toContain(t("knowledge.deleteKnowledgePage"));
  });

  it("keeps deletion available while the version list loads: the confirmation counts the versions itself", async () => {
    versionsLoading.value = true;
    try {
      const html = await renderReader("harbour-moorings");
      expect(html).toContain(`<li data-disabled="false">${t("knowledge.deleteKnowledgePage")}</li>`);
    } finally {
      versionsLoading.value = false;
    }
  });

  it("turns a requested page's button into a disabled Requested state with its reason", async () => {
    openPage.value = { ...pageWithSlug("architecture"), updateRequestedAt: "2030-01-01T00:00:00.000Z" };
    const html = await renderToString(
      createSSRApp({ render: () => h(KnowledgePageReader, { projects: [], ...listed }) }),
    );
    const requested = html.match(
      new RegExp(`<button[^>]*disabled[^>]*>(?:(?!</button>).)*${t("knowledge.pageRequested")}`),
    );

    expect(requested?.[0]).toContain(`title="${t("knowledge.pageRequestedReason")}"`);
    expect(html).not.toContain(t("knowledge.askAgentToUpdate"));
  });

  it.each(["architecture", "in-progress", "pitfalls"])("never offers deletion on the default %s page", async (slug) => {
    const html = await renderReader(slug);
    expect(html).toContain(t("knowledge.askAgentToUpdate"));
    expect(html).not.toContain(t("knowledge.deleteKnowledgePage"));
  });
});

describe("KnowledgePageReader reading", () => {
  it("splits line breaks into paragraphs and lists as plain text", async () => {
    const html = await renderReader("harbour-moorings", [
      {
        heading: "Moorings",
        content: "First line\n\nSecond <b>line</b>\n- one\n- two\n1. alpha\n2. beta",
        sourceSessionIds: [],
      },
    ]);

    const text = html.slice(html.indexOf("page-reader__text"), html.indexOf("page-reader__history"));
    expect(text.match(/<p[ >]/g)).toHaveLength(2);
    expect(text.match(/<ul[ >]/g)).toHaveLength(1);
    expect(text.match(/<ol[ >]/g)).toHaveLength(1);
    expect(html).toContain("Second &lt;b&gt;line&lt;/b&gt;");
  });

  it("lists sources under a count heading and previews only the first three", async () => {
    const ids = ["s1", "s2", "s3", "s4", "s5"];
    const html = await renderReader("harbour-moorings", [
      { heading: "Moorings", content: "Text", sourceSessionIds: ids },
    ]);

    expect(html).toContain(t("knowledge.sourcesCount", { count: 5 }));
    expect(html).toContain(t("knowledge.showAllSources", { count: 5 }));
    expect(html.match(/Session s\d/g)).toHaveLength(3);
  });

  it("offers no sources block for a section without sources", async () => {
    expect(await renderReader("harbour-moorings")).not.toContain(t("knowledge.sourcesCount", { count: 0 }));
  });
});

describe("KnowledgePageReader older versions", () => {
  it("shows an older version's own text, not the current page's", async () => {
    openPage.value = pageWithSlug("harbour-moorings", [
      { heading: "Moorings", content: "Current text", sourceSessionIds: [] },
    ]);
    shownVersionId.value = "v1";
    shownVersion.value = {
      id: "v1",
      pageId: "page-harbour-moorings",
      version: 1,
      title: "Old title",
      question: "Old question",
      sections: [{ heading: "Moorings", content: "Version one text", sourceSessionIds: [] }],
      author: "agent",
      createdAt: "2030-01-01T00:00:00.000Z",
    };
    shownVersionUnavailable.value = false;
    const html = await renderToString(
      createSSRApp({ render: () => h(KnowledgePageReader, { projects: [], ...listed }) }),
    );
    expect(html).toContain("Version one text");
    expect(html).not.toContain("Current text");
    expect(html).toContain(t("knowledge.viewingVersion", { shownVersion: 1 }));
  });

  it("says an unreadable version is unavailable and does not fall back to the current text", async () => {
    openPage.value = pageWithSlug("harbour-moorings", [
      { heading: "Moorings", content: "Current text", sourceSessionIds: [] },
    ]);
    shownVersionId.value = "v9";
    shownVersion.value = undefined;
    shownVersionUnavailable.value = true;
    const html = await renderToString(
      createSSRApp({ render: () => h(KnowledgePageReader, { projects: [], ...listed }) }),
    );
    expect(html).toContain(t("knowledge.versionUnavailable"));
    expect(html).toContain(t("knowledge.backToCurrentVersion"));
    expect(html).not.toContain("Current text");
  });
});
