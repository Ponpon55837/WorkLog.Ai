import { copyFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openSnapshotFingerprints } from "../../packages/storage/src/outstanding-cleanup-service.js";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observeReads } from "../helpers/observe-reads.js";
import { useSequentialIds } from "../helpers/sequential-ids.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// 10 and 1,000 closed requests: the open request and its rows are the newest in both (useSequentialIds).
useSequentialIds();

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function open(path: string): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

function finalize(store: WorkIntelligenceStore, root: string, nextSteps: string[], resolved?: string[]) {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "held-session",
    title: "Held session",
    summary: "Fictional summary.",
    changedFiles: [],
    verification: resolved ? { status: "passed" } : { status: "in_progress" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
    completedAt: resolved ? "2026-01-02T00:00:00.000Z" : "2026-01-01T00:00:00.000Z",
    ...(resolved ? { resolvedOutstandingItemIds: resolved } : {}),
  });
  if (result.outcome !== "finalized") throw new Error(`Expected finalized, received ${result.outcome}.`);
  return result;
}

/**
 * A database file whose tracked project has a started Session with two pending items, both held by the project's open
 * cleanup request. Copies of one file share every ID, so the reads of two copies differ only by what is added to each.
 */
function heldFile() {
  const directory = makeTemporaryDirectory("work-intelligence-held-");
  directories.push(directory);
  const path = join(directory, "base.db");
  const { store } = open(path);
  const project = store.addProject("Held items", directory);
  store.updateProject(project.id, { status: "tracked" });
  finalize(store, directory, ["First obligation", "Second obligation"]);
  const items = store.listOutstandingItems({ projectId: project.id, status: "pending", pageSize: 0 });
  if (items.outcome !== "outstanding_items") throw new Error("Expected outstanding items.");
  const request = store.createOutstandingCleanupRequest({ projectId: project.id, idempotencyKey: "held-request" });
  if (request.outcome !== "outstanding_cleanup_request_created") throw new Error("Expected a cleanup request.");
  store.close();
  stores.splice(stores.indexOf(store), 1);
  return { directory, path, projectId: project.id, listed: items.items[0]!.id, requestId: request.request.id };
}

/** A copy of `file` with `closed` completed cleanup requests of the project added. */
function withClosed(file: ReturnType<typeof heldFile>, closed: number) {
  const path = join(file.directory, `closed-${closed}.db`);
  copyFileSync(file.path, path);
  const opened = open(path);
  const insert = opened.db.prepare(
    `INSERT INTO outstanding_cleanup_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
     VALUES (?, ?, ?, 'completed', ?, ?, 0)`,
  );
  for (let index = 0; index < closed; index += 1) {
    const at = new Date(Date.UTC(2025, 0, 1) + index * 60_000).toISOString();
    insert.run(`closed-${index}`, file.projectId, `closed-key-${index}`, at, at);
  }
  return opened;
}

/**
 * The Session's finalize on a copy of `file` with `closed` completed cleanup requests (`withClosed`): it resolves one
 * held item and drops both from nextSteps, so it runs every held-item check (the nextSteps rewrite's, the resolution's
 * and the rejection explanation's). Returns that finalize's reads of the cleanup requests.
 */
function heldFinalize(file: ReturnType<typeof heldFile>, closed: number) {
  const { store, db } = withClosed(file, closed);
  const { result, reads } = observeReads(db, () => finalize(store, file.directory, [], [file.listed]));
  expect(result.outstandingItemWarnings?.reasons).toEqual([
    { id: file.listed, list: "resolvedOutstandingItemIds", code: "held_by_cleanup", requestId: file.requestId },
  ]);
  expect(result.nextStepsRewrite).toBeUndefined();
  return reads.filter((read) => /outstanding_cleanup_requests/.test(read.sql));
}

