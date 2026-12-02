import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  ListSessionDecisionsInput,
  PolicyDecision,
  ReviewSessionDecisionInput,
  ReviewActor,
  ReviewSessionDecisionResult,
  SessionDecisionListQueryResult,
  SessionDecisionRecord,
  SessionDecisionReviewStatus,
  WorkSummaryDecisionOrigin,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { LIVE_DECISION_SQL } from "./query/validity.js";
import { runImmediateTransaction } from "./sqlite-transaction.js";

export interface SessionDecisionDraft {
  text: string;
  origin: WorkSummaryDecisionOrigin | "unspecified";
}

export type SessionDecisionRow = {
  id: string;
  session_id: string;
  project_id: string;
  position: number;
  text: string;
  origin: SessionDecisionRecord["origin"];
  review_status: SessionDecisionReviewStatus;
  reviewed_at: string | null;
  knowledge_id: string | null;
  reviewed_by: ReviewActor | null;
  review_reason: string | null;
  review_request_id: string | null;
  retired_at?: string | null;
  session_title?: string;
  session_completed_at?: string;
};

const REWRITE_POSITION_OFFSET = 1_000_000;

/**
 * A decision carries a verdict when someone reviewed it, it became Knowledge, an Agent review applied to it, or it is
 * in an open Agent review request. Such a row is never deleted by a rewrite or an import; it is retired instead.
 * A non-autonomous decision is confirmed by default, which is not a verdict.
 */
export function DECISION_VERDICT_SQL(alias: string): string {
  return `(${alias}.reviewed_at IS NOT NULL OR ${alias}.knowledge_id IS NOT NULL OR ${alias}.review_request_id IS NOT NULL
    OR (${alias}.origin = 'agent_autonomous' AND ${alias}.review_status <> 'pending')
    OR EXISTS (SELECT 1 FROM agent_review_request_items i JOIN agent_review_requests r ON r.id = i.request_id
               WHERE i.item_kind = 'decision' AND i.item_id = ${alias}.id
                 AND r.status IN ('pending', 'processing', 'failed')))`;
}

type VerdictValue = string | number | null | undefined;

/**
 * The in-memory form of `DECISION_VERDICT_SQL` for a decision row that is not stored here, such as an imported row, so
 * it has no open-request clause. `tests/storage/session-decisions-rewrite.test.ts` checks that the two agree.
 */
export function rowCarriesVerdict(row: {
  reviewed_at?: VerdictValue;
  knowledge_id?: VerdictValue;
  review_request_id?: VerdictValue;
  origin?: VerdictValue;
  review_status?: VerdictValue;
}): boolean {
  const set = (value: VerdictValue) => value !== null && value !== undefined;
  return (
    set(row.reviewed_at) ||
    set(row.knowledge_id) ||
    set(row.review_request_id) ||
    (row.origin === "agent_autonomous" && row.review_status !== "pending")
  );
}

/** Re-serialisation, not rewording: Unicode NFC, trimmed, white space collapsed, one trailing full stop dropped. */
function normalizeDecisionText(text: string): string {
  return text
    .normalize("NFC")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.。]$/u, "");
}

interface SessionDecisionDependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
}

export function toDecision(row: SessionDecisionRow): SessionDecisionRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    projectId: row.project_id,
    position: row.position,
    text: row.text,
    origin: row.origin,
    reviewStatus: row.review_status,
    ...(row.reviewed_at ? { reviewedAt: row.reviewed_at } : {}),
    ...(row.knowledge_id ? { knowledgeId: row.knowledge_id } : {}),
    ...(row.review_status !== "pending" && row.reviewed_at ? { reviewedBy: row.reviewed_by ?? "user" } : {}),
    ...(row.review_reason ? { reviewReason: row.review_reason } : {}),
    ...(row.review_request_id ? { reviewRequestId: row.review_request_id } : {}),
    ...(row.retired_at ? { retiredAt: row.retired_at } : {}),
    ...(row.session_title ? { sessionTitle: row.session_title } : {}),
    ...(row.session_completed_at ? { sessionCompletedAt: row.session_completed_at } : {}),
  };
}

