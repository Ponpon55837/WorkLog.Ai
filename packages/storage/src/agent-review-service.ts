import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  AGENT_REVIEW_KNOWLEDGE_OUTCOMES,
  PROJECT_DATA_EXPORT_COLUMNS,
  AGENT_ANSWER_CHARACTERS,
  SERVER_STATUS_RESERVE,
  KEYSET_CURSOR_SHAPES,
  addedLength,
  answerFrameLength,
  clipToJsonWidth,
  combineCompleteness,
  COMPLETE,
  itemWeight,
  serializedLength,
  widestCompleteness,
  type Completeness,
  type ScanCompleteness,
  isWorkableStatus,
  withShownProjectName,
  type CellValue,
  type CopiedListField,
  type StoredValueUnreadableResult,
  type Unreadable,
  decode,
} from "@work-intelligence/core";
import { REVIEW_CONTEXT_PAGE_LIMIT } from "@work-intelligence/schema";
import type {
  AgentReviewContext,
  AgentReviewContextItem,
  AgentReviewContextQuery,
  AgentReviewContextResult,
  AgentReviewItemKind,
  AgentReviewItemOutcome,
  AgentReviewItemState,
  AgentReviewKnowledgePage,
  AgentReviewPageState,
  AgentReviewPendingListResult,
  AgentReviewRequest,
  AgentReviewRequestPage,
  AgentReviewRequestListResult,
  AgentReviewRequestQuery,
  AgentReviewRequestStatus,
  AgentReviewSessionContext,
  AgentReviewSkippedResult,
  AgentReviewUnchecked,
  AgentReviewVerdict,
  AgentReviewVerdictResult,
  AgentReviewedKnowledge,
  AgentReviewedKnowledgeListResult,
  ExistingKnowledgeOmitted,
  AgentReviewedKnowledgeQuery,
  CancelAgentReviewRequestResult,
  CreateAgentReviewRequestInput,
  CreateAgentReviewRequestResult,
  KnowledgeCandidateOverlap,
  AgentReviewKnowledgeDoubt,
  KnowledgeRecord,
  KnowledgeReview,
  KnowledgeStatus,
  AgentReviewFailure,
  OverturnAgentReviewInput,
  OverturnAgentReviewResult,
  PendingCompleteness,
  PolicyDecision,
  RecordKnowledgeInput,
  RecordKnowledgeResult,
  RedactionSummary,
  RequestAgentReviewInput,
  RequestAgentReviewResult,
  SubmitAgentReviewVerdictsInput,
  SubmitAgentReviewVerdictsResult,
  UpdateKnowledgeInput,
  UpdateKnowledgeResult,
} from "@work-intelligence/core";
import { nowIso, truncateAtCodeUnitLimit, sliceWholeCharacters } from "@work-intelligence/shared";
import {
  CANDIDATE_SELECT,
  candidateColumns,
  capExistingKnowledge,
  loadExistingKnowledge,
  WIDEST_KNOWLEDGE_OMITTED,
  toCandidate,
  type CandidateRow,
  type SelectedCandidateRow,
} from "./knowledge-candidates.js";
import {
  OVERLAP_WINDOW_ID,
  findKnowledgeCandidateOverlaps,
  overlapScansOf,
  storedOverlapsOf,
  resolveStoredOverlaps,
} from "./knowledge-candidate-overlap.js";
import { closedRequestReason, currentRequest, OPEN_STATUSES, openStatusSql } from "./request-statuses.js";
import { advancedAtSql } from "./version-rank.js";
import { createPageInfo } from "./pagination.js";
import { REASON_ZH } from "./result-reason-text.js";
import { combineRedactionSummaries, redactText } from "./secret-redaction.js";
import { redactStored, redactStoredCopy } from "./stored-json-shapes.js";
import { markWithdrawnBy, standingArchive, takenOver, type VerdictId } from "./agent-verdicts.js";
import { putBackConvention } from "./knowledge-conventions.js";
import { forkMarks } from "./knowledge-forks.js";
import { CONVENTION_WITHDRAWN_WARNING, supersession, type WithdrawnConfirmation } from "./knowledge-service.js";
import type { GaveUp } from "./read-upkeep.js";
import {
  AGENT_REVIEW_REQUESTS,
  asMarkedAt,
  failStalledRequests,
  markActive,
  readContext,
  TOLD_STATUS_SQL,
} from "./stalled-requests.js";
import { decisionColumns, readReviewStatus, toDecision, type SessionDecisionRow } from "./session-decision-service.js";
import { knowledgeColumns, toKnowledge, type KnowledgeRow } from "./session-record-codecs.js";
import { readReviewedKnowledgePage } from "./agent-reviewed-knowledge-pages.js";
import {
  knowledgeRevision,
  nextDecisionSequence,
  readEffectiveDecision,
  readKnowledgeRevision,
} from "./agent-decision-order.js";
import { lastConfirmationOf, reviewJsonOf } from "./knowledge-feedback.js";
import { SessionSources, storedSource } from "./session-source.js";
import { runReadTransaction, supplement } from "./sqlite-transaction.js";
import { readAhead } from "./change-revisions.js";
import { uncheckedOf } from "./agent-review-unchecked.js";
import { IN_DOUBT_COUNTS_SQL, type KnowledgeDoubtReader } from "./knowledge-doubt.js";
import type { LaterSessions, RecordOrigin, TrustedKnowledge as KnowledgeWithTrust } from "./knowledge-service.js";
import { flagsTold, stalenessOnce, WIDEST_LATER_CHANGE_PENDING, type StalenessOnce } from "./knowledge-staleness.js";
import { LIVE_DECISION_SQL, SOURCE_ADMITS_SQL } from "./query/validity.js";
import { runKeyset, type KeysetSpec } from "./query/keyset.js";
import { windowScan } from "./query/scan-window.js";
import { throughIndex } from "./database-schema.js";
import { readConnectionDatabaseId } from "./data-revision-cache.js";
import { byIdList, idListJson, ofProject, perTrackedProjectRow, PROJECT_NAME_SQL } from "./query/single-candidate.js";
import {
  projectOverturnedPendingDecisionsSql,
  projectPendingDecisionsSql,
  trackedPendingDecisionsSql,
} from "./query/pending-decisions.js";
import type { KnowledgePageList } from "./knowledge-page-list.js";
import { refusal, type Refusal } from "./policy-helper.js";
import { forFolder, forProject, UNDER_LOCK, writeFor, type OneProject } from "./observation-stamp.js";
import { writeWhenCurrent } from "./projector/read-gate.js";
import { settledStatus } from "./request-settlement.js";
import { CELLS } from "./stored-cells.js";
import { copiedLists } from "./unreadable-cells.js";
import { joinMarks, readFields } from "./stored-fields.js";

/** A tracked project with its counts, or, without a name, a part of the count of its Knowledge in doubt. */
interface PendingCountRow {
  id: string;
  name: string | null;
  decision_count: number;
  candidate_count: number;
  knowledge_count: number;
}

interface Dependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
  recordKnowledge(input: RecordKnowledgeInput, origin: RecordOrigin): RecordKnowledgeResult;
  updateKnowledge(input: UpdateKnowledgeInput, actor: "user" | "agent", verdictId?: VerdictId): UpdateKnowledgeResult;
  pages: Pick<KnowledgePageList, "catchUp" | "ofReview" | "waitingOf">;
  withKnowledgeTrustMany(
    items: KnowledgeRecord[],
    scans: PendingCompleteness[],
    staleness?: StalenessOnce,
  ): KnowledgeRecord[];
  trustedOnceCommitted<Answer extends KnowledgeWithTrust>(answer: Answer): Answer;
  /** Before a read of what later work changed, and outside its transaction. */
  catchUpStaleness(): GaveUp;
  doubt: Pick<KnowledgeDoubtReader, "inDoubt" | "readDoubt">;
  laterSessionsOf(
    items: readonly KnowledgeRecord[],
    scans: PendingCompleteness[],
    staleness: StalenessOnce,
    shown?: number,
  ): Map<string, LaterSessions>;
  withdrawConfirmation(
    projectId: string,
    knowledgeId: string,
    confirmedSince: string,
    verdictId: VerdictId,
  ): WithdrawnConfirmation | undefined;
}

type RequestRow = {
  id: string;
  project_id: string;
  project_name: string | null;
  status: AgentReviewRequestStatus;
  requested_at: string;
  started_at: string | null;
  completed_at: string | null;
  failure_reason: string | null;
  omitted_count: number;
  completion_pages_json: string | null;
};

type RequestCountRow = {
  request_id: string;
  item_count: number;
  decision_count: number;
  candidate_count: number;
  knowledge_count: number;
  applied_count: number;
  skipped_count: number;
  open_count: number;
};

type ItemRow = {
  id: string;
  request_id: string;
  project_id: string;
  item_kind: AgentReviewItemKind;
  item_id: string;
  source_session_id: string | null;
  position: number;
  fingerprint: string;
  submission_id: string | null;
  verdict: string | null;
  outcome: AgentReviewItemOutcome | null;
  reason: string | null;
  knowledge_id: string | null;
  decided_at: string | null;
  overturned_at: string | null;
};

type DecisionRow = SessionDecisionRow & { session_voided_at: string | null; session_completed_at: string };

type SessionRow = {
  id: string;
  title: string;
  /** One character more than an excerpt gives, to tell that it is cut. */
  summary_start: string;
  completed_at: string;
  voided_at: string | null;
  checkout: string | null;
  work_summary_json: string | null;
};

type SiblingDecisionRow = { session_id: string; id: string; text: string };

type SubmissionRow = { id: string; payload_hash: string; results_json: string };

type Completion = NonNullable<
  Extract<SubmitAgentReviewVerdictsResult, { outcome: "agent_review_verdicts_submitted" }>["completion"]
>;

/** The first pages a finished review touched, of how many (null: not known), and the state they were read in. */
interface TouchedPages {
  items: AgentReviewKnowledgePage[];
  total: number | null;
  state: Completeness;
}

type NormalizedVerdict = AgentReviewVerdict & { reason: string };

type PendingRows = {
  items: Map<string, ItemRow>;
  decisions: Map<string, DecisionRow>;
  candidates: Map<string, SelectedCandidateRow>;
  knowledge: Map<string, TrustedKnowledge>;
  /** What later work changed under each of `knowledge` that is stale. */
  later: Map<string, LaterSessions>;
  /** Why what later work says of `knowledge` may not be all; empty when it is. */
  scans: PendingCompleteness[];
  /** The items a person overturned an Agent decision of. */
  overturned: ReadonlySet<string>;
};

type TrustedKnowledge = { row: KnowledgeRow; record: KnowledgeRecord };

/** What an overturn adds to its answer besides the item itself. */
type OverturnDetail = Pick<
  Extract<OverturnAgentReviewResult, { outcome: "agent_review_overturned" }>,
  "decision" | "candidate" | "reviewedKnowledge" | "knowledge" | "duplicate"
>;
type CreatedKnowledge = NonNullable<OverturnDetail["knowledge"]>;
type UndoneVerdict = Omit<NonNullable<OverturnDetail["reviewedKnowledge"]>, "knowledge" | "completeness">;

type CurrentRows = Omit<PendingRows, "items">;
type SourceRows = Omit<CurrentRows, "overturned">;

/** The refusal of verdicts that nothing was written for. */
type IndexBehind = { reason: "index_behind"; completeness: PendingCompleteness };

type Decided =
  | { outcome: AgentReviewItemOutcome; knowledgeId?: string; redactions?: RedactionSummary; conventionWithdrawn?: true }
  | { outcome: "not_read" }
  | { outcome: "knowledge_rejected"; knowledgeOutcome: KnowledgeFailureOutcome; knowledgeReason?: string };

/** The listed outcomes are every one a refused write can have, or `knowledgeRejected` does not compile. */
type KnowledgeFailureOutcome = (typeof AGENT_REVIEW_KNOWLEDGE_OUTCOMES)[number];

type KnowledgeWriteFailure =
  | StoredValueUnreadableResult<CopiedListField>
  | Exclude<RecordKnowledgeResult, { outcome: "knowledge_recorded" }>
  | Exclude<UpdateKnowledgeResult, { outcome: "knowledge_updated" }>;

type ContextResult = Extract<AgentReviewContextResult, { outcome: "agent_review_context" }>;
/** One snapshot row's context: its item, the Sessions it cites and the overlap scans behind it. */
interface BuiltItem {
  item: AgentReviewContextItem;
  sessionIds: string[];
  scans: ScanCompleteness[];
  /** The item is not whole: it was cut to fit a page (`fit`). */
  cut?: true;
}

/** What each decision of a request overlaps, by position, and how far the comparison got. */
interface DecisionOverlaps {
  hints: ReadonlyMap<number, KnowledgeCandidateOverlap[]>;
  scan: ScanCompleteness;
}

/** Made for the first decision of a page that asks, and shared by the page's batches. */
type DecisionOverlapsOnce = () => DecisionOverlaps;

