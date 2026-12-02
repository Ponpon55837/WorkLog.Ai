import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { KnowledgeRecord } from "../../../packages/core/src/index.js";
import KnowledgeRow from "../../../apps/web/src/components/domain/KnowledgeRow.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

vi.mock("../../../apps/web/src/components/ui/UiActionMenu.vue", () => ({
  default: defineComponent({ setup: () => () => h("span") }),
}));

const REASON_TESTID = 'data-testid="knowledge-staleness-unchecked"';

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
  sessionCount: 1,
  reason: "applies_to_changed",
};

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

describe("KnowledgeRow staleness not checked", () => {
  it("shows the label and a visible explanation for a flagged record", async () => {
    const html = await render(item({ stalenessUnchecked: true }));
    expect(html).toContain(t("status.stalenessUnchecked"));
    expect(html).toContain(REASON_TESTID);
    expect(html).toContain(t("knowledge.stalenessUncheckedReason"));
  });

  it("looks the same as before for a record without the flag", async () => {
    const html = await render(item());
    expect(html).not.toContain(t("status.stalenessUnchecked"));
    expect(html).not.toContain(REASON_TESTID);
  });

  it("shows only Possibly stale when the record is also possibly stale", async () => {
    const html = await render(item({ stalenessUnchecked: true, possiblyStale }));
    expect(html).toContain(t("status.possiblyStale"));
    expect(html).not.toContain(t("status.stalenessUnchecked"));
    expect(html).not.toContain(REASON_TESTID);
  });

  it("shows the state on an archived record too", async () => {
    const html = await render(item({ status: "archived", stalenessUnchecked: true }));
    expect(html).toContain(t("status.archived"));
    expect(html).toContain(t("status.stalenessUnchecked"));
    expect(html).toContain(REASON_TESTID);
  });
});
