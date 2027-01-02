import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentReviewRequest, SubmitAgentReviewVerdictsResult } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { KnowledgePageList } from "../../packages/storage/src/knowledge-page-list.js";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { isProjectionCurrent } from "../../packages/storage/src/projector/projector.js";
import { buildProjections } from "../helpers/build-projections.js";
import { answerPage } from "../helpers/page-request-rows.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Completion = NonNullable<
  Extract<SubmitAgentReviewVerdictsResult, { outcome: "agent_review_verdicts_submitted" }>["completion"]
>;

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup(databaseName = ":memory:") {
  const directory = makeTemporaryDirectory("work-intelligence-agent-review-pages-");
  tempDirs.push(directory);
  const store = new WorkIntelligenceStore(databaseName === ":memory:" ? databaseName : join(directory, databaseName));
  stores.push(store);
  buildProjections(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const root = join(directory, "orchard");
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  const tick = () => vi.setSystemTime(Date.now() + 60_000);

  const finalize = (key: string) => {
    tick();
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `Fictional summary for ${key}.`,
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: `Decision of ${key}`, origin: "agent_autonomous" as const }],
        verification: [],
        nextSteps: [],
      },
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    // The clock is frozen: what comes next starts a millisecond later, since a source written in a read's own
    // millisecond still needs review (#697).
    vi.advanceTimersByTime(1);
    const decisionIds = (store.getSessionDetail(result.session.id)?.decisions ?? []).map((decision) => decision.id);
    return { sessionId: result.session.id, decisionId: decisionIds[0]! };
  };
  const queue = (slug: string) => {
    tick();
    const result = store.requestKnowledgePageUpdate({
      projectRoot: root,
      slug,
      title: `Page ${slug}`,
      question: `What is the state of ${slug}?`,
    });
    if (result.outcome !== "knowledge_page_update_requested") throw new Error(`Got ${result.outcome}.`);
  };
  const save = (slug: string, sessionId: string, key: string) => {
    tick();
    // A save without a read leaves its sources unknown (#697), so the page is saved from a read like an Agent's.
    const read = store.getKnowledgePageContext({ projectRoot: root, slug });
    if (read.outcome !== "knowledge_page_context") throw new Error(`Got ${read.outcome}.`);
    const result = store.saveKnowledgePage({
      projectRoot: root,
      slug,
      idempotencyKey: key,
      sections: [{ heading: "Build", content: `Content of ${key}.`, sourceSessionIds: [sessionId] }],
      reviewToken: read.reviewToken,
    });
    if (result.outcome !== "knowledge_page_saved") throw new Error(`Got ${result.outcome}.`);
  };
  const open = (key = "review-1"): AgentReviewRequest => {
    tick();
    const result = store.requestAgentReview({ projectRoot: root, idempotencyKey: key });
    if (result.outcome !== "agent_review_request") throw new Error(`Expected a request, got ${result.outcome}.`);
    return result.request;
  };
  const complete = (
    requestId: string,
    verdicts: Array<{ decisionId: string }> = [],
    key = "submit-1",
  ): Extract<SubmitAgentReviewVerdictsResult, { outcome: "agent_review_verdicts_submitted" }> => {
    tick();
    const result = store.submitAgentReviewVerdicts(
      asRead(store, {
        requestId,
        idempotencyKey: key,
        complete: true,
        verdicts: verdicts.map(({ decisionId }) => ({
          itemKind: "decision" as const,
          itemId: decisionId,
          verdict: "confirm" as const,
          reason: "Fictional reason.",
        })),
      }),
    );
    if (result.outcome !== "agent_review_verdicts_submitted") throw new Error(`Got ${result.outcome}.`);
    return result;
  };
  const listed = () => {
    const result = store.listAgentReviewRequests({ projectId: project.id });
    if (result.outcome !== "agent_review_requests") throw new Error("Expected a request list.");
    return result.requests;
  };
  const stored = (requestId: string) =>
    (
      db.prepare("SELECT completion_pages_json AS json FROM agent_review_requests WHERE id = ?").get(requestId) as {
        json: string | null;
      }
    ).json;
  return { store, db, root, projectId: project.id, tick, finalize, queue, save, open, complete, listed, stored };
}

