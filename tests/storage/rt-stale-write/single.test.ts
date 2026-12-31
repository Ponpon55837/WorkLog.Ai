/*
 * Red team of #747, one situation at a time. `it.fails` marks a finding of the report that still stands: it turns red
 * with the fix, and is then an ordinary test.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { updateKnowledgeByPersonInputSchema } from "../../../packages/schema/src/index.js";
import { WorkIntelligenceStore } from "../../../packages/storage/src/index.js";
import { importChoosing } from "../../helpers/import-choices.js";
import { elsewhere, seen, shown } from "../../helpers/stale-write-cases.js";
import { expectOutcome, recorded, session, type World } from "../../helpers/write-retry-flows.js";

let world: World;

beforeEach(() => {
  const directory = mkdtempSync(join(tmpdir(), "rt-stale-write-"));
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  const { id: projectId } = store.addProject("Fictional orchard", root);
  store.updateProject(projectId, { status: "tracked" });
  world = { store, root, projectId, directory };
});

afterEach(() => {
  world.store.close();
  rmSync(world.directory, { recursive: true, force: true });
});

const operationId = "11111111-1111-4111-8111-111111111111";
const target = (knowledgeId: string) => ({ projectRoot: world.root, knowledgeId });

describe("an item an Agent's cleanup closed", () => {
  function closedByCleanup() {
    const { itemIds } = session(world, "orchard", 1);
    const evidence = session(world, "later", 2, { workSummary: undefined } as never).id;
    const { request } = expectOutcome(
      world.store.createOutstandingCleanupRequest({ projectId: world.projectId, idempotencyKey: "cleanup" }),
      "outstanding_cleanup_request_created",
    );
    expectOutcome(
      world.store.submitOutstandingCleanupProposals({
        requestId: request.id,
        idempotencyKey: "verdicts",
        examinedItemIds: [itemIds[0]!],
        proposals: [
          { itemId: itemIds[0]!, status: "completed", reason: "Done later.", evidenceSessionIds: [evidence] },
        ],
      }),
      "outstanding_cleanup_proposals_submitted",
    );
    return { itemId: itemIds[0]!, requestId: request.id };
  }
  function shown(requestId: string) {
    const listed = world.store.listOutstandingCleanupProposals({ requestId, pageSize: 20 });
    return expectOutcome(listed, "outstanding_cleanup_proposals").proposals[0]!;
  }
  /** What the cleanup panel does with a row it shows: the one it reads now, unless an earlier one is given. */
  function reopen(requestId: string, proposal = shown(requestId)) {
    return world.store.batchUpdateOutstandingItemStatus({
      itemIds: [proposal.itemId],
      status: "pending",
      expectedStatus: proposal.itemStatus,
      versions: { [proposal.itemId]: proposal.itemVersion },
    });
  }
  it("opens again from the panel", () => {
    const { requestId } = closedByCleanup();
    expect(reopen(requestId)).toMatchObject({ outcome: "outstanding_items_updated" });
  });

  // Only masking rewrites the words of an item, by its whole list, where the copy of the request is masked alone.
  const reworded = () => {
    const { itemId, requestId } = closedByCleanup();
    const before = shown(requestId);
    world.store.databaseHandle.prepare("UPDATE outstanding_items SET text = ? WHERE id = ?").run("[REDACTED]", itemId);
    return { requestId, before };
  };

  it("is not opened again by a panel that shows other words than it has now", () => {
    const { requestId, before } = reworded();
    expect(reopen(requestId, before)).toMatchObject({ outcome: "rejected", reason: "status_conflict" });
  });

  it("shows its words of now in the panel, which can then open it again", () => {
    const { requestId } = reworded();
    const listed = world.store.listOutstandingCleanupProposals({ requestId, pageSize: 20 });
    expect(listed).toMatchObject({ proposals: [{ itemText: "[REDACTED]" }] });
    expect(reopen(requestId)).toMatchObject({ outcome: "outstanding_items_updated" });
  });
});

describe("a decision that became Knowledge in another tab", () => {
  it("is told before this tab's Knowledge is kept, or lets that one be linked", () => {
    const source = session(world, "source");
    const promote = (key: string, expectedStatus: "pending" | "promoted") =>
      world.store.reviewSessionDecision({
        ...{
          projectRoot: world.root,
          decisionId: source.decisionIds[0]!,
          reviewStatus: "promoted" as const,
          expectedStatus,
        },
        knowledge: { idempotencyKey: key, kind: "decision" as const, title: key, body: "Fictional rule." },
      });
    promote("theirs", "pending");
    expect(promote("mine", "pending")).toMatchObject({ outcome: "version_conflict" });
    // The screen now says what it found; pressing again is told what comes first.
    expect(promote("mine", "promoted")).toMatchObject({ outcome: "decision_promoted" });
    const listed = world.store.searchKnowledge({ projectRoot: world.root });
    expect(listed).toMatchObject({ items: [{ title: "theirs" }] });
  });
});

