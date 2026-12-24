import { describe, expect, it, vi } from "vitest";

const editor = {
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

vi.mock("../../../apps/web/src/stores/knowledge", () => ({ useKnowledgeStore: () => ({ recordKnowledge }) }));
vi.mock("../../../apps/web/src/stores/knowledge-editor", () => ({ useKnowledgeEditorStore: () => editor }));
vi.mock("../../../apps/web/src/stores/session-decisions", () => ({
  useSessionDecisionsStore: () => ({ reviewDecision }),
}));
vi.mock("../../../apps/web/src/stores/projects", () => ({ useProjectsStore: () => ({ projects: [] }) }));
vi.mock("../../../apps/web/src/stores/sessions", () => ({ useSessionsStore: () => ({}) }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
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
