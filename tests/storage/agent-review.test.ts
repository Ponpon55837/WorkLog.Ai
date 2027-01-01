import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentReviewRequest, SubmitAgentReviewVerdictsResult } from "../../packages/core/src/index.js";
import { replaceSessionDecisions } from "../../packages/storage/src/session-decision-service.js";
import { KnowledgeService } from "../../packages/storage/src/knowledge-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { refusal } from "../../packages/storage/src/policy-helper.js";
import { everyProject } from "../helpers/every-project.js";
import { liveSourceReads } from "../helpers/live-source-reads.js";
import { asRead, type UnreadVerdict } from "../helpers/submit-as-read.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];
const BASE_TIME = "2026-10-01T09:00:00.000Z";

interface Fixture {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  root: string;
  projectId: string;
}

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function trackedProject(store: WorkIntelligenceStore, name: string): { root: string; projectId: string } {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-agent-review-"));
  tempDirs.push(root);
  const project = store.addProject(name, root);
  store.updateProject(project.id, { status: "tracked" });
  return { root, projectId: project.id };
}

function setup(): Fixture {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  buildProjections(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db, ...trackedProject(store, "Orchard") };
}

function finalize(
  fixture: Pick<Fixture, "store" | "root">,
  key: string,
  decisions: string[],
  completedAt = BASE_TIME,
): { sessionId: string; decisionIds: string[] } {
  const result = fixture.store.finalizeSession({
    projectRoot: fixture.root,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: `Fictional summary for ${key}.`,
    completedAt,
    workSummary: {
      outcomes: [`Outcome of ${key}`],
      scope: [],
      decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" as const })),
      verification: [],
      nextSteps: [],
    },
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  const detail = fixture.store.getSessionDetail(result.session.id);
  return { sessionId: result.session.id, decisionIds: (detail?.decisions ?? []).map((decision) => decision.id) };
}

function proposeCandidate(fixture: Fixture, sourceSessionId: string, title: string): string {
  const request = fixture.store.requestKnowledgeCandidates(fixture.root);
  if (request.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
  const submitted = fixture.store.submitKnowledgeCandidates({
    requestId: request.request.id,
    candidates: [
      {
        sourceSessionId,
        kind: "gotcha",
        title,
        body: `${title} body.`,
        appliesTo: ["src/orchard/**"],
        rationale: "The handoff describes the failure and its fix.",
      },
    ],
  });
  if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Expected submitted candidates.");
  return submitted.candidates[0]!.id;
}

function openReview(fixture: Fixture, key = "review-1"): AgentReviewRequest {
  const result = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: key });
  if (result.outcome !== "agent_review_request") throw new Error(`Expected a request, received ${result.outcome}.`);
  return result.request;
}

type ContextPage = Extract<
  ReturnType<WorkIntelligenceStore["getAgentReviewContext"]>,
  { outcome: "agent_review_context" }
>;

/** Every page of a request's context, following `completeness.nextCursor` from a read without one. */
function contextPages(fixture: Fixture, input: { requestId?: string; projectRoot?: string }): ContextPage[] {
  const pages: ContextPage[] = [];
  let cursor: string | undefined;
  do {
    const page = fixture.store.getAgentReviewContext({ ...input, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "agent_review_context") throw new Error(`Expected context, received ${page.outcome}.`);
    pages.push(page);
    cursor =
      page.completeness.state === "partial" && "nextCursor" in page.completeness
        ? page.completeness.nextCursor
        : undefined;
  } while (cursor);
  return pages;
}

function submitted(
  fixture: Fixture,
  requestId: string,
  verdicts: UnreadVerdict[],
  key = "submit-1",
  complete?: boolean,
): Extract<SubmitAgentReviewVerdictsResult, { outcome: "agent_review_verdicts_submitted" }> {
  const result = fixture.store.submitAgentReviewVerdicts(
    asRead(fixture.store, {
      requestId,
      idempotencyKey: key,
      verdicts,
      ...(complete === undefined ? {} : { complete }),
    }),
  );
  if (result.outcome !== "agent_review_verdicts_submitted")
    throw new Error(`Expected a submission, got ${result.outcome}.`);
  return result;
}

function listedRequests(
  fixture: Fixture,
  input: Parameters<WorkIntelligenceStore["listAgentReviewRequests"]>[0] = {},
): AgentReviewRequest[] {
  const result = fixture.store.listAgentReviewRequests(input);
  if (result.outcome !== "agent_review_requests") throw new Error("Expected a request list.");
  return result.requests;
}

function decisionVerdict(
  itemId: string,
  verdict: "confirm" | "reject" | "promote",
  extra: Partial<Extract<UnreadVerdict, { itemKind: "decision" }>> = {},
): UnreadVerdict {
  return { itemKind: "decision", itemId, verdict, reason: `Fictional reason for ${verdict}.`, ...extra };
}

function promoteDraft(title: string) {
  return { kind: "decision" as const, title, body: `${title} body.` };
}

describe("Agent review requests", () => {
  it("snapshots pending Agent decisions and proposed candidates, and reuses the open request", () => {
    const fixture = setup();
    const { sessionId } = finalize(fixture, "a", ["Use the shared crate cache", "Pin the base image"]);
    proposeCandidate(fixture, sessionId, "Cache keys include the lockfile");

    const created = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-1" });
    expect(created).toMatchObject({
      outcome: "agent_review_request",
      duplicate: false,
      request: {
        status: "pending",
        itemCount: 3,
        omittedCount: 0,
        decisionCount: 2,
        candidateCount: 1,
        appliedCount: 0,
        skippedCount: 0,
        openCount: 3,
      },
    });

    const sameKey = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-1" });
    const otherKey = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-2" });
    const web = fixture.store.createAgentReviewRequest({ projectId: fixture.projectId, idempotencyKey: "review-3" });
    for (const result of [sameKey, otherKey, web]) {
      expect(result).toMatchObject({ outcome: "agent_review_request", duplicate: true });
    }
    expect(fixture.store.listAgentReviewRequests({ projectId: fixture.projectId })).toMatchObject({
      outcome: "agent_review_requests",
      requests: [{ itemCount: 3 }],
    });
  });

  it("answers agent_review_not_needed when nothing waits for an Agent", () => {
    const fixture = setup();
    expect(fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-1" })).toMatchObject({
      outcome: "agent_review_not_needed",
      projectId: fixture.projectId,
    });
    expect(listedRequests(fixture)).toEqual([]);
  });

  it("rejects an idempotency key already used for another project", () => {
    const first = setup();
    finalize(first, "a", ["Keep one lockfile"]);
    openReview(first, "shared-key");
    const other = trackedProject(first.store, "Meadow");
    finalize({ store: first.store, root: other.root }, "b", ["Rename the module"]);
    expect(first.store.requestAgentReview({ projectRoot: other.root, idempotencyKey: "shared-key" })).toEqual({
      outcome: "rejected",
      reason: "idempotency_conflict",
    });
  });

  it("skips untracked projects", () => {
    const fixture = setup();
    fixture.store.updateProject(fixture.projectId, { status: "paused" });
    expect(fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-1" })).toMatchObject({
      outcome: "skipped",
    });
  });

  it("leaves out decisions of voided Sessions and decisions a person already reviewed", () => {
    const fixture = setup();
    const kept = finalize(fixture, "kept", ["Keep this decision", "Review this by hand"]);
    const voided = finalize(fixture, "voided", ["Voided decision"]);
    fixture.store.reviewSessionDecision({
      decisionId: kept.decisionIds[1]!,
      projectRoot: fixture.root,
      reviewStatus: "confirmed",
    });
    fixture.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(BASE_TIME, voided.sessionId);
    const request = openReview(fixture);
    expect(request.itemCount).toBe(1);
    const context = fixture.store.getAgentReviewContext({ requestId: request.id });
    expect(context).toMatchObject({ items: [{ id: kept.decisionIds[0] }] });
  });

  it("names what a candidate overlaps where nobody can read it, and gives the rest of it", () => {
    const fixture = setup();
    const candidate = proposeCandidate(fixture, finalize(fixture, "source", []).sessionId, "Pin the ladder");
    fixture.db.prepare("UPDATE knowledge_candidates SET overlaps_json = '[7]' WHERE id = ?").run(candidate);
    const [page] = contextPages(fixture, { requestId: openReview(fixture).id });
    expect(page!.items).toMatchObject([
      { id: candidate, state: "open", title: "Pin the ladder", overlaps: [], unreadable: ["overlaps"] },
    ]);
  });

  it("persists how many eligible items the 500 item cap left out", () => {
    const fixture = setup();
    const { sessionId } = finalize(fixture, "a", ["Seed decision"]);
    const insert = fixture.db.prepare(
      `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
       VALUES (?, ?, ?, ?, ?, 'agent_autonomous', 'pending')`,
    );
    for (let index = 1; index <= 504; index += 1) {
      insert.run(`bulk-${index}`, sessionId, fixture.projectId, index, `Bulk decision ${index}`);
    }
    const created = fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "review-1" });
    expect(created).toMatchObject({ duplicate: false, remaining: 5, request: { itemCount: 500, omittedCount: 5 } });
    expect(listedRequests(fixture, { projectId: fixture.projectId })[0]).toMatchObject({
      itemCount: 500,
      omittedCount: 5,
      decisionCount: 500,
    });
  });
});

