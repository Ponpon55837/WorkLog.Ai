import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import * as reminder from "../../packages/storage/src/knowledge-page-reminder.js";
import { currentDataRevision } from "../../packages/storage/src/session-receipt.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { factsFingerprint } from "../helpers/facts-fingerprint.js";

vi.mock("../../packages/storage/src/knowledge-page-reminder.js", { spy: true });

// The reminders of a finalize are read after its commit, and a failed lookup only leaves its reminder out: the answer
// does not tell "none" from "not looked up". What makes that safe is held here: the same request sent again under its
// idempotencyKey looks them up again and writes no fact; derived data is caught up at most once.

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const CLIENT = { agentClient: "fictional-agent" };
const PATH = "src/lease.ts";
const REMINDERS = [
  "knowledgePageMaintenanceHint",
  "continuedOutstandingItems",
  "relatedOutstandingItems",
  "knowledgeToReview",
  "knowledgeToReviewTotal",
  "unreportedKnowledge",
] as const;

function world() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-reminders-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  const project = store.addProject("Fictional Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  buildProjections(store);
  const finalize = (key: string, nextSteps: string[] = [], overrides: Partial<FinalizeSessionInput> = {}) => {
    vi.setSystemTime(Date.now() + 60_000);
    const result = store.finalizeSession(
      {
        projectRoot: root,
        idempotencyKey: key,
        title: `Orbit cache lock ${key}`,
        summary: `Synthetic ${key}.`,
        workSummary: { outcomes: ["Orbit cache lock"], scope: [], decisions: [], verification: [], nextSteps },
        changedFiles: [PATH],
        verification: { status: "passed" },
        ...overrides,
      },
      CLIENT,
    );
    if (result.outcome !== "finalized") throw new Error(`Expected finalize, got ${result.outcome}.`);
    return result;
  };
  const knowledge = (key: string, appliesTo: string[]) => {
    vi.setSystemTime(Date.now() + 60_000);
    const result = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: key,
        kind: "gotcha",
        title: `Orchard rule ${key}`,
        body: "Prune before the frost.",
        appliesTo,
      },
      "agent",
    );
    if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
    return result.knowledge.id;
  };
  return { root, store, project, finalize, knowledge };
}

it("a request sent again under its idempotencyKey looks its reminders up again and writes no fact", () => {
  const { root, store, project, finalize, knowledge } = world();
  const parent = finalize("parent", ["Verify the Orbit cache lock"]).session;
  finalize("neighbour", ["Document the Orbit cache lock"]);
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: "pitfalls" });
  const context = store.getKnowledgePageContext({ projectRoot: root, slug: "pitfalls" });
  if (context.outcome !== "knowledge_page_context") throw new Error("Expected a page context.");
  store.saveKnowledgePage({
    projectRoot: root,
    slug: "pitfalls",
    idempotencyKey: "page",
    sections: [{ heading: "Lease", content: "Synthetic.", sourceSessionIds: [parent.id] }],
    reviewToken: context.reviewToken,
  });
  for (const key of ["one", "two"]) finalize(key);
  knowledge("covers-the-change", [PATH]);
  const read = knowledge("read-not-reported", ["docs/**"]);
  const startedAt = new Date(Date.now()).toISOString();
  vi.setSystemTime(Date.now() + 60_000);
  store.recordAgentRead({
    tool: "work_get_context",
    ...CLIENT,
    projectId: project.id,
    result: { items: [{ id: read, projectId: project.id, kind: "gotcha", title: "full", body: "Body." }] },
    now: new Date(Date.now()).toISOString(),
  });

  const request = { startedAt, parentSessionId: parent.id };
  const failing = vi.spyOn(reminder, "somePageWaits").mockImplementation(() => {
    throw new Error("Synthetic lookup failure");
  });
  const first = finalize("child", [], request);
  failing.mockRestore();
  // The lookup that failed reads as "none": the write stands and nothing in the answer says otherwise.
  expect(first.duplicate).toBe(false);
  expect(REMINDERS.filter((key) => first[key] !== undefined)).toEqual(REMINDERS.slice(1));
  expect(JSON.stringify(first)).not.toContain("Synthetic lookup failure");

  const db = (store as unknown as { db: DatabaseSync }).db;
  const changes = () => (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
  const revision = currentDataRevision(db);
  const facts = factsFingerprint(db);
  const again = finalize("child", [], request);
  expect(again.duplicate).toBe(true);
  expect(currentDataRevision(db)).toBe(revision);
  expect(factsFingerprint(db)).toEqual(facts);
  const caughtUp = changes();
  expect(finalize("child", [], request)).toEqual(again);
  expect(changes()).toBe(caughtUp);
  expect(again.session.id).toBe(first.session.id);
  // The one that failed is there now, and the two that read Knowledge are the same.
  expect(again.knowledgePageMaintenanceHint).toBe(reminder.PAGE_WAITS_HINT);
  expect(again.knowledgeToReview).toEqual(first.knowledgeToReview);
  expect(again.knowledgeToReviewTotal).toBe(first.knowledgeToReviewTotal);
  expect(again.unreportedKnowledge).toEqual(first.unreportedKnowledge);
  expect(first.continuedOutstandingItems?.total).toBe(1);
  expect(again.continuedOutstandingItems).toEqual(first.continuedOutstandingItems);
  expect(again.relatedOutstandingItems).toEqual(first.relatedOutstandingItems);
});

// The related list holds five and is chosen by words, so it cannot stand in for the continued one.
it("says again every pending item of the work it continues, however many", () => {
  const { finalize } = world();
  const steps = Array.from({ length: 12 }, (_, index) => `Fictional chore number ${index + 1}`);
  const parent = finalize("parent", steps).session;
  const first = finalize("child", [], { parentSessionId: parent.id });
  const again = finalize("child", [], { parentSessionId: parent.id });
  expect(first.continuedOutstandingItems?.total).toBe(12);
  expect(again.continuedOutstandingItems).toEqual(first.continuedOutstandingItems);
});

it("says nothing of a link the request does not name or that was removed since", () => {
  const { store, finalize } = world();
  const parent = finalize("parent", ["Fictional chore"]).session;
  const other = finalize("other", ["Another fictional chore"]).session;
  const request = { parentSessionId: parent.id };
  const child = finalize("child", [], request).session;
  store.linkSessions({ sessionId: child.id, relatedSessionId: other.id, relation: "related", linked: true }, "agent");
  expect(finalize("child", [], request).continuedOutstandingItems?.total).toBe(1);
  store.linkSessions(
    { sessionId: child.id, relatedSessionId: parent.id, relation: "continues", linked: false },
    "agent",
  );
  expect(finalize("child", [], request).continuedOutstandingItems).toBeUndefined();
});
