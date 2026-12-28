import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { KnowledgeRecord } from "../../../packages/core/src/index.js";
import KnowledgeRow from "../../../apps/web/src/components/domain/KnowledgeRow.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

vi.mock("../../../apps/web/src/components/ui/UiActionMenu.vue", () => ({
  default: defineComponent({ setup: () => () => h("span") }),
}));

function item(overrides: Partial<KnowledgeRecord> = {}): KnowledgeRecord {
  return {
    id: "k1",
    projectId: "p1",
    idempotencyKey: "key",
    kind: "pattern",
    title: "Pack saffron in glass",
    body: "Always pack saffron in glass jars.",
    tags: [],
    references: [],
    status: "active",
    createdAt: "2030-01-01T00:00:00.000Z",
    updatedAt: "2030-01-01T00:00:00.000Z",
    appliesTo: [],
    ...overrides,
  };
}

function render(record: KnowledgeRecord): Promise<string> {
  return renderToString(createSSRApp({ render: () => h(KnowledgeRow, { item: record }) }));
}

const possiblyStale: NonNullable<KnowledgeRecord["possiblyStale"]> = {
  sessionId: "s1",
  sessionTitle: "Change jars",
  completedAt: "2030-01-02T00:00:00.000Z",
  paths: ["docs/jars.md"],
  reason: "applies_to_changed",
};

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

describe("KnowledgeRow possibly stale", () => {
  it("shows the label, the newest change and its paths, without a count of Sessions", async () => {
    const html = await render(item({ possiblyStale }));
    expect(html).toContain(t("status.possiblyStale"));
    expect(html).toContain("Change jars");
    expect(html).toContain("docs/jars.md");
    expect(html).not.toMatch(/changed these paths since/);
  });

  it("explains a broad appliesTo as a weak signal", async () => {
    const appliesToBreadth = { share: 0.333, sessions: 12, windowLimit: 200 };
    const html = await render(
      item({ possiblyStale: { ...possiblyStale, reason: "broad_applies_to", appliesToBreadth } }),
    );
    const note = t("knowledge.broadAppliesToWeakSignal", { sessions: 12, percent: 33 });
    expect(html).toContain(note.replaceAll("'", "&#39;"));
  });

  it("shows neither for a record without the flag", async () => {
    expect(await render(item())).not.toContain(t("status.possiblyStale"));
  });
});
