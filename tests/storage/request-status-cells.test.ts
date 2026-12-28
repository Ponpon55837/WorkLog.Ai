// What every status of every request table can still do, one row per (table, status).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REQUEST_STATUS_LEVELS, requestStatusLevel } from "../../packages/core/src/index.js";
import { loadUncoveredBacklogSessions } from "../../packages/storage/src/knowledge-candidate-backlog.js";
import { dropOpenRequests, mergeOutcome } from "../../packages/storage/src/request-merge.js";
import { SessionDeletionError } from "../../packages/storage/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const TABLES = {
  metadata_backfill_requests: ["pending", "processing", "completed", "failed", "cancelled"],
  agent_review_requests: ["pending", "processing", "completed", "failed", "cancelled"],
  outstanding_cleanup_requests: ["pending", "awaiting_review", "completed", "cancelled"],
  knowledge_candidate_requests: ["pending", "processing", "completed", "failed", "cancelled"],
  report_synthesis_requests: ["pending", "processing", "completed", "failed", "cancelled"],
} as const;
type Table = keyof typeof TABLES;

const CLAIMED = ["agent_review_requests", "outstanding_cleanup_requests", "knowledge_candidate_requests"] as const;

const AT = "2030-01-01T00:00:00.000Z";
const undo: Array<() => void> = [];

afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

function world() {
  const parent = mkdtempSync(join(tmpdir(), "wi-status-cells-"));
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(parent, "data", "db.sqlite"));
  undo.push(() => store.close());
  const projectId = store.addProject("Fictional Project", root).id;
  store.updateProject(projectId, { status: "tracked" });
  const session = (key: string, nextSteps: string[] = []) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: "Fictional summary.",
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], verification: [], decisions: [], nextSteps },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const db = (store as unknown as { db: DatabaseSync }).db;
  // A row may hold a status, or a report request no calendar, that the CHECKs refuse.
  db.exec("PRAGMA ignore_check_constraints = ON");
  return { store, db, root, projectId, session };
}
type World = ReturnType<typeof world>;

function insert(db: DatabaseSync, table: string, values: Record<string, string | number | null>): void {
  const names = Object.keys(values);
  db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...Object.values(values),
  );
}

/** One request `r` in the given status; report and candidate rows also name `sources`. */
function request(w: World, table: Table, status: string, sources: string[] = []): void {
  const base = { id: "r", status, requested_at: AT };
  const own: Record<Table, Record<string, string | number | null>> = {
    metadata_backfill_requests: { idempotency_key: "k", scope_type: "project", project_id: w.projectId },
    agent_review_requests: { idempotency_key: "k", project_id: w.projectId, item_count: 0 },
    outstanding_cleanup_requests: { idempotency_key: "k", project_id: w.projectId, item_count: 0 },
    knowledge_candidate_requests: { project_id: w.projectId, source_session_ids_json: JSON.stringify(sources) },
    report_synthesis_requests: {
      idempotency_key: "k",
      scope_type: "project",
      project_id: w.projectId,
      period: "day",
      range_from: "2030-01-01",
      range_to: "2030-01-01",
    },
  };
  insert(w.db, table, { ...base, ...own[table] });
}

const statusOfR = (w: World, table: Table): string =>
  (w.db.prepare(`SELECT status FROM ${table} WHERE id = 'r'`).get() as { status: string }).status;

interface Answer {
  outcome: string;
  duplicate?: boolean;
}
const said = (answer: Answer): string => answer.outcome + (answer.duplicate ? " (duplicate)" : "");

const CANCEL: Record<Table, (w: World) => Answer> = {
  metadata_backfill_requests: (w) => w.store.cancelMetadataBackfillRequest("r"),
  agent_review_requests: (w) => w.store.cancelAgentReviewRequest("r"),
  outstanding_cleanup_requests: (w) => w.store.cancelOutstandingCleanupRequest("r"),
  knowledge_candidate_requests: (w) => w.store.cancelKnowledgeCandidateRequest("r"),
  report_synthesis_requests: (w) => w.store.cancelReportSynthesisRequest("r"),
};

const CLAIM: Record<(typeof CLAIMED)[number], (w: World) => unknown> = {
  agent_review_requests: (w) => w.store.getAgentReviewContext({ requestId: "r" }),
  outstanding_cleanup_requests: (w) => w.store.getOutstandingCleanupContext({ requestId: "r" }),
  knowledge_candidate_requests: (w) => w.store.getKnowledgeCandidateContext({ requestId: "r" }),
};

/** `cancel`: the answer, then the status it left. */
function cancelCell(table: Table, status: string): string {
  const w = world();
  request(w, table, status);
  return `${said(CANCEL[table](w))} -> ${statusOfR(w, table)}`;
}

