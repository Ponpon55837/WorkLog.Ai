// How an import merges two copies of a request, what its child rows prove about it, and what cites it.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PROJECT_DATA_CARRIED_TABLES,
  REQUEST_STATUS_LEVELS,
  type ProjectDataExport,
  type ProjectDataImportStrategy,
  type ProjectDataRow,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { openStatusSql } from "../../packages/storage/src/request-statuses.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { shareRequests } from "../helpers/shared-request.js";
import { everyProject } from "../helpers/every-project.js";
import { asRead } from "../helpers/submit-as-read.js";
import { countedUp } from "../helpers/row-versions.js";
import { setProjectRoot } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];
let keys = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 9));
});
afterEach(() => {
  vi.useRealTimers();
  for (const step of undo.splice(0).reverse()) step();
});

const tick = () => vi.setSystemTime(Date.now() + 60_000);
const before = (time: string) => new Date(Date.parse(time) - 1).toISOString();

/** A project is deleted only from a database that can be backed up: one `onDisk`. */
function open(onDisk = false) {
  const parent = makeTemporaryDirectory("wi-request-merge-");
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(onDisk ? join(parent, "data", "db.sqlite") : ":memory:");
  undo.push(() => store.close());
  return { store, db: (store as unknown as { db: DatabaseSync }).db, root };
}

type Machine = ReturnType<typeof open> & { projectId: string };

const file = (from: Machine) => structuredClone(from.store.exportProjectData(everyProject(from.store)));

function bring(
  to: Machine,
  from: Machine,
  path: ImportPath,
  bundle: ProjectDataExport,
  strategy: Strategy,
  takeBack?: string[],
) {
  tick();
  const move = { from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) };
  const remap = move.from === move.to ? [] : [move];
  const input = () => importInputThrough(path, bundle, { remap, strategy, takeBack });
  const preview = to.store.previewProjectDataImport(input());
  const result = to.store.importProjectData(input());
  expect(result.updates).toEqual(preview.updates);
  expect(result.additions).toEqual(preview.additions);
  expect(result.changed).toBe(preview.writesData);
  return result;
}
type Strategy = ProjectDataImportStrategy;

function record(m: Machine, decisions: string[] = [], nextStep?: string): string {
  tick();
  const result = m.store.finalizeSession({
    projectRoot: m.root,
    idempotencyKey: `merge-${(keys += 1)}`,
    title: "Fictional Session",
    summary: "Fictional summary.",
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
    workSummary: {
      outcomes: ["Fictional outcome."],
      scope: [],
      verification: [],
      decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" as const })),
      nextSteps: nextStep ? [nextStep] : [],
    },
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

/** Two machines that track one project and hold the same Session. */
function pair(path: ImportPath, decisions: string[] = [], onDisk = false) {
  const a: Machine = { ...open(onDisk), projectId: "" };
  a.projectId = a.store.addProject("Merge fixture", a.root).id;
  a.store.updateProject(a.projectId, { status: "tracked" });
  record(a, decisions);
  const b: Machine = { ...open(), projectId: a.projectId };
  bring(b, a, path, file(a), "merge");
  setProjectRoot(b.db, b.root, { id: a.projectId });
  b.store.updateProject(a.projectId, { status: "tracked" });
  return { a, b };
}

const rows = (m: Machine, sql: string) =>
  m.db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }));

function candidateRequest(m: Machine): string {
  tick();
  const requested = m.store.requestKnowledgeCandidates(m.root);
  if (requested.outcome !== "knowledge_candidate_request") throw new Error(requested.outcome);
  return requested.request.id;
}

function submitCandidates(m: Machine, requestId: string, count = 1): void {
  tick();
  const context = m.store.getKnowledgeCandidateContext({ requestId });
  if (context.outcome !== "knowledge_candidate_context") throw new Error(context.outcome);
  tick();
  const submitted = m.store.submitKnowledgeCandidates({
    requestId,
    candidates: Array.from({ length: count }, () => {
      const text = `Fictional ${(keys += 1)}.`;
      const sourceSessionId = context.sessions[0]!.id;
      return { sourceSessionId, kind: "gotcha" as const, title: text, body: text, rationale: text };
    }),
  });
  if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error(submitted.outcome);
}