describe("Agent review completion pages", () => {
  it("stores the list when the last verdict completes the request, though the state of the pages was behind", () => {
    const fixture = setup("behind.sqlite");
    const { decisionId, sessionId } = fixture.finalize("a");
    fixture.queue("operations");
    buildProjections(fixture.store);
    const request = fixture.open();
    // Finalizing catches the state up, so a write that does not is what leaves it behind.
    const later = fixture.finalize("later");
    fixture.store.setSessionVoid({ sessionId: later.sessionId, voided: true, reason: "Fictional mistake." });
    expect(isProjectionCurrent(fixture.db, KNOWLEDGE_PAGE_STATE)).toBe(false);

    fixture.tick();
    const last = fixture.store.submitAgentReviewVerdicts(
      asRead(fixture.store, {
        requestId: request.id,
        idempotencyKey: "last",
        verdicts: [{ itemKind: "decision", itemId: decisionId, verdict: "confirm", reason: "Fictional reason." }],
      }),
    );
    const expected = [{ slug: "operations", title: expect.any(String), reasons: ["queued_for_update"] }];
    expect(last).toMatchObject({ request: { status: "completed" }, completion: { knowledgePages: expected } });
    expect(JSON.parse(fixture.stored(request.id) ?? "null")).toEqual({ total: 1, items: expected });
    fixture.save("operations", sessionId, "operations-page");
    expect(fixture.listed()[0]!.knowledgePages).toMatchObject(expected);
  });

  it.each(["{", "7", '[{"heading":7}]', null])("says whose sections nobody can read: %s", (text) => {
    const fixture = setup();
    const { decisionId, sessionId } = fixture.finalize("a");
    fixture.queue("gates");
    fixture.save("gates", sessionId, "gates-page");
    const request = fixture.open();
    if (text !== null) fixture.db.prepare("UPDATE knowledge_pages SET sections_json = ?").run(text);
    buildProjections(fixture.store);
    const reasons = text === null ? ["cites_reviewed_session"] : ["queued_for_update", "sections_unreadable"];
    const pages = fixture.complete(request.id, [{ decisionId }]).completion?.knowledgePages;
    expect(pages).toEqual([{ slug: "gates", title: expect.any(String), reasons }]);
  });

  it("stores the list when the request completes and keeps it after a page leaves the queue", () => {
    const fixture = setup();
    const { decisionId } = fixture.finalize("a");
    fixture.queue("operations");
    const request = fixture.open();
    expect(fixture.stored(request.id)).toBeNull();

    const first = fixture.complete(request.id, [{ decisionId }]);
    const expected = [{ slug: "operations", title: expect.any(String), reasons: ["queued_for_update"] }];
    expect(first.completion?.knowledgePages).toEqual(expected);
    expect(JSON.parse(fixture.stored(request.id)!)).toEqual({ total: 1, items: expected });

    fixture.save("operations", fixture.finalize("b").sessionId, "operations-page");
    const replay = fixture.complete(request.id, [{ decisionId }]);
    expect(replay.duplicate).toBe(true);
    expect(replay.completion?.knowledgePages).toEqual(expected);
  });

  it("falls back to the computed list for a request completed before the snapshot existed", () => {
    const fixture = setup();
    const { decisionId } = fixture.finalize("a");
    fixture.queue("operations");
    const request = fixture.open();
    fixture.complete(request.id, [{ decisionId }]);
    fixture.db.prepare("UPDATE agent_review_requests SET completion_pages_json = NULL WHERE id = ?").run(request.id);

    expect(fixture.complete(request.id, [{ decisionId }]).completion?.knowledgePages).toEqual([
      { slug: "operations", title: expect.any(String), reasons: ["queued_for_update"] },
    ]);
    fixture.save("operations", fixture.finalize("b").sessionId, "operations-page");
    expect(fixture.complete(request.id, [{ decisionId }]).completion?.knowledgePages).toEqual([]);
    expect(fixture.listed()[0]?.knowledgePages).toEqual([]);
  });

  it("falls back to the computed list when the stored value is not a page list", () => {
    const fixture = setup();
    const { decisionId } = fixture.finalize("a");
    const request = fixture.open();
    fixture.complete(request.id, [{ decisionId }]);
    for (const value of ["{}", "not json", '[{"slug":1}]']) {
      fixture.db
        .prepare("UPDATE agent_review_requests SET completion_pages_json = ? WHERE id = ?")
        .run(value, request.id);
      expect(fixture.complete(request.id, [{ decisionId }]).completion?.knowledgePages).toEqual([]);
    }
  });

  it("round-trips the column through export and import", () => {
    const fixture = setup("source.sqlite");
    const { decisionId } = fixture.finalize("a");
    fixture.queue("operations");
    const request = fixture.open();
    fixture.complete(request.id, [{ decisionId }]);
    const bundle = fixture.store.exportProjectData({ projectIds: [fixture.projectId] });
    const exported = bundle.tables.agent_review_requests.find((row) => row.id === request.id);
    expect(exported?.completion_pages_json).toBe(fixture.stored(request.id));

    const directory = makeTemporaryDirectory("work-intelligence-agent-review-pages-import-");
    tempDirs.push(directory);
    const destination = new WorkIntelligenceStore(join(directory, "destination.sqlite"));
    stores.push(destination);
    destination.importProjectData({ bundle, remap: [] });
    const db = (destination as unknown as { db: DatabaseSync }).db;
    expect(
      db.prepare("SELECT completion_pages_json AS json FROM agent_review_requests WHERE id = ?").get(request.id),
    ).toEqual({ json: fixture.stored(request.id) });
  });
});