const ITEM_TABLES: Record<AgentReviewItemKind, string> = {
  knowledge: "knowledge",
  decision: "session_decisions",
  candidate: "knowledge_candidates",
};
const MAX_SNAPSHOT_ITEMS = 500;
/** One request's snapshot rows in position order, by the unique (request, position) key. */
const SNAPSHOT_ITEMS = throughIndex("sqlite_autoindex_agent_review_request_items_3", "i");
/** The columns of `ItemRow`, named so a snapshot read returns what the type says and no more. */
const SNAPSHOT_COLUMNS = `i.id, i.request_id, i.project_id, i.item_kind, i.item_id, i.source_session_id, i.position,
  i.fingerprint, i.submission_id, i.verdict, i.outcome, i.reason, i.knowledge_id, i.decided_at, i.overturned_at`;
/**
 * A request's snapshot in position order. The rows are written once, when the request opens, at positions 0..n-1, and a
 * row's position never changes (verdicts write other columns), so the key is unique and fixed: a read that follows the
 * cursor reads every item exactly once, whatever happens to the items' sources between its pages.
 */
const REVIEW_CONTEXT_ITEMS: KeysetSpec<Pick<ItemRow, "position">> = {
  ...KEYSET_CURSOR_SHAPES.reviewContext,
  class: "walk",
  columns: [{ sql: "i.position", direction: "asc", kind: "integer", read: (row) => row.position }],
  defaultLimit: REVIEW_CONTEXT_PAGE_LIMIT,
  maxLimit: REVIEW_CONTEXT_PAGE_LIMIT,
};
const MAX_COMPLETION_PAGES = 12;
const OPEN_SQL = openStatusSql("agent_review_requests");
/** Why a request was cancelled by itself: deleting Sessions left it no item, so it has no verdict to complete with. */
const NO_ITEMS_LEFT_REASON = "要審查的項目都已隨來源 Session 刪除，沒有留下任何審查結果。";
const SESSION_TITLE_LIMIT = 160;
/** The JSON text of a Session title, quotes included. */
const SESSION_TITLE_WIDTH = SESSION_TITLE_LIMIT + 2;
const SESSION_SUMMARY_LIMIT = 240;
const SESSION_OUTCOMES_SHOWN = 3;
const SESSION_OUTCOME_LIMIT = 240;
const SIBLING_DECISIONS_SHOWN = 5;
const SIBLING_DECISION_LIMIT = 240;
/** The characters of an item's fingerprint its `seen` carries. */
const SEEN_LENGTH = 16;
/** What a verdict decides on or writes: an item sent with one of them cut has no `seen`. */
const JUDGED_FIELDS = ["text", "title", "body", "tags", "references", "appliesTo"] as const;
const RATIONALE_LIMIT = 600;
const KNOWLEDGE_REASON_LIMIT = 200;
/** The outcomes that write nothing to the item, so it stays open for another verdict. */
const RESENDABLE_OUTCOMES: ReadonlySet<AgentReviewVerdictResult["outcome"]> = new Set([
  "not_read",
  "knowledge_rejected",
]);
const LATER_SESSIONS_SHOWN = 5;
const CONTEXT_HINT =
  "逐項核對 open 項目後用 work_submit_agent_review_verdicts 提交 verdict：決策與候選用 sourceSessionId 對照 sessions 的來源 Session，Knowledge 要讀現在的程式碼或" +
  " laterSessions 的工作記錄，不可只因檔案改過就封存。理由要具體，證據不足的項目不提交，留給使用者。" +
  "已有結果、stale 或已被審查的項目不需處理。verdict 直接生效，使用者之後可以推翻。";

function omittedTitles(omitted: ExistingKnowledgeOmitted = {}): number {
  return Object.values(omitted).reduce((sum, count) => sum + count, 0);
}

/**
 * The requests `from` reads (alias `r`), with their project's name by its key. Joined to `projects` without names, the
 * statistics chose which side drove.
 */
function requestSelect(from: string, projectName = PROJECT_NAME_SQL("r")): string {
  return `SELECT r.*, ${projectName} AS project_name FROM ${from}`;
}
/**
 * The requests of the tracked projects, newest first per project (`perTrackedProjectRow`; `given` binds one project's
 * id first). Cost: those projects' requests and a sort.
 */
function trackedRequests(given: boolean): string {
  return perTrackedProjectRow("idx_agent_review_requests_date", "r", given);
}

/** An item a person once overturned stays in their queue, so a later request never hands it to an Agent again. */
function notOverturned(kind: AgentReviewItemKind, alias: string): string {
  return `AND NOT EXISTS (
         SELECT 1 FROM ${throughIndex("idx_agent_review_items_overturned", "i")}
         WHERE i.project_id = ${alias}.project_id AND i.item_kind = '${kind}' AND i.item_id = ${alias}.id
           AND i.overturned_at IS NOT NULL)`;
}

/** The bound project's pending Agent decisions, none overturned by a review. */
const GIVEN_PROJECT_DECISIONS_SQL = `${trackedPendingDecisionsSql(true)} ${notOverturned("decision", "d")}`;

/** A candidate (`c`) that waits for an answer: what the list of pending candidates holds. */
const PENDING_CANDIDATE_SQL = `c.status = 'proposed' AND ${SOURCE_ADMITS_SQL("c")}`;

/** One project's pending Knowledge candidates in creation order. */
function pendingCandidatesOf(projectRef: string): string {
  return `FROM ${throughIndex("idx_knowledge_candidates_project_status", "c")}
    WHERE c.project_id = ${projectRef} AND ${PENDING_CANDIDATE_SQL}`;
}

/** Of those, the ones no review overturned. */
function candidatesOf(projectRef: string): string {
  return `${pendingCandidatesOf(projectRef)} ${notOverturned("candidate", "c")}`;
}

/**
 * How many of one project's (`projectRef`, read twice) pending decisions and pending candidates no review overturned,
 * by inclusion–exclusion: |pending| − |pending ∩ overturned|. The pending rows are counted with no per-row probe, and
 * the project's overturned items (a person's reversals, few) each seek the row they name, counted once however many
 * requests overturned it. Cost: the pending rows plus the overturned items, where a probe per pending row read the
 * item index once for each.
 */
function liveCountsOf(projectRef: string): { decisions: string; candidates: string } {
  return {
    decisions: `(SELECT COUNT(*) ${projectPendingDecisionsSql(projectRef)})
      - (SELECT COUNT(DISTINCT i.item_id) ${projectOverturnedPendingDecisionsSql(projectRef)})`,
    candidates: `(SELECT COUNT(*) ${pendingCandidatesOf(projectRef)})
      - (SELECT COUNT(DISTINCT i.item_id) FROM ${ofProject(projectRef, "idx_agent_review_items_overturned", "i")}
          AND i.item_kind = 'candidate' AND i.overturned_at IS NOT NULL
        CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_candidates_1", "c")}
          ON c.id = i.item_id AND c.project_id = i.project_id
        WHERE ${PENDING_CANDIDATE_SQL})`,
  };
}

/** A version before 1.8.0 stored the list alone: how many pages it was cut from is not known. */
function storedPages(stored: CellValue<typeof CELLS.agent_review_requests.completion_pages_json>): TouchedPages {
  const { total, items } = Array.isArray(stored) ? { total: null, items: stored } : stored;
  return { items: items.slice(0, MAX_COMPLETION_PAGES) as AgentReviewKnowledgePage[], total, state: COMPLETE };
}

/** What an answer says beside the list: why it is not all of them. */
function completenessOf({ total, state }: TouchedPages): Completeness {
  return combineCompleteness(state, [windowScan("agentReview.completionPages", total ?? 0, MAX_COMPLETION_PAGES)]);
}

/**
 * `waiting.slugs` are pages known to need an update: all of them only when `waiting.state` is complete, so only then does
 * a page missing from them count as checked or unchanged. A save after the review is its own evidence.
 */
function pageState(
  page: AgentReviewKnowledgePage,
  waiting: ReturnType<KnowledgePageList["waitingOf"]>,
  savedAt: string | undefined,
  completedAt: string | undefined,
): AgentReviewPageState {
  if (waiting.slugs.has(page.slug)) return "pending";
  if (savedAt !== undefined && completedAt !== undefined && savedAt >= completedAt) return "updated";
  if (waiting.state.state !== "complete") return "unconfirmed";
  return page.reasons.includes("queued_for_update") ? "checked" : "unchanged";
}

function bounded(value: string, limit: number): { text: string; truncated: boolean } {
  return { text: sliceWholeCharacters(value, 0, limit), truncated: value.length > limit };
}