const CANDIDATE = "SELECT status, completed_at, candidate_count FROM knowledge_candidate_requests";
const REVIEW = "SELECT status, completed_at FROM agent_review_requests";

describe.each(IMPORT_PATHS)("requests in a %s import", (path) => {
  it("a verdict arrives without the citation of a request the file lacks, and takes it once it comes", () => {
    const { a, b } = pair(path, ["First choice.", "Second choice."]);
    tick();
    const asked = a.store.requestAgentReview({ projectRoot: a.root });
    if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
    const context = a.store.getAgentReviewContext({ requestId: asked.request.id });
    if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
    tick();
    const item = context.items[0]!;
    a.store.submitAgentReviewVerdicts(
      asRead(a.store, {
        requestId: asked.request.id,
        idempotencyKey: "merge-verdict",
        complete: true,
        verdicts: [{ itemKind: "decision", itemId: item.id, verdict: "confirm", reason: "Fictional." }],
      }),
    );

    const without = file(a);
    without.tables.agent_review_requests = [];
    without.tables.agent_review_request_items = [];
    without.tables.agent_review_submissions = [];
    const first = bring(b, a, path, without, "newer-wins");
    expect(first.conflicts.session_decisions ?? 0).toBe(0);
    const cited = "SELECT review_status, review_request_id FROM session_decisions WHERE review_status <> 'pending'";
    expect(rows(b, cited)).toEqual([{ review_status: "confirmed", review_request_id: null }]);

    // The way back: a copy of the same verdict without the citation does not take it from the row that has it.
    bring(a, b, path, file(b), "newer-wins");
    expect(rows(a, cited)).toEqual([{ review_status: "confirmed", review_request_id: asked.request.id }]);

    // The rows are the same, and the citation comes back with the request it names.
    expect(bring(b, a, path, file(a), "merge").updates.session_decisions ?? 0).toBe(0);
    expect(rows(b, cited)).toEqual([{ review_status: "confirmed", review_request_id: asked.request.id }]);
    expect(bring(b, a, path, file(a), "merge").changed).toBe(false);
  });

  it.each(["processing", "failed"])(
    "a decision and a candidate judged in a review still %s on the other machine can be put back here, and stay so",
    (status) => {
      const { a, b } = pair(path, ["First choice.", "Second choice."]);
      submitCandidates(a, candidateRequest(a));
      tick();
      const asked = a.store.requestAgentReview({ projectRoot: a.root });
      if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
      const requestId = asked.request.id;
      const context = a.store.getAgentReviewContext({ requestId });
      if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
      const picked = (["decision", "candidate"] as const).map((itemKind) =>
        context.items.find((item) => item.itemKind === itemKind)!,
      );
      tick();
      a.store.submitAgentReviewVerdicts(
        asRead(a.store, {
          requestId,
          idempotencyKey: "merge-open-verdicts",
          verdicts: picked.map(({ itemKind, id }) => ({
            itemKind: itemKind as "decision" | "candidate",
            itemId: id,
            verdict: "reject",
            reason: "Fictional.",
          })),
        }),
      );
      if (status === "failed") {
        vi.setSystemTime(Date.now() + 31 * 60_000);
        a.store.listAgentReviewRequests({});
      }
      expect(rows(a, "SELECT status FROM agent_review_requests")).toEqual([{ status }]);
      bring(b, a, path, file(a), "newer-wins");

      for (const { itemKind, id } of picked) {
        const input = { projectRoot: b.root, itemKind, itemId: id };
        tick();
        // The request came with its verdicts, so on either machine it must be named.
        for (const m of [a, b])
          expect(m.store.overturnAgentReview({ ...input, projectRoot: m.root })).toEqual({
            outcome: "rejected",
            reason: "decision_changed",
            requestId,
          });
        const named = { ...input, expectedRequestId: requestId };
        expect(b.store.overturnAgentReview(named)).toMatchObject({ outcome: "agent_review_overturned" });
        expect(b.store.overturnAgentReview(named)).toMatchObject({
          outcome: "agent_review_overturned",
          duplicate: true,
        });
      }
      const state = `SELECT review_status AS state, reviewed_by, review_request_id FROM session_decisions
        WHERE text = 'First choice.' UNION ALL SELECT status, reviewed_by, review_request_id FROM knowledge_candidates`;
      const back = { reviewed_by: null, review_request_id: null };
      expect(rows(b, state)).toEqual([
        { state: "pending", ...back },
        { state: "proposed", ...back },
      ]);

      // The review ends there and its rows arrive: what was put back here later stays.
      tick();
      a.store.cancelAgentReviewRequest(requestId);
      bring(b, a, path, file(a), "newer-wins");
      expect(rows(b, state)).toEqual([
        { state: "pending", ...back },
        { state: "proposed", ...back },
      ]);
    },
  );

  it("a decision the file confirms without a time is a verdict by either entry", () => {
    const { a, b } = pair(path, ["First choice."]);
    tick();
    expect(b.store.requestAgentReview({ projectRoot: b.root }).outcome).toBe("agent_review_request");
    tick();
    const [session] = rows(a, "SELECT id FROM sessions");
    a.store.updateSessionWorkSummary(
      {
        sessionId: session!.id as string,
        idempotencyKey: "merge-later-summary",
        mode: "replace",
        workSummary: {
          outcomes: ["Later outcome."],
          scope: [],
          verification: [],
          decisions: [{ text: "First choice.", origin: "agent_autonomous" }],
          nextSteps: [],
        },
      },
      "web",
    );
    // Only an edited file holds this verdict: the product always stores its time.
    const edited = file(a);
    for (const row of edited.tables.session_decisions!) {
      row.review_status = "confirmed";
      row.vv = countedUp(row);
    }
    bring(b, a, path, edited, "newer-wins");
    expect(rows(b, "SELECT review_status FROM session_decisions")).toEqual([{ review_status: "confirmed" }]);
  });

  it("candidates of both machines are counted once and the same file again writes nothing", () => {
    const { a, b } = pair(path);
    const requestId = candidateRequest(a);
    shareRequests(a.db, b.db, "knowledge_candidate_requests");
    // Five each: as text "5" is above "10", so a count in the key would let the file win every time.
    submitCandidates(a, requestId, 5);
    submitCandidates(b, requestId, 5);

    const theirs = file(b);
    bring(a, b, path, theirs, "newer-wins");
    expect(rows(a, CANDIDATE)).toMatchObject([{ status: "completed", candidate_count: 10 }]);
    expect(bring(a, b, path, theirs, "newer-wins").changed).toBe(false);
  });

  it("a candidate completes the request open here, 1 ms before it was written, when the file lacks the request", () => {
    const { a, b } = pair(path);
    const requestId = candidateRequest(a);
    shareRequests(a.db, b.db, "knowledge_candidate_requests");
    submitCandidates(a, requestId);

    const without = file(a);
    without.tables.knowledge_candidate_requests = [];
    bring(b, a, path, without, "merge");
    const written = rows(b, "SELECT created_at FROM knowledge_candidates")[0]!.created_at as string;
    expect(rows(b, CANDIDATE)).toEqual([{ status: "completed", completed_at: before(written), candidate_count: 1 }]);
    expect(bring(b, a, path, without, "merge").changed).toBe(false);
  });

  it("a file's judged review is completed unless it was cancelled", () => {
    const { a, b } = pair(path, ["Only choice."]);
    tick();
    const asked = a.store.requestAgentReview({ projectRoot: a.root });
    if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
    const context = a.store.getAgentReviewContext({ requestId: asked.request.id });
    if (context.outcome !== "agent_review_context") throw new Error(context.outcome);
    tick();
    const item = context.items[0]!;
    a.store.submitAgentReviewVerdicts(
      asRead(a.store, {
        requestId: asked.request.id,
        idempotencyKey: "merge-verdict",
        verdicts: [{ itemKind: "decision", itemId: item.id, verdict: "confirm", reason: "Fictional." }],
      }),
    );
    const decided = rows(a, "SELECT decided_at FROM agent_review_request_items")[0]!.decided_at as string;
    const with_ = (status: string) => {
      const bundle = file(a);
      Object.assign(bundle.tables.agent_review_requests[0]!, { status, completed_at: null });
      return bundle;
    };

    bring(b, a, path, with_("cancelled"), "newer-wins");
    expect(rows(b, REVIEW)).toEqual([{ status: "cancelled", completed_at: null }]);
    bring(b, a, path, with_("processing"), "newer-wins");
    expect(rows(b, REVIEW)).toEqual([{ status: "completed", completed_at: before(decided) }]);
  });

  it.each([
    ["cancelled", "failed"],
    ["completed", "cancelled"],
    ["completed", "failed"],
  ])("a %s review is not replaced by a later %s copy of it", (held, later) => {
    const { a, b } = pair(path, ["Only choice."]);
    tick();
    const asked = a.store.requestAgentReview({ projectRoot: a.root });
    if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
    shareRequests(a.db, b.db, "agent_review_requests");
    tick();
    const at = new Date().toISOString();
    b.db.prepare("UPDATE agent_review_requests SET status = ?, completed_at = ?").run(held, at);
    tick();
    const bundle = file(a);
    Object.assign(bundle.tables.agent_review_requests[0]!, {
      status: later,
      started_at: new Date().toISOString(),
      completed_at: later === "cancelled" ? new Date().toISOString() : null,
    });

    bring(b, a, path, bundle, "newer-wins");
    expect(rows(b, REVIEW)).toEqual([{ status: held, completed_at: at }]);
  });

  it("of two completed copies of a review both computers keep the one completed later, though it was started first", () => {
    const { a, b } = pair(path, ["Only choice."]);
    tick();
    const asked = a.store.requestAgentReview({ projectRoot: a.root });
    if (asked.outcome !== "agent_review_request") throw new Error(asked.outcome);
    shareRequests(a.db, b.db, "agent_review_requests");
    const at = (minute: number) => new Date(Date.UTC(2030, 0, 2, 9, minute)).toISOString();
    const complete = (m: Machine, started: string, completed: string) =>
      m.db
        .prepare("UPDATE agent_review_requests SET status = 'completed', started_at = ?, completed_at = ?")
        .run(started, completed);
    complete(a, at(1), at(4));
    complete(b, at(2), at(3));
    const [ofA, ofB] = [file(a), file(b)];

    bring(b, a, path, ofA, "newer-wins");
    bring(a, b, path, ofB, "newer-wins");
    for (const m of [a, b]) expect(rows(m, REVIEW)).toEqual([{ status: "completed", completed_at: at(4) }]);
  });
});

