import { createSSRApp, h, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import HotspotSessionsPanel from "../../../apps/web/src/components/domain/HotspotSessionsPanel.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const sessions = ref<Array<Record<string, string>>>([]);
const pending = ref<string>();
const hasMore = ref(false);

// The side panel shell traps focus through `document`; a plain wrapper renders its slots on the server.
vi.mock("../../../apps/web/src/components/ui/UiSidePanel.vue", async () => {
  const { defineComponent, h: render } = await import("vue");
  return {
    default: defineComponent({
      setup:
        (_, { slots }) =>
        () =>
          render("div", [slots.header?.(), slots.default?.()]),
    }),
  };
});
vi.mock("../../../apps/web/src/stores/hotspot-sessions", () => ({
  useHotspotSessionsStore: () => ({
    target: ref({ projectName: "Orchard", path: "src/a.ts", sessionCount: 8, from: "2030-04-02" }),
    sessions,
    pending,
    loading: ref(false),
    error: ref(""),
    hasMore,
    checkedNothing: ref(false),
    loadingMore: ref(false),
    pageError: ref(""),
    close: vi.fn(),
    reload: vi.fn(),
    loadMore: vi.fn(),
  }),
}));
vi.mock("pinia", async (original) => ({
  ...(await original<typeof import("pinia")>()),
  storeToRefs: (store: object) => store,
}));

const render = () => renderToString(createSSRApp({ render: () => h(HotspotSessionsPanel) }));

beforeAll(async () => {
  await loadCatalog(locale.value);
});

beforeEach(() => {
  sessions.value = [];
  pending.value = undefined;
  hasMore.value = false;
});

describe("the hotspot Sessions panel", () => {
  it("names the file, project, period and the row's total, and lists the Sessions with the next page", async () => {
    sessions.value = [
      { id: "a", title: "Trim the hedges", completedAt: "2030-06-01T00:00:00.000Z", verificationStatus: "passed" },
    ];
    hasMore.value = true;
    const html = await render();
    for (const text of ["src/a.ts", "Orchard", "Trim the hedges", t("graph.loadMoreWorkRecords")])
      expect(html).toContain(text);
    expect(html).toContain(t("graph.completedSince", { from: "2030-04-02" }));
    expect(html).toContain(t("graph.sessions", { sessionCount: 8 }));
  });

  it("says the index is being built, and not that there is nothing", async () => {
    pending.value = "rebuilding";
    const html = await render();
    expect(html).toContain(t("common.indexRebuilding"));
    expect(html).not.toContain(t("graph.noHotspotWorkRecords"));
  });
});