describe("Agent review context", () => {
  it("claims the request and describes each open item with its Session and Knowledge", () => {
    const fixture = setup();
    const { sessionId, decisionIds } = finalize(fixture, "a", ["Use the shared crate cache", "Pin the base image"]);
    const candidateId = proposeCandidate(fixture, sessionId, "Cache keys include the lockfile");
    const request = openReview(fixture);

    const context = fixture.store.getAgentReviewContext({ requestId: request.id });
    if (context.outcome !== "agent_review_context") throw new Error("Expected context.");
    expect(context.request.status).toBe("processing");
    expect(context.request.startedAt).toBeDefined();
    expect(context.items.map((item) => [item.itemKind, item.id, item.state])).toEqual([
      ["decision", decisionIds[0], "open"],
      ["decision", decisionIds[1], "open"],
      ["candidate", candidateId, "open"],
    ]);
    expect(context.items[0]).toMatchObject({ text: "Use the shared crate cache", sourceSessionId: sessionId });
    expect(context.items[0]).not.toHaveProperty("sourceSession");
    expect(context.sessions).toEqual([
      {
        id: sessionId,
        title: "Session a",
        completedAt: BASE_TIME,
        checkout: "unknown",
        outcomes: ["Outcome of a"],
        otherDecisions: [],
      },
    ]);
    expect(context.items[2]).toMatchObject({ title: "Cache keys include the lockfile", kind: "gotcha" });
    expect(context.existingKnowledge).toEqual({});
    expect(context.completeness).toEqual({ state: "complete" });
    expect(context.truncated).toBe(false);
    expect(JSON.stringify(context).length).toBeLessThanOrEqual(24_000);
  });

  it("gives the start of the summary for a Session that stores no outcome and no decision, and never splits an emoji", () => {
    const fixture = setup();
    const { sessionId } = finalize(fixture, "a", []);
    proposeCandidate(fixture, sessionId, "Candidate title");
    openReview(fixture);
    const store = (sections: object, summary: string, title = "Session a") =>
      fixture.db
        .prepare("UPDATE sessions SET work_summary_json = ?, summary = ?, title = ? WHERE id = ?")
        .run(JSON.stringify(sections), summary, title, sessionId);
    const read = () => {
      const [context] = contextPages(fixture, { projectRoot: fixture.root });
      return { session: context!.sessions[0]!, truncated: context!.truncated };
    };
    const empty = { checkout: "unknown", outcomes: [], otherDecisions: [] };
    for (const sections of [{ scope: ["Scope."] }, { verification: ["Checked."] }, { nextSteps: ["Next."] }, {}]) {
      store(sections, "All in here.");
      const { session, truncated } = read();
      expect(session).toEqual({
        ...empty,
        id: sessionId,
        title: "Session a",
        completedAt: BASE_TIME,
        summary: "All in here.",
      });
      expect(truncated).toBe(false);
    }
    store({ scope: ["Scope."] }, `${"s".repeat(238)}😀😀`, `${"t".repeat(159)}😀`);
    expect(read()).toMatchObject({
      session: {
        ...empty,
        title: `${"t".repeat(159)}…`,
        titleTruncated: true,
        summary: `${"s".repeat(238)}…`,
        summaryTruncated: true,
      },
      truncated: true,
    });
    // A cut summary is enough for the page to say that something was cut.
    store({}, "s".repeat(241));
    expect(read()).toMatchObject({ session: { summaryTruncated: true }, truncated: true });
    for (const sections of [{ outcomes: ["Kept."] }, { decisions: ["Kept."] }]) {
      store(sections, "Not needed.");
      expect(read().session).not.toHaveProperty("summary");
    }
  });

  it("lists each source Session once for the items of a page, with the decisions not shown as items", () => {
    const fixture = setup();
    const first = finalize(fixture, "a", ["Decision one", "Decision two"]);
    const second = finalize(fixture, "b", ["Decision three"]);
    const candidateId = proposeCandidate(fixture, first.sessionId, "Candidate title");
    fixture.db.prepare("DELETE FROM session_decisions WHERE id = ?").run(first.decisionIds[1]!);
    fixture.db
      .prepare(
        `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
         VALUES ('extra', ?, ?, 9, 'Reviewed elsewhere', 'agent_autonomous', 'confirmed')`,
      )
      .run(first.sessionId, fixture.projectId);
    openReview(fixture);

    const context = fixture.store.getAgentReviewContext({ projectRoot: fixture.root });
    if (context.outcome !== "agent_review_context") throw new Error("Expected context.");
    expect(context.items.map((item) => item.sourceSessionId).sort()).toEqual(
      [first.sessionId, first.sessionId, second.sessionId].sort(),
    );
    expect(context.items.some((item) => item.id === candidateId)).toBe(true);
    expect(context.sessions.map((session) => session.id).sort()).toEqual([first.sessionId, second.sessionId].sort());
    expect(context.sessions.find((session) => session.id === first.sessionId)!.otherDecisions).toEqual([
      "Reviewed elsewhere",
    ]);
  });

  it.each([
    [5, false],
    [6, true],
  ])("counts %i decisions outside the page next to three on it as truncated: %s", (outside, flagged) => {
    const fixture = setup();
    const { sessionId } = finalize(fixture, "a", ["On page 0", "On page 1", "On page 2"]);
    const insert = fixture.db.prepare(
      `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
       VALUES (?, ?, ?, ?, ?, 'agent_autonomous', 'confirmed')`,
    );
    for (let index = 0; index < outside; index += 1) {
      insert.run(`outside-${index}`, sessionId, fixture.projectId, 10 + index, `Outside ${index}`);
    }
    openReview(fixture);

    const context = fixture.store.getAgentReviewContext({ projectRoot: fixture.root });
    if (context.outcome !== "agent_review_context") throw new Error("Expected context.");
    const session = context.sessions[0]!;
    expect(session.otherDecisions).toHaveLength(5);
    expect(session.otherDecisions.every((text) => text.startsWith("Outside"))).toBe(true);
    expect(session.otherDecisionsTruncated ?? false).toBe(flagged);
  });

  it("gives each page exactly the Sessions its items reference", () => {
    const fixture = setup();
    const long = "d".repeat(1_990);
    const sessionIds = Array.from(
      { length: 8 },
      (_, index) =>
        finalize(fixture, `s${index}`, [`A${index}-${long}`, `B${index}-${long}`], `2026-10-01T09:0${index}:00.000Z`)
          .sessionId,
    );
    openReview(fixture);

    const pages = contextPages(fixture, { projectRoot: fixture.root });
    expect(pages.length).toBeGreaterThan(1);
    const ids = pages.map((page) => {
      expect(page.sessions.map((session) => session.id).sort()).toEqual(
        [...new Set(page.items.map((item) => item.sourceSessionId!))].sort(),
      );
      return page.sessions.map((session) => session.id);
    });
    expect(new Set(ids.flat())).toEqual(new Set(sessionIds));
  });

  it("keeps the truncation flags on the Session entry and counts them in truncated", () => {
    const fixture = setup();
    const { sessionId } = finalize(fixture, "a", ["Only decision"]);
    fixture.db
      .prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?")
      .run(JSON.stringify({ outcomes: ["o".repeat(400), "two", "three", "four"] }), sessionId);
    openReview(fixture);

    const context = fixture.store.getAgentReviewContext({ projectRoot: fixture.root });
    if (context.outcome !== "agent_review_context") throw new Error("Expected context.");
    expect(context.sessions[0]).toMatchObject({ id: sessionId, outcomesTruncated: true });
    expect(context.items[0]).not.toHaveProperty("outcomesTruncated");
    expect(context.truncated).toBe(true);
  });

  it("is smaller than repeating the Session on every item that shares it", () => {
    const fixture = setup();
    finalize(
      fixture,
      "a",
      Array.from({ length: 8 }, (_, index) => `Decision ${index}`),
    );
    openReview(fixture);

    const context = fixture.store.getAgentReviewContext({ projectRoot: fixture.root });
    if (context.outcome !== "agent_review_context") throw new Error("Expected context.");
    const { sessions, ...rest } = context;
    const repeated = {
      ...rest,
      items: context.items.map(({ sourceSessionId, ...item }) => ({
        ...item,
        sourceSession: sessions.find((session) => session.id === sourceSessionId),
      })),
    };
    expect(sessions).toHaveLength(1);
    expect(JSON.stringify(context).length).toBeLessThan(JSON.stringify(repeated).length);
  });

  it("finds the open request by project root and pages through large snapshots", () => {
    const fixture = setup();
    const { sessionId } = finalize(fixture, "a", ["Seed decision"]);
    const insert = fixture.db.prepare(
      `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
       VALUES (?, ?, ?, ?, ?, 'agent_autonomous', 'pending')`,
    );
    for (let index = 1; index <= 24; index += 1) {
      insert.run(`bulk-${index}`, sessionId, fixture.projectId, index, `Bulk decision ${index}`);
    }
    openReview(fixture);
    const pages = contextPages(fixture, { projectRoot: fixture.root });
    expect(pages.flatMap((page) => page.items.map((item) => item.text))).toEqual([
      "Seed decision",
      ...Array.from({ length: 24 }, (_, index) => `Bulk decision ${index + 1}`),
    ]);
    expect(pages[0]!.existingKnowledge).toBeDefined();
    expect(pages.slice(1).every((page) => page.existingKnowledge === undefined)).toBe(true);
    expect(pages.at(-1)!.completeness).toEqual({ state: "complete" });
  });

  it("pages long items inside the budget without shortening or dropping them", () => {
    const fixture = setup();
    const long = "x".repeat(1_990);
    const outcomes = JSON.stringify({ outcomes: Array.from({ length: 3 }, () => "o".repeat(230)) });
    const decisionIds = Array.from({ length: 10 }, (_, index) => {
      const { sessionId, decisionIds: ids } = finalize(fixture, `s${index}`, [`${index}-${long}`]);
      fixture.db.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run(outcomes, sessionId);
      return ids[0]!;
    });
    const request = openReview(fixture);
    const pages = contextPages(fixture, { requestId: request.id });
    expect(pages.length).toBeGreaterThan(1);
    const items = pages.flatMap((page) => page.items);
    expect(items.map((item) => item.id).sort()).toEqual([...decisionIds].sort());
    expect(items.some((item) => item.textTruncated)).toBe(false);
    for (const page of pages) expect(JSON.stringify(page).length).toBeLessThanOrEqual(24_000);
  });

  it("caps existing Knowledge on the first page, keeping archived before active, and pages the items after it", () => {
    const fixture = setup();
    const long = "y".repeat(1_400);
    const decisionIds = Array.from(
      { length: 10 },
      (_, index) =>
        finalize(fixture, `s${index}`, [`${index}-${long}`], `2026-10-01T09:${String(index).padStart(2, "0")}:00.000Z`)
          .decisionIds[0]!,
    );
    const knowledgeIds: string[] = [];
    for (let index = 0; index < 250; index += 1) {
      const recorded = fixture.store.recordKnowledge(
        {
          projectRoot: fixture.root,
          idempotencyKey: `seed-${index}`,
          kind: "decision",
          title: `Existing orchard rule ${String(index).padStart(3, "0")} ${"title ".repeat(18)}`,
          body: `Body ${index}.`,
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
      knowledgeIds.push(recorded.knowledge.id);
    }
    for (const id of knowledgeIds.slice(0, 20)) {
      fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: id, status: "archived" }, "agent");
    }
    const request = openReview(fixture);
    const pages = contextPages(fixture, { requestId: request.id });
    const items = pages.flatMap((page) => page.items);
    expect(items.map((item) => item.id).sort()).toEqual([...decisionIds].sort());
    expect(items.map((item) => item.text)).toEqual(Array.from({ length: 10 }, (_, index) => `${index}-${long}`));
    expect(items.some((item) => item.textTruncated)).toBe(false);
    const [context] = pages;
    const kept = context!.existingKnowledge?.active?.decision ?? [];
    expect(kept.length).toBeGreaterThan(0);
    expect(context!.existingKnowledgeOmitted).toEqual({ active: 230 - kept.length });
    expect(context!.existingKnowledge?.archived?.decision).toHaveLength(20);
    expect(kept.every((title) => title.length <= 120)).toBe(true);
    expect(JSON.stringify(context!.existingKnowledge).length).toBeLessThanOrEqual(12_000);
    expect(pages.slice(1).every((page) => page.existingKnowledge === undefined)).toBe(true);
    for (const page of pages) expect(JSON.stringify(page).length).toBeLessThanOrEqual(24_000);
  });

  it("groups existing Knowledge titles by status and kind, newest first, without ids or repeated titles", () => {
    const fixture = setup();
    finalize(fixture, "a", ["Alpha decision"]);
    const titles: Array<[string, "decision" | "gotcha"]> = [
      ["Oldest gate rule", "decision"],
      ["Pump needs priming", "gotcha"],
      ["Newest gate rule", "decision"],
      ["Retired fence rule", "decision"],
      ["Newest gate rule", "decision"],
    ];
    const ids = titles.map(([title, kind], index) => {
      const recorded = fixture.store.recordKnowledge(
        {
          projectRoot: fixture.root,
          idempotencyKey: `group-${index}`,
          kind,
          title: `${title} ${index}`,
          body: `Body ${index}.`,
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
      fixture.db
        .prepare("UPDATE knowledge SET title = ?, updated_at = ? WHERE id = ?")
        .run(title, `2026-10-01T09:0${index}:00.000Z`, recorded.knowledge.id);
      return recorded.knowledge.id;
    });
    fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId: ids[3]!, status: "archived" }, "agent");
    const request = openReview(fixture);

    const context = fixture.store.getAgentReviewContext({ requestId: request.id });
    if (context.outcome !== "agent_review_context") throw new Error("Expected context.");
    expect(context.existingKnowledge).toEqual({
      active: { decision: ["Newest gate rule", "Oldest gate rule"], gotcha: ["Pump needs priming"] },
      archived: { decision: ["Retired fence rule"] },
    });
    expect(Object.keys(context.existingKnowledge ?? {})).toEqual(["active", "archived"]);
    expect(context).not.toHaveProperty("existingKnowledgeOmitted");
    expect(JSON.stringify(context.existingKnowledge)).not.toContain(ids[0]!);
  });

  it("marks items a person reviewed or that changed since the snapshot", () => {
    const fixture = setup();
    const { sessionId, decisionIds } = finalize(fixture, "a", ["Alpha decision", "Beta decision", "Gamma decision"]);
    const candidateId = proposeCandidate(fixture, sessionId, "Cache keys include the lockfile");
    const request = openReview(fixture);
    fixture.store.reviewSessionDecision({
      decisionId: decisionIds[0]!,
      projectRoot: fixture.root,
      reviewStatus: "rejected",
    });
    fixture.db
      .prepare("UPDATE session_decisions SET text = 'Beta decision, reworded' WHERE id = ?")
      .run(decisionIds[1]!);
    fixture.db.prepare("UPDATE knowledge_candidates SET body = 'Edited body.' WHERE id = ?").run(candidateId);
    const context = fixture.store.getAgentReviewContext({ requestId: request.id });
    if (context.outcome !== "agent_review_context") throw new Error("Expected context.");
    expect(context.items.map((item) => item.state)).toEqual(["reviewed", "stale", "open", "stale"]);
  });

  it("recovers a request an Agent abandoned in processing", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-02T09:00:00.000Z"));
    const fixture = setup();
    finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    fixture.store.getAgentReviewContext({ requestId: request.id });

    vi.setSystemTime(new Date("2026-10-02T09:31:00.000Z"));
    expect(listedRequests(fixture, { projectId: fixture.projectId })[0]).toMatchObject({
      status: "failed",
      failureReason: expect.stringContaining("30"),
    });
    expect(fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: "again" })).toMatchObject({
      duplicate: true,
      request: { id: request.id },
    });
    expect(fixture.store.getAgentReviewContext({ requestId: request.id })).toMatchObject({
      request: { status: "processing" },
    });
  });

  it("drops the timeout reason of a request the user then cancels", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-02T09:00:00.000Z"));
    const fixture = setup();
    finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    fixture.store.getAgentReviewContext({ requestId: request.id });
    vi.setSystemTime(new Date("2026-10-02T09:31:00.000Z"));
    listedRequests(fixture, { projectId: fixture.projectId });

    fixture.store.cancelAgentReviewRequest(request.id);
    const [cancelled] = listedRequests(fixture, { projectId: fixture.projectId });
    expect(cancelled).toMatchObject({ status: "cancelled" });
    expect(cancelled).not.toHaveProperty("failureReason");
  });

  it("reports unknown and closed requests", () => {
    const fixture = setup();
    finalize(fixture, "a", ["Alpha decision"]);
    expect(fixture.store.getAgentReviewContext({ requestId: "missing" })).toMatchObject({ outcome: "not_found" });
    const request = openReview(fixture);
    fixture.store.cancelAgentReviewRequest(request.id);
    expect(fixture.store.getAgentReviewContext({ requestId: request.id })).toMatchObject({
      outcome: "request_not_open",
      request: { status: "cancelled" },
    });
  });
});

