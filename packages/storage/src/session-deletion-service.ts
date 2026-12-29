import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DeleteSessionResult, SessionDeletionCounts } from "@work-intelligence/core";
import { keepReferencesTo, recordSessionKey } from "./deletion-record.js";
import { shrinkReviewBases } from "./knowledge-page-progress.js";
import { nowIso } from "@work-intelligence/shared";
import type { BackupRetentionOptions } from "./backup.js";
import { runImmediateTransactionWithBackup } from "./pre-write-backup.js";
import { deletePermanently } from "./projector/maintenance.js";
import { PROJECTIONS } from "./projector/projections.js";
import { applyDeletions, type ProjectionDefinition } from "./projector/projector.js";
import { throughIndex } from "./database-schema.js";
import { uncoveringStatusSql } from "./request-statuses.js";
import { databaseUnavailableReason } from "./sqlite-errors.js";
import { isDatabaseSchemaChangedError } from "./schema-write-gate.js";
import { openRequestHolding, type ItemRequestKind } from "./request-settlement.js";
import { dropMarkedSource } from "./knowledge-page-source-marks.js";
import { forgetSeenSession } from "./knowledge-feedback.js";

export type SessionDeletionErrorCode =
  | "session_not_found"
  | "session_not_voided"
  | "session_cited_by_pending_cleanup"
  | "session_backup_failed"
  | "session_delete_failed";

export class SessionDeletionError extends Error {
  public constructor(public readonly code: SessionDeletionErrorCode) {
    super(code);
    this.name = "SessionDeletionError";
  }
}

type SessionStateRow = { id: string; project_id: string; first_key: string; voided_at: string | null };
type CountRow = { count: number };
/** Closes an open request of a kind once its remaining items leave nothing to wait for. */
type SettleRequest = (requestId: string, at: string) => void;

const ITEM_REQUEST_KINDS = ["cleanup", "review"] as const satisfies readonly ItemRequestKind[];

const SESSION_CHILD_TABLES = [
  ["workEvents", "work_events"],
  ["rawSnapshots", "raw_snapshots"],
  ["evidence", "evidence"],
  ["voidAudit", "void_audit"],
  ["sessionDecisions", "session_decisions"],
  ["sessionDiagrams", "session_diagrams"],
  ["sessionSummaryUpdates", "session_summary_updates"],
  ["sessionWorkSummaryUpdates", "session_work_summary_updates"],
  ["sessionVerificationUpdates", "session_verification_updates"],
  ["knowledgeFeedback", "knowledge_feedback"],
] as const satisfies ReadonlyArray<readonly [keyof SessionDeletionCounts, string]>;

function countRows(db: DatabaseSync, sql: string, ...parameters: string[]): number {
  return (db.prepare(sql).get(...parameters) as CountRow).count;
}

function makeDeletionCounts(db: DatabaseSync, sessionId: string): SessionDeletionCounts {
  const counts = {
    sessions: 1,
    sessionLinks: countRows(
      db,
      "SELECT COUNT(*) AS count FROM session_links WHERE session_id = ? OR related_session_id = ?",
      sessionId,
      sessionId,
    ),
    outstandingItems: countRows(
      db,
      "SELECT COUNT(*) AS count FROM outstanding_items WHERE source_session_id = ?",
      sessionId,
    ),
    agentReadRecords: countRows(
      db,
      "SELECT COUNT(*) AS count FROM agent_read_audit_records WHERE record_type = 'session' AND record_id = ?",
      sessionId,
    ),
  } as SessionDeletionCounts;
  for (const [key, table] of SESSION_CHILD_TABLES) {
    // Table names come only from the static list above; the Session id stays a bound value.
    counts[key] = countRows(db, `SELECT COUNT(*) AS count FROM ${table} WHERE session_id = ?`, sessionId);
  }
  return counts;
}

