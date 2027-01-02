// A request a file brought here as work of another computer: it is listed, and nothing here acts on it or waits for it.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 9));
});
afterEach(() => {
  vi.useRealTimers();
  for (const step of undo.splice(0).reverse()) step();
});

const wait = (ms = 60_000) => vi.setSystemTime(Date.now() + ms);

function open() {
  const parent = makeTemporaryDirectory("wi-elsewhere-");
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  undo.push(() => store.close());
  return { store, root, db: (store as unknown as { db: DatabaseSync }).db };
}

/** One request of each kind, made and taken up on another computer, on this one after an import. */
function imported() {
  const home = open();
  const project = home.store.addProject("Fictional Orchard", home.root);
  home.store.updateProject(project.id, { status: "tracked" });
  for (const n of [1, 2]) {
    wait();
    home.store.finalizeSession({
      projectRoot: home.root,
      idempotencyKey: `session-${n}`,
      title: `Fictional work ${n}`,
      summary: "Fictional summary.",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      workSummary: {
        outcomes: [],
        scope: [],
        verification: [],
        decisions: [{ text: `Fictional choice ${n}.`, origin: "agent_autonomous" }],
        nextSteps: [`Fictional step ${n}.`],
      },
    });
  }
  wait();
  const review = home.store.requestAgentReview({ projectRoot: home.root });
  const cleanup = home.store.requestOutstandingCleanup({ projectRoot: home.root });
  const candidates = home.store.requestKnowledgeCandidates(home.root);
  if (!("request" in review) || !("request" in cleanup) || !("request" in candidates))
    throw new Error([review, cleanup, candidates].map(({ outcome }) => outcome).join());
  home.store.getAgentReviewContext({ requestId: review.request.id });
  home.store.getKnowledgeCandidateContext({ requestId: candidates.request.id });
  const here = open();
  here.store.importProjectData({
    bundle: home.store.exportProjectData({ projectIds: [project.id] }),
    remap: [{ from: canonicalizeProjectRoot(home.root), to: canonicalizeProjectRoot(here.root) }],
  });
  here.store.updateProject(project.id, { status: "tracked" });
  return {
    ...here,
    projectId: project.id,
    ids: { review: review.request.id, cleanup: cleanup.request.id, candidates: candidates.request.id },
  };
}

const TABLES = ["agent_review_requests", "outstanding_cleanup_requests", "knowledge_candidate_requests"];
const statuses = (db: DatabaseSync) =>
  TABLES.map((table) => (db.prepare(`SELECT status FROM ${table}`).get() as { status: string }).status);

describe("a request in progress on another computer", () => {
  it.each(["one project", "every project"])(
    "is listed for %s, apart from the requests this one can work on",
    (scope) => {
      const { store, root, projectId, ids } = imported();
      const of = scope === "one project" ? { projectId } : {};
      expect(store.listAgentReviewRequests(of)).toMatchObject({ requests: [{ id: ids.review, status: "elsewhere" }] });
      expect(store.listOutstandingCleanupRequests(of)).toMatchObject({
        requests: [{ id: ids.cleanup, status: "elsewhere" }],
      });
      expect(store.listKnowledgeCandidates(scope === "one project" ? { projectRoot: root } : {})).toMatchObject({
        openRequests: [],
        elsewhereRequests: [{ id: ids.candidates, status: "elsewhere", projectId }],
      });
    },
  );

  it("stands beside a request made here", () => {
    const { store, root, ids } = imported();
    wait();
    const made = store.requestKnowledgeCandidates(root);
    if (made.outcome !== "knowledge_candidate_request") throw new Error(made.outcome);
    expect(made).toMatchObject({ duplicate: false });
    expect(store.requestAgentReview({ projectRoot: root })).toMatchObject({ duplicate: false });
    expect(store.requestOutstandingCleanup({ projectRoot: root })).toMatchObject({ duplicate: false });
    expect(store.listKnowledgeCandidates({ projectRoot: root })).toMatchObject({
      openRequests: [{ id: made.request.id, status: "pending" }],
      elsewhereRequests: [{ id: ids.candidates }],
    });
  });

  it("is in no reminder and never times out", () => {
    const { store, root, db } = imported();
    for (const later of [0, DAY_MS, 30 * DAY_MS]) {
      wait(later);
      const context = store.getContext(root);
      if (context.outcome !== "context") throw new Error(context.outcome);
      expect(context.pendingRequests).toMatchObject({ knowledgeCandidates: [], reportSynthesis: [] });
      expect(context.pendingRequests).not.toHaveProperty("outstandingCleanup");
      store.listKnowledgeCandidates({});
      store.listAgentReviewRequests({});
      expect(statuses(db)).toEqual(["elsewhere", "elsewhere", "elsewhere"]);
    }
  });

  it("refuses to be read for work, submitted to or cancelled, and says where it is in progress", () => {
    const { store, db, ids } = imported();
    const rows = () => JSON.stringify(TABLES.map((table) => db.prepare(`SELECT * FROM ${table}`).all()));
    const before = rows();
    const told = [
      store.getAgentReviewContext({ requestId: ids.review }),
      store.getKnowledgeCandidateContext({ requestId: ids.candidates }),
      store.submitKnowledgeCandidates({ requestId: ids.candidates, candidates: [] }),
      store.cancelKnowledgeCandidateRequest(ids.candidates),
      store.getOutstandingCleanupContext({ requestId: ids.cleanup }),
    ];
    for (const answer of told) {
      expect(answer).toMatchObject({
        outcome: "request_not_open",
        request: { status: "elsewhere" },
        reason: expect.stringMatching(/in progress on another computer/iu) as string,
      });
      expect(JSON.stringify(answer)).not.toMatch(/completed or cancelled|already completed/u);
    }
    const item = db
      .prepare("SELECT item_id FROM outstanding_cleanup_request_items WHERE request_id = ? LIMIT 1")
      .get(ids.cleanup) as { item_id: string };
    expect(
      store.submitOutstandingCleanupProposals({
        requestId: ids.cleanup,
        idempotencyKey: "fictional",
        examinedItemIds: [item.item_id],
        proposals: [],
      }),
    ).toMatchObject({ reason: "request_closed", hint: expect.stringContaining("另一台電腦") as string });
    expect(
      store.submitAgentReviewVerdicts({
        requestId: ids.review,
        idempotencyKey: "fictional",
        verdicts: [],
        complete: true,
      }),
    ).toMatchObject({ outcome: "rejected", reason: "request_not_open" });
    expect(store.cancelAgentReviewRequest(ids.review)).toMatchObject({ reason: "request_closed" });
    expect(store.cancelOutstandingCleanupRequest(ids.cleanup)).toMatchObject({ reason: "request_closed" });
    expect(rows()).toBe(before);
  });
});
