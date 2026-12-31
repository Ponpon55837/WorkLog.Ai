import { beforeEach, describe, expect, it, vi } from "vitest";

const editor: Record<string, unknown> = {
  knowledgeEditor: null,
  knowledgeEditorCreating: true,
  knowledgeEditorError: "",
  knowledgeEditorSaving: false,
  knowledgeEditorForm: { kind: "decision", title: "Port", body: "Use port 1", tags: "", references: "", appliesTo: "" },
  agentDecisionDraft: {
    idempotencyKey: "draft",
    decision: { id: "d-1", sessionId: "s-1" },
    project: { rootPath: "/orchard" },
  },
};
const recordKnowledge = vi.fn();
const reviewDecision = vi.fn();
const updateKnowledge = vi.fn();
const showToast = vi.fn();
const project = { id: "p-1", rootPath: "/orchard" };

vi.mock("../../../apps/web/src/stores/knowledge", () => ({
  useKnowledgeStore: () => ({ recordKnowledge, updateKnowledge }),
}));
vi.mock("../../../apps/web/src/stores/knowledge-editor", () => ({ useKnowledgeEditorStore: () => editor }));
vi.mock("../../../apps/web/src/stores/session-decisions", () => ({
  useSessionDecisionsStore: () => ({ reviewDecision }),
}));
vi.mock("../../../apps/web/src/stores/projects", () => ({ useProjectsStore: () => ({ projects: [project] }) }));
vi.mock("../../../apps/web/src/stores/sessions", () => ({ useSessionsStore: () => ({}) }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast }) }));
vi.mock("pinia", async (importOriginal) => ({
  ...(await importOriginal<typeof import("pinia")>()),
  storeToRefs: () => ({}),
}));

const { useKnowledgeActions } = await import("../../../apps/web/src/composables/useKnowledge");

describe("useKnowledge saving a decision as Knowledge", () => {
  it("shows why the store refused the write and leaves the decision unreviewed", async () => {
    recordKnowledge.mockResolvedValue({ outcome: "idempotency_conflict", reason: "Key already held." });
    await useKnowledgeActions().saveKnowledge();
    expect(editor.knowledgeEditorError).toBe("Key already held.");
    expect(editor.knowledgeEditorSaving).toBe(false);
    expect(reviewDecision).not.toHaveBeenCalled();
  });
});

describe("useKnowledge saving an edited Knowledge item", () => {
  const item = {
    id: "k-1",
    projectId: "p-1",
    kind: "gotcha",
    title: "Port",
    body: "Use port 1",
    tags: [],
    references: [],
    appliesTo: [],
    status: "archived",
  };
  const form = { kind: "gotcha", title: "Port", body: "Use port 2", tags: "", references: "", appliesTo: "" };
  const edit = async (status: string) => {
    Object.assign(editor, {
      knowledgeEditor: item,
      knowledgeEditorCreating: false,
      agentDecisionDraft: null,
      knowledgeEditorForm: { ...form, status },
    });
    await useKnowledgeActions().saveKnowledge();
    return updateKnowledge.mock.calls[0]![0] as Record<string, unknown>;
  };

  beforeEach(() => {
    updateKnowledge.mockReset().mockResolvedValue({ outcome: "knowledge_updated", knowledge: item });
    showToast.mockReset();
  });

  it("leaves out a status the form was opened with, so an edit of the text decides nothing else", async () => {
    expect(await edit("archived")).not.toHaveProperty("status");
    expect(updateKnowledge.mock.calls[0]![0]).toMatchObject({ knowledgeId: "k-1", body: "Use port 2" });
  });

  it("sends a status the person changed", async () => {
    expect(await edit("active")).toMatchObject({ status: "active" });
  });
});
