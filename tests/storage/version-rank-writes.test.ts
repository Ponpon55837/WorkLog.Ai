import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataTable } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { compareRanks, snapshotRanked } from "../helpers/version-rank.js";
import { currentReviewToken } from "../helpers/knowledge-page-fixture.js";
import { buildProjections } from "../helpers/build-projections.js";
import { everyProject } from "../helpers/every-project.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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
  buildProjections(store);
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const parent = makeTemporaryDirectory("wi-version-writes-");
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
      store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: key(),
          kind: "gotcha",
          title,
          body: `${title} body.`,
          appliesTo,
        },
        "agent",
      ),
      "knowledge_recorded",
    ).knowledge.id;
  return { store, db, root, projectId: project.id, key, finalize, record };
}

type Fixture = ReturnType<typeof setup>;

/** Why a write has no idempotent resend: sent again it is one more write, and it advances. */
const UNKEYED = "no idempotency key, so the second call is one more write";

/**
 * Runs `write` and holds it to the invariant: a row whose portable columns changed ranks above what it replaced,
 * and the tables the write is for did change. `sameInstant` keeps the clock still, so that only a version that
 * moves forward from the row's own passes; the other writes take the clock's time, a minute later.
 *
 * The same call is then sent again a minute later. It must leave every portable column as it was, whether it is
 * answered as a duplicate or refused; `writesAgain` names why a write has no such resend, and is checked too.
 */
