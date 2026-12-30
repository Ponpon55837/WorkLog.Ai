// Reproductions of review finding F1 (external review of 9c882931): the Agent-reviewed list, its reversal read and the
// reversal write each picked "the verdict that stands" their own way. Regression introduced by 95c33d77 ("Agent-reviewed
// Knowledge reads by cursor with an exact total"): the list moved to the keyset (decided_at, id) while the reversal kept
// decided_at DESC, rowid DESC.
import { describe, expect, it } from "vitest";
import { fixture, seedKnowledge } from "../../helpers/repro-fixture.js";

function seed() {
  const f = fixture();
  const { owner } = seedKnowledge(f, 1, false);
  const addRequest = f.db.prepare(
    `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
     VALUES (?, ?, ?, 'completed', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 0)`,
  );
  const addItem = f.db.prepare(
    `INSERT INTO agent_review_request_items
       (id, request_id, project_id, item_kind, item_id, position, fingerprint, verdict, outcome, reason, decided_at)
     VALUES (?, ?, ?, 'knowledge', 'rk-0', 0, 'f', ?, 'applied', 'r', ?)`,
  );
  const sequenced = (
    f.db.prepare("SELECT name FROM pragma_table_info('agent_review_request_items')").all() as Array<{ name: string }>
  ).some((column) => column.name === "decision_sequence");
  let written = 0;
  const verdict = (requestId: string, itemId: string, value: string, decidedAt: string) => {
    addRequest.run(requestId, owner.id, requestId);
    addItem.run(itemId, requestId, owner.id, value, decidedAt);
    // Where decisions carry a sequence, number them in write order as the verdict path does.
    if (sequenced)
      f.db.prepare("UPDATE agent_review_request_items SET decision_sequence = ? WHERE id = ?").run(++written, itemId);
  };
  // What a person saw, sent back as the reversal's expected state (ignored where the reversal takes none).
  const overturnListed = (item: Listed["items"][number]) =>
    f.store.overturnAgentReview({
      projectRoot: owner.root,
      itemKind: "knowledge",
      itemId: "rk-0",
      expectedRequestId: item.requestId,
      expectedKnowledgeRevision: item.knowledgeRevision,
    } as never);
  const overturned = () =>
    f.db
      .prepare("SELECT id FROM agent_review_request_items WHERE overturned_at IS NOT NULL ORDER BY id")
      .all()
      .map((row) => (row as { id: string }).id);
  return { f, owner, verdict, overturnListed, overturned };
}

type Listed = { items: Array<{ verdict: string; requestId: string; knowledgeRevision?: string }> };

describe("review F1: one effective Agent decision", () => {
  it("review F1: in one millisecond the list shows the verdict the reversal undoes", () => {
    const { f, owner, verdict, overturnListed, overturned } = seed();
    const time = "2026-02-01T00:00:00.000Z";
    // Written first with the greater ID, then the archive with the smaller ID: IDs and write order disagree.
    verdict("rq1", "z-first-written", "confirm", time);
    verdict("rq2", "a-second-written", "archive", time);
    // The archive leaves its audit row, as every write of one does: without it no verdict can be said to have made it.
    f.store.updateKnowledge({ projectRoot: owner.root, knowledgeId: "rk-0", status: "archived" }, "agent");
    const list = f.store.listAgentReviewedKnowledge({ projectRoot: owner.root }) as unknown as Listed;
    expect(list.items.map((item) => item.verdict)).toEqual(["archive"]);
    overturnListed(list.items[0]!);
    expect(overturned()).toContain("a-second-written");
    expect(f.db.prepare("SELECT status FROM knowledge WHERE id = 'rk-0'").get()).toEqual({ status: "active" });
  });

  it("review F1: reversing the newest verdict leaves the earlier one standing", () => {
    const { f, owner, verdict, overturnListed, overturned } = seed();
    verdict("rq1", "i1", "confirm", "2026-02-01T00:00:00.000Z");
    verdict("rq2", "i2", "archive", "2026-02-02T00:00:00.000Z");
    f.db.prepare("UPDATE knowledge SET status = 'archived' WHERE id = 'rk-0'").run();
    const before = f.store.listAgentReviewedKnowledge({ projectRoot: owner.root }) as unknown as Listed;
    overturnListed(before.items[0]!);
    expect(overturned()).toEqual(["i2"]);
    const list = f.store.listAgentReviewedKnowledge({ projectRoot: owner.root }) as unknown as Listed;
    expect(list.items.map((item) => item.verdict)).toEqual(["confirm"]);
  });
});