const TABLES_OF_A_FILE = (bundle: ProjectDataExport) =>
  Object.entries(bundle.tables).filter(([, list]) => list.length > 0);

/** A machine with an open cleanup (one item judged, one not), an open review and every other request open. */
function working(path: ImportPath) {
  const { a, b } = pair(path, ["First choice.", "Second choice."]);
  for (const text of ["First step.", "Second step."]) record(a, [], text);
  const evidence = record(a);
  // A Session without metadata, for the backfill request to ask about.
  a.store.finalizeSession({ projectRoot: a.root, idempotencyKey: "bare", title: "Fictional", summary: "Fictional." });
  tick();
  const cleanup = a.store.createOutstandingCleanupRequest({ projectId: a.projectId, idempotencyKey: "open-cleanup" });
  if (cleanup.outcome !== "outstanding_cleanup_request_created") throw new Error(cleanup.outcome);
  const context = a.store.getOutstandingCleanupContext({ requestId: cleanup.request.id });
  if (context.outcome !== "outstanding_cleanup_context") throw new Error(context.outcome);
  tick();
  const { id: itemId } = context.items[0]!;
  const submitted = a.store.submitOutstandingCleanupProposals({
    requestId: cleanup.request.id,
    idempotencyKey: "open-cleanup-submit",
    examinedItemIds: [itemId],
    proposals: [{ itemId, status: "completed", reason: "Fictional.", evidenceSessionIds: [evidence] }],
  });
  if (submitted.outcome !== "outstanding_cleanup_proposals_submitted") throw new Error(JSON.stringify(submitted));
  tick();
  const review = a.store.requestAgentReview({ projectRoot: a.root });
  if (review.outcome !== "agent_review_request") throw new Error(review.outcome);
  const items = a.store.getAgentReviewContext({ requestId: review.request.id });
  if (items.outcome !== "agent_review_context") throw new Error(items.outcome);
  tick();
  a.store.submitAgentReviewVerdicts(
    asRead(a.store, {
      requestId: review.request.id,
      idempotencyKey: "open-review-verdict",
      verdicts: [{ itemKind: "decision", itemId: items.items[0]!.id, verdict: "confirm", reason: "Fictional." }],
    }),
  );
  candidateRequest(a);
  return { a, b };
}

