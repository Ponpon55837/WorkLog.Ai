// Issue #551 step 2, proposed for tests/storage/knowledge-omitted-titles.test.ts (the import path is for that folder).
// They record today's behavior. The 1,000 and 1,100 Knowledge cases are already in candidate-overlap-window.test.ts.
import { describe, expect, it } from "vitest";
import { at, fixture } from "../helpers/repro-fixture.js";

const OLDEST = {
  title: "Pump flow readings settle ninety seconds after start",
  body: "Wait ninety seconds after the pump starts, or the meter still returns the previous reading.",
};

/** `active` Knowledge with OLDEST least recently updated, then `archived` ones, and the context of a new request. */
function contextWith(active: number, archivedTitles: string[]) {
  const f = fixture();
  const owner = f.project("greenhouse");
  const record = (key: string, title: string, body: string) => {
    const result = f.store.recordKnowledge({
      projectRoot: owner.root,
      idempotencyKey: key,
      kind: "gotcha",
      title,
      body,
    });
    if (result.outcome !== "knowledge_recorded") throw new Error(`Not recorded: ${result.outcome}`);
    return result.knowledge.id;
  };
  const oldest = record("oldest", OLDEST.title, OLDEST.body);
  for (let index = 1; index < active; index += 1) {
    const number = String(index).padStart(3, "0");
    record(`active-${index}`, `Bench ${number} keeps its own watering rule in summer`, `Rule of bench ${number}.`);
  }
  archivedTitles.forEach((title, index) => {
    const id = record(`archived-${index}`, title, `Retired rule ${index}.`);
    f.store.updateKnowledge({ projectRoot: owner.root, knowledgeId: id, status: "archived" });
  });
  f.db.prepare("UPDATE knowledge SET created_at = ?, updated_at = ? WHERE id = ?").run(at(0), at(0), oldest);
  const sessionId = f.finalize(owner, "source", { completedAt: at(10), files: ["src/pump.ts"] });
  const request = f.store.requestKnowledgeCandidates(owner.root);
  if (request.outcome !== "knowledge_candidate_request") throw new Error("No candidate request.");
  const context = f.store.getKnowledgeCandidateContext({ requestId: request.request.id });
  if (context.outcome !== "knowledge_candidate_context") throw new Error("No candidate context.");
  return { f, oldest, sessionId, requestId: request.request.id, context };
}

const activeTitles = (context: { existingKnowledge: { active?: Record<string, string[]> } }) =>
  Object.values(context.existingKnowledge.active ?? {}).flat();

describe("titles cut from existingKnowledge (#551)", () => {
  it("flags a duplicate of the oldest active Knowledge although its title was cut from the list", () => {
    const archived = Array.from({ length: 50 }, (_, index) => `Retired bench rule ${index} from the old panel`);
    const { f, oldest, sessionId, requestId, context } = contextWith(260, archived);
    expect(activeTitles(context)).not.toContain(OLDEST.title);
    expect(activeTitles(context).length + (context.existingKnowledgeOmitted ?? 0)).toBe(260);

    const submitted = f.store.submitKnowledgeCandidates({
      requestId,
      candidates: [{ sourceSessionId: sessionId, kind: "gotcha", ...OLDEST, rationale: "Duplicate probe." }],
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Candidates were not accepted.");
    expect(submitted.candidates[0]?.overlaps?.map((overlap) => overlap.id)).toContain(oldest);
    expect(submitted.completeness).toEqual({ state: "complete" });
  });

  it("leaves no active title when 100 long archived titles use up the character cap", () => {
    const archived = Array.from({ length: 100 }, (_, index) => `Retired rule ${index} ${"title ".repeat(24)}`);
    const { context } = contextWith(20, archived);
    expect(context.existingKnowledge.archived?.gotcha?.length).toBeGreaterThan(90);
    expect(activeTitles(context)).toEqual([]);
    expect(context.existingKnowledgeOmitted).toBeGreaterThanOrEqual(20);
  });
});
