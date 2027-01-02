import { createSSRApp, h, reactive, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Completeness, GraphNode, GraphPathResult } from "@work-intelligence/core";
import GraphNodePanel from "../../../apps/web/src/components/domain/GraphNodePanel.vue";
import { loadCatalog, locale } from "../../../apps/web/src/i18n/index.js";

const node: GraphNode = { id: "session:a", kind: "session", label: "Session A", sessionId: "a", metadata: {} };
const graphPath = ref<GraphPathResult | null>(null);
const REASON = "這條路徑存在，但搜尋在證明它最短之前就達到工作上限。";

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
vi.mock("../../../apps/web/src/stores/graph", () => ({
  useGraphStore: () =>
    reactive({
      graph: ref({ nodes: [node], edges: [] }),
      selectedGraphNode: ref(node),
      graphPanelWidth: ref(420),
      graphPathEnds: ref({ from: node.id, to: "" }),
      graphPath,
      graphPathLoading: ref(false),
      graphPathError: ref(""),
      selectGraphNode: vi.fn(),
    }),
}));
vi.mock("../../../apps/web/src/composables/useGraph", () => ({
  useGraph: () => ({
    selectedGraphNodeMetadata: ref([]),
    selectedGraphNodeRelations: ref([]),
    graphNodeProjectName: () => "Project",
    graphNodeDisplayLabel: (item: GraphNode) => item.label,
    graphNodeDescription: () => "",
    openGraphSession: vi.fn(),
    openGraphKnowledge: vi.fn(),
    openGraphProject: vi.fn(),
  }),
}));

function pathResult(completeness: Completeness, reason?: string): GraphPathResult {
  return {
    outcome: "graph_path",
    found: true,
    steps: [
      {
        from: node,
        to: { ...node, id: "session:b", label: "Session B", sessionId: "b" },
        edge: { id: "e1", from: "session:a", to: "session:b", kind: "session_link", provenance: "recorded" },
        reason: "A is linked to B",
      },
    ],
    searchedNodes: 2,
    completeness,
    ...(reason ? { reason } : {}),
  } as GraphPathResult;
}

async function renderPanel(result: GraphPathResult): Promise<string> {
  graphPath.value = result;
  return renderToString(createSSRApp({ render: () => h(GraphNodePanel) }));
}

beforeAll(async () => {
  await loadCatalog("zh-TW");
  locale.value = "zh-TW";
});

describe("GraphNodePanel path reason (review F2 S3)", () => {
  it("shows the reason under a found path that is partial", async () => {
    const html = await renderPanel(
      pathResult(
        {
          state: "partial",
          reason: "work_budget",
          unresumable: { window: "graph.pathSearch", examined: 1_000, limit: 1_000 },
        },
        REASON,
      ),
    );
    expect(html).toContain("A is linked to B");
    expect(html).toContain(REASON);
  });

  it("shows no reason under a complete path", async () => {
    const html = await renderPanel(pathResult({ state: "complete" }));
    expect(html).toContain("A is linked to B");
    expect(html).not.toContain(REASON);
  });
});
