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

  it("leaves the Agent reads as they were", () => {
    const sessionId = finalize([DONE]);
    const before = store.getSessionDetailForAgent({ sessionId });
    close(itemId(DONE), "completed");
    const after = store.getSessionDetailForAgent({ sessionId });

    expect(after).not.toHaveProperty("nextStepStatuses");
    expect(after).toEqual(before);
    expect(store.getSessionDetailForAgent({ sessionId, includeRawSnapshots: false })).not.toHaveProperty(
      "nextStepStatuses",
    );
  });
});
