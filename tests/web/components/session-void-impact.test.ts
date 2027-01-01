import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeAll, describe, expect, it } from "vitest";
import type { SessionVoidImpactResult } from "../../../packages/core/src/index.js";
import SessionVoidImpact from "../../../apps/web/src/components/domain/SessionVoidImpact.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

type Impact = Extract<SessionVoidImpactResult, { outcome: "session_void_impact" }>;

const empty: Impact = {
  outcome: "session_void_impact",
  sessionId: "s1",
  pages: { items: [], total: 0 },
  reports: { items: [], count: 0 },
  knowledge: { items: [], total: 0 },
  candidates: 0,
  outstandingItems: { pending: 0, closed: 0 },
};

const cited: Impact = {
  ...empty,
  pages: { items: [{ id: "p1", slug: "architecture", title: "Fictional page", sections: ["Layout"] }], total: 1 },
  reports: {
    items: [{ id: "r1", title: "Fictional week", period: "week", rangeFrom: "2031-03-10", rangeTo: "2031-03-16" }],
    count: 1,
  },
};

async function render(props: { impact?: Impact; failed: boolean }): Promise<string> {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ["reports", "knowledge"].map((name) => ({
      name,
      path: `/${name}/:tab?`,
      component: { render: () => null },
    })),
  });
  const app = createSSRApp({ render: () => h(SessionVoidImpact, props) }).use(router);
  await router.push("/reports");
  return renderToString(app);
}

describe("what cites the Session about to be voided", () => {
  beforeAll(() => loadCatalog(locale.value));

  it("says it is still reading before the first answer", async () => {
    const html = await render({ failed: false });

    expect(html).toContain(t("session.voidImpactLoading"));
    expect(html).not.toContain(t("session.voidImpactNone"));
  });

  it("says how many pages and reports it cannot judge, and never that nothing cites it", async () => {
    const html = await render({ impact: { ...empty, unreadable: { pages: 1, reports: 2 } }, failed: false });

    expect(html).toContain(t("session.voidImpactUnreadable", { pages: 1, reports: 2 }));
    expect(html).not.toContain(t("session.voidImpactNone"));
  });

  it("says a failed read is a failed read, not an empty one", async () => {
    const html = await render({ failed: true });

    expect(html).toContain(t("session.voidImpactFailed"));
    expect(html).not.toContain(t("session.voidImpactNone"));
    expect(html).not.toContain(t("session.voidImpactLoading"));
  });

  it("says nothing cites it once the read counted nothing", async () => {
    expect(await render({ impact: empty, failed: false })).toContain(t("session.voidImpactNone"));
  });

  it("says how many candidates stop waiting, and nothing of none", async () => {
    const html = await render({ impact: { ...empty, candidates: 3 }, failed: false });
    expect(html).toContain(t("session.voidImpactCandidates", { count: 3 }));
    expect(html).not.toContain(t("session.voidImpactNone"));
    expect(html).not.toContain(t("session.voidImpactShowList"));
    expect(await render({ impact: cited, failed: false })).not.toContain(
      t("session.voidImpactCandidates", { count: 0 }),
    );
  });

  it("summarises the citations and links to each", async () => {
    const html = await render({ impact: cited, failed: false });

    expect(html).toContain(t("session.voidImpactSummary", { pages: 1, reports: 1 }));
    expect(html).toContain('href="/knowledge/pages?knowledgePage=p1"');
    expect(html).toContain('href="/reports/overview?period=week&amp;date=2031-03-10&amp;report=r1"');
    expect(html).toContain("Layout");
    expect(html).not.toContain(t("session.voidImpactKnowledge", { count: 0 }));
  });

  it("names the Knowledge that came from it, and says when the list is cut", async () => {
    const knowledge = { items: [{ id: "k1", title: "Fictional rule" }], total: 1 };
    const html = await render({ impact: { ...empty, knowledge }, failed: false });

    expect(html).toContain(t("session.voidImpactKnowledge", { count: 1 }));
    expect(html).toContain('href="/knowledge/list?knowledge=k1"');
    expect(html).not.toContain(t("session.voidImpactSummary", { pages: 0, reports: 0 }));
    expect(html).not.toContain(t("session.voidImpactTruncated"));
    expect(html).not.toContain(t("session.voidImpactReplaced", { title: "Fictional older rule" }));
    const replaced = { id: "k0", title: "Fictional older rule" };
    const listed = { items: [{ ...knowledge.items[0]!, replaced }], total: 1 };
    expect(await render({ impact: { ...empty, knowledge: listed }, failed: false })).toContain(
      t("session.voidImpactReplaced", { title: "Fictional older rule" }),
    );
    expect(await render({ impact: { ...empty, knowledge: { ...knowledge, total: 51 } }, failed: false })).toContain(
      t("session.voidImpactTruncated"),
    );
  });
});