describe("the items an open cleanup request holds", () => {
  it("are found through the project's one open request, by key", () => {
    const reads = heldFinalize(heldFile(), 10);
    expect(reads).toHaveLength(3);
    for (const read of reads) {
      expect(read.plan, read.sql).toMatch(
        /SEARCH r USING INDEX idx_outstanding_cleanup_active_project \(project_id=\?\)/,
      );
      expect(read.plan, read.sql).not.toMatch(/idx_outstanding_cleanup_requests_date|SCAN r\b/);
    }
  });

  // O(log N + the open request's rows): the closed requests are not in the index the checks read.
  it.runIf(vmStepsAvailable())("take the same steps behind 10 and 1,000 closed requests", () => {
    const file = heldFile();
    const few = heldFinalize(file, 10).map(({ sql, rows, vmSteps }) => ({ sql, rows, vmSteps }));
    const many = heldFinalize(file, 1_000).map(({ sql, rows, vmSteps }) => ({ sql, rows, vmSteps }));
    expect(few).toHaveLength(3);
    expect(many).toEqual(few);
  });

  // The other reads of the open requests: a new request's check for an open one, and the snapshot fingerprints the
  // stored-time hashes carry (stored-time-hashes.ts).
  it.runIf(vmStepsAvailable())(
    "are checked and fingerprinted in the same steps behind 10 and 1,000 closed requests",
    () => {
      const file = heldFile();
      const measure = (closed: number) => {
        const { store, db } = withClosed(file, closed);
        const { result, reads } = observeReads(db, () => {
          const created = store.createOutstandingCleanupRequest({
            projectId: file.projectId,
            idempotencyKey: "second",
          });
          return { created, fingerprints: openSnapshotFingerprints(db).size };
        });
        expect(result).toMatchObject({
          created: { outcome: "rejected", reason: "active_request_exists", requestId: file.requestId },
          fingerprints: 2,
        });
        return reads
          .filter((read) => /outstanding_cleanup_requests/.test(read.sql))
          .map(({ sql, plan, rows, vmSteps }) => ({ sql, plan, rows, vmSteps }));
      };
      const few = measure(10);
      expect(few.map((read) => read.plan).join("\n")).toMatch(
        /^SCAN r USING INDEX idx_outstanding_cleanup_active_project$/m,
      );
      expect(few.map((read) => read.plan).join("\n")).not.toMatch(/idx_outstanding_cleanup_requests_date|^SCAN r$/m);
      expect(measure(1_000)).toEqual(few);
    },
  );
});

/**
 * The open-status lists (#699 card 3a): a project has at most one open request (the unique partial index
 * `idx_outstanding_cleanup_active_project`), so a list filtered by an open status reads that index, one probe per
 * project, never the project's closed history.
 */
describe("the lists of pending cleanup requests", () => {
  /** The reads of the cleanup requests behind the Web list, the Agent list and the context by root, all pending. */
  function pendingReads(file: ReturnType<typeof heldFile>, closed: number) {
    const { store, db } = withClosed(file, closed);
    const { result, reads } = observeReads(db, () => ({
      web: store.listOutstandingCleanupRequests({ projectId: file.projectId, status: "pending", pageSize: 5 }),
      webAll: store.listOutstandingCleanupRequests({ status: "pending", pageSize: 5 }),
      agent: store.listOutstandingCleanupRequestsForAgent({ projectId: file.projectId, status: "pending" }),
      agentAll: store.listOutstandingCleanupRequestsForAgent({ status: "pending" }),
      context: store.getOutstandingCleanupContext({ projectRoot: file.directory }),
    }));
    expect(result.web).toMatchObject({ requests: [{ id: file.requestId }], pageInfo: { total: 1 } });
    expect(result.webAll).toMatchObject({ requests: [{ id: file.requestId }], pageInfo: { total: 1 } });
    expect(result.agent).toMatchObject({ items: [{ id: file.requestId }] });
    expect(result.agentAll).toMatchObject({ items: [{ id: file.requestId }] });
    expect(result.context).toMatchObject({ outcome: "outstanding_cleanup_context", request: { id: file.requestId } });
    return reads.filter(
      (read) => /FROM outstanding_cleanup_requests r\b|AS r\b/.test(read.sql) && /r\.status/.test(read.sql),
    );
  }

  it("read the project's open request by the unique partial index", () => {
    const reads = pendingReads(heldFile(), 10);
    expect(reads.length).toBeGreaterThanOrEqual(5);
    for (const read of reads) {
      expect(read.plan, read.sql).toMatch(/USING INDEX idx_outstanding_cleanup_active_project/);
      expect(read.plan, read.sql).not.toMatch(/idx_outstanding_cleanup_requests_date|SCAN r\b(?! USING)/);
    }
  });

  // O(log N) per project: the closed requests are not in the index the lists read.
  it.runIf(vmStepsAvailable())("take the same steps behind 10 and 1,000 closed requests", () => {
    const file = heldFile();
    const few = pendingReads(file, 10).map(({ sql, rows, vmSteps }) => ({ sql, rows, vmSteps }));
    const many = pendingReads(file, 1_000).map(({ sql, rows, vmSteps }) => ({ sql, rows, vmSteps }));
    expect(many).toEqual(few);
  });
});