describe("Agent review request Knowledge pages", () => {
  it("states each page as pending, updated, checked or unchanged", () => {
    const fixture = setup();
    const reviewed = fixture.finalize("a");
    fixture.queue("architecture");
    fixture.save("architecture", reviewed.sessionId, "architecture-page-1");
    fixture.queue("decisions");
    fixture.save("decisions", reviewed.sessionId, "decisions-page-1");
    fixture.queue("operations");
    fixture.queue("testing");
    const request = fixture.open();
    fixture.complete(request.id, [{ decisionId: reviewed.decisionId }]);

    const bySlug = () =>
      Object.fromEntries((fixture.listed()[0]?.knowledgePages ?? []).map((page) => [page.slug, page.state]));
    const snapshot = fixture.listed()[0]!.knowledgePages!;
    expect(snapshot.find((page) => page.slug === "architecture")?.reasons).toEqual(["cites_reviewed_session"]);
    expect(snapshot.find((page) => page.slug === "operations")?.reasons).toEqual(["queued_for_update"]);
    expect(bySlug()).toEqual({
      architecture: "unchanged",
      decisions: "unchanged",
      operations: "pending",
      testing: "pending",
    });

    fixture.queue("architecture");
    fixture.save("architecture", reviewed.sessionId, "architecture-page-2");
    fixture.save("operations", reviewed.sessionId, "operations-page-1");
    const testing = fixture.db.prepare("SELECT id FROM knowledge_pages WHERE slug = 'testing'").get()!;
    answerPage(fixture.db, String(testing.id));

    expect(bySlug()).toEqual({
      architecture: "updated",
      decisions: "unchanged",
      operations: "updated",
      testing: "checked",
    });
    fixture.queue("decisions");
    expect(bySlug().decisions).toBe("pending");
  });

  it("is present only on completed requests", () => {
    const fixture = setup();
    const { decisionId } = fixture.finalize("a");
    const open = fixture.open();
    expect(fixture.listed()[0]).not.toHaveProperty("knowledgePages");
    fixture.complete(open.id, [{ decisionId }]);
    expect(fixture.listed()[0]?.knowledgePages).toEqual([]);
    expect(fixture.store.listAgentReviewRequests({ projectId: fixture.projectId, status: "pending" })).toMatchObject({
      requests: [],
    });
    fixture.finalize("b");
    const next = fixture.open("review-2");
    const requests = fixture.listed();
    expect(requests.find((request) => request.id === next.id)).not.toHaveProperty("knowledgePages");
    expect(requests.find((request) => request.id === open.id)).toHaveProperty("knowledgePages");
  });

  it("reads a constant number of statements however many pages a request lists", () => {
    const fixture = setup();
    const reviewed = fixture.finalize("a");
    const countStatements = () => {
      const spy = vi.spyOn(fixture.db, "prepare");
      fixture.listed();
      const count = spy.mock.calls.length;
      spy.mockRestore();
      return count;
    };
    fixture.queue("operations");
    const request = fixture.open();
    fixture.complete(request.id, [{ decisionId: reviewed.decisionId }]);
    const few = countStatements();
    const slugs = ["architecture", "decisions", "testing", "build", "deploy", "security"];
    for (const slug of slugs) fixture.queue(slug);
    fixture.db
      .prepare("UPDATE agent_review_requests SET completion_pages_json = ? WHERE id = ?")
      .run(
        JSON.stringify(["operations", ...slugs].map((slug) => ({ slug, title: slug, reasons: ["queued_for_update"] }))),
        request.id,
      );
    expect(fixture.listed()[0]?.knowledgePages).toHaveLength(slugs.length + 1);
    expect(countStatements()).toBe(few);
  });
});

