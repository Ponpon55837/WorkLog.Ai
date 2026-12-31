import { createPinia } from "pinia";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { OutstandingItem } from "@work-intelligence/core";
import OutstandingReader from "../../../apps/web/src/components/domain/OutstandingReader.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

vi.mock("../../../apps/web/src/stores/source-session", async () => {
  const { defineStore } = await import("pinia");
  const { ref } = await import("vue");
  return {
    useSourceSessionStore: defineStore("source-session", () => ({ session: ref(undefined), setSource: vi.fn() })),
  };
});
vi.mock("../../../apps/web/src/stores/projects", () => ({
  useProjectsStore: () => ({ displayName: (_id: string, name: string) => name }),
}));

async function render(closing: Partial<OutstandingItem>): Promise<string> {
  vi.stubGlobal("window", {
    matchMedia: () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }),
  });
  const item: OutstandingItem = {
    id: "item-1",
    sourceSessionId: "source",
    projectId: "project-1",
    projectName: "Orchard",
    sourceSessionTitle: "Harvest planning",
    sourceSessionCompletedAt: "2030-01-01T12:00:00.000Z",
    position: 0,
    text: "Check the ladder",
    status: "completed",
    createdAt: "2030-01-01T12:00:00.000Z",
    updatedAt: "2030-01-01T12:00:00.000Z",
    ...closing,
  };
  const app = createSSRApp({
    render: () => h(OutstandingReader, { item, position: { index: 0, total: 1, hasNext: false }, changing: false }),
  });
  return renderToString(app.use(createPinia()));
}

const closedBySession = {
  id: "later",
  title: "Ladder check",
  completedAt: "2030-01-15T12:00:00.000Z",
  verification: "failed" as const,
};

describe("OutstandingReader", () => {
  beforeAll(async () => {
    await loadCatalog("en-US");
    locale.value = "en-US";
  });
  afterEach(() => vi.unstubAllGlobals());

  it("names the Session that closed the item, its day and what its checks say now", async () => {
    const html = await render({ closedBy: "later_session", closedBySession });

    expect(html).toContain(t("outstanding.readerCloser"));
    expect(html).toContain('datetime="2030-01-15T12:00:00.000Z"');
    expect(html).toContain(t("outstanding.closerFailed"));
    expect(html).toContain(t("outstanding.readWholeSession", { title: "Ladder check" }));
  });

  it("says who closed it where no other Session did", async () => {
    const html = await render({ closedBy: "user" });

    expect(html).toContain(t("outstanding.closedByHand"));
    expect(html.split(t("outstanding.readWholeSession", { title: "" })).length - 1).toBe(1);
  });

  it("says nothing of a closer for a pending item", async () => {
    expect(await render({ status: "pending" })).not.toContain(t("outstanding.readerCloser"));
  });
});