describe("Agent review verdicts", () => {
  it("applies decision and candidate verdicts directly and attributes them to the Agent", () => {
    const fixture = setup();
    const { sessionId, decisionIds } = finalize(fixture, "a", ["Alpha decision", "Beta decision", "Gamma decision"]);
    const candidateId = proposeCandidate(fixture, sessionId, "Cache keys include the lockfile");
    const request = openReview(fixture);

    const result = submitted(fixture, request.id, [
      decisionVerdict(decisionIds[0]!, "confirm"),
      decisionVerdict(decisionIds[1]!, "reject"),
      decisionVerdict(decisionIds[2]!, "promote", { knowledge: promoteDraft("Gamma becomes a rule") }),
      {
        itemKind: "candidate",
        itemId: candidateId,
        verdict: "accept",
        reason: "The rationale quotes the fix.",
        edits: { title: "Cache keys include the lockfile hash" },
      },
    ]);
    expect(result.duplicate).toBe(false);
    expect(result.results.map((entry) => entry.outcome)).toEqual(["applied", "applied", "applied", "applied"]);
    expect(result.results[2]!.knowledgeId).toBeDefined();
    expect(result.results[3]!.knowledgeId).toBeDefined();
    expect(result.request).toMatchObject({ status: "completed", appliedCount: 4, skippedCount: 0, openCount: 0 });

    const agentReviewed = fixture.store.listSessionDecisions({ projectRoot: fixture.root, status: "agent_reviewed" });
    if (agentReviewed.outcome !== "session_decisions") throw new Error("Expected decisions.");
    expect(agentReviewed.items.map((item) => [item.reviewStatus, item.reviewedBy])).toEqual(
      expect.arrayContaining([
        ["confirmed", "agent"],
        ["rejected", "agent"],
        ["promoted", "agent"],
      ]),
    );
    expect(agentReviewed.items.find((item) => item.reviewStatus === "promoted")).toMatchObject({
      reviewReason: "Fictional reason for promote.",
      reviewRequestId: request.id,
      knowledgeId: result.results[2]!.knowledgeId,
    });
    expect(agentReviewed.pendingCount).toBe(0);

    const candidates = fixture.store.listKnowledgeCandidates({ projectRoot: fixture.root, reviewedBy: "agent" });
    if (candidates.outcome !== "knowledge_candidates") throw new Error("Expected candidates.");
    expect(candidates.items).toMatchObject([
      { id: candidateId, status: "accepted", reviewedBy: "agent", reviewRequestId: request.id },
    ]);
    const knowledge = fixture.store.searchKnowledge({ projectId: fixture.projectId, pageSize: 20 });
    expect(JSON.stringify(knowledge)).toContain("Cache keys include the lockfile hash");
  });

  it("reports knowledge_rejected without closing the item, then applies a resubmitted draft", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    const itemId = decisionIds[0]!;
    const failing = vi
      .spyOn(KnowledgeService.prototype, "recordKnowledge")
      .mockReturnValueOnce(
        refusal({ projectStatus: "tracked", reason: "Recording is off." }, { projectRoot: fixture.root }),
      );

    const rejected = submitted(fixture, request.id, [
      decisionVerdict(itemId, "promote", { knowledge: promoteDraft("Alpha becomes a rule") }),
    ]);
    expect(failing).toHaveBeenCalledTimes(1);
    expect(rejected.results).toEqual([
      {
        itemKind: "decision",
        itemId,
        outcome: "knowledge_rejected",
        knowledgeOutcome: "skipped",
        knowledgeReason: "Recording is off.",
      },
    ]);
    expect(rejected.request).toMatchObject({ appliedCount: 0, skippedCount: 0, openCount: 1 });
    expect(
      fixture.db
        .prepare("SELECT outcome, verdict, reason FROM agent_review_request_items WHERE item_id = ?")
        .get(itemId),
    ).toMatchObject({ outcome: null, verdict: null, reason: null });
    expect(
      fixture.db.prepare("SELECT review_status, knowledge_id FROM session_decisions WHERE id = ?").get(itemId),
    ).toMatchObject({ review_status: "pending", knowledge_id: null });
    const context = fixture.store.getAgentReviewContext({ requestId: request.id });
    if (context.outcome !== "agent_review_context") throw new Error("Expected context.");
    expect(context.items[0]).toMatchObject({ id: itemId, state: "open" });

    const applied = submitted(
      fixture,
      request.id,
      [decisionVerdict(itemId, "promote", { knowledge: promoteDraft("Alpha becomes a fixed rule") })],
      "submit-2",
    );
    expect(applied.results[0]).toMatchObject({ outcome: "applied" });
    expect(applied.results[0]!.knowledgeId).toBeDefined();
    expect(applied.request).toMatchObject({ status: "completed", appliedCount: 1, openCount: 0 });
  });

  it("reports requests with items left open and completes only when asked or when nothing is left", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision", "Beta decision"]);
    const request = openReview(fixture);
    const partial = submitted(fixture, request.id, [decisionVerdict(decisionIds[0]!, "confirm")]);
    expect(partial.request).toMatchObject({ status: "pending", appliedCount: 1, openCount: 1 });
    expect(partial.completion).toBeUndefined();

    const closing = submitted(fixture, request.id, [], "submit-2", true);
    expect(closing.request).toMatchObject({ status: "completed", appliedCount: 1, openCount: 1, omittedCount: 0 });
    expect(closing.completion).toEqual({ knowledgePages: [], total: 0 });
    expect(fixture.store.listSessionDecisions({ projectRoot: fixture.root })).toMatchObject({ pendingCount: 1 });
  });

  it("names knowledge pages that cite a reviewed Session on completion", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-02T09:00:00.000Z"));
    const fixture = setup();
    const { sessionId, decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    fixture.store.requestKnowledgePageUpdate({ projectRoot: fixture.root, slug: "architecture" });
    // The page is saved from a read that started after its source was written: a save without a read leaves the
    // source unknown, and one in the source's own millisecond leaves it to review (#697).
    vi.advanceTimersByTime(1);
    const read = fixture.store.getKnowledgePageContext({ projectRoot: fixture.root, slug: "architecture" });
    if (read.outcome !== "knowledge_page_context") throw new Error("Expected a page read.");
    const saved = fixture.store.saveKnowledgePage({
      projectRoot: fixture.root,
      slug: "architecture",
      idempotencyKey: "orchard-page",
      sections: [{ heading: "Build", content: "The build is cached.", sourceSessionIds: [sessionId] }],
      reviewToken: read.reviewToken,
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    const request = openReview(fixture);
    const result = submitted(fixture, request.id, [decisionVerdict(decisionIds[0]!, "confirm")]);
    expect(result.completion?.knowledgePages).toEqual([
      { slug: "architecture", title: expect.any(String), reasons: ["cites_reviewed_session"] },
    ]);
  });

  it("skips items a person reviewed or that changed after the snapshot, and unknown items", () => {
    const fixture = setup();
    const { sessionId, decisionIds } = finalize(fixture, "a", ["Alpha decision", "Beta decision", "Gamma decision"]);
    const candidateId = proposeCandidate(fixture, sessionId, "Cache keys include the lockfile");
    const request = openReview(fixture);
    fixture.store.reviewSessionDecision({
      decisionId: decisionIds[0]!,
      projectRoot: fixture.root,
      reviewStatus: "confirmed",
    });
    fixture.db
      .prepare("UPDATE session_decisions SET text = 'Beta decision, reworded' WHERE id = ?")
      .run(decisionIds[1]!);
    fixture.db.prepare("DELETE FROM knowledge_candidates WHERE id = ?").run(candidateId);

    const result = submitted(fixture, request.id, [
      decisionVerdict(decisionIds[0]!, "reject"),
      decisionVerdict(decisionIds[1]!, "reject"),
      { itemKind: "candidate", itemId: candidateId, verdict: "reject", reason: "Gone by now." },
      decisionVerdict("not-in-this-request", "confirm"),
      decisionVerdict(decisionIds[2]!, "confirm"),
    ]);
    expect(result.results.map((entry) => entry.outcome)).toEqual([
      "skipped_reviewed",
      "skipped_stale",
      "skipped_stale",
      "not_in_request",
      "applied",
    ]);
    expect(result.request).toMatchObject({ appliedCount: 1, skippedCount: 3, openCount: 0 });
    const kept = fixture.db
      .prepare("SELECT review_status, reviewed_by FROM session_decisions WHERE id = ?")
      .get(decisionIds[0]!);
    expect(kept).toMatchObject({ review_status: "confirmed", reviewed_by: "user" });
  });

  it("does not apply an item of another project", () => {
    const fixture = setup();
    finalize(fixture, "a", ["Alpha decision"]);
    const other = trackedProject(fixture.store, "Meadow");
    const foreign = finalize({ store: fixture.store, root: other.root }, "b", ["Foreign decision"]);
    const request = openReview(fixture);
    const result = submitted(fixture, request.id, [decisionVerdict(foreign.decisionIds[0]!, "confirm")]);
    expect(result.results).toEqual([
      { itemKind: "decision", itemId: foreign.decisionIds[0], outcome: "not_in_request" },
    ]);
    expect(fixture.store.listSessionDecisions({ projectRoot: other.root })).toMatchObject({ pendingCount: 1 });
  });

  it("redacts secrets from the reason before storing it", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    const token = `gho_${"B".repeat(36)}`;
    const result = submitted(fixture, request.id, [
      decisionVerdict(decisionIds[0]!, "confirm", { reason: `Checked with ${token}` }),
    ]);
    expect(result.redactions?.total).toBeGreaterThan(0);
    expect(JSON.stringify(fixture.db.prepare("SELECT * FROM agent_review_request_items").all())).not.toContain(token);
    expect(JSON.stringify(fixture.db.prepare("SELECT * FROM session_decisions").all())).not.toContain(token);
  });

  it("stores and replays a masked item id that no item has", () => {
    const fixture = setup();
    finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    const token = `gh${""}o_${"C".repeat(36)}`;
    const first = submitted(fixture, request.id, [decisionVerdict(token, "confirm")]);
    const replay = submitted(fixture, request.id, [decisionVerdict(token, "confirm")]);
    expect(first.results).toEqual([
      { itemKind: "decision", itemId: "[REDACTED:github_token]", outcome: "not_in_request" },
    ]);
    expect(first.redactions?.total).toBe(1);
    expect(replay.results).toEqual(first.results);
    expect(replay.duplicate).toBe(true);
    expect(JSON.stringify(fixture.db.prepare("SELECT * FROM agent_review_submissions").all())).not.toContain(token);
    expect(JSON.stringify(fixture.store.exportProjectData(everyProject(fixture.store)))).not.toContain(token);
  });

  it("replays an identical submission and rejects the same key with another payload", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision", "Beta decision"]);
    const request = openReview(fixture);
    const verdicts = [decisionVerdict(decisionIds[0]!, "confirm")];
    const first = submitted(fixture, request.id, verdicts);
    const replay = submitted(fixture, request.id, verdicts);
    expect(replay).toMatchObject({ duplicate: true, results: first.results });
    expect(
      fixture.store.submitAgentReviewVerdicts(
        asRead(fixture.store, {
          requestId: request.id,
          idempotencyKey: "submit-1",
          verdicts: [decisionVerdict(decisionIds[1]!, "confirm")],
        }),
      ),
    ).toEqual({ outcome: "rejected", reason: "idempotency_conflict", requestId: request.id });
    expect(fixture.db.prepare("SELECT COUNT(*) AS count FROM agent_review_submissions").get()).toEqual({ count: 1 });
  });

  it("refuses verdicts without an open request", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision", "Beta decision"]);
    const request = openReview(fixture);
    submitted(fixture, request.id, [], "close", true);
    expect(
      fixture.store.submitAgentReviewVerdicts(
        asRead(fixture.store, {
          requestId: request.id,
          idempotencyKey: "late",
          verdicts: [decisionVerdict(decisionIds[0]!, "confirm")],
        }),
      ),
    ).toEqual({ outcome: "rejected", reason: "request_not_open", requestId: request.id });
    expect(
      fixture.store.submitAgentReviewVerdicts(
        asRead(fixture.store, { requestId: "missing", idempotencyKey: "late", verdicts: [] }),
      ),
    ).toMatchObject({ outcome: "not_found" });
    expect(fixture.store.listSessionDecisions({ projectRoot: fixture.root })).toMatchObject({ pendingCount: 2 });
  });

  it("takes a failed request back when an Agent submits verdicts for it", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-02T09:00:00.000Z"));
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    fixture.store.getAgentReviewContext({ requestId: request.id });
    vi.setSystemTime(new Date("2026-10-02T09:45:00.000Z"));
    const result = submitted(fixture, request.id, [decisionVerdict(decisionIds[0]!, "confirm")]);
    expect(result.request).toMatchObject({ status: "completed", appliedCount: 1 });
  });
});

