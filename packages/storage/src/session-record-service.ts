import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { nowIso } from "@work-intelligence/shared";
import type {
  ChangedFileChange,
  LinkSessionsInput,
  LinkSessionsResult,
  OutstandingItemEventSource,
  OutstandingItemSyncSummary,
  KnowledgeRecord,
  PolicyDecision,
  ProjectRecord,
  SessionDetail,
  SessionDiagramRecord,
  SessionLinkRecord,
  SessionLinkRelation,
  SetEvidenceVoidInput,
  SetEvidenceVoidResult,
  SetSessionVoidInput,
  SetSessionVoidResult,
  UpdateSessionMetadataInput,
  UpdateSessionMetadataResult,
  UpdateSessionSummaryInput,
  UpdateSessionSummaryResult,
  UpdateSessionTitleInput,
  UpdateSessionTitleResult,
  UpdateSessionWorkSummaryInput,
  UpdateSessionWorkSummaryResult,
  UpdateSessionVerificationResult,
  VerificationSummary,
  VerificationUpdateSource,
  VoidTargetType,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { deleteBaselineFingerprint } from "./baseline-reattribution.js";
import { deleteSegmentBase } from "./segment-base.js";
import { isChangedFilesMetadataConfirmed } from "./changed-files-confirmation.js";
import {
  normalizeChangedFileChanges,
  changedFilePathsFromChanges,
  mergeChangedFileChanges,
  normalizeChangedFiles,
  mergeChangedFiles,
  normalizeVerification,
  parseJson,
  parseWorkSummarySections,
  normalizeWorkSummaryPatch,
  normalizeWorkSummaryDecisions,
  completeWorkSummary,
  mergeWorkSummary,
  sameVerification,
  requireVoidReason,
  toSession,
  toEvent,
  toSnapshot,
  toEvidence,
  toVoidAudit,
  toVerificationUpdate,
  toKnowledge,
  normalizeCommitSha,
  changedFileIdentity,
  getChangedFileChangesFollowUp,
} from "./session-record-codecs.js";
import type {
  EvidenceRow,
  EventRow,
  KnowledgeRow,
  SnapshotRow,
  VerificationUpdateRow,
  VoidAuditRow,
} from "./session-record-codecs.js";
import { createProjectPathResolver } from "@work-intelligence/project-policy";
import { segmentLengthWarnings, startedAfterCompletedWarning } from "./work-timestamps.js";
import { runImmediateTransaction as runImmediateSqlTransaction } from "./sqlite-transaction.js";
import type { SessionRow } from "./session-repository.js";
import { combineRedactionSummaries, redactText, redactValue } from "./secret-redaction.js";
import { redactChangedFilesProvenance, redactStored } from "./stored-json-shapes.js";
import { NEXT_RECEIPT_REVISION_SQL } from "./session-receipt.js";
import {
  replaceSessionDecisions,
  toDecision as toSessionDecision,
  type SessionDecisionDraft,
  type SessionDecisionRow as SessionDecisionDbRow,
} from "./session-decision-service.js";
import { findTransientNextSteps } from "./transient-next-steps.js";
import type { KnowledgeFeedbackResult } from "./knowledge-service.js";

function keepChangesForFiles(changes: ChangedFileChange[], files: string[]): ChangedFileChange[] {
  const listed = new Set(files.map(changedFileIdentity));
  return changes.filter((change) => listed.has(changedFileIdentity(change.path)));
}

export interface SessionRecordDependencies {
  checkProjectById(projectId: string): PolicyDecision;
  getSessionById(sessionId: string): WorkSessionRecord | undefined;
  getProjectById(projectId: string): ProjectRecord | undefined;
  withKnowledgeTrustMany(knowledge: KnowledgeRecord[]): KnowledgeRecord[];
  applyKnowledgeFeedback(
    projectId: string,
    sessionId: string,
    completedAt: string,
    input: Pick<UpdateSessionMetadataInput, "appliedKnowledgeIds" | "contradictedKnowledgeIds">,
  ): KnowledgeFeedbackResult;
  listDiagrams(sessionId: string): SessionDiagramRecord[];
  syncOutstandingItems(
    sessionId: string,
    projectId: string,
    nextSteps: readonly string[],
    source: Exclude<OutstandingItemEventSource, "migration">,
    actorSessionId: string,
    updatedAt: string,
  ): OutstandingItemSyncSummary;
}

export const WORK_SUMMARY_UPDATE_REPLAY_RETENTION_DAYS = 7;

export class SessionRecordService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: SessionRecordDependencies,
  ) {}

  public updateSessionVerification(
    sessionId: string,
    verification: VerificationSummary,
    source: VerificationUpdateSource = "agent",
  ): UpdateSessionVerificationResult {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId) as SessionRow | undefined;
    if (!row) {
      return { outcome: "not_found", sessionId };
    }

    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision?.allowed || !decision.project) {
      return {
        outcome: "skipped",
        sessionId,
        projectStatus: decision?.projectStatus ?? "unregistered",
        reason: decision?.reason ?? "Project recording is not enabled.",
      };
    }

    const project = decision.project;
    const previousInput = parseJson<VerificationSummary | undefined>(row.verification_json, undefined);
    const previousResult = previousInput ? redactStored("sessions", "verification_json", previousInput) : undefined;
    const nextResult = redactStored("sessions", "verification_json", normalizeVerification(verification));
    const previous = previousResult?.value;
    const next = nextResult.value;
    const redactions = combineRedactionSummaries(
      previousResult?.redactions ?? { total: 0, byKind: {} },
      nextResult.redactions,
    );
    const unchanged = sameVerification(previousInput, next);
    if (!unchanged) {
      const updatedAt = nowIso();
      runImmediateSqlTransaction(this.db, () => {
        this.db
          .prepare("UPDATE sessions SET verification_json = ?, redaction_count = redaction_count + ? WHERE id = ?")
          .run(JSON.stringify(next), redactions.total, sessionId);
        this.touchSession(sessionId, updatedAt, { content: true });
        this.insertVerificationUpdate(sessionId, source, previous, next, updatedAt);
        this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(updatedAt, project.id);
      });
    }

    const session = this.dependencies.getSessionById(sessionId);
    if (!session) {
      throw new Error("Session verification was updated but could not be loaded.");
    }
    return { outcome: "updated", session, previous, ...(unchanged ? { unchanged } : {}), redactions };
  }

  public linkSessions(input: LinkSessionsInput, source: VerificationUpdateSource = "agent"): LinkSessionsResult {
    const row = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(input.sessionId) as
      { project_id: string } | undefined;
    if (!row) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }
    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision.allowed || !decision.project) {
      return {
        outcome: "skipped",
        sessionId: input.sessionId,
        projectStatus: decision.projectStatus,
        reason: decision.reason ?? "Project recording is not enabled.",
      };
    }
    const problem = this.linkProblem(input.sessionId, input.relatedSessionId);
    if (problem) {
      return { outcome: "invalid_link", sessionId: input.sessionId, reason: problem };
    }
    return runImmediateSqlTransaction(this.db, () => {
      const existing = this.db
        .prepare(
          `SELECT session_id, related_session_id, relation FROM session_links
           WHERE (session_id = ? AND related_session_id = ?) OR (session_id = ? AND related_session_id = ?)`,
        )
        .get(input.sessionId, input.relatedSessionId, input.relatedSessionId, input.sessionId) as
        { session_id: string; related_session_id: string; relation: SessionLinkRelation } | undefined;
      const same =
        existing?.session_id === input.sessionId &&
        existing.related_session_id === input.relatedSessionId &&
        existing.relation === input.relation;
      const duplicate = input.linked ? same : !existing;
      if (!duplicate) {
        this.db
          .prepare(
            `DELETE FROM session_links
             WHERE (session_id = ? AND related_session_id = ?) OR (session_id = ? AND related_session_id = ?)`,
          )
          .run(input.sessionId, input.relatedSessionId, input.relatedSessionId, input.sessionId);
        const changedAt = nowIso();
        if (input.linked) {
          this.writeSessionLink(input.sessionId, input.relatedSessionId, input.relation, source, changedAt);
        }
        this.touchSession(input.sessionId, changedAt, { content: false });
        this.touchSession(input.relatedSessionId, changedAt, { content: false });
      }
      return {
        outcome: "session_link_updated",
        duplicate,
        sessionId: input.sessionId,
        links: this.getSessionLinks(input.sessionId),
      };
    });
  }

  public linkProblem(sessionId: string, relatedSessionId: string): string | undefined {
    if (sessionId === relatedSessionId) {
      return "A Session cannot be linked to itself.";
    }
    const related = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(relatedSessionId) as
      { project_id: string } | undefined;
    if (!related) {
      return "The related Session does not exist.";
    }
    if (!this.dependencies.checkProjectById(related.project_id).allowed) {
      return "The related Session belongs to a project that is not tracked.";
    }
    return undefined;
  }

  public writeSessionLink(
    sessionId: string,
    relatedSessionId: string,
    relation: SessionLinkRelation,
    source: VerificationUpdateSource,
    createdAt: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, related_session_id) DO UPDATE SET relation = excluded.relation, source = excluded.source`,
      )
      .run(randomUUID(), sessionId, relatedSessionId, relation, source, createdAt);
  }

  public getSessionLinks(sessionId: string): SessionLinkRecord[] {
    const rows = this.db
      .prepare(
        `SELECT l.session_id, l.relation, s.id AS other_id, s.title, s.completed_at, s.voided_at, p.name AS project_name
         FROM session_links l
         JOIN sessions s ON s.id = CASE WHEN l.session_id = ? THEN l.related_session_id ELSE l.session_id END
         JOIN projects p ON p.id = s.project_id
         WHERE (l.session_id = ? OR l.related_session_id = ?) AND p.status = 'tracked'
         ORDER BY s.completed_at ASC, s.id ASC`,
      )
      .all(sessionId, sessionId, sessionId) as Array<{
      session_id: string;
      relation: SessionLinkRelation;
      other_id: string;
      title: string;
      completed_at: string;
      voided_at: string | null;
      project_name: string | null;
    }>;
    return rows.map((row) => ({
      sessionId: row.other_id,
      title: row.title,
      ...(row.project_name ? { projectName: row.project_name } : {}),
      completedAt: row.completed_at,
      relation: row.relation === "related" ? "related" : row.session_id === sessionId ? "continues" : "continued_by",
      ...(row.voided_at ? { voided: true } : {}),
    }));
  }

  public touchSession(sessionId: string, at: string, options: { content: boolean }): void {
    this.db
      .prepare(
        options.content
          ? "UPDATE sessions SET updated_at = ?, content_updated_at = ? WHERE id = ?"
          : "UPDATE sessions SET content_updated_at = COALESCE(content_updated_at, updated_at), updated_at = ? WHERE id = ?",
      )
      .run(...(options.content ? [at, at, sessionId] : [at, sessionId]));
  }

  public hasConfirmedChangedFilesForSession(sessionId: string): boolean {
    const row = this.db
      .prepare("SELECT changed_files_json, changed_files_confirmed FROM sessions WHERE id = ?")
      .get(sessionId) as { changed_files_json: string | null; changed_files_confirmed?: number } | undefined;
    return row ? isChangedFilesMetadataConfirmed(row.changed_files_json, row.changed_files_confirmed) : false;
  }

  public insertVerificationUpdate(
    sessionId: string,
    source: VerificationUpdateSource,
    previous: VerificationSummary | undefined,
    resulting: VerificationSummary,
    createdAt: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO session_verification_updates (id, session_id, source, previous_json, resulting_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        sessionId,
        source,
        previous ? JSON.stringify(previous) : null,
        JSON.stringify(resulting),
        createdAt,
      );
  }

  public updateSessionMetadata(input: UpdateSessionMetadataInput): UpdateSessionMetadataResult {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(input.sessionId) as SessionRow | undefined;
    if (!row) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }

    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision?.allowed || !decision.project) {
      return {
        outcome: "skipped",
        sessionId: input.sessionId,
        projectStatus: decision?.projectStatus ?? "unregistered",
        reason: decision?.reason ?? "Project recording is not enabled.",
      };
    }

    const project = decision.project;
    const current = toSession(row);
    const pathResolver = createProjectPathResolver(project.rootPath);
    const incomingChangedFileChanges = normalizeChangedFileChanges(
      project.rootPath,
      input.changedFileChanges,
      pathResolver,
    );
    const sanitizedProvenance = redactChangedFilesProvenance(input.changedFilesProvenance);
    const leavesChangedFiles =
      input.changedFiles === undefined &&
      input.changedFilesProvenance === undefined &&
      input.changedFileChanges === undefined;
    const changedFilesMode = input.changedFiles === undefined ? "merge" : input.changedFilesMode;
    const incomingChangedFiles = [
      ...(input.changedFiles ?? []),
      ...changedFilePathsFromChanges(incomingChangedFileChanges),
    ];
    const normalizedChangedFiles = leavesChangedFiles
      ? { files: current.changedFiles, provenance: current.changedFilesProvenance }
      : changedFilesMode === "merge"
        ? mergeChangedFiles(project.rootPath, current, incomingChangedFiles, sanitizedProvenance.value, pathResolver)
        : normalizeChangedFiles(project.rootPath, incomingChangedFiles, sanitizedProvenance.value, pathResolver);
    const changedFileChanges = leavesChangedFiles
      ? current.changedFileChanges
      : changedFilesMode === "merge"
        ? mergeChangedFileChanges(project.rootPath, current, incomingChangedFileChanges, pathResolver)
        : input.changedFileChanges === undefined
          ? keepChangesForFiles(current.changedFileChanges, normalizedChangedFiles.files)
          : incomingChangedFileChanges;
    const changedFilesConfirmed = leavesChangedFiles
      ? row.changed_files_confirmed === 1
      : normalizedChangedFiles.files.length > 0 ||
        changedFilesMode !== "merge" ||
        (input.changedFileChanges?.length ?? 0) > 0 ||
        isChangedFilesMetadataConfirmed(row.changed_files_json, row.changed_files_confirmed);
    const updatedAt = nowIso();
    const previousVerificationResult = current.verification
      ? redactStored("sessions", "verification_json", current.verification)
      : undefined;
    const nextVerificationResult = input.verification
      ? redactStored("sessions", "verification_json", normalizeVerification(input.verification))
      : undefined;
    const nextVerification = nextVerificationResult?.value ?? previousVerificationResult?.value;
    const timestampWarnings: string[] = [];
    let nextCompletedAt = current.completedAt;
    const requestedCompletedAt = input.completedAtNow ? updatedAt : input.completedAt;
    const completedAtFromServerClock = input.completedAtNow === true;
    if (requestedCompletedAt && requestedCompletedAt !== current.completedAt) {
      const effectiveStartedAt = input.startedAt ?? current.startedAt;
      if (effectiveStartedAt && effectiveStartedAt > requestedCompletedAt) {
        timestampWarnings.push(
          `completedAt ${requestedCompletedAt} is before startedAt ${effectiveStartedAt} and was not applied.`,
        );
      } else {
        nextCompletedAt = requestedCompletedAt;
      }
    }
    let nextStartedAt: string | undefined;
    if (input.startedAt !== undefined) {
      if (input.startedAt <= nextCompletedAt) {
        nextStartedAt = input.startedAt;
      } else {
        timestampWarnings.push(startedAfterCompletedWarning(input.startedAt, nextCompletedAt));
      }
    }
    timestampWarnings.push(...segmentLengthWarnings(nextStartedAt ?? current.startedAt, nextCompletedAt));
    // Normalizing and merging change the document, so what is stored is masked as well; an untouched list is not.
    const storedProvenance = leavesChangedFiles
      ? { value: normalizedChangedFiles.provenance, redactions: { total: 0, byKind: {} } }
      : redactChangedFilesProvenance(normalizedChangedFiles.provenance);
    const redactions = combineRedactionSummaries(
      sanitizedProvenance.redactions,
      storedProvenance.redactions,
      previousVerificationResult?.redactions ?? { total: 0, byKind: {} },
      nextVerificationResult?.redactions ?? { total: 0, byKind: {} },
    );
    const knowledgeFeedback = runImmediateSqlTransaction(this.db, () => {
      if (nextVerification && !sameVerification(current.verification, nextVerification)) {
        this.insertVerificationUpdate(
          input.sessionId,
          "agent",
          previousVerificationResult?.value,
          nextVerification,
          updatedAt,
        );
      }
      this.db
        .prepare(
          `UPDATE sessions
           SET changed_files_json = @changedFiles,
               changed_files_confirmed = @changedFilesConfirmed,
               changed_files_provenance_json = @changedFilesProvenance,
               changed_file_changes_json = @changedFileChanges,
               verification_json = @verification,
               commit_sha = @commitSha,
               git_branch = @gitBranch,
               redaction_count = redaction_count + @redactionCount
           WHERE id = @id`,
        )
        .run({
          id: input.sessionId,
          changedFiles: JSON.stringify(normalizedChangedFiles.files),
          changedFilesConfirmed: changedFilesConfirmed ? 1 : 0,
          changedFilesProvenance: JSON.stringify(storedProvenance.value),
          changedFileChanges: JSON.stringify(changedFileChanges),
          verification: nextVerification ? JSON.stringify(nextVerification) : null,
          commitSha: normalizeCommitSha(input.git?.commitSha) ?? current.commitSha ?? null,
          gitBranch: input.git?.branch ?? current.gitBranch ?? null,
          redactionCount: redactions.total,
        });
      if (current.verification?.status === "in_progress" && nextVerification?.status !== "in_progress") {
        deleteBaselineFingerprint(this.db, input.sessionId);
        deleteSegmentBase(this.db, input.sessionId);
        this.db
          .prepare(`UPDATE sessions SET receipt_revision = ${NEXT_RECEIPT_REVISION_SQL} WHERE id = ?`)
          .run(input.sessionId);
      }
      if (nextCompletedAt !== current.completedAt) {
        this.db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(nextCompletedAt, input.sessionId);
        this.db
          .prepare(
            `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at)
             VALUES (?, ?, 'note', ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            input.sessionId,
            completedAtFromServerClock
              ? `完成時間由 ${current.completedAt} 更新為 ${nextCompletedAt}（伺服器時間，工作延續）。`
              : `完成時間由 ${current.completedAt} 更正為 ${nextCompletedAt}。`,
            JSON.stringify({
              field: "completedAt",
              previous: current.completedAt,
              next: nextCompletedAt,
              ...(completedAtFromServerClock ? { source: "server_clock" } : {}),
            }),
            updatedAt,
          );
      }
      if (nextStartedAt !== undefined && nextStartedAt !== current.startedAt) {
        this.db.prepare("UPDATE sessions SET started_at = ? WHERE id = ?").run(nextStartedAt, input.sessionId);
        this.db
          .prepare(
            `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at)
             VALUES (?, ?, 'note', ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            input.sessionId,
            current.startedAt
              ? `開始時間由 ${current.startedAt} 更正為 ${nextStartedAt}。`
              : `補上開始時間 ${nextStartedAt}。`,
            JSON.stringify({ field: "startedAt", previous: current.startedAt ?? null, next: nextStartedAt }),
            updatedAt,
          );
      }
      const feedback = this.dependencies.applyKnowledgeFeedback(project.id, input.sessionId, nextCompletedAt, input);
      const contentChanged =
        JSON.stringify(normalizedChangedFiles.files) !== JSON.stringify(current.changedFiles) ||
        JSON.stringify(changedFileChanges) !== JSON.stringify(current.changedFileChanges) ||
        (nextVerification !== undefined && !sameVerification(current.verification, nextVerification)) ||
        nextCompletedAt !== current.completedAt ||
        (nextStartedAt !== undefined && nextStartedAt !== current.startedAt) ||
        (normalizeCommitSha(input.git?.commitSha) ?? current.commitSha ?? null) !== (current.commitSha ?? null) ||
        (input.git?.branch ?? current.gitBranch ?? null) !== (current.gitBranch ?? null);
      this.touchSession(input.sessionId, updatedAt, { content: contentChanged });
      this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(updatedAt, project.id);
      return feedback;
    });

    const session = this.dependencies.getSessionById(input.sessionId);
    if (!session) {
      throw new Error("Session metadata was updated but could not be loaded.");
    }
    const changedFileChangesFollowUp = leavesChangedFiles ? undefined : getChangedFileChangesFollowUp(session);
    return {
      outcome: "updated",
      session,
      redactions,
      ...(timestampWarnings.length > 0 ? { timestampWarnings } : {}),
      ...(changedFileChangesFollowUp ? { changedFileChangesFollowUp } : {}),
      ...(knowledgeFeedback.warnings.length > 0 ? { knowledgeWarnings: knowledgeFeedback.warnings } : {}),
      ...(knowledgeFeedback.counts ? { knowledgeFeedback: knowledgeFeedback.counts } : {}),
    };
  }

  public updateSessionSummary(input: UpdateSessionSummaryInput): UpdateSessionSummaryResult {
    const row = this.db
      .prepare(
        `SELECT s.*, p.name AS project_name
         FROM sessions s
         JOIN projects p ON p.id = s.project_id
         WHERE s.id = ?`,
      )
      .get(input.sessionId) as SessionRow | undefined;
    if (!row) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }

    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision?.allowed || !decision.project) {
      return {
        outcome: "skipped",
        sessionId: input.sessionId,
        projectStatus: decision?.projectStatus ?? "unregistered",
        reason: decision?.reason ?? "Project recording is not enabled.",
      };
    }

    const project = decision.project;
    const mode = input.mode ?? "replace";
    const sanitizedInput = redactText(input.summary.trim());
    const summary = sanitizedInput.value;
    if (!summary) {
      throw new Error("Session summary must not be empty.");
    }

    return runImmediateSqlTransaction(this.db, () => {
      const existingUpdate = this.db
        .prepare(
          "SELECT session_id, idempotency_key, mode, summary, previous_summary, resulting_summary FROM session_summary_updates WHERE idempotency_key = ?",
        )
        .get(input.idempotencyKey) as
        | {
            session_id: string;
            idempotency_key: string;
            mode: "replace" | "append";
            summary: string;
            previous_summary: string;
            resulting_summary: string;
          }
        | undefined;
      if (existingUpdate) {
        if (
          existingUpdate.session_id !== input.sessionId ||
          existingUpdate.mode !== mode ||
          existingUpdate.summary !== summary
        ) {
          return {
            outcome: "summary_update_idempotency_conflict",
            sessionId: input.sessionId,
            idempotencyKey: input.idempotencyKey,
            reason: "這個摘要更新 idempotencyKey 已經用於不同的 Session、模式或內容；請使用新的 idempotencyKey。",
          };
        }

        const session = this.dependencies.getSessionById(input.sessionId);
        if (!session) {
          return { outcome: "not_found", sessionId: input.sessionId };
        }
        return {
          outcome: "summary_updated",
          duplicate: true,
          session,
          idempotencyKey: input.idempotencyKey,
          mode,
          previousSummary: existingUpdate.previous_summary,
          appliedSummary: existingUpdate.resulting_summary,
          redactions: sanitizedInput.redactions,
        };
      }

      const currentRow = this.db.prepare("SELECT summary FROM sessions WHERE id = ?").get(input.sessionId) as
        { summary?: string } | undefined;
      if (!currentRow) {
        return { outcome: "not_found", sessionId: input.sessionId };
      }
      const previousInput = redactText(currentRow.summary ?? "");
      const previousSummary = previousInput.value;
      // Appending puts two masked texts together, and one secret can span them.
      const applied = redactText(mode === "append" ? `${previousSummary.trim()}\n\n${summary}` : summary);
      const appliedSummary = applied.value;
      const redactions = combineRedactionSummaries(
        sanitizedInput.redactions,
        previousInput.redactions,
        applied.redactions,
      );
      const createdAt = nowIso();
      this.db
        .prepare("UPDATE sessions SET summary = ?, redaction_count = redaction_count + ? WHERE id = ?")
        .run(appliedSummary, redactions.total, input.sessionId);
      this.touchSession(input.sessionId, createdAt, { content: true });
      this.db
        .prepare(
          `INSERT INTO session_summary_updates (
             id, session_id, idempotency_key, mode, summary, previous_summary, resulting_summary, created_at
           ) VALUES (@id, @sessionId, @idempotencyKey, @mode, @summary, @previousSummary, @resultingSummary, @createdAt)`,
        )
        .run({
          id: randomUUID(),
          sessionId: input.sessionId,
          idempotencyKey: input.idempotencyKey,
          mode,
          summary,
          previousSummary,
          resultingSummary: appliedSummary,
          createdAt,
        });
      this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(createdAt, project.id);

      const session = this.dependencies.getSessionById(input.sessionId);
      if (!session) {
        throw new Error("Session summary was updated but could not be loaded.");
      }
      return {
        outcome: "summary_updated",
        duplicate: false,
        session,
        idempotencyKey: input.idempotencyKey,
        mode,
        previousSummary,
        appliedSummary,
        redactions,
      };
    });
  }

  public updateSessionTitle(input: UpdateSessionTitleInput): UpdateSessionTitleResult {
    const row = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(input.sessionId) as
      { project_id: string } | undefined;
    if (!row) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }

    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision?.allowed || !decision.project) {
      return {
        outcome: "skipped",
        sessionId: input.sessionId,
        projectStatus: decision?.projectStatus ?? "unregistered",
        reason: decision?.reason ?? "Project recording is not enabled.",
      };
    }

    const project = decision.project;
    const sanitized = redactText(input.title.trim());
    const title = sanitized.value;
    if (!title) {
      throw new Error("Session title must not be empty.");
    }

    return runImmediateSqlTransaction(this.db, () => {
      const current = this.db.prepare("SELECT title, voided_at FROM sessions WHERE id = ?").get(input.sessionId) as
        { title: string; voided_at: string | null } | undefined;
      if (!current) {
        return { outcome: "not_found", sessionId: input.sessionId };
      }
      if (current.voided_at) {
        return {
          outcome: "skipped",
          sessionId: input.sessionId,
          projectStatus: project.status,
          reason: "已作廢的 Session 不可修改標題；請先還原。",
        };
      }

      const duplicate = current.title === title;
      let redactions = sanitized.redactions;
      if (!duplicate) {
        const updatedAt = nowIso();
        // The event holds both titles, and one secret can span them.
        const eventSummary = redactText(`標題由「${current.title}」改為「${title}」。`);
        const eventDetails = redactStored("work_events", "details_json", {
          field: "title",
          previous: current.title,
          next: title,
        });
        redactions = combineRedactionSummaries(redactions, eventSummary.redactions, eventDetails.redactions);
        this.db
          .prepare("UPDATE sessions SET title = ?, redaction_count = redaction_count + ? WHERE id = ?")
          .run(title, redactions.total, input.sessionId);
        this.db
          .prepare(
            `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at)
             VALUES (?, ?, 'note', ?, ?, ?)`,
          )
          .run(randomUUID(), input.sessionId, eventSummary.value, JSON.stringify(eventDetails.value), updatedAt);
        this.touchSession(input.sessionId, updatedAt, { content: true });
        this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(updatedAt, project.id);
      }

      const session = this.dependencies.getSessionById(input.sessionId);
      if (!session) {
        throw new Error("Session title was updated but the Session could not be loaded.");
      }
      return {
        outcome: "title_updated",
        duplicate,
        session,
        previousTitle: current.title,
        redactions,
      };
    });
  }

  public updateSessionWorkSummary(
    input: UpdateSessionWorkSummaryInput,
    source: Exclude<OutstandingItemEventSource, "migration"> = "web",
  ): UpdateSessionWorkSummaryResult {
    const row = this.db
      .prepare(
        `SELECT s.*, p.name AS project_name
         FROM sessions s
         JOIN projects p ON p.id = s.project_id
         WHERE s.id = ?`,
      )
      .get(input.sessionId) as SessionRow | undefined;
    if (!row) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }

    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision?.allowed || !decision.project) {
      return {
        outcome: "skipped",
        sessionId: input.sessionId,
        projectStatus: decision?.projectStatus ?? "unregistered",
        reason: decision?.reason ?? "Project recording is not enabled.",
      };
    }

    const mode = input.mode ?? "replace";
    const decisionInputs = Array.isArray(input.workSummary.decisions)
      ? normalizeWorkSummaryDecisions(input.workSummary.decisions)
      : undefined;
    const normalizedPatchResult = redactValue(normalizeWorkSummaryPatch(input.workSummary));
    const normalizedPatch = normalizedPatchResult.value;
    if (Object.keys(normalizedPatch).length === 0) {
      throw new Error("At least one workSummary section is required.");
    }
    const replacement = mode === "replace" ? completeWorkSummary(normalizedPatch) : undefined;
    if (mode === "replace" && !replacement) {
      throw new Error("replace mode requires all five workSummary sections.");
    }
    const normalizedRequest = {
      ...normalizedPatch,
      ...(decisionInputs
        ? {
            decisions: decisionInputs.map((decision, position) => ({
              text: normalizedPatch.decisions?.[position] ?? decision.text,
              origin: decision.origin,
            })),
          }
        : {}),
    };
    const requestJson = JSON.stringify(normalizedRequest);
    const project = decision.project;

    const result = runImmediateSqlTransaction(this.db, (): UpdateSessionWorkSummaryResult => {
      const currentSession = this.db.prepare("SELECT voided_at FROM sessions WHERE id = ?").get(input.sessionId) as
        { voided_at: string | null } | undefined;
      if (!currentSession) {
        return { outcome: "not_found", sessionId: input.sessionId };
      }
      if (currentSession.voided_at) {
        return {
          outcome: "skipped",
          sessionId: input.sessionId,
          projectStatus: project.status,
          reason: "已作廢的 Session 不可更新 workSummary。",
        };
      }

      const existingUpdate = this.db
        .prepare(
          `SELECT session_id, idempotency_key, mode, work_summary_json, previous_work_summary_json, resulting_work_summary_json
           FROM session_work_summary_updates
           WHERE idempotency_key = ?`,
        )
        .get(input.idempotencyKey) as
        | {
            session_id: string;
            idempotency_key: string;
            mode: "replace" | "patch";
            work_summary_json: string;
            previous_work_summary_json: string;
            resulting_work_summary_json: string;
          }
        | undefined;
      if (existingUpdate) {
        if (
          existingUpdate.session_id !== input.sessionId ||
          existingUpdate.mode !== mode ||
          existingUpdate.work_summary_json !== requestJson
        ) {
          return {
            outcome: "work_summary_update_idempotency_conflict",
            sessionId: input.sessionId,
            idempotencyKey: input.idempotencyKey,
            reason:
              "這個 workSummary 更新 idempotencyKey 已經用於不同的 Session、模式或內容；請使用新的 idempotencyKey。",
          };
        }

        const session = this.dependencies.getSessionById(input.sessionId);
        // Old rows have their stored response pruned; replay from the Session's current work summary instead.
        const appliedWorkSummary =
          parseWorkSummarySections(existingUpdate.resulting_work_summary_json) ?? session?.workSummary;
        if (!session || !appliedWorkSummary) {
          return { outcome: "not_found", sessionId: input.sessionId };
        }
        const previousWorkSummary = parseWorkSummarySections(existingUpdate.previous_work_summary_json);
        return {
          outcome: "work_summary_updated",
          duplicate: true,
          session,
          idempotencyKey: input.idempotencyKey,
          mode,
          ...(previousWorkSummary ? { previousWorkSummary } : {}),
          appliedWorkSummary,
          redactions: normalizedPatchResult.redactions,
        };
      }

      const currentRow = this.db.prepare("SELECT work_summary_json FROM sessions WHERE id = ?").get(input.sessionId) as
        | {
            work_summary_json?: string | null;
          }
        | undefined;
      if (!currentRow) {
        return { outcome: "not_found", sessionId: input.sessionId };
      }
      const previousWorkSummaryResult = parseWorkSummarySections(currentRow.work_summary_json ?? null);
      const sanitizedPrevious = previousWorkSummaryResult ? redactValue(previousWorkSummaryResult) : undefined;
      const previousWorkSummary = sanitizedPrevious?.value;
      // The merged work summary is one stored field: masked as one document, as export reads it.
      const appliedResult = redactValue(replacement ?? mergeWorkSummary(previousWorkSummary, normalizedPatch));
      const appliedWorkSummary = appliedResult.value;
      const redactions = combineRedactionSummaries(
        normalizedPatchResult.redactions,
        sanitizedPrevious?.redactions ?? { total: 0, byKind: {} },
        appliedResult.redactions,
      );
      const createdAt = nowIso();
      this.db
        .prepare("UPDATE sessions SET work_summary_json = ?, redaction_count = redaction_count + ? WHERE id = ?")
        .run(JSON.stringify(appliedWorkSummary), redactions.total, input.sessionId);
      if (decisionInputs) {
        const persistedDecisions: SessionDecisionDraft[] = decisionInputs.map((decision, position) => ({
          ...decision,
          text: normalizedPatch.decisions?.[position] ?? decision.text,
        }));
        replaceSessionDecisions(this.db, input.sessionId, project.id, persistedDecisions);
      }
      const outstandingSummary = this.dependencies.syncOutstandingItems(
        input.sessionId,
        project.id,
        appliedWorkSummary.nextSteps,
        source,
        input.sessionId,
        createdAt,
      );
      this.touchSession(input.sessionId, createdAt, { content: true });
      this.db
        .prepare(
          `INSERT INTO session_work_summary_updates (
             id, session_id, idempotency_key, mode, work_summary_json, previous_work_summary_json, resulting_work_summary_json, created_at
           ) VALUES (@id, @sessionId, @idempotencyKey, @mode, @workSummary, @previousWorkSummary, @resultingWorkSummary, @createdAt)`,
        )
        .run({
          id: randomUUID(),
          sessionId: input.sessionId,
          idempotencyKey: input.idempotencyKey,
          mode,
          workSummary: requestJson,
          previousWorkSummary: JSON.stringify(previousWorkSummary ?? {}),
          resultingWorkSummary: JSON.stringify(appliedWorkSummary),
          createdAt,
        });
      this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(createdAt, project.id);

      const session = this.dependencies.getSessionById(input.sessionId);
      if (!session) {
        throw new Error("Session workSummary was updated but could not be loaded.");
      }
      return {
        outcome: "work_summary_updated",
        duplicate: false,
        session,
        idempotencyKey: input.idempotencyKey,
        mode,
        ...(previousWorkSummary ? { previousWorkSummary } : {}),
        appliedWorkSummary,
        redactions,
        ...(outstandingSummary.reworded + outstandingSummary.created + outstandingSummary.closed > 0
          ? { outstandingItems: outstandingSummary }
          : {}),
      };
    });
    if (result.outcome === "work_summary_updated" && !result.duplicate && normalizedPatch.nextSteps) {
      const nextStepsWarnings = findTransientNextSteps(result.appliedWorkSummary.nextSteps);
      if (nextStepsWarnings) result.nextStepsWarnings = nextStepsWarnings;
    }
    return result;
  }

  public pruneWorkSummaryUpdateHistory(
    now = new Date(),
    retentionDays = WORK_SUMMARY_UPDATE_REPLAY_RETENTION_DAYS,
  ): number {
    const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const result = runImmediateSqlTransaction(this.db, () =>
      this.db
        .prepare(
          `UPDATE session_work_summary_updates
           SET previous_work_summary_json = '{}', resulting_work_summary_json = '{}'
           WHERE created_at < ?
             AND (previous_work_summary_json != '{}' OR resulting_work_summary_json != '{}')`,
        )
        .run(cutoff),
    );
    return Number(result.changes);
  }

  public getSessionDetail(sessionId: string): SessionDetail | undefined {
    const row = this.db
      .prepare(
        `SELECT s.*, p.name AS project_name
         FROM sessions s
         JOIN projects p ON p.id = s.project_id
         WHERE s.id = ?`,
      )
      .get(sessionId) as SessionRow | undefined;
    if (!row) {
      return undefined;
    }

    const project = this.dependencies.getProjectById(row.project_id);
    if (!project || project.status !== "tracked") {
      return undefined;
    }

    const events = this.db
      .prepare("SELECT * FROM work_events WHERE session_id = ? ORDER BY occurred_at ASC")
      .all(sessionId) as EventRow[];
    const snapshots = this.db
      .prepare("SELECT * FROM raw_snapshots WHERE session_id = ? ORDER BY captured_at ASC")
      .all(sessionId) as SnapshotRow[];
    const evidence = this.db
      .prepare("SELECT * FROM evidence WHERE session_id = ? ORDER BY captured_at ASC, rowid ASC")
      .all(sessionId) as EvidenceRow[];
    const knowledge = this.db
      .prepare(
        `SELECT k.*, p.name AS project_name
         FROM knowledge k
         JOIN projects p ON p.id = k.project_id
         WHERE k.session_id = ?
         ORDER BY k.updated_at DESC, k.id ASC`,
      )
      .all(sessionId) as KnowledgeRow[];
    const decisions = this.db
      .prepare("SELECT * FROM session_decisions WHERE session_id = ? ORDER BY position ASC, id ASC")
      .all(sessionId) as SessionDecisionDbRow[];

    return {
      session: toSession(row),
      project,
      events: events.map(toEvent),
      rawSnapshots: snapshots.map(toSnapshot),
      evidence: evidence.map(toEvidence),
      knowledge: this.dependencies.withKnowledgeTrustMany(knowledge.map(toKnowledge)),
      decisions: decisions.map(toSessionDecision),
      links: this.getSessionLinks(sessionId),
      diagrams: this.dependencies.listDiagrams(sessionId),
      verificationHistory: (
        this.db
          .prepare(
            "SELECT * FROM session_verification_updates WHERE session_id = ? ORDER BY created_at DESC, rowid DESC",
          )
          .all(sessionId) as VerificationUpdateRow[]
      ).map(toVerificationUpdate),
      voidHistory: (
        this.db
          .prepare("SELECT * FROM void_audit WHERE session_id = ? ORDER BY occurred_at DESC, rowid DESC")
          .all(sessionId) as VoidAuditRow[]
      ).map(toVoidAudit),
    };
  }

  public setSessionVoid(input: SetSessionVoidInput): SetSessionVoidResult {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(input.sessionId) as SessionRow | undefined;
    if (!row) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }
    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision.allowed || !decision.project) {
      return {
        outcome: "skipped",
        sessionId: input.sessionId,
        projectStatus: decision.projectStatus,
        reason: decision.reason ?? "Project recording is not enabled.",
      };
    }
    const projectId = decision.project.id;
    const reasonResult = redactText(requireVoidReason(input.voided, input.reason) ?? "");
    const reason = reasonResult.value || undefined;
    return runImmediateSqlTransaction(this.db, () => {
      const current = this.db.prepare("SELECT voided_at FROM sessions WHERE id = ?").get(input.sessionId) as {
        voided_at: string | null;
      };
      const duplicate = Boolean(current.voided_at) === input.voided;
      if (!duplicate) {
        const occurredAt = nowIso();
        this.db
          .prepare(
            "UPDATE sessions SET voided_at = ?, void_reason = ?, redaction_count = redaction_count + ? WHERE id = ?",
          )
          .run(
            input.voided ? occurredAt : null,
            input.voided ? (reason ?? null) : null,
            reasonResult.redactions.total,
            input.sessionId,
          );
        this.insertVoidAudit("session", input.sessionId, input.sessionId, projectId, input.voided, reason, occurredAt);
        this.touchSession(input.sessionId, occurredAt, { content: true });
        this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(occurredAt, projectId);
      }
      const session = this.dependencies.getSessionById(input.sessionId);
      if (!session) {
        throw new Error("Session void state was updated but the Session could not be loaded.");
      }
      return { outcome: "session_void_updated", duplicate, session, redactions: reasonResult.redactions };
    });
  }

  public setEvidenceVoid(input: SetEvidenceVoidInput): SetEvidenceVoidResult {
    const row = this.db.prepare("SELECT * FROM evidence WHERE id = ?").get(input.evidenceId) as EvidenceRow | undefined;
    if (!row) {
      return { outcome: "not_found", evidenceId: input.evidenceId };
    }
    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision.allowed || !decision.project) {
      return {
        outcome: "skipped",
        evidenceId: input.evidenceId,
        projectStatus: decision.projectStatus,
        reason: decision.reason ?? "Project recording is not enabled.",
      };
    }
    const projectId = decision.project.id;
    const reasonResult = redactText(requireVoidReason(input.voided, input.reason) ?? "");
    const reason = reasonResult.value || undefined;
    return runImmediateSqlTransaction(this.db, () => {
      const current = this.db.prepare("SELECT * FROM evidence WHERE id = ?").get(input.evidenceId) as
        EvidenceRow | undefined;
      if (!current) {
        return { outcome: "not_found", evidenceId: input.evidenceId };
      }
      const duplicate = Boolean(current.voided_at) === input.voided;
      if (!duplicate) {
        const occurredAt = nowIso();
        this.db
          .prepare("UPDATE evidence SET voided_at = ?, void_reason = ?, state_changed_at = ? WHERE id = ?")
          .run(input.voided ? occurredAt : null, input.voided ? (reason ?? null) : null, occurredAt, input.evidenceId);
        this.db
          .prepare("UPDATE sessions SET redaction_count = redaction_count + ? WHERE id = ?")
          .run(reasonResult.redactions.total, row.session_id);
        this.insertVoidAudit("evidence", input.evidenceId, row.session_id, projectId, input.voided, reason, occurredAt);
        this.touchSession(row.session_id, occurredAt, { content: false });
        this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(occurredAt, projectId);
      }
      const updated = this.db.prepare("SELECT * FROM evidence WHERE id = ?").get(input.evidenceId) as EvidenceRow;
      return {
        outcome: "evidence_void_updated",
        duplicate,
        evidence: toEvidence(updated),
        redactions: reasonResult.redactions,
      };
    });
  }

  private insertVoidAudit(
    targetType: VoidTargetType,
    targetId: string,
    sessionId: string,
    projectId: string,
    voided: boolean,
    reason: string | undefined,
    occurredAt: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO void_audit (id, target_type, target_id, session_id, project_id, action, reason, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        targetType,
        targetId,
        sessionId,
        projectId,
        voided ? "voided" : "restored",
        reason ?? null,
        occurredAt,
      );
  }
}