/** Leaves the state of the pages unread, as while it is being built again, until the trigger is dropped. */
function holdRebuilding(db: DatabaseSync): void {
  db.exec(
    `DELETE FROM projection_state WHERE name = 'knowledge_page_state';
     CREATE TRIGGER hold_pages BEFORE INSERT ON projection_state WHEN NEW.name = 'knowledge_page_state'
     BEGIN SELECT RAISE(IGNORE); END`,
  );
}

/** A finished review that lists one page: its cited source was voided, and nobody asked for an update. */
function waitingByItsSources() {
  const fixture = setup("waiting.sqlite");
  const reviewed = fixture.finalize("a");
  const other = fixture.finalize("b");
  fixture.queue("operations");
  fixture.save("operations", reviewed.sessionId, "operations-page-1");
  fixture.queue("operations");
  fixture.save("operations", other.sessionId, "operations-page-2");
  fixture.store.setSessionVoid({ sessionId: other.sessionId, voided: true, reason: "Fictional mistake." });
  buildProjections(fixture.store);
  const request = fixture.open();
  fixture.complete(request.id, [{ decisionId: reviewed.decisionId }]);
  const request0 = () => fixture.listed()[0]!;
  const states = () => (request0().knowledgePages ?? []).map((page) => page.state);
  return { ...fixture, reviewed, requestId: request.id, latest: request0, states };
}

describe("a page of a finished review while the state of the pages cannot be read", () => {
  it("is not said to be checked before, during or after the state is rebuilt", () => {
    const fixture = waitingByItsSources();
    expect(fixture.states()).toEqual(["pending"]);
    expect(fixture.latest()).not.toHaveProperty("knowledgePagesCompleteness");
    holdRebuilding(fixture.db);
    expect(fixture.states()).toEqual(["unconfirmed"]);
    expect(fixture.latest().knowledgePagesCompleteness).toMatchObject({ state: "pending", reason: "rebuilding" });
    fixture.db.exec("DROP TRIGGER hold_pages");
    buildProjections(fixture.store);
    expect(fixture.states()).toEqual(["pending"]);
  });

  it("is updated when it was saved after the review, also while the state is rebuilt", () => {
    const fixture = waitingByItsSources();
    fixture.save("operations", fixture.reviewed.sessionId, "operations-page-3");
    holdRebuilding(fixture.db);
    expect(fixture.states()).toEqual(["updated"]);
  });

  it("is pending while rebuilt when a person asked for the update", () => {
    const fixture = waitingByItsSources();
    fixture.queue("operations");
    holdRebuilding(fixture.db);
    expect(fixture.states()).toEqual(["pending"]);
  });

  it("is told the same of a review that kept no list, with the list said to be incomplete", () => {
    const fixture = waitingByItsSources();
    fixture.db.prepare("UPDATE agent_review_requests SET completion_pages_json = NULL").run();
    expect(fixture.states()).toEqual(["pending"]);
    holdRebuilding(fixture.db);
    // Recomputed from what can be read: nothing, which does not mean that no page is affected.
    expect(fixture.latest().knowledgePages).toEqual([]);
    expect(fixture.latest().knowledgePagesCompleteness).toMatchObject({ state: "pending" });
  });
});