function step(
  fixture: Fixture,
  name: string,
  tables: ProjectDataTable[],
  write: () => unknown,
  { sameInstant = false, writesAgain }: { sameInstant?: boolean; writesAgain?: string } = {},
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
  const written = snapshotRanked(fixture.db);
  tick();
  try {
    write();
  } catch (error) {
    // A refused resend fails `expectOutcome`; what matters is the rows.
    if (!(error instanceof Error)) throw error;
  }
  const again = compareRanks(written, snapshotRanked(fixture.db));
  expect({ name, violations: again.violations }).toEqual({ name, violations: [] });
  expect({ name, writtenAgain: again.changed.length > 0, writesAgain }).toEqual({
    name,
    writtenAgain: writesAgain !== undefined,
    writesAgain,
  });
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
      store.submitAgentReviewVerdicts(
        asRead(store, {
          requestId,
          idempotencyKey: fixture.key(),
          verdicts: [
            { itemKind: "decision", itemId: decisionId, verdict: "confirm", reason: "Fictional." },
            { itemKind: "candidate", itemId: candidateId, verdict: "reject", reason: "Fictional." },
            { itemKind: "knowledge", itemId: stale, verdict: "confirm", reason: "Fictional." },
          ],
        }),
      ),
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
      "read review context",
      ["agent_review_requests"],
      () => fixture.store.getAgentReviewContext({ requestId }),
      { writesAgain: "each read re-stamps when the Agent started" },
    );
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
    step(fixture, "overturn Knowledge", ["agent_review_request_items"], () => items.overturn("knowledge", items.stale));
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
    const unkeyed = { ...same, writesAgain: UNKEYED };
    const id = fixture.record("Orchard rule", ["src/orchard/**"]);
    const update =
      (input: object, actor: "agent" | "user" = "agent") =>
      () =>
        expectOutcome(
          store.updateKnowledge({ projectRoot: root, knowledgeId: id, ...input }, actor),
          "knowledge_updated",
        );
    step(fixture, "edit", ["knowledge"], update({ body: "Edited." }), unkeyed);
    step(fixture, "archive for replay", ["knowledge"], update({ status: "archived" }), unkeyed);
    step(fixture, "restore for replay", ["knowledge"], update({ status: "active" }), unkeyed);
    step(fixture, "confirm", ["knowledge"], update({ confirm: true }), unkeyed);
    step(fixture, "set convention", [], () =>
      store.setKnowledgeConvention({ projectRoot: root, knowledgeId: id, confirmed: true }),
    );
    // The convention makes these the person's writes.
    step(fixture, "archive", ["knowledge"], update({ status: "archived" }, "user"), unkeyed);
    step(fixture, "restore", ["knowledge"], update({ status: "active" }, "user"), unkeyed);
    tick();
    step(fixture, "feedback contradicted", [], () =>
      fixture.finalize([], [], [], { idempotencyKey: "contradicted", contradictedKnowledgeIds: [id] }),
    );
    step(fixture, "feedback applied", [], () =>
      fixture.finalize([], [], [], { idempotencyKey: "applied", appliedKnowledgeIds: [id] }),
    );
    step(
      fixture,
      "supersede",
      ["knowledge"],
      () =>
        store.recordKnowledge(
          {
            projectRoot: root,
            idempotencyKey: fixture.key(),
            kind: "gotcha",
            title: "Orchard rule two",
            body: "Replaces the first.",
            supersedesId: id,
          },
          "agent",
        ),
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
    step(
      fixture,
      "status",
      ["outstanding_items"],
      () => store.updateOutstandingItemStatus(first, "completed", "web"),
      same,
    );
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
      store.updateSessionWorkSummary(
        {
          sessionId,
          idempotencyKey: "reword",
          mode: "patch",
          workSummary: { nextSteps: ["Prune the pears", "Water the figs", "Mend the fence", "Order two nets"] },
        },
        "web",
      ),
    );
    step(fixture, "reorder", ["outstanding_items", "sessions"], () =>
      store.updateSessionWorkSummary(
        {
          sessionId,
          idempotencyKey: "reorder",
          mode: "patch",
          workSummary: { nextSteps: ["Water the figs", "Prune the pears", "Mend the fence", "Order two nets"] },
        },
        "web",
      ),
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
    step(fixture, "provenance", ["sessions"], () =>
      store.updateSessionMetadata({
        sessionId,
        changedFiles: ["src/a.ts"],
        changedFilesProvenance: [{ path: "src/a.ts", sources: ["git"] }],
      }),
    );
    const unlisted = fixture.finalize([], [], [], { changedFiles: undefined });
    step(fixture, "no files, confirmed", ["sessions"], () =>
      store.updateSessionMetadata({ sessionId: unlisted, changedFiles: [], changedFilesMode: "replace" }),
    );
    step(fixture, "verification", ["sessions"], () =>
      store.updateSessionVerification(sessionId, { status: "failed", summary: "Fictional." }, "agent"),
    );
    step(fixture, "summary", ["sessions"], () =>
      store.updateSessionSummary({ sessionId, idempotencyKey: "summary", summary: "Another summary." }),
    );
    step(fixture, "title", ["sessions"], () => store.updateSessionTitle({ sessionId, title: "Another title" }));
    // A link moves only the Session's `updated_at`, which is no version of it.
    step(fixture, "link", [], () =>
      store.linkSessions({ sessionId, relatedSessionId: other, relation: "continues", linked: true }, "agent"),
    );
    step(fixture, "review decision", ["session_decisions"], () =>
      store.reviewSessionDecision({
        decisionId: store.getSessionDetail(sessionId)!.decisions![0]!.id,
        projectRoot: root,
        reviewStatus: "confirmed",
      }),
    );
    step(fixture, "git metadata", ["sessions"], () =>
      store.updateSessionMetadata({
        sessionId,
        git: { commitSha: "0123456789abcdef0123456789abcdef01234567", branch: "main" },
        startedAt: "2029-12-31T23:00:00.000Z",
        completedAt: "2030-01-01T00:00:30.000Z",
      }),
    );
    const link = (linked: boolean) => () =>
      store.linkSessions({ sessionId, relatedSessionId: other, relation: "continues", linked }, "agent");
    step(fixture, "unlink", [], link(false));
    step(fixture, "relink", [], link(true));
    const job = (status: "in_progress" | "passed", nextSteps: string[], decisions: string[]) => () =>
      fixture.finalize(nextSteps, decisions, [], {
        idempotencyKey: "job",
        title: "Job",
        summary: `Job ${status}.`,
        verification: { status },
      });
    job("in_progress", ["Sow the rye", "Turn the soil"], ["Plant in rows", "Water at dawn"])();
    step(
      fixture,
      "finalize in place",
      ["sessions", "outstanding_items"],
      job("passed", ["Turn the soil twice"], ["Water at dusk", "Plant in rows"]),
    );
    const jobId = job("passed", ["Turn the soil twice"], ["Water at dusk", "Plant in rows"])();
    const sketch = (status: "in_progress" | "passed", label: string) => () =>
      fixture.finalize([], [], [], {
        idempotencyKey: "sketch",
        title: "Sketch",
        summary: `Sketch ${status}.`,
        verification: { status },
        diagrams: [
          {
            kind: "architecture" as const,
            formatVersion: 1 as const,
            title: label,
            source: JSON.stringify({ version: 1, nodes: [{ id: "shed", label }], edges: [] }),
          },
        ],
      });
    sketch("in_progress", "Fictional shed")();
    step(fixture, "replace diagrams", ["sessions"], sketch("passed", "Fictional barn"));
    step(fixture, "rewrite decisions", ["sessions"], () =>
      store.updateSessionWorkSummary(
        {
          sessionId: jobId,
          idempotencyKey: "decisions",
          mode: "patch",
          workSummary: {
            decisions: [
              { text: "Water at noon", origin: "agent_autonomous" },
              { text: "Water at dusk", origin: "agent_autonomous" },
            ],
          },
        },
        "web",
      ),
    );
    const evidence = expectOutcome(
      store.attachEvidence({ sessionId, kind: "test", reference: "pnpm test", summary: "Fictional." }),
      "evidence_attached",
    ).evidence;
    step(fixture, "void evidence", ["evidence"], () =>
      store.setEvidenceVoid({ evidenceId: evidence.id, voided: true, reason: "Fictional." }),
    );
    step(
      fixture,
      "restore evidence",
      ["evidence"],
      () => store.setEvidenceVoid({ evidenceId: evidence.id, voided: false }),
      { sameInstant: true },
    );
    const revoided = expectOutcome(
      store.setEvidenceVoid({ evidenceId: evidence.id, voided: true, reason: "Fictional." }),
      "evidence_void_updated",
    ).evidence;
    step(
      fixture,
      "correct evidence",
      ["evidence"],
      () =>
        store.attachEvidence({
          sessionId,
          kind: "test",
          reference: "pnpm test",
          summary: "Corrected.",
          correctsVoidedAt: revoided.voided!.at,
        }),
      { sameInstant: true },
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
    step(fixture, "void diagram", ["session_diagrams"], () =>
      store.setDiagramVoid({ diagramId: diagram.id, voided: true, reason: "Fictional." }),
    );
    step(
      fixture,
      "restore diagram",
      ["session_diagrams"],
      () => store.setDiagramVoid({ diagramId: diagram.id, voided: false }),
      { sameInstant: true },
    );
    /** One save as an Agent sends it; calling the result again resends it. */
    const save = (content: string, idempotencyKey: string) => {
      const read = expectOutcome(
        store.getKnowledgePageContext({ projectRoot: root, slug: "build" }),
        "knowledge_page_context",
      );
      return () =>
        expectOutcome(
          store.saveKnowledgePage({
            projectRoot: root,
            slug: "build",
            idempotencyKey,
            sections: [{ heading: "Build", content, sourceSessionIds: [sessionId] }],
            reviewToken: read.reviewToken,
          }),
          "knowledge_page_saved",
        );
    };
    step(
      fixture,
      "request page",
      [],
      () =>
        expectOutcome(
          store.requestKnowledgePageUpdate({
            projectRoot: root,
            slug: "build",
            title: "Build",
            question: "How is the orchard built?",
          }),
          "knowledge_page_update_requested",
        ),
      { writesAgain: "each request is a new request on the page" },
    );
    step(fixture, "save page", ["knowledge_pages"], save("First.", "page-1"));
    step(fixture, "save page again", ["knowledge_pages"], save("Second.", "page-2"));
    const patch = () => {
      const read = expectOutcome(
        store.getKnowledgePageContext({ projectRoot: root, slug: "build" }),
        "knowledge_page_context",
      );
      return () =>
        expectOutcome(
          store.saveKnowledgePage({
            projectRoot: root,
            slug: "build",
            idempotencyKey: "page-section",
            upsertSections: [{ heading: "Harvest", content: "In autumn.", sourceSessionIds: [sessionId] }],
            reviewToken: read.reviewToken,
          }),
          "knowledge_page_saved",
        );
    };
    step(fixture, "save page section", ["knowledge_pages"], patch());
    step(
      fixture,
      "request page again",
      ["knowledge_pages"],
      () =>
        expectOutcome(
          store.requestKnowledgePageUpdate(
            { projectRoot: root, slug: "build", title: "Build", question: "How is the orchard built now?" },
            "web",
          ),
          "knowledge_page_update_requested",
        ),
      { writesAgain: "each request is a new request on the page" },
    );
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

describe("a write beside a Session", () => {
  it("moves updated_at and leaves the version where it was", () => {
    const fixture = setup();
    const { store, db, root } = fixture;
    const sessionId = fixture.finalize();
    const other = fixture.finalize();
    const rule = fixture.record("Fictional rule");
    const times = () =>
      db.prepare("SELECT updated_at, content_updated_at FROM sessions WHERE id = ?").get(sessionId) as {
        updated_at: string;
        content_updated_at: string;
      };
    const reference = "pnpm test";
    const evidence = () => ({ sessionId, kind: "test" as const, reference, summary: "Fictional." });
    const evidenceId = () =>
      (db.prepare("SELECT id FROM evidence WHERE session_id = ?").get(sessionId) as { id: string }).id;
    const diagram = {
      sessionId,
      idempotencyKey: "flow",
      title: "Flow",
      kind: "architecture" as const,
      formatVersion: 1 as const,
      source: JSON.stringify({ version: 1, nodes: [{ id: "entry", label: "Entry" }] }),
    };
    const diagramId = () =>
      (db.prepare("SELECT id FROM session_diagrams WHERE session_id = ?").get(sessionId) as { id: string }).id;
    const link = (linked: boolean) =>
      store.linkSessions({ sessionId: other, relatedSessionId: sessionId, relation: "related", linked }, "agent");
    const writes: Array<[string, () => { outcome: string }]> = [
      ["link", () => link(true)],
      ["unlink", () => link(false)],
      ["evidence", () => store.attachEvidence(evidence())],
      ["void evidence", () => store.setEvidenceVoid({ evidenceId: evidenceId(), voided: true, reason: "Fictional." })],
      ["restore evidence", () => store.setEvidenceVoid({ evidenceId: evidenceId(), voided: false })],
      ["report", () => store.updateSessionMetadata({ sessionId, appliedKnowledgeIds: [rule] })],
      [
        "finalize that continues it",
        () =>
          store.finalizeSession({
            projectRoot: root,
            idempotencyKey: fixture.key(),
            title: "Later",
            summary: "Fictional.",
            parentSessionId: sessionId,
          }),
      ],
    ];
    store.attachDiagram(diagram);
    writes.push([
      "void diagram",
      () => store.setDiagramVoid({ diagramId: diagramId(), voided: true, reason: "Fictional." }),
    ]);
    for (const [name, write] of writes) {
      const before = times();
      tick();
      write();
      const after = times();
      expect({ name, moved: after.updated_at > before.updated_at, content: after.content_updated_at }).toEqual({
        name,
        moved: true,
        content: before.content_updated_at,
      });
    }
  });
});

describe("a Session edited by a clock behind the copy it holds", () => {
  type Write = [string, (store: WorkIntelligenceStore, sessionId: string, root: string) => unknown];
  const writes: Write[] = [
    ["title", (store, sessionId) => store.updateSessionTitle({ sessionId, title: "Another title" })],
    [
      "summary",
      (store, sessionId) =>
        store.updateSessionSummary({ sessionId, idempotencyKey: "summary", summary: "Another summary." }),
    ],
    [
      "work summary",
      (store, sessionId) =>
        store.updateSessionWorkSummary(
          {
            sessionId,
            idempotencyKey: "work",
            mode: "patch",
            workSummary: { outcomes: ["Another outcome"] },
          },
          "web",
        ),
    ],
    ["verification", (store, sessionId) => store.updateSessionVerification(sessionId, { status: "failed" }, "agent")],
    ["metadata", (store, sessionId) => store.updateSessionMetadata({ sessionId, changedFiles: ["src/a.ts"] })],
    [
      "metadata with verification",
      (store, sessionId) =>
        store.updateSessionMetadata({ sessionId, changedFiles: ["src/a.ts"], verification: { status: "failed" } }),
    ],
    ["void Session", (store, sessionId) => store.setSessionVoid({ sessionId, voided: true, reason: "Fictional." })],
    [
      "finalize in place",
      (store, _, root) =>
        store.finalizeSession({
          projectRoot: root,
          idempotencyKey: "job",
          title: "Job",
          summary: "Job done.",
          verification: { status: "passed" },
        }),
    ],
  ];

  it.each(writes)("ranks above it by one millisecond: %s", (_, write) => {
    const fixture = setup();
    const { store, db, root } = fixture;
    const sessionId = fixture.finalize([], [], [], {
      idempotencyKey: "job",
      title: "Job",
      verification: { status: "in_progress" },
    });
    const content = () =>
      (db.prepare("SELECT content_updated_at AS at FROM sessions WHERE id = ?").get(sessionId) as { at: string }).at;
    const held = content();
    vi.setSystemTime(Date.parse(held) - 3_600_000);
    const before = snapshotRanked(db);
    write(store, sessionId, root);
    expect(compareRanks(before, snapshotRanked(db))).toMatchObject({
      changed: expect.arrayContaining(["sessions"]),
      violations: [],
    });
    expect(content()).toBe(new Date(Date.parse(held) + 1).toISOString());
  });

  it("orders an edit of a voided copy after the void, whatever the editor's clock says", () => {
    const fixture = setup();
    const { store, db } = fixture;
    const sessionId = fixture.finalize();
    tick();
    store.setSessionVoid({ sessionId, voided: true, reason: "Fictional." });
    const before = snapshotRanked(db);
    vi.setSystemTime(Date.now() - 3_600_000);
    store.updateSessionMetadata({ sessionId, changedFiles: ["src/a.ts"] });
    expect(compareRanks(before, snapshotRanked(db))).toMatchObject({ changed: ["sessions"], violations: [] });
  });
});

describe("a decision that leaves the list on both computers", () => {
  it.each(IMPORT_PATHS)("leaves at the version of the list, not at a later link (%s path)", (path) => {
    const fixture = setup();
    const { store, db, root, projectId } = fixture;
    const sessionId = fixture.finalize([], ["Keep the nets"]);
    const other = fixture.finalize();
    const second = new WorkIntelligenceStore(":memory:");
    stores.push(second);
    const secondDb = (second as unknown as { db: DatabaseSync }).db;
    const options = { strategy: "newer-wins" as const };
    importThrough(path, second, store.exportProjectData(everyProject(store)), options);
    second.updateProject(projectId, { status: "tracked" });
    tick();
    const decisionId = second.getSessionDetail(sessionId)!.decisions![0]!.id;
    expectOutcome(
      second.reviewSessionDecision({ decisionId, projectRoot: root, reviewStatus: "confirmed" }),
      "session_decision_reviewed",
    );
    tick();
    store.updateSessionWorkSummary(
      {
        sessionId,
        idempotencyKey: "new-list",
        mode: "patch",
        workSummary: { decisions: [{ text: "Fold the nets", origin: "agent_autonomous" }] },
      },
      "web",
    );
    tick();
    store.linkSessions({ sessionId, relatedSessionId: other, relation: "related", linked: true }, "agent");
    const [here, there] = [store, second].map((side) => side.exportProjectData(everyProject(side)));
    importThrough(path, store, there!, options);
    importThrough(path, second, here!, options);
    const rows = (side: DatabaseSync) =>
      side.prepare("SELECT id, text, position, retired_at, review_status FROM session_decisions ORDER BY id").all();
    expect(rows(db)).toEqual(rows(secondDb));
    expect(rows(db)).toContainEqual(expect.objectContaining({ id: decisionId, retired_at: expect.any(String) }));
  });
});

describe("the remaining public writes", () => {
  it("candidates: cancel a request and decide a candidate", () => {
    const fixture = setup();
    const { store, root } = fixture;
    const sessionId = fixture.finalize([], ["Use the shared crate cache"]);
    const open = () => expectOutcome(store.requestKnowledgeCandidates(root), "knowledge_candidate_request").request.id;
    const first = open();
    step(fixture, "cancel candidate request", ["knowledge_candidate_requests"], () =>
      store.cancelKnowledgeCandidateRequest(first),
    );
    const second = open();
    step(
      fixture,
      "read candidate context",
      ["knowledge_candidate_requests"],
      () => store.getKnowledgeCandidateContext({ requestId: second }),
      { writesAgain: "each read re-stamps when the Agent started" },
    );
    let candidateId = "";
    let rejectedId = "";
    step(fixture, "submit candidates", ["knowledge_candidate_requests"], () => {
      const submitted = expectOutcome(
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
            {
              sourceSessionId: sessionId,
              kind: "gotcha",
              title: "The nets tear in wind",
              body: "Another fictional body.",
              rationale: "The handoff describes the damage.",
            },
          ],
        }),
        "knowledge_candidates_submitted",
      );
      [candidateId, rejectedId] = submitted.candidates.map((candidate) => candidate.id) as [string, string];
    });
    step(fixture, "accept candidate", ["knowledge_candidates"], () =>
      store.decideKnowledgeCandidate({ candidateId, decision: "accept" }),
    );
    step(fixture, "reject candidate", ["knowledge_candidates"], () =>
      store.decideKnowledgeCandidate({ candidateId: rejectedId, decision: "reject" }),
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
    step(
      fixture,
      "edit page",
      ["knowledge_pages"],
      () =>
        store.updateKnowledgePage({
          pageId: saved.page.id,
          sections: [{ heading: "Build", content: "Edited by hand.", sourceSessionIds: [sessionId] }],
        }),
      { writesAgain: UNKEYED },
    );
    const later = fixture.finalize();
    step(fixture, "mark page checked", [], () =>
      expectOutcome(
        store.markKnowledgePageChecked({
          projectRoot: root,
          slug: "build",
          throughSessionId: later,
          reviewToken: currentReviewToken(store, root, "build"),
        }),
        "knowledge_page_checked",
      ),
    );
    const item = () => {
      const result = expectOutcome(store.getAttention({ projectId, kind: "decision" }), "attention");
      const suppressed = store.getAttention({ projectId, kind: "decision", view: "suppressed" });
      return shownReminders([...result.items, ...expectOutcome(suppressed, "attention").items])[0]!;
    };
    const prefer = (action: "hide" | "restore") => {
      const current = item();
      const intent = {
        projectId,
        kind: current.kind,
        sourceId: current.sourceId,
        sourceRevision: current.sourceRevision,
        expectedRevision: current.preference!.revision,
        action,
      };
      return () => store.updateAttentionPreference(intent);
    };
    step(fixture, "hide pointer", [], prefer("hide"));
    step(fixture, "restore pointer", [], prefer("restore"));
  });

  it("backfill read and apply, report read and save", () => {
    const fixture = setup();
    const { store, projectId } = fixture;
    const sessionId = fixture.finalize([], [], [], { verification: { status: "not_run" } });
    const backfill = expectOutcome(store.createMetadataBackfillRequest({ projectId }), "metadata_backfill_request")
      .request.id;
    step(
      fixture,
      "read backfill",
      ["metadata_backfill_requests"],
      () => store.getMetadataBackfillContext({ requestId: backfill }),
      {
        writesAgain: "each read re-stamps when the Agent last acted",
      },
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
    step(
      fixture,
      "read report",
      ["report_synthesis_requests"],
      () => store.getReportSynthesisContext({ requestId: report }),
      {
        writesAgain: "each read re-stamps when the Agent last acted",
      },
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
    step(fixture, "cancel cleanup", ["outstanding_cleanup_requests"], () =>
      store.cancelOutstandingCleanupRequest(first),
    );
    const second = create();
    step(fixture, "submit cleanup", ["outstanding_items", "outstanding_cleanup_requests"], () =>
      expectOutcome(
        store.submitOutstandingCleanupProposals({
          requestId: second,
          idempotencyKey: "cleanup-result",
          examinedItemIds: [items[0]!.id],
          proposals: [{ itemId: items[0]!.id, status: "acknowledged", reason: "Fictional.", evidenceSessionIds: [] }],
        }),
        "outstanding_cleanup_proposals_submitted",
      ),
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
    "a contradiction writes no Knowledge record, however often the %s write is sent",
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
      expect(written.updated_at).toBe(AHEAD);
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
    const older = store.exportProjectData({ projectIds: [projectId] });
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