/** `level`: whether an import carries the row, and which closed copies of it win over it. */
function mergeCell(table: Table, status: string): string {
  const w = world();
  const row = (value: string) => ({ id: "r", status: value, requested_at: AT, completed_at: AT, started_at: null });
  const file = { [table]: [row(status)] } as unknown as Parameters<typeof dropOpenRequests>[2];
  const carried = Object.keys(dropOpenRequests(w.db, [table], file)).length === 0;
  const newer = TABLES[table].filter((theirs) => mergeOutcome(table, row(status), row(theirs)) === "newer");
  return `${carried ? "carried" : "left out"}; loses to ${newer.join(",") || "none"}`;
}

function retryCell(status: string): string {
  const w = world();
  request(w, "report_synthesis_requests", status);
  return said(w.store.retryReportSynthesisRequest("r") as Answer);
}

/** `covered`: whether its Sessions leave the backlog, and whether it paces the next reminder. */
function coveredCell(status: string): string {
  const w = world();
  const source = w.session("source");
  request(w, "knowledge_candidate_requests", status, [source]);
  const covered = !loadUncoveredBacklogSessions(w.db, w.projectId).some((found) => found.id === source);
  const covers = !loadUncoveredBacklogSessions(w.db).some((found) => found.id === source);
  const info = (w.store as unknown as Internal).knowledgeCandidates.requestInfo(w.projectId);
  return `${covered}/${covers}; open ${info.hasOpenRequest}; asked ${info.lastRequestedAt ?? "never"}`;
}
interface Internal {
  knowledgeCandidates: { requestInfo(projectId: string): { hasOpenRequest: boolean; lastRequestedAt?: string } };
}

/** Whether a pending proposal of the request blocks the deletion of the Session it cites. */
function deletionCell(status: string): string {
  const w = world();
  const source = w.session("source", ["Fictional item."]);
  const evidence = w.session("evidence");
  const item = w.db.prepare("SELECT id, updated_at FROM outstanding_items WHERE source_session_id = ?").get(source) as {
    id: string;
    updated_at: string;
  };
  const project_id = w.projectId;
  request(w, "outstanding_cleanup_requests", status);
  insert(w.db, "outstanding_cleanup_submissions", {
    id: "s",
    request_id: "r",
    project_id,
    idempotency_key: "s",
    payload_hash: "h",
    created_at: AT,
  });
  insert(w.db, "outstanding_cleanup_request_items", {
    id: "i",
    request_id: "r",
    project_id,
    item_id: item.id,
    source_session_id: source,
    position: 0,
    text: "Fictional item.",
    item_updated_at: item.updated_at,
    source_updated_at: AT,
    source_fingerprint: "f",
    source_completed_at: AT,
  });
  insert(w.db, "outstanding_cleanup_proposals", {
    id: "p",
    request_id: "r",
    project_id,
    request_item_id: "i",
    submission_id: "s",
    target_status: "completed",
    reason: "Fictional reason.",
    review_status: "pending",
    created_at: AT,
  });
  insert(w.db, "outstanding_cleanup_proposal_evidence", {
    id: "e",
    proposal_id: "p",
    project_id,
    session_id: evidence,
    session_updated_at: AT,
    session_fingerprint: "f",
    session_completed_at: AT,
  });
  w.store.setSessionVoid({ sessionId: evidence, voided: true, reason: "Fictional." });
  try {
    w.store.deleteSession(evidence);
    return "deleted";
  } catch (error) {
    if (!(error instanceof SessionDeletionError)) throw error;
    return error.code;
  }
}

const cells = (table: Table) =>
  Object.fromEntries(
    TABLES[table].map((status) => [
      status,
      {
        cancel: cancelCell(table, status),
        merge: mergeCell(table, status),
        ...(table === "report_synthesis_requests" ? { retry: retryCell(status) } : {}),
        ...(table === "knowledge_candidate_requests" ? { covered: coveredCell(status) } : {}),
        ...(table === "outstanding_cleanup_requests" ? { deletion: deletionCell(status) } : {}),
      },
    ]),
  );

