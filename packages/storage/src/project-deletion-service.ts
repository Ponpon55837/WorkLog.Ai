import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  decode,
  type DeleteProjectResult,
  type ProjectDeletionAuditRecord,
  type ProjectDeletionCounts,
  type ProjectDeletionImpactResult,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { type BackupRetentionOptions, keptBesideDatabase } from "./backup.js";
import { recordDeletionsWith } from "./deletion-record.js";
import { runImmediateTransactionWithBackup } from "./pre-write-backup.js";
import { deletePermanently } from "./projector/maintenance.js";
import { PROJECTIONS } from "./projector/projections.js";
import { applyDeletions, type ProjectionDefinition } from "./projector/projector.js";
import { databaseUnavailableReason } from "./sqlite-errors.js";
import { isDatabaseSchemaChangedError } from "./schema-write-gate.js";
import { SearchRepository } from "./search-repository.js";
import { CELLS } from "./stored-cells.js";
import { citesSessionsSql } from "./stored-cell-sql.js";
import { withoutWord } from "./stored-json.js";
import { forgetReplacedCells } from "./project-data-unreadable-cells.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { undeterminedReports } from "./void-impact.js";

export type ProjectDeletionErrorCode =
  "project_not_found" | "project_name_mismatch" | "project_backup_failed" | "project_delete_failed";

export class ProjectDeletionError extends Error {
  public constructor(public readonly code: ProjectDeletionErrorCode) {
    super(code);
    this.name = "ProjectDeletionError";
  }
}

type ProjectRow = { id: string; name: string };
type ProjectDeletionAuditRow = { deleted_at: string; project_id: string; deleted_counts_json: string };
type CountRow = { count: number };
type IdRow = { id: string };
type DeletableTable =
  | "knowledge_candidates"
  | "knowledge_candidate_requests"
  | "report_summaries"
  | "report_synthesis_requests"
  | "metadata_backfill_requests";

const COUNTS_ADDED_LATER = new Set<keyof ProjectDeletionCounts>([
  "reportPresentations",
  "reportSummaryReplacements",
  "attentionPreferences",
  "sessionDecisions",
  "knowledgePages",
  "knowledgePageVersions",
  "knowledgePageUpdateRequests",
  "knowledgeFeedback",
  "sessionDiagrams",
  "outstandingItems",
  "outstandingItemEvents",
  "outstandingCleanupRequests",
  "outstandingCleanupRequestItems",
  "outstandingCleanupSubmissions",
  "outstandingCleanupProposals",
  "outstandingCleanupProposalEvidence",
  "agentReviewRequests",
  "agentReviewSubmissions",
  "agentReviewRequestItems",
]);

const projectDeletionCountKeys = [
  "projects",
  "sessions",
  "workEvents",
  "rawSnapshots",
  "evidence",
  "knowledge",
  "knowledgeAudit",
  "voidAudit",
  "sessionVerificationUpdates",
  "sessionLinks",
  "knowledgeCandidateRequests",
  "knowledgeCandidates",
  "reportSynthesisRequests",
  "reportSummaries",
  "reportPresentations",
  "reportSummaryReplacements",
  "attentionPreferences",
  "metadataBackfillRequests",
  "sessionSummaryUpdates",
  "sessionWorkSummaryUpdates",
  "sessionDecisions",
  "knowledgePages",
  "knowledgePageVersions",
  "knowledgePageUpdateRequests",
  "knowledgeFeedback",
  "sessionDiagrams",
  "outstandingItems",
  "outstandingItemEvents",
  "outstandingCleanupRequests",
  "outstandingCleanupRequestItems",
  "outstandingCleanupSubmissions",
  "outstandingCleanupProposals",
  "outstandingCleanupProposalEvidence",
  "agentReviewRequests",
  "agentReviewSubmissions",
  "agentReviewRequestItems",
  "searchChunks",
  "searchFts",
  "searchPaths",
] as const satisfies ReadonlyArray<keyof ProjectDeletionCounts>;

