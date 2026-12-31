import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import type { OutstandingItem } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];
const REWRITE_MESSAGE =
  "這些項目已從 nextSteps 移除，狀態為 not_needed；若其實已完成，應在同一次 finalize 列入 resolvedOutstandingItemIds。";

function createTrackedProject() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-next-steps-rewrite-"));
  tempDirs.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Next steps rewrite fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, root, projectId: project.id };
}

type FinalizeResult = ReturnType<WorkIntelligenceStore["finalizeSession"]>;
type Finalized = Extract<FinalizeResult, { outcome: "finalized" }>;

function save(
  store: WorkIntelligenceStore,
  root: string,
  key: string,
  nextSteps: string[],
  options: {
    inProgress?: boolean;
    resolved?: string[];
    superseded?: string[];
    completedAt?: string;
  } = {},
): Finalized {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: key,
    title: key,
    summary: `Fictional summary for ${key}.`,
    changedFiles: [],
    verification: options.inProgress ? { status: "in_progress" } : { status: "passed" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
    ...(options.resolved ? { resolvedOutstandingItemIds: options.resolved } : {}),
    ...(options.superseded ? { supersededOutstandingItemIds: options.superseded } : {}),
    ...(options.completedAt ? { completedAt: options.completedAt } : {}),
  });
  if (result.outcome !== "finalized") throw new Error(`Expected finalized, received ${result.outcome}.`);
  return result;
}

function allItems(store: WorkIntelligenceStore, projectId: string): OutstandingItem[] {
  return (["pending", "completed", "not_needed"] as const).flatMap((status) => {
    const result = store.listOutstandingItems({ projectId, status, pageSize: 0 });
    if (result.outcome !== "outstanding_items") throw new Error("Expected outstanding items.");
    return result.items;
  });
}

function itemsBySession(store: WorkIntelligenceStore, projectId: string, sessionId: string): OutstandingItem[] {
  return allItems(store, projectId).filter((item) => item.sourceSessionId === sessionId);
}

function itemByText(store: WorkIntelligenceStore, projectId: string, text: string, status?: string): OutstandingItem {
  const item = allItems(store, projectId).find(
    (candidate) => candidate.text === text && (!status || candidate.status === status),
  );
  if (!item) throw new Error(`Expected outstanding item: ${text}`);
  return item;
}

function events(store: WorkIntelligenceStore, projectId: string) {
  return store.exportProjectData({ projectIds: [projectId] }).tables.outstanding_item_events;
}

