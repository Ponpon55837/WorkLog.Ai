import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia } from "pinia";
import { PiniaColada } from "@pinia/colada";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { KnowledgeRecord } from "../../../packages/core/src/index.js";
import type { SelectOption } from "../../../apps/web/src/components/ui/types.js";
import KnowledgeReader from "../../../apps/web/src/components/domain/KnowledgeReader.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

vi.mock("../../../apps/web/src/components/ui/UiActionMenu.vue", () => ({
  default: defineComponent({
    props: { items: { type: Array, required: true } },
    setup: (props) => () =>
      h(
        "ul",
        (props.items as SelectOption[]).map((item) =>
          h("li", { "data-value": item.value, "data-disabled": String(Boolean(item.disabled)) }, [
            item.label,
            item.description ? ` | ${item.description}` : "",
          ]),
        ),
      ),
  }),
}));

// The history folds read the store; these tests are about the record itself.
vi.mock("../../../apps/web/src/components/domain/KnowledgeRecordHistory.vue", () => ({
  default: defineComponent({ setup: () => () => h("div") }),
}));

// The read of the source Session needs the query cache; these tests are about the record itself.
vi.mock("../../../apps/web/src/composables/useSessionBrief", async () => {
  const { ref } = await import("vue");
  return { useSessionBrief: () => ({ session: ref(undefined), detail: ref(undefined), failed: ref(false) }) };
});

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

function render(props: { item: KnowledgeRecord; conventionFull?: boolean; conventionCount?: number }): Promise<string> {
  const all = { position: 1, total: 1, hasPrevious: false, hasNext: false, ...props };
  const app = createSSRApp({ render: () => h(KnowledgeReader, all) });
  app.use(createPinia());
  app.use(PiniaColada);
  app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: { render: () => null } }] }));
  app.component(
    "RouterLink",
    defineComponent({
      props: { to: { type: Object, required: true } },
      setup:
        (link, { slots }) =>
        () =>
          h("a", { "data-to": JSON.stringify(link.to) }, slots["default"]?.()),
    }),
  );
  return renderToString(app);
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});

const REASON_TESTID = 'data-testid="knowledge-staleness-unchecked"';

const possiblyStale: NonNullable<KnowledgeRecord["possiblyStale"]> = {
  sessionId: "s1",
  sessionTitle: "Change jars",
  completedAt: "2030-01-02T00:00:00.000Z",
  paths: ["docs/jars.md"],
  sessionCount: 1,
  reason: "applies_to_changed",
};

describe("KnowledgeReader project convention", () => {
  it("offers to mark an active item and shows no badge", async () => {
    const html = await render({ item: item(), conventionCount: 2 });
    expect(html).toContain(`data-value="convention" data-disabled="false">${t("knowledge.conventionSet")}`);
    expect(html).not.toContain("convention-withdrawn");
  });

  it("offers to remove a marked item and shows the badge", async () => {
    const html = await render({ item: item({ conventionConfirmedAt: "2030-01-02T00:00:00.000Z" }) });
    expect(html).toContain(t("knowledge.conventionUnset"));
    expect(html).toContain(t("knowledge.convention"));
  });

  it("disables marking at the limit and says why, but still allows removing", async () => {
    const full = await render({ item: item(), conventionFull: true, conventionCount: 5 });
    expect(full).toContain('data-disabled="true"');
    expect(full).toContain(t("knowledge.conventionLimitHint", { count: 5, limit: 5 }));
    const marked = await render({
      item: item({ conventionConfirmedAt: "2030-01-02T00:00:00.000Z" }),
      conventionFull: true,
      conventionCount: 5,
    });
    expect(marked).toContain(`data-disabled="false">${t("knowledge.conventionUnset")}`);
  });

  it("does not offer marking for archived or needs-review items", async () => {
    expect(await render({ item: item({ status: "archived" }) })).not.toContain('data-value="convention"');
    const doubted = item({ review: { reason: "contradicted", at: "2030-01-03T00:00:00.000Z" } });
    expect(await render({ item: doubted })).not.toContain('data-value="convention"');
  });

  it("explains a withdrawal by an Agent edit with a re-confirm button, and stays quiet after the user unmarked", async () => {
    const withdrawn = await render({
      item: item({ conventionWithdrawal: { at: "2030-01-03T00:00:00.000Z", by: "agent", reason: "agent_edit" } }),
    });
    expect(withdrawn).toContain("convention-withdrawn");
    expect(withdrawn).toContain(t("knowledge.conventionReasonAgentEdit"));
    expect(withdrawn).toContain(t("knowledge.conventionReconfirm"));

    const unmarked = await render({
      item: item({ conventionWithdrawal: { at: "2030-01-03T00:00:00.000Z", by: "user", reason: "unmarked" } }),
    });
    expect(unmarked).not.toContain("convention-withdrawn");
  });
});