/** The stored counts of a deletion; nothing where the text, or one count it must hold, cannot be read. */
function readDeletionCounts(text: string): ProjectDeletionCounts | undefined {
  const stored = withoutWord(decode(CELLS.project_deletion_audit.deleted_counts_json, text), "beside");
  if (!stored) return undefined;
  const counts = {} as ProjectDeletionCounts;
  for (const key of projectDeletionCountKeys) {
    const count = stored[key] ?? (COUNTS_ADDED_LATER.has(key) ? 0 : -1);
    if (!Number.isSafeInteger(count) || count < 0) return undefined;
    counts[key] = count;
  }
  return counts;
}

/** The one shape of every stored list of source Sessions. */
const SOURCES = CELLS.report_summaries.source_session_ids_json;
const sourceSessionMatch = citesSessionsSql("source_session_ids_json", SOURCES);

function countRows(db: DatabaseSync, sql: string, ...parameters: Array<string | number>): number {
  return (db.prepare(sql).get(...parameters) as CountRow).count;
}

function ids(db: DatabaseSync, sql: string, ...parameters: Array<string | number>): string[] {
  return (db.prepare(sql).all(...parameters) as IdRow[]).map((row) => row.id);
}

function projectReportRequestIds(db: DatabaseSync, projectId: string, sessionIds: string[]): string[] {
  return ids(
    db,
    `SELECT id FROM report_synthesis_requests
     WHERE project_id = ? OR ${sourceSessionMatch}`,
    projectId,
    JSON.stringify(sessionIds),
  );
}

function projectMetadataRequestIds(db: DatabaseSync, projectId: string, sessionIds: string[]): string[] {
  return ids(
    db,
    `SELECT id FROM metadata_backfill_requests
     WHERE project_id = ? OR ${sourceSessionMatch}`,
    projectId,
    JSON.stringify(sessionIds),
  );
}

function projectCandidateRequestIds(db: DatabaseSync, projectId: string, sessionIds: string[]): string[] {
  return ids(
    db,
    `SELECT id FROM knowledge_candidate_requests
     WHERE project_id = ? OR ${sourceSessionMatch}`,
    projectId,
    JSON.stringify(sessionIds),
  );
}

function countProjectCandidates(
  db: DatabaseSync,
  projectId: string,
  sessionIds: string[],
  knowledgeIds: string[],
  requestIds: string[],
): number {
  return countRows(
    db,
    `SELECT COUNT(*) AS count FROM knowledge_candidates
     WHERE project_id = ?
       OR session_id IN (SELECT value FROM json_each(?))
       OR knowledge_id IN (SELECT value FROM json_each(?))
       OR request_id IN (SELECT value FROM json_each(?))`,
    projectId,
    JSON.stringify(sessionIds),
    JSON.stringify(knowledgeIds),
    JSON.stringify(requestIds),
  );
}

function countProjectReportSummaries(
  db: DatabaseSync,
  projectId: string,
  sessionIds: string[],
  requestIds: string[],
): number {
  return countRows(
    db,
    `SELECT COUNT(*) AS count FROM report_summaries
     WHERE project_id = ?
       OR ${citesSessionsSql("report_summaries.source_session_ids_json", SOURCES)}
       OR request_id IN (SELECT value FROM json_each(?))`,
    projectId,
    JSON.stringify(sessionIds),
    JSON.stringify(requestIds),
  );
}

function deleteByIds(db: DatabaseSync, table: DeletableTable, requestIds: string[]): void {
  if (requestIds.length === 0) {
    return;
  }
  // The table name comes only from static call sites; ids stay bound values.
  db.prepare(`DELETE FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`).run(JSON.stringify(requestIds));
}

