import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { SessionDecisionRecord, WorkSummaryDecisionOrigin } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { asRead } from "../helpers/submit-as-read.js";

const TEXT = "Prune the fictional trees in winter.";
const AUTO = "agent_autonomous";
const USER = "user_requested";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup(origin?: WorkSummaryDecisionOrigin) {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-decision-origin-"));
  tempDirs.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "finalize",
    title: "Fictional session",
    summary: "Fictional summary.",
    completedAt: "2026-10-01T09:00:00.000Z",
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [origin ? { text: TEXT, origin } : TEXT],
      verification: [],
      nextSteps: [],
    },
  });
  if (finalized.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  const sessionId = finalized.session.id;
  const db = (store as unknown as { db: DatabaseSync }).db;
  return { store, db, root, sessionId };
}

type Fixture = ReturnType<typeof setup>;

let writes = 0;

function rewrite(fixture: Fixture, origin?: WorkSummaryDecisionOrigin): void {
  const result = fixture.store.updateSessionWorkSummary(
    {
      sessionId: fixture.sessionId,
      idempotencyKey: `patch-${(writes += 1)}`,
      mode: "patch",
      workSummary: { decisions: [origin ? { text: TEXT, origin } : TEXT] },
    },
    "web",
  );
  if (result.outcome !== "work_summary_updated") throw new Error(`Expected an update, got ${result.outcome}.`);
}

function listed(fixture: Fixture, status: "all" | "pending"): SessionDecisionRecord[] {
  const result = fixture.store.listSessionDecisions({ projectRoot: fixture.root, status });
  if (result.outcome !== "session_decisions") throw new Error("Expected decision list.");
  return result.items;
}

function state(fixture: Fixture) {
  const [decision] = listed(fixture, "all");
  return {
    origin: decision!.origin,
    reviewStatus: decision!.reviewStatus,
    pending: listed(fixture, "pending").length,
  };
}

function review(fixture: Fixture, reviewStatus: "confirmed" | "rejected"): void {
  const [decision] = listed(fixture, "all");
  const result = fixture.store.reviewSessionDecision({
    decisionId: decision!.id,
    projectRoot: fixture.root,
    reviewStatus,
  });
  expect(result.outcome).toBe("session_decision_reviewed");
}

describe("correcting the origin of a Session decision (#604)", () => {
  it.each([undefined, USER] as const)("queues an unjudged %s decision corrected to autonomous", (origin) => {
    const fixture = setup(origin);
    rewrite(fixture, AUTO);
    expect(state(fixture)).toEqual({ origin: AUTO, reviewStatus: "pending", pending: 1 });
  });

  it("confirms an unreviewed autonomous decision corrected to user requested", () => {
    const fixture = setup(AUTO);
    rewrite(fixture, USER);
    expect(state(fixture)).toEqual({ origin: USER, reviewStatus: "confirmed", pending: 0 });
  });

  it.each(["confirmed", "rejected"] as const)("keeps a %s verdict through two corrections", (verdict) => {
    const fixture = setup(AUTO);
    review(fixture, verdict);
    rewrite(fixture, USER);
    expect(state(fixture)).toEqual({ origin: USER, reviewStatus: verdict, pending: 0 });
    rewrite(fixture, AUTO);
    expect(state(fixture)).toEqual({ origin: AUTO, reviewStatus: verdict, pending: 0 });
  });

  it("treats a decision whose Agent verdict was overturned as unjudged", () => {
    const fixture = setup(AUTO);
    const opened = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review" });
    if (opened.outcome !== "agent_review_request") throw new Error("Expected a request.");
    const { id: itemId } = listed(fixture, "all")[0]!;
    fixture.store.submitAgentReviewVerdicts(
      asRead(fixture.store, {
        requestId: opened.request.id,
        idempotencyKey: "verdict",
        verdicts: [{ itemKind: "decision", itemId, verdict: "confirm", reason: "Fictional." }],
      }),
    );
    const overturned = fixture.store.overturnAgentReview({
      projectRoot: fixture.root,
      itemKind: "decision",
      itemId,
      expectedRequestId: opened.request.id,
    });
    expect(overturned.outcome).toBe("agent_review_overturned");
    rewrite(fixture, USER);
    expect(state(fixture)).toEqual({ origin: USER, reviewStatus: "confirmed", pending: 0 });
    rewrite(fixture, AUTO);
    expect(state(fixture)).toEqual({ origin: AUTO, reviewStatus: "pending", pending: 1 });
  });

  it("keeps a rejection stored without a time", () => {
    const fixture = setup(AUTO);
    fixture.db.exec("UPDATE session_decisions SET review_status = 'rejected'");
    rewrite(fixture, USER);
    expect(state(fixture)).toEqual({ origin: USER, reviewStatus: "rejected", pending: 0 });
  });

  it("corrects through one editor save as well", () => {
    const fixture = setup();
    const edit = fixture.store.saveSessionEdits(
      {
        sessionId: fixture.sessionId,
        idempotencyKey: "edit",
        baseVersion: fixture.store.getSessionById(fixture.sessionId)!.writeRevision!,
        workSummary: { decisions: [{ text: TEXT, origin: AUTO }] },
      },
      "web",
    );
    expect(edit.outcome).toBe("session_edits_saved");
    expect(state(fixture)).toEqual({ origin: AUTO, reviewStatus: "pending", pending: 1 });
  });

  it("leaves the state alone while the recorded origin does not change", () => {
    const fixture = setup(AUTO);
    // As stored before reviewed_at recorded every verdict: judged, with no time.
    fixture.db.exec("UPDATE session_decisions SET review_status = 'rejected'");
    rewrite(fixture);
    rewrite(fixture, AUTO);
    expect(state(fixture)).toEqual({ origin: AUTO, reviewStatus: "rejected", pending: 0 });
  });

  it("skips the item of an open Agent review whose decision left the pending queue", () => {
    const fixture = setup(AUTO);
    const opened = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review" });
    if (opened.outcome !== "agent_review_request") throw new Error("Expected a request.");
    const [decision] = listed(fixture, "all");
    rewrite(fixture, USER);
    const submitted = fixture.store.submitAgentReviewVerdicts(
      asRead(fixture.store, {
        requestId: opened.request.id,
        idempotencyKey: "verdict",
        verdicts: [{ itemKind: "decision", itemId: decision!.id, verdict: "reject", reason: "Fictional." }],
      }),
    );
    expect(submitted).toMatchObject({ results: [{ outcome: "skipped_reviewed" }] });
    expect(state(fixture)).toEqual({ origin: USER, reviewStatus: "confirmed", pending: 0 });
  });
});