describe("how many pages a finished review touched", () => {
  const slugs = (count: number, prefix = "page") =>
    Array.from({ length: count }, (_, index) => `${prefix}-${String(index).padStart(2, "0")}`);
  const cut = (total: number) =>
    total > 12
      ? {
          state: "partial",
          reason: "scan_window",
          unresumable: { window: "agentReview.completionPages", examined: 12, limit: 12 },
        }
      : undefined;
  /** What the Agent's answer and the Web's list say: how many pages each lists, of how many, and why not all. */
  const said = (fixture: ReturnType<typeof setup>, completion: Completion) => {
    const request = fixture.listed()[0]!;
    return {
      agent: [completion.knowledgePages.length, completion.total, completion.completeness],
      rest: [request.knowledgePages?.length, request.knowledgePagesTotal, request.knowledgePagesCompleteness],
    };
  };
  const both = (listed: number, total: number | null, completeness?: object) => ({
    agent: [listed, total, completeness],
    rest: [listed, total, completeness],
  });

  it.each([0, 12, 13, 40])("says %i, on both answers and on a replay after the pages were saved", (count) => {
    const fixture = setup();
    const { decisionId, sessionId } = fixture.finalize("a");
    for (const slug of slugs(count)) fixture.queue(slug);
    const request = fixture.open();
    const expected = both(Math.min(count, 12), count, cut(count));
    expect(said(fixture, fixture.complete(request.id, [{ decisionId }]).completion!)).toEqual(expected);
    expect(JSON.parse(fixture.stored(request.id)!)).toMatchObject({ total: count });

    for (const slug of slugs(Math.min(count, 2))) fixture.save(slug, sessionId, `${slug}-saved`);
    fixture.queue("later");
    expect(said(fixture, fixture.complete(request.id, [{ decisionId }]).completion!)).toEqual(expected);
  });

  it("counts a page that cites a reviewed Session and waits once, whichever the list leaves out", () => {
    const fixture = setup();
    const { decisionId, sessionId } = fixture.finalize("a");
    for (const slug of slugs(14, "cites")) {
      fixture.queue(slug);
      fixture.save(slug, sessionId, slug);
    }
    // Three pages do both, one of them past the first twelve that cite.
    for (const slug of ["cites-00", "cites-05", "cites-13", ...slugs(2, "waits")]) fixture.queue(slug);
    const { completion } = fixture.complete(fixture.open().id, [{ decisionId }]);
    expect(said(fixture, completion!)).toEqual(both(12, 16, cut(16)));
  });

  it("counts the citing pages of a project that is no longer tracked, whose waiting ones are not listed", () => {
    const fixture = setup();
    const { sessionId } = fixture.finalize("a");
    for (const slug of slugs(2, "cites")) {
      fixture.queue(slug);
      fixture.save(slug, sessionId, slug);
      fixture.queue(slug);
    }
    fixture.queue("waits");
    fixture.store.updateProject(fixture.projectId, { status: "paused" });
    buildProjections(fixture.store);
    const pages = new KnowledgePageList(fixture.db, false);
    expect(pages.ofReview(fixture.projectId, new Set([sessionId]), 12)).toMatchObject({ total: 2, pages: [{}, {}] });
  });

  it.each([12, 3, 0])("does not guess it for a list of %i an earlier version stored without it", (count) => {
    const fixture = setup();
    const { decisionId } = fixture.finalize("a");
    const request = fixture.open();
    fixture.complete(request.id, [{ decisionId }]);
    const pages = slugs(count).map((slug) => ({ slug, title: slug, reasons: ["queued_for_update"] }));
    fixture.db.prepare("UPDATE agent_review_requests SET completion_pages_json = ?").run(JSON.stringify(pages));
    expect(said(fixture, fixture.complete(request.id, [{ decisionId }]).completion!)).toEqual(both(count, null));
  });

  it("does not say it while the state of the pages is behind, and says it once it is not", () => {
    const fixture = setup("behind.sqlite");
    const { decisionId } = fixture.finalize("a");
    for (const slug of slugs(13)) fixture.queue(slug);
    const request = fixture.open();
    fixture.complete(request.id, [{ decisionId }]);
    const stored = fixture.stored(request.id);
    holdRebuilding(fixture.db);
    // What was counted when the review finished still holds; whether its pages wait now cannot be told.
    expect(fixture.listed()[0]).toMatchObject({
      knowledgePagesTotal: 13,
      knowledgePagesCompleteness: { state: "pending", unresumable: cut(13)!.unresumable },
    });
    fixture.db.prepare("UPDATE agent_review_requests SET completion_pages_json = NULL").run();
    const pending = { state: "pending", reason: "rebuilding", projection: "knowledge_page_state" };
    expect(said(fixture, fixture.complete(request.id, [{ decisionId }]).completion!)).toEqual(both(12, null, pending));
    fixture.db.exec("DROP TRIGGER hold_pages");
    buildProjections(fixture.store);
    expect(said(fixture, fixture.complete(request.id, [{ decisionId }]).completion!)).toEqual(both(12, 13, cut(13)));
    expect(JSON.parse(stored!)).toMatchObject({ total: 13 });
  });

  it("computes the list again when the stored total cannot be that of the stored list", () => {
    const fixture = setup();
    const { decisionId } = fixture.finalize("a");
    const request = fixture.open();
    fixture.complete(request.id, [{ decisionId }]);
    const items = [{ slug: "gone", title: "Gone", reasons: [] }];
    for (const value of [{ items }, { total: 0, items }, { total: 1.5, items }, { total: "1", items }, { total: 1 }]) {
      fixture.db.prepare("UPDATE agent_review_requests SET completion_pages_json = ?").run(JSON.stringify(value));
      expect(said(fixture, fixture.complete(request.id, [{ decisionId }]).completion!)).toEqual(both(0, 0));
    }
  });
});
