import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const DONE = "Run the fictional end-to-end check.";
const DROPPED = "Update the retired fictional template.";
const REPLACED = "Draft the fictional outline.";
const OPEN = "Link the fictional weekly report.";

let root: string;
let store: WorkIntelligenceStore;
let projectId: string;
let runs: number;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wi-next-step-status-"));
  store = new WorkIntelligenceStore(":memory:");
  projectId = store.addProject("orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  runs = 0;
});

afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function finalize(nextSteps: string[], more: { supersededOutstandingItemIds?: string[] } = {}): string {
  runs += 1;
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `run-${runs}`,
    title: `Session ${runs}`,
    summary: "A fictional result.",
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
    changedFiles: [],
    ...more,
  });
  if (result.outcome !== "finalized") throw new Error(`Expected finalized, got ${result.outcome}`);
  return result.session.id;
}

function items(status: "pending" | "completed" | "not_needed" = "pending") {
  const result = store.listOutstandingItems({ projectId, status, pageSize: 50 });
  if (result.outcome !== "outstanding_items") throw new Error(`Expected a list, got ${result.outcome}`);
  return result.items;
}

function close(id: string, status: "completed" | "not_needed"): void {
  store.batchUpdateOutstandingItemStatus({ itemIds: [id], status, expectedStatus: "pending" });
}

const itemId = (text: string) => items().find((item) => item.text === text)!.id;
const statuses = (sessionId: string) =>
  store.getSessionDetail(sessionId)!.nextStepStatuses!.map(({ status }) => status);

describe("the status of each next step in a Session's detail", () => {
  it("says what became of each item and keeps the words and their order", () => {
    const sessionId = finalize([DONE, DROPPED, REPLACED, OPEN]);
    close(itemId(DONE), "completed");
    close(itemId(DROPPED), "not_needed");
    finalize(["Write the fictional chapter."], { supersededOutstandingItemIds: [itemId(REPLACED)] });

    expect(statuses(sessionId)).toEqual(["completed", "not_needed", "not_needed", "pending"]);
    expect(store.getSessionDetail(sessionId)!.session.workSummary!.nextSteps).toEqual([DONE, DROPPED, REPLACED, OPEN]);
  });

  it("follows an item that is reopened", () => {
    const sessionId = finalize([DONE]);
    const id = itemId(DONE);
    close(id, "completed");
    store.batchUpdateOutstandingItemStatus({ itemIds: [id], status: "pending", expectedStatus: "completed" });

    expect(statuses(sessionId)).toEqual(["pending"]);
  });

  it("gives two items of the same words a row each, by place", () => {
    const sessionId = finalize([OPEN, DONE, OPEN]);
    const [first, second] = items().filter((item) => item.text === OPEN);
    close(second!.id, "completed");
    expect(statuses(sessionId)).toEqual(["pending", "pending", "completed"]);

    close(first!.id, "not_needed");
    expect(statuses(sessionId)).toEqual(["not_needed", "pending", "completed"]);
  });

  it("says unknown for an item no row holds, without moving the others", () => {
    const sessionId = finalize([DONE, DROPPED, OPEN]);
    close(itemId(OPEN), "completed");
    store["db"].prepare("UPDATE outstanding_items SET text = 'Older words.' WHERE text = ?").run(DROPPED);

    expect(statuses(sessionId)).toEqual(["pending", "unknown", "completed"]);
  });

  it("says unknown for a blank item an older record holds and counts the places past it", () => {
    const sessionId = finalize([DONE, OPEN]);
    close(itemId(OPEN), "completed");
    store["db"]
      .prepare("UPDATE sessions SET work_summary_json = json_set(work_summary_json, '$.nextSteps', json(?))")
      .run(JSON.stringify([DONE, " ", OPEN]));

    const detail = store.getSessionDetail(sessionId)!;
    expect(detail.nextStepStatuses).toHaveLength(detail.session.workSummary!.nextSteps.length);
    expect(detail.nextStepStatuses!.at(-1)).toMatchObject({ status: "completed", closedBy: "user" });
  });

  it("answers an empty list for a Session with no next steps", () => {
    expect(statuses(finalize([]))).toEqual([]);
  });

  it("reads the Session's items in one statement through the per-Session index", () => {
    const sessionId = finalize([DONE, DROPPED, OPEN]);
    const db = store["db"];
    const prepare = db.prepare.bind(db);
    const read: string[] = [];
    db.prepare = (sql: string) => {
      // What became of the decisions reads their items by itself.
      if (/outstanding_items/.test(sql) && !/session_decisions/.test(sql)) read.push(sql);
      return prepare(sql);
    };
    store.getSessionDetail(sessionId);
    db.prepare = prepare;

    expect(read).toHaveLength(1);
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${read[0]}`).all(sessionId) as Array<{ detail: string }>;
    expect(plan.map((step) => step.detail).join("\n")).toMatch(
      /SEARCH i USING INDEX idx_outstanding_items_session[\s\S]*SEARCH e USING INDEX idx_outstanding_item_events_item/,
    );
  });

  it("gives an Agent the statuses wherever it gives the list, and changes the revision with them", () => {
    const sessionId = finalize([DONE, OPEN]);
    const read = (more: object = {}) => {
      const result = store.getSessionDetailForAgent({ sessionId, ...more });
      if (result.outcome !== "session_detail") throw new Error(result.outcome);
      return result;
    };
    const { revision } = read().session;
    close(itemId(DONE), "completed");
    const told = [
      { step: DONE, status: "completed", closedBy: "user" },
      { step: OPEN, status: "pending" },
    ];
    for (const more of [
      { knownRevision: revision },
      { view: "handoff" },
      { view: "completion", knownRevision: revision },
      { select: ["session.workSummary.nextSteps"] },
    ])
      expect(read(more).nextStepStatuses).toEqual(told);
    expect(read({ select: ["session.workSummary.outcomes", "links"] })).not.toHaveProperty("nextStepStatuses");
  });

  it("names each step to an Agent by its first 40 characters, and to nobody else", () => {
    const whole = "x".repeat(40);
    const split = `${"x".repeat(38)}🐝 and more`;
    const sessionId = finalize([whole, `${whole}y`, split]);
    const read = store.getSessionDetailForAgent({ sessionId, view: "handoff" });
    if (read.outcome !== "session_detail") throw new Error(read.outcome);
    const cut = `${"x".repeat(39)}…`;
    expect(read.nextStepStatuses!.map(({ step }) => step)).toEqual([whole, cut, `${"x".repeat(38)}…`]);
    expect(store.getSessionDetail(sessionId)!.nextStepStatuses).toEqual(Array(3).fill({ status: "pending" }));
  });

  it("gives an Agent none for a Session that left no next step", () => {
    const sessionId = finalize([]);
    for (const more of [{}, { view: "handoff" as const }])
      expect(store.getSessionDetailForAgent({ sessionId, ...more })).not.toHaveProperty("nextStepStatuses");
  });
});