const idOf = (m: Machine, table: string) => rows(m, `SELECT id FROM ${table}`)[0]!.id as string;

const REQUESTS_OF_ITEMS = ["agent_review_requests", "outstanding_cleanup_requests", "knowledge_candidate_requests"];
/** Of a project's file these two are absent, and of a full one the open ones are left where they are. */
const NOT_CARRIED = ["report_synthesis_requests", "metadata_backfill_requests"];

describe.each(IMPORT_PATHS)("open requests in a %s import", (path) => {
  it("come as work of another computer with every row of theirs, and give each row of the file a destination", () => {
    const { a, b } = working(path);
    const bundle = file(a);
    const preview = bring(b, a, path, bundle, "newer-wins");
    expect(preview.conflictDetails).toEqual([]);
    const counted = [preview.additions, preview.updates, preview.skipped, preview.keptLocal, preview.conflicts];
    for (const [table, list] of TABLES_OF_A_FILE(bundle)) {
      const name = table as keyof typeof preview.additions;
      const total = counted.reduce((sum, counts) => sum + (counts[name] ?? 0), 0);
      // Items the import creates from a Session's summary are added beside the file's own.
      if (name === "outstanding_items" || name === "outstanding_item_events")
        expect(total, table).toBeGreaterThanOrEqual(list.length);
      else expect(total, table).toBe(NOT_CARRIED.includes(table) ? 0 : list.length);
    }
    for (const table of REQUESTS_OF_ITEMS)
      expect(rows(b, `SELECT status FROM ${table}`), table).toEqual([{ status: "elsewhere" }]);
    expect(
      rows(b, "SELECT review_status, review_request_id FROM session_decisions WHERE reviewed_by = 'agent'"),
    ).toEqual([{ review_status: "confirmed", review_request_id: bundle.tables.agent_review_requests[0]!.id }]);
    for (const strategy of ["merge", "newer-wins"] as const)
      expect(bring(b, a, path, bundle, strategy).changed).toBe(false);
  });

  it.each(["merge", "newer-wins"] as const)("what the other computer goes on to do arrives under %s", (strategy) => {
    const { a, b } = working(path);
    bring(b, a, path, file(a), "newer-wins");
    const [review] = rows(a, "SELECT id FROM agent_review_requests");
    const requestId = review!.id as string;
    const items = a.store.getAgentReviewContext({ requestId });
    if (items.outcome !== "agent_review_context") throw new Error(items.outcome);
    tick();
    a.store.submitAgentReviewVerdicts(
      asRead(a.store, {
        requestId,
        idempotencyKey: "later-verdicts",
        complete: true,
        verdicts: items.items.map(({ itemKind, id }) => ({
          itemKind: itemKind as "decision",
          itemId: id,
          verdict: "confirm" as const,
          reason: "Fictional.",
        })),
      }),
    );
    const later = bring(b, a, path, file(a), strategy);
    const ofRequests = Object.entries(later.conflicts).filter(([table]) =>
      /^(agent_review|outstanding_cl)/.test(table),
    );
    expect(ofRequests.filter(([, count]) => count > 0)).toEqual([]);
    for (const sql of [REVIEW, "SELECT id, outcome, decided_at FROM agent_review_request_items ORDER BY id"])
      expect(rows(b, sql)).toEqual(rows(a, sql));
  });

  it("a request both computers were left working on is finished here once their files conclude every item", () => {
    const { a, b } = pair(path, ["First choice.", "Second choice."]);
    for (const text of ["First step.", "Second step."]) record(a, [], text);
    a.store.requestAgentReview({ projectRoot: a.root });
    a.store.createOutstandingCleanupRequest({ projectId: a.projectId, idempotencyKey: "both" });
    bring(b, a, path, file(a), "newer-wins");
    for (const table of ["agent_review_requests", "outstanding_cleanup_requests"]) shareRequests(a.db, b.db, table);
    const judged = (m: Machine, half: 0 | 1) => {
      const review = m.store.getAgentReviewContext({ requestId: idOf(m, "agent_review_requests") });
      const cleanup = m.store.getOutstandingCleanupContext({ requestId: idOf(m, "outstanding_cleanup_requests") });
      if (review.outcome !== "agent_review_context") throw new Error(review.outcome);
      if (cleanup.outcome !== "outstanding_cleanup_context") throw new Error(cleanup.outcome);
      const split = <Item extends { id: string }>(items: readonly Item[]) => {
        const sorted = [...items].sort((left, right) => (left.id < right.id ? -1 : 1));
        return half === 0 ? sorted.slice(0, 1) : sorted.slice(1);
      };
      tick();
      m.store.submitAgentReviewVerdicts(
        asRead(m.store, {
          requestId: review.request.id,
          idempotencyKey: `half-review-${half}`,
          verdicts: split(review.items).map(({ itemKind, id }) => ({
            itemKind: itemKind as "decision",
            itemId: id,
            verdict: "confirm" as const,
            reason: "Fictional.",
          })),
        }),
      );
      m.store.submitOutstandingCleanupProposals({
        requestId: cleanup.request.id,
        idempotencyKey: `half-cleanup-${half}`,
        examinedItemIds: split(cleanup.items.filter((item) => !item.examined)).map(({ id }) => id),
        proposals: [],
      });
    };
    judged(a, 0);
    judged(b, 1);
    const open = (m: Machine) => [
      ...rows(m, "SELECT status FROM agent_review_requests"),
      ...rows(m, "SELECT status FROM outstanding_cleanup_requests"),
    ];
    expect(open(a)).toEqual([{ status: "processing" }, { status: "pending" }]);
    bring(a, b, path, file(b), "merge");
    expect(open(a)).toEqual([{ status: "completed" }, { status: "completed" }]);
    record(a, ["Another choice."], "Another step.");
    expect(a.store.requestAgentReview({ projectRoot: a.root })).toMatchObject({ duplicate: false });
    expect(a.store.createOutstandingCleanupRequest({ projectId: a.projectId, idempotencyKey: "after" }).outcome).toBe(
      "outstanding_cleanup_request_created",
    );
  });

  it("export into an empty database row for row, their events and evidence included", () => {
    const { a, b } = working(path);
    // Twice carried: from the computer that works on them, and from one that only holds them.
    bring(b, a, path, file(a), "newer-wins");
    for (const from of [a, b]) {
      const sent = file(from);
      const empty: Machine = { ...open(), projectId: a.projectId };
      expect(bring(empty, from, path, sent, "merge").conflictDetails).toEqual([]);
      const held = file(empty);
      const own = (table: string, list: readonly ProjectDataRow[]) =>
        list
          .map((row) =>
            REQUESTS_OF_ITEMS.includes(table) ? { ...row, status: "elsewhere", idempotency_key: "any" } : row,
          )
          .sort((left, right) => String(left.id).localeCompare(String(right.id)));
      const tables = PROJECT_DATA_CARRIED_TABLES.filter(
        (table) => /^(agent_review|outstanding|knowledge_candidate)/.test(table) || table === "session_decisions",
      );
      for (const table of tables) expect(own(table, held.tables[table]), table).toEqual(own(table, sent.tables[table]));
      for (const table of [
        "outstanding_cleanup_proposal_evidence",
        "outstanding_cleanup_proposals",
        "outstanding_cleanup_submissions",
        "agent_review_submissions",
      ] as const)
        expect(held.tables[table].length, table).toBe(1);
      expect(held.tables.outstanding_item_events.some((row) => row.cleanup_proposal_id !== null)).toBe(true);
    }
  });
});

