import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "@work-intelligence/shared";
import { listTextOf, privateSelectionFieldOf } from "@work-intelligence/core";
import type {
  ItemsLeftOpen,
  ChangedFileChange,
  InvalidLinkCode,
  LinkSessionsInput,
  LinkSessionsResult,
  OutstandingItemEventSource,
  SessionSideEffects,
  KnowledgeRecord,
  PendingCompleteness,
  AllowedDecision,
  PolicyDecision,
  PrivateSelection,
  PrivateSelectionField,
  PrivateSelectionRejectedResult,
  EvidenceRecord,
  RedactionSummary,
  SaveSessionEditsInput,
  SaveSessionEditsResult,
  WorkSummarySections,
  ProjectRecord,
  SessionDetail,
  SessionDiagramRecord,
  SessionLinkRecord,
  SessionLinkPageResult,
  CountedPage,
  SetEvidenceVoidInput,
  SetEvidenceVoidResult,
  SetSessionVoidInput,
  SetSessionVoidResult,
  TimestampWarningCode,
  UpdateSessionMetadataInput,
  UpdateSessionMetadataResult,
  UpdateSessionSummaryInput,
  UpdateSessionSummaryResult,
  UpdateSessionTitleInput,
  UpdateSessionTitleResult,
  UpdateSessionWorkSummaryInput,
  WorkSummaryUpdateMode,
  UpdateSessionWorkSummaryResult,
  UpdateSessionVerificationResult,
  VerificationSummary,
  VerificationUpdateSource,
  VoidTargetType,
  WorkSessionRecord,
} from "@work-intelligence/core";
import { prepared } from "./prepared-statements.js";
import type { RequestedLink } from "./finalize-first-write.js";
import {
  keepReplacedText,
  replacesDecisions,
  sectionChanges,
  sectionsAsSent,
  readTextMarks,
  textMarksIn,
  toldAgain,
  verificationChange,
  type MarkedRow,
  type TextSource,
} from "./replaced-text.js";
import { REASON_ZH } from "./result-reason-text.js";
import { automaticLink, putLink, readPairLink, type LinkRow } from "./session-link-merge.js";
import { LINK_REFUSALS, pairRelation, readSessionLinks, requestedLink } from "./session-links.js";
import { deleteLocalFacts, EVIDENCE_SUMMARY_FIELD, insertEvent, serverFact } from "./server-facts.js";
import { isChangedFilesMetadataConfirmed } from "./changed-files-confirmation.js";
import {
  normalizeChangedFileChanges,
  changedFilePathsFromChanges,
  mergeChangedFileChanges,
  normalizeChangedFiles,
  mergeChangedFiles,
  carryStoredChanges,
  withStoredProvenance,
  normalizeVerification,
  parseVerification,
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
  getChangedFileChangesFollowUp,
  evidenceColumns,
} from "./session-record-codecs.js";
import type {
  EvidenceRow,
  EventRow,
  KnowledgeRow,
  SnapshotRow,
  VerificationUpdateRow,
  VoidAuditRow,
} from "./session-record-codecs.js";
import {
  canonicalizeProjectRoot,
  createProjectPathResolver,
  type ProjectPathResolver,
} from "@work-intelligence/project-policy";
import { segmentLengthWarnings, startedAfterCompletedWarning, timeWarningText } from "./work-timestamps.js";
import { runImmediateTransaction, withoutBusyWait } from "./sqlite-transaction.js";
import { sessionNotInProgressSql } from "./query/session-index-sql.js";
import { sessionColumns, type SessionRow } from "./session-repository.js";
import { readStartSource } from "./start-source.js";
import { privateTagWarningsOf } from "./private-tag-warnings.js";
import {
  commitInTransaction,
  commitRejected,
  completionFacts,
  gitOmittedOf,
  nextGitFacts,
  storedGitOf,
  resolveCommit,
  toCommitOid,
  type CommitOid,
  type CommitResolution,
  type GitFacts,
  type SentGit,
  type StoredGit,
} from "./git-facts.js";
import { advancedAtSql } from "./version-rank.js";
import { sessionVoidItems } from "./void-impact.js";
import { admitting, UNDER_LOCK, writeAdmitted, writeFor, type Admission } from "./observation-stamp.js";
import { confirmedScope, type HeadObservation, type ConfirmedScope } from "./git-witness.js";
import {
  combineRedactionSummaries,
  redactAppendedText,
  redactNewText,
  redactStoredText,
  redactStoredValue,
  redactText,
  redactUpdatedText,
  redactUpdatedValue,
  redactValue,
  type UnpairedTags,
} from "./secret-redaction.js";
import { locate, unobservedAt, type Standing } from "./checkout-location.js";
import { readConnectionDatabaseId } from "./data-revision-cache.js";
import { redactChangedFilesProvenance, redactStoredChangedFilesProvenance, storedShape } from "./stored-json-shapes.js";
import { syncChangedItems, type OutstandingItemSync } from "./outstanding-item-service.js";
import { originAndLeft, storeDecisionsLeft } from "./decision-left.js";
import { decisionQuestions, toldDecisions } from "./decision-questions.js";
import { hideSessionCopies } from "./database-redaction.js";
import { keptCopy, runSessionWrite } from "./stored-value-limits.js";
import {
  hiddenBlocks,
  type HiddenBlock,
  leavesTagsAsText,
  privateSelectionRejected,
  readSessionRevision,
  sessionRevision,
  readUpdateLogEntry,
  replayVerdict,
  requestFingerprint,
  selectedBlocks,
  selectedUnder,
  keyConflict,
  updateLogEntryOf,
  type SelectedByField,
} from "./session-text-writes.js";
import { receiptRevisionAssignment } from "./session-receipt.js";
import {
  alignSessionDecisionTexts,
  replaceSessionDecisions,
  toDecision as toSessionDecision,
  type SessionDecisionDraft,
  type SessionDecisionRow as SessionDecisionDbRow,
} from "./session-decision-service.js";
import { findTransientNextSteps } from "./transient-next-steps.js";
import type { KnowledgeFeedbackResult } from "./knowledge-service.js";
import { lostConventionsOf, reportedKnowledgeIds } from "./knowledge-feedback.js";
import { conventionEffects, withdrawConventionsInDoubt } from "./knowledge-conventions.js";
import { throughIndex } from "./database-schema.js";
import { PROJECT_NAME_SQL, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import { SESSION_PART_SQL } from "./query/session-parts.js";
import { refusal } from "./policy-helper.js";
import { holdSessionContent } from "./session-content-time.js";

/** The commit the record holds, when the request sends a prefix of it (or all of it). */
function heldPrefix(input: UpdateSessionMetadataInput, commitSha: string | null): CommitOid | undefined {
  const held = commitSha === null ? undefined : toCommitOid(commitSha);
  return input.git?.commitSha !== undefined && held?.startsWith(input.git.commitSha.toLowerCase()) ? held : undefined;
}

/**
 * What a metadata correction takes from outside its write transaction: the gate's decision, where the record stands, and
 * what Git showed there, or the answer the gate already gives. The write transaction uses these as they are and reads
 * everything else from the row it locks.
 */
export type MetadataObservation =
  | { readonly answer: UpdateSessionMetadataResult }
  | {
      readonly decision: AllowedDecision;
      readonly project: ProjectRecord;
      /** The checkout label of the record when Git was read. */
      readonly label: string | null;
      /** Where the paths of the request are relative to, and where Git was read: the folder at the gate. */
      readonly standing: Standing;
      /** Has resolved every path of the request, so the write reads nothing of them from disk. */
      readonly pathResolver: ProjectPathResolver;
      readonly incomingChangedFileChanges: ChangedFileChange[];
      readonly commitRead: CommitResolution | undefined;
      readonly headBefore: HeadObservation | undefined;
    };

/**
 * Where a record was made (`folder`, the base of its paths; undefined when it is gone) and whether the server may read Git
 * there (`readable`). They are two facts: a folder the project no longer has is still what the paths of the record are
 * relative to. `decision` is the one of `folder` when it is readable and the one of the registered root otherwise.
 */
export type RecordFolder = { readonly decision: PolicyDecision; readonly folder?: string; readonly readable: boolean };

/** Why two Sessions cannot be linked: the code, and the sentence that says it. */
export type LinkProblem = { readonly code: InvalidLinkCode; readonly reason: string };

const linkRefusal = (code: InvalidLinkCode): LinkProblem => ({ code, reason: LINK_REFUSALS[code] });

export interface SessionRecordDependencies {
  checkProjectById(projectId: string): PolicyDecision;
  /** What the confirmed checkout at `scope` shows now; the store owns how HEAD is read. */
  readHead(scope: ConfirmedScope): HeadObservation | undefined;
  /** The folder a record of the project was made in, and whether the server may read it. */
  recordFolder(projectId: string, checkout: string | null): RecordFolder;
  /** Whether the checkout of `standing` is the one the record was started in: the store holds the proof. */
  observesRecord(session: { id: string; checkout: string | null }, projectId: string, standing: Standing): boolean;
  getSessionById(sessionId: string): WorkSessionRecord | undefined;
  getProjectById(projectId: string): ProjectRecord | undefined;
  withKnowledgeTrustMany(knowledge: KnowledgeRecord[], scans: PendingCompleteness[]): KnowledgeRecord[];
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
    asSent?: readonly string[],
  ): OutstandingItemSync;
  openOffList(sessionId: string, projectId: string): ItemsLeftOpen | undefined;
}

export const WORK_SUMMARY_UPDATE_REPLAY_RETENTION_DAYS = 7;

/**
 * A value the helpers of a write read again by the Session's id, inside a transaction that has read the Session
 * already: an immediate transaction holds the write lock, so the Session cannot go between the two reads.
 */
function stillThere<T>(value: T | undefined): T {
  return value as T;
}

/** The text a write stores with nothing selected: a write that only hides a block replaces no words. */
const unhidden = (sent: string, applied: { value: string }, hidden: readonly HiddenBlock[]) =>
  hidden.length > 0 ? redactUpdatedText(sent).value : applied.value;
const prefixed = (prefix: string, tags: readonly UnpairedTags[]): UnpairedTags[] =>
  tags.map((tag) => ({ ...tag, path: tag.path ? `${prefix}.${tag.path}` : prefix }));
const WORK_SUMMARY_KEYS = ["outcomes", "scope", "decisions", "verification", "nextSteps"] as const;