function makeDeletionCounts(
  db: DatabaseSync,
  projectId: string,
  sessionIds: string[],
  knowledgeIds: string[],
  candidateRequestIds: string[],
  reportRequestIds: string[],
  metadataRequestIds: string[],
): ProjectDeletionCounts {
  const sessionIdJson = JSON.stringify(sessionIds);
  return {
    projects: 1,
    sessions: countRows(db, "SELECT COUNT(*) AS count FROM sessions WHERE project_id = ?", projectId),
    workEvents: countRows(
      db,
      "SELECT COUNT(*) AS count FROM work_events WHERE session_id IN (SELECT value FROM json_each(?))",
      sessionIdJson,
    ),
    rawSnapshots: countRows(
      db,
      `SELECT COUNT(*) AS count FROM raw_snapshots
       WHERE project_id = ? OR session_id IN (SELECT value FROM json_each(?))`,
      projectId,
      sessionIdJson,
    ),
    evidence: countRows(
      db,
      `SELECT COUNT(*) AS count FROM evidence
       WHERE project_id = ? OR session_id IN (SELECT value FROM json_each(?))`,
      projectId,
      sessionIdJson,
    ),
    knowledge: countRows(db, "SELECT COUNT(*) AS count FROM knowledge WHERE project_id = ?", projectId),
    knowledgeAudit: countRows(db, "SELECT COUNT(*) AS count FROM knowledge_audit WHERE project_id = ?", projectId),
    voidAudit: countRows(
      db,
      `SELECT COUNT(*) AS count FROM void_audit
       WHERE project_id = ? OR session_id IN (SELECT value FROM json_each(?))`,
      projectId,
      sessionIdJson,
    ),
    sessionVerificationUpdates: countRows(
      db,
      "SELECT COUNT(*) AS count FROM session_verification_updates WHERE session_id IN (SELECT value FROM json_each(?))",
      sessionIdJson,
    ),
    sessionLinks: countRows(
      db,
      `SELECT COUNT(*) AS count FROM session_links
       WHERE session_id IN (SELECT value FROM json_each(?))
          OR related_session_id IN (SELECT value FROM json_each(?))`,
      sessionIdJson,
      sessionIdJson,
    ),
    knowledgeCandidateRequests: candidateRequestIds.length,
    knowledgeCandidates: countProjectCandidates(db, projectId, sessionIds, knowledgeIds, candidateRequestIds),
    reportSynthesisRequests: reportRequestIds.length,
    reportSummaries: countProjectReportSummaries(db, projectId, sessionIds, reportRequestIds),
    reportPresentations: countRows(
      db,
      `SELECT COUNT(*) AS count FROM report_presentations rp JOIN report_summaries s ON s.id=rp.summary_id WHERE s.project_id=? OR s.request_id IN (SELECT value FROM json_each(?)) OR ${citesSessionsSql("s.source_session_ids_json", SOURCES)}`,
      projectId,
      JSON.stringify(reportRequestIds),
      JSON.stringify(sessionIds),
    ),
    reportSummaryReplacements: countRows(
      db,
      "SELECT COUNT(*) AS count FROM report_summary_replacements WHERE project_id = ?",
      projectId,
    ),
    attentionPreferences: countRows(
      db,
      "SELECT COUNT(*) AS count FROM attention_preferences WHERE project_id=?",
      projectId,
    ),
    metadataBackfillRequests: metadataRequestIds.length,
    sessionSummaryUpdates: countRows(
      db,
      "SELECT COUNT(*) AS count FROM session_summary_updates WHERE session_id IN (SELECT value FROM json_each(?))",
      sessionIdJson,
    ),
    sessionWorkSummaryUpdates: countRows(
      db,
      "SELECT COUNT(*) AS count FROM session_work_summary_updates WHERE session_id IN (SELECT value FROM json_each(?))",
      sessionIdJson,
    ),
    sessionDecisions: countRows(
      db,
      `SELECT COUNT(*) AS count FROM session_decisions
       WHERE project_id = ?
          OR session_id IN (SELECT value FROM json_each(?))
          OR knowledge_id IN (SELECT id FROM knowledge WHERE project_id = ?)`,
      projectId,
      sessionIdJson,
      projectId,
    ),
    outstandingItems: countRows(
      db,
      `SELECT COUNT(*) AS count FROM outstanding_items
       WHERE project_id = ? OR source_session_id IN (SELECT value FROM json_each(?))`,
      projectId,
      sessionIdJson,
    ),
    outstandingItemEvents: countRows(
      db,
      `SELECT COUNT(*) AS count FROM outstanding_item_events
       WHERE project_id = ? OR item_id IN (SELECT id FROM outstanding_items WHERE project_id = ?)`,
      projectId,
      projectId,
    ),
    outstandingCleanupRequests: countRows(
      db,
      "SELECT COUNT(*) AS count FROM outstanding_cleanup_requests WHERE project_id = ?",
      projectId,
    ),
    outstandingCleanupRequestItems: countRows(
      db,
      "SELECT COUNT(*) AS count FROM outstanding_cleanup_request_items WHERE project_id = ?",
      projectId,
    ),
    outstandingCleanupSubmissions: countRows(
      db,
      "SELECT COUNT(*) AS count FROM outstanding_cleanup_submissions WHERE project_id = ?",
      projectId,
    ),
    outstandingCleanupProposals: countRows(
      db,
      "SELECT COUNT(*) AS count FROM outstanding_cleanup_proposals WHERE project_id = ?",
      projectId,
    ),
    outstandingCleanupProposalEvidence: countRows(
      db,
      "SELECT COUNT(*) AS count FROM outstanding_cleanup_proposal_evidence WHERE project_id = ?",
      projectId,
    ),
    agentReviewRequests: countRows(
      db,
      "SELECT COUNT(*) AS count FROM agent_review_requests WHERE project_id = ?",
      projectId,
    ),
    agentReviewSubmissions: countRows(
      db,
      "SELECT COUNT(*) AS count FROM agent_review_submissions WHERE project_id = ?",
      projectId,
    ),
    agentReviewRequestItems: countRows(
      db,
      "SELECT COUNT(*) AS count FROM agent_review_request_items WHERE project_id = ?",
      projectId,
    ),
    knowledgePages: countRows(db, "SELECT COUNT(*) AS count FROM knowledge_pages WHERE project_id = ?", projectId),
    knowledgePageVersions: countRows(
      db,
      "SELECT COUNT(*) AS count FROM knowledge_page_versions WHERE project_id = ?",
      projectId,
    ),
    knowledgePageUpdateRequests: countRows(
      db,
      "SELECT COUNT(*) AS count FROM knowledge_page_update_requests WHERE project_id = ?",
      projectId,
    ),
    knowledgeFeedback: countRows(
      db,
      `SELECT COUNT(*) AS count FROM knowledge_feedback
       WHERE project_id = ?
          OR session_id IN (SELECT value FROM json_each(?))
          OR knowledge_id IN (SELECT id FROM knowledge WHERE project_id = ?)`,
      projectId,
      sessionIdJson,
      projectId,
    ),
    sessionDiagrams: countRows(
      db,
      `SELECT COUNT(*) AS count FROM session_diagrams
       WHERE project_id = ? OR session_id IN (SELECT value FROM json_each(?))`,
      projectId,
      sessionIdJson,
    ),
    searchChunks: 0,
    searchFts: 0,
    searchPaths: 0,
  };
}