describe("KnowledgeReader menu", () => {
  it("offers the source Session, the Session that changed and archiving, or restoring once archived", async () => {
    const html = await render({ item: item({ sessionId: "s0", possiblyStale }) });
    for (const value of ["stale-source", "history", "source", "toggle-status"]) {
      expect(html).toContain(`data-value="${value}"`);
    }
    expect(html).toContain(t("common.archive"));
    const archived = await render({ item: item({ status: "archived" }) });
    expect(archived).toContain(t("knowledge.restore"));
    expect(archived).not.toContain('data-value="stale-source"');
  });
});

describe("KnowledgeReader staleness not checked", () => {
  it("shows a visible explanation for a flagged record", async () => {
    const html = await render({ item: item({ stalenessUnchecked: true }) });
    expect(html).toContain(REASON_TESTID);
    expect(html).toContain(t("knowledge.stalenessUncheckedReason"));
  });

  it("looks the same as before for a record without the flag", async () => {
    const html = await render({ item: item() });
    expect(html).not.toContain(REASON_TESTID);
  });

  it("shows only Possibly stale when the record is also possibly stale", async () => {
    const html = await render({ item: item({ stalenessUnchecked: true, possiblyStale }) });
    expect(html).toContain(t("status.possiblyStale"));
    expect(html).not.toContain(REASON_TESTID);
  });

  it("shows the state on an archived record too", async () => {
    const html = await render({ item: item({ status: "archived", stalenessUnchecked: true }) });
    expect(html).toContain(t("knowledge.knowledgeIsArchived"));
    expect(html).toContain(REASON_TESTID);
  });
});

describe("KnowledgeReader content", () => {
  it("shows the whole body, tags, references and applies-to paths", async () => {
    const html = await render({
      item: item({ tags: ["jars"], references: ["docs/pantry.md"], appliesTo: ["src/pantry/**"] }),
    });

    expect(html).toContain("Always pack saffron in glass jars.");
    expect(html).toMatch(/<p[^>]*>jars<\/p>/);
    expect(html).toContain("docs/pantry.md");
    expect(html).toContain("src/pantry/**");
  });

  it("keeps the broad-change note visible", async () => {
    const html = await render({ item: item({ broadChangesSince: 3 }) });

    expect(html).toContain(t("knowledge.broadChangesSince", { count: 3 }));
  });

  it("links the Knowledge it replaced by id within the same project", async () => {
    const html = await render({ item: item({ supersedesId: "k0" }) });

    expect(html).toContain(t("knowledge.viewSupersededKnowledge"));
    expect(html).toContain("&quot;knowledge&quot;:&quot;k0&quot;");
    expect(html).toContain("&quot;project&quot;:&quot;p1&quot;");
    expect(await render({ item: item() })).not.toContain(t("knowledge.viewSupersededKnowledge"));
  });

  it("asks for a decision only on a record that is doubted", async () => {
    expect(await render({ item: item({ possiblyStale }) })).toContain(t("knowledge.updateContent"));
    expect(await render({ item: item() })).not.toContain(t("knowledge.updateContent"));
  });

  it("names its place in the list only when the list holds it", async () => {
    const shown = (position: number) => render({ item: item(), position, total: 3 } as never);

    expect(await shown(2)).toContain(t("knowledge.recordPosition", { position: 2, total: 3 }));
    expect(await shown(0)).not.toContain(t("knowledge.recordPosition", { position: 0, total: 3 }));
  });
});
