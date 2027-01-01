import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphNode } from "@work-intelligence/core";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { useGraph } from "../../../apps/web/src/composables/useGraph.js";
import { useGraphStore } from "../../../apps/web/src/stores/graph.js";
import { useKnowledgeStore } from "../../../apps/web/src/stores/knowledge.js";
import { useKnowledgeEditorStore } from "../../../apps/web/src/stores/knowledge-editor.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { eventually } from "../../helpers/eventually.js";

const routerMocks = vi.hoisted(() => ({ push: vi.fn() }));
const toastMocks = vi.hoisted(() => ({ showToast: vi.fn() }));

vi.mock("../../../apps/web/src/router", () => ({ router: { push: routerMocks.push } }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({
  useToast: () => ({ showToast: toastMocks.showToast }),
}));

const KNOWLEDGE_PAGE_SIZE = 10;
const KNOWLEDGE_TOTAL = 13;
const TARGET_ID = "knowledge-13";

let harness: ReturnType<typeof createStoreHarness>;
let historyOutcome: "found" | "missing" = "found";

function knowledgeRecord(index: number) {
  return {
    id: `knowledge-${index}`,
    projectId: "project-b",
    kind: "rule",
    title: index === 13 ? "Rollover inspection checklist" : `Fictional rule ${index}`,
    body: `Fictional body ${index}`,
    tags: ["fictional"],
    references: [],
    appliesTo: [],
    status: "active",
    createdAt: "2030-01-01T00:00:00.000Z",
    updatedAt: "2030-01-01T00:00:00.000Z",
  };
}

function responder({ url }: StoreRequest): unknown {
  if (url.pathname === "/api/projects")
    return [
      { id: "project-b", name: "Fictional project B", rootPath: "/fictional/b", status: "tracked" },
      { id: "project-p", name: "Fictional paused project", rootPath: "/fictional/p", status: "paused" },
    ];
  if (url.pathname === "/api/knowledge") {
    const page = Number(url.searchParams.get("page") ?? 1);
    const first = (page - 1) * KNOWLEDGE_PAGE_SIZE + 1;
    const last = Math.min(page * KNOWLEDGE_PAGE_SIZE, KNOWLEDGE_TOTAL);
    return {
      outcome: "knowledge",
      items: Array.from({ length: last - first + 1 }, (_, offset) => knowledgeRecord(first + offset)),
      projects: [],
      pageInfo: { page, pageSize: KNOWLEDGE_PAGE_SIZE, total: KNOWLEDGE_TOTAL, totalPages: 2 },
    };
  }
  if (url.pathname === `/api/knowledge/${TARGET_ID}/history`) {
    if (historyOutcome === "missing") return { outcome: "not_found", knowledgeId: TARGET_ID };
    return {
      outcome: "knowledge_history",
      project: { id: "project-b", name: "Fictional project B", rootPath: "/fictional/b", status: "tracked" },
      knowledge: knowledgeRecord(13),
      history: { items: [{ id: "history-1" }], completeness: { state: "partial", reason: "page_limit" } },
      feedback: { items: [], completeness: { state: "complete" } },
    };
  }
  throw new Error(`Unexpected request ${url.pathname}`);
}

function knowledgeNode(projectId = "project-b"): GraphNode {
  return {
    id: `knowledge:${TARGET_ID}`,
    kind: "knowledge",
    label: "Rollover inspection checklist",
    projectId,
    metadata: {},
  };
}

function listReads(): number {
  return harness.calls.filter((call) => call.url.pathname === "/api/knowledge").length;
}

beforeEach(() => {
  historyOutcome = "found";
  harness = createStoreHarness(responder);
  routerMocks.push.mockClear();
  toastMocks.showToast.mockClear();
});

afterEach(async () => harness.cleanup());

describe("Maintain Knowledge on a Knowledge node of the work graph (#648)", () => {
  it("opens the editor of a record outside the loaded list page with one read by its key, staying on the graph", async () => {
    const node = knowledgeNode();
    useGraphStore().selectGraphNode(node);
    const listBefore = listReads();

    await useGraph().openGraphKnowledge(node);

    const editor = useKnowledgeEditorStore();
    expect(editor.knowledgeEditor).toMatchObject({ id: TARGET_ID, projectId: "project-b" });
    expect(editor.knowledgeEditorForm.title).toBe("Rollover inspection checklist");
    expect(editor.knowledgeEditorProject).toMatchObject({ id: "project-b" });
    expect(routerMocks.push).not.toHaveBeenCalled();
    expect(useGraphStore().selectedGraphNode).toBeNull();
    const reads = harness.calls.filter((call) => call.url.pathname === `/api/knowledge/${TARGET_ID}/history`);
    expect(reads).toHaveLength(1);
    expect(Object.fromEntries(reads[0]!.url.searchParams)).toEqual({ projectRoot: "/fictional/b", limit: "1" });
    expect(listReads()).toBe(listBefore);
  });

  it("opens the same editor whether the Knowledge list has loaded its first page or not", async () => {
    useKnowledgeStore().loadKnowledge();
    await eventually(() => expect(useKnowledgeStore().knowledgeItems).toHaveLength(KNOWLEDGE_PAGE_SIZE));
    expect(useKnowledgeStore().knowledgeItems.some((item) => item.id === TARGET_ID)).toBe(false);
    const listBefore = listReads();

    await useGraph().openGraphKnowledge(knowledgeNode());

    expect(useKnowledgeEditorStore().knowledgeEditor).toMatchObject({ id: TARGET_ID });
    expect(listReads()).toBe(listBefore);
  });

  it("says the record is gone and keeps the graph and its selection when the Knowledge was removed", async () => {
    historyOutcome = "missing";
    const node = knowledgeNode();
    useGraphStore().selectGraphNode(node);

    await useGraph().openGraphKnowledge(node);

    expect(useKnowledgeEditorStore().knowledgeEditor).toBeNull();
    expect(toastMocks.showToast).toHaveBeenCalledWith(t("knowledge.knowledgeGone"), "danger");
    expect(routerMocks.push).not.toHaveBeenCalled();
    expect(useGraphStore().selectedGraphNode).toStrictEqual(node);
  });

  it("says the project is not tracked, reads no Knowledge and keeps the graph when the project stopped tracking", async () => {
    const node = knowledgeNode("project-p");
    useGraphStore().selectGraphNode(node);

    await useGraph().openGraphKnowledge(node);

    expect(useKnowledgeEditorStore().knowledgeEditor).toBeNull();
    expect(toastMocks.showToast).toHaveBeenCalledWith(t("knowledge.knowledgeProjectNotFound"), "danger");
    expect(harness.calls.some((call) => call.url.pathname.startsWith("/api/knowledge"))).toBe(false);
    expect(routerMocks.push).not.toHaveBeenCalled();
    expect(useGraphStore().selectedGraphNode).toStrictEqual(node);
  });

  it("says the project could not be checked, reads no Knowledge and keeps the graph when the project list fails", async () => {
    harness.setResponder((request) =>
      request.url.pathname === "/api/projects"
        ? jsonResponse({ error: "Fictional outage.", code: "internal_error" }, 500)
        : responder(request),
    );
    const node = knowledgeNode();
    useGraphStore().selectGraphNode(node);

    await useGraph().openGraphKnowledge(node);

    expect(useKnowledgeEditorStore().knowledgeEditor).toBeNull();
    expect(toastMocks.showToast).toHaveBeenCalledWith(t("knowledge.couldNotCheckKnowledgeProject"), "danger");
    expect(harness.calls.some((call) => call.url.pathname.startsWith("/api/knowledge"))).toBe(false);
    expect(useGraphStore().selectedGraphNode).toStrictEqual(node);
  });
});
