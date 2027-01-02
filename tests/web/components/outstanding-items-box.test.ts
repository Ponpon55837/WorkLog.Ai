import { createPinia } from "pinia";
import { createSSRApp, h } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OutstandingItemStatus, ShownOutstandingItem } from "@work-intelligence/core";
import OutstandingItemsBox from "../../../apps/web/src/components/domain/OutstandingItemsBox.vue";
import type { ListFoot } from "../../../apps/web/src/composables/useGrowingList.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

vi.mock("../../../apps/web/src/stores/outstanding-items", () => ({
  useOutstandingItemsStore: () => ({
    batchUpdateStatusInChunks: vi.fn(),
    listAllPending: vi.fn(),
  }),
}));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../../../apps/web/src/composables/useProjectChip", () => ({ useProjectChip: () => ({ value: undefined }) }));
vi.mock("../../../apps/web/src/components/domain/ProjectFilterSelect.vue", () => ({ default: { render: () => null } }));
vi.mock("../../../apps/web/src/components/domain/OutstandingCleanupPanel.vue", () => ({
  default: { render: () => null },
}));

const foot: ListFoot = { shown: 50, total: 1284, hasMore: true, capped: false, loading: false, failed: false };

function item(
  id: string,
  status: OutstandingItemStatus,
  overrides: Partial<ShownOutstandingItem> = {},
): ShownOutstandingItem {
  return {
    id,
    sourceSessionId: "session-1",
    projectId: "project-1",
    projectName: "Orchard",
    sourceSessionTitle: "Harvest planning",
    sourceSessionCompletedAt: "2030-01-01T00:00:00.000Z",
    position: 0,
    text: `Follow up ${id}`,
    status,
    createdAt: "2030-01-01T00:00:00.000Z",
    updatedAt: "2030-01-01T00:00:00.000Z",
    version: `v-${id}`,
    ...overrides,
  };
}

async function render(
  items: ShownOutstandingItem[],
  status: OutstandingItemStatus = "pending",
  loaded = true,
  loading = false,
  searched = "",
): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/", component: { render: () => null } }],
  });
  await router.push("/");
  const app = createSSRApp({
    render: () =>
      h(OutstandingItemsBox, {
        items,
        listId: "all",
        foot,
        loading,
        loaded,
        settled: loaded,
        error: "",
        projectId: "",
        status,
        from: "",
        to: "",
        closedFilter: "all",
        search: searched,
        searched,
      }),
  });
  app.use(router).use(createPinia());
  return renderToString(app);
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

describe("OutstandingItemsBox", () => {
  it("renders a pending row as title, meta and date, with no actions, link or checkbox", async () => {
    const html = await render([item("a", "pending")]);

    expect(html).toContain("Follow up a");
    expect(html).toContain("Orchard · Harvest planning");
    expect(html).toContain(`aria-label="${t("outstanding.notDone")}"`);
    expect(html).toContain(">1/1</time>");
    expect(html).not.toContain(t("outstanding.markDoneAction"));
    expect(html).not.toContain(t("outstanding.notNeededShort"));
    expect(html).not.toContain('type="checkbox"');
  });

  it("keeps the selection controls out until selecting is asked for", async () => {
    const html = await render([item("a", "pending"), item("c", "pending")]);

    expect(html).toContain(`aria-label="${t("outstanding.selectItems")}"`);
    expect(html).not.toContain(t("outstanding.selectPage"));
    expect(html).not.toContain("outstanding-batch-toolbar");
  });

  it("names who closed an item and offers no selecting outside the pending list", async () => {
    const html = await render([item("b", "completed", { closedBy: "later_session" })], "completed");

    expect(html).toContain(`aria-label="${t("common.completedStatus")}"`);
    expect(html).toContain(t("outstanding.closedByLaterSession"));
    expect(html).not.toContain(t("outstanding.selectItems"));
  });

  it("hides the count until the first answer arrives", async () => {
    const waiting = await render([], "pending", false);
    expect(waiting).not.toContain("outstanding-shown");
    expect(waiting).not.toContain("1,284");
  });

  it("says how many there are beside the title, and how many of them are listed at the foot", async () => {
    const html = await render([item("a", "pending")]);

    expect(html).toContain(t("ui.listTotal", { count: "1,284" }));
    expect(html).toContain(t("attention.shownOf", { shown: "50", count: "1,284" }));
    expect(html).toContain('data-testid="outstanding-more"');
  });

  it("counts what a search found, and says so when it found nothing", async () => {
    const found = await render([item("a", "pending")], "pending", true, false, "migration");
    expect(found).toContain(t("ui.listMatched", { count: "1,284" }));
    expect(found).toContain(`aria-label="${t("outstanding.searchItems")}"`);
    const none = await render([], "pending", true, false, "migration");
    expect(none).toContain(t("outstanding.noItemsMatchSearch"));
    expect(none).toContain(t("common.clearFilters"));
    expect(none).not.toContain(t("outstanding.noPendingOpenItems"));
  });

  it("gives truncated text a title", async () => {
    const html = await render([item("a", "pending")]);

    expect(html).toContain('title="Follow up a"');
    expect(html).toContain('title="Orchard · Harvest planning"');
  });
});