describe("Agent review cancellation", () => {
  it("cancels an open request once, reports a repeat, and refuses a completed one", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    expect(fixture.store.cancelAgentReviewRequest(request.id)).toMatchObject({
      outcome: "agent_review_request_cancelled",
      duplicate: false,
      request: { status: "cancelled" },
    });
    expect(fixture.store.cancelAgentReviewRequest(request.id)).toMatchObject({ duplicate: true });
    expect(
      fixture.store.submitAgentReviewVerdicts(
        asRead(fixture.store, {
          requestId: request.id,
          idempotencyKey: "late",
          verdicts: [decisionVerdict(decisionIds[0]!, "confirm")],
        }),
      ),
    ).toMatchObject({ outcome: "rejected", reason: "request_not_open" });

    const next = openReview(fixture, "review-2");
    expect(next.id).not.toBe(request.id);
    submitted(fixture, next.id, [decisionVerdict(decisionIds[0]!, "confirm")]);
    expect(fixture.store.cancelAgentReviewRequest(next.id)).toEqual({
      outcome: "rejected",
      reason: "request_closed",
      requestId: next.id,
    });
    expect(fixture.store.cancelAgentReviewRequest("missing")).toMatchObject({ outcome: "not_found" });
  });
});

describe("Overturning Agent verdicts", () => {
  it("returns a decision to the inbox and keeps it out of later Agent requests", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision", "Beta decision"]);
    const request = openReview(fixture);
    submitted(fixture, request.id, [decisionVerdict(decisionIds[0]!, "reject")], "submit-1", true);

    const overturned = overturnAsListed(fixture.store, fixture.db, {
      projectRoot: fixture.root,
      itemKind: "decision",
      itemId: decisionIds[0]!,
    });
    expect(overturned).toMatchObject({
      outcome: "agent_review_overturned",
      itemKind: "decision",
      decision: { id: decisionIds[0], reviewStatus: "pending" },
    });
    expect(
      fixture.db.prepare("SELECT reviewed_by, review_reason FROM session_decisions WHERE id = ?").get(decisionIds[0]!),
    ).toEqual({
      reviewed_by: null,
      review_reason: null,
    });
    expect(
      fixture.db.prepare("SELECT overturned_at FROM agent_review_request_items WHERE item_id = ?").get(decisionIds[0]!),
    ).toEqual({ overturned_at: expect.any(String) });

    const next = openReview(fixture, "review-2");
    expect(next).toMatchObject({ itemCount: 1, decisionCount: 1 });
    const context = fixture.store.getAgentReviewContext({ requestId: next.id });
    expect(context).toMatchObject({ items: [{ id: decisionIds[1] }] });
    expect(fixture.store.listSessionDecisions({ projectRoot: fixture.root })).toMatchObject({
      pendingCount: 2,
      items: expect.arrayContaining([expect.objectContaining({ id: decisionIds[0] })]),
    });
  });

  it("reads whether the source of an accepted candidate admits it with the candidate, and asks no more", () => {
    const fixture = setup();
    const { sessionId } = finalize(fixture, "a", ["Alpha decision"]);
    const itemId = proposeCandidate(fixture, sessionId, "Cache keys include the lockfile");
    const request = openReview(fixture);
    const accept = () =>
      submitted(fixture, request.id, [
        { itemKind: "candidate", itemId, verdict: "accept", reason: "Supported by the handoff." },
      ]);
    expect(liveSourceReads(fixture.db, accept)).toMatchObject({
      value: { results: [{ outcome: "applied" }] },
      reads: 0,
    });
  });

  it("returns a candidate to proposed and archives the Knowledge an accept created", () => {
    const fixture = setup();
    const { sessionId } = finalize(fixture, "a", ["Alpha decision"]);
    const candidateId = proposeCandidate(fixture, sessionId, "Cache keys include the lockfile");
    const request = openReview(fixture);
    const result = submitted(fixture, request.id, [
      { itemKind: "candidate", itemId: candidateId, verdict: "accept", reason: "Supported by the handoff." },
    ]);
    const knowledgeId = result.results[0]!.knowledgeId!;

    expect(
      overturnAsListed(fixture.store, fixture.db, {
        projectRoot: fixture.root,
        itemKind: "candidate",
        itemId: candidateId,
      }),
    ).toMatchObject({
      outcome: "agent_review_overturned",
      candidate: { id: candidateId, status: "proposed" },
      knowledge: { id: knowledgeId, action: "archived", status: "archived" },
    });
    // The row keeps the time, which ranks its version; what is read out says a proposed candidate was not decided.
    const listed = fixture.store.listKnowledgeCandidates({ projectRoot: fixture.root });
    if (listed.outcome !== "knowledge_candidates") throw new Error(listed.outcome);
    expect(listed.items.map((candidate) => candidate.id)).toEqual([candidateId]);
    expect(listed.items[0]).not.toHaveProperty("decidedAt");
    expect(fixture.db.prepare("SELECT status FROM knowledge WHERE id = ?").get(knowledgeId)).toEqual({
      status: "archived",
    });
  });

  it("keeps Knowledge a person edited afterwards, and refuses the overturn whole", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    const knowledgeId = submitted(fixture, request.id, [
      decisionVerdict(decisionIds[0]!, "promote", { knowledge: promoteDraft("Alpha becomes a rule") }),
    ]).results[0]!.knowledgeId!;
    fixture.store.updateKnowledge(
      { projectRoot: fixture.root, knowledgeId, title: "Alpha, edited by a person" },
      "agent",
    );

    expect(
      overturnAsListed(fixture.store, fixture.db, {
        projectRoot: fixture.root,
        itemKind: "decision",
        itemId: decisionIds[0]!,
      }),
    ).toMatchObject({ outcome: "rejected", reason: "created_knowledge_kept", knowledgeId });
    expect(fixture.db.prepare("SELECT title, status FROM knowledge WHERE id = ?").get(knowledgeId)).toEqual({
      title: "Alpha, edited by a person",
      status: "active",
    });
  });

  it("leaves Knowledge that is already archived as it is", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    const knowledgeId = submitted(fixture, request.id, [
      decisionVerdict(decisionIds[0]!, "promote", { knowledge: promoteDraft("Alpha becomes a rule") }),
    ]).results[0]!.knowledgeId!;
    fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId, status: "archived" }, "agent");

    expect(
      overturnAsListed(fixture.store, fixture.db, {
        projectRoot: fixture.root,
        itemKind: "decision",
        itemId: decisionIds[0]!,
      }),
    ).toMatchObject({
      outcome: "agent_review_overturned",
      decision: { reviewStatus: "pending" },
      knowledge: { id: knowledgeId, action: "unchanged", status: "archived" },
    });
  });

  it("reports missing Knowledge instead of failing when it was deleted", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    const knowledgeId = submitted(fixture, request.id, [
      decisionVerdict(decisionIds[0]!, "promote", { knowledge: promoteDraft("Alpha becomes a rule") }),
    ]).results[0]!.knowledgeId!;
    fixture.db.exec("PRAGMA foreign_keys = OFF");
    fixture.db.prepare("DELETE FROM knowledge WHERE id = ?").run(knowledgeId);
    fixture.db.exec("PRAGMA foreign_keys = ON");

    const result = overturnAsListed(fixture.store, fixture.db, {
      projectRoot: fixture.root,
      itemKind: "decision",
      itemId: decisionIds[0]!,
    });
    expect(result).toMatchObject({
      outcome: "agent_review_overturned",
      decision: { id: decisionIds[0], reviewStatus: "pending" },
      knowledge: { action: "missing" },
    });
  });

  it("keeps a promoted convention, and overturns the verdict once the user has archived the rule", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    const knowledgeId = submitted(fixture, request.id, [
      decisionVerdict(decisionIds[0]!, "promote", { knowledge: promoteDraft("Alpha becomes a rule") }),
    ]).results[0]!.knowledgeId!;
    expect(
      fixture.store.setKnowledgeConvention({ projectRoot: fixture.root, knowledgeId, confirmed: true }),
    ).toMatchObject({ outcome: "knowledge_updated" });

    const overturn = () =>
      overturnAsListed(fixture.store, fixture.db, {
        projectRoot: fixture.root,
        itemKind: "decision",
        itemId: decisionIds[0]!,
      });
    expect(overturn()).toMatchObject({ outcome: "rejected", reason: "created_knowledge_kept", knowledgeId });
    fixture.store.updateKnowledge({ projectRoot: fixture.root, knowledgeId, status: "archived" }, "user");
    expect(overturn()).toMatchObject({
      outcome: "agent_review_overturned",
      knowledge: { id: knowledgeId, action: "unchanged", status: "archived" },
    });
    const row = fixture.db
      .prepare(
        "SELECT status, convention_confirmed_at AS flag, convention_withdrawal_json AS withdrawal FROM knowledge WHERE id = ?",
      )
      .get(knowledgeId) as { status: string; flag: string | null; withdrawal: string };
    expect(row).toMatchObject({ status: "archived", flag: null });
    expect(JSON.parse(row.withdrawal)).toMatchObject({ by: "user", reason: "archived" });
  });

  it("does not report Knowledge for verdicts that created none", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    submitted(fixture, request.id, [decisionVerdict(decisionIds[0]!, "confirm")]);
    const result = overturnAsListed(fixture.store, fixture.db, {
      projectRoot: fixture.root,
      itemKind: "decision",
      itemId: decisionIds[0]!,
    });
    expect(result).toMatchObject({ outcome: "agent_review_overturned" });
    expect(result).not.toHaveProperty("knowledge");
  });

  it("refuses items no Agent reviewed and unknown items", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    fixture.store.reviewSessionDecision({
      decisionId: decisionIds[0]!,
      projectRoot: fixture.root,
      reviewStatus: "confirmed",
    });
    expect(
      overturnAsListed(fixture.store, fixture.db, {
        projectRoot: fixture.root,
        itemKind: "decision",
        itemId: decisionIds[0]!,
      }),
    ).toEqual({ outcome: "rejected", reason: "not_agent_reviewed" });
    expect(
      overturnAsListed(fixture.store, fixture.db, {
        projectRoot: fixture.root,
        itemKind: "candidate",
        itemId: "missing",
      }),
    ).toMatchObject({ outcome: "not_found" });
  });
});