/** The text each section a work summary request sends will hold, by field. */
function workSummaryTexts(patch: Partial<WorkSummarySections>): Map<PrivateSelectionField, string> {
  const texts = new Map<PrivateSelectionField, string>();
  for (const key of WORK_SUMMARY_KEYS) {
    const items = patch[key];
    if (Array.isArray(items)) texts.set(`workSummary.${key}`, listTextOf(items));
  }
  return texts;
}

function verificationTexts(verification: VerificationSummary): Map<PrivateSelectionField, string> {
  const texts = new Map<PrivateSelectionField, string>();
  if (verification.summary !== undefined) texts.set("verification.summary", verification.summary);
  if (verification.gaps !== undefined) texts.set("verification.gaps", listTextOf(verification.gaps));
  return texts;
}

/** A selection as a print holds it: each block under its field's one name, as the request ordered them. */
function printedSelection(selection: PrivateSelection | undefined, fallback?: PrivateSelectionField): unknown {
  if (!selection) return null;
  return [
    selection.baseVersion,
    selection.blocks.map((block) => [
      privateSelectionFieldOf(block.field, fallback) ?? block.field ?? null,
      block.start,
      block.end,
    ]),
  ];
}
/**
 * A record passes from in progress to done: `completes(prev, next) <=> prev.status = in_progress and next.status !=
 * in_progress`. The one predicate of every completion entry. O(1).
 */
export function completes(prev: VerificationSummary | undefined, next: VerificationSummary | undefined): boolean {
  return prev?.status === "in_progress" && next?.status !== "in_progress";
}

/** The one statement that writes G = (commit, branch, checkout). */
function writeStoredGit(db: DatabaseSync, sessionId: string, git: StoredGit): void {
  db.prepare("UPDATE sessions SET commit_sha = ?, git_branch = ?, checkout = ? WHERE id = ?").run(
    git.commitSha,
    git.branch,
    git.checkout,
    sessionId,
  );
}

function sameStoredGit(a: StoredGit, b: StoredGit): boolean {
  return a.commitSha === b.commitSha && a.branch === b.branch && a.checkout === b.checkout;
}

/** What a completion says of the value it replaced, by how the new one is known. */
function replacedGitNote(previous: StoredGit, facts: GitFacts, occurredAt: string) {
  const [summary, said] =
    facts.observed !== undefined
      ? [
          "完成時伺服器觀察到的 Git 資訊與先前不同；原本的值保留在此事件。",
          { observed: { commitSha: facts.observed.commitSha ?? null, branch: facts.observed.branch ?? null } },
        ]
      : facts.claimed !== undefined
        ? [
            "完成時改為 Agent 自述的 Git 資訊；原本的值保留在此事件。",
            { claimed: { commitSha: facts.claimed.commitSha ?? null, branch: facts.claimed.branch ?? null } },
          ]
        : ["完成時沒有可信的 Git 觀察，這筆記錄的 Git 資訊改為未知；原本的值保留在此事件。", {}];
  return serverFact({ type: "note", summary, details: keptCopy({ field: "git", previous, ...said }), occurredAt });
}

/**
 * Inside the write transaction, once for each record that completes, whichever entry completes it. `held` is G as read
 * before any write of this transaction, `facts` what is known of G at completion (none for a Web or REST verification:
 * no request context, so no observation of that time). G' = facts; the value replaced is kept in a server event unless
 * it is already held (nothing, or what the start source says); the identity of the checkout is dropped. O(1): at most
 * one read of the start source, one update, one insert and one delete.
 */
export function sessionCompleted(
  db: DatabaseSync,
  sessionId: string,
  held: StoredGit,
  facts: GitFacts,
  at: string,
): void {
  const next = storedGitOf(facts);
  if (!sameStoredGit(held, next)) {
    writeStoredGit(db, sessionId, next);
    const start = readStartSource(db, sessionId);
    const kept =
      (held.commitSha === null && held.branch === null && held.checkout === null) ||
      (start !== undefined &&
        held.commitSha === (start.headCommit ?? null) &&
        held.branch === (start.branch ?? null) &&
        held.checkout === start.ref);
    if (!kept) insertEvent(db, sessionId, replacedGitNote(held, facts, at), at);
  }
  deleteLocalFacts(db, sessionId);
}

/** The sections an update sends, normalized; throws for none, and for a replace that leaves one out. */
function sentWorkSummary(workSummary: UpdateSessionWorkSummaryInput["workSummary"], mode: WorkSummaryUpdateMode) {
  const sentPatch = normalizeWorkSummaryPatch(workSummary);
  if (Object.keys(sentPatch).length === 0) {
    throw new Error("At least one workSummary section is required.");
  }
  if (mode === "replace" && !completeWorkSummary(sentPatch)) {
    throw new Error('replace mode requires all five workSummary sections; to change only some, send mode="patch".');
  }
  const decisionInputs = Array.isArray(workSummary.decisions)
    ? normalizeWorkSummaryDecisions(workSummary.decisions)
    : undefined;
  return { decisionInputs, sentPatch };
}

interface WritableSession {
  readonly project: ProjectRecord;
  readonly voided: boolean;
}

export type SessionAdmission = Admission<
  WritableSession,
  Extract<SetSessionVoidResult, { outcome: "not_found" | "skipped" }>
>;

/** An update as its operation masks it, and the prints that tell it from another request under its key. */
interface AskedUpdate<Text> {
  readonly fingerprint: string;
  /** How a version before the prints stored the same request; none when it selects private text. */
  readonly legacyRequest: string | undefined;
  readonly printed: { readonly value: Text; readonly redactions: RedactionSummary };
}

interface AskedSummaryUpdate extends AskedUpdate<string> {
  readonly project: ProjectRecord;
  readonly mode: "replace" | "append";
  readonly sent: string;
  /** The blocks a replace selects; an append's are read against the text it is added to. */
  readonly sentBlocks: SelectedByField | undefined;
}

interface AskedWorkSummaryUpdate extends AskedUpdate<Partial<WorkSummarySections>> {
  readonly project: ProjectRecord;
  readonly mode: WorkSummaryUpdateMode;
  readonly sentPatch: Partial<WorkSummarySections>;
  readonly decisionInputs: ReturnType<typeof normalizeWorkSummaryDecisions> | undefined;
  readonly blocks: SelectedByField;
  /** Whether what it would store keeps an unpaired private tag as text, which only a stated version allows. */
  readonly leavesTags: boolean;
}