function hashJson(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function decisionFingerprint(row: DecisionRow): string {
  return hashJson([
    row.text,
    row.origin,
    row.review_status,
    row.reviewed_at,
    row.knowledge_id,
    row.session_voided_at !== null,
  ]);
}

function candidateFingerprint(row: CandidateRow): string {
  return hashJson([
    row.kind,
    row.title,
    row.body,
    row.tags_json,
    row.references_json,
    row.applies_to_json,
    row.rationale,
    row.status,
    row.knowledge_id,
    // Only a candidate put back to proposed has one: a person overturned a verdict on it.
    ...(row.decided_at === null ? [] : [row.decided_at]),
  ]);
}

/**
 * What a verdict on a Knowledge stands on: the record, the answers to it and every later Session that changed what it
 * covers. So one that is backfilled, voided, restored, moved in time or given other files makes the verdict stale. The
 * titles and summaries of those Sessions are left out: they lead a reviewer to the code, a later correction of one
 * changes neither the code nor what the Knowledge says of it, and every such correction would cost the verdict.
 */
function knowledgeFingerprint(row: KnowledgeRow, later: LaterSessions | undefined): string {
  const confirmed = lastConfirmationOf(row);
  return hashJson([
    row.kind,
    row.title,
    row.body,
    row.tags_json,
    row.references_json,
    row.applies_to_json ?? "[]",
    row.status,
    confirmed.at,
    confirmed.sessionId,
    reviewJsonOf(row),
    // In time order. 0 for none, as 1.7 stored it: an upgrade carries such a fingerprint.
    later ? later.changes.map(({ id, completedAt, paths }) => JSON.stringify([completedAt, id, paths])).sort() : 0,
  ]);
}

/** The review of a record with the title of the Session it names, under what that Session did to the record. */
function reviewDoubt(
  { reason, sessionId, at, replaced }: KnowledgeReview,
  sessions: ReadonlyMap<string, SessionRow>,
): AgentReviewKnowledgeDoubt {
  const session = sessionId ? sessions.get(sessionId) : undefined;
  const said = {
    ...(sessionId ? { sessionId } : {}),
    ...(session ? { sessionTitle: clipToJsonWidth(session.title, SESSION_TITLE_WIDTH).text } : {}),
    at,
  };
  if (reason === "contradicted") return { contradicted: said };
  const title = replaced && clipToJsonWidth(replaced.title, SESSION_TITLE_WIDTH).text;
  return { sourceVoided: { ...said, ...(replaced && title ? { replaced: { id: replaced.id, title } } : {}) } };
}

/** Why the rows cannot tell what later work says of them; undefined when they can. */
function withheld({ scans }: Pick<CurrentRows, "scans">): PendingCompleteness | undefined {
  return scans.find((scan) => !flagsTold(scan));
}

/** A refusal that a catch-up can lift: a projection that is being rebuilt, or is a newer version's, stays as it is. */
function isIndexBehind(answer: SubmitAgentReviewVerdictsResult): boolean {
  return "completeness" in answer && answer.completeness?.reason === "behind";
}

/** Undefined for an item that is not there to judge: gone, or a candidate its source does not admit for now. */
function currentOf(item: ItemRow, rows: CurrentRows): { pending: boolean; fingerprint: string } | undefined {
  const current = sourceOf(item, rows);
  if (!current?.pending) return current;
  // What a person overturned leaves the open requests that hold it too, not only later ones.
  if (rows.overturned.has(item.item_id)) return { ...current, pending: false };
  const held = item.item_kind === "candidate" && !rows.candidates.get(item.item_id)!.source_admits;
  return held ? undefined : current;
}

function sourceOf(item: ItemRow, rows: SourceRows): { pending: boolean; fingerprint: string } | undefined {
  if (item.item_kind === "decision") {
    const row = rows.decisions.get(item.item_id);
    const pending = row && readReviewStatus(row.review_status, row.origin) === "pending";
    return row && { pending: pending === true, fingerprint: decisionFingerprint(row) };
  }
  if (item.item_kind === "candidate") {
    const row = rows.candidates.get(item.item_id);
    return row && { pending: row.status === "proposed", fingerprint: candidateFingerprint(row) };
  }
  const knowledge = rows.knowledge.get(item.item_id);
  if (!knowledge) return undefined;
  // Without the flags nothing tells whether the item changed: it stays as it was, and no verdict on it is taken.
  const unknown = knowledge.record.appliesTo.length > 0 && withheld(rows);
  return {
    pending: knowledge.row.status === "active",
    fingerprint: unknown ? item.fingerprint : knowledgeFingerprint(knowledge.row, rows.later.get(item.item_id)),
  };
}

function itemKey(kind: AgentReviewItemKind, id: string): string {
  return `${kind}:${id}`;
}

function normalizeVerdicts(verdicts: readonly AgentReviewVerdict[]): NormalizedVerdict[] {
  return verdicts
    .map((verdict): NormalizedVerdict => ({ ...verdict, reason: verdict.reason.trim() }))
    .sort((left, right) => itemKey(left.itemKind, left.itemId).localeCompare(itemKey(right.itemKind, right.itemId)));
}

function conventionWarnings(results: readonly AgentReviewVerdictResult[]): { warnings?: string[] } {
  return results.some((result) => result.conventionWithdrawn) ? { warnings: [CONVENTION_WITHDRAWN_WARNING] } : {};
}

function skippedByRoot(decision: PolicyDecision): AgentReviewSkippedResult {
  return refusal(decision, { projectRoot: decision.canonicalRoot });
}

function skippedById(projectId: string, decision: PolicyDecision): AgentReviewSkippedResult {
  return refusal(decision, { projectId });
}

function isOpen(status: AgentReviewRequestStatus): boolean {
  return isWorkableStatus("agent_review_requests", status);
}

function itemState(item: ItemRow, rows: CurrentRows): AgentReviewItemState {
  if (item.outcome === "applied") return "applied";
  if (item.outcome) return "skipped";
  const current = currentOf(item, rows);
  if (!current) return "stale";
  if (!current.pending) return "reviewed";
  return current.fingerprint === item.fingerprint ? "open" : "stale";
}

/** `complete` closes a request unless this submission has a verdict that a new read, or a corrected draft, can send again. */
function closesRequest(complete: boolean | undefined, results: readonly AgentReviewVerdictResult[]): boolean {
  return complete === true && !results.some(({ outcome }) => RESENDABLE_OUTCOMES.has(outcome));
}

function knowledgeRejected(failure: KnowledgeWriteFailure): Decided {
  const reason =
    failure.outcome === "skipped" && failure.cause === "path_outside_project"
      ? failure.cause
      : "reason" in failure && failure.reason;
  return {
    outcome: "knowledge_rejected",
    knowledgeOutcome: failure.outcome,
    ...(reason ? { knowledgeReason: sliceWholeCharacters(reason, 0, KNOWLEDGE_REASON_LIMIT) } : {}),
  };
}

export class AgentReviewService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: Dependencies,
  ) {}

  public listRequests(input: AgentReviewRequestQuery = {}): AgentReviewRequestListResult {
    const { projectId, status } = input;
    failStalledRequests(this.db, AGENT_REVIEW_REQUESTS, { projectId });
    if (projectId) {
      const policy = this.dependencies.checkProjectById(projectId);
      if (!policy.allowed) return skippedById(projectId, policy);
    }
    const from = trackedRequests(projectId !== undefined);
    const { rows, pageInfo } = runReadTransaction(this.db, () => {
      const marked = asMarkedAt(this.db, AGENT_REVIEW_REQUESTS, { projectId });
      const where = status ? `WHERE ${TOLD_STATUS_SQL} = ?` : "";
      const parameters = [...(projectId ? [projectId] : []), ...(status ? [idListJson(marked.stalled), status] : [])];
      const total = (
        this.db.prepare(`SELECT COUNT(*) AS count FROM ${from} ${where}`).get(...parameters) as { count: number }
      ).count;
      const pageInfo = createPageInfo(input.page, input.pageSize ?? 5, total, 20);
      const stored = this.db
        .prepare(
          `${requestSelect(from, "tracked_project.name")} ${where}
           ORDER BY r.requested_at DESC, r.id DESC LIMIT ? OFFSET ?`,
        )
        .all(...parameters, pageInfo.pageSize, (pageInfo.page - 1) * pageInfo.pageSize) as RequestRow[];
      return { rows: stored.map(marked.row), pageInfo };
    });
    return {
      outcome: "agent_review_requests",
      requests: this.withKnowledgePages(this.toRequests(rows), rows),
      pageInfo,
    };
  }

  /** Counts what a request would hand an Agent per tracked project, without the fingerprints and rows a snapshot builds. */
  public listPending(): AgentReviewPendingListResult {
    // One row per tracked project in name order, its counts correlated subqueries (liveCountsOf), and the few rows its
    // Knowledge in doubt adds up from. Cost: each project's pending rows, overturned items and Knowledge in doubt.
    const live = liveCountsOf("p.id");
    this.dependencies.catchUpStaleness();
    const { answer: rows, pending } = this.dependencies.doubt.readDoubt(
      undefined,
      (told) =>
        this.db
          .prepare(
            `SELECT p.id, p.name, ${live.decisions} AS decision_count, ${live.candidates} AS candidate_count, 0 AS knowledge_count
             FROM ${throughIndex("idx_projects_status_id", "p")} WHERE p.status = 'tracked'
             UNION ALL SELECT project_id, NULL, 0, 0, count FROM (${IN_DOUBT_COUNTS_SQL})
             ORDER BY p.name COLLATE NOCASE, p.id`,
          )
          .all(told ? 1 : 0) as unknown as PendingCountRow[],
    );
    const knowledgeCounts = new Map<string, number>();
    for (const row of rows) knowledgeCounts.set(row.id, (knowledgeCounts.get(row.id) ?? 0) + row.knowledge_count);
    return {
      outcome: "agent_review_pending",
      projects: rows.flatMap(({ id, name, decision_count: decisionCount, candidate_count: candidateCount }) => {
        const knowledgeCount = knowledgeCounts.get(id)!;
        if (name === null || decisionCount + candidateCount + knowledgeCount === 0) return [];
        return [{ projectId: id, projectName: name, decisionCount, candidateCount, knowledgeCount }];
      }),
      ...(pending ? { completeness: pending } : {}),
    };
  }

  public listReviewedKnowledge(input: AgentReviewedKnowledgeQuery = {}): AgentReviewedKnowledgeListResult {
    let projectId: string | undefined;
    if (input.projectRoot) {
      const policy = this.dependencies.checkProjectRoot(input.projectRoot);
      if (!policy.allowed || !policy.project) return skippedByRoot(policy);
      projectId = policy.project.id;
    }
    this.dependencies.catchUpStaleness();
    const page = readReviewedKnowledgePage(this.db, projectId, { cursor: input.cursor, limit: input.limit });
    if ("outcome" in page) return page;
    const rows = page.rows;
    const ids = [...new Set(rows.flatMap((row) => [row.item_id, ...(row.knowledge_id ? [row.knowledge_id] : [])]))];
    const knowledge = new Map(this.knowledgeRows(projectId, ids).map((row) => [row.id, row]));
    const reviewed = rows.filter((row) => knowledge.has(row.item_id));
    const scans: PendingCompleteness[] = [];
    const records = this.dependencies.withKnowledgeTrustMany(
      reviewed.map((row) => toKnowledge(knowledge.get(row.item_id)!)),
      scans,
    );
    const forks = forkMarks(
      this.db,
      reviewed.flatMap((row) => row.knowledge_id ?? []),
    );
    return {
      outcome: "agent_reviewed_knowledge",
      items: reviewed.map((row, index): AgentReviewedKnowledge => {
        const successor = row.knowledge_id ? knowledge.get(row.knowledge_id) : undefined;
        return {
          knowledge: records[index]!,
          verdict: row.verdict,
          reason: row.reason,
          reviewedAt: row.decided_at,
          requestId: row.request_id,
          knowledgeRevision: knowledgeRevision(
            page.databaseId,
            knowledge.get(row.item_id)! as KnowledgeRow & { change_seq: number },
          ),
          ...(successor
            ? {
                successor: {
                  id: successor.id,
                  title: successor.title,
                  status: successor.status,
                  ...(forks.has(successor.id) ? { forked: true } : {}),
                },
              }
            : {}),
        };
      }),
      completeness: combineCompleteness(page.completeness, scans),
      ...(page.total !== undefined ? { total: page.total } : {}),
    };
  }

  public create(input: CreateAgentReviewRequestInput): CreateAgentReviewRequestResult {
    const policy = this.dependencies.checkProjectById(input.projectId);
    if (!policy.allowed) return skippedById(input.projectId, policy);
    return this.open(forProject(policy), input.idempotencyKey);
  }

  public requestForRoot(input: RequestAgentReviewInput): RequestAgentReviewResult {
    const policy = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!policy.allowed || !policy.project) return skippedByRoot(policy);
    return this.open(forFolder(policy), input.idempotencyKey ?? randomUUID());
  }

  public context(input: AgentReviewContextQuery): AgentReviewContextResult {
    const asked = this.resolve(input);
    if ("outcome" in asked) return asked;
    const { requestId, scope } = asked;
    const claim = (now: string): void => {
      this.db
        .prepare(
          `UPDATE agent_review_requests SET status = 'processing', started_at = ?, failure_reason = NULL
           WHERE id = ? AND status IN ${OPEN_SQL}`,
        )
        .run(now, requestId);
    };
    const read = (): AgentReviewContextResult | undefined => {
      const request = this.request(requestId);
      if (!request) return { outcome: "not_found", requestId };
      if (request.status === "processing") return this.contextPage(request, input);
      if (isOpen(request.status)) return undefined;
      return { outcome: "request_not_open", request, reason: closedRequestReason(request.status) };
    };
    this.dependencies.catchUpStaleness();
    return readContext(this.db, AGENT_REVIEW_REQUESTS, scope, requestId, claim, read);
  }

  public submit(input: SubmitAgentReviewVerdictsInput): SubmitAgentReviewVerdictsResult {
    const row = this.requestRow(input.requestId);
    if (!row) return { outcome: "not_found", requestId: input.requestId };
    const policy = this.dependencies.checkProjectById(row.project_id);
    if (!policy.allowed || !policy.project) return skippedById(row.project_id, policy);
    const normalized = normalizeVerdicts(input.verdicts);
    const hash = hashJson({ verdicts: normalized, complete: input.complete === true });

    // Any verdict may be the last one, which completes the request and keeps its list of pages.
    this.dependencies.pages.catchUp();
    const rootPath = policy.project.rootPath;
    const itemIds = input.verdicts.map((verdict) => verdict.itemId);
    const catchUp = () => {
      const gaveUp = this.dependencies.catchUpStaleness();
      return { gaveUp, ahead: readAhead(this.db, () => this.pendingRows(row, itemIds)) };
    };
    const replay = () => this.replay(row.id, input.idempotencyKey, hash);
    const write = (pending: () => PendingRows) =>
      writeFor(this.db, forProject(policy), replay, (): SubmitAgentReviewVerdictsResult => {
        this.recoverStale();
        const current = this.requestRow(row.id);
        if (!current) return { outcome: "not_found", requestId: row.id };
        if (!isOpen(current.status)) return { outcome: "rejected", reason: "request_not_open", requestId: current.id };
        // Before the mark, which raises `data_revision` and would have the rows read again under the lock.
        const rows = pending();
        markActive(this.db, AGENT_REVIEW_REQUESTS, current.id);
        const outcome = this.apply(current, rootPath, input, normalized, hash, rows);
        if (!("applied" in outcome)) return { outcome: "rejected", requestId: current.id, ...outcome };
        const { results, redactions } = outcome.applied;
        return {
          ...this.submitted(current.id, results, false),
          ...(redactions.total > 0 ? { redactions } : {}),
        };
      });
    const answer = writeWhenCurrent(catchUp, write, isIndexBehind);
    if (!("completion" in answer) || answer.completion?.completeness?.state !== "pending") return answer;
    // The list of pages is behind the very verdicts that completed the request: only after the commit can it catch up.
    const { completion } = answer;
    const caughtUp = () => {
      this.dependencies.pages.catchUp();
      return this.completionOf(this.requestRow(row.id)!);
    };
    return { ...answer, completion: supplement(caughtUp, completion) };
  }

  /** Closes an open request whose items all have an outcome or are gone, in the caller's write transaction. */
  public settle(requestId: string, at: string): void {
    const status = settledStatus(this.db, "review", requestId);
    if (status) this.close(this.requestRow(requestId)!, status, at);
  }

  public cancel(requestId: string): CancelAgentReviewRequestResult {
    const row = this.requestRow(requestId);
    if (!row) return { outcome: "not_found", requestId };
    const policy = this.dependencies.checkProjectById(row.project_id);
    if (!policy.allowed) return skippedById(row.project_id, policy);
    return writeFor(this.db, forProject(policy), UNDER_LOCK, (): CancelAgentReviewRequestResult => {
      const current = this.requestRow(requestId);
      if (!current) return { outcome: "not_found", requestId };
      const duplicate = current.status === "cancelled";
      if (!duplicate && !isWorkableStatus("agent_review_requests", current.status))
        return { outcome: "rejected", reason: "request_closed", requestId };
      if (!duplicate) {
        this.db
          .prepare(
            "UPDATE agent_review_requests SET status = 'cancelled', completed_at = ?, failure_reason = NULL WHERE id = ?",
          )
          .run(nowIso(), requestId);
      }
      return { outcome: "agent_review_request_cancelled", request: this.request(requestId)!, duplicate };
    });
  }

  /**
   * Reverses exactly the decision the person saw, and only while it still stands (compare and set inside the write
   * transaction): the named decision already reversed answers the same success with `duplicate`; another decision now
   * standing answers `decision_changed`; a Knowledge record changed since it was read answers `knowledge_changed`.
   * Only that one decision is marked overturned, so the decision before it stands again and can be reversed in turn.
   * Three seeks and one row write besides the undo itself.
   * A file can lack the request of a verdict it holds, so a decision or candidate may say that an Agent judged it and
   * name no request. That row alone is what is reversed then, while it still says so.
   */
  public overturn(input: OverturnAgentReviewInput): OverturnAgentReviewResult {
    const policy = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!policy.allowed || !policy.project) return skippedByRoot(policy);
    const { id: projectId, rootPath: projectRoot } = policy.project;
    return writeFor(this.db, forFolder(policy), UNDER_LOCK, (): OverturnAgentReviewResult => {
      if (!this.itemExists(projectId, input.itemKind, input.itemId))
        return { outcome: "not_found", itemId: input.itemId };
      if (input.expectedRequestId === undefined)
        return this.overturnWithoutRequest(projectId, projectRoot, input.itemKind, input.itemId);
      const named = this.db
        .prepare(
          `SELECT * FROM agent_review_request_items
           WHERE request_id = ? AND item_kind = ? AND item_id = ? AND project_id = ?`,
        )
        .get(input.expectedRequestId, input.itemKind, input.itemId, projectId) as ItemRow | undefined;
      if (!named || named.outcome !== "applied") return { outcome: "rejected", reason: "not_agent_reviewed" };
      if (named.overturned_at) return this.overturnAnswer(projectId, input.itemKind, input.itemId, { duplicate: true });
      const effective = this.standingDecision(projectId, input.itemKind, input.itemId);
      if (effective?.id !== named.id)
        return {
          outcome: "rejected",
          reason: "decision_changed",
          ...(effective ? { requestId: effective.request_id } : {}),
        };
      if (input.itemKind === "knowledge") {
        if (readKnowledgeRevision(this.db, input.itemId) !== input.expectedKnowledgeRevision)
          return { outcome: "rejected", reason: "knowledge_changed", requestId: named.request_id };
      }
      const undone =
        input.itemKind === "knowledge"
          ? this.undoKnowledgeVerdict(projectId, projectRoot, named)
          : this.undoItemVerdict(projectId, projectRoot, named.item_kind, named.item_id, named);
      if ("outcome" in undone) return undone;
      this.db
        .prepare(
          `UPDATE agent_review_request_items
             SET overturned_at = ${advancedAtSql("agent_review_request_items", "@now")} WHERE id = ?`,
        )
        .run({ now: nowIso() }, named.id);
      return this.overturnAnswer(projectId, input.itemKind, input.itemId, undone);
    });
  }

  /** A Knowledge verdict cannot be undone from its row: what the record was before stands only in the request. */
  private overturnWithoutRequest(
    projectId: string,
    projectRoot: string,
    itemKind: AgentReviewItemKind,
    itemId: string,
  ): OverturnAgentReviewResult {
    if (itemKind === "knowledge") return { outcome: "rejected", reason: "not_agent_reviewed" };
    const reviewed = this.reviewedByAgent(projectId, itemKind, itemId);
    if ("outcome" in reviewed) return reviewed;
    if (reviewed.requestId !== undefined)
      return { outcome: "rejected", reason: "decision_changed", requestId: reviewed.requestId };
    const undone = this.undoItemVerdict(projectId, projectRoot, itemKind, itemId);
    return "outcome" in undone ? undone : this.overturnAnswer(projectId, itemKind, itemId, undone);
  }

  /** The answer of an overturn: the item as it is now and the Agent decision that stands on it. */
  private overturnAnswer(
    projectId: string,
    itemKind: AgentReviewItemKind,
    itemId: string,
    extra: OverturnDetail,
  ): OverturnAgentReviewResult {
    const standing = this.standingDecision(projectId, itemKind, itemId);
    const undone: UndoneVerdict = extra.reviewedKnowledge ?? { action: "unchanged" };
    const item: OverturnDetail =
      itemKind === "decision"
        ? { decision: toDecision(this.decisionRow(projectId, itemId)!) }
        : itemKind === "candidate"
          ? { candidate: toCandidate(this.candidateRow(projectId, itemId)!) }
          : {
              reviewedKnowledge: this.dependencies.trustedOnceCommitted({
                ...undone,
                knowledge: toKnowledge(this.knowledgeRows(projectId, [itemId])[0]!),
              }),
            };
    return {
      outcome: "agent_review_overturned",
      itemKind,
      ...extra,
      ...item,
      ...(standing
        ? {
            standing: {
              requestId: standing.request_id,
              verdict: standing.verdict ?? "",
              decidedAt: standing.decided_at ?? "",
            },
          }
        : {}),
    };
  }

  /**
   * The Agent decision that stands on an item. A decision or candidate row names the request whose verdict it holds, so
   * that one stands even beside a later one an import brought without its state; Knowledge has no such column.
   */
  private standingDecision(projectId: string, itemKind: AgentReviewItemKind, itemId: string): ItemRow | undefined {
    if (itemKind === "knowledge") return readEffectiveDecision<ItemRow>(this.db, projectId, itemKind, itemId);
    const columns = PROJECT_DATA_EXPORT_COLUMNS.agent_review_request_items.map((column) => `i.${column}`).join(", ");
    return this.db
      .prepare(
        `SELECT ${columns} FROM ${ITEM_TABLES[itemKind]} reviewed
         CROSS JOIN ${throughIndex("sqlite_autoindex_agent_review_request_items_2", "i")}
           ON i.request_id = reviewed.review_request_id AND i.item_kind = ? AND i.item_id = reviewed.id
         WHERE reviewed.id = ? AND reviewed.project_id = ? AND reviewed.reviewed_by = 'agent'
           AND i.outcome = 'applied' AND i.overturned_at IS NULL`,
      )
      .get(itemKind, itemId, projectId) as ItemRow | undefined;
  }

  private itemExists(projectId: string, itemKind: AgentReviewItemKind, itemId: string): boolean {
    const table = ITEM_TABLES[itemKind];
    const row = this.db.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND project_id = ?`).get(itemId, projectId);
    return row !== undefined;
  }

  /** Puts a decision or candidate back to pending, and archives the Knowledge its verdict created while still active. */
  private undoItemVerdict(
    projectId: string,
    projectRoot: string,
    itemKind: AgentReviewItemKind,
    itemId: string,
    decision?: ItemRow,
  ): OverturnDetail | AgentReviewFailure {
    const reviewed = this.reviewedByAgent(projectId, itemKind, itemId);
    if ("outcome" in reviewed) return reviewed;
    const createdKnowledge = decision?.verdict === "promote" || decision?.verdict === "accept";
    const knowledge =
      reviewed.knowledgeId !== undefined || createdKnowledge
        ? this.archiveCreated(projectId, projectRoot, reviewed.knowledgeId ?? decision?.knowledge_id ?? undefined)
        : undefined;
    if (knowledge && "outcome" in knowledge) return knowledge;
    if (itemKind === "decision") {
      this.db
        .prepare(
          `UPDATE session_decisions
           SET review_status = 'pending', reviewed_at = ${advancedAtSql("session_decisions", "@now")},
               knowledge_id = NULL, reviewed_by = NULL, review_reason = NULL, review_request_id = NULL
           WHERE id = ?`,
        )
        .run({ now: nowIso() }, itemId);
    } else {
      this.db
        .prepare(
          `UPDATE knowledge_candidates
           SET status = 'proposed', decided_at = ${advancedAtSql("knowledge_candidates", "@now")},
               knowledge_id = NULL, reviewed_by = NULL, review_reason = NULL, review_request_id = NULL
           WHERE id = ?`,
        )
        .run({ now: nowIso() }, itemId);
    }
    return knowledge ? { knowledge } : {};
  }

  private open<Identity extends object>(
    scope: OneProject<Identity>,
    idempotencyKey: string,
  ): CreateAgentReviewRequestResult | Refusal<Identity> {
    const projectId = scope.decision.project.id;
    this.dependencies.catchUpStaleness();
    // Before the replay, which writes nothing and so tells a request as it is stored.
    this.recoverStale();
    const read = () => this.snapshot(projectId);
    const replay = () => this.requestOfKey(projectId, idempotencyKey);
    // Read only for a call that seems to open one.
    const answered = replay() ?? this.openRequestOf(projectId);
    const snapshotNow = answered ? read : readAhead(this.db, read);
    return writeFor(this.db, scope, replay, (): CreateAgentReviewRequestResult => {
      this.recoverStale();
      const open = this.openRequestOf(projectId);
      if (open) return open;
      const snapshot = snapshotNow();
      if (snapshot.items.length === 0) {
        if (snapshot.unchecked) return { outcome: "agent_review_unchecked", projectId, unchecked: snapshot.unchecked };
        return {
          outcome: "agent_review_not_needed",
          projectId,
          reason: REASON_ZH.agentReviewNotNeeded,
        };
      }
      const id = randomUUID();
      this.db
        .prepare(
          `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, item_count, omitted_count)
           VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
        )
        .run(id, projectId, idempotencyKey, nowIso(), snapshot.items.length, snapshot.omitted);
      const insert = this.db.prepare(
        `INSERT INTO agent_review_request_items
           (id, request_id, project_id, item_kind, item_id, source_session_id, position, fingerprint)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      snapshot.items.forEach((item, position) => {
        insert.run(randomUUID(), id, projectId, item.kind, item.id, item.sessionId, position, item.fingerprint);
      });
      return {
        outcome: "agent_review_request",
        request: this.request(id)!,
        duplicate: false,
        ...(snapshot.omitted > 0 ? { remaining: snapshot.omitted } : {}),
        ...(snapshot.unchecked ? { unchecked: snapshot.unchecked } : {}),
      };
    });
  }

  /** The request this key opened before. */
  private requestOfKey(projectId: string, idempotencyKey: string): CreateAgentReviewRequestResult | undefined {
    const previous = this.db
      .prepare("SELECT id, project_id FROM agent_review_requests WHERE idempotency_key = ?")
      .get(idempotencyKey) as { id: string; project_id: string } | undefined;
    if (!previous) return undefined;
    if (previous.project_id !== projectId) return { outcome: "rejected", reason: "idempotency_conflict" };
    const row = asMarkedAt(this.db, AGENT_REVIEW_REQUESTS, { projectId }).row(this.requestRow(previous.id)!);
    return { outcome: "agent_review_request", request: this.toRequests([row])[0]!, duplicate: true };
  }

  /** The request the project has open, once the stale ones are recovered: one read before would be told as it was. */
  private openRequestOf(projectId: string): CreateAgentReviewRequestResult | undefined {
    const open = this.db
      .prepare(`SELECT id FROM agent_review_requests WHERE project_id = ? AND status IN ${OPEN_SQL}`)
      .get(projectId) as { id: string } | undefined;
    return open && { outcome: "agent_review_request", request: this.request(open.id)!, duplicate: true };
  }

  private snapshot(projectId: string): {
    items: Array<{ kind: AgentReviewItemKind; id: string; sessionId: string | null; fingerprint: string }>;
    /** Left out by the snapshot cap only. */
    omitted: number;
    unchecked?: AgentReviewUnchecked;
  } {
    const live = liveCountsOf("?");
    const count = (sql: string): number =>
      (this.db.prepare(`SELECT ${sql} AS count`).get(projectId, projectId) as { count: number }).count;
    const decisionTotal = count(live.decisions);
    const candidateTotal = count(live.candidates);
    const decisions = this.db
      .prepare(
        `SELECT ${decisionColumns("d")}, s.voided_at AS session_voided_at, s.completed_at AS session_completed_at
         ${GIVEN_PROJECT_DECISIONS_SQL}
         ORDER BY s.completed_at ASC, d.session_id ASC, d.position ASC LIMIT ?`,
      )
      .all(projectId, MAX_SNAPSHOT_ITEMS) as DecisionRow[];
    const candidates = this.db
      .prepare(
        `SELECT ${candidateColumns("c")}, NULL AS project_name, NULL AS session_title ${candidatesOf("?")}
         ORDER BY c.created_at ASC, c.id ASC LIMIT ?`,
      )
      .all(projectId, Math.max(MAX_SNAPSHOT_ITEMS - decisions.length, 0)) as CandidateRow[];
    const staleness = stalenessOnce(this.db, [projectId]);
    const { rows: knowledge, pending } = this.knowledgeInDoubt(projectId, staleness);
    const unchecked = uncheckedOf(pending);
    const doubted = knowledge.slice(0, Math.max(MAX_SNAPSHOT_ITEMS - decisions.length - candidates.length, 0));
    const later = this.dependencies.laterSessionsOf(doubted.map(toKnowledge), [], staleness);
    const items = [
      ...decisions.map((row) => ({
        kind: "decision" as const,
        id: row.id,
        sessionId: row.session_id,
        fingerprint: decisionFingerprint(row),
      })),
      ...candidates.map((row) => ({
        kind: "candidate" as const,
        id: row.id,
        sessionId: row.session_id,
        fingerprint: candidateFingerprint(row),
      })),
      ...doubted.map((row) => ({
        kind: "knowledge" as const,
        id: row.id,
        sessionId: null,
        fingerprint: knowledgeFingerprint(row, later.get(row.id)),
      })),
    ];
    return {
      items,
      omitted: decisionTotal + candidateTotal + knowledge.length - items.length,
      ...(unchecked ? { unchecked } : {}),
    };
  }

  /**
   * The Knowledge the attention reader holds in doubt, read from its ID list like `knowledgeRows`: one primary-key seek
   * per ID and one for its project, so no statistics can turn `k.id IN (...)` into a walk of the Knowledge table. The
   * sort is over those IDs only.
   */
  private knowledgeInDoubt(
    projectId: string,
    staleness: StalenessOnce,
  ): { rows: KnowledgeRow[]; pending?: PendingCompleteness } {
    const { answer: ids, pending } = this.dependencies.doubt.inDoubt(projectId, staleness);
    if (ids.length === 0) return { rows: [], pending };
    const rows = this.db
      .prepare(
        `SELECT ${knowledgeColumns("k")}, p.name AS project_name FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = k.project_id
         WHERE TRUE ${notOverturned("knowledge", "k")}
         ORDER BY k.created_at ASC, k.id ASC`,
      )
      .all(idListJson(ids)) as KnowledgeRow[];
    return { rows, pending };
  }

  private trusted(
    rows: readonly KnowledgeRow[],
    scans: PendingCompleteness[],
    staleness: StalenessOnce,
  ): Map<string, TrustedKnowledge> {
    const records = this.dependencies.withKnowledgeTrustMany(rows.map(toKnowledge), scans, staleness);
    return new Map(rows.map((row, index) => [row.id, { row, record: records[index]! }]));
  }

  /**
   * One page of the snapshot from `cursor`: the longest prefix of the items after it (position order) whose answer fits
   * B, at least one item (`runKeyset` with a budget: keyset on `position`, next-fit on the prefix). A first page also
   * carries existingKnowledge, part of its frame F. An item weighs its own serialized length plus each Session excerpt
   * it brings to the page first, so `F + Σw` is the answer's length. With a budget that has `fit`, an item wider than
   * R less its excerpt is cut by its row form, R the same on every page, and the titles of a first page give way to its
   * first row. The items' context comes in batches read ahead of the keyset's rows, each twice the last (galloping), so
   * a page of k items builds at most 2k + 1 items' context with O(log k) batched reads of what is read per page
   * (staleness, later Sessions, overlap windows).
   */
  private contextPage(
    request: AgentReviewRequest,
    { cursor, budget }: Pick<AgentReviewContextQuery, "cursor" | "budget">,
  ): AgentReviewContextResult {
    const answer: NonNullable<AgentReviewContextQuery["budget"]> = budget ?? {
      capacity: AGENT_ANSWER_CHARACTERS,
      frame: (frame: AgentReviewContext) => answerFrameLength(frame),
      weigh: itemWeight,
    };
    // F + max(reserve, |server|): what the caller really adds counts once it is wider than the reserve. The frame comes
    // without existingKnowledge, which is bounded on its own (E below) and counted beside F, not in F's limit H.
    const frameWidth = (frame: AgentReviewContext) =>
      Math.max(answerFrameLength(frame) + SERVER_STATUS_RESERVE, answer.frame(frame));
    const shownRequest = withShownProjectName(request);
    const existing = cursor === undefined ? loadExistingKnowledge(this.db, request.projectId) : undefined;
    const framed = (existingKnowledge: Pick<ContextResult, "existingKnowledge" | "existingKnowledgeOmitted">) =>
      ({
        outcome: "agent_review_context",
        request: shownRequest,
        items: [],
        sessions: [],
        ...existingKnowledge,
        truncated: false,
        hint: CONTEXT_HINT,
        completeness: widestCompleteness(
          KEYSET_CURSOR_SHAPES.reviewContext,
          [OVERLAP_WINDOW_ID],
          WIDEST_LATER_CHANGE_PENDING,
        ),
      }) satisfies ContextResult;
    const staleness = stalenessOnce(this.db, [request.projectId]);
    let compared: DecisionOverlaps | undefined;
    const decisionOverlaps: DecisionOverlapsOnce = () => (compared ??= this.decisionOverlaps(request));
    const built = new Map<number, BuiltItem>();
    const sessions = new Map<string, AgentReviewSessionContext>();
    const shown = new Set<string>();
    let batch = 1;
    // R, the same on every page: what a row (an item and the excerpt it cites) has beside a frame without titles.
    const room =
      answer.capacity -
      frameWidth(framed({ existingKnowledgeOmitted: WIDEST_KNOWLEDGE_OMITTED })) -
      addedLength({ existingKnowledge: {} }) -
      1;
    const excerptWidth = ({ sessionIds }: BuiltItem) =>
      sessionIds.reduce((width, id) => width + serializedLength(sessions.get(id)), 0);
    const build = (position: number): void => {
      const rows = this.db
        .prepare(
          `SELECT ${SNAPSHOT_COLUMNS} FROM ${SNAPSHOT_ITEMS}
             WHERE i.request_id = ? AND i.position >= ? ORDER BY i.position LIMIT ?`,
        )
        .all(request.id, position, batch) as ItemRow[];
      batch *= 2;
      this.buildItems(request, rows, { staleness, decisionOverlaps }, built, sessions);
      for (const row of answer.fit ? rows : []) {
        const entry = built.get(row.position)!;
        const item = answer.fit!(entry.item, room - excerptWidth(entry));
        if (item === entry.item) continue;
        if (JUDGED_FIELDS.some((field) => item[field] !== entry.item[field])) delete item.seen;
        built.set(row.position, { ...entry, item, cut: true });
      }
    };
    // The titles give way to the first row, which paging always takes: E <= floor(B / 2) and E <= R - W(first row).
    let titles = Math.floor(answer.capacity / 2);
    if (existing && answer.fit) {
      build(0);
      const [first] = built.values();
      if (first) titles = Math.min(titles, room - serializedLength(first.item) - excerptWidth(first));
    }
    const { existingKnowledge, ...omitted }: Partial<ReturnType<typeof capExistingKnowledge>> = existing
      ? capExistingKnowledge(existing, titles)
      : {};
    const known = existingKnowledge && { existingKnowledge };
    const frame = framed({ ...known, ...omitted });
    const weigh = (row: Pick<ItemRow, "position">): number => {
      if (!built.has(row.position)) build(row.position);
      const item = built.get(row.position)!;
      let weight = answer.weigh(item.item);
      for (const id of item.sessionIds) {
        if (shown.has(id)) continue;
        weight += serializedLength(sessions.get(id)) + (shown.size > 0 ? 1 : 0);
        shown.add(id);
      }
      return weight;
    };
    const page = runKeyset(
      this.db,
      REVIEW_CONTEXT_ITEMS,
      {
        cursor,
        filter: { requestId: request.id },
        budget: {
          capacity: answer.capacity - frameWidth(framed(omitted)) - (known ? addedLength(known) : 0),
          weigh,
        },
      },
      (plan) => ({
        sql: `SELECT i.position FROM ${SNAPSHOT_ITEMS} WHERE i.request_id = ? ${plan.whereSql} ${plan.orderBySql} LIMIT ?`,
        parameters: [request.id, ...plan.whereParameters],
      }),
    );
    if ("outcome" in page) return { outcome: "invalid_cursor", reason: page.reason };
    const taken = page.items.map((row) => built.get(row.position)!);
    const items = taken.map((entry) => entry.item);
    const pageSessions = [...new Set(taken.flatMap((entry) => entry.sessionIds))].map((id) => sessions.get(id)!);
    return {
      ...frame,
      items,
      sessions: pageSessions,
      truncated:
        shownRequest.projectNameTruncated === true ||
        omittedTitles(omitted.existingKnowledgeOmitted) > omittedTitles(existing?.omitted) ||
        taken.some((entry) => entry.cut) ||
        items.some(
          (item) => item.textTruncated || item.titleTruncated || item.bodyTruncated || item.rationaleTruncated,
        ) ||
        pageSessions.some(
          (session) =>
            session.titleTruncated ||
            session.outcomesTruncated ||
            session.otherDecisionsTruncated ||
            session.summaryTruncated,
        ),
      completeness: combineCompleteness(
        page.completeness,
        taken.flatMap((entry) => entry.scans),
      ),
    };
  }

  /**
   * The context of a batch of snapshot rows, by position, and the excerpts of the Sessions they cite. Every value is a
   * function of the row and the request, never of the page it lands on: a Session's other decisions leave out the
   * request's own decisions (items of some page), so a snapshot read in pages of any size is read in one.
   */
  private buildItems(
    request: AgentReviewRequest,
    itemRows: readonly ItemRow[],
    { staleness, decisionOverlaps }: { staleness: StalenessOnce; decisionOverlaps: DecisionOverlapsOnce },
    built: Map<number, BuiltItem>,
    sessionContexts: Map<string, AgentReviewSessionContext>,
  ): void {
    const rows = this.currentRows(request.projectId, itemRows, staleness, LATER_SESSIONS_SHOWN);
    const states = itemRows.map((item) => itemState(item, rows));
    const openIndexes = itemRows.flatMap((_, index) => (states[index] === "open" ? [index] : []));
    const openKnowledge = openIndexes
      .filter((index) => itemRows[index]!.item_kind === "knowledge")
      .map((index) => rows.knowledge.get(itemRows[index]!.item_id)!.record);
    const knowledgeById = new Map(openKnowledge.map((record) => [record.id, record]));
    const sessionIds = [
      ...new Set(
        openIndexes
          .filter((index) => itemRows[index]!.item_kind !== "knowledge")
          .flatMap((index) => itemRows[index]!.source_session_id ?? []),
      ),
    ].filter((id) => !sessionContexts.has(id));
    const reviewSessionIds = openKnowledge.flatMap((record) => record.review?.sessionId ?? []);
    const sessions = this.sessions(request.projectId, [...new Set([...sessionIds, ...reviewSessionIds])]);
    const sources = new SessionSources(this.db);
    sources.of([...rows.later.values()].flatMap(({ shown }) => shown?.sessions.map(({ id }) => id) ?? []));
    const siblings = this.siblingDecisions(request.id, sessionIds);
    for (const id of sessionIds) {
      const context = this.sessionContext(sessions.get(id), siblings.get(id) ?? []);
      if (context) sessionContexts.set(id, context);
    }

    const openCandidates = openIndexes.filter((index) => itemRows[index]!.item_kind === "candidate");
    const candidateHints = resolveStoredOverlaps(
      this.db,
      openCandidates.map((index) => ({
        projectId: request.projectId,
        overlaps: storedOverlapsOf(rows.candidates.get(itemRows[index]!.item_id)!.overlaps_json),
      })),
    );
    // Stored overlaps are not recomputed; the probe counts today's records in the submission's scope, so records that
    // left the counted statuses since then can turn a cut comparison into a complete one (Phase 1, #551).
    const candidateScopes = openCandidates.map((index) => {
      const candidate = rows.candidates.get(itemRows[index]!.item_id)!;
      return { projectId: request.projectId, requestId: candidate.request_id, createdAtOrBefore: candidate.created_at };
    });
    const scopeKeys = candidateScopes.map((scope) => JSON.stringify([scope.requestId, scope.createdAtOrBefore]));
    const scopeScans = new Map(
      overlapScansOf(this.db, candidateScopes).map((scan, index) => [[...new Set(scopeKeys)][index]!, scan]),
    );
    const candidateByIndex = new Map(
      openCandidates.map((index, position) => [
        index,
        { hints: candidateHints[position]!, scan: scopeScans.get(scopeKeys[position]!)! },
      ]),
    );

    itemRows.forEach((item, index) => {
      const state = states[index]!;
      const base = {
        itemKind: item.item_kind,
        id: item.item_id,
        state,
        ...(state === "open" ? { seen: this.seenOf(item, rows.knowledge.get(item.item_id)?.row) } : {}),
        overlaps: [],
      };
      const entry = (built: AgentReviewContextItem, scans: ScanCompleteness[] = []): BuiltItem => {
        const sourceSessionId = built.sourceSessionId;
        return { item: built, sessionIds: sourceSessionId ? [sourceSessionId] : [], scans };
      };
      let result: BuiltItem;
      if (state !== "open") {
        result = entry(base);
      } else if (item.item_kind === "knowledge") {
        const record = knowledgeById.get(item.item_id)!;
        const scans = record.appliesTo.length > 0 ? rows.scans : [];
        result = entry(this.knowledgeContext(base, record, rows.later.get(record.id)?.shown, sessions, sources), scans);
      } else {
        const sourceSessionId =
          item.source_session_id && sessionContexts.has(item.source_session_id) ? item.source_session_id : undefined;
        if (item.item_kind === "decision") {
          const { hints, scan } = decisionOverlaps();
          result = entry(
            {
              ...base,
              ...(sourceSessionId ? { sourceSessionId } : {}),
              text: rows.decisions.get(item.item_id)!.text,
              overlaps: hints.get(item.position) ?? [],
            },
            [scan],
          );
        } else {
          const candidate = toCandidate(rows.candidates.get(item.item_id)!);
          const rationale = bounded(candidate.rationale, RATIONALE_LIMIT);
          const { hints, scan } = candidateByIndex.get(index)!;
          result = entry(
            {
              ...base,
              ...(sourceSessionId ? { sourceSessionId } : {}),
              kind: candidate.kind,
              title: candidate.title,
              body: candidate.body,
              rationale: rationale.text,
              ...(rationale.truncated ? { rationaleTruncated: true } : {}),
              tags: candidate.tags,
              references: candidate.references,
              appliesTo: candidate.appliesTo,
              overlaps: hints,
              ...(candidate.unreadable ? { unreadable: candidate.unreadable } : {}),
            },
            [scan],
          );
        }
      }
      built.set(item.position, result);
    });
  }

  /**
   * What the request's decisions overlap. All of them at once (at most `MAX_SNAPSHOT_ITEMS`), as a
   * comparison reads every record in scope however few decisions ask.
   */
  private decisionOverlaps(request: AgentReviewRequest): DecisionOverlaps {
    const decisions = this.db
      .prepare(
        `SELECT i.position, d.text FROM ${SNAPSHOT_ITEMS}
         CROSS JOIN ${throughIndex("sqlite_autoindex_session_decisions_1", "d")} ON d.id = i.item_id
         WHERE i.request_id = ? AND i.item_kind = 'decision'`,
      )
      .all(request.id) as Array<{ position: number; text: string }>;
    const { overlaps, scan } = findKnowledgeCandidateOverlaps(
      this.db,
      { projectId: request.projectId, requestId: request.id, createdAtOrBefore: nowIso() },
      decisions.map(({ text }) => ({ title: text, body: "" })),
    );
    return { hints: new Map(decisions.map(({ position }, index) => [position, overlaps[index]!])), scan };
  }

  private knowledgeContext(
    base: Pick<AgentReviewContextItem, "itemKind" | "id" | "state" | "seen" | "overlaps">,
    record: KnowledgeRecord,
    later: LaterSessions["shown"],
    sessions: Map<string, SessionRow>,
    sources: SessionSources,
  ): AgentReviewContextItem {
    const review = record.review;
    const shown = sources
      .mark(later?.sessions ?? [], ({ id }) => id)
      .map((session) => ({ ...session, title: clipToJsonWidth(session.title, SESSION_TITLE_WIDTH).text }));
    const omitted = Math.max((later?.counts.sessionCount ?? shown.length) - shown.length, 0);
    return {
      ...base,
      kind: record.kind,
      title: record.title,
      body: record.body,
      tags: record.tags,
      references: record.references,
      appliesTo: record.appliesTo,
      ...(record.forkedWith ? { forked: true } : {}),
      createdAt: record.createdAt,
      ...(record.lastConfirmedAt ? { lastConfirmedAt: record.lastConfirmedAt } : {}),
      doubt: {
        ...(record.possiblyStale ? { possiblyStale: { reason: record.possiblyStale.reason, ...later?.counts } } : {}),
        ...(review ? reviewDoubt(review, sessions) : {}),
      },
      ...(shown.length > 0 ? { laterSessions: shown } : {}),
      ...(omitted > 0 ? { laterSessionsOmitted: omitted } : {}),
      ...(record.unreadable ? { unreadable: record.unreadable } : {}),
    };
  }

  private sessionContext(
    session: SessionRow | undefined,
    others: SiblingDecisionRow[],
  ): AgentReviewSessionContext | undefined {
    if (!session) return undefined;
    const title = clipToJsonWidth(session.title, SESSION_TITLE_WIDTH);
    const { values, marks } = readFields("sessions", session, ["workSummary"]);
    const outcomes = values.workSummary?.outcomes ?? [];
    const shownOutcomes = outcomes
      .slice(0, SESSION_OUTCOMES_SHOWN)
      .map((value) => bounded(value, SESSION_OUTCOME_LIMIT));
    const shownOthers = others
      .slice(0, SIBLING_DECISIONS_SHOWN)
      .map((row) => bounded(row.text, SIBLING_DECISION_LIMIT));
    // With neither stored, the excerpt would read as a Session without content; its summary says what it was.
    const blank = outcomes.length === 0 && !values.workSummary?.decisions?.length;
    const summary = blank ? truncateAtCodeUnitLimit(session.summary_start, SESSION_SUMMARY_LIMIT) : undefined;
    return {
      id: session.id,
      title: title.text,
      ...(title.truncated ? { titleTruncated: true } : {}),
      completedAt: session.completed_at,
      checkout: storedSource(session.checkout),
      ...(marks.unreadable ? {} : { outcomes: shownOutcomes.map((value) => value.text) }),
      ...(outcomes.length > shownOutcomes.length || shownOutcomes.some((value) => value.truncated)
        ? { outcomesTruncated: true }
        : {}),
      otherDecisions: shownOthers.map((value) => value.text),
      ...(others.length > shownOthers.length || shownOthers.some((value) => value.truncated)
        ? { otherDecisionsTruncated: true }
        : {}),
      ...(summary ? { summary: summary.text, ...(summary.truncated ? { summaryTruncated: true } : {}) } : {}),
      ...marks,
    };
  }

  /** Writes nothing, and answers nothing, while what later work says of the Knowledge judged cannot be read. */
  private apply(
    request: RequestRow,
    rootPath: string,
    input: SubmitAgentReviewVerdictsInput,
    normalized: readonly NormalizedVerdict[],
    hash: string,
    pending: PendingRows,
  ): { applied: Applied } | IndexBehind {
    const submissionId = randomUUID();
    const at = nowIso();
    const behind = withheld(pending);
    if (behind) return { reason: "index_behind", completeness: behind };
    const redactions: RedactionSummary[] = [];
    const resultByKey = new Map<string, AgentReviewVerdictResult>();
    for (const verdict of normalized) {
      const key = itemKey(verdict.itemKind, verdict.itemId);
      const item = pending.items.get(key);
      if (!item) {
        resultByKey.set(key, { itemKind: verdict.itemKind, itemId: verdict.itemId, outcome: "not_in_request" });
        continue;
      }
      // A decided item keeps its verdict: writing over it would take it off the list a person overturns from.
      if (item.outcome) {
        resultByKey.set(key, { itemKind: verdict.itemKind, itemId: verdict.itemId, outcome: "skipped_reviewed" });
        continue;
      }
      const reason = redactText(verdict.reason);
      redactions.push(reason.redactions);
      const decided = this.decide(request, rootPath, item, verdict, reason.value, pending, at);
      if (decided.outcome === "not_read") {
        resultByKey.set(key, { itemKind: verdict.itemKind, itemId: verdict.itemId, outcome: decided.outcome });
        continue;
      }
      if (decided.outcome === "knowledge_rejected") {
        resultByKey.set(key, {
          itemKind: verdict.itemKind,
          itemId: verdict.itemId,
          outcome: decided.outcome,
          knowledgeOutcome: decided.knowledgeOutcome,
          ...(decided.knowledgeReason ? { knowledgeReason: decided.knowledgeReason } : {}),
        });
        continue;
      }
      this.db
        .prepare(
          `UPDATE agent_review_request_items
           SET submission_id = ?, verdict = ?, outcome = ?, reason = ?, knowledge_id = ?, decided_at = ?,
               decision_sequence = ?
           WHERE id = ?`,
        )
        .run(
          submissionId,
          verdict.verdict,
          decided.outcome,
          reason.value,
          decided.knowledgeId ?? null,
          at,
          nextDecisionSequence(this.db, item.project_id, item.item_kind, item.item_id),
          item.id,
        );
      if (decided.redactions) redactions.push(decided.redactions);
      resultByKey.set(key, {
        itemKind: verdict.itemKind,
        itemId: verdict.itemId,
        outcome: decided.outcome,
        ...(decided.knowledgeId ? { knowledgeId: decided.knowledgeId } : {}),
        ...(decided.conventionWithdrawn ? { conventionWithdrawn: true as const } : {}),
      });
    }
    // Item ids are the caller's text; the response and a replay both return the stored form.
    const results = redactStored(
      "agent_review_submissions",
      "results_json",
      input.verdicts.map((verdict) => resultByKey.get(itemKey(verdict.itemKind, verdict.itemId))!),
    );
    redactions.push(results.redactions);
    this.db
      .prepare(
        `INSERT INTO agent_review_submissions (id, request_id, project_id, idempotency_key, payload_hash, results_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(submissionId, request.id, request.project_id, input.idempotencyKey, hash, JSON.stringify(results.value), at);
    if (closesRequest(input.complete, results.value)) this.close(request, "completed", at);
    else this.settle(request.id, at);
    return { applied: { results: results.value, redactions: combineRedactionSummaries(...redactions) } };
  }

  private close(request: RequestRow, status: "completed" | "cancelled", at: string): void {
    const completed = status === "completed";
    this.db
      .prepare(
        `UPDATE agent_review_requests
         SET status = ?, completed_at = ?, failure_reason = ?, completion_pages_json = ?
         WHERE id = ? AND status IN ${OPEN_SQL}`,
      )
      .run(
        status,
        at,
        completed ? null : NO_ITEMS_LEFT_REASON,
        completed ? this.storedCompletionPages(request) : null,
        request.id,
      );
  }

  /** Only an unchanged pending row is written; anything else is skipped. */
  private decide(
    request: RequestRow,
    rootPath: string,
    item: ItemRow,
    verdict: NormalizedVerdict,
    reason: string,
    pending: PendingRows,
    at: string,
  ): Decided {
    const current = currentOf(item, pending);
    if (!current) return { outcome: "skipped_stale" };
    if (!current.pending) return { outcome: "skipped_reviewed" };
    if (current.fingerprint !== item.fingerprint) return { outcome: "skipped_stale" };
    if (verdict.seen !== this.seenOf(item)) return { outcome: "not_read" };
    if (verdict.itemKind === "knowledge") return this.decideKnowledge(request, rootPath, item, pending, verdict);
    if (verdict.itemKind === "decision") {
      const row = pending.decisions.get(item.item_id)!;
      let status: "confirmed" | "rejected" | "promoted" = verdict.verdict === "confirm" ? "confirmed" : "rejected";
      let knowledgeId: string | null = null;
      let redactions: RedactionSummary | undefined;
      if (verdict.verdict === "promote") {
        const draft = verdict.knowledge;
        if (!draft) return { outcome: "skipped_stale" };
        const promoted = {
          projectRoot: rootPath,
          idempotencyKey: `agent-review-${request.id}-${item.item_id}`,
          sessionId: row.session_id,
          kind: draft.kind ?? "decision",
          title: draft.title,
          body: draft.body,
          ...(draft.tags ? { tags: draft.tags } : {}),
          ...(draft.references ? { references: draft.references } : {}),
          ...(draft.appliesTo ? { appliesTo: draft.appliesTo } : {}),
        };
        const recorded = this.dependencies.recordKnowledge(promoted, { actor: "agent" });
        if (recorded.outcome !== "knowledge_recorded") return knowledgeRejected(recorded);
        status = "promoted";
        knowledgeId = recorded.knowledge.id;
        redactions = recorded.redactions;
      }
      this.db
        .prepare(
          `UPDATE session_decisions
           SET review_status = ?, reviewed_at = ?, knowledge_id = ?, reviewed_by = 'agent', review_reason = ?,
               review_request_id = ?
           WHERE id = ?`,
        )
        .run(status, at, knowledgeId, reason, request.id, row.id);
      return { outcome: "applied", ...(knowledgeId ? { knowledgeId } : {}), ...(redactions ? { redactions } : {}) };
    }
    const row = pending.candidates.get(item.item_id)!;
    let knowledgeId: string | null = null;
    let redactions: RedactionSummary | undefined;
    if (verdict.verdict === "accept") {
      const edits = verdict.edits ?? {};
      const lists = copiedLists(toCandidate(row), edits);
      if ("outcome" in lists) return knowledgeRejected(lists);
      const accepted = {
        projectRoot: rootPath,
        idempotencyKey: `agent-review-${request.id}-${row.id}`,
        kind: edits.kind ?? row.kind,
        title: edits.title?.trim() || row.title,
        body: edits.body?.trim() || row.body,
        ...(row.session_id ? { sessionId: row.session_id } : {}),
        ...lists,
      };
      const recorded = this.dependencies.recordKnowledge(accepted, { actor: "agent", sourceIsLive: true });
      if (recorded.outcome !== "knowledge_recorded") return knowledgeRejected(recorded);
      knowledgeId = recorded.knowledge.id;
      redactions = recorded.redactions;
    }
    this.db
      .prepare(
        `UPDATE knowledge_candidates
         SET status = ?, decided_at = ?, knowledge_id = ?, reviewed_by = 'agent', review_reason = ?, review_request_id = ?
         WHERE id = ?`,
      )
      .run(verdict.verdict === "accept" ? "accepted" : "rejected", at, knowledgeId, reason, request.id, row.id);
    return { outcome: "applied", ...(knowledgeId ? { knowledgeId } : {}), ...(redactions ? { redactions } : {}) };
  }

  /**
   * What the read of an open item sends and its verdict brings back: the state the snapshot stored, which the source
   * still has while the item is open; for Knowledge its revision, which every write moves.
   */
  private seenOf(item: ItemRow, sent?: KnowledgeRow): string {
    if (item.item_kind !== "knowledge") return item.fingerprint.slice(0, SEEN_LENGTH);
    // A context takes it from the row it is sending; a verdict reads it, as an earlier one may have written the record.
    return sent
      ? knowledgeRevision(readConnectionDatabaseId(this.db), { ...sent, change_seq: sent.change_seq! })
      : (readKnowledgeRevision(this.db, item.item_id) ?? "");
  }

  private decideKnowledge(
    request: RequestRow,
    rootPath: string,
    item: ItemRow,
    pending: PendingRows,
    verdict: Extract<NormalizedVerdict, { itemKind: "knowledge" }>,
  ): Decided {
    const old = pending.knowledge.get(verdict.itemId)!.record;
    if (verdict.verdict !== "supersede") {
      const updated = this.dependencies.updateKnowledge(
        {
          projectRoot: rootPath,
          knowledgeId: old.id,
          ...(verdict.verdict === "confirm" ? { confirm: true } : { status: "archived" as const }),
        },
        "agent",
        item.id,
      );
      return updated.outcome === "knowledge_updated"
        ? {
            outcome: "applied",
            ...(updated.warnings?.includes(CONVENTION_WITHDRAWN_WARNING) ? { conventionWithdrawn: true as const } : {}),
          }
        : knowledgeRejected(updated);
    }
    const draft = verdict.knowledge;
    if (!draft) return { outcome: "skipped_stale" };
    const lists = copiedLists(old, draft);
    if ("outcome" in lists) return knowledgeRejected(lists);
    const recorded = this.dependencies.recordKnowledge(
      {
        projectRoot: rootPath,
        idempotencyKey: `agent-review-${request.id}-${old.id}`,
        kind: draft.kind ?? old.kind,
        title: draft.title,
        body: draft.body,
        ...lists,
        supersedesId: old.id,
      },
      { actor: "agent", verdictId: item.id },
    );
    if (recorded.outcome !== "knowledge_recorded") return knowledgeRejected(recorded);
    return {
      outcome: "applied",
      knowledgeId: recorded.knowledge.id,
      redactions: recorded.redactions,
      ...(recorded.warnings?.includes(CONVENTION_WITHDRAWN_WARNING) ? { conventionWithdrawn: true as const } : {}),
    };
  }

  private replay(requestId: string, idempotencyKey: string, hash: string): SubmitAgentReviewVerdictsResult | undefined {
    const previous = this.db
      .prepare(
        "SELECT id, payload_hash, results_json FROM agent_review_submissions WHERE request_id = ? AND idempotency_key = ?",
      )
      .get(requestId, idempotencyKey) as SubmissionRow | undefined;
    if (!previous) return undefined;
    if (previous.payload_hash !== hash) return { outcome: "rejected", reason: "idempotency_conflict", requestId };
    const results = decode(CELLS.agent_review_submissions.results_json, previous.results_json);
    return {
      ...this.submitted(requestId, results.kind === "value" ? (results.value as AgentReviewVerdictResult[]) : [], true),
      ...(results.kind === "unreadable" ? { unreadable: ["results"] } : {}),
    };
  }

  /** The answer of a submission from the request as the transaction that stored or found it leaves it. */
  private submitted(requestId: string, results: AgentReviewVerdictResult[], duplicate: boolean) {
    const row = this.requestRow(requestId)!;
    const request = this.toRequests([row])[0]!;
    return {
      outcome: "agent_review_verdicts_submitted" as const,
      request,
      results,
      duplicate,
      ...conventionWarnings(results),
      ...(request.status === "completed" ? { completion: this.completionOf(row) } : {}),
    };
  }

  private completionOf(row: RequestRow): Completion {
    const { unreadable, ...touched } = this.touchedPages(row);
    const completeness = completenessOf(touched);
    return {
      knowledgePages: touched.items,
      total: touched.total,
      ...(unreadable ? { unreadable } : {}),
      ...(completeness.state === "complete" ? {} : { completeness }),
    };
  }

  /**
   * A request has no stored list when it was completed before schema 40, or while the state of the pages was behind: it
   * is then computed, as it is for a list nobody can read, which the answer says.
   */
  private touchedPages(row: RequestRow): TouchedPages & Unreadable<"knowledgePages"> {
    const stored = decode(CELLS.agent_review_requests.completion_pages_json, row.completion_pages_json);
    if (stored.kind === "value") return storedPages(stored.value);
    const computed = this.completionPages(row.id, row.project_id);
    return stored.kind === "unreadable" ? { ...computed, unreadable: ["knowledgePages"] } : computed;
  }

  /** The titles are masked page by page; the list is one document of its own. Only a list that misses no page is kept. */
  private storedCompletionPages(request: RequestRow): string | null {
    const { total, items, state } = this.completionPages(request.id, request.project_id);
    if (state.state !== "complete") return null;
    return JSON.stringify(redactStoredCopy("agent_review_requests", "completion_pages_json", { total, items }).value);
  }

  private completionPages(requestId: string, projectId: string): TouchedPages {
    const applied = new Set(
      (
        this.db
          .prepare(
            `SELECT DISTINCT source_session_id FROM agent_review_request_items
             WHERE request_id = ? AND outcome = 'applied' AND source_session_id IS NOT NULL`,
          )
          .all(requestId) as Array<{ source_session_id: string }>
      ).map((row) => row.source_session_id),
    );
    const { pages, total, state } = this.dependencies.pages.ofReview(projectId, applied, MAX_COMPLETION_PAGES);
    return {
      items: pages.map(({ slug, title, cites, waits, unreadable }) => ({
        slug,
        title,
        reasons: [
          ...(cites ? (["cites_reviewed_session"] as const) : []),
          ...(waits ? (["queued_for_update"] as const) : []),
          ...(unreadable ? (["sections_unreadable"] as const) : []),
        ],
      })),
      total: total ?? null,
      state,
    };
  }

  private reviewedByAgent(
    projectId: string,
    kind: AgentReviewItemKind,
    itemId: string,
  ):
    | { knowledgeId: string | undefined; requestId: string | undefined }
    | Extract<OverturnAgentReviewResult, { outcome: "rejected" }> {
    const table = kind === "decision" ? "session_decisions" : "knowledge_candidates";
    const row = this.db
      .prepare(`SELECT reviewed_by, knowledge_id, review_request_id FROM ${table} WHERE id = ? AND project_id = ?`)
      .get(itemId, projectId) as
      { reviewed_by: string | null; knowledge_id: string | null; review_request_id: string | null } | undefined;
    if (row?.reviewed_by !== "agent") return { outcome: "rejected", reason: "not_agent_reviewed" };
    return { knowledgeId: row.knowledge_id ?? undefined, requestId: row.review_request_id ?? undefined };
  }

  /**
   * Archives the rule a verdict created, only while it is still active: a replaced or deleted one is left alone. One that
   * is someone else's decision by now refuses the whole overturn, before anything is written.
   */
  private archiveCreated(
    projectId: string,
    projectRoot: string,
    knowledgeId: string | undefined,
  ): CreatedKnowledge | AgentReviewFailure {
    const current = knowledgeId
      ? (this.db
          .prepare("SELECT id, status FROM knowledge WHERE id = ? AND project_id = ?")
          .get(knowledgeId, projectId) as { id: string; status: KnowledgeStatus } | undefined)
      : undefined;
    if (!current) return { ...(knowledgeId ? { id: knowledgeId } : {}), action: "missing" };
    if (current.status !== "active") return { id: current.id, action: "unchanged", status: current.status };
    const taken = takenOver(this.db, current.id);
    if (taken)
      return {
        outcome: "rejected",
        reason: taken === "unreadable" ? "history_unreadable" : "created_knowledge_kept",
        knowledgeId: current.id,
      };
    const updated = this.dependencies.updateKnowledge(
      { projectRoot, knowledgeId: current.id, status: "archived" },
      "user",
    );
    if (updated.outcome !== "knowledge_updated") throw new Error(`Created Knowledge not archived: ${updated.outcome}`);
    return { id: current.id, action: "archived", status: "archived" };
  }

  /** Undoes one Knowledge verdict. Each undo step happens only while nothing else changed that Knowledge since then. */
  private undoKnowledgeVerdict(
    projectId: string,
    projectRoot: string,
    decision: ItemRow,
  ): OverturnDetail | AgentReviewFailure {
    const knowledgeId = decision.item_id;
    let undone: UndoneVerdict = { action: "unchanged" };
    let created: CreatedKnowledge | undefined;
    if (decision.verdict === "confirm") {
      const since = decision.decided_at ?? "";
      const withdrawn = this.dependencies.withdrawConfirmation(projectId, knowledgeId, since, decision.id);
      if (withdrawn?.withdrawn) undone = { action: "confirmation_withdrawn" };
    } else {
      const archive = standingArchive(this.db, knowledgeId, decision);
      if (archive === "unreadable") return { outcome: "rejected", reason: "history_unreadable", knowledgeId };
      if (decision.verdict === "supersede") {
        const successor = this.archiveCreated(projectId, projectRoot, decision.knowledge_id ?? undefined);
        if ("outcome" in successor) return successor;
        created = successor;
      }
      if (archive) undone = this.restoreArchived(projectId, projectRoot, knowledgeId, archive);
    }
    const knowledge = this.knowledgeRows(projectId, [knowledgeId])[0]!;
    return {
      reviewedKnowledge: { knowledge: toKnowledge(knowledge), ...undone },
      ...(created ? { knowledge: created } : {}),
    };
  }

  /**
   * With the convention mark the archive withdrew. Not when an earlier version is active again: that can only have been
   * chosen after the verdict, and restoring this one would archive it.
   */
  private restoreArchived(
    projectId: string,
    projectRoot: string,
    knowledgeId: string,
    archive: { id: string },
  ): UndoneVerdict {
    const [row] = this.knowledgeRows(projectId, [knowledgeId]);
    if (row?.status !== "archived") return { action: "unchanged" };
    const restoredRow = { id: row.id, projectId, status: "active", supersedesId: row.supersedes_id ?? null };
    if (supersession(this.db, [row.id], new Map([[row.id, restoredRow]])).superseded.length > 0)
      return { action: "unchanged" };
    const restored = this.dependencies.updateKnowledge({ projectRoot, knowledgeId, status: "active" }, "user");
    if (restored.outcome !== "knowledge_updated") return { action: "unchanged" };
    const mark = markWithdrawnBy(this.db, archive);
    const convention = mark && putBackConvention(this.db, projectId, knowledgeId, mark);
    return { action: "restored", ...(convention ? { convention } : {}) };
  }

  private pendingRows(request: RequestRow, itemIds: readonly string[]): PendingRows {
    const itemRows = this.db
      .prepare(
        "SELECT * FROM agent_review_request_items WHERE request_id = ? AND item_id IN (SELECT value FROM json_each(?))",
      )
      .all(request.id, JSON.stringify(itemIds)) as ItemRow[];
    return {
      items: new Map(itemRows.map((item) => [itemKey(item.item_kind, item.item_id), item])),
      ...this.currentRows(request.project_id, itemRows, stalenessOnce(this.db, [request.project_id])),
    };
  }

  /**
   * Each undecided item of an open request whose source is still there, by item row id: the fingerprint it stored and
   * the one its source has now (carried across migration 57's respelling, `stored-time-hashes.ts`).
   */
  public openItemFingerprints(): Map<string, { stored: string; current: string }> {
    const itemRows = this.db
      .prepare(
        `SELECT i.* FROM agent_review_request_items i
         JOIN agent_review_requests r ON r.id = i.request_id AND r.status IN (SELECT value FROM json_each(?))
         WHERE i.outcome IS NULL`,
      )
      .all(JSON.stringify(OPEN_STATUSES.agent_review_requests)) as ItemRow[];
    const fingerprints = new Map<string, { stored: string; current: string }>();
    for (const projectId of new Set(itemRows.map((item) => item.project_id))) {
      const items = itemRows.filter((item) => item.project_id === projectId);
      const rows = this.sourceRows(projectId, items, stalenessOnce(this.db, [projectId]));
      for (const item of items) {
        const current = sourceOf(item, rows);
        if (current) fingerprints.set(item.id, { stored: item.fingerprint, current: current.fingerprint });
      }
    }
    return fingerprints;
  }

  /** With `shown` later Sessions of each Knowledge in full, when that is given. */
  private currentRows(
    projectId: string,
    itemRows: readonly ItemRow[],
    staleness: StalenessOnce,
    shown?: number,
  ): CurrentRows {
    const overturned = this.db
      .prepare(
        `SELECT i.item_id FROM (SELECT DISTINCT value ->> 0 AS kind, value ->> 1 AS id FROM json_each(?)) ids
         CROSS JOIN ${throughIndex("idx_agent_review_items_overturned", "i")}
           ON i.project_id = ? AND i.item_kind = ids.kind AND i.item_id = ids.id
         WHERE i.overturned_at IS NOT NULL`,
      )
      .all(JSON.stringify(itemRows.map((item) => [item.item_kind, item.item_id])), projectId) as Array<{
      item_id: string;
    }>;
    return {
      ...this.sourceRows(projectId, itemRows, staleness, shown),
      overturned: new Set(overturned.map((row) => row.item_id)),
    };
  }

  /** What an item's fingerprint is computed from; a migration reads it before the overturned items have their index. */
  private sourceRows(
    projectId: string,
    itemRows: readonly ItemRow[],
    staleness: StalenessOnce,
    shown?: number,
  ): SourceRows {
    const idsOf = (kind: AgentReviewItemKind): string[] =>
      itemRows.filter((item) => item.item_kind === kind).map((item) => item.item_id);
    const decisionIds = idsOf("decision");
    const candidateIds = idsOf("candidate");
    const decisions = decisionIds.length
      ? (this.db
          .prepare(
            `SELECT ${decisionColumns("d")}, s.voided_at AS session_voided_at, s.completed_at AS session_completed_at
             FROM session_decisions d JOIN sessions s ON s.id = d.session_id
             WHERE d.project_id = ? AND d.id IN (SELECT value FROM json_each(?))`,
          )
          .all(projectId, JSON.stringify(decisionIds)) as DecisionRow[])
      : [];
    const candidates = candidateIds.length
      ? (this.db
          .prepare(`${CANDIDATE_SELECT} WHERE c.project_id = ? AND c.id IN (SELECT value FROM json_each(?))`)
          .all(projectId, JSON.stringify(candidateIds)) as SelectedCandidateRow[])
      : [];
    const scans: PendingCompleteness[] = [];
    const knowledge = this.trusted(this.knowledgeRows(projectId, idsOf("knowledge")), scans, staleness);
    const undecided = itemRows.flatMap((item) =>
      item.item_kind === "knowledge" && item.outcome === null ? (knowledge.get(item.item_id) ?? []) : [],
    );
    return {
      scans,
      later: this.dependencies.laterSessionsOf(
        undecided.map(({ record }) => record),
        scans,
        staleness,
        shown,
      ),
      decisions: new Map(decisions.map((row) => [row.id, row])),
      candidates: new Map(candidates.map((row) => [row.id, row])),
      knowledge,
    };
  }

  /**
   * One primary-key seek per ID and one for its project, in a fixed order. Written as `k.id IN (...) AND k.project_id = ?`, the planner walked
   * the whole project's Knowledge through a project index on a file without statistics, and scanned the table when the
   * statistics claimed one row per table.
   */
  private knowledgeRows(projectId: string | undefined, ids: readonly string[]): KnowledgeRow[] {
    if (ids.length === 0) return [];
    return this.db
      .prepare(
        `SELECT ${knowledgeColumns("k", ["change_seq"])}, p.name AS project_name FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
         CROSS JOIN ${throughIndex("sqlite_autoindex_projects_1", "p")} ON p.id = k.project_id
         ${projectId ? "WHERE k.project_id = ?" : ""}`,
      )
      .all(JSON.stringify([...new Set(ids)]), ...(projectId ? [projectId] : [])) as KnowledgeRow[];
  }

  private sessions(projectId: string, ids: readonly string[]): Map<string, SessionRow> {
    if (ids.length === 0) return new Map();
    const rows = this.db
      .prepare(
        `SELECT id, title, substr(summary, 1, ${SESSION_SUMMARY_LIMIT + 1}) AS summary_start, completed_at, voided_at,
           checkout, work_summary_json
         FROM sessions
         WHERE project_id = ? AND id IN (SELECT value FROM json_each(?))`,
      )
      .all(projectId, JSON.stringify(ids)) as SessionRow[];
    return new Map(rows.map((row) => [row.id, row]));
  }

  /**
   * Each Session's first live decisions in position order, one more than shown (to tell that more exist), leaving out
   * the request's own decisions: they are its items, read on some page. One seek of the snapshot's (request, kind, item)
   * key per decision, so an excerpt does not depend on which items share its page.
   */
  private siblingDecisions(requestId: string, sessionIds: readonly string[]): Map<string, SiblingDecisionRow[]> {
    const grouped = new Map<string, SiblingDecisionRow[]>();
    if (sessionIds.length === 0) return grouped;
    const rows = this.db
      .prepare(
        `SELECT session_id, id, text FROM (
           SELECT session_id, id, text, position,
                  ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY position) AS rank
           FROM session_decisions d
           WHERE d.session_id IN (SELECT value FROM json_each(?)) AND ${LIVE_DECISION_SQL("d")}
             AND NOT EXISTS (
               SELECT 1 FROM ${throughIndex("sqlite_autoindex_agent_review_request_items_2", "x")}
               WHERE x.request_id = ? AND x.item_kind = 'decision' AND x.item_id = d.id)
         ) WHERE rank <= ? ORDER BY session_id, position`,
      )
      .all(JSON.stringify(sessionIds), requestId, SIBLING_DECISIONS_SHOWN + 1) as SiblingDecisionRow[];
    for (const row of rows) {
      const group = grouped.get(row.session_id) ?? [];
      group.push(row);
      grouped.set(row.session_id, group);
    }
    return grouped;
  }

  private decisionRow(projectId: string, id: string): SessionDecisionRow | undefined {
    return this.db
      .prepare(`SELECT ${decisionColumns("d")} FROM session_decisions d WHERE d.id = ? AND d.project_id = ?`)
      .get(id, projectId) as SessionDecisionRow | undefined;
  }

  private candidateRow(projectId: string, id: string): CandidateRow | undefined {
    return this.db.prepare(`${CANDIDATE_SELECT} WHERE c.id = ? AND c.project_id = ?`).get(id, projectId) as
      CandidateRow | undefined;
  }

  /** The request a context call names, and the project its claim is for: the folder's, or the request's own. */
  private resolve(
    input: AgentReviewContextQuery,
  ):
    | { requestId: string; scope: OneProject<{ projectId: string } | { projectRoot: string }> }
    | Extract<AgentReviewContextResult, { outcome: "not_found" | "skipped" }> {
    if (input.requestId) {
      const row = this.requestRow(input.requestId);
      if (!row) return { outcome: "not_found", requestId: input.requestId };
      const policy = this.dependencies.checkProjectById(row.project_id);
      return policy.allowed ? { requestId: row.id, scope: forProject(policy) } : skippedById(row.project_id, policy);
    }
    if (!input.projectRoot) return { outcome: "not_found", requestId: undefined };
    const policy = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!policy.allowed) return skippedByRoot(policy);
    const open = this.db
      .prepare(
        `${requestSelect(throughIndex("idx_agent_review_requests_open_project", "r"))}
         WHERE r.project_id = ? AND r.status IN ${OPEN_SQL}`,
      )
      .get(policy.project.id) as RequestRow | undefined;
    const current = currentRequest("agent_review_requests", open, () => this.newestRequestOf(policy.project.id));
    return current
      ? { requestId: current.id, scope: forFolder(policy) }
      : { outcome: "not_found", requestId: undefined };
  }

  private newestRequestOf(projectId: string): RequestRow | undefined {
    return this.db
      .prepare(
        `${requestSelect(throughIndex("idx_agent_review_requests_date", "r"))}
         WHERE r.project_id = ? ORDER BY r.requested_at DESC, r.id DESC LIMIT 1`,
      )
      .get(projectId) as RequestRow | undefined;
  }

  private requestRow(id: string): RequestRow | undefined {
    return this.db
      .prepare(`${requestSelect(throughIndex("sqlite_autoindex_agent_review_requests_1", "r"))} WHERE r.id = ?`)
      .get(id) as RequestRow | undefined;
  }

  private request(id: string): AgentReviewRequest | undefined {
    const row = this.requestRow(id);
    return row ? this.toRequests([row])[0] : undefined;
  }

  private toRequests(rows: readonly RequestRow[]): AgentReviewRequest[] {
    if (rows.length === 0) return [];
    const counts = new Map(
      (
        this.db
          .prepare(
            `SELECT request_id, COUNT(*) AS item_count,
                    SUM(item_kind = 'decision') AS decision_count,
                    SUM(item_kind = 'candidate') AS candidate_count,
                    SUM(item_kind = 'knowledge') AS knowledge_count,
                    SUM(outcome = 'applied') AS applied_count,
                    SUM(outcome IN ('skipped_stale', 'skipped_reviewed')) AS skipped_count,
                    SUM(outcome IS NULL) AS open_count
             FROM agent_review_request_items
             WHERE request_id IN (SELECT value FROM json_each(?)) GROUP BY request_id`,
          )
          .all(JSON.stringify(rows.map((row) => row.id))) as RequestCountRow[]
      ).map((row) => [row.request_id, row]),
    );
    return rows.map((row) => {
      const count = counts.get(row.id);
      return {
        id: row.id,
        projectId: row.project_id,
        ...(row.project_name ? { projectName: row.project_name } : {}),
        status: row.status,
        requestedAt: row.requested_at,
        ...(row.started_at ? { startedAt: row.started_at } : {}),
        ...(row.completed_at ? { completedAt: row.completed_at } : {}),
        ...(row.failure_reason ? { failureReason: row.failure_reason } : {}),
        itemCount: count?.item_count ?? 0,
        omittedCount: row.omitted_count,
        decisionCount: count?.decision_count ?? 0,
        candidateCount: count?.candidate_count ?? 0,
        knowledgeCount: count?.knowledge_count ?? 0,
        appliedCount: count?.applied_count ?? 0,
        skippedCount: count?.skipped_count ?? 0,
        openCount: count?.open_count ?? 0,
      };
    });
  }

  private withKnowledgePages(requests: AgentReviewRequest[], rows: readonly RequestRow[]): AgentReviewRequest[] {
    const completed = rows.filter((row) => row.status === "completed");
    if (completed.length === 0) return requests;
    this.dependencies.pages.catchUp();
    const pagesById = new Map(completed.map((row) => [row.id, this.touchedPages(row)]));
    const projectIds = [...new Set(completed.map((row) => row.project_id))];
    const slugs = [...new Set([...pagesById.values()].flatMap(({ items }) => items.map((page) => page.slug)))];
    const waiting = new Map(
      projectIds.map((projectId) => [projectId, this.dependencies.pages.waitingOf(projectId, slugs)]),
    );
    const savedAt = new Map(
      (slugs.length === 0
        ? []
        : (this.db
            .prepare(
              `SELECT kp.project_id AS project_id, kp.slug AS slug, MAX(v.created_at) AS saved_at
                 FROM knowledge_page_versions v JOIN knowledge_pages kp ON kp.id = v.page_id
                 WHERE kp.project_id IN (SELECT value FROM json_each(?)) AND kp.slug IN (SELECT value FROM json_each(?))
                 GROUP BY kp.project_id, kp.slug`,
            )
            .all(JSON.stringify(projectIds), JSON.stringify(slugs)) as Array<{
            project_id: string;
            slug: string;
            saved_at: string;
          }>)
      ).map((row) => [`${row.project_id}\u0000${row.slug}`, row.saved_at]),
    );
    return requests.map((request) => {
      const pages = pagesById.get(request.id);
      if (!pages) return request;
      const queued = waiting.get(request.projectId)!;
      const knowledgePages = pages.items.map((page): AgentReviewRequestPage => ({
        ...page,
        state: pageState(page, queued, savedAt.get(`${request.projectId}\u0000${page.slug}`), request.completedAt),
      }));
      const state = pages.state.state === "complete" ? queued.state : pages.state;
      const completeness = completenessOf({ ...pages, state });
      return {
        ...request,
        ...joinMarks(request, pages),
        knowledgePages,
        knowledgePagesTotal: pages.total,
        ...(completeness.state === "complete" ? {} : { knowledgePagesCompleteness: completeness }),
      };
    });
  }

  private recoverStale(): void {
    failStalledRequests(this.db, AGENT_REVIEW_REQUESTS);
  }
}

interface Applied {
  results: AgentReviewVerdictResult[];
  redactions: RedactionSummary;
}