export function replaceSessionDecisions(
  db: DatabaseSync,
  sessionId: string,
  projectId: string,
  decisions: SessionDecisionDraft[],
  now = nowIso(),
): void {
  const existing = db
    .prepare(
      `SELECT d.id, d.text, d.origin, d.position, d.retired_at, ${DECISION_VERDICT_SQL("d")} AS verdict
       FROM session_decisions d WHERE d.session_id = ? ORDER BY d.position ASC, d.id ASC`,
    )
    .all(sessionId) as Array<{
    id: string;
    text: string;
    origin: SessionDecisionRecord["origin"];
    position: number;
    retired_at: string | null;
    verdict: number;
  }>;
  // A verdict is only ever carried to the same words: exact text first, then the same text after normalisation.
  const candidates = [...existing].sort(
    (left, right) =>
      right.verdict - left.verdict ||
      Number(left.retired_at !== null) - Number(right.retired_at !== null) ||
      left.position - right.position,
  );
  const used = new Set<string>();
  const take = (matches: (row: (typeof existing)[number]) => boolean) => {
    const found = candidates.find((row) => !used.has(row.id) && matches(row));
    if (found) used.add(found.id);
    return found;
  };
  const matched = decisions.map((decision) => take((row) => row.text === decision.text));
  decisions.forEach((decision, index) => {
    if (matched[index]) return;
    const normalized = normalizeDecisionText(decision.text);
    matched[index] = take((row) => normalizeDecisionText(row.text) === normalized);
  });
  const unmatched = existing.filter((row) => !used.has(row.id));
  const dropped = unmatched.filter((row) => !row.verdict).map((row) => row.id);
  const retired = unmatched.filter((row) => row.verdict);

  if (dropped.length > 0) {
    db.prepare("DELETE FROM session_decisions WHERE id IN (SELECT value FROM json_each(?))").run(
      JSON.stringify(dropped),
    );
  }
  // (session_id, position) is unique: kept rows move above every real position before taking their final one.
  db.prepare(
    `UPDATE session_decisions SET position = position + ${REWRITE_POSITION_OFFSET}
     WHERE session_id = ? AND id NOT IN (SELECT value FROM json_each(?))`,
  ).run(sessionId, JSON.stringify(dropped));
  const keep = db.prepare(
    "UPDATE session_decisions SET position = ?, text = ?, origin = ?, retired_at = NULL WHERE id = ?",
  );
  const retire = db.prepare(
    "UPDATE session_decisions SET position = ?, retired_at = COALESCE(retired_at, ?) WHERE id = ?",
  );
  const insert = db.prepare(
    `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  decisions.forEach((decision, position) => {
    const previous = matched[position];
    if (previous) {
      // A re-finalize without an explicit origin must not wash a recorded origin back to unspecified.
      keep.run(
        position,
        decision.text,
        decision.origin === "unspecified" ? previous.origin : decision.origin,
        previous.id,
      );
      return;
    }
    insert.run(
      randomUUID(),
      sessionId,
      projectId,
      position,
      decision.text,
      decision.origin,
      decision.origin === "agent_autonomous" ? "pending" : "confirmed",
    );
  });
  retired.forEach((row, index) => retire.run(decisions.length + index, now, row.id));
}

export class SessionDecisionService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: SessionDecisionDependencies,
  ) {}

  public list(input: ListSessionDecisionsInput = {}): SessionDecisionListQueryResult {
    let projectId: string | undefined;
    if (input.projectRoot) {
      const decision = this.dependencies.checkProjectRoot(input.projectRoot);
      if (!decision.allowed || !decision.project) {
        return {
          outcome: "skipped",
          projectRoot: decision.canonicalRoot,
          projectStatus: decision.projectStatus,
          reason: decision.reason ?? "Project recording is not enabled.",
        };
      }
      projectId = decision.project.id;
    }
    const projectFilter = projectId ? "AND d.project_id = ?" : "";
    const scopeParams = projectId ? [projectId] : [];
    const retired = input.retired ?? "exclude";
    const retiredFilter =
      retired === "exclude"
        ? `AND ${LIVE_DECISION_SQL("d")}`
        : retired === "only"
          ? `AND NOT ${LIVE_DECISION_SQL("d")}`
          : "";
    const pendingCount = (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM session_decisions d
           JOIN projects p ON p.id = d.project_id
           JOIN sessions s ON s.id = d.session_id
           WHERE p.status = 'tracked' AND s.voided_at IS NULL
             AND d.origin = 'agent_autonomous' AND d.review_status = 'pending' AND ${LIVE_DECISION_SQL("d")}
             ${projectFilter}`,
        )
        .get(...scopeParams) as { count: number }
    ).count;
    const status = input.status ?? "pending";
    const statusFilter =
      status === "pending"
        ? "AND d.origin = 'agent_autonomous' AND d.review_status = 'pending'"
        : status === "agent_reviewed"
          ? "AND d.origin = 'agent_autonomous' AND d.reviewed_by = 'agent'"
          : "";
    const rows = this.db
      .prepare(
        `SELECT d.*, s.title AS session_title, s.completed_at AS session_completed_at
         FROM session_decisions d
         JOIN projects p ON p.id = d.project_id
         JOIN sessions s ON s.id = d.session_id
         WHERE p.status = 'tracked' AND s.voided_at IS NULL
           ${statusFilter}
           ${retiredFilter}
           ${projectFilter}
         ORDER BY ${
           status === "agent_reviewed"
             ? "d.reviewed_at DESC, d.id ASC"
             : "s.completed_at DESC, d.session_id DESC, d.position ASC"
         }
         LIMIT ?`,
      )
      .all(...scopeParams, Math.min(Math.max(input.limit ?? 50, 1), 200)) as SessionDecisionRow[];
    return { outcome: "session_decisions", items: rows.map(toDecision), pendingCount };
  }

  public countPending(projectId?: string): number {
    return (
      this.db
        .prepare(
          `SELECT COUNT(*) AS count
           FROM session_decisions d
           JOIN projects p ON p.id = d.project_id
           JOIN sessions s ON s.id = d.session_id
           WHERE p.status = 'tracked' AND s.voided_at IS NULL
             AND d.origin = 'agent_autonomous' AND d.review_status = 'pending' AND ${LIVE_DECISION_SQL("d")}
             ${projectId ? "AND d.project_id = ?" : ""}`,
        )
        .get(...(projectId ? [projectId] : [])) as { count: number }
    ).count;
  }

  public review(input: ReviewSessionDecisionInput): ReviewSessionDecisionResult {
    const policy = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!policy.allowed || !policy.project) {
      return {
        outcome: "skipped",
        decisionId: input.decisionId,
        projectStatus: policy.projectStatus,
        reason: policy.reason ?? "Project recording is not enabled.",
      };
    }
    const projectId = policy.project.id;
    return runImmediateTransaction(this.db, () => {
      const row = this.db
        .prepare("SELECT * FROM session_decisions WHERE id = ? AND project_id = ?")
        .get(input.decisionId, projectId) as SessionDecisionRow | undefined;
      if (!row || row.origin !== "agent_autonomous") {
        return { outcome: "not_found", decisionId: input.decisionId };
      }
      if (input.reviewStatus === "promoted") {
        const knowledge = this.db
          .prepare("SELECT id FROM knowledge WHERE id = ? AND project_id = ? AND session_id = ?")
          .get(input.knowledgeId, row.project_id, row.session_id);
        if (!knowledge) {
          return { outcome: "not_found", decisionId: input.decisionId };
        }
      }
      const nextKnowledgeId = input.reviewStatus === "promoted" ? input.knowledgeId : null;
      if (
        row.review_status === input.reviewStatus &&
        row.knowledge_id === nextKnowledgeId &&
        row.reviewed_by !== "agent"
      ) {
        return { outcome: "session_decision_reviewed", decision: toDecision(row), duplicate: true };
      }
      const reviewedAt = nowIso();
      this.db
        .prepare(
          `UPDATE session_decisions
           SET review_status = ?, reviewed_at = ?, knowledge_id = ?, reviewed_by = 'user',
               review_reason = NULL, review_request_id = NULL
           WHERE id = ?`,
        )
        .run(input.reviewStatus, reviewedAt, nextKnowledgeId ?? null, input.decisionId);
      const updated = this.db.prepare("SELECT * FROM session_decisions WHERE id = ?").get(input.decisionId) as
        SessionDecisionRow | undefined;
      if (!updated) return { outcome: "not_found", decisionId: input.decisionId };
      return { outcome: "session_decision_reviewed", decision: toDecision(updated), duplicate: false };
    });
  }
}