export class SessionRecordService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: SessionRecordDependencies,
  ) {}

  /**
   * Inside the write transaction: stores a verification the write sends whole, in place of the stored one. The stored
   * value is read here and nowhere else; it is the previous value as it stands, not read again by any rule. A record
   * that leaves in progress here goes through `sessionCompleted`, with `facts` asked only then.
   */
  private applyVerification(
    sessionId: string,
    projectId: string,
    verification: VerificationSummary,
    selected: SelectedByField,
    source: VerificationUpdateSource,
    updatedAt: string,
    facts: () => GitFacts = () => ({}),
  ) {
    const row = stillThere(
      this.db
        .prepare(
          "SELECT id, verification_json, commit_sha, git_branch, checkout, request_fingerprint FROM sessions WHERE id = ?",
        )
        .get(sessionId) as
        | (MarkedRow &
            Pick<SessionRow, "id" | "verification_json"> &
            Record<"commit_sha" | "git_branch" | "checkout", string | null>)
        | undefined,
    );
    const previous = parseVerification(row.verification_json);
    const result = redactUpdatedValue(
      normalizeVerification(verification),
      storedShape("sessions", "verification_json"),
      selectedUnder(selected, "verification."),
    );
    const next = result.value;
    const unchanged = sameVerification(previous, next);
    const effects =
      unchanged && source === "agent"
        ? toldAgain(this.db, sessionId, textMarksIn(row), ["verification"])
        : keepReplacedText(this.db, row, verificationChange(previous, next), source, updatedAt);
    if (!unchanged) {
      this.db
        .prepare(
          `UPDATE sessions SET verification_json = ?, redaction_count = redaction_count + ?,
             ${receiptRevisionAssignment("voided_at IS NULL AND ?", "completed_at")}
           WHERE id = ?`,
        )
        .run(JSON.stringify(next), result.redactions.total, next.status === "in_progress" ? 0 : 1, sessionId);
      this.touchSession(sessionId, updatedAt);
      this.insertVerificationUpdate(sessionId, source, previous, next, updatedAt);
      if (completes(previous, next)) {
        const held = { commitSha: row.commit_sha, branch: row.git_branch, checkout: row.checkout };
        sessionCompleted(this.db, sessionId, held, facts(), updatedAt);
      }
      this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(updatedAt, projectId);
    }
    const sentVerification = normalizeVerification(verification);
    return {
      previous,
      next,
      unchanged,
      effects,
      redactions: result.redactions,
      tags: prefixed("verification", result.tags),
      hidden: [
        ...hiddenBlocks("verification.summary", [sentVerification.summary ?? ""], selected.get("verification.summary")),
        ...hiddenBlocks("verification.gaps", sentVerification.gaps ?? [], selected.get("verification.gaps")),
      ],
    };
  }

  public updateSessionVerification(
    sessionId: string,
    verification: VerificationSummary,
    source: VerificationUpdateSource,
  ): UpdateSessionVerificationResult {
    const row = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(sessionId) as
      { project_id: string } | undefined;
    if (!row) {
      return { outcome: "not_found", sessionId };
    }

    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision?.allowed || !decision.project) {
      return refusal(decision, { sessionId });
    }

    const project = decision.project;
    type Written = {
      written: ReturnType<SessionRecordService["applyVerification"]>;
      session: WorkSessionRecord;
    };
    const asked = { decision, identity: { sessionId } };
    const saved = runSessionWrite(this.db, sessionId, (checked) =>
      writeFor(
        this.db,
        asked,
        UNDER_LOCK,
        checked((): Written | { outcome: "not_found"; sessionId: string } => {
          if (!this.readSessionRow(sessionId)) return { outcome: "not_found", sessionId };
          const at = nowIso();
          const dateContent = holdSessionContent(this.db, sessionId);
          const written = this.applyVerification(sessionId, project.id, verification, new Map(), source, at);
          dateContent(at);
          // Read back inside: a write that is reported as failed leaves nothing behind.
          const session = this.dependencies.getSessionById(sessionId);
          if (!session) throw new Error("Session verification was updated but could not be loaded.");
          return { written, session };
        }),
      ),
    );
    if ("outcome" in saved) return saved;
    const { written, session } = saved;
    const privateTagWarnings = privateTagWarningsOf(written.tags, "update");
    return {
      outcome: "updated",
      session,
      previous: written.previous,
      ...(written.unchanged ? { unchanged: written.unchanged } : {}),
      redactions: written.redactions,
      ...(privateTagWarnings ? { privateTagWarnings } : {}),
    };
  }
  public linkSessions(input: LinkSessionsInput, source: VerificationUpdateSource): LinkSessionsResult {
    const admit = () => this.writeAdmission(input.sessionId);
    return writeAdmitted(this.db, admit, UNDER_LOCK, ({ project, voided }): LinkSessionsResult => {
      const problem = this.linkProblem(input.sessionId, input.relatedSessionId, project.id);
      if (problem) {
        return { outcome: "invalid_link", sessionId: input.sessionId, ...problem };
      }
      // A removed link keeps its row, so neither an import nor a finalize adds it back.
      const stored = readPairLink(this.db, input.sessionId, input.relatedSessionId);
      const now = nowIso();
      const requested = requestedLink(stored, input, source, now);
      const kept = requested ? putLink(this.db, stored, requested) : stored;
      if (requested) {
        this.touchSession(input.sessionId, now);
        this.touchSession(input.relatedSessionId, now);
      }
      const relation = pairRelation(kept, input.sessionId);
      return {
        outcome: "session_link_updated",
        duplicate: requested === undefined,
        sessionId: input.sessionId,
        ...(relation ? { relation } : {}),
        links: this.getSessionLinks(input.sessionId),
        ...(voided ? { voided } : {}),
      };
    });
  }

  /** `admittedProjectId`: a project the caller's transaction found it may write to. */
  public linkProblem(sessionId: string, relatedSessionId: string, admittedProjectId?: string): LinkProblem | undefined {
    if (sessionId === relatedSessionId) {
      return linkRefusal("same_session");
    }
    const related = prepared(this.db, "SELECT project_id FROM sessions WHERE id = ?").get(relatedSessionId) as
      { project_id: string } | undefined;
    if (!related) {
      return linkRefusal("related_not_found");
    }
    const { project_id: projectId } = related;
    if (projectId !== admittedProjectId && !this.dependencies.checkProjectById(projectId).allowed) {
      return linkRefusal("related_not_tracked");
    }
    return undefined;
  }

  /** Links the Session a finalize names where the pair has no row yet, and gives back the row the pair then has. */
  public linkFromFinalize(sessionId: string, named: Pick<RequestedLink, "id" | "relation">, now: string): LinkRow {
    const stored = readPairLink(this.db, sessionId, named.id);
    const link = {
      session_id: sessionId,
      related_session_id: named.id,
      relation: named.relation,
      source: "agent",
    } as const;
    const kept = putLink(this.db, stored, automaticLink(stored, link, now));
    if (kept !== stored) this.touchSession(named.id, now);
    return kept;
  }

  /** The first page of the Session's links; `listSessionLinks` continues it. */
  public getSessionLinks(sessionId: string): CountedPage<SessionLinkRecord> & { total: number } {
    const page = readSessionLinks(this.db, sessionId);
    if ("outcome" in page || page.total === undefined) throw new Error("A first page has no cursor to refuse.");
    return { ...page, total: page.total };
  }

  public listSessionLinks(input: { sessionId: string; cursor?: string; limit?: number }): SessionLinkPageResult {
    const tracked = this.db
      .prepare(
        `SELECT 1 AS found FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ? AND ${TRACKED_PROJECT_SQL("s")}`,
      )
      .get(input.sessionId);
    // Like the Session detail: a Session of a project that is not tracked is not found.
    if (!tracked) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }
    const page = readSessionLinks(this.db, input.sessionId, { cursor: input.cursor, limit: input.limit });
    return "outcome" in page ? page : { outcome: "session_links_page", sessionId: input.sessionId, ...page };
  }

  /** The last touch of a Session, by a write of its own or one beside it. When its content is from is `holdSessionContent`. */
  public touchSession(sessionId: string, at: string): void {
    prepared(this.db, "UPDATE sessions SET updated_at = ? WHERE id = ?").run(at, sessionId);
  }

  private readSessionRow(sessionId: string): (SessionRow & MarkedRow) | undefined {
    return this.db
      .prepare(`SELECT ${sessionColumns("s", ["request_fingerprint"])} FROM sessions s WHERE s.id = ?`)
      .get(sessionId) as (SessionRow & MarkedRow) | undefined;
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

  public observeMetadata(input: UpdateSessionMetadataInput): MetadataObservation {
    const row = this.db.prepare(`SELECT ${sessionColumns("s")} FROM sessions s WHERE s.id = ?`).get(input.sessionId) as
      SessionRow | undefined;
    if (!row) {
      return { answer: { outcome: "not_found", sessionId: input.sessionId } };
    }

    // ω is the folder the record was made in, not the registered root: with followed worktrees they can differ, and
    // the paths, the HEAD and the commit prefix of this call are those of the record's own folder. The decision is the
    // one of the folder that is read, so the write asks it again.
    const { decision, folder, readable } = this.dependencies.recordFolder(row.project_id, row.checkout ?? null);
    if (!decision?.allowed || !decision.project) {
      return { answer: refusal(decision, { sessionId: input.sessionId }) };
    }

    const project = decision.project;
    const standing =
      folder === undefined
        ? unobservedAt(decision.canonicalRoot)
        : locate({ ...decision, canonicalRoot: canonicalizeProjectRoot(folder) });
    const root = standing.root;
    const pathResolver = createProjectPathResolver(root);
    const incomingChangedFileChanges = normalizeChangedFileChanges(root, input.changedFileChanges, pathResolver);
    // Every path of the request is resolved here, outside any write; an invalid one is refused before Git is asked.
    normalizeChangedFiles(
      root,
      [...(input.changedFiles ?? []), ...changedFilePathsFromChanges(incomingChangedFileChanges)],
      input.changedFilesProvenance,
      pathResolver,
    );
    // A commit prefix is resolved in the record's folder, or in the folder registered now when that one is not readable:
    // the checkouts of one repository share its objects. It is resolved before anything is written; one it cannot confirm writes nothing.
    // A prefix of the commit the record already holds is a call repeated, and it answers as it did: the repository is
    // not asked again.
    const commitRead =
      input.git?.commitSha === undefined || heldPrefix(input, row.commit_sha)
        ? undefined
        : resolveCommit(readable ? standing : locate(decision), input.git.commitSha);
    // A start record that this call completes takes the HEAD of the checkout the request names, the way finalize does
    // (`completionFacts`). Git is asked only for a call that sets the completion time to now; a write that finds the
    // record no longer in progress does not use it.
    const completesNow =
      input.verification !== undefined &&
      input.verification.status !== "in_progress" &&
      toSession(row).verification?.status === "in_progress";
    // The HEAD is an observation of the record's checkout, so it is read only where the server can tell it is that one.
    const observes =
      completesNow &&
      input.completedAtNow === true &&
      readable &&
      this.dependencies.observesRecord({ id: row.id, checkout: row.checkout ?? null }, project.id, standing);
    const headScope = observes ? confirmedScope(standing) : undefined;
    const headBefore = headScope ? this.dependencies.readHead(headScope) : undefined;
    const label = row.checkout ?? null;
    return { decision, project, label, standing, pathResolver, incomingChangedFileChanges, commitRead, headBefore };
  }

  /** The default argument observes, so a caller outside a write transaction passes the request alone. */
  public updateSessionMetadata(
    input: UpdateSessionMetadataInput,
    observed: MetadataObservation = this.observeMetadata(input),
    source: TextSource = "agent",
  ): UpdateSessionMetadataResult {
    if ("answer" in observed) return observed.answer;
    const { decision, project, label, standing, pathResolver, incomingChangedFileChanges, commitRead, headBefore } =
      observed;
    const root = standing.root;
    // Masked on entry, so a resent reference merges with the masked one already stored.
    const sanitizedProvenance = redactChangedFilesProvenance(input.changedFilesProvenance);
    let provenanceRedactions = sanitizedProvenance.redactions;
    const leavesChangedFiles =
      input.changedFiles === undefined &&
      input.changedFilesProvenance === undefined &&
      input.changedFileChanges === undefined;
    const changedFilesMode = input.changedFiles === undefined ? "merge" : input.changedFilesMode;
    const incomingChangedFiles = [
      ...(input.changedFiles ?? []),
      ...changedFilePathsFromChanges(incomingChangedFileChanges),
    ];
    // The verification is written only where the call sends one, inside the transaction below. A call that sends none
    // leaves the stored value as it is: it is not read again by any rule and not written back.
    let verificationWrite: ReturnType<SessionRecordService["applyVerification"]> | undefined;
    const timestampWarnings: Array<{ code: TimestampWarningCode; message: string }> = [];
    let completionOmitted: ReturnType<typeof gitOmittedOf>;
    // Whether the read of Git depends on the folder it stood in: a complete commit id is a claim and read none.
    const askedGit =
      headBefore !== undefined ||
      (commitRead !== undefined && !(commitRead.ok && commitRead.commit.given !== undefined));
    type Written =
      | UpdateSessionMetadataResult
      | { feedback: KnowledgeFeedbackResult; conventions: SessionSideEffects; written: WorkSessionRecord };
    const asked = { decision, identity: { sessionId: input.sessionId } };
    const stored = runSessionWrite(this.db, input.sessionId, (checked) =>
      writeFor(
        this.db,
        asked,
        UNDER_LOCK,
        checked((holds): Written => {
          // Nothing is written from the row read above: a caller waits for this lock while others write, so every value
          // that is not the request's comes from the row as it is now, and a field the call does not send is not written.
          const held = this.db
            .prepare(`SELECT ${sessionColumns("s")} FROM sessions s WHERE s.id = ?`)
            .get(input.sessionId) as SessionRow | undefined;
          if (!held) return { outcome: "not_found", sessionId: input.sessionId };
          const current = toSession(held);
          const listedChangedFiles = leavesChangedFiles
            ? { files: current.changedFiles, provenance: current.changedFilesProvenance }
            : changedFilesMode === "merge"
              ? mergeChangedFiles(root, current, incomingChangedFiles, sanitizedProvenance.value, pathResolver)
              : normalizeChangedFiles(root, incomingChangedFiles, sanitizedProvenance.value, pathResolver);
          const replaces = !leavesChangedFiles && changedFilesMode !== "merge";
          // A replacing list without statuses keeps the stored ones, as a completion does.
          const carried =
            replaces && input.changedFileChanges === undefined
              ? carryStoredChanges(root, listedChangedFiles, current.changedFileChanges, {}, pathResolver)
              : undefined;
          const normalizedChangedFiles = replaces
            ? withStoredProvenance(
                carried?.changedFiles ?? listedChangedFiles,
                input.changedFilesProvenance === undefined ? current.changedFilesProvenance : [],
              )
            : listedChangedFiles;
          const changedFileChanges = leavesChangedFiles
            ? current.changedFileChanges
            : changedFilesMode === "merge"
              ? mergeChangedFileChanges(root, current, incomingChangedFileChanges, pathResolver)
              : (carried?.changes ?? incomingChangedFileChanges);
          const updatedAt = nowIso();
          const dateContent = holdSessionContent(this.db, input.sessionId);
          let nextCompletedAt = current.completedAt;
          const requestedCompletedAt = input.completedAtNow ? updatedAt : input.completedAt;
          const completedAtFromServerClock = input.completedAtNow === true;
          if (requestedCompletedAt && requestedCompletedAt !== current.completedAt) {
            const effectiveStartedAt = input.startedAt ?? current.startedAt;
            if (effectiveStartedAt && effectiveStartedAt > requestedCompletedAt) {
              timestampWarnings.push({
                code: "completed_before_started",
                message: `completedAt ${requestedCompletedAt} is before startedAt ${effectiveStartedAt} and was not applied.`,
              });
            } else {
              nextCompletedAt = requestedCompletedAt;
            }
          }
          let nextStartedAt: string | undefined;
          if (input.startedAt !== undefined) {
            if (input.startedAt <= nextCompletedAt) {
              nextStartedAt = input.startedAt;
            } else {
              timestampWarnings.push({
                code: "started_after_completed",
                message: timeWarningText(startedAfterCompletedWarning(input.startedAt, nextCompletedAt)),
              });
            }
          }
          for (const warning of segmentLengthWarnings(nextStartedAt ?? current.startedAt, nextCompletedAt)) {
            timestampWarnings.push({ code: "long_segment", message: timeWarningText(warning) });
          }
          // What Git showed is that of the checkout the record named when it was read; a record that names another one now
          // is stored as if Git could not be read. The labels are compared, so nothing of the disk is read here: what told
          // that the folder was the record's (`observesRecord`) is of the start, which no later write changes.
          const movedFolder = askedGit && (held.checkout ?? null) !== label;
          let sentCommit: CommitOid | undefined;
          if (input.git?.commitSha !== undefined) {
            // Against the row as it is now: another writer may have stored or replaced this commit since it was first read.
            sentCommit = heldPrefix(input, held.commit_sha);
            if (!sentCommit) {
              const complete = commitRead?.ok && commitRead.commit.given !== undefined;
              const commit = commitInTransaction(
                movedFolder && !complete ? undefined : commitRead,
                input.git.commitSha,
                holds,
              );
              if (!commit.ok) return commitRejected(commit.rejection);
              sentCommit = commit.commitSha;
            }
          }
          const sentGit: SentGit | undefined =
            sentCommit === undefined && input.git?.branch === undefined
              ? undefined
              : {
                  ...(sentCommit === undefined ? {} : { commitSha: sentCommit }),
                  ...(input.git?.branch === undefined ? {} : { branch: input.git.branch }),
                };
          // A start record that this write completes takes its facts here, and `sessionCompleted` stores them.
          let completion: GitFacts | undefined;
          if (input.verification) {
            verificationWrite = this.applyVerification(
              input.sessionId,
              project.id,
              input.verification,
              new Map(),
              source,
              updatedAt,
              () =>
                (completion = completionFacts(standing, sentGit, completedAtFromServerClock, () =>
                  movedFolder ? undefined : holds(headBefore),
                )),
            );
          }
          // Otherwise G = (commit, branch, checkout) is one fact, replaced as a whole: a commit or branch that differs from
          // the one the record holds is a claim (no checkout saw the pair), and the same value sent again changes nothing.
          const completed = completes(verificationWrite?.previous, verificationWrite?.next);
          const heldGit: StoredGit | undefined =
            !completed && sentGit !== undefined
              ? { commitSha: held.commit_sha, branch: held.git_branch, checkout: held.checkout ?? null }
              : undefined;
          const nextGit = heldGit && nextGitFacts(heldGit, sentGit);
          const gitChanged = heldGit !== undefined && nextGit !== undefined && !sameStoredGit(heldGit, nextGit);
          if (!leavesChangedFiles) {
            const changedFilesConfirmed =
              normalizedChangedFiles.files.length > 0 ||
              changedFilesMode !== "merge" ||
              (input.changedFileChanges?.length ?? 0) > 0 ||
              isChangedFilesMetadataConfirmed(held.changed_files_json, held.changed_files_confirmed);
            // Normalizing and merging change the document, so what is stored is masked as well; an untouched list is not.
            const storedProvenance = redactStoredChangedFilesProvenance(normalizedChangedFiles.provenance);
            provenanceRedactions = combineRedactionSummaries(provenanceRedactions, storedProvenance.redactions);
            this.db
              .prepare(
                `UPDATE sessions
           SET changed_files_json = @changedFiles,
               changed_files_confirmed = @changedFilesConfirmed,
               changed_files_provenance_json = @changedFilesProvenance,
               changed_file_changes_json = @changedFileChanges,
               redaction_count = redaction_count + @redactionCount,
               ${receiptRevisionAssignment(`voided_at IS NULL AND ${sessionNotInProgressSql("")}`, "completed_at", {
                 json: "@changedFiles",
                 confirmed: "@changedFilesConfirmed",
               })}
           WHERE id = @id`,
              )
              .run({
                id: input.sessionId,
                changedFiles: JSON.stringify(normalizedChangedFiles.files),
                changedFilesConfirmed: changedFilesConfirmed ? 1 : 0,
                changedFilesProvenance: JSON.stringify(storedProvenance.value),
                changedFileChanges: JSON.stringify(changedFileChanges),
                redactionCount: provenanceRedactions.total,
              });
          }
          if (gitChanged && nextGit) {
            writeStoredGit(this.db, input.sessionId, nextGit);
          }
          // The start record already said what was observed (its start source); a correction that replaces what the
          // record held says what it replaced.
          if (gitChanged && heldGit && nextGit) {
            insertEvent(
              this.db,
              input.sessionId,
              serverFact({
                type: "note",
                summary: "Git 資訊被後續的更正取代；原本的值保留在此事件，這筆記錄的 Git 資訊改為自述。",
                details: keptCopy({
                  field: "git",
                  previous: heldGit,
                  claimed: { commitSha: nextGit.commitSha, branch: nextGit.branch },
                }),
                occurredAt: updatedAt,
              }),
              updatedAt,
            );
          }
          completionOmitted = gitOmittedOf(completion);
          if (nextCompletedAt !== current.completedAt) {
            this.db
              .prepare(
                `UPDATE sessions SET completed_at = ?,
               ${receiptRevisionAssignment(`voided_at IS NULL AND ${sessionNotInProgressSql("")}`, "?")}
             WHERE id = ?`,
              )
              .run(nextCompletedAt, nextCompletedAt, input.sessionId);
            insertEvent(
              this.db,
              input.sessionId,
              serverFact({
                type: "note",
                summary: completedAtFromServerClock
                  ? `完成時間由 ${current.completedAt} 更新為 ${nextCompletedAt}（伺服器時間，工作延續）。`
                  : `完成時間由 ${current.completedAt} 更正為 ${nextCompletedAt}。`,
                details: {
                  field: "completedAt",
                  previous: current.completedAt,
                  next: nextCompletedAt,
                  ...(completedAtFromServerClock ? { source: "server_clock" } : {}),
                },
                occurredAt: updatedAt,
              }),
              updatedAt,
            );
          }
          if (nextStartedAt !== undefined && nextStartedAt !== current.startedAt) {
            this.db.prepare("UPDATE sessions SET started_at = ? WHERE id = ?").run(nextStartedAt, input.sessionId);
            insertEvent(
              this.db,
              input.sessionId,
              serverFact({
                type: "note",
                summary: current.startedAt
                  ? `開始時間由 ${current.startedAt} 更正為 ${nextStartedAt}。`
                  : `補上開始時間 ${nextStartedAt}。`,
                details: { field: "startedAt", previous: current.startedAt ?? null, next: nextStartedAt },
                occurredAt: updatedAt,
              }),
              updatedAt,
            );
          }
          const feedback = this.dependencies.applyKnowledgeFeedback(
            project.id,
            input.sessionId,
            nextCompletedAt,
            input,
          );
          // A report's time is its Session's completion, so a moved completion can leave a contradiction unsettled.
          const unsettled =
            nextCompletedAt === current.completedAt
              ? []
              : withdrawConventionsInDoubt(this.db, reportedKnowledgeIds(this.db, [input.sessionId]), updatedAt);
          const { conventionsWithdrawn = [], conventionsStillWithdrawn = [] } = feedback.conventions;
          const conventions = conventionEffects([...conventionsWithdrawn, ...unsettled], conventionsStillWithdrawn);
          this.touchSession(input.sessionId, updatedAt);
          dateContent(updatedAt);
          this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(updatedAt, project.id);
          // Read back inside: a write that is reported as failed leaves nothing behind.
          const session = this.dependencies.getSessionById(input.sessionId);
          if (!session) {
            throw new Error("Session metadata was updated but could not be loaded.");
          }
          return { feedback, conventions, written: session };
        }),
      ),
    );
    if (!("written" in stored)) return stored;
    const { feedback: knowledgeFeedback, conventions, written: session } = stored;
    const changedFileChangesFollowUp = leavesChangedFiles ? undefined : getChangedFileChangesFollowUp(session);
    const verificationWritten = verificationWrite as ReturnType<SessionRecordService["applyVerification"]> | undefined;
    const privateTagWarnings = privateTagWarningsOf(verificationWritten?.tags ?? [], "update");
    return {
      outcome: "updated",
      session,
      redactions: combineRedactionSummaries(
        provenanceRedactions,
        verificationWritten && !verificationWritten.unchanged
          ? verificationWritten.redactions
          : { total: 0, byKind: {} },
      ),
      ...(privateTagWarnings ? { privateTagWarnings } : {}),
      ...(timestampWarnings.length > 0
        ? {
            timestampWarnings: timestampWarnings.map(({ message }) => message),
            timestampWarningCodes: timestampWarnings.map(({ code }) => code),
          }
        : {}),
      ...(changedFileChangesFollowUp ? { changedFileChangesFollowUp } : {}),
      ...(knowledgeFeedback.warningItems.length > 0 ? { knowledgeWarningItems: knowledgeFeedback.warningItems } : {}),
      ...(knowledgeFeedback.counts ? { knowledgeFeedback: knowledgeFeedback.counts } : {}),
      ...(completionOmitted ? { gitOmitted: completionOmitted } : {}),
      ...verificationWritten?.effects,
      ...conventions,
    };
  }

  /**
   * Inside the write transaction: stores a summary. An append authorises the text it sends; a replace sends the field
   * whole, so nothing in it is authorised but the blocks selected. The selection is checked against the Session's
   * revision, read here; a write whose selection does not hold stores nothing.
   */
  private applySummary(
    input: UpdateSessionSummaryInput,
    mode: "replace" | "append",
    sent: string,
    sentBlocks: SelectedByField | undefined,
    projectId: string,
    createdAt: string,
    /** `editor`: the save is already made against the version its editor read (baseVersion), whatever it selects. */
    { source, editor }: { source: TextSource; editor?: true },
  ) {
    const held = this.readSessionRow(input.sessionId);
    if (!held) return { refused: { outcome: "not_found" as const, sessionId: input.sessionId } };
    const revision = readSessionRevision(this.db, input.sessionId)!;
    const refuse = (reason: PrivateSelectionRejectedResult["reason"]) => ({
      refused: privateSelectionRejected(input.sessionId, input.idempotencyKey, reason, revision),
    });
    if (input.privateSelection && input.privateSelection.baseVersion !== revision) return refuse("stale_version");
    const storedSummary = held.summary ?? "";
    let applied;
    let hidden: HiddenBlock[];
    let next: string;
    if (mode === "append") {
      // The field will hold the stored text and the sent one: a selected block may begin in the stored text.
      const head = `${storedSummary.trim()}\n\n`;
      const checked = selectedBlocks(input.privateSelection, new Map([["summary", head + sent]]), "summary");
      if ("reason" in checked) return refuse(checked.reason);
      applied = redactAppendedText(head, sent, checked.blocks.get("summary"));
      hidden = hiddenBlocks("summary", [head + sent], checked.blocks.get("summary"));
      next = applied.value;
    } else {
      applied = redactUpdatedText(sent, sentBlocks?.get("summary"));
      if (!editor && leavesTagsAsText(input.privateSelection, [applied])) return refuse("version_required");
      hidden = hiddenBlocks("summary", [sent], sentBlocks?.get("summary"));
      next = unhidden(sent, applied, hidden);
    }
    const adds = mode === "append";
    const change = { field: "summary", previous: storedSummary, next, adds };
    const effects = keepReplacedText(this.db, held, [change], source, createdAt);
    this.db
      .prepare("UPDATE sessions SET summary = ?, redaction_count = redaction_count + ? WHERE id = ?")
      .run(applied.value, applied.redactions.total, input.sessionId);
    this.touchSession(input.sessionId, createdAt);
    this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(createdAt, projectId);
    return {
      refused: undefined,
      // What the field held, shown as a stored value is shown: read by the content rules alone, and not written back.
      previousSummary: redactStoredText(storedSummary).value,
      appliedSummary: applied.value,
      redactions: applied.redactions,
      tags: [{ path: "summary", unclosed: applied.unclosed, stray: applied.stray }],
      hidden,
      effects,
    };
  }

  /** What a key that was used before answers: the update it made, or a conflict when it names another request. */
  private repeatedSummaryUpdate(
    input: UpdateSessionSummaryInput,
    mode: "replace" | "append",
    { fingerprint, legacyRequest, printed }: AskedUpdate<string>,
    source: TextSource,
  ): UpdateSessionSummaryResult | undefined {
    const existingUpdate = this.db
      .prepare(
        `SELECT session_id, mode, summary AS entry, resulting_summary <> '' AS kept_copies
         FROM session_summary_updates WHERE idempotency_key = ?`,
      )
      .get(input.idempotencyKey) as
      { session_id: string; mode: "replace" | "append"; entry: string; kept_copies: number } | undefined;
    if (!existingUpdate) return undefined;
    const logged = readUpdateLogEntry(existingUpdate.entry, existingUpdate.kept_copies === 1);
    const verdict =
      existingUpdate.session_id !== input.sessionId || existingUpdate.mode !== mode
        ? "conflict"
        : replayVerdict(logged, fingerprint, legacyRequest);
    if (verdict !== "replay") {
      return {
        outcome: "summary_update_idempotency_conflict",
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
        ...keyConflict(verdict, REASON_ZH.summaryKeyTaken),
      };
    }

    const session = this.dependencies.getSessionById(input.sessionId);
    if (!session) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }
    return {
      outcome: "summary_updated",
      duplicate: true,
      // The Session as it is now; the counts and the warning are the ones the write earned when it was made.
      session,
      idempotencyKey: input.idempotencyKey,
      mode,
      appliedSummary: session.summary,
      maskedRequest: printed.value,
      redactions: logged?.redactions ?? printed.redactions,
      ...(logged?.warnings ? { privateTagWarnings: logged.warnings } : {}),
      ...(source === "agent" && printed.value === session.summary
        ? toldAgain(this.db, input.sessionId, readTextMarks(this.db, input.sessionId), ["summary"])
        : {}),
    };
  }

  /** The summary update as this operation masks it, for a Session that takes one; or the answer that refuses it. */
  private admitSummaryUpdate(
    input: UpdateSessionSummaryInput,
  ): Admission<AskedSummaryUpdate, UpdateSessionSummaryResult> {
    const session = this.writeAdmission(input.sessionId);
    if ("refused" in session) return session;
    const mode = input.mode ?? "replace";
    const sent = input.summary.trim();
    if (!sent) {
      throw new Error("Session summary must not be empty.");
    }
    // A replace sends the field whole: the text the field will hold is the text sent, so whether each selected range
    // is one whole block is read off the request alone.
    let sentBlocks: SelectedByField | undefined;
    if (mode === "replace") {
      const checked = selectedBlocks(input.privateSelection, new Map([["summary", sent]]), "summary");
      if ("reason" in checked) return { refused: this.selectionRejected(input, checked.reason) };
      sentBlocks = checked.blocks;
    }
    // The request as this operation masks it, on its own: what tells it from another request under the key.
    const printed = mode === "append" ? redactNewText(sent) : redactUpdatedText(sent, sentBlocks?.get("summary"));
    const fingerprint = requestFingerprint([
      "summary",
      mode,
      printed.value,
      printedSelection(input.privateSelection, "summary"),
    ]);
    const legacyRequest = input.privateSelection ? undefined : redactText(sent).value;
    return { found: { project: session.found.project, mode, sent, sentBlocks, fingerprint, legacyRequest, printed } };
  }

  /** A selection the request itself makes wrong, with the version the Session is at. */
  private selectionRejected(
    { sessionId, idempotencyKey }: { sessionId: string; idempotencyKey: string },
    reason: PrivateSelectionRejectedResult["reason"],
  ): PrivateSelectionRejectedResult {
    return privateSelectionRejected(sessionId, idempotencyKey, reason, readSessionRevision(this.db, sessionId) ?? "");
  }

  public updateSessionSummary(input: UpdateSessionSummaryInput, source: TextSource): UpdateSessionSummaryResult {
    const admit = () => this.admitSummaryUpdate(input);
    const replay = (asked: AskedSummaryUpdate) => this.repeatedSummaryUpdate(input, asked.mode, asked, source);
    return runSessionWrite(this.db, input.sessionId, (checked) =>
      writeAdmitted(
        this.db,
        admit,
        replay,
        checked((asked): UpdateSessionSummaryResult => {
          const { project, mode, sent, sentBlocks, fingerprint, printed } = asked;
          const createdAt = nowIso();
          const dateContent = holdSessionContent(this.db, input.sessionId);
          const applied = this.applySummary(input, mode, sent, sentBlocks, project.id, createdAt, { source });
          if (applied.refused) return applied.refused;
          hideSessionCopies(this.db, input.sessionId, applied.hidden);
          dateContent(createdAt);
          const privateTagWarnings = privateTagWarningsOf(applied.tags, mode === "append" ? "new" : "update");
          this.db
            .prepare(
              `INSERT INTO session_summary_updates (
             id, session_id, idempotency_key, mode, summary, previous_summary, resulting_summary, created_at
           ) VALUES (@id, @sessionId, @idempotencyKey, @mode, @summary, '', '', @createdAt)`,
            )
            .run({
              id: randomUUID(),
              sessionId: input.sessionId,
              idempotencyKey: input.idempotencyKey,
              mode,
              summary: updateLogEntryOf({
                fingerprint,
                redactions: applied.redactions,
                ...(privateTagWarnings ? { warnings: privateTagWarnings } : {}),
              }),
              createdAt,
            });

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
            previousSummary: applied.previousSummary,
            appliedSummary: applied.appliedSummary,
            maskedRequest: printed.value,
            redactions: applied.redactions,
            ...(privateTagWarnings ? { privateTagWarnings } : {}),
            ...applied.effects,
          };
        }),
      ),
    );
  }

  /**
   * Inside the write transaction: stores a title the write sends whole in place of the stored one, and the note that
   * keeps the earlier title. Both writes that call it have read the Session in this same immediate transaction, which
   * holds the write lock, so the row is there.
   */
  private applyTitle(
    sessionId: string,
    projectId: string,
    sent: string,
    selected: SelectedByField,
    source: TextSource,
    updatedAt: string,
  ) {
    const current = this.db
      .prepare("SELECT id, title, request_fingerprint FROM sessions WHERE id = ?")
      .get(sessionId) as unknown as MarkedRow & { id: string; title: string };
    const applied = redactUpdatedText(sent, selected.get("title"));
    const title = applied.value;
    const duplicate = current.title === title;
    const hidden = hiddenBlocks("title", [sent], selected.get("title"));
    let redactions = applied.redactions;
    let effects = duplicate && source === "agent" ? toldAgain(this.db, sessionId, textMarksIn(current), ["title"]) : {};
    if (!duplicate) {
      const next = unhidden(sent, applied, hidden);
      const change = { field: "title", previous: current.title, next, noted: true };
      effects = keepReplacedText(this.db, current, [change], source, updatedAt);
      // The note copies two values already stored or about to be: each stays its own string of the details, and the
      // summary names no title, so no stored string is put together from both. A copy authorises nothing.
      const eventDetails = redactStoredValue(
        { field: "title", previous: current.title, next: title, source },
        storedShape("work_events", "details_json"),
      );
      redactions = combineRedactionSummaries(applied.redactions, eventDetails.redactions);
      this.db
        .prepare("UPDATE sessions SET title = ?, redaction_count = redaction_count + ? WHERE id = ?")
        .run(title, redactions.total, sessionId);
      insertEvent(
        this.db,
        sessionId,
        serverFact({
          type: "note",
          summary: "標題已更新。",
          details: keptCopy(eventDetails.value as Record<string, unknown>),
          occurredAt: updatedAt,
        }),
        updatedAt,
      );
      this.touchSession(sessionId, updatedAt);
      this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(updatedAt, projectId);
    }
    return {
      duplicate,
      previousTitle: current.title,
      redactions,
      tags: [{ path: "title", unclosed: applied.unclosed, stray: applied.stray }],
      hidden,
      effects,
    };
  }

  public updateSessionTitle(input: UpdateSessionTitleInput, source: TextSource): UpdateSessionTitleResult {
    const admit = () => this.writeAdmission(input.sessionId);
    return runSessionWrite(this.db, input.sessionId, (checked) =>
      writeAdmitted(
        this.db,
        admit,
        UNDER_LOCK,
        checked(({ project }): UpdateSessionTitleResult => {
          const sent = input.title.trim();
          if (!sent) {
            throw new Error("Session title must not be empty.");
          }

          const at = nowIso();
          const dateContent = holdSessionContent(this.db, input.sessionId);
          const applied = this.applyTitle(input.sessionId, project.id, sent, new Map(), source, at);
          dateContent(at);
          const session = this.dependencies.getSessionById(input.sessionId);
          if (!session) {
            throw new Error("Session title was updated but the Session could not be loaded.");
          }
          const privateTagWarnings = privateTagWarningsOf(applied.tags, "update");
          return {
            outcome: "title_updated",
            duplicate: applied.duplicate,
            session,
            previousTitle: applied.previousTitle,
            redactions: applied.redactions,
            ...(privateTagWarnings ? { privateTagWarnings } : {}),
            ...applied.effects,
          };
        }),
      ),
    );
  }
  /**
   * Inside the write transaction: stores the work summary a request's sections make with the stored ones, and what is
   * derived from it (decision rows, outstanding items), which copy the values stored. The sections sent replace the
   * stored ones whole, so nothing in them is authorised but the blocks selected; the sections not sent keep their
   * stored items. The document is one stored field, read by the content rules as export reads it.
   */
  private applyWorkSummary(
    sessionId: string,
    projectId: string,
    sentPatch: Partial<WorkSummarySections>,
    decisionInputs: ReturnType<typeof normalizeWorkSummaryDecisions> | undefined,
    selected: SelectedByField,
    source: TextSource,
    createdAt: string,
  ) {
    const held = this.readSessionRow(sessionId);
    if (!held) return undefined;
    const storedWorkSummary = parseWorkSummarySections(held.work_summary_json);
    const merged = mergeWorkSummary(storedWorkSummary, sentPatch);
    const appliedResult = redactUpdatedValue(merged, undefined, selectedUnder(selected, "workSummary."));
    const appliedWorkSummary = appliedResult.value;
    const redactions = appliedResult.redactions;
    const under = selectedUnder(selected, "workSummary.");
    const hidden = [...under].flatMap(([key, blocks]) =>
      hiddenBlocks(
        `workSummary.${key}` as PrivateSelectionField,
        (merged as unknown as Record<string, string[]>)[key] ?? [],
        blocks,
      ),
    );
    // The document with nothing selected: what each item was before this write hid anything in it.
    const asSent = hidden.length > 0 ? redactUpdatedValue(merged).value : appliedWorkSummary;
    const changes = sectionChanges(storedWorkSummary, asSent);
    const effects = keepReplacedText(this.db, held, changes, source, createdAt);
    this.db
      .prepare("UPDATE sessions SET work_summary_json = ?, redaction_count = redaction_count + ? WHERE id = ?")
      .run(JSON.stringify(appliedWorkSummary), redactions.total, sessionId);
    if (decisionInputs) {
      const persistedDecisions: SessionDecisionDraft[] = decisionInputs.map((decision, position) => ({
        ...decision,
        text: appliedWorkSummary.decisions[position] ?? decision.text,
        asSent: asSent.decisions[position] ?? decision.text,
      }));
      replaceSessionDecisions(this.db, sessionId, projectId, persistedDecisions, replacesDecisions(effects));
    }
    alignSessionDecisionTexts(this.db, sessionId, appliedWorkSummary.decisions);
    const { summary: outstandingSummary, gained } = this.dependencies.syncOutstandingItems(
      sessionId,
      projectId,
      appliedWorkSummary.nextSteps,
      source,
      sessionId,
      createdAt,
      asSent.nextSteps,
    );
    const toldBefore = toldDecisions(this.db, sessionId);
    storeDecisionsLeft(this.db, sessionId, gained, decisionInputs);
    this.touchSession(sessionId, createdAt);
    this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(createdAt, projectId);
    return {
      previousWorkSummary: storedWorkSummary ? redactStoredValue(storedWorkSummary).value : undefined,
      appliedWorkSummary,
      redactions,
      hidden,
      // The warning is for what this write sent: a section it did not send holds what earlier writes stored.
      tags: prefixed(
        "workSummary",
        appliedResult.tags.filter((tag) => Object.hasOwn(sentPatch, tag.path)),
      ),
      outstandingSummary,
      toldBefore,
      effects,
    };
  }

  /** The open items off the list, told to an Agent that sent one. */
  private leftOpen(session: WorkSessionRecord, sent: Partial<WorkSummarySections>): { leftOpen?: ItemsLeftOpen } {
    const leftOpen = sent.nextSteps && this.dependencies.openOffList(session.id, session.projectId);
    return leftOpen ? { leftOpen } : {};
  }

  /** What a key that was used before answers: the update it made, or a conflict when it names another request. */
  private repeatedWorkSummaryUpdate(
    input: UpdateSessionWorkSummaryInput,
    mode: WorkSummaryUpdateMode,
    { fingerprint, legacyRequest, printed }: AskedUpdate<Partial<WorkSummarySections>>,
    source: TextSource,
  ): UpdateSessionWorkSummaryResult | undefined {
    const existingUpdate = this.db
      .prepare(
        `SELECT session_id, mode, work_summary_json AS entry
         FROM session_work_summary_updates
         WHERE idempotency_key = ?`,
      )
      .get(input.idempotencyKey) as { session_id: string; mode: "replace" | "patch"; entry: string } | undefined;
    if (!existingUpdate) return undefined;
    const logged = readUpdateLogEntry(existingUpdate.entry);
    const verdict =
      existingUpdate.session_id !== input.sessionId || existingUpdate.mode !== mode
        ? "conflict"
        : replayVerdict(logged, fingerprint, legacyRequest);
    if (verdict !== "replay") {
      return {
        outcome: "work_summary_update_idempotency_conflict",
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
        ...keyConflict(verdict, REASON_ZH.workSummaryKeyTaken),
      };
    }

    const session = this.dependencies.getSessionById(input.sessionId);
    const appliedWorkSummary = session?.workSummary;
    if (!session || !appliedWorkSummary) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }
    return {
      outcome: "work_summary_updated",
      duplicate: true,
      // The Session as it is now; the counts and the warning are the ones the write earned when it was made.
      session,
      idempotencyKey: input.idempotencyKey,
      mode,
      appliedWorkSummary,
      maskedRequest: printed.value,
      redactions: logged?.redactions ?? printed.redactions,
      ...(logged?.warnings ? { privateTagWarnings: logged.warnings } : {}),
      ...(source === "agent"
        ? {
            ...toldAgain(
              this.db,
              input.sessionId,
              readTextMarks(this.db, input.sessionId),
              sectionsAsSent(printed.value, appliedWorkSummary),
            ),
            ...this.leftOpen(session, printed.value),
          }
        : {}),
      ...decisionQuestions(this.db, input.sessionId, {
        entries: input.workSummary.decisions,
        words: printed.value.decisions,
        changedFiles: session.changedFiles,
      }),
    };
  }

  /** The work summary update as this operation masks it, for a Session that takes one; or the answer that refuses it. */
  private admitWorkSummaryUpdate(
    input: UpdateSessionWorkSummaryInput,
  ): Admission<AskedWorkSummaryUpdate, UpdateSessionWorkSummaryResult> {
    const session = this.writeAdmission(input.sessionId);
    if ("refused" in session) return session;
    const { project } = session.found;
    const mode = input.mode ?? "replace";
    const { decisionInputs, sentPatch } = sentWorkSummary(input.workSummary, mode);
    // Each section sent replaces the stored one whole: the text it will hold is the text sent.
    const checked = selectedBlocks(input.privateSelection, workSummaryTexts(sentPatch));
    if ("reason" in checked) return { refused: this.selectionRejected(input, checked.reason) };
    const withOrigins = (masked: Partial<WorkSummarySections>) => ({
      ...masked,
      ...(decisionInputs
        ? {
            decisions: decisionInputs.map((entry, position) => ({
              ...entry,
              text: masked.decisions?.[position] ?? entry.text,
            })),
          }
        : {}),
    });
    // The request as this operation masks it, on its own: what tells it from another request under the key.
    const printed = redactUpdatedValue(sentPatch, undefined, selectedUnder(checked.blocks, "workSummary."));
    const fingerprint = requestFingerprint([
      "workSummary",
      mode,
      withOrigins(printed.value),
      printedSelection(input.privateSelection),
    ]);
    const legacyRequest = input.privateSelection
      ? undefined
      : JSON.stringify(withOrigins(redactValue(sentPatch).value));
    const leavesTags = leavesTagsAsText(input.privateSelection, printed.tags);
    const { blocks } = checked;
    return {
      found: { project, mode, sentPatch, decisionInputs, blocks, leavesTags, fingerprint, legacyRequest, printed },
    };
  }

  public updateSessionWorkSummary(
    input: UpdateSessionWorkSummaryInput,
    source: TextSource,
  ): UpdateSessionWorkSummaryResult {
    const admit = () => this.admitWorkSummaryUpdate(input);
    const replay = (asked: AskedWorkSummaryUpdate) => this.repeatedWorkSummaryUpdate(input, asked.mode, asked, source);
    const result = runSessionWrite(this.db, input.sessionId, (checked) =>
      writeAdmitted(
        this.db,
        admit,
        replay,
        checked((asked): UpdateSessionWorkSummaryResult => {
          const { project, mode, sentPatch, decisionInputs, blocks, fingerprint, printed } = asked;
          const revision = readSessionRevision(this.db, input.sessionId)!;
          if (input.privateSelection && input.privateSelection.baseVersion !== revision) {
            return privateSelectionRejected(input.sessionId, input.idempotencyKey, "stale_version", revision);
          }
          if (asked.leavesTags) {
            return privateSelectionRejected(input.sessionId, input.idempotencyKey, "version_required", revision);
          }
          const createdAt = nowIso();
          const dateContent = holdSessionContent(this.db, input.sessionId);
          const applied = this.applyWorkSummary(
            input.sessionId,
            project.id,
            sentPatch,
            decisionInputs,
            blocks,
            source,
            createdAt,
          );
          if (!applied) {
            return { outcome: "not_found", sessionId: input.sessionId };
          }
          hideSessionCopies(this.db, input.sessionId, applied.hidden);
          dateContent(createdAt);
          const privateTagWarnings = privateTagWarningsOf(applied.tags, "update");
          this.db
            .prepare(
              `INSERT INTO session_work_summary_updates (
             id, session_id, idempotency_key, mode, work_summary_json, previous_work_summary_json, resulting_work_summary_json, created_at
           ) VALUES (@id, @sessionId, @idempotencyKey, @mode, @workSummary, '{}', '{}', @createdAt)`,
            )
            .run({
              id: randomUUID(),
              sessionId: input.sessionId,
              idempotencyKey: input.idempotencyKey,
              mode,
              workSummary: updateLogEntryOf({
                fingerprint,
                redactions: applied.redactions,
                ...(privateTagWarnings ? { warnings: privateTagWarnings } : {}),
              }),
              createdAt,
            });

          const session = this.dependencies.getSessionById(input.sessionId);
          if (!session) {
            throw new Error("Session workSummary was updated but could not be loaded.");
          }
          const outstandingSummary = applied.outstandingSummary;
          return {
            outcome: "work_summary_updated",
            duplicate: false,
            session,
            idempotencyKey: input.idempotencyKey,
            mode,
            ...(applied.previousWorkSummary ? { previousWorkSummary: applied.previousWorkSummary } : {}),
            appliedWorkSummary: applied.appliedWorkSummary,
            maskedRequest: printed.value,
            redactions: applied.redactions,
            ...(privateTagWarnings ? { privateTagWarnings } : {}),
            ...(syncChangedItems(outstandingSummary) ? { outstandingItems: outstandingSummary } : {}),
            ...applied.effects,
            ...(source === "agent" ? this.leftOpen(session, sentPatch) : {}),
            ...decisionQuestions(this.db, input.sessionId, {
              entries: input.workSummary.decisions,
              words: applied.appliedWorkSummary.decisions,
              changedFiles: session.changedFiles,
              toldBefore: applied.toldBefore,
            }),
          };
        }),
      ),
    );
    if (result.outcome === "work_summary_updated" && !result.duplicate && input.workSummary.nextSteps) {
      const nextStepsWarnings = findTransientNextSteps(result.appliedWorkSummary.nextSteps);
      if (nextStepsWarnings) result.nextStepsWarnings = nextStepsWarnings;
    }
    return result;
  }

  /** What a save under this key already answers: the save it made, or a conflict when it names another request. */
  private repeatedSave(input: SaveSessionEditsInput, fingerprint: string): SaveSessionEditsResult | undefined {
    const existing = this.db
      .prepare(
        `SELECT session_id, summary AS entry, resulting_summary <> '' AS kept_copies
             FROM session_summary_updates WHERE idempotency_key = ?`,
      )
      .get(input.idempotencyKey) as { session_id: string; entry: string; kept_copies: number } | undefined;
    if (!existing) return undefined;
    const logged = readUpdateLogEntry(existing.entry, existing.kept_copies === 1);
    const session = this.dependencies.getSessionById(input.sessionId);
    if (existing.session_id !== input.sessionId || logged?.fingerprint !== fingerprint || !session) {
      return {
        outcome: "session_edits_idempotency_conflict",
        sessionId: input.sessionId,
        idempotencyKey: input.idempotencyKey,
        // A row with no print is of a summary update of an earlier version, which no save can repeat.
        ...keyConflict("conflict", REASON_ZH.editsKeyTaken),
      };
    }
    return {
      outcome: "session_edits_saved",
      duplicate: true,
      session,
      idempotencyKey: input.idempotencyKey,
      ...(logged.redactions ? { redactions: logged.redactions } : {}),
      ...(logged.warnings ? { privateTagWarnings: logged.warnings } : {}),
    };
  }

  /**
   * One save of a Session's text from an editor, as one transaction: every part given is stored, or none is. A part
   * sends its field whole, so nothing in it is authorised but the blocks selected; a save that only selects sends the
   * field as it stands. The selection is read against the Session's revision inside the transaction, before any
   * write. A refusal leaves the Session, its outstanding items, decision rows, events, revision and the key as they
   * were. The key is kept with the summary updates, which is the ledger of text update requests.
   */
  public saveSessionEdits(input: SaveSessionEditsInput, source: TextSource): SaveSessionEditsResult {
    const row = this.db.prepare("SELECT project_id FROM sessions WHERE id = ?").get(input.sessionId) as
      { project_id: string } | undefined;
    if (!row) {
      return { outcome: "not_found", sessionId: input.sessionId };
    }
    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision?.allowed || !decision.project) {
      return refusal(decision, { sessionId: input.sessionId });
    }
    const project = decision.project;
    const title = input.title?.trim();
    const summary = input.summary?.trim();
    if (input.title !== undefined && !title) throw new Error("Session title must not be empty.");
    if (input.summary !== undefined && !summary) throw new Error("Session summary must not be empty.");
    const decisionInputs = Array.isArray(input.workSummary?.decisions)
      ? normalizeWorkSummaryDecisions(input.workSummary.decisions)
      : undefined;
    const sentPatch = input.workSummary ? normalizeWorkSummaryPatch(input.workSummary) : undefined;
    const verification = input.verification ? normalizeVerification(input.verification) : undefined;
    const texts = new Map<PrivateSelectionField, string>([
      ...(title ? ([["title", title]] as const) : []),
      ...(summary ? ([["summary", summary]] as const) : []),
      ...(sentPatch ? workSummaryTexts(sentPatch) : []),
      ...(verification ? verificationTexts(verification) : []),
    ]);
    const selection: PrivateSelection | undefined = input.privateBlocks?.length
      ? { baseVersion: input.baseVersion, blocks: input.privateBlocks }
      : undefined;
    const checked = selectedBlocks(selection, texts);
    if ("reason" in checked) {
      return this.selectionRejected(input, checked.reason);
    }
    const selected = checked.blocks;
    // Each part as this operation masks it, on its own: what tells this save from another under the key.
    const printedParts = [
      title ? redactUpdatedText(title, selected.get("title")) : undefined,
      summary ? redactUpdatedText(summary, selected.get("summary")) : undefined,
      sentPatch ? redactUpdatedValue(sentPatch, undefined, selectedUnder(selected, "workSummary.")) : undefined,
      verification
        ? redactUpdatedValue(
            verification,
            storedShape("sessions", "verification_json"),
            selectedUnder(selected, "verification."),
          )
        : undefined,
    ];
    const fingerprint = requestFingerprint([
      "save",
      printedParts.map((part) => part?.value ?? null),
      decisionInputs?.map(({ origin, left }) => originAndLeft(origin, left)) ?? null,
      input.baseVersion,
      printedSelection(selection),
    ]);

    const asked = { decision, identity: { sessionId: input.sessionId } };
    const admit = () => admitting(this.db, asked, () => readSessionRevision(this.db, input.sessionId));
    const replay = ({ read }: { read: string | undefined }) =>
      read === undefined ? undefined : this.repeatedSave(input, fingerprint);
    return runSessionWrite(this.db, input.sessionId, (checked) =>
      writeAdmitted(
        this.db,
        admit,
        replay,
        checked(({ read: revision }): SaveSessionEditsResult => {
          if (revision === undefined) return { outcome: "not_found", sessionId: input.sessionId };
          // Every save is made against the Session its editor showed, with or without a selection: what the editor
          // holds of a Session written since then is older text, and saving it would put that text back.
          if (input.baseVersion !== revision) {
            return {
              outcome: "session_edits_stale",
              sessionId: input.sessionId,
              idempotencyKey: input.idempotencyKey,
              currentVersion: revision,
              message:
                "The Session was written since this editor read it. Nothing was stored. Read the Session again and make the edit on what it holds now.",
            };
          }
          const at = nowIso();
          const dateContent = holdSessionContent(this.db, input.sessionId);
          const tags: UnpairedTags[] = [];
          const counts: RedactionSummary[] = [];
          const hidden: HiddenBlock[] = [];
          if (title) {
            const applied = this.applyTitle(input.sessionId, project.id, title, selected, source, at);
            hidden.push(...applied.hidden);
            tags.push(...applied.tags);
            counts.push(applied.redactions);
          }
          if (summary) {
            // A replace through the Web editor carries no selection of its own and is already made against the version
            // the editor read, so no refusal can come back: the answers that hold one are the ones that name a stale
            // version or a missing Session, and both were checked above in this transaction.
            const applied = this.applySummary(
              { sessionId: input.sessionId, idempotencyKey: input.idempotencyKey, summary },
              "replace",
              summary,
              selected,
              project.id,
              at,
              { source, editor: true },
            ) as Exclude<ReturnType<SessionRecordService["applySummary"]>, { refused: object }>;
            hidden.push(...applied.hidden);
            tags.push(...applied.tags);
            counts.push(applied.redactions);
          }
          if (sentPatch) {
            const applied = stillThere(
              this.applyWorkSummary(input.sessionId, project.id, sentPatch, decisionInputs, selected, source, at),
            );
            hidden.push(...applied.hidden);
            tags.push(...applied.tags);
            counts.push(applied.redactions);
          }
          if (verification) {
            const applied = this.applyVerification(input.sessionId, project.id, verification, selected, source, at);
            hidden.push(...applied.hidden);
            tags.push(...applied.tags);
            if (!applied.unchanged) counts.push(applied.redactions);
          }
          // Once, after every field is written: the copies this very save made (the title note, the verification
          // history row) are among the cells read.
          hideSessionCopies(this.db, input.sessionId, hidden);
          dateContent(at);
          const redactions = combineRedactionSummaries(...counts);
          const privateTagWarnings = privateTagWarningsOf(tags, "update");
          this.db
            .prepare(
              `INSERT INTO session_summary_updates (
               id, session_id, idempotency_key, mode, summary, previous_summary, resulting_summary, created_at
             ) VALUES (@id, @sessionId, @idempotencyKey, 'replace', @entry, '', '', @createdAt)`,
            )
            .run({
              id: randomUUID(),
              sessionId: input.sessionId,
              idempotencyKey: input.idempotencyKey,
              entry: updateLogEntryOf({
                fingerprint,
                redactions,
                ...(privateTagWarnings ? { warnings: privateTagWarnings } : {}),
              }),
              createdAt: at,
            });
          const session = stillThere(this.dependencies.getSessionById(input.sessionId));
          return {
            outcome: "session_edits_saved",
            duplicate: false,
            session,
            idempotencyKey: input.idempotencyKey,
            redactions,
            ...(privateTagWarnings ? { privateTagWarnings } : {}),
          };
        }),
      ),
    );
  }

  /**
   * Clears the stored replies past their retention. It never waits for the write lock: the API runs it on its event loop,
   * where a wait would hold every request, and what one run leaves the next one an hour later clears.
   */
  public pruneWorkSummaryUpdateHistory(
    now = new Date(),
    retentionDays = WORK_SUMMARY_UPDATE_REPLAY_RETENTION_DAYS,
  ): number {
    const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const result = withoutBusyWait(this.db, () =>
      runImmediateTransaction(this.db, () =>
        this.db
          .prepare(
            `UPDATE session_work_summary_updates
           SET previous_work_summary_json = '{}', resulting_work_summary_json = '{}'
           WHERE created_at < ?
             AND (previous_work_summary_json != '{}' OR resulting_work_summary_json != '{}')`,
          )
          .run(cutoff),
      ),
    );
    return Number(result.changes);
  }

  /** `admitted` is the project of the Session, where the caller's snapshot has read it as tracked. */
  public getSessionDetail(sessionId: string, admitted?: ProjectRecord): SessionDetail | undefined {
    const row = this.db
      .prepare(
        `SELECT ${sessionColumns("s", ["change_seq"])}, ${PROJECT_NAME_SQL("s")} AS project_name
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
         WHERE s.id = ?`,
      )
      .get(sessionId) as SessionRow | undefined;
    if (!row) {
      return undefined;
    }

    const project = admitted ?? this.dependencies.getProjectById(row.project_id);
    if (!project || project.status !== "tracked") {
      return undefined;
    }

    const events = this.db.prepare(SESSION_PART_SQL.events).all(sessionId) as EventRow[];
    const snapshots = this.db.prepare(SESSION_PART_SQL.rawSnapshots).all(sessionId) as SnapshotRow[];
    const evidence = this.db.prepare(SESSION_PART_SQL.evidence).all(sessionId) as EvidenceRow[];
    const knowledge = this.db.prepare(SESSION_PART_SQL.knowledge).all(sessionId) as KnowledgeRow[];
    const decisions = this.db.prepare(SESSION_PART_SQL.decisions).all(sessionId) as SessionDecisionDbRow[];

    const scans: PendingCompleteness[] = [];
    const trusted = this.dependencies.withKnowledgeTrustMany(knowledge.map(toKnowledge), scans);
    return {
      // The detail is what an editor shows and an Agent reads before a write: it carries what the write is made against.
      session:
        row.change_seq === undefined
          ? toSession(row)
          : { ...toSession(row), writeRevision: sessionRevision(readConnectionDatabaseId(this.db), row.change_seq) },
      project,
      events: events.map(toEvent),
      rawSnapshots: snapshots.map(toSnapshot),
      evidence: evidence.map(toEvidence),
      knowledge: trusted,
      ...(scans[0] ? { completeness: scans[0] } : {}),
      decisions: decisions.map(toSessionDecision),
      links: this.getSessionLinks(sessionId),
      diagrams: this.dependencies.listDiagrams(sessionId),
      verificationHistory: (
        this.db.prepare(SESSION_PART_SQL.verificationHistory).all(sessionId) as VerificationUpdateRow[]
      ).map(toVerificationUpdate),
      voidHistory: (this.db.prepare(SESSION_PART_SQL.voidHistory).all(sessionId) as VoidAuditRow[]).map(toVoidAudit),
    };
  }

  /** Whether a write of this Session is accepted: its project, or the answer that refuses it. */
  public writeAdmission(sessionId: string): SessionAdmission {
    const row = this.db.prepare("SELECT project_id, voided_at FROM sessions WHERE id = ?").get(sessionId) as
      { project_id: string; voided_at: string | null } | undefined;
    if (!row) return { refused: { outcome: "not_found", sessionId } };
    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision.allowed) return { refused: refusal(decision, { sessionId }) };
    return { found: { project: decision.project, voided: Boolean(row.voided_at) } };
  }

  public setSessionVoid(input: SetSessionVoidInput): SetSessionVoidResult {
    const admit = () => this.writeAdmission(input.sessionId);
    return writeAdmitted(this.db, admit, UNDER_LOCK, ({ project, voided }): SetSessionVoidResult => {
      const projectId = project.id;
      const reasonResult = redactText(requireVoidReason(input.voided, input.reason) ?? "");
      const reason = reasonResult.value || undefined;
      const duplicate = voided === input.voided;
      let conventions: SessionSideEffects = {};
      if (!duplicate) {
        const occurredAt = nowIso();
        const dateContent = holdSessionContent(this.db, input.sessionId);
        this.touchSession(input.sessionId, occurredAt);
        this.db
          .prepare(
            `UPDATE sessions SET voided_at = ?, void_reason = ?, redaction_count = redaction_count + ?,
               ${receiptRevisionAssignment(`? IS NULL AND ${sessionNotInProgressSql("")}`, "completed_at")}
             WHERE id = ?`,
          )
          .run(
            input.voided ? occurredAt : null,
            input.voided ? (reason ?? null) : null,
            reasonResult.redactions.total,
            input.voided ? occurredAt : null,
            input.sessionId,
          );
        dateContent(occurredAt);
        this.insertVoidAudit("session", input.sessionId, input.sessionId, projectId, input.voided, reason, occurredAt);
        conventions = conventionEffects(
          withdrawConventionsInDoubt(this.db, reportedKnowledgeIds(this.db, [input.sessionId]), occurredAt),
          input.voided ? lostConventionsOf(this.db, input.sessionId) : [],
        );
        this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(occurredAt, projectId);
      }
      const session = this.dependencies.getSessionById(input.sessionId);
      if (!session) {
        throw new Error("Session void state was updated but the Session could not be loaded.");
      }
      return {
        outcome: "session_void_updated",
        duplicate,
        session,
        redactions: reasonResult.redactions,
        ...conventions,
        ...(input.voided ? { outstandingItems: sessionVoidItems(this.db, input.sessionId) } : {}),
      };
    });
  }

  public setEvidenceVoid(input: SetEvidenceVoidInput): SetEvidenceVoidResult {
    const row = this.db
      .prepare(`SELECT ${evidenceColumns("e")} FROM evidence e WHERE e.id = ?`)
      .get(input.evidenceId) as EvidenceRow | undefined;
    if (!row) {
      return { outcome: "not_found", evidenceId: input.evidenceId };
    }
    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision.allowed || !decision.project) {
      return refusal(decision, { evidenceId: input.evidenceId });
    }
    const projectId = decision.project.id;
    const reasonResult = redactText(requireVoidReason(input.voided, input.reason) ?? "");
    const reason = reasonResult.value || undefined;
    const asked = { decision, identity: { evidenceId: input.evidenceId } };
    return writeFor(this.db, asked, UNDER_LOCK, (): SetEvidenceVoidResult => {
      const current = this.db
        .prepare(`SELECT ${evidenceColumns("e")} FROM evidence e WHERE e.id = ?`)
        .get(input.evidenceId) as EvidenceRow | undefined;
      if (!current) {
        return { outcome: "not_found", evidenceId: input.evidenceId };
      }
      const duplicate = Boolean(current.voided_at) === input.voided;
      if (!duplicate) {
        // The row and its audit record take the time of this version; the work was written now.
        const now = nowIso();
        const changedAt = advancedAtSql("evidence", "@now");
        const { state_changed_at: occurredAt } = this.db
          .prepare(
            `UPDATE evidence SET voided_at = CASE WHEN @voided THEN ${changedAt} END, void_reason = @reason,
               state_changed_at = ${changedAt}
             WHERE id = @id RETURNING state_changed_at`,
          )
          .get({
            now,
            voided: input.voided ? 1 : 0,
            reason: input.voided ? (reason ?? null) : null,
            id: input.evidenceId,
          }) as { state_changed_at: string };
        this.db
          .prepare("UPDATE sessions SET redaction_count = redaction_count + ? WHERE id = ?")
          .run(reasonResult.redactions.total, row.session_id);
        this.insertVoidAudit("evidence", input.evidenceId, row.session_id, projectId, input.voided, reason, occurredAt);
        this.touchSession(row.session_id, now);
        this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, projectId);
      }
      const updated = this.db
        .prepare(`SELECT ${evidenceColumns("e")} FROM evidence e WHERE e.id = ?`)
        .get(input.evidenceId) as EvidenceRow;
      return {
        outcome: "evidence_void_updated",
        duplicate,
        evidence: toEvidence(updated),
        redactions: reasonResult.redactions,
      };
    });
  }

  /**
   * The same observation, told right: the record keeps its id and reference, and a note of its Session keeps the text it
   * had and why that was voided. The caller holds the write lock and has checked the project.
   */
  public correctVoidedEvidence(current: EvidenceRow, summary: string, redactions: RedactionSummary): EvidenceRecord {
    const sessionId = current.session_id;
    // The row, its audit record and its note take the time of this version; the work was written now.
    const now = nowIso();
    const row = this.db
      .prepare(
        `UPDATE evidence SET summary = @summary, voided_at = NULL, void_reason = NULL,
           state_changed_at = ${advancedAtSql("evidence", "@now")} WHERE id = @id RETURNING ${evidenceColumns("evidence")}, state_changed_at`,
      )
      .get({ now, summary, id: current.id }) as unknown as EvidenceRow & {
      state_changed_at: string;
    };
    const occurredAt = row.state_changed_at;
    this.insertVoidAudit("evidence", row.id, sessionId, row.project_id, false, undefined, occurredAt);
    // As for a title: the summary of the note names no text, so a report never quotes the voided one.
    const details = redactStoredValue(
      {
        field: EVIDENCE_SUMMARY_FIELD,
        evidenceId: row.id,
        previous: current.summary,
        next: row.summary,
        voidReason: current.void_reason,
      },
      storedShape("work_events", "details_json"),
    );
    insertEvent(
      this.db,
      sessionId,
      serverFact({
        type: "note",
        summary: "證據摘要已更正。",
        details: keptCopy(details.value as Record<string, unknown>),
        occurredAt,
      }),
      occurredAt,
    );
    this.db
      .prepare("UPDATE sessions SET redaction_count = redaction_count + ? WHERE id = ?")
      .run(redactions.total + details.redactions.total, sessionId);
    this.touchSession(sessionId, now);
    this.db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, row.project_id);
    return toEvidence(row);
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
