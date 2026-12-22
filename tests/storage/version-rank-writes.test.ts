import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataTable } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { compareRanks, snapshotRanked } from "../helpers/version-rank.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function tick(): void {
  vi.setSystemTime(Date.now() + 60_000);
}

/** Answers `result` when it has the expected outcome, so a step that did nothing fails loudly. */
function expectOutcome<T extends { outcome: string }, K extends T["outcome"]>(result: T, outcome: K) {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result)}.`);
  return result as Extract<T, { outcome: K }>;
}

function setup() {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const parent = mkdtempSync(join(tmpdir(), "wi-version-writes-"));
  tempDirs.push(parent);
  const root = join(parent, "orchard");
  mkdirSync(root);
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  let keys = 0;
  const key = () => `key-${(keys += 1)}`;
  const finalize = (nextSteps: string[] = [], decisions: string[] = [], changedFiles: string[] = [], extra = {}) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key(),
      title: `Session ${keys}`,
      summary: "Fictional summary.",
      workSummary: {
        outcomes: ["Fictional outcome"],
        scope: [],
        decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" as const })),
        verification: [],
        nextSteps,
      },
      changedFiles,
      verification: { status: "passed" },
      ...extra,
    });
    return expectOutcome(result, "finalized").session.id;
  };
  const record = (title: string, appliesTo: string[] = []) =>
    expectOutcome(
      store.recordKnowledge({
        projectRoot: root,
        idempotencyKey: key(),
        kind: "gotcha",
        title,
        body: `${title} body.`,
        appliesTo,
      }),
      "knowledge_recorded",
    ).knowledge.id;
  return { store, db, root, projectId: project.id, key, finalize, record };
}

type Fixture = ReturnType<typeof setup>;

/**
 * Runs `write` and holds it to the invariant: a row whose portable columns changed ranks above what it replaced,
 * and the tables the write is for did change. `sameInstant` keeps the clock still, so that only a version that
 * moves forward from the row's own passes; the other writes take the clock's time, a minute later. A `replay`
 * write is one a caller may send again: a minute later it leaves every ranked row as it was.
 */
function step(
  fixture: Fixture,
  name: string,
  tables: ProjectDataTable[],
  write: () => unknown,
  { sameInstant = false, replay = false } = {},
) {
  if (!sameInstant) tick();
  const before = snapshotRanked(fixture.db);
  write();
  const { changed, violations } = compareRanks(before, snapshotRanked(fixture.db));
  expect({ name, violations, missing: tables.filter((table) => !changed.includes(table)) }).toEqual({
    name,
    violations: [],
    missing: [],
  });
  if (!replay) return;
  const written = snapshotRanked(fixture.db);
  tick();
  write();
  expect({ name, rows: snapshotRanked(fixture.db) }).toEqual({ name, rows: written });
}

/** A decision, a candidate and a stale Knowledge entry an Agent reviewed, so that each can be overturned. */
function reviewed(fixture: Fixture) {
  const { store, db, root } = fixture;
  const stale = fixture.record("Stale orchard", ["src/stale/**"]);
  tick();
  const sessionId = fixture.finalize([], ["Use the shared crate cache"], ["src/stale/file.ts"]);
  const decisionId = store.getSessionDetail(sessionId)!.decisions![0]!.id;
  const request = expectOutcome(store.requestKnowledgeCandidates(root), "knowledge_candidate_request").request;
  const candidateId = expectOutcome(
    store.submitKnowledgeCandidates({
      requestId: request.id,
      candidates: [
        {
          sourceSessionId: sessionId,
          kind: "gotcha",
          title: "Cache keys include the lockfile",
          body: "Fictional body.",
          appliesTo: ["src/orchard/**"],
          rationale: "The handoff describes the failure.",
        },
      ],
    }),
    "knowledge_candidates_submitted",
  ).candidates[0]!.id;
  const open = () =>
    expectOutcome(
      store.requestAgentReview({ projectRoot: root, idempotencyKey: fixture.key() }),
      "agent_review_request",
    ).request.id;
  const submit = (requestId: string) =>
    expectOutcome(
      store.submitAgentReviewVerdicts({
        requestId,
        idempotencyKey: fixture.key(),
        verdicts: [
          { itemKind: "decision", itemId: decisionId, verdict: "confirm", reason: "Fictional." },
          { itemKind: "candidate", itemId: candidateId, verdict: "reject", reason: "Fictional." },
          { itemKind: "knowledge", itemId: stale, verdict: "confirm", reason: "Fictional." },
        ],
      }),
      "agent_review_verdicts_submitted",
    );
  const overturn = (itemKind: "decision" | "candidate" | "knowledge", itemId: string) =>
    expectOutcome(overturnAsListed(store, db, { projectRoot: root, itemKind, itemId }), "agent_review_overturned");
  return { sessionId, decisionId, candidateId, stale, open, submit, overturn };
}

describe("every public write ranks the rows it changes above what they replace", () => {
  it("Agent review: verdicts, overturn and cancellation", () => {
    const fixture = setup();
    const items = reviewed(fixture);
    const requestId = items.open();
    step(
      fixture,
      "submit verdicts",
      ["session_decisions", "knowledge_candidates", "knowledge", "agent_review_requests", "agent_review_request_items"],
      () => items.submit(requestId),
    );
    step(
      fixture,
      "overturn decision",
      ["session_decisions", "agent_review_request_items"],
      () => items.overturn("decision", items.decisionId),
      { sameInstant: true },
    );
    step(
      fixture,
      "overturn candidate",
      ["knowledge_candidates", "agent_review_request_items"],
      () => items.overturn("candidate", items.candidateId),
      { sameInstant: true },
    );
    step(fixture, "overturn Knowledge", ["knowledge", "agent_review_request_items"], () =>
      items.overturn("knowledge", items.stale),
    );
    fixture.finalize([], ["Prune in winter"]);
    const review = expectOutcome(
      fixture.store.requestAgentReview({ projectRoot: fixture.root, idempotencyKey: fixture.key() }),
      "agent_review_request",
    ).request;
    step(fixture, "cancel review", ["agent_review_requests"], () => fixture.store.cancelAgentReviewRequest(review.id));
  });

  it("Knowledge: edit, archive, restore, feedback, convention and supersede", () => {
    const fixture = setup();
    const { store, root } = fixture;
    const same = { sameInstant: true };
    const id = fixture.record("Orchard rule", ["src/orchard/**"]);
    const update = (input: object) => () =>
      expectOutcome(store.updateKnowledge({ projectRoot: root, knowledgeId: id, ...input }), "knowledge_updated");
    step(fixture, "edit", ["knowledge"], update({ body: "Edited." }), same);
    step(fixture, "archive for replay", ["knowledge"], update({ status: "archived" }), same);
    step(fixture, "restore for replay", ["knowledge"], update({ status: "active" }), same);
    step(fixture, "confirm", ["knowledge"], update({ confirm: true }), same);
    step(fixture, "set convention", [], () =>
      store.setKnowledgeConvention({ projectRoot: root, knowledgeId: id, confirmed: true }),
    );
    step(fixture, "archive", ["knowledge"], update({ status: "archived" }), same);
    step(fixture, "restore", ["knowledge"], update({ status: "active" }), same);
    tick();
    step(fixture, "feedback contradicted", ["knowledge"], () =>
      fixture.finalize([], [], [], { contradictedKnowledgeIds: [id] }),
    );
    step(fixture, "feedback applied", ["knowledge"], () => fixture.finalize([], [], [], { appliedKnowledgeIds: [id] }));
    step(
      fixture,
      "supersede",
      ["knowledge"],
      () =>
        store.recordKnowledge({
          projectRoot: root,
          idempotencyKey: fixture.key(),
          kind: "gotcha",
          title: "Orchard rule two",
          body: "Replaces the first.",
          supersedesId: id,
        }),
      same,
    );
  });

  it("outstanding items: status, batch, resolve, rewording and hiding", () => {
    const fixture = setup();
    const { store, root } = fixture;
    const same = { sameInstant: true };
    const sessionId = fixture.finalize(["Prune the pears", "Water the figs", "Mend the fence", "Order the nets"]);
    const items = () => {
      const result = store.listOutstandingItems({ projectRoot: root });
      return expectOutcome(result, "outstanding_items").items;
    };
    const [first, second, third] = items().map((item) => item.id) as [string, string, string];
    step(fixture, "status", ["outstanding_items"], () => store.updateOutstandingItemStatus(first, "completed"), same);
    step(
      fixture,
      "batch",
      ["outstanding_items"],
      () => store.batchUpdateOutstandingItemStatus({ itemIds: [first, second], status: "not_needed" }),
      same,
    );
    tick();
    const later = fixture.finalize();
    step(
      fixture,
      "resolve",
      ["outstanding_items"],
      () => store.resolveOutstandingItems({ sessionId: later, resolvedOutstandingItemIds: [third] }),
      same,
    );
    step(fixture, "reword", ["outstanding_items", "sessions"], () =>
      store.updateSessionWorkSummary({
        sessionId,
        idempotencyKey: fixture.key(),
        mode: "patch",
        workSummary: { nextSteps: ["Prune the pears", "Water the figs", "Mend the fence", "Order two nets"] },
      }),
    );
    step(fixture, "void Session", ["sessions"], () =>
      store.setSessionVoid({ sessionId, voided: true, reason: "Fictional." }),
    );
    step(fixture, "restore Session", ["sessions"], () => store.setSessionVoid({ sessionId, voided: false }));
  });

  it("Sessions, evidence, diagrams, links and pages", () => {
    const fixture = setup();
    const { store, root } = fixture;
    const sessionId = fixture.finalize(["Prune the pears"], ["Keep the nets"]);
    const other = fixture.finalize();
    step(fixture, "metadata", ["sessions"], () =>
      store.updateSessionMetadata({ sessionId, changedFiles: ["src/a.ts"] }),
    );
    step(fixture, "verification", ["sessions"], () =>
      store.updateSessionVerification(sessionId, { status: "failed", summary: "Fictional." }),
    );
    step(fixture, "summary", ["sessions"], () =>
      store.updateSessionSummary({ sessionId, idempotencyKey: fixture.key(), summary: "Another summary." }),
    );
    step(fixture, "title", ["sessions"], () => store.updateSessionTitle({ sessionId, title: "Another title" }));
    step(fixture, "link", ["sessions"], () =>
      store.linkSessions({ sessionId, relatedSessionId: other, relation: "continues", linked: true }),
    );
    step(fixture, "review decision", ["session_decisions"], () =>
      store.reviewSessionDecision({
        decisionId: store.getSessionDetail(sessionId)!.decisions![0]!.id,
        projectRoot: root,
        reviewStatus: "confirmed",
      }),
    );
    const evidence = expectOutcome(
      store.attachEvidence({ sessionId, kind: "test", reference: "pnpm test", summary: "Fictional." }),
      "evidence_attached",
    ).evidence;
    step(fixture, "void evidence", ["evidence"], () =>
      store.setEvidenceVoid({ evidenceId: evidence.id, voided: true, reason: "Fictional." }),
    );
    const diagram = expectOutcome(
      store.attachDiagram({
        sessionId,
        idempotencyKey: fixture.key(),
        title: "Flow",
        kind: "architecture",
        formatVersion: 1,
        source: JSON.stringify({ version: 1, nodes: [{ id: "entry", label: "Entry" }] }),
      }),
      "diagram_attached",
    ).diagram;
    step(fixture, "void diagram", [], () =>
      store.setDiagramVoid({ diagramId: diagram.id, voided: true, reason: "Fictional." }),
    );
    const save = (content: string) => () => {
      const read = expectOutcome(
        store.getKnowledgePageContext({ projectRoot: root, slug: "build" }),
        "knowledge_page_context",
      );
      expectOutcome(
        store.saveKnowledgePage({
          projectRoot: root,
          slug: "build",
          idempotencyKey: fixture.key(),
          sections: [{ heading: "Build", content, sourceSessionIds: [sessionId] }],
          reviewToken: read.reviewToken,
        }),
        "knowledge_page_saved",
      );
    };
    step(fixture, "request page", [], () =>
      expectOutcome(
        store.requestKnowledgePageUpdate({
          projectRoot: root,
          slug: "build",
          title: "Build",
          question: "How is the orchard built?",
        }),
        "knowledge_page_update_requested",
      ),
    );
    step(fixture, "save page", ["knowledge_pages"], save("First."));
    step(fixture, "save page again", ["knowledge_pages"], save("Second."));
  });

  it("requests: report and backfill cancellation and retry", () => {
    const fixture = setup();
    const { store, projectId } = fixture;
    const same = { sameInstant: true };
    fixture.finalize([], [], [], { verification: { status: "not_run" } });
    const report = expectOutcome(
      store.createReportSynthesisRequest({ period: "day", date: "2030-01-01", projectId, idempotencyKey: "report" }),
      "report_synthesis_request",
    ).request;
    step(
      fixture,
      "cancel report",
      ["report_synthesis_requests"],
      () => store.cancelReportSynthesisRequest(report.id),
      same,
    );
    step(
      fixture,
      "retry report",
      ["report_synthesis_requests"],
      () => store.retryReportSynthesisRequest(report.id),
      same,
    );
    const backfill = expectOutcome(
      store.createMetadataBackfillRequest({ projectId }),
      "metadata_backfill_request",
    ).request;
    step(
      fixture,
      "cancel backfill",
      ["metadata_backfill_requests"],
      () => store.cancelMetadataBackfillRequest(backfill.id),
      same,
    );
  });
});

describe("the remaining public writes", () => {
  it("candidates: cancel a request and decide a candidate", () => {
    const fixture = setup();
    const { store, root } = fixture;
    const sessionId = fixture.finalize([], ["Use the shared crate cache"]);
    const open = () => expectOutcome(store.requestKnowledgeCandidates(root), "knowledge_candidate_request").request.id;
    const first = open();
    step(
      fixture,
      "cancel candidate request",
      ["knowledge_candidate_requests"],
      () => store.cancelKnowledgeCandidateRequest(first),
      { replay: true },
    );
    const second = open();
    step(fixture, "read candidate context", ["knowledge_candidate_requests"], () =>
      store.getKnowledgeCandidateContext({ requestId: second }),
    );
    let candidateId = "";
    step(fixture, "submit candidates", ["knowledge_candidate_requests"], () => {
      candidateId = expectOutcome(
        store.submitKnowledgeCandidates({
          requestId: second,
          candidates: [
            {
              sourceSessionId: sessionId,
              kind: "gotcha",
              title: "Cache keys include the lockfile",
              body: "Fictional body.",
              rationale: "The handoff describes the failure.",
            },
          ],
        }),
        "knowledge_candidates_submitted",
      ).candidates[0]!.id;
    });
    step(
      fixture,
      "accept candidate",
      ["knowledge_candidates"],
      () => store.decideKnowledgeCandidate({ candidateId, decision: "accept" }),
      { replay: true },
    );
  });

  it("knowledge page edit and checked mark, attention preference", () => {
    const fixture = setup();
    const { store, root, projectId } = fixture;
    const sessionId = fixture.finalize([], ["Keep the nets"]);
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "build", title: "Build", question: "How?" });
    const read = expectOutcome(
      store.getKnowledgePageContext({ projectRoot: root, slug: "build" }),
      "knowledge_page_context",
    );
    const saved = expectOutcome(
      store.saveKnowledgePage({
        projectRoot: root,
        slug: "build",
        idempotencyKey: fixture.key(),
        sections: [{ heading: "Build", content: "First.", sourceSessionIds: [sessionId] }],
        reviewToken: read.reviewToken,
      }),
      "knowledge_page_saved",
    );
    step(fixture, "edit page", ["knowledge_pages"], () =>
      store.updateKnowledgePage({
        pageId: saved.page.id,
        sections: [{ heading: "Build", content: "Edited by hand.", sourceSessionIds: [sessionId] }],
      }),
    );
    const later = fixture.finalize();
    step(fixture, "mark page checked", [], () =>
      expectOutcome(
        store.markKnowledgePageChecked({ projectRoot: root, slug: "build", throughSessionId: later }),
        "knowledge_page_checked",
      ),
    );
    const item = () => {
      const result = expectOutcome(store.getAttention({ projectId, kind: "decision" }), "attention");
      const suppressed = store.getAttention({ projectId, kind: "decision", view: "suppressed" });
      return result.items[0] ?? expectOutcome(suppressed, "attention").items[0]!;
    };
    const prefer = (action: "hide" | "restore") => () => {
      const current = item();
      store.updateAttentionPreference({
        projectId,
        kind: current.kind,
        sourceId: current.sourceId,
        sourceRevision: current.sourceRevision,
        expectedRevision: current.preference!.revision,
        action,
      });
    };
    step(fixture, "hide pointer", [], prefer("hide"));
    step(fixture, "restore pointer", ["attention_preferences"], prefer("restore"), { sameInstant: false });
  });

  it("backfill read and apply, report read and save", () => {
    const fixture = setup();
    const { store, projectId } = fixture;
    const sessionId = fixture.finalize([], [], [], { verification: { status: "not_run" } });
    const backfill = expectOutcome(store.createMetadataBackfillRequest({ projectId }), "metadata_backfill_request")
      .request.id;
    step(fixture, "read backfill", ["metadata_backfill_requests"], () =>
      store.getMetadataBackfillContext({ requestId: backfill }),
    );
    step(fixture, "apply backfill", ["sessions"], () =>
      expectOutcome(
        store.applyMetadataBackfill({
          requestId: backfill,
          updates: [{ sessionId, changedFiles: ["src/a.ts"], verification: { status: "passed", summary: "Checked." } }],
        }),
        "backfill_applied",
      ),
    );
    const report = expectOutcome(
      store.createReportSynthesisRequest({ period: "day", date: "2030-01-01", projectId, idempotencyKey: "report" }),
      "report_synthesis_request",
    ).request.id;
    step(fixture, "read report", ["report_synthesis_requests"], () =>
      store.getReportSynthesisContext({ requestId: report }),
    );
    step(fixture, "save report", ["report_synthesis_requests"], () =>
      expectOutcome(
        store.saveReportSummary({
          requestId: report,
          title: "Fictional report",
          executiveSummary: "A fictional day.",
          highlights: [],
          risks: [],
          decisions: [],
          nextSteps: [],
          sourceSessionIds: [sessionId],
          generatedByAgent: "claude",
          promptVersion: "report-synthesis-v2",
        }),
        "report_summary_saved",
      ),
    );
  });

  it("outstanding cleanup: submit and cancel", () => {
    const fixture = setup();
    const { store, root, projectId } = fixture;
    fixture.finalize(["Known limitation"]);
    const items = expectOutcome(store.listOutstandingItems({ projectRoot: root }), "outstanding_items").items;
    const create = () =>
      expectOutcome(
        store.createOutstandingCleanupRequest({ projectId, idempotencyKey: fixture.key() }),
        "outstanding_cleanup_request_created",
      ).request.id;
    const first = create();
    step(
      fixture,
      "cancel cleanup",
      ["outstanding_cleanup_requests"],
      () => store.cancelOutstandingCleanupRequest(first),
      {
        replay: true,
      },
    );
    const second = create();
    step(
      fixture,
      "submit cleanup",
      ["outstanding_items", "outstanding_cleanup_requests"],
      () =>
        expectOutcome(
          store.submitOutstandingCleanupProposals({
            requestId: second,
            idempotencyKey: "cleanup-result",
            examinedItemIds: [items[0]!.id],
            proposals: [{ itemId: items[0]!.id, status: "acknowledged", reason: "Fictional.", evidenceSessionIds: [] }],
          }),
          "outstanding_cleanup_proposals_submitted",
        ),
      { replay: true },
    );
  });
});

/** Writes that a caller may send again, and versions that already lie ahead of the clock (a late completion time). */
describe("a resent write and a version ahead of the clock", () => {
  const AHEAD = "2031-01-01T00:00:00.000Z";
  const row = (fixture: Fixture, table: "knowledge" | "outstanding_items", id: string) =>
    fixture.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as { updated_at: string };

  function cleanup() {
    const fixture = setup();
    const { store, root, projectId } = fixture;
    fixture.finalize(["Known limitation"]);
    const items = expectOutcome(store.listOutstandingItems({ projectRoot: root }), "outstanding_items").items;
    const itemId = items[0]!.id;
    // As a completion time filled in late leaves it, before the cleanup request snapshots the item.
    fixture.db.prepare("UPDATE outstanding_items SET updated_at = ? WHERE id = ?").run(AHEAD, itemId);
    const requestId = expectOutcome(
      store.createOutstandingCleanupRequest({ projectId, idempotencyKey: "cleanup" }),
      "outstanding_cleanup_request_created",
    ).request.id;
    const submit = () =>
      expectOutcome(
        store.submitOutstandingCleanupProposals({
          requestId,
          idempotencyKey: "cleanup-result",
          examinedItemIds: [itemId],
          proposals: [{ itemId, status: "acknowledged", reason: "Fictional.", evidenceSessionIds: [] }],
        }),
        "outstanding_cleanup_proposals_submitted",
      );
    return { fixture, itemId, submit };
  }

  it("a cleanup result moves its item's version forward once, however often it is sent", () => {
    const { fixture, itemId, submit } = cleanup();
    submit();
    const written = row(fixture, "outstanding_items", itemId);
    expect(written.updated_at > AHEAD).toBe(true);
    tick();
    submit();
    expect(row(fixture, "outstanding_items", itemId)).toEqual(written);
  });

  it.each(["finalize", "metadata"] as const)(
    "a contradiction moves the version forward once, however often the %s write is sent",
    (path) => {
      const fixture = setup();
      const { store } = fixture;
      const id = fixture.record("Orchard rule");
      tick();
      const sessionId = fixture.finalize();
      fixture.db.prepare("UPDATE knowledge SET updated_at = ? WHERE id = ?").run(AHEAD, id);
      const input = {
        projectRoot: fixture.root,
        idempotencyKey: "contradiction",
        title: "Contradicting Session",
        summary: "Fictional summary.",
        changedFiles: [],
        verification: { status: "passed" as const },
        contradictedKnowledgeIds: [id],
      };
      const report =
        path === "finalize"
          ? () => store.finalizeSession(input)
          : () => store.updateSessionMetadata({ sessionId, contradictedKnowledgeIds: [id] });
      tick();
      report();
      const written = row(fixture, "knowledge", id);
      expect(written.updated_at > AHEAD).toBe(true);
      tick();
      report();
      expect(row(fixture, "knowledge", id)).toEqual(written);
    },
  );
});

describe("an overturned review", () => {
  it.each(IMPORT_PATHS)("is not undone by an export made before it (%s path)", (path) => {
    const fixture = setup();
    const { store, db, projectId } = fixture;
    const items = reviewed(fixture);
    tick();
    items.submit(items.open());
    const older = store.exportProjectData({ type: "project", projectId });
    items.overturn("decision", items.decisionId);
    items.overturn("candidate", items.candidateId);
    const state = () => ({
      decision: db.prepare("SELECT review_status FROM session_decisions WHERE id = ?").get(items.decisionId),
      candidate: db.prepare("SELECT status FROM knowledge_candidates WHERE id = ?").get(items.candidateId),
    });
    const overturned = state();
    expect(overturned).toEqual({ decision: { review_status: "pending" }, candidate: { status: "proposed" } });
    tick();
    importThrough(path, store, older, { strategy: "newer-wins" });
    expect(state()).toEqual(overturned);
  });
});