function receiptFields(result: Finalized) {
  return {
    resolvedOutstandingItemIds: result.resolvedOutstandingItemIds,
    supersededOutstandingItemIds: result.supersededOutstandingItemIds,
    outstandingItemWarnings: result.outstandingItemWarnings,
    nextStepsRewrite: result.nextStepsRewrite,
  };
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("finalize completing a start record whose nextSteps are removed", () => {
  it("completes listed items, keeps unlisted ones not_needed, reports no warning, and replays the same receipt", () => {
    const { store, root, projectId } = createTrackedProject();
    const start = save(store, root, "rewrite-main", ["Ship the parser", "Drop the legacy path"], { inProgress: true });
    const first = itemByText(store, projectId, "Ship the parser");
    const second = itemByText(store, projectId, "Drop the legacy path");

    const done = save(store, root, "rewrite-main", [], { resolved: [first.id] });

    expect(done.session.id).toBe(start.session.id);
    expect(done.outstandingItemWarnings).toBeUndefined();
    expect(done.resolvedOutstandingItemIds).toEqual([first.id]);
    expect(done.nextStepsRewrite).toEqual({ notNeededIds: [second.id], message: REWRITE_MESSAGE });
    const stored = itemsBySession(store, projectId, start.session.id);
    expect(stored.find((item) => item.id === first.id)).toMatchObject({
      status: "completed",
      closedBy: "later_session",
    });
    expect(stored.find((item) => item.id === second.id)).toMatchObject({
      status: "not_needed",
      closedBy: "source_session",
    });
    const completion = events(store, projectId).find(
      (event) => event.item_id === first.id && event.to_status === "completed",
    );
    expect(completion).toMatchObject({ actor_session_id: start.session.id, source: "agent" });

    const eventsBefore = events(store, projectId);
    const retry = save(store, root, "rewrite-main", [], { resolved: [first.id] });
    expect(retry.duplicate).toBe(true);
    expect(receiptFields(retry)).toEqual(receiptFields(done));
    expect(events(store, projectId)).toEqual(eventsBefore);
  });

  it("keeps items held by a cleanup request pending, warns held_by_cleanup, and leaves them out of notNeededIds", () => {
    const { store, root, projectId } = createTrackedProject();
    const start = save(store, root, "rewrite-held", ["Held obligation", "Held and listed obligation"], {
      inProgress: true,
    });
    const unlisted = itemByText(store, projectId, "Held obligation");
    const listed = itemByText(store, projectId, "Held and listed obligation");
    const request = store.createOutstandingCleanupRequest({ projectId, idempotencyKey: "rewrite-held-request" });
    if (request.outcome !== "outstanding_cleanup_request_created") throw new Error("Expected cleanup request.");

    const done = save(store, root, "rewrite-held", [], { resolved: [listed.id] });

    const stored = itemsBySession(store, projectId, start.session.id);
    expect(stored.map((item) => item.status)).toEqual(["pending", "pending"]);
    expect(done.outstandingItemWarnings?.reasons).toEqual([
      { id: listed.id, list: "resolvedOutstandingItemIds", code: "held_by_cleanup", requestId: request.request.id },
    ]);
    expect(done.nextStepsRewrite).toBeUndefined();
    expect(stored.map((item) => item.id).sort()).toEqual([listed.id, unlisted.id].sort());
  });

  it("completes the old item and creates a new pending one when a similar nextStep reappears", () => {
    const { store, root, projectId } = createTrackedProject();
    const start = save(store, root, "rewrite-similar", ["Migrate the billing parser to the new schema"], {
      inProgress: true,
    });
    const old = itemByText(store, projectId, "Migrate the billing parser to the new schema");

    const done = save(store, root, "rewrite-similar", ["Migrate the billing parser to the new schema, phase two"], {
      resolved: [old.id],
    });

    expect(done.outstandingItemWarnings).toBeUndefined();
    expect(done.nextStepsRewrite).toBeUndefined();
    const stored = itemsBySession(store, projectId, start.session.id);
    expect(stored).toHaveLength(2);
    expect(stored.find((item) => item.id === old.id)).toMatchObject({ status: "completed" });
    expect(stored.find((item) => item.id !== old.id)).toMatchObject({
      text: "Migrate the billing parser to the new schema, phase two",
      status: "pending",
    });
  });

  it("does not close a similar new nextStep when the own old item is listed as superseded", () => {
    const { store, root, projectId } = createTrackedProject();
    const start = save(store, root, "rewrite-superseded", ["Migrate the billing parser to the new schema"], {
      inProgress: true,
    });
    const old = itemByText(store, projectId, "Migrate the billing parser to the new schema");

    const done = save(store, root, "rewrite-superseded", ["Migrate the billing parser to the new schema, phase two"], {
      superseded: [old.id],
    });

    const stored = itemsBySession(store, projectId, start.session.id);
    expect(stored.find((item) => item.id === old.id)).toMatchObject({ status: "not_needed" });
    expect(stored.find((item) => item.id !== old.id)).toMatchObject({ status: "pending" });
    expect(done.supersededOutstandingItemIds).toEqual([]);
    expect(done.nextStepsRewrite?.notNeededIds).toEqual([old.id]);

    const retry = save(store, root, "rewrite-superseded", ["Migrate the billing parser to the new schema, phase two"], {
      superseded: [old.id],
    });
    expect(retry.supersededOutstandingItemIds).toEqual(done.supersededOutstandingItemIds);
    expect(retry.nextStepsRewrite).toEqual(done.nextStepsRewrite);
  });

  it("completes own start-record items and another Session's old items listed together", () => {
    const { store, root, projectId } = createTrackedProject();
    const other = save(store, root, "rewrite-other", ["Another Session's old obligation"], {
      completedAt: "2026-01-01T00:00:00.000Z",
    });
    const start = save(store, root, "rewrite-mixed", ["Own start obligation"], { inProgress: true });
    const own = itemByText(store, projectId, "Own start obligation");
    const foreign = itemByText(store, projectId, "Another Session's old obligation");

    const done = save(store, root, "rewrite-mixed", [], { resolved: [own.id, foreign.id] });

    expect(done.resolvedOutstandingItemIds).toEqual(expect.arrayContaining([own.id, foreign.id]));
    expect(done.outstandingItemWarnings).toBeUndefined();
    expect(itemsBySession(store, projectId, start.session.id)[0]).toMatchObject({ status: "completed" });
    expect(itemsBySession(store, projectId, other.session.id)[0]).toMatchObject({ status: "completed" });
  });

  it("keeps the original rejection codes for ids that are really invalid", () => {
    const { store, root, projectId } = createTrackedProject();
    const start = save(store, root, "rewrite-invalid", ["Soon obsolete obligation"], { inProgress: true });
    const own = itemByText(store, projectId, "Soon obsolete obligation");
    const done = save(store, root, "rewrite-invalid", [], { resolved: [own.id] });
    expect(done.outstandingItemWarnings).toBeUndefined();

    const again = save(store, root, "rewrite-invalid-2", ["Next work"], { resolved: [own.id, "missing-item-id"] });

    expect(again.outstandingItemWarnings?.reasons).toEqual([
      { id: own.id, list: "resolvedOutstandingItemIds", code: "already_completed" },
      { id: "missing-item-id", list: "resolvedOutstandingItemIds", code: "not_found" },
    ]);
    expect(start.session.id).not.toBe(again.session.id);
  });

  it("leaves work_update_session_summary closing removed nextSteps as before without the finalize field", () => {
    const { store, root, projectId } = createTrackedProject();
    const finalized = save(store, root, "rewrite-summary", ["Keep this step", "Remove this step"]);
    const removed = itemByText(store, projectId, "Remove this step");

    const updated = store.updateSessionWorkSummary(
      {
        sessionId: finalized.session.id,
        idempotencyKey: "rewrite-summary-update",
        mode: "patch",
        workSummary: { nextSteps: ["Keep this step"] },
      },
      "web",
    );

    expect(updated).toMatchObject({
      outcome: "work_summary_updated",
      outstandingItems: { created: 0, retained: 1, reworded: 0, closed: 1 },
    });
    expect(JSON.stringify(updated)).not.toContain("closedIds");
    expect(itemByText(store, projectId, removed.text, "not_needed").id).toBe(removed.id);
  });
});