export class ProjectDeletionService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly databasePath: string,
    private readonly backupOptions: BackupRetentionOptions,
    private readonly searchIndex: SearchRepository,
    private readonly projections: readonly ProjectionDefinition[] = PROJECTIONS,
  ) {}

  public listProjectDeletionAudits(): ProjectDeletionAuditRecord[] {
    const rows = this.db
      .prepare(
        `SELECT deleted_at, project_id, deleted_counts_json
         FROM project_deletion_audit
         ORDER BY deleted_at DESC, id DESC`,
      )
      .all() as ProjectDeletionAuditRow[];
    return rows.map((row) => {
      const deletedCounts = readDeletionCounts(row.deleted_counts_json);
      return {
        deletedAt: row.deleted_at,
        projectId: row.project_id,
        ...(deletedCounts ? { deletedCounts } : { unreadable: ["deletedCounts" as const] }),
      };
    });
  }

  /** The reports a deletion of the project would keep because their source list cannot be read. */
  public getProjectDeletionImpact(projectId: string): ProjectDeletionImpactResult {
    return runReadTransaction(this.db, () => {
      if (!this.findProject(projectId)) return { outcome: "not_found", projectId };
      const sessionIds = ids(this.db, "SELECT id FROM sessions WHERE project_id = ?", projectId);
      const requestIds = projectReportRequestIds(this.db, projectId, sessionIds);
      return {
        outcome: "project_deletion_impact",
        projectId,
        undeterminedReports: undeterminedReports(this.db, requestIds),
      };
    });
  }

  public deleteProject(projectId: string, confirmationName: string): DeleteProjectResult {
    const project = this.findProject(projectId);
    if (!project) {
      throw new ProjectDeletionError("project_not_found");
    }
    if (confirmationName !== project.name) {
      throw new ProjectDeletionError("project_name_mismatch");
    }
    const deleted = deletePermanently(this.db, this.projections, () => this.removeProject(projectId, confirmationName));
    const keptByRestore = this.keptByRestore();
    return keptByRestore ? { ...deleted, keptByRestore } : deleted;
  }

  private keptByRestore(): DeleteProjectResult["keptByRestore"] {
    try {
      return keptBesideDatabase(this.databasePath);
    } catch {
      // The project is deleted: a folder that cannot be listed must not turn the answer into a failure.
      return undefined;
    }
  }

  private removeProject(projectId: string, confirmationName: string): Omit<DeleteProjectResult, "fileRewritten"> {
    const backup = {
      kind: "project_deletion" as const,
      options: this.backupOptions,
      failed: () => new ProjectDeletionError("project_backup_failed"),
    };
    try {
      return runImmediateTransactionWithBackup(this.db, this.databasePath, backup, (backUp) => {
        const currentProject = this.findProject(projectId);
        if (!currentProject) {
          throw new ProjectDeletionError("project_not_found");
        }
        if (currentProject.name !== confirmationName) {
          throw new ProjectDeletionError("project_name_mismatch");
        }
        const backupFileName = backUp();
        if (!backupFileName) throw new ProjectDeletionError("project_backup_failed");
        recordDeletionsWith(this.db, projectId);
        // The number the projections have the project by; gone with its row.
        const { walk_seq: projectNumber } = this.db
          .prepare("SELECT walk_seq FROM projects WHERE id = ?")
          .get(projectId) as { walk_seq: number };

        const sessionIds = ids(this.db, "SELECT id FROM sessions WHERE project_id = ?", projectId);
        const knowledgeIds = ids(this.db, "SELECT id FROM knowledge WHERE project_id = ?", projectId);
        const candidateRequestIds = projectCandidateRequestIds(this.db, projectId, sessionIds);
        const reportRequestIds = projectReportRequestIds(this.db, projectId, sessionIds);
        const metadataRequestIds = projectMetadataRequestIds(this.db, projectId, sessionIds);
        const counts = makeDeletionCounts(
          this.db,
          projectId,
          sessionIds,
          knowledgeIds,
          candidateRequestIds,
          reportRequestIds,
          metadataRequestIds,
        );

        deleteByIds(
          this.db,
          "knowledge_candidates",
          ids(
            this.db,
            `SELECT id FROM knowledge_candidates
           WHERE project_id = ?
             OR session_id IN (SELECT value FROM json_each(?))
             OR knowledge_id IN (SELECT value FROM json_each(?))
             OR request_id IN (SELECT value FROM json_each(?))`,
            projectId,
            JSON.stringify(sessionIds),
            JSON.stringify(knowledgeIds),
            JSON.stringify(candidateRequestIds),
          ),
        );
        deleteByIds(this.db, "knowledge_candidate_requests", candidateRequestIds);
        deleteByIds(
          this.db,
          "report_summaries",
          ids(
            this.db,
            `SELECT id FROM report_summaries
             WHERE project_id = ?
               OR request_id IN (SELECT value FROM json_each(?))
               OR ${citesSessionsSql("report_summaries.source_session_ids_json", SOURCES)}`,
            projectId,
            JSON.stringify(reportRequestIds),
            JSON.stringify(sessionIds),
          ),
        );
        deleteByIds(this.db, "report_synthesis_requests", reportRequestIds);
        // A record is a fact about one group: the project's groups go with it. A record of another group keeps the IDs
        // it names (versions removed here are passed through when that group's current version is read).
        this.db.prepare("DELETE FROM report_summary_replacements WHERE project_id = ?").run(projectId);
        deleteByIds(this.db, "metadata_backfill_requests", metadataRequestIds);

        this.db
          .prepare(
            `DELETE FROM session_decisions
             WHERE project_id = ?
                OR session_id IN (SELECT value FROM json_each(?))
                OR knowledge_id IN (SELECT id FROM knowledge WHERE project_id = ?)`,
          )
          .run(projectId, JSON.stringify(sessionIds), projectId);
        this.db
          .prepare(
            `DELETE FROM knowledge_feedback
             WHERE project_id = ?
                OR session_id IN (SELECT value FROM json_each(?))
                OR knowledge_id IN (SELECT id FROM knowledge WHERE project_id = ?)`,
          )
          .run(projectId, JSON.stringify(sessionIds), projectId);
        this.db
          .prepare(
            `DELETE FROM session_diagrams
             WHERE project_id = ? OR session_id IN (SELECT value FROM json_each(?))`,
          )
          .run(projectId, JSON.stringify(sessionIds));
        this.db.prepare("DELETE FROM agent_review_request_items WHERE project_id = ?").run(projectId);
        this.db.prepare("DELETE FROM agent_review_submissions WHERE project_id = ?").run(projectId);
        this.db.prepare("DELETE FROM agent_review_requests WHERE project_id = ?").run(projectId);
        this.db.prepare("DELETE FROM knowledge_page_update_requests WHERE project_id = ?").run(projectId);
        this.db.prepare("DELETE FROM knowledge_page_versions WHERE project_id = ?").run(projectId);
        this.db.prepare("DELETE FROM knowledge_pages WHERE project_id = ?").run(projectId);

        this.db
          .prepare(
            `DELETE FROM session_links
           WHERE session_id IN (SELECT value FROM json_each(?))
              OR related_session_id IN (SELECT value FROM json_each(?))`,
          )
          .run(JSON.stringify(sessionIds), JSON.stringify(sessionIds));
        this.db
          .prepare(
            `DELETE FROM void_audit
             WHERE project_id = ? OR session_id IN (SELECT value FROM json_each(?))`,
          )
          .run(projectId, JSON.stringify(sessionIds));
        // Cleanup rows are left for the project FK cascade: deleting a cleanup parent first would cascade into
        // outstanding_item_events while the project exists, which its append-only delete trigger rejects.
        this.db
          .prepare(
            `DELETE FROM agent_read_audit_records
             WHERE audit_id IN (SELECT id FROM agent_read_audit WHERE project_id = ?)`,
          )
          .run(projectId);
        this.db.prepare("DELETE FROM agent_read_audit WHERE project_id = ?").run(projectId);
        // Counted while the project's row still says which number the index has it by.
        const searchCounts = this.searchIndex.projectRowCounts(projectId);
        counts.searchChunks = searchCounts.chunks;
        counts.searchFts = searchCounts.fts;
        counts.searchPaths = searchCounts.paths;
        this.db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
        forgetReplacedCells(this.db, "projectId", projectId);
        recordDeletionsWith(this.db, null);

        const deletedAt = nowIso();
        this.db
          .prepare(
            `INSERT INTO project_deletion_audit (id, deleted_at, project_id, deleted_counts_json)
             VALUES (?, ?, ?, ?)`,
          )
          .run(randomUUID(), deletedAt, projectId, JSON.stringify(counts));
        applyDeletions(this.db, this.projections, projectNumber);

        const undetermined = undeterminedReports(this.db);
        return {
          outcome: "project_deleted" as const,
          projectId,
          deletedAt,
          backupFileName,
          deletedCounts: counts,
          ...(undetermined.count > 0 ? { undeterminedReports: undetermined } : {}),
        };
      });
    } catch (error) {
      if (
        error instanceof ProjectDeletionError ||
        isDatabaseSchemaChangedError(error) ||
        databaseUnavailableReason(error)
      ) {
        throw error;
      }
      throw new ProjectDeletionError("project_delete_failed");
    }
  }

  private findProject(projectId: string): ProjectRow | undefined {
    return this.db.prepare("SELECT id, name FROM projects WHERE id = ?").get(projectId) as ProjectRow | undefined;
  }
}
