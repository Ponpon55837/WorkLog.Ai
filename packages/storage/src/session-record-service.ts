import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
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
  SessionLinkPageResult,
  Page,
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
import { readSessionLinks } from "./session-links.js";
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
import { redactStored } from "./stored-json-shapes.js";
import { NEXT_RECEIPT_REVISION_SQL } from "./session-receipt.js";
import {
  replaceSessionDecisions,
  toDecision as toSessionDecision,
  type SessionDecisionDraft,
  type SessionDecisionRow as SessionDecisionDbRow,
} from "./session-decision-service.js";
import { findTransientNextSteps } from "./transient-next-steps.js";
import type { KnowledgeFeedbackResult } from "./knowledge-service.js";
import { isLiveLink, LIVE_LINK_SQL } from "./query/validity.js";
import { throughIndex } from "./database-schema.js";
import { PROJECT_NAME_SQL } from "./query/single-candidate.js";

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
      // A removed link keeps its row, so an import cannot add it back; at most one direction of a pair is live.
      const rows = this.db
        .prepare(
          `SELECT id, session_id, related_session_id, relation, removed_at FROM session_links
           WHERE (session_id = ? AND related_session_id = ?) OR (session_id = ? AND related_session_id = ?)`,
        )
        .all(input.sessionId, input.relatedSessionId, input.relatedSessionId, input.sessionId) as Array<{
        id: string;
        session_id: string;
        related_session_id: string;
        relation: SessionLinkRelation;
        removed_at: string | null;
      }>;
      const live = rows.filter(isLiveLink);
      const forward = rows.find((row) => row.session_id === input.sessionId);
      const duplicate = input.linked
        ? live.length === 1 && live[0] === forward && forward?.relation === input.relation
        : live.length === 0;
      if (!duplicate) {
        const changedAt = nowIso();
        const remove = this.db.prepare(
          `UPDATE session_links SET removed_at = ?, changed_at = ? WHERE id = ? AND ${LIVE_LINK_SQL("session_links")}`,
        );
        for (const row of live) {
          if (!input.linked || row !== forward) remove.run(changedAt, changedAt, row.id);
        }
        if (input.linked && forward) {
          this.db
            .prepare(
              "UPDATE session_links SET relation = ?, source = ?, removed_at = NULL, changed_at = ? WHERE id = ?",
            )
            .run(input.relation, source, changedAt, forward.id);
        } else if (input.linked) {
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

  /** True when a person removed the link between the two Sessions (in either direction) and it was not linked again. */
  public linkRemovedByPerson(sessionId: string, relatedSessionId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN ${LIVE_LINK_SQL("l")} THEN 1 ELSE 0 END) AS live
         FROM session_links l
         WHERE (l.session_id = ? AND l.related_session_id = ?) OR (l.session_id = ? AND l.related_session_id = ?)`,
      )
      .get(sessionId, relatedSessionId, relatedSessionId, sessionId) as { total: number; live: number | null };
    return row.total > 0 && (row.live ?? 0) === 0;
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
         ON CONFLICT(session_id, related_session_id) DO UPDATE SET
           relation = excluded.relation, source = excluded.source,
           changed_at = CASE WHEN session_links.relation = excluded.relation AND session_links.source = excluded.source
                             THEN session_links.changed_at ELSE excluded.created_at END
         WHERE ${LIVE_LINK_SQL("session_links")}`,
      )
      .run(randomUUID(), sessionId, relatedSessionId, relation, source, createdAt);
  }

  /** The first page of the Session's links; `listSessionLinks` continues it. */
  public getSessionLinks(sessionId: string): Page<SessionLinkRecord> {
    const page = readSessionLinks(this.db, sessionId);
    if ("outcome" in page) throw new Error("A first page has no cursor to refuse.");
    return page;
  }

  public listSessionLinks(input: { sessionId: string; cursor?: string; limit?: number }): SessionLinkPageResult {
    const tracked = this.db
      .prepare(
        "SELECT 1 AS found FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.id = ? AND p.status = 'tracked'",
      )
      .get(input.sessionId);
    // Like the Session detail: a Session of a project that is not tracked is not found.
    if (!tracked) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }
    const page = readSessionLinks(this.db, input.sessionId, { cursor: input.cursor, limit: input.limit });
    return "outcome" in page ? page : { outcome: "session_links_page", sessionId: input.sessionId, ...page };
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
        ? mergeChangedFiles(project.rootPath, current, incomingChangedFiles, input.changedFilesProvenance, pathResolver)
        : normalizeChangedFiles(project.rootPath, incomingChangedFiles, input.changedFilesProvenance, pathResolver);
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
    const redactions = combineRedactionSummaries(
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
          changedFilesProvenance: JSON.stringify(normalizedChangedFiles.provenance),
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
        `SELECT s.*, ${PROJECT_NAME_SQL("s")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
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
      const appliedSummary = mode === "append" ? `${previousSummary.trim()}\n\n${summary}` : summary;
      const redactions = combineRedactionSummaries(sanitizedInput.redactions, previousInput.redactions);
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
      if (!duplicate) {
        const updatedAt = nowIso();
        this.db
          .prepare("UPDATE sessions SET title = ?, redaction_count = redaction_count + ? WHERE id = ?")
          .run(title, sanitized.redactions.total, input.sessionId);
        this.db
          .prepare(
            `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at)
             VALUES (?, ?, 'note', ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            input.sessionId,
            `標題由「${current.title}」改為「${title}」。`,
            JSON.stringify({ field: "title", previous: current.title, next: title }),
            updatedAt,
          );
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
        redactions: sanitized.redactions,
      };
    });
  }

  public updateSessionWorkSummary(
    input: UpdateSessionWorkSummaryInput,
    source: Exclude<OutstandingItemEventSource, "migration"> = "web",
  ): UpdateSessionWorkSummaryResult {
    const row = this.db
      .prepare(
        `SELECT s.*, ${PROJECT_NAME_SQL("s")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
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
        `SELECT s.*, ${PROJECT_NAME_SQL("s")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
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
