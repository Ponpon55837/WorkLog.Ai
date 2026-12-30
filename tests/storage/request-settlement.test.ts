import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { asRead } from "../helpers/submit-as-read.js";

type Kind = "cleanup" | "review";

const KINDS: readonly Kind[] = ["cleanup", "review"];
const TABLES: Record<Kind, string> = { cleanup: "outstanding_cleanup_requests", review: "agent_review_requests" };
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
let day = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2033, 0, (day += 1), 9));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A project whose Sessions each hold one item of `kind`, with the steps a request of that kind goes through. */
function project(kind: Kind) {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-request-settlement-")));
  directories.push(parent);
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(parent, "data.db"));
  stores.push(store);
  buildProjections(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const projectId = store.addProject("Fictional project", root).id;
  store.updateProject(projectId, { status: "tracked" });
  let keys = 0;
  const tick = () => vi.setSystemTime(Date.now() + 60_000);
  const key = () => `settlement-${(keys += 1)}`;

  const session = (withItem = true): string => {
    tick();
    const text = `Item ${key()}`;
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key(),
      title: text,
      summary: "Fictional work.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: withItem && kind === "review" ? [{ text, origin: "agent_autonomous" }] : [],
        verification: [],
        nextSteps: withItem && kind === "cleanup" ? [text] : [],
      },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const open = (): string => {
    tick();
    if (kind === "cleanup") {
      const created = store.createOutstandingCleanupRequest({ projectId, idempotencyKey: key() });
      if (created.outcome !== "outstanding_cleanup_request_created") throw new Error(created.outcome);
      return created.request.id;
    }
    const created = store.requestAgentReview({ projectRoot: root, idempotencyKey: key() });
    if (created.outcome !== "agent_review_request" || created.duplicate) throw new Error(created.outcome);
    return created.request.id;
  };
  const decide = (requestId: string, sessionId: string): void => {
    tick();
    if (kind === "cleanup") {
      const { id } = db.prepare("SELECT id FROM outstanding_items WHERE source_session_id = ?").get(sessionId) as {
        id: string;
      };
      const result = store.submitOutstandingCleanupProposals({
        requestId,
        idempotencyKey: key(),
        examinedItemIds: [id],
        proposals: [],
      });
      expect(result.outcome).toBe("outstanding_cleanup_proposals_submitted");
      return;
    }
    const { id } = db.prepare("SELECT id FROM session_decisions WHERE session_id = ?").get(sessionId) as { id: string };
    const result = store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId,
        idempotencyKey: key(),
        verdicts: [{ itemKind: "decision", itemId: id, verdict: "confirm", reason: "Still holds." }],
      }),
    );
    expect(result.outcome).toBe("agent_review_verdicts_submitted");
  };
  const remove = (sessionId: string): string => {
    tick();
    expect(store.setSessionVoid({ sessionId, voided: true, reason: "Recorded by mistake." }).outcome).toBe(
      "session_void_updated",
    );
    tick();
    return store.deleteSession(sessionId).deletedAt;
  };
  const request = (id: string) => ({ ...db.prepare(`SELECT * FROM ${TABLES[kind]} WHERE id = ?`).get(id) });
  return { db, store, session, open, decide, remove, request };
}