describe("Reviewer attribution", () => {
  it("records the user for human decisions and reads rows without attribution as the user", () => {
    const fixture = setup();
    const { sessionId, decisionIds } = finalize(fixture, "a", ["Alpha decision", "Beta decision"]);
    const candidateId = proposeCandidate(fixture, sessionId, "Cache keys include the lockfile");
    fixture.store.reviewSessionDecision({
      decisionId: decisionIds[0]!,
      projectRoot: fixture.root,
      reviewStatus: "confirmed",
    });
    fixture.store.decideKnowledgeCandidate({ candidateId, decision: "reject" });
    fixture.db
      .prepare(
        "UPDATE session_decisions SET review_status = 'rejected', reviewed_at = ?, reviewed_by = NULL WHERE id = ?",
      )
      .run(BASE_TIME, decisionIds[1]!);

    const decisions = fixture.store.listSessionDecisions({ projectRoot: fixture.root, status: "all" });
    if (decisions.outcome !== "session_decisions") throw new Error("Expected decisions.");
    expect(decisions.items.map((item) => item.reviewedBy)).toEqual(["user", "user"]);
    expect(fixture.store.listSessionDecisions({ projectRoot: fixture.root, status: "agent_reviewed" })).toMatchObject({
      items: [],
    });
    const rejected = fixture.store.listKnowledgeCandidates({ projectRoot: fixture.root, status: "rejected" });
    if (rejected.outcome !== "knowledge_candidates") throw new Error("Expected candidates.");
    expect(rejected.items).toMatchObject([{ id: candidateId, reviewedBy: "user" }]);
    expect(fixture.store.listKnowledgeCandidates({ projectRoot: fixture.root, reviewedBy: "agent" })).toMatchObject({
      items: [],
    });
  });

  it("lets a person overrule an Agent verdict directly and take over the attribution", () => {
    const fixture = setup();
    const { decisionIds } = finalize(fixture, "a", ["Alpha decision"]);
    const request = openReview(fixture);
    submitted(fixture, request.id, [decisionVerdict(decisionIds[0]!, "confirm")]);
    const reviewed = fixture.store.reviewSessionDecision({
      decisionId: decisionIds[0]!,
      projectRoot: fixture.root,
      reviewStatus: "confirmed",
    });
    expect(reviewed).toMatchObject({ duplicate: false, decision: { reviewedBy: "user" } });
    expect(fixture.store.listSessionDecisions({ projectRoot: fixture.root, status: "agent_reviewed" })).toMatchObject({
      items: [],
    });
  });

  it("keeps the Agent attribution when a Session's decisions are rewritten with the same text", () => {
    const fixture = setup();
    const { sessionId, decisionIds } = finalize(fixture, "a", ["Alpha decision", "Beta decision"]);
    const request = openReview(fixture);
    submitted(fixture, request.id, [decisionVerdict(decisionIds[0]!, "reject")]);

    replaceSessionDecisions(fixture.db, sessionId, fixture.projectId, [
      { text: "Alpha decision", origin: "agent_autonomous" },
      { text: "Beta decision", origin: "agent_autonomous" },
    ]);
    expect(
      fixture.db
        .prepare("SELECT id, reviewed_by, review_reason, review_request_id FROM session_decisions WHERE id = ?")
        .get(decisionIds[0]!),
    ).toEqual({
      id: decisionIds[0],
      reviewed_by: "agent",
      review_reason: "Fictional reason for reject.",
      review_request_id: request.id,
    });
  });
});

