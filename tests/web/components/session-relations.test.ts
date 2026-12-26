import { createSSRApp, defineComponent, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createPinia } from "pinia";
import { PiniaColada } from "@pinia/colada";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionDetail } from "../../../packages/core/src/index.js";
import type { RelationNode } from "../../../apps/web/src/composables/useSessionRelations.js";
import RelationTree from "../../../apps/web/src/components/domain/RelationTree.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";

const page = { id: "", projectId: "p1", title: "", sections: [] as { sourceSessionIds: string[] }[] };
const shared = vi.hoisted(() => ({ pages: [] as unknown[] }));
vi.mock("../../../apps/web/src/composables/useApi", () => ({
  useApi: () => ({
    client: { listKnowledgePages: async () => ({ outcome: "knowledge_pages", items: shared.pages }) },
  }),
}));

const { useSessionRelations } = await import("../../../apps/web/src/composables/useSessionRelations.js");

function detail(status: "tracked" | "paused" = "tracked"): SessionDetail {
  return {
    session: { id: "s1", title: "Pack saffron" },
    project: { id: "p1", status, rootPath: "/fictional/spice" },
    knowledge: [{ id: "k1", projectId: "p1", title: "Glass jars only", body: "Saffron keeps in glass." }],
    links: {
      items: [
        { sessionId: "s0", title: "Order saffron", relation: "continues" },
        { sessionId: "s2", title: "Label jars", relation: "related" },
      ],
    },
  } as unknown as SessionDetail;
}

async function relations(source: SessionDetail | undefined): Promise<RelationNode[]> {
  let nodes!: ReturnType<typeof useSessionRelations>;
  const app = createSSRApp(
    defineComponent({
      setup() {
        nodes = useSessionRelations(() => source);
        return () => h("div");
      },
    }),
  );
  app.use(createPinia());
  app.use(PiniaColada);
  app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: { render: () => null } }] }));
  await renderToString(app);
  return nodes.value;
}

beforeAll(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
});
beforeEach(() => {
  shared.pages = [
    { ...page, id: "page-1", title: "How packing works", sections: [{ sourceSessionIds: ["s1"] }] },
    { ...page, id: "page-2", title: "How shipping works", sections: [{ sourceSessionIds: ["s9"] }] },
  ];
});

describe("what a record is tied to", () => {
  it("lists its knowledge, only the pages that cite it, and the linked work, each saying what it is", async () => {
    const nodes = await relations(detail());
    expect(nodes.map((node) => [node.title, node.relation])).toEqual([
      ["Glass jars only", t("session.leftKnowledge")],
      ["How packing works", t("session.citedByPage")],
      ["Order saffron", expect.any(String)],
      ["Label jars", t("session.relatedWork")],
    ]);
    expect(nodes[0]!.hint).toBe("Saffron keeps in glass.");
    expect(nodes[1]!.to).toMatchObject({ query: { knowledgePage: "page-1" } });
    expect(nodes[2]!.to).toMatchObject({ query: { session: "s0" } });
  });

  it("asks for no pages of a project that is not recorded, and is empty until the record is read", async () => {
    expect((await relations(detail("paused"))).map((node) => node.key)).toEqual(["k1", "s0", "s2"]);
    expect(await relations(undefined)).toEqual([]);
  });

  it("draws the record and what hangs under it, a branch with more under it folded", async () => {
    const nodes = await relations(detail());
    const app = createSSRApp({
      render: () =>
        h(RelationTree, {
          icon: nodes[0]!.icon,
          title: "Pack saffron",
          nodes: [{ ...nodes[2]!, nodes: [nodes[0]!] }, nodes[1]!],
        }),
    });
    app.component(
      "RouterLink",
      defineComponent({
        setup:
          (_, { slots }) =>
          () =>
            h("a", slots["default"]?.()),
      }),
    );
    const html = await renderToString(app);
    expect(html).toContain("Pack saffron");
    expect(html).toContain("How packing works");
    expect(html).toContain('aria-expanded="false"');
  });
});