describe("what each request status can still do", () => {
  it("is the same table of answers", () => {
    const tables = Object.keys(TABLES) as Table[];
    expect(Object.fromEntries(tables.map((table) => [table, cells(table)]))).toMatchInlineSnapshot(`
      {
        "agent_review_requests": {
          "cancelled": {
            "cancel": "agent_review_request_cancelled (duplicate) -> cancelled",
            "merge": "carried; loses to completed",
          },
          "completed": {
            "cancel": "rejected -> completed",
            "merge": "carried; loses to none",
          },
          "failed": {
            "cancel": "agent_review_request_cancelled -> cancelled",
            "merge": "left out; loses to pending,processing,completed,cancelled",
          },
          "pending": {
            "cancel": "agent_review_request_cancelled -> cancelled",
            "merge": "left out; loses to processing,completed,cancelled",
          },
          "processing": {
            "cancel": "agent_review_request_cancelled -> cancelled",
            "merge": "left out; loses to completed,cancelled",
          },
        },
        "knowledge_candidate_requests": {
          "cancelled": {
            "cancel": "knowledge_candidate_request_cancelled (duplicate) -> cancelled",
            "covered": "false/false; open false; asked 2030-01-01T00:00:00.000Z",
            "merge": "carried; loses to completed",
          },
          "completed": {
            "cancel": "request_not_open -> completed",
            "covered": "true/true; open false; asked 2030-01-01T00:00:00.000Z",
            "merge": "carried; loses to none",
          },
          "failed": {
            "cancel": "knowledge_candidate_request_cancelled -> cancelled",
            "covered": "true/true; open true; asked 2030-01-01T00:00:00.000Z",
            "merge": "left out; loses to pending,processing,completed,cancelled",
          },
          "pending": {
            "cancel": "knowledge_candidate_request_cancelled -> cancelled",
            "covered": "true/true; open true; asked 2030-01-01T00:00:00.000Z",
            "merge": "left out; loses to processing,completed,cancelled",
          },
          "processing": {
            "cancel": "knowledge_candidate_request_cancelled -> cancelled",
            "covered": "true/true; open true; asked 2030-01-01T00:00:00.000Z",
            "merge": "left out; loses to completed,cancelled",
          },
        },
        "metadata_backfill_requests": {
          "cancelled": {
            "cancel": "metadata_backfill_request_cancelled (duplicate) -> cancelled",
            "merge": "carried; loses to completed,failed",
          },
          "completed": {
            "cancel": "metadata_backfill_cancel_rejected -> completed",
            "merge": "carried; loses to none",
          },
          "failed": {
            "cancel": "metadata_backfill_cancel_rejected -> failed",
            "merge": "carried; loses to completed",
          },
          "pending": {
            "cancel": "metadata_backfill_request_cancelled -> cancelled",
            "merge": "left out; loses to processing,completed,failed,cancelled",
          },
          "processing": {
            "cancel": "metadata_backfill_request_cancelled -> cancelled",
            "merge": "left out; loses to completed,failed,cancelled",
          },
        },
        "outstanding_cleanup_requests": {
          "awaiting_review": {
            "cancel": "outstanding_cleanup_request_cancelled -> cancelled",
            "deletion": "session_cited_by_pending_cleanup",
            "merge": "left out; loses to pending,completed,cancelled",
          },
          "cancelled": {
            "cancel": "outstanding_cleanup_request_cancelled (duplicate) -> cancelled",
            "deletion": "deleted",
            "merge": "carried; loses to completed",
          },
          "completed": {
            "cancel": "rejected -> completed",
            "deletion": "session_cited_by_pending_cleanup",
            "merge": "carried; loses to none",
          },
          "pending": {
            "cancel": "outstanding_cleanup_request_cancelled -> cancelled",
            "deletion": "session_cited_by_pending_cleanup",
            "merge": "left out; loses to completed,cancelled",
          },
        },
        "report_synthesis_requests": {
          "cancelled": {
            "cancel": "report_synthesis_request_cancelled (duplicate) -> cancelled",
            "merge": "carried; loses to completed,failed",
            "retry": "report_synthesis_request_retried",
          },
          "completed": {
            "cancel": "report_synthesis_cancel_rejected -> completed",
            "merge": "carried; loses to none",
            "retry": "report_synthesis_retry_rejected",
          },
          "failed": {
            "cancel": "report_synthesis_cancel_rejected -> failed",
            "merge": "carried; loses to completed",
            "retry": "report_synthesis_request_retried",
          },
          "pending": {
            "cancel": "report_synthesis_request_cancelled -> cancelled",
            "merge": "left out; loses to processing,completed,failed,cancelled",
            "retry": "report_synthesis_retry_rejected",
          },
          "processing": {
            "cancel": "report_synthesis_request_cancelled -> cancelled",
            "merge": "left out; loses to completed,failed,cancelled",
            "retry": "report_synthesis_retry_rejected",
          },
        },
      }
    `);
  });
});

// A status added to the table as work going on elsewhere must not be read as open, as ended or as covering.
describe("a status of level -1", () => {
  const added = CLAIMED;
  const levelsOf = (table: Table) => REQUEST_STATUS_LEVELS[table] as Record<string, number>;

  beforeEach(() => {
    for (const table of added) levelsOf(table).elsewhere = -1;
  });
  afterEach(() => {
    for (const table of added) delete levelsOf(table).elsewhere;
  });

  it.each(added)("%s: cannot be cancelled, has not ended and is not workable to a merge", (table) => {
    expect(cancelCell(table, "elsewhere")).toMatch(/(rejected|not_open) -> elsewhere$/);
    expect(requestStatusLevel(table, "elsewhere")).toBe(-1);
    expect(mergeCell(table, "elsewhere")).toBe(`carried; loses to ${TABLES[table].join(",")}`);
  });

  it("claims nothing", () => {
    for (const table of added) {
      const w = world();
      request(w, table, "elsewhere");
      CLAIM[table](w);
      expect(statusOfR(w, table), table).toBe("elsewhere");
    }
  });

  it("covers no Session and paces no reminder", () => {
    expect(coveredCell("elsewhere")).toBe("false/false; open false; asked never");
  });

  it("blocks no deletion", () => {
    expect(deletionCell("elsewhere")).toBe("deleted");
  });
});
