import { createPinia } from "pinia";
import { createSSRApp, h } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OutstandingItem, OutstandingItemStatus } from "@work-intelligence/core";
import OutstandingItemsBox from "../../../apps/web/src/components/domain/OutstandingItemsBox.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

vi.mock("../../../apps/web/src/stores/outstanding-items", () => ({
  useOutstandingItemsStore: () => ({
    batchUpdateStatusInChunks: vi.fn(),
    listAllPendingIds: vi.fn(),
  }),
}));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("../../../apps/web/src/composables/useProjectChip", () => ({ useProjectChip: () => ({ value: undefined }) }));
vi.mock("../../../apps/web/src/components/domain/ProjectFilterSelect.vue", () => ({ default: { render: () => null } }));
vi.mock("../../../apps/web/src/components/domain/OutstandingCleanupPanel.vue", () => ({
  default: { render: () => null },
}));

const pageInfo = {
  page: 1,
  pageSize: 10,
  total: 50,
  totalPages: 5,
  from: 1,
  to: 2,
  hasPrevious: false,
  hasNext: true,
  truncated: false,
};

function item(id: string, status: OutstandingItemStatus, overrides: Partial<OutstandingItem> = {}): OutstandingItem {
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
    ...overrides,
  };
}

async function render(
  items: OutstandingItem[],
  status: OutstandingItemStatus = "pending",
  loaded = true,
  loading = false,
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
        pageInfo,
        loading,
        loaded,
        error: "",
        projectId: "",
        status,
        page: 1,
        pageSize: 10,
        from: "",
        to: "",
        closedFilter: "all",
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
  it("renders a pending row as content and meta with icon actions, without a status label", async () => {
    const html = await render([item("a", "pending")]);

    expect(html).toContain("Follow up a");
    expect(html).toContain("Orchard");
    expect(html).toContain(t("outstanding.openSourceSession", { sourceSessionTitle: "Harvest planning" }));
    expect(html).toContain(`title="${t("outstanding.markDoneAction")}"`);
    expect(html).toContain(`title="${t("outstanding.markNotNeededAction")}"`);
    // The status filter offers the same word; only the rows are meant here.
    expect(html.replace(/<option[\s\S]*?<\/option>/g, "")).not.toContain(`>${t("common.pending")}<`);
  });

  it("shows the status label and a reopen action only when the filter is not pending", async () => {
    const html = await render([item("b", "completed", { closedBy: "later_session" })], "completed");

    expect(html).toContain(`>${t("common.completedStatus")}<`);
    expect(html).toContain(t("outstanding.closedByLaterSession"));
    expect(html).toContain(`title="${t("outstanding.reopen")}"`);
    expect(html).not.toContain(t("outstanding.markDoneAction"));
    expect(html).not.toContain(t("outstanding.selectAllOpenItemsOn"));
  });

  it("keeps every checkbox usable while the list it shows is read again in the background", async () => {
    const html = await render([item("a", "pending"), item("c", "pending")], "pending", true, true);

    const boxes = html.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(boxes.length).toBeGreaterThanOrEqual(3);
    expect(boxes.filter((box) => /\sdisabled/.test(box))).toEqual([]);
  });

  it("keeps the batch toolbar out of the page until something is selected", async () => {
    const html = await render([item("a", "pending"), item("c", "pending")]);

    expect(html).toContain(t("outstanding.selectAllOpenItemsOn"));
    expect(html).toContain(t("outstanding.selectPage"));
    expect(html).not.toContain("outstanding-batch-toolbar");
    expect(html).not.toContain(t("outstanding.selectedCount", { count: 0 }));
  });

  it("hides the count until the first answer arrives", async () => {
    expect(await render([], "pending", false)).not.toContain("ui-pagination");
    // The list has no title of its own: the count of what the filters leave is the footer's.
    expect(await render([item("a", "pending")])).toMatch(/ui-pagination__summary[^>]*>[^<]*50/);
  });

  it("names each icon action after its item and gives truncated text a title", async () => {
    const html = await render([item("a", "pending"), item("b", "pending")]);

    expect(html).toContain(`aria-label="${t("outstanding.markDoneItem", { text: "Follow up a" })}"`);
    expect(html).toContain(`aria-label="${t("outstanding.markNotNeededItem", { text: "Follow up b" })}"`);
    expect(html).toContain('title="Follow up a"');
    expect(html).toContain('title="Orchard"');
    expect(html).toContain('title="Harvest planning"');

    const reopen = await render([item("c", "completed", { closedBy: "user" })], "completed");
    expect(reopen).toContain(`aria-label="${t("outstanding.reopenItem", { text: "Follow up c" })}"`);
  });

  it("wraps the select-page checkbox and its words in one label", async () => {
    const html = await render([item("a", "pending")]);

    expect(html).toMatch(/<label[^>]*><input[^>]*type="checkbox"[^>]*><span[^>]*>Select this page<\/span><\/label>/);
  });
});