describe("Agent review data lifecycle", () => {
  it("exports and imports requests, submissions and items with their attribution", () => {
    const source = setup();
    const { decisionIds } = finalize(source, "a", ["Alpha decision", "Beta decision"]);
    const request = openReview(source);
    // Both decisions judged, so the request is finished: an open one is not carried.
    submitted(source, request.id, [
      decisionVerdict(decisionIds[0]!, "confirm"),
      decisionVerdict(decisionIds[1]!, "confirm"),
    ]);
    const bundle = source.store.exportProjectData({ projectIds: [source.projectId] });
    expect(bundle.tables.agent_review_requests).toHaveLength(1);
    expect(bundle.tables.agent_review_submissions).toHaveLength(1);
    expect(bundle.tables.agent_review_request_items).toHaveLength(2);

    const target = new WorkIntelligenceStore(":memory:");
    stores.push(target);
    const targetRoot = mkdtempSync(join(tmpdir(), "work-intelligence-agent-review-import-"));
    tempDirs.push(targetRoot);
    const input = { bundle, remap: [{ from: source.root, to: targetRoot }], strategy: "merge" as const };
    expect(target.importProjectData(input).conflicts).toEqual(
      expect.not.objectContaining({ agent_review_requests: 1 }),
    );
    const imported = target.exportProjectData(everyProject(target));
    expect(imported.tables.agent_review_requests).toHaveLength(1);
    expect(imported.tables.agent_review_request_items).toHaveLength(2);
    const decision = imported.tables.session_decisions.find((row) => row.id === decisionIds[0]);
    expect(decision).toMatchObject({ reviewed_by: "agent", review_request_id: request.id });
  });
});