const KEYS = `SELECT id, idempotency_key FROM agent_review_requests
  UNION ALL SELECT id, idempotency_key FROM outstanding_cleanup_requests ORDER BY id`;

describe.each(IMPORT_PATHS)("the key a request was made under, in a %s import", (path) => {
  /** Each machine with one Session of its own work and a review and a cleanup of these keys. */
  function asked(review: string, cleanup: string, onDisk = false) {
    const { a, b } = pair(path, [], onDisk);
    const ask = (m: Machine) => {
      record(m, ["Fictional choice."], "Fictional step.");
      tick();
      const one = m.store.requestAgentReview({ projectRoot: m.root, idempotencyKey: review });
      const two = m.store.createOutstandingCleanupRequest({ projectId: m.projectId, idempotencyKey: cleanup });
      if (!("request" in one) || !("request" in two)) throw new Error(`${one.outcome} ${two.outcome}`);
      return {
        one: one.request.id,
        two: two.request.id,
        duplicate: [one, two].some((r) => "duplicate" in r && r.duplicate),
      };
    };
    return { a, b, ask };
  }

  it.each(["open", "cancelled"])("two computers used the same keys: both %s requests are on both", (state) => {
    const { a, b, ask } = asked("review-1", "cleanup-1");
    for (const m of [a, b]) {
      const { one, two } = ask(m);
      if (state === "open") continue;
      tick();
      m.store.cancelAgentReviewRequest(one);
      m.store.cancelOutstandingCleanupRequest(two);
    }
    for (const [to, from] of [
      [a, b],
      [b, a],
    ] as const) {
      expect(bring(to, from, path, file(from), "merge").conflictDetails).toEqual([]);
      expect(bring(to, from, path, file(from), "newer-wins").changed).toBe(false);
    }
    const ids = (m: Machine) => rows(m, KEYS).map(({ id }) => id);
    expect(ids(a)).toHaveLength(4);
    expect(ids(a)).toEqual(ids(b));
  });

  it.each(["00-key", "zz-key"])("%s stays with the computer that made it, whichever way the file came back", (key) => {
    const { a, b, ask } = asked(key, key);
    const { one, two } = ask(a);
    const made = rows(a, KEYS);
    expect(made.map(({ idempotency_key }) => idempotency_key)).toEqual([key, key]);
    const sent = file(a);
    bring(b, a, path, sent, "newer-wins");
    expect(rows(b, KEYS)).toEqual(made.map(({ id }) => ({ id, idempotency_key: `record:${id}` })));
    for (const back of [sent, file(b)]) {
      const from = back === sent ? a : b;
      expect(bring(a, from, path, back, "newer-wins").changed).toBe(false);
    }
    expect(rows(a, KEYS)).toEqual(made);
    expect(a.store.requestAgentReview({ projectRoot: a.root, idempotencyKey: key })).toMatchObject({
      request: { id: one },
      duplicate: true,
    });
    expect(a.store.createOutstandingCleanupRequest({ projectId: a.projectId, idempotencyKey: key })).toMatchObject({
      request: { id: two },
      duplicate: true,
    });

    // The other computer does not know the key: the same call there is a request of its own.
    expect(b.store.requestAgentReview({ projectRoot: b.root, idempotencyKey: key })).toMatchObject({
      duplicate: false,
    });
  });

  it("a key that is the id of the file's request keeps nothing out", () => {
    const { a, b, ask } = asked("review-1", "cleanup-1");
    const { one } = ask(a);
    record(b, ["Fictional choice."]);
    const own = b.store.requestAgentReview({ projectRoot: b.root, idempotencyKey: one });
    if (own.outcome !== "agent_review_request") throw new Error(own.outcome);
    expect(bring(b, a, path, file(a), "newer-wins").conflictDetails).toEqual([]);
    expect(rows(b, "SELECT id FROM agent_review_requests ORDER BY id").map(({ id }) => id)).toEqual(
      [one, own.request.id].sort(),
    );
  });

  it("a project deleted and brought back from its own file takes the old key for a new request", () => {
    const { a, ask } = asked("review-1", "cleanup-1", true);
    const { one, two } = ask(a);
    const kept = file(a);
    a.store.deleteProject(a.projectId, "Merge fixture");
    expect(rows(a, KEYS)).toEqual([]);
    expect(bring(a, a, path, kept, "merge")).toMatchObject({ changed: false });
    expect(rows(a, KEYS)).toEqual([]);
    bring(a, a, path, kept, "merge", [a.projectId]);
    a.store.updateProject(a.projectId, { status: "tracked" });
    expect(rows(a, KEYS).map(({ id }) => id)).toEqual([one, two].sort());
    expect(rows(a, "SELECT DISTINCT status FROM agent_review_requests")).toEqual([{ status: "elsewhere" }]);
    expect(a.store.requestAgentReview({ projectRoot: a.root, idempotencyKey: "review-1" })).toMatchObject({
      duplicate: false,
    });
    expect(
      a.store.createOutstandingCleanupRequest({ projectId: a.projectId, idempotencyKey: "cleanup-1" }).outcome,
    ).toBe("outstanding_cleanup_request_created");
  });
});