describe("an answer 'stored before'", () => {
  it("leaves the record as somebody else set it, and carries it as it is", () => {
    const id = recorded(world, "rule");
    const write = { ...target(id), status: "archived" as const, basedOn: seen(world, id), operationId };
    world.store.updateKnowledgeByPerson(write);
    elsewhere(world, id, { status: "active" });
    expect(world.store.updateKnowledgeByPerson(write)).toMatchObject({
      outcome: "knowledge_updated",
      duplicate: true,
      knowledge: { status: "active" },
    });
  });

  it("is not given for an id of an Agent's audit row, of another record, or of another content", () => {
    const [one, other] = [recorded(world, "one"), recorded(world, "other")];
    elsewhere(world, one, { body: "Passing." });
    const audit = world.store.databaseHandle
      .prepare("SELECT id FROM knowledge_audit WHERE knowledge_id = ? ORDER BY sequence LIMIT 1")
      .get(one) as { id: string };
    for (const [knowledgeId, id] of [
      [one, audit.id],
      [other, audit.id],
    ] as const) {
      const before = shown(world, knowledgeId);
      const write = { ...target(knowledgeId), body: "Mine.", basedOn: seen(world, knowledgeId), operationId: id };
      expect(world.store.updateKnowledgeByPerson(write)).toMatchObject({ outcome: "idempotency_conflict" });
      expect(shown(world, knowledgeId)).toEqual(before);
    }
  });

  it("is given for one stored with a secret in it, whose stored form is masked", () => {
    const id = recorded(world, "rule");
    const body = "Use token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 at the gate.";
    const write = { ...target(id), body, basedOn: seen(world, id), operationId };
    expect(world.store.updateKnowledgeByPerson(write)).toMatchObject({ outcome: "knowledge_updated" });
    expect(shown(world, id).body).not.toContain("ghp_abc");
    expect(world.store.updateKnowledgeByPerson(write)).toMatchObject({ outcome: "knowledge_updated", duplicate: true });
  });
});

describe("a record stored before today's rules", () => {
  const plant = (id: string, column: string, value: string | null) =>
    world.store.databaseHandle.prepare(`UPDATE knowledge SET ${column} = ? WHERE id = ?`).run(value, id);

  it.each([
    ["body", "Old token=ghp_abcdefghijklmnopqrstuvwxyz0123456789 kept."],
    ["title", "T".repeat(5_000)],
    ["body", "b".repeat(200_000)],
    ["tags_json", JSON.stringify(["a, b", " c ", "a, b"])],
    ["tags_json", "[]"],
    ["applies_to_json", JSON.stringify(["src\\a", "./src/b", "src/b/"])],
    ["convention_confirmed_at", "2026-01-01T00:00:00.000Z"],
  ])("%s: what was read of it is what is compared", (column, value) => {
    const id = recorded(world, "rule");
    plant(id, column, value);
    const basedOn = JSON.parse(JSON.stringify(seen(world, id)));
    const write = { ...target(id), confirm: true, seenContradictions: [], basedOn, operationId };
    const parsed = updateKnowledgeByPersonInputSchema.parse(write);
    expect(world.store.updateKnowledgeByPerson(parsed as never)).toMatchObject({ outcome: "knowledge_updated" });
  });
});

describe("a record changed by an import, or whose source was voided", () => {
  it("refuses what rests on the words an import replaced, and takes it once they were read", () => {
    const id = recorded(world, "rule");
    const old = seen(world, id);
    const bundleOf = (store: WorkIntelligenceStore) => store.exportProjectData({ projectIds: [world.projectId] });
    const other = new WorkIntelligenceStore(":memory:");
    try {
      other.importProjectData({ bundle: bundleOf(world.store), remap: [] } as never);
      other.updateProject(world.projectId, { status: "tracked" });
      elsewhere({ ...world, store: other }, id, { body: "Imported words." });
      importChoosing(world.store, { bundle: bundleOf(other), remap: [], strategy: "newer-wins" }, "file");
    } finally {
      other.close();
    }
    expect(shown(world, id).body).toBe("Imported words.");
    const confirm = { ...target(id), confirm: true, seenContradictions: [], operationId };
    expect(world.store.updateKnowledgeByPerson({ ...confirm, basedOn: old })).toMatchObject({
      outcome: "version_conflict",
      knowledge: { body: "Imported words." },
    });
    expect(world.store.updateKnowledgeByPerson({ ...confirm, basedOn: seen(world, id) })).toMatchObject({
      outcome: "knowledge_updated",
    });
  });

  it("is confirmed as shown when its source was voided meanwhile", () => {
    const source = session(world, "source");
    const id = recorded(world, "rule", { sessionId: source.id });
    const basedOn = seen(world, id);
    world.store.setSessionVoid({ sessionId: source.id, voided: true, reason: "Fictional." });
    expect(shown(world, id).review).toMatchObject({ reason: "source_voided" });
    const write = { ...target(id), confirm: true, seenContradictions: [], basedOn, operationId };
    expect(world.store.updateKnowledgeByPerson(write)).toMatchObject({ outcome: "knowledge_updated" });
  });
});
