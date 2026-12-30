import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

let root: string;
let store: WorkIntelligenceStore;
let knowledgeId: string;

function report(key: string, kind: "appliedKnowledgeIds" | "contradictedKnowledgeIds"): string {
  const saved = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: `Report ${key}`,
    summary: "A fictional Session.",
    [kind]: [knowledgeId],
  });
  if (!("session" in saved)) throw new Error("Expected saved.");
  return saved.session.id;
}

const current = () => {
  const history = store.getKnowledgeHistory({ projectRoot: root, knowledgeId, view: "current" });
  if (history.outcome !== "knowledge_current") throw new Error("Expected the record.");
  return history.knowledge;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wi-validity-"));
  store = new WorkIntelligenceStore(":memory:");
  store.updateProject(store.addProject("Fictional", root).id, { status: "tracked" });
  const recorded = store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: "k",
      kind: "decision",
      title: "A fictional rule",
      body: "Fictional.",
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected recorded.");
  knowledgeId = recorded.knowledge.id;
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

describe("a voided Session's report", () => {
  it.each(["appliedKnowledgeIds", "contradictedKnowledgeIds"] as const)("counts nowhere (%s)", (kind) => {
    const sessionId = report("a", kind);
    expect(current().evidence).toBeDefined();
    store.setSessionVoid({ sessionId, voided: true, reason: "Fictional." });
    expect(current().evidence).toBeUndefined();
    store.setSessionVoid({ sessionId, voided: false });
    expect(current().evidence).toBeDefined();
  });
});