export class SessionDeletionService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly databasePath: string,
    private readonly backupOptions: BackupRetentionOptions,
    private readonly settleRequest: Record<ItemRequestKind, SettleRequest>,
    private readonly projections: readonly ProjectionDefinition[] = PROJECTIONS,
  ) {}

  public deleteSession(sessionId: string): DeleteSessionResult {
    this.assertDeletable(sessionId);
    return deletePermanently(this.db, this.projections, () => this.removeSession(sessionId));
  }

  private removeSession(sessionId: string): Omit<DeleteSessionResult, "fileRewritten"> {
    const backup = {
      kind: "session_deletion" as const,
      options: this.backupOptions,
      failed: () => new SessionDeletionError("session_backup_failed"),
    };
    try {
      return runImmediateTransactionWithBackup(this.db, this.databasePath, backup, (backUp) => {
        const session = this.assertDeletable(sessionId);
        const backupFileName = backUp();
        if (!backupFileName) throw new SessionDeletionError("session_backup_failed");
        const counts = makeDeletionCounts(this.db, sessionId);
        // Read before the items go: these are the requests this Session's items are leaving.
        const shrunk = ITEM_REQUEST_KINDS.map((kind) => ({
          kind,
          requestId: openRequestHolding(this.db, kind, session.project_id, sessionId),
        }));

        this.db
          .prepare("DELETE FROM agent_read_audit_records WHERE record_type = 'session' AND record_id = ?")
          .run(sessionId);
        this.db.prepare("DELETE FROM void_audit WHERE session_id = ?").run(sessionId);
        keepReferencesTo(this.db, sessionId);
        // Clear references that keep their rows here, not through ON DELETE SET NULL: inside an FK action SQLite
        // drops the search triggers' OR IGNORE, so an already-dirty Knowledge row would abort the delete.
        this.db.prepare("UPDATE knowledge SET session_id = NULL WHERE session_id = ?").run(sessionId);
        this.db.prepare("UPDATE knowledge_candidates SET session_id = NULL WHERE session_id = ?").run(sessionId);
        this.db
          .prepare("UPDATE knowledge_pages SET checked_through_session_id = NULL WHERE checked_through_session_id = ?")
          .run(sessionId);
        // A deleted Session leaves no mark behind; the citation itself stays in the page.
        dropMarkedSource(this.db, sessionId);
        this.db
          .prepare("DELETE FROM agent_review_request_items WHERE source_session_id = ? AND item_kind = 'decision'")
          .run(sessionId);
        // Items go first so their append-only events cascade only after the item itself is gone.
        this.db.prepare("DELETE FROM outstanding_items WHERE source_session_id = ?").run(sessionId);
        // Read before the row goes: the stored bases lose its id and the paths only it gave.
        shrinkReviewBases(this.db, session.project_id, sessionId);
        // Everything else cascades with the Session row.
        this.db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
        recordSessionKey(this.db, sessionId, session.project_id, session.first_key);
        forgetSeenSession(this.db, session.project_id, sessionId);

        const deletedAt = nowIso();
        for (const { kind, requestId } of shrunk) if (requestId) this.settleRequest[kind](requestId, deletedAt);
        this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(deletedAt, session.project_id);
        this.db
          .prepare(
            `INSERT INTO session_deletion_audit (id, deleted_at, session_id, project_id, deleted_counts_json)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(randomUUID(), deletedAt, sessionId, session.project_id, JSON.stringify(counts));
        applyDeletions(this.db, this.projections);

        return {
          outcome: "session_deleted" as const,
          sessionId,
          projectId: session.project_id,
          deletedAt,
          backupFileName,
          deletedCounts: counts,
        };
      });
    } catch (error) {
      if (
        error instanceof SessionDeletionError ||
        isDatabaseSchemaChangedError(error) ||
        databaseUnavailableReason(error)
      ) {
        throw error;
      }
      throw new SessionDeletionError("session_delete_failed");
    }
  }

  /** Re-run inside the transaction: the Session may have been restored or cited since the first check. */
  private assertDeletable(sessionId: string): SessionStateRow {
    const session = this.db
      .prepare(
        `SELECT id, project_id, ifnull(first_idempotency_key, idempotency_key) AS first_key, voided_at
           FROM sessions WHERE id = ?`,
      )
      .get(sessionId) as SessionStateRow | undefined;
    if (!session) {
      throw new SessionDeletionError("session_not_found");
    }
    if (!session.voided_at) {
      throw new SessionDeletionError("session_not_voided");
    }
    // A pending cleanup proposal for another Session's item would silently lose part of its evidence. The rows that can
    // say so are this Session's evidence rows, and only those: evidence names its Session and that Session's project
    // (a foreign key), so they are one seek of the foreign key's child-key index (migration 66), each followed to its
    // proposal, request and item by primary key. The cost is this Session's evidence, whatever other proposals hold.
    const cited = this.db
      .prepare(
        `SELECT 1 AS found
         FROM ${throughIndex("idx_outstanding_cleanup_evidence_session", "e")}
         CROSS JOIN ${throughIndex("sqlite_autoindex_outstanding_cleanup_proposals_1", "p")} ON p.id = e.proposal_id
         CROSS JOIN ${throughIndex("sqlite_autoindex_outstanding_cleanup_requests_1", "r")} ON r.id = p.request_id
         CROSS JOIN ${throughIndex("sqlite_autoindex_outstanding_cleanup_request_items_1", "ri")}
           ON ri.id = p.request_item_id
         WHERE e.session_id = ? AND e.project_id = ?
           AND p.review_status = 'pending'
           AND r.status NOT IN ${uncoveringStatusSql("outstanding_cleanup_requests")}
           AND ri.source_session_id <> e.session_id
         LIMIT 1`,
      )
      .get(sessionId, session.project_id);
    if (cited) {
      throw new SessionDeletionError("session_cited_by_pending_cleanup");
    }
    return session;
  }
}