describe.each(KINDS)("an open %s request whose items are deleted with their Session", (kind) => {
  it("completes when only concluded items are left", () => {
    const { store, session, open, decide, remove, request } = project(kind);
    const [first, second] = [session(), session()];
    const id = open();
    decide(id, first);
    expect(request(id).completed_at).toBeNull();
    const deletedAt = remove(second);

    expect(request(id)).toMatchObject({ status: "completed", completed_at: deletedAt, item_count: 2 });
    if (kind === "review") {
      expect(request(id).failure_reason).toBeNull();
      // The deletion's own transaction leaves the state of the pages behind, so no list is kept: a read makes it.
      expect(request(id).completion_pages_json).toBeNull();
      buildProjections(store);
      expect(store.listAgentReviewRequests({})).toMatchObject({ requests: [{ id, knowledgePages: [] }] });
    }
  });

  it("is cancelled when no item is left, so a new request can be made", () => {
    const { session, open, remove, request } = project(kind);
    const [first, second] = [session(), session()];
    const id = open();
    const before = request(id);
    remove(first);
    expect(request(id)).toEqual(before);
    const deletedAt = remove(second);

    expect(request(id)).toMatchObject({ status: "cancelled", completed_at: deletedAt });
    if (kind === "review") {
      expect(request(id).failure_reason).toContain("Session");
      expect(request(id).completion_pages_json).toBeNull();
    }
    session();
    const next = open();
    expect(next).not.toBe(id);
    expect(request(next).status).toBe("pending");
  });

  it("goes on without a concluded item that was deleted, and completes with the rest", () => {
    const { session, open, decide, remove, request } = project(kind);
    const sessions = [session(), session(), session()] as const;
    const id = open();
    decide(id, sessions[0]);
    const before = request(id);
    remove(sessions[0]);
    expect(request(id)).toEqual(before);
    decide(id, sessions[1]);
    expect(request(id)).toEqual(before);
    decide(id, sessions[2]);
    expect(request(id).status).toBe("completed");
  });

  it("is cancelled when its concluded items went first and the last open one follows", () => {
    const { session, open, decide, remove, request } = project(kind);
    const [first, second] = [session(), session()];
    const id = open();
    decide(id, first);
    remove(first);
    expect(request(id).completed_at).toBeNull();
    remove(second);
    expect(request(id).status).toBe("cancelled");
  });

  it("leaves a completed request as it was", () => {
    const { session, open, decide, remove, request } = project(kind);
    const [first, second] = [session(), session()];
    const id = open();
    decide(id, first);
    decide(id, second);
    const completed = request(id);
    expect(completed.status).toBe("completed");
    remove(first);
    remove(second);
    expect(request(id)).toEqual(completed);
  });

  it("counts its items and the concluded ones over the same rows, after it completed too", () => {
    const { store, session, open, decide, remove } = project(kind);
    const sessions = [session(), session(), session()] as const;
    const id = open();
    const counted = () => {
      if (kind === "cleanup") {
        const listed = store.listOutstandingCleanupRequests({});
        if (listed.outcome !== "outstanding_cleanup_requests") throw new Error(listed.outcome);
        const { itemCount, examinedCount } = listed.requests.find((request) => request.id === id)!;
        return [itemCount, examinedCount];
      }
      const listed = store.listAgentReviewRequests({});
      if (listed.outcome !== "agent_review_requests") throw new Error(listed.outcome);
      const { itemCount, decisionCount, appliedCount } = listed.requests.find((request) => request.id === id)!;
      expect(itemCount).toBe(decisionCount);
      return [itemCount, appliedCount];
    };
    decide(id, sessions[0]);
    expect(counted()).toEqual([3, 1]);
    remove(sessions[0]);
    expect(counted()).toEqual([2, 0]);
    decide(id, sessions[1]);
    decide(id, sessions[2]);
    expect(counted()).toEqual([2, 2]);
    remove(sessions[1]);
    expect(counted()).toEqual([1, 1]);
  });

  it("is not touched by a Session that holds none of its items", () => {
    const { session, open, remove, request } = project(kind);
    const other = session(false);
    session();
    const id = open();
    const before = request(id);
    remove(other);
    expect(request(id)).toEqual(before);
  });
});

it("a failed review is open as well: deleting its last item cancels it", () => {
  const { db, session, open, remove, request } = project("review");
  const only = session();
  const id = open();
  db.prepare("UPDATE agent_review_requests SET status = 'failed', failure_reason = 'x' WHERE id = ?").run(id);
  remove(only);
  expect(request(id).status).toBe("cancelled");
});