// The schema and its migrations write statuses as literals, which the status table must agree with.
describe("the statuses the schema repeats", () => {
  const tables = Object.keys(REQUEST_STATUS_LEVELS) as Array<keyof typeof REQUEST_STATUS_LEVELS>;
  const literals = (list: string) => [...list.matchAll(/'(\w+)'/g)].map((match) => match[1]!).sort();
  const sqlOf = (where: string) =>
    open()
      .db.prepare(`SELECT sql FROM sqlite_master WHERE ${where} AND sql IS NOT NULL`)
      .all()
      .map((row) => String(row.sql));

  it.each(tables)("%s: CHECK allows exactly its statuses", (table) => {
    const [sql] = sqlOf(`name = '${table}'`);
    const allowed = /status TEXT NOT NULL CHECK \(status IN \(([^)]*)\)/.exec(sql!)![1]!;
    expect(literals(allowed)).toEqual(Object.keys(REQUEST_STATUS_LEVELS[table]).sort());
  });

  it("every partial index on open requests covers the open statuses", () => {
    const covered = tables.flatMap((table) =>
      sqlOf(`type = 'index' AND tbl_name = '${table}'`)
        .filter((sql) => sql.includes("WHERE status IN "))
        .map((sql) => {
          expect(sql).toContain(`WHERE status IN ${openStatusSql(table)}`);
          return table;
        }),
    );
    expect(covered.sort()).toEqual([
      "agent_review_requests",
      "knowledge_candidate_requests",
      "metadata_backfill_requests",
      "outstanding_cleanup_requests",
    ]);
  });

  it("an open report request needs a calendar", () => {
    const [sql] = sqlOf("name = 'report_synthesis_requests'");
    expect(sql).toContain(`status NOT IN ${openStatusSql("report_synthesis_requests")}`);
  });
});
