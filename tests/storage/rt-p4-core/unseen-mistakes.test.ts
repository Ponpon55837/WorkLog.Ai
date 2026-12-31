// One shortest history for each planted mistake that every other test let through.
import { afterAll, expect, it } from "vitest";
import type { ProjectDataExport } from "../../../packages/core/src/index.js";
import { blank, bring, cleanup, conflicts, fileOf, first, row, twin, type Pc } from "./world.js";

const RECORD = "title <> 'Other'";
afterAll(cleanup);

it("the same review made on two computers is written as known, though nothing else is written", () => {
  const a = first();
  const b = twin(a, "B");
  const review = (pc: Pc, reviewStatus: "rejected" | "confirmed") =>
    pc.store.reviewSessionDecision({
      decisionId: String(row(a, "session_decisions").id),
      projectRoot: pc.root,
      reviewStatus,
    });
  review(a, "rejected");
  review(b, "rejected");
  const file = fileOf(a);
  expect([bring(b, file).changed, bring(b, file).changed]).toEqual([true, false]);
  // B now knows both reviews, so what it writes next is newer on A.
  review(b, "confirmed");
  expect(conflicts(bring(a, fileOf(b)))).toEqual([]);
  expect(row(a, "session_decisions").review_status).toBe("confirmed");
});

it("another question of a page travels", () => {
  const a = first();
  const b = twin(a, "B");
  a.store.requestKnowledgePageUpdate({ projectRoot: a.root, slug: "valves", question: "Why?" }, "web");
  expect(conflicts(bring(b, fileOf(a)))).toEqual([]);
  expect(row(b, "knowledge_pages").question).toBe("Why?");
});

it("a candidate accepted on one computer and rejected on the other is told on both", () => {
  const a = first();
  const asked = a.store.requestKnowledgeCandidates(a.root);
  if (asked.outcome !== "knowledge_candidate_request") throw new Error(asked.outcome);
  a.store.submitKnowledgeCandidates({
    requestId: asked.request.id,
    candidates: [
      {
        sourceSessionId: String(row(a, "sessions", RECORD).id),
        kind: "gotcha",
        title: "C",
        body: "C",
        appliesTo: [],
        rationale: "r",
      },
    ],
  });
  const b = twin(a, "B");
  const candidateId = String(row(a, "knowledge_candidates").id);
  a.store.decideKnowledgeCandidate({ candidateId, decision: "accept" });
  b.store.decideKnowledgeCandidate({ candidateId, decision: "reject" });
  const files = [fileOf(a), fileOf(b)] as const;
  expect([conflicts(bring(b, files[0])), conflicts(bring(a, files[1]))]).toEqual([
    ["knowledge_candidates:both_changed"],
    ["knowledge_candidates:both_changed"],
  ]);
  expect([row(a, "knowledge_candidates").status, row(b, "knowledge_candidates").status]).toEqual([
    "accepted",
    "rejected",
  ]);
});

it("an item two computers add for one listed step is one version, so the first edit of it travels", () => {
  const a = first();
  const whole = fileOf(a);
  const file: ProjectDataExport = {
    ...whole,
    tables: { ...whole.tables, outstanding_items: [], outstanding_item_events: [] },
  };
  const [b, c] = [blank("B"), blank("C")];
  for (const pc of [b, c]) {
    pc.projectId = a.projectId;
    bring(pc, file);
  }
  const item = row(b, "outstanding_items");
  expect(row(c, "outstanding_items")).toMatchObject({ id: item.id, vv: item.vv });
  b.store.updateOutstandingItemStatus(String(item.id), "completed", "web");
  expect(conflicts(bring(c, fileOf(b)))).toEqual([]);
  expect(row(c, "outstanding_items").status).toBe("completed");
});
