import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  KNOWLEDGE_PAGE_DEFAULTS,
  KNOWLEDGE_PAGE_INSUFFICIENT,
  KNOWLEDGE_PAGE_MAX_CONTENT_CHARS,
  KNOWLEDGE_PAGE_MAX_SECTIONS,
  KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT,
  knowledgePageHeadingKey,
  knowledgePageLimits,
  readInstant,
  type KnowledgePageAuthor,
  type KnowledgePageContext,
  type KnowledgePageCursorRefusal,
  type KnowledgePageTokenRefusal,
  type KnowledgePageWarningCode,
  type KnowledgePageContextQuery,
  type KnowledgePageContextResult,
  type KnowledgePageContextSession,
  type KnowledgePageContextSessionReason,
  type KnowledgePageContextSessionStub,
  type KnowledgePageDigest,
  type KnowledgePageFocusedContext,
  type KnowledgePageListQuery,
  type KnowledgePageListResult,
  type KnowledgePageNotFoundResult,
  type MarkKnowledgePageCheckedInput,
  type MarkKnowledgePageCheckedResult,
  type KnowledgePageLimits,
  type KnowledgePageRecord,
  type KnowledgePageReviewContext,
  type KnowledgePageReviewFallback,
  type KnowledgePageNotListed,
  type KnowledgePageRetryMaterial,
  type KnowledgePageReviewReason,
  type KnowledgePageReviewSection,
  type KnowledgePageSection,
  type KnowledgePageSectionChanges,
  type KnowledgePageSectionReviewReason,
  type KnowledgePageSize,
  type KnowledgePageSkippedResult,
  type KnowledgePageVersionConflictResult,
  type KnowledgePageVersionRecord,
  type KnowledgePageVersionCountResult,
  type KnowledgePageVersionListResult,
  type KnowledgePageVersionResult,
  type PolicyDecision,
  type RequestKnowledgePageUpdateInput,
  type RequestKnowledgePageUpdateResult,
  type SaveKnowledgePageInput,
  type SaveKnowledgePageResult,
  type UpdateKnowledgePageInput,
  type UpdateKnowledgePageResult,
  type WorkSummarySections,
} from "@work-intelligence/core";
import { boundedEditDistance, nowIso, truncateAtCodeUnitLimit } from "@work-intelligence/shared";
import { codedWarnings, type CodedWarning } from "./coded-warnings.js";
import { readPreviousVersionId, readVersionSummaries } from "./knowledge-page-versions.js";
import { combineRedactionSummaries, redactText } from "./secret-redaction.js";
import { redactStored } from "./stored-json-shapes.js";
import { parseChangedFiles, parseJson, parseWorkSummarySections } from "./session-record-codecs.js";
import { hasTerm, parseQueryWords, tokenize } from "./search-text.js";
import {
  arrivalFilter,
  basisDigest,
  mayReturn,
  knownRevision,
  movedBasis,
  NOT_IN_PROGRESS,
  atOrBefore,
  type PagePoint,
  pageBasis,
  parseBasis,
  readLinkedSessions,
  readPageBasis,
  readReadableSessions,
  idsOf,
  progressSession,
  readChangedCitations,
  returnedAmong,
  serializeBasis,
  citedSessionFiles,
  type PageBasis,
  type PageEvidence,
  type ProgressSession,
  type ProgressSessionRow,
  type ReviewBasis,
  type SessionFileColumns,
} from "./knowledge-page-progress.js";
import { byPosition, placeUnder, SessionsAfter, type PageWaiting } from "./knowledge-page-waiting.js";
import type { ReminderFacts } from "./attention-facts.js";
import { currentDataRevision } from "./session-receipt.js";
import {
  baselineOf,
  parseMarks,
  sourceNeedsCheck,
  voidReasons,
  type SectionMark,
} from "./knowledge-page-source-marks.js";
import { runImmediateTransaction, runReadTransaction } from "./sqlite-transaction.js";
import { compareSqlText } from "./sql-text-order.js";
import { throughIndex } from "./database-schema.js";
import {
  byIdList,
  ID_PROJECT_MATCH,
  idListJson,
  idProjectListJson,
  perTrackedProject,
  TRACKED_PROJECT_IDS_SQL,
} from "./query/single-candidate.js";
import { pairedLinks } from "./query/link-candidates.js";
import { refusal } from "./policy-helper.js";
import { writeFor } from "./observation-stamp.js";

function focusedContext(
  page: KnowledgePageRecord,
  query: KnowledgePageContextQuery,
  tokenFor: (hidden: bigint) => string,
): KnowledgePageFocusedContext {
  const wanted = new Set((query.headings ?? []).map(knowledgePageHeadingKey));
  const terms = [...new Set(parseQueryWords(query.query ?? "").flatMap((word) => word.terms))];
  const reviewHeadings = new Set((page.reviewSections ?? []).map((section) => section.heading));
  const scores = page.sections.map((section) => {
    if (terms.length === 0) return 0;
    const tokens = new Set(tokenize(`${section.heading}\n${section.content}`));
    return terms.filter((term) => hasTerm(tokens, term)).length;
  });
  const threshold = Math.max(1, Math.ceil(Math.max(0, ...scores) / 2));
  const sections: KnowledgePageFocusedContext["sections"] = [];
  const otherSections: KnowledgePageFocusedContext["otherSections"] = [];
  // `H`: the sections this read does not show while a source they cite needs a check.
  let hidden = 0n;
  page.sections.forEach((section, index) => {
    if (wanted.has(knowledgePageHeadingKey(section.heading)) || scores[index]! >= threshold) {
      sections.push({
        heading: section.heading,
        content: section.content,
        sourceSessionIds: section.sourceSessionIds,
        ...(reviewHeadings.has(section.heading) ? { needsReview: true as const } : {}),
      });
    } else {
      const flagged = reviewHeadings.has(section.heading);
      if (flagged) hidden |= 1n << BigInt(index);
      otherSections.push({
        heading: section.heading,
        chars: section.content.length,
        ...(flagged ? { needsReview: true as const } : {}),
      });
    }
  });
  return {
    outcome: "knowledge_page_context",
    focused: true,
    match: sections.length > 0 ? "sections" : "none",
    page: pageSummary(page),
    sections,
    otherSections,
    reviewToken: tokenFor(hidden),
    sessionsOmitted: true,
    readFullWith: "work_get_knowledge_page_context without query and headings (also returns the Sessions)",
  };
}

function pageSummary(page: KnowledgePageRecord): KnowledgePageFocusedContext["page"] {
  return {
    slug: page.slug,
    title: page.title,
    version: page.version,
    status: page.status,
    newSessionCount: page.newSessionCount,
    updatedAt: page.updatedAt,
    ...(page.needsReview ? { needsReview: true as const } : {}),
    ...(page.updateRequestedAt ? { updateRequestedAt: page.updateRequestedAt } : {}),
  };
}

export interface KnowledgePageDependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
}

type PageRow = {
  id: string;
  project_id: string;
  slug: string;
  title: string;
  question: string;
  sections_json: string;
  version: number;
  sourced_through: string | null;
  update_requested_at: string | null;
  last_author: KnowledgePageAuthor | null;
  created_at: string;
  updated_at: string;
  checked_through_session_id: string | null;
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
  reviewed_through_revision: number;
  review_basis_json: string | null;
  source_marks_json: string | null;
};

/** sourcedThrough: a string is that time, null is unknown, an absent key means the page's own sourced_through. */
type StoredKnowledgePageSection = KnowledgePageSection & { sourcedThrough?: string | null };

/** A stored section beside its mark while a write merges; `serializeStoredSections` never takes the mark. */
type MarkedSection = StoredKnowledgePageSection & { mark?: SectionMark };

interface SectionUpdate {
  upsertSections?: readonly KnowledgePageSection[];
  removeHeadings?: readonly string[];
}

type InvalidCursorResult = KnowledgePageCursorRefusal;
type PageWarning = CodedWarning<KnowledgePageWarningCode>;

type DroppedSourceSessionIds = Array<{ heading: string; sessionIds: string[] }>;

type SectionMerge =
  { sections: StoredKnowledgePageSection[]; changes: KnowledgePageSectionChanges } | { missingHeadings: string[] };

type ContextSessionRow = {
  id: string;
  title: string;
  completed_at: string;
  work_summary_json: string | null;
  receipt_revision?: number;
};

interface VersionWriteOptions {
  idempotencyKey?: string;
  baseVersion?: number;
  /** The token of the read an Agent wrote from. */
  token?: ReviewTokenContent;
  keepReviewedPoint?: boolean;
}

/** Sessions that reached this machine after the page's reviewed revision but finished before its cursor, and map to a section. */
interface LateSessions {
  /** Passed Sessions that can matter now and could not under the stored basis, by key; listed before `rows`. */
  returned: ContextSessionRow[];
  /** Arrivals the progress has not reviewed, oldest arrival first. */
  rows: ContextSessionRow[];
  /** The revision a read may claim once it accounts for every row; lower when more candidates existed than were examined. */
  coveredThrough: number;
  cut: boolean;
}

interface ReviewSources {
  after: CoveragePoint;
  newRows: ContextSessionRow[];
  changedRows: ContextSessionRow[];
  late: LateSessions;
  reviewedRevision: number;
}

type ContextSessionEntry = { row: ContextSessionRow; reasons?: KnowledgePageContextSessionReason[] };

type ContextSessionItem = KnowledgePageContextSession | KnowledgePageContextSessionStub;

interface BudgetedSessions {
  sessions: ContextSessionItem[];
  shown: ContextSessionEntry[];
  stubbed: boolean;
  truncated: boolean;
}

interface ContextSessions {
  /** `ReviewTokenContent.unreturned` of this read. */
  unreturned?: CoveragePoint;
  sessions: ContextSessionItem[];
  truncated: boolean;
  through: CoveragePoint;
  given?: CoveragePoint;
  readStart?: CoveragePoint;
  /** The data revision the read can vouch for: later arrivals stay unreviewed. */
  revision: number;
  shownRows: ContextSessionRow[];
}

/**
 * Where a page read starts, taken before it reads anything: the data revision and the time. A Session that arrives,
 * or a source corrected, after this point was not part of what the read showed.
 */
interface ReadPoint {
  revision: number;
  at: string;
  /**
   * The page version the read started from, taken right after its page row: every token of the read vouches for this
   * one, so a write that lands while the read runs leaves a token the checks refuse.
   */
  versionId: string;
  /**
   * The page's `basisDigest` before this read listed anything: a write that changes it while the read runs leaves a
   * token that moves nothing.
   */
  basis?: string;
}

/** A page's context read: its basis now, its late Sessions and its current version are each read once. */
interface ContextRead extends ReadPoint {
  now: PageBasis;
  late?: LateSessions;
  /** Where the page's first read started, for the reads that show it. */
  origin: Pick<KnowledgePageRecord, "readFrom">;
}

type ReturnedSession = { id: string; completedAt: string };

type NewSessionSections = Map<string, Map<number, Set<KnowledgePageSectionReviewReason>>>;

interface SectionSessions {
  newIds: string[];
  lateIds: string[];
  reasons: Set<KnowledgePageSectionReviewReason>;
}

type VersionRow = {
  id: string;
  page_id: string;
  version: number;
  title: string;
  question: string;
  sections_json: string;
  author: KnowledgePageAuthor;
  created_at: string;
};

type CitedSessionRow = SessionFileColumns & {
  id: string;
  project_id: string;
  title: string;
  voided_at: string | null;
  /** `content_seq`: the write that last changed what the Session says. */
  changed_revision: number;
};

type CitedSessionVoidEventRow = {
  target_id: string;
  action: "voided" | "restored";
  occurred_at: string;
};

const CONTEXT_SESSION_LIMIT = 60;
const LATE_CANDIDATE_LIMIT = 200;
const CONTEXT_CHAR_BUDGET = 12_000;
const UNMAPPED_SESSION_CHAR_BUDGET = 3_000;
const REVIEW_SECTION_CONTENT_BUDGET = 4_000;
const LINK_EVIDENCE_WEIGHT = 2;
const FILE_EVIDENCE_WEIGHT = 1;
const MAX_EVIDENCE_SECTIONS = 3;
const MIN_SECTION_SCORE = 0.5;
const MAX_SECTIONS_PER_NEW_SESSION = 3;
const CONTEXT_SESSION_ITEMS = 2;
const CONTEXT_SESSION_ITEM_CHARS = 100;
const DIGEST_PAGE_CHARS = 1_500;
const DIGEST_TOTAL_CHARS = 4_500;
const DIGEST_REVIEW_SOURCE_LIMIT = 8;
const DIGEST_SOURCE_SESSION_LIMIT = 8;
const REVIEW_TOKEN_PREFIX = "kpr3.";
/**
 * The longest JSON text of an id a token carries as it is. A longer id (only an imported one) is carried as its digest,
 * so no id makes a token longer than the input check takes back.
 */
const REVIEW_TOKEN_ID_LIMIT = 50;
const REVIEW_TOKEN_FIELD_LIMIT = 200;
const SESSIONS_SEEN_IN_INVALID_WARNING =
  "sessionsSeenIn was ignored: it is not a reviewToken from this project, so every Session preview is included.";
const SESSIONS_SEEN_IN_WITHOUT_WINDOW_WARNING =
  "sessionsSeenIn was ignored: that reviewToken shows no new Session previews (it came from a deduped, focused or older read). Pass the reviewToken of your first plain or reviewOnly page read.";
const SESSIONS_SEEN_IN_STALE_WARNING =
  "sessionsSeenIn was ignored: a Session that read showed has changed since, so every preview is included. Pass a reviewToken from a fresh read.";
const SESSIONS_SEEN_IN_FOCUSED_WARNING = "sessionsSeenIn was ignored: a focused read returns no Sessions.";
const MISSING_REVIEW_TOKEN_WARNING =
  "Saved without reviewToken: no check for a newer page version was made, and Sessions finished after your read still count as new. Next time pass the reviewToken from work_get_knowledge_page_context.";
const COVERAGE_NOT_ADVANCED_HINT =
  "Coverage did not advance: the new Sessions still count. Mark the page checked, or pass checkedThroughSessionId with the save.";
const CURSOR_NOT_ADVANCED_WARNING =
  "The review progress was not advanced: what the page is reviewed against, or its progress, changed after that read. Read the page again and pass the new reviewToken.";
const RETURNED_LEFT_WARNING =
  "The review progress was not advanced: some Sessions that became relevant again are not listed yet. Read the page again to list the rest.";
const NOT_ADVANCED_WARNINGS: Record<NotAdvanced, PageWarning> = {
  stale: ["progress_stale", CURSOR_NOT_ADVANCED_WARNING],
  behind: ["progress_stale", CURSOR_NOT_ADVANCED_WARNING],
  raised: ["returned_not_listed", RETURNED_LEFT_WARNING],
};

const heldBy = (progress: ProgressResult | undefined): NotAdvanced | undefined =>
  progress === "advanced" ? undefined : progress;

/** A token's claim that its read listed none of the returned Sessions. */
const NOTHING_LISTED = { unreturned: { completedAt: "", id: "" } };

/** What a token that moved nothing still has to meet, carried onto the token issued in its place. */
const heldConditions = (basis: string | undefined, unreturned: CoveragePoint | undefined) => ({
  basis,
  ...(unreturned ? { unreturned } : {}),
});

/**
 * One project's live Sessions, read through the index that holds them in completion order. A date bound also fits the
 * project's completion index, and with statistics that called `sessions` small the planner scanned the table and
 * sorted (docs/architecture.md, "資料庫沒有規劃器統計").
 */
const LIVE_SESSIONS_OF_PROJECT = throughIndex("idx_sessions_project_voided_completed", "sessions");
/**
 * The Sessions a page position counts: the project's live, finished ones. The window of a read and the first Session
 * after a position share it, so a position never waits on a Session no read can list (#696).
 */
/** Sorts after every id. */
const LAST_ID = "\u{10ffff}";
const READABLE_SESSIONS = `project_id = ? AND voided_at IS NULL AND ${NOT_IN_PROGRESS}`;
/** The first readable Session after a position: one seek on the project's completion index. */
const FIRST_SESSION_AFTER_SQL = `SELECT id, completed_at FROM ${LIVE_SESSIONS_OF_PROJECT}
  WHERE ${READABLE_SESSIONS} AND completed_at >= ? AND (completed_at > ? OR id > ?)
  ORDER BY completed_at ASC, id ASC LIMIT 1`;
export const KNOWLEDGE_PAGE_MAINTENANCE_SESSION_THRESHOLD = 3;
const NOT_FOUND_SLUG_LIMIT = 20;
const NEAR_SLUG_DISTANCE = 2;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const IDEMPOTENCY_CONFLICT_RESULT = {
  outcome: "idempotency_conflict" as const,
  reason:
    "This idempotencyKey already saved different sections for this page, so nothing was written. Use a new idempotencyKey for new content.",
};

const EMPTY_CUSTOM_PAGE_HINT =
  "This custom page holds no confirmed content. If it is no longer needed, tell the user they can delete it in the Web UI (Knowledge pages); Agents cannot delete pages.";

const DEFAULT_PAGES = new Map<string, { title: string; question: string }>(
  KNOWLEDGE_PAGE_DEFAULTS.map((page) => [page.slug, { title: page.title, question: page.question }]),
);

function previewWorkSummary(sections: WorkSummarySections | undefined): {
  workSummary: KnowledgePageContextSession["workSummary"];
  truncated: boolean;
} {
  let truncated = false;
  const preview = (items: string[] = []) => {
    if (items.length > CONTEXT_SESSION_ITEMS) truncated = true;
    return items.slice(0, CONTEXT_SESSION_ITEMS).map((item) => {
      const bounded = truncateAtCodeUnitLimit(item, CONTEXT_SESSION_ITEM_CHARS);
      if (bounded.truncated) truncated = true;
      return bounded.text;
    });
  };
  const workSummary = {
    outcomes: preview(sections?.outcomes),
    decisions: preview(sections?.decisions),
    nextSteps: preview(sections?.nextSteps),
  };
  return { workSummary, truncated };
}

function sessionPreview(
  row: ContextSessionRow,
  reasons: KnowledgePageContextSessionReason[] | undefined,
): KnowledgePageContextSession {
  const preview = previewWorkSummary(parseWorkSummarySections(row.work_summary_json));
  return {
    id: row.id,
    title: row.title,
    completedAt: row.completed_at,
    workSummary: preview.workSummary,
    ...(preview.truncated ? { truncated: true } : {}),
    ...(reasons ? { reasons } : {}),
  };
}

function previewOrStub(
  row: ContextSessionRow,
  reasons: KnowledgePageContextSessionReason[] | undefined,
  seen: ReadonlySet<string>,
): ContextSessionItem {
  if (reasons?.length === 1 && reasons[0] === "new" && seen.has(row.id)) {
    return { id: row.id, title: row.title, reasons, previewSeen: true };
  }
  return sessionPreview(row, reasons);
}

function previewsDigest(rows: readonly ContextSessionRow[]): string {
  const hash = createHash("sha256");
  for (const row of rows) hash.update(`${JSON.stringify(sessionPreview(row, undefined))}\n`);
  return hash.digest("hex").slice(0, 16);
}

function skipped(decision: PolicyDecision): KnowledgePageSkippedResult {
  return refusal(decision, { projectRoot: decision.canonicalRoot });
}

function nearestSlug(slug: string, candidates: readonly string[]): string | undefined {
  let best: { slug: string; distance: number } | undefined;
  for (const candidate of candidates) {
    const distance = boundedEditDistance(slug, candidate, NEAR_SLUG_DISTANCE);
    if (distance > NEAR_SLUG_DISTANCE || distance >= candidate.length) continue;
    if (!best || distance < best.distance) best = { slug: candidate, distance };
  }
  return best?.slug;
}

interface CompletedSessionCursor {
  id: string;
  completedAt: string;
}

/** Without an id, Sessions finished strictly after completedAt are new (pages saved before schema 34). */
interface CoveragePoint {
  completedAt: string;
  id?: string;
}

type WrittenVersion<Refusal> =
  | { redactions: ReturnType<typeof combineRedactionSummaries>; readStart?: CoveragePoint; held?: NotAdvanced }
  | { refusal: Refusal };

interface ShownWindow {
  fromId: string;
  count: number;
  mask: string;
  digest: string;
}

interface ReviewTokenContent {
  /** This and every other id in a decoded token is a `tokenRef`. */
  pageRef: string;
  version: number;
  /** The current version row; `''` on a page never written. Another row means other content, whatever its number. */
  versionRef: string;
  questionDigest: string;
  through: CoveragePoint;
  /** The last new Session the read gave, when it is not `through`. */
  given?: CoveragePoint;
  /** Where the read of a page never written started: `''` means nothing earlier was left out. */
  readStart?: CoveragePoint;
  /**
   * The data revision this read vouches for: it named every cited Session received after `w` up to it.
   * A focused read lists none, so its token has none and leaves the reviewed revision and `w` alone.
   */
  revision?: number;
  /** `basisDigest` at the read: another value means something a move depends on changed. */
  basis: string;
  /** The last returned Session the read listed, when it left some out; `{ completedAt: "", id: "" }` for none. */
  unreturned?: CoveragePoint;
  /**
   * When the read started (`ReadPoint.at`). It bounds the baseline of the sections a save writes (#697).
   * TODO(#659 Phase 2, P2-l): delete this time once no baseline is kept for the void and restore reasons.
   */
  readAt: string;
  /**
   * The data revision when the read started (`ReadPoint.revision`): the `k` of the sections a save writes from it, so
   * a source changed after the read began is named, however late the save.
   */
  readRevision: number;
  /**
   * `H`, one bit per section of the page at `version`: its content was not shown while a source it cites needed a
   * check, so a write from this token cannot count that source as read. Absent when there is none.
   */
  hidden?: bigint;
  window?: ShownWindow;
}

/** What one read vouches for, before the page's own identity is added to make its token. */
type ReviewTokenRead = Pick<
  ReviewTokenContent,
  "through" | "given" | "readStart" | "revision" | "readAt" | "readRevision" | "window" | "unreturned" | "hidden"
> & { basis?: string };

/** A token that still speaks for its page, with the Session ids in it resolved. */
type CheckedReviewToken = Pick<
  ReviewTokenContent,
  "through" | "given" | "readStart" | "revision" | "readAt" | "readRevision" | "basis" | "unreturned" | "hidden"
>;

/** What a token-backed write did to the progress (`advance`). */
type ProgressResult = "advanced" | "behind" | "raised" | "stale";
type NotAdvanced = Exclude<ProgressResult, "advanced">;

type ReviewTokenRefusal = KnowledgePageTokenRefusal;

/** The page's stored position; a page never written has none. */
function sessionCoverage(row: PageRow): CoveragePoint | undefined {
  if (row.covered_through_completed_at === null) return undefined;
  return {
    completedAt: row.covered_through_completed_at,
    ...(row.covered_through_session_id !== null ? { id: row.covered_through_session_id } : {}),
  };
}

/** Whether `cursor` is at or past `coverage`; a coverage without a Session id is reached by its time alone. */
function reaches(coverage: CoveragePoint, cursor: CompletedSessionCursor): boolean {
  return coverage.id === undefined
    ? cursor.completedAt >= coverage.completedAt
    : compareCursor(cursor, { completedAt: coverage.completedAt, id: coverage.id }) >= 0;
}

function reviewedThrough(coverage: CoveragePoint, checked: CompletedSessionCursor | undefined): CoveragePoint {
  if (!checked || !reaches(coverage, checked)) return coverage;
  return { completedAt: checked.completedAt, id: checked.id };
}

function laterCoverage(first: CoveragePoint, second: CoveragePoint): CoveragePoint {
  if (first.id === undefined || second.id === undefined) {
    return second.completedAt > first.completedAt ? second : first;
  }
  return compareCursor(second as CompletedSessionCursor, first as CompletedSessionCursor) > 0 ? second : first;
}

function sameCoverage(first: CoveragePoint, second: CoveragePoint): boolean {
  return first.completedAt === second.completedAt && first.id === second.id;
}

/** `accounted` is how many of the late rows, oldest arrival first, the read listed. */
function claimedRevision(reviewedRevision: number, late: LateSessions, accounted: number): number {
  const next = late.rows[accounted];
  const bound = next ? Math.min(late.coveredThrough, next.receipt_revision! - 1) : late.coveredThrough;
  return Math.max(reviewedRevision, bound);
}

/** The revision and `unreturned` of a read that listed the first `listed` of the returned Sessions then the arrivals. */
function readClaim(
  reviewedRevision: number,
  late: LateSessions,
  listed: number,
): { revision: number; unreturned?: CoveragePoint } {
  if (listed >= late.returned.length) {
    return { revision: claimedRevision(reviewedRevision, late, listed - late.returned.length) };
  }
  const last = late.returned[listed - 1];
  return {
    revision: reviewedRevision,
    unreturned: last ? { completedAt: last.completed_at, id: last.id } : { completedAt: "", id: "" },
  };
}

function digest16(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

function tokenRef(id: string): string {
  return Buffer.byteLength(JSON.stringify(id)) <= REVIEW_TOKEN_ID_LIMIT && !id.startsWith("~")
    ? id
    : `~${digest16(id)}`;
}

function tokenKey(point: CoveragePoint): string[] {
  return point.id === undefined ? [point.completedAt] : [point.completedAt, tokenRef(point.id)];
}

function encodeReviewToken(content: ReviewTokenContent): string {
  const { given, window } = content;
  const payload = {
    p: content.pageRef,
    v: content.version,
    vi: content.versionRef,
    qd: content.questionDigest,
    bd: content.basis,
    ...(content.unreturned ? { bk: tokenKey(content.unreturned) } : {}),
    at: content.through.completedAt,
    ...(content.through.id !== undefined ? { id: tokenRef(content.through.id) } : {}),
    ...(given && !sameCoverage(given, content.through) ? { g: tokenKey(given) } : {}),
    ...(content.readStart ? { rs: tokenKey(content.readStart) } : {}),
    ...(content.revision !== undefined ? { rv: content.revision } : {}),
    t: content.readAt,
    sr: content.readRevision,
    ...(content.hidden ? { hs: content.hidden.toString(16) } : {}),
    // A window is only a way to shorten a later read, so one that starts at an over-long id is left out.
    ...(window && tokenRef(window.fromId) === window.fromId
      ? { fi: window.fromId, n: window.count, m: window.mask, d: window.digest }
      : {}),
  };
  return REVIEW_TOKEN_PREFIX + Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function pageContext(
  page: KnowledgePageRecord,
  mode: KnowledgePageContext["mode"],
  { sessions, truncated }: ContextSessions,
  reviewToken: string,
): KnowledgePageContext {
  return {
    outcome: "knowledge_page_context",
    page,
    mode,
    sessions,
    omittedSessionFields: ["summary", "workSummary.scope", "workSummary.verification"],
    sessionReadWith: "work_get_session",
    truncated,
    reviewToken,
  };
}

function decodeReviewToken(token: string): ReviewTokenContent | undefined {
  if (!token.startsWith(REVIEW_TOKEN_PREFIX)) return undefined;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(token.slice(REVIEW_TOKEN_PREFIX.length), "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof payload !== "object" || payload === null) return undefined;
  const { p, v, vi, qd, bd, bk, at, id, g, rs, rv, t, sr, hs, fi, n, m, d } = payload as Record<string, unknown>;
  const boundedText = (value: unknown): value is string =>
    typeof value === "string" && value.length <= REVIEW_TOKEN_FIELD_LIMIT;
  if (!boundedText(p) || p.length === 0 || !boundedText(at)) return undefined;
  if (!boundedText(vi) || !boundedText(qd) || !boundedText(bd)) return undefined;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) return undefined;
  if (id !== undefined && (!boundedText(id) || id.length === 0)) return undefined;
  if (rv !== undefined && (typeof rv !== "number" || !Number.isSafeInteger(rv) || rv < 0)) return undefined;
  // A token without the revision its read started at cannot say what it saw: the Agent reads again.
  if (typeof sr !== "number" || !Number.isSafeInteger(sr) || sr < 0) return undefined;
  if (hs !== undefined && (!boundedText(hs) || !/^[0-9a-f]+$/.test(hs))) return undefined;
  // A token's times are read like stored times: any spelling (an offset, no fraction) of an instant is that instant.
  // `''` is the start; a text that is no stored instant is no token, and a token without a read time (1.7's `kpr1.`)
  // is no token either: the Agent reads again (#697).
  const read = at === "" ? undefined : readInstant(at);
  if (read && read.kind !== "instant") return undefined;
  const readAt = boundedText(t) ? readInstant(t) : undefined;
  if (readAt?.kind !== "instant") return undefined;
  const window: ShownWindow | undefined =
    boundedText(fi) &&
    fi.length > 0 &&
    typeof n === "number" &&
    Number.isInteger(n) &&
    n >= 1 &&
    n <= CONTEXT_SESSION_LIMIT &&
    typeof m === "string" &&
    /^[0-9a-f]{1,16}$/.test(m) &&
    typeof d === "string" &&
    /^[0-9a-f]{16}$/.test(d)
      ? { fromId: fi, count: n, mask: m, digest: d }
      : undefined;
  const key = (value: unknown): CoveragePoint | undefined => {
    if (!Array.isArray(value) || !value.every(boundedText)) return undefined;
    const [completedAt, ref] = value as string[];
    if (completedAt === "" && ref === undefined) return { completedAt: "" };
    const instant = completedAt === undefined ? undefined : readInstant(completedAt);
    return instant?.kind === "instant" && ref ? { completedAt: instant.value, id: ref } : undefined;
  };
  const given = key(g);
  const readStart = key(rs);
  const noneReturned = Array.isArray(bk) && bk.length === 2 && bk[0] === "" && bk[1] === "";
  const unreturned = noneReturned ? { completedAt: "", id: "" } : key(bk);
  if ((g !== undefined && !given) || (rs !== undefined && !readStart) || (bk !== undefined && !unreturned)) {
    return undefined;
  }
  return {
    pageRef: p,
    version: v,
    versionRef: vi,
    questionDigest: qd,
    basis: bd,
    ...(unreturned ? { unreturned } : {}),
    through: { completedAt: read ? read.value : "", ...(id !== undefined ? { id } : {}) },
    ...(given ? { given } : {}),
    ...(readStart ? { readStart } : {}),
    ...(rv !== undefined ? { revision: rv } : {}),
    readAt: readAt.value,
    readRevision: sr,
    ...(hs !== undefined ? { hidden: BigInt(`0x${hs as string}`) } : {}),
    ...(window ? { window } : {}),
  };
}

/** The digest of the question as the page shows it, masked. */
function questionDigest(row: PageRow): string {
  return digest16(redactText(row.question).value);
}

/** Compares whole keys: a point without an id counts every Session of its time, so it is (time, +∞). */
function notAfter(point: CoveragePoint, bound: CoveragePoint): boolean {
  if (point.completedAt !== bound.completedAt) return compareSqlText(point.completedAt, bound.completedAt) < 0;
  return bound.id === undefined || (point.id !== undefined && compareSqlText(point.id, bound.id) <= 0);
}

/** Whether `cursor` is no later than what the read gave: its position, or the last new Session it listed. */
function withinRead(read: Pick<ReviewTokenContent, "through" | "given">, cursor: CompletedSessionCursor): boolean {
  return notAfter(cursor, read.through) || (read.given !== undefined && notAfter(cursor, read.given));
}

function compareCursor(left: CompletedSessionCursor, right: CompletedSessionCursor): number {
  return compareSqlText(left.completedAt, right.completedAt) || compareSqlText(left.id, right.id);
}

function upperBoundCursor(sorted: readonly CompletedSessionCursor[], cursor: CompletedSessionCursor): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (compareCursor(sorted[middle]!, cursor) > 0) high = middle;
    else low = middle + 1;
  }
  return low;
}

function firstCompletedAfter(sorted: readonly CompletedSessionCursor[], completedAt: string): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (sorted[middle]!.completedAt > completedAt) high = middle;
    else low = middle + 1;
  }
  return low;
}

function storedSections(sections: readonly KnowledgePageSection[]) {
  return redactStored(
    "knowledge_pages",
    "sections_json",
    sections.map((section) => ({
      heading: section.heading,
      content: section.content,
      sourceSessionIds: [...new Set(section.sourceSessionIds)],
    })),
  );
}

function parseStoredSections(json: string): StoredKnowledgePageSection[] {
  return parseJson<StoredKnowledgePageSection[]>(json, []);
}

function publicSections(row: PageRow): KnowledgePageSection[] {
  return parseStoredSections(row.sections_json).map(publicSection);
}

function publicSection(section: StoredKnowledgePageSection): KnowledgePageSection {
  return { heading: section.heading, content: section.content, sourceSessionIds: section.sourceSessionIds };
}

/** A section's baseline as stored (`TIME_JSON_FIELDS`): null, or the stored spelling of an instant. */
function storedBaseline(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const read = readInstant(value);
  if (read.kind !== "instant") throw new Error("A Knowledge page section baseline is not a stored time.");
  return read.value;
}

/**
 * The baseline of a section an Agent write sets from a read (#697): `C′ = min(readAt, now)`. A section's baseline is the
 * evidence time of the read its current content was written from, not a position that only moves forward, so a write
 * sets it even below the baseline it replaces (no `max`: a retry of an older read would otherwise inherit a newer
 * read's baseline and hide what changed in between). `min` keeps a token from a fast clock or a forged one from setting
 * a baseline in the future. A section the write leaves alone keeps `C′ = C`; a write with no read behind it (a save
 * without a token) keeps it or makes it unknown (`carriedSections`).
 */
function readBaseline(readAt: string, now: string): string {
  return readAt < now ? readAt : now;
}

/**
 * C′ and the mark of each section of a write with no read behind it, which brings no new evidence, so a baseline only
 * stays or becomes unknown (null). A section has a predecessor only when its heading key occurs exactly once in the
 * stored page and exactly once in the written one (`n_old(k) = n_new(k) = 1`); it keeps that predecessor's baseline and
 * mark when it cites none of the sources the predecessor did not cite already (`Sources_new ⊆ Sources_old`), else its
 * baseline is unknown (a renamed or repeated heading, a moved or added citation, a new section) and its mark is new.
 * Two linear counts and a set subset check: `O(n_old + n_new + r)` for `r` cited sources. `sections` are the sections
 * as stored (after redaction), so the counts see the headings the page will hold.
 */
function carriedSections(
  row: PageRow,
  sections: readonly KnowledgePageSection[],
  revision: number,
): { baselines: (string | null)[]; marks: SectionMark[] } {
  const stored = markedSections(row);
  const before = countHeadings(stored);
  const after = countHeadings(sections);
  const predecessor = new Map<string, MarkedSection>();
  for (const section of stored) {
    const key = knowledgePageHeadingKey(section.heading);
    if (before.get(key) === 1 && after.get(key) === 1) predecessor.set(key, section);
  }
  const carried = sections.map((section) => {
    const previous = predecessor.get(knowledgePageHeadingKey(section.heading));
    const sources = new Set(previous?.sourceSessionIds);
    return previous && section.sourceSessionIds.every((id) => sources.has(id)) ? previous : undefined;
  });
  return {
    baselines: carried.map((previous) => (previous ? baselineOf(previous, row.sourced_through) : null)),
    marks: carried.map((previous, index) =>
      previous?.mark
        ? {
            k: previous.mark.k,
            stale: previous.mark.stale.filter((id) => sections[index]!.sourceSessionIds.includes(id)),
          }
        : { k: revision, stale: [] },
    ),
  };
}

/** The heading keys of the sections `mask` names. */
function maskedHeadings(sections: readonly { heading: string }[], mask: bigint | undefined): Set<string> {
  return new Set(
    sections.flatMap(({ heading }, index) =>
      mask && mask & (1n << BigInt(index)) ? [knowledgePageHeadingKey(heading)] : [],
    ),
  );
}

/** The mask of the sections whose heading key is in `keys`. */
function headingMask(sections: readonly { heading: string }[], keys: ReadonlySet<string>): bigint {
  return sections.reduce(
    (mask, { heading }, index) => (keys.has(knowledgePageHeadingKey(heading)) ? mask | (1n << BigInt(index)) : mask),
    0n,
  );
}

/**
 * The `P` of each section a write sets from a read (#659), source by source: a read counts only what it showed. `π`
 * is the section's predecessor, the one of its heading (once in the stored page and once in `sections`, as
 * `carriedSections`), and `H` the sections the read did not show while they needed a check:
 *
 *   s ∈ P′(σ) ⟺ π cites s ? π ∈ H ∧ needsCheck(π, s)
 *                          : ∃τ ∈ H citing s : needsCheck(τ, s)
 *
 * The second line also holds for a section the read showed: what it newly cites may have moved there from one it did
 * not. `unread` holds, by heading key, the sources that need a check in each section of H, so with `H = ∅` every `P′`
 * is empty. One pass over the two section lists.
 */
function readStale(
  stored: readonly { heading: string; sourceSessionIds: readonly string[] }[],
  sections: readonly KnowledgePageSection[],
  unread: ReadonlyMap<string, ReadonlySet<string>>,
): string[][] {
  const before = countHeadings(stored);
  const after = countHeadings(sections);
  const elsewhere = new Set([...unread.values()].flatMap((ids) => [...ids]));
  return sections.map((section) => {
    const key = knowledgePageHeadingKey(section.heading);
    const previous =
      before.get(key) === 1 && after.get(key) === 1
        ? stored.find((one) => knowledgePageHeadingKey(one.heading) === key)
        : undefined;
    const carried = new Set(previous?.sourceSessionIds);
    const own = previous ? unread.get(key) : undefined;
    return [...new Set(section.sourceSessionIds)].filter((id) =>
      carried.has(id) ? own?.has(id) === true : elsewhere.has(id),
    );
  });
}

function markedSections(row: PageRow): MarkedSection[] {
  const marks = parseMarks(row.source_marks_json);
  return parseStoredSections(row.sections_json).map((section, index) => ({ ...section, mark: marks[index] }));
}

/** How many sections carry each heading key. */
function countHeadings(sections: readonly { heading: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { heading } of sections)
    counts.set(knowledgePageHeadingKey(heading), (counts.get(knowledgePageHeadingKey(heading)) ?? 0) + 1);
  return counts;
}

/** Each section's baseline, stored only where it differs from the page's `sourced_through` (`pageTime`). */
function serializeStoredSections(
  sections: readonly KnowledgePageSection[],
  baselines: readonly (string | null)[],
  pageTime: string,
): string {
  return JSON.stringify(
    sections.map((section, index) =>
      baselines[index] === pageTime ? section : { ...section, sourcedThrough: storedBaseline(baselines[index]) },
    ),
  );
}

function isSameSection(current: KnowledgePageSection, update: KnowledgePageSection): boolean {
  return (
    current.heading === update.heading &&
    current.content === update.content &&
    current.sourceSessionIds.length === update.sourceSessionIds.length &&
    current.sourceSessionIds.every((id, index) => id === update.sourceSessionIds[index])
  );
}

function hasContentChange({ replaced, added, removed }: KnowledgePageSectionChanges): boolean {
  return replaced.length + added.length + removed.length > 0;
}

/** Only the first section with a heading is matched. */
function mergeSections(
  current: readonly StoredKnowledgePageSection[],
  update: SectionUpdate,
  keep: (section: StoredKnowledgePageSection) => StoredKnowledgePageSection,
): SectionMerge {
  const upserts = new Map(
    (update.upsertSections ?? []).map((section) => [knowledgePageHeadingKey(section.heading), section]),
  );
  const removals = new Set((update.removeHeadings ?? []).map(knowledgePageHeadingKey));
  const matched = new Set<string>();
  const changes: KnowledgePageSectionChanges = { replaced: [], added: [], removed: [] };
  const unchanged: string[] = [];
  const sections: StoredKnowledgePageSection[] = [];
  for (const section of current) {
    const key = knowledgePageHeadingKey(section.heading);
    const firstMatch = !matched.has(key);
    const upsert = firstMatch ? upserts.get(key) : undefined;
    if (firstMatch && removals.has(key)) {
      matched.add(key);
      changes.removed.push(section.heading);
    } else if (upsert) {
      matched.add(key);
      sections.push(upsert);
      (isSameSection(section, upsert) ? unchanged : changes.replaced).push(upsert.heading);
    } else {
      sections.push(keep(section));
    }
  }
  const missingHeadings = (update.removeHeadings ?? []).filter(
    (heading) => !matched.has(knowledgePageHeadingKey(heading)),
  );
  if (missingHeadings.length > 0) return { missingHeadings };
  for (const [key, section] of upserts) {
    if (matched.has(key)) continue;
    sections.push(section);
    changes.added.push(section.heading);
  }
  return { sections, changes: unchanged.length > 0 ? { ...changes, unchanged } : changes };
}

function emptyPageHint(row: PageRow, sections: readonly KnowledgePageSection[]): { emptyPageHint?: string } {
  if (DEFAULT_PAGES.has(row.slug) || row.update_requested_at) return {};
  if (sections.some((section) => section.content !== KNOWLEDGE_PAGE_INSUFFICIENT)) return {};
  return { emptyPageHint: EMPTY_CUSTOM_PAGE_HINT };
}

function nearLimitFields({ size, splitSuggestion }: KnowledgePageLimits) {
  return splitSuggestion ? { size, splitSuggestion } : {};
}

function pageLimitExceeded(sections: readonly KnowledgePageSection[]): SaveKnowledgePageResult | undefined {
  const { size, splitSuggestion } = knowledgePageLimits(sections);
  const { sectionCount, contentChars } = size;
  if (
    sectionCount >= 1 &&
    sectionCount <= KNOWLEDGE_PAGE_MAX_SECTIONS &&
    contentChars <= KNOWLEDGE_PAGE_MAX_CONTENT_CHARS
  ) {
    return undefined;
  }
  if (sectionCount === 0) {
    return {
      outcome: "page_limit_exceeded",
      reason: "The page after this update would have no sections, so nothing was written. Keep at least one section.",
      ...size,
    };
  }
  const problem =
    sectionCount > KNOWLEDGE_PAGE_MAX_SECTIONS
      ? `${sectionCount} sections (at most ${KNOWLEDGE_PAGE_MAX_SECTIONS})`
      : `${contentChars} characters of section content (at most ${KNOWLEDGE_PAGE_MAX_CONTENT_CHARS})`;
  return {
    outcome: "page_limit_exceeded",
    reason: `The page after this update would have ${problem}, so nothing was written. First remove what no longer answers the page question (finished items, facts later work overturned); if it still does not fit, ask the user to move sections to a custom page (splitSuggestion). Never shorten still-true text.`,
    ...size,
    ...(splitSuggestion ? { splitSuggestion } : {}),
  };
}

function versionConflict(
  baseVersion: number,
  currentVersion: number,
  retry?: KnowledgePageRetryMaterial,
): KnowledgePageVersionConflictResult {
  return {
    outcome: "version_conflict",
    reason:
      "The page was saved again after this edit started, so nothing was written. Read the current version and apply the change to it.",
    baseVersion,
    currentVersion,
    ...retry,
  };
}

const NOT_THE_READ_RESULT = {
  outcome: "invalid_review_token" as const,
  code: "token_missing" as const,
  reason: "throughSessionId needs the reviewToken of the read that returned that Session, so nothing was written.",
  fix: "Read the page with work_get_knowledge_page_context and pass its reviewToken unchanged.",
};

const QUESTION_CHANGED_RESULT = {
  outcome: "invalid_review_token" as const,
  code: "question_changed" as const,
  reason: "The page's question changed after this read, so nothing was written.",
  fix: "Read the page again and pass its reviewToken.",
};

const CONTENT_CHANGED_RESULT = {
  outcome: "invalid_review_token" as const,
  code: "content_changed" as const,
  reason: "The page content changed after this read, so nothing was written.",
  fix: "Read the page again and pass its reviewToken. After your own section update, pass the reviewToken that update returned.",
};

const CURSOR_PAST_READ_RESULT = {
  outcome: "invalid_cursor" as const,
  code: "past_read" as const,
  reason: "the cursor is later than the last Session this read accounts for, so nothing was written.",
  fix: 'Leave the cursor out: what the read left out stays new. To reach it on a requested page, save the whole page with that read\'s reviewToken, then read again: new Sessions now come oldest first, and the last one with reason "new" (or checkedThroughCandidate) is a valid cursor.',
};

const CURSOR_BEHIND_RESULT = {
  outcome: "invalid_cursor" as const,
  code: "before_position" as const,
  reason: "throughSessionId is before the page's check position, so nothing was written.",
  fix: 'Omit throughSessionId to mark what this read listed, or pass the last Session with reason "new".',
};

const UNREAD_REVIEW_POINT_RESULT = {
  outcome: "invalid_review_token" as const,
  code: "position_unknown" as const,
  reason: "reviewToken does not point at a Session position this page can have been read at, so nothing was written.",
  fix: "Read the page again with work_get_knowledge_page_context and save with the reviewToken it returns, unchanged.",
};

function changedSectionHeadings(
  before: readonly KnowledgePageSection[],
  after: readonly KnowledgePageSection[],
): string[] {
  const firstByHeading = (sections: readonly KnowledgePageSection[]) => {
    const map = new Map<string, KnowledgePageSection>();
    for (const section of sections)
      if (!map.has(knowledgePageHeadingKey(section.heading)))
        map.set(knowledgePageHeadingKey(section.heading), section);
    return map;
  };
  const previous = firstByHeading(before);
  const current = firstByHeading(after);
  const fingerprint = (section: KnowledgePageSection) => JSON.stringify([section.content, section.sourceSessionIds]);
  const changed = [...current].filter(([key, section]) => {
    const old = previous.get(key);
    return !old || fingerprint(old) !== fingerprint(section);
  });
  const removed = [...previous].filter(([key]) => !current.has(key));
  return [...changed, ...removed].map(([, section]) => section.heading);
}

function droppedSourceWarnings(dropped: DroppedSourceSessionIds): PageWarning[] {
  if (dropped.length === 0) return [];
  return [
    [
      "sources_dropped",
      `Kept the newest ${KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT} sourceSessionIds in ${dropped.length} section(s); the others are in droppedSourceSessionIds. Cite fewer, or move sources into another section.`,
    ],
  ];
}

function unreadHistoryWarnings(unread: number): PageWarning[] {
  if (unread === 0) return [];
  return [
    ["unread_history", `${unread} older Sessions were not read for this first version. They stay unread history.`],
  ];
}

function citedSessionIds(sections: readonly KnowledgePageSection[]): string[] {
  return [...new Set(sections.flatMap((section) => section.sourceSessionIds))];
}

export function limitKnowledgePageReviewSections(
  sections: readonly KnowledgePageReviewSection[],
  sourceLimit: number,
): KnowledgePageReviewSection[] {
  let remaining = Math.max(0, sourceLimit);
  const keptBySection = sections.map(() => 0);
  for (let index = 0; index < sections.length && remaining > 0; index += 1) {
    if (sections[index]!.sources.length > 0) {
      keptBySection[index] = 1;
      remaining -= 1;
    }
  }
  while (remaining > 0) {
    let added = false;
    for (let index = 0; index < sections.length && remaining > 0; index += 1) {
      if (keptBySection[index]! < sections[index]!.sources.length) {
        keptBySection[index] = keptBySection[index]! + 1;
        remaining -= 1;
        added = true;
      }
    }
    if (!added) break;
  }
  return sections.map((section, index) => {
    const sources = section.sources.slice(0, keptBySection[index]);
    const omittedSourceCount = (section.omittedSourceCount ?? 0) + section.sources.length - sources.length;
    const reasons = [...new Set([...(section.reasons ?? []), ...section.sources.flatMap((source) => source.reasons)])];
    return {
      heading: section.heading,
      sources,
      ...(omittedSourceCount > 0 ? { omittedSourceCount, reasons } : {}),
    };
  });
}

function truncateAtSentenceBoundary(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  const prefix = text.slice(0, Math.max(0, limit - 1));
  const sentenceEnds = /(?:[。！？!?]+|\.(?=\s|$)|\n{2,})/gu;
  let boundary = 0;
  for (const match of prefix.matchAll(sentenceEnds)) {
    boundary = (match.index ?? 0) + match[0].length;
  }
  if (boundary > 0) return { text: `${prefix.slice(0, boundary).trimEnd()}…`, truncated: true };
  const wordBoundary = prefix.search(/\s+[^\s]*$/u);
  const safeEnd = wordBoundary > 0 ? wordBoundary : prefix.length;
  return { text: `${prefix.slice(0, safeEnd).trimEnd()}…`, truncated: true };
}

function toVersion(row: VersionRow): KnowledgePageVersionRecord {
  return {
    id: row.id,
    pageId: row.page_id,
    version: row.version,
    title: row.title,
    question: row.question,
    sections: parseJson<KnowledgePageSection[]>(row.sections_json, []),
    author: row.author,
    createdAt: row.created_at,
  };
}

export function renderKnowledgePage(sections: readonly KnowledgePageSection[], includeSourceIds = true): string {
  return sections
    .map((section) => {
      const sources =
        includeSourceIds && section.sourceSessionIds.length > 0
          ? `\n\n來源：${section.sourceSessionIds.join("、")}`
          : "";
      return `## ${section.heading}\n\n${section.content}${sources}`;
    })
    .join("\n\n");
}

/** What a page's reminder shows. */
type PageReminderItem = Pick<
  KnowledgePageRecord,
  "id" | "projectId" | "slug" | "title" | "newSessionCount" | "needsReview" | "updateRequestedAt" | "updatedAt"
>;

/** The pages that ask for a person. */
export interface PageReminders {
  /** The pages of the budget read, listed or not. A requested page beyond it is listed and not counted here. */
  examined: number;
  items: PageReminderItem[];
  /** What the reminder of each listed page among `pageIds` is compared by; the Sessions are read only for those. */
  factsOf(pageIds: readonly string[]): ReadonlyMap<string, ReminderFacts>;
  /**
   * What the check that nothing changed before a choice arrived is made of, for each listed page among `pageIds`:
   * the page, what it asks to check, and counts and newest write stamps of the Sessions it can wait for. Aggregated
   * by the engine, so no Session is read back.
   */
  revisionsOf(pageIds: readonly string[]): ReadonlyMap<string, unknown>;
}

/** Which completion and which void or restore of a cited source a review record is about. */
interface SourceOccurrence {
  completedAt: string;
  voidedOrRestoredAt: string;
}

const flaggedSources = (page: KnowledgePageRecord): string[] =>
  (page.reviewSections ?? []).flatMap(({ sources }) => sources.map((source) => source.sourceSessionId));

/** The `k` of each section of `row` under its heading; more than one section of a heading keeps them all. */
function sectionChecks(row: PageRow): Map<string, number[]> {
  const marks = parseMarks(row.source_marks_json);
  const checks = new Map<string, number[]>();
  parseStoredSections(row.sections_json).forEach(({ heading }, index) => {
    const k = marks[index]?.k ?? 0;
    const held = checks.get(heading);
    if (held) held.push(k);
    else checks.set(heading, [k]);
  });
  return checks;
}

/** Which condition listed the page follows from the parts, so a part that goes away is never a change of its own. */
function pageReminderFacts(
  page: KnowledgePageRecord,
  waiting: PageWaiting | undefined,
  occurrences: ReadonlyMap<string, SourceOccurrence>,
  checkedTo: ReadonlyMap<string, readonly number[]>,
): ReminderFacts {
  return {
    ...(waiting?.undetermined ? { undetermined: waiting.undetermined } : {}),
    own: [page.title, page.question, page.sections.map(({ heading, content }) => [heading, content])],
    related: [
      ...(page.updateRequestedAt ? [`requested:${page.updateRequestedAt}`] : []),
      ...page.sections.flatMap(({ sourceSessionIds }) => sourceSessionIds.map((id) => `source:${id}`)),
      ...(page.reviewSections ?? []).flatMap(({ heading, sources }) =>
        sources.flatMap(({ sourceSessionId, reasons }) =>
          // Which check it is: the section's `k` moves when it is checked again, and a source that finishes further work,
          // or is voided or restored again, needs a new one.
          reasons.map((reason) => {
            const { completedAt, voidedOrRestoredAt } = occurrences.get(sourceSessionId) ?? {};
            return `review:${JSON.stringify([heading, sourceSessionId, completedAt, reason, checkedTo.get(heading), voidedOrRestoredAt])}`;
          }),
        ),
      ),
      ...[...(waiting?.related ?? [])].map((session) => `waiting:${session}`),
    ],
  };
}

export class KnowledgePageService {
  private sharedRecords: Map<string, KnowledgePageRecord[]> | undefined;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: KnowledgePageDependencies,
  ) {}

  /** `read` must not write pages: the records are shared until it returns. */
  public withSharedReads<T>(read: () => T): T {
    if (this.sharedRecords) {
      return read();
    }
    this.sharedRecords = new Map();
    try {
      return read();
    } finally {
      this.sharedRecords = undefined;
    }
  }

  /**
   * The newest 200 pages of the tracked projects, and every page beyond them that has an update request. A request is
   * stored, so no budget applies to it; a source to check and new Sessions are worked out from the page, within the
   * budget. Cost: the sort of the tracked projects' pages for the 200, and the requests beyond them.
   */
  public attentionPages(projectId?: string): PageReminders & { total: number } {
    // Each tracked project's pages through their (project, slug) index; cost the pages of the tracked projects, sorted.
    const from = `FROM ${perTrackedProject("idx_knowledge_pages_project_slug", "k", projectId !== undefined)}`;
    const args = projectId ? [projectId] : [];
    const { total } = this.db.prepare(`SELECT COUNT(*) AS total ${from}`).get(...args) as { total: number };
    const rows = this.db
      .prepare(`SELECT k.* ${from} ORDER BY k.updated_at DESC, k.id DESC LIMIT 200`)
      .all(...args) as PageRow[];
    const read = new Set(rows.map((row) => row.id));
    const beyond = this.requestedPages(projectId).filter((page) => !read.has(page.id));
    return { ...this.reminders(rows, beyond), total };
  }

  /**
   * The pages of the tracked projects with an update request, through their partial index. The columns taken from the
   * row stand before its sections, and the request time comes from the index, so no section text is read. Cost: a seek
   * per tracked project and the requests, not the pages.
   */
  private requestedPages(projectId?: string): PageReminderItem[] {
    const rows = this.db
      .prepare(
        `SELECT k.id, k.project_id, k.slug, k.title, k.update_requested_at
         FROM ${perTrackedProject("idx_knowledge_pages_update_requested", "k", projectId !== undefined)}
         WHERE k.update_requested_at IS NOT NULL`,
      )
      .all(...(projectId ? [projectId] : [])) as Array<
      Pick<PageRow, "id" | "project_id" | "slug" | "title"> & { update_requested_at: string }
    >;
    // The Sessions after the page are not counted here: the reminder is the request.
    return rows.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      slug: row.slug,
      title: row.title,
      newSessionCount: 0,
      updateRequestedAt: row.update_requested_at,
      updatedAt: row.update_requested_at,
    }));
  }

  /** `beyond`: listed pages whose rows are not in `rows`; each is read when its facts or revision are asked for. */
  private reminders(rows: readonly PageRow[], beyond: readonly PageReminderItem[]): PageReminders {
    const basis = new Map<string, PageBasis>();
    const late = new Map<string, string[]>();
    const records = this.toRecords(rows, undefined, { late, basis });
    const items = [
      ...records.filter((page) => page.needsReview || page.updateRequestedAt || page.newSessionCount >= 3),
      ...beyond,
    ];
    const listed = new Set(items.map((page) => page.id));
    const unread = new Map(beyond.map((page) => [page.id, page]));
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    const recordsById = new Map(records.map((page) => [page.id, page]));
    /** The rows and records of the listed pages among `pageIds`. */
    const taken = (pageIds: readonly string[]) => {
      const wanted = [...new Set(pageIds)].filter((id) => listed.has(id));
      const missing = wanted.flatMap((id) => (rowsById.has(id) ? [] : (unread.get(id) ?? [])));
      if (missing.length > 0) {
        const read = missing.flatMap((page) => this.findPage(page.projectId, page.slug) ?? []);
        for (const row of read) rowsById.set(row.id, row);
        for (const page of this.toRecords(read, undefined, { late, basis })) recordsById.set(page.id, page);
      }
      // A page that was gone by the time it was read is in neither.
      return {
        rows: wanted.flatMap((id) => rowsById.get(id) ?? []),
        asked: wanted.flatMap((id) => recordsById.get(id) ?? []),
      };
    };
    return {
      examined: rows.length,
      items,
      factsOf: (pageIds) => {
        const { rows: askedRows, asked } = taken(pageIds);
        const waiting = this.waitingOf(askedRows, basis);
        const occurrences = this.sourceOccurrences(asked.flatMap(flaggedSources));
        const marks = new Map(askedRows.map((row) => [row.id, sectionChecks(row)]));
        return new Map(
          asked.map((page) => [
            page.id,
            pageReminderFacts(page, waiting.get(page.id), occurrences, marks.get(page.id)!),
          ]),
        );
      },
      revisionsOf: (pageIds) => {
        const { rows: askedRows, asked } = taken(pageIds);
        const after = this.sessionsAfterPositions(askedRows);
        const latestOf = this.db.prepare(
          `SELECT MAX(s.change_seq) AS latest
           FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
        );
        return new Map(
          asked.map((page) => {
            const lateIds = late.get(page.id) ?? [];
            const named = [...lateIds, ...flaggedSources(page)];
            const latest = named.length ? (latestOf.get(idListJson(named)) as { latest: number | null }).latest : null;
            return [
              page.id,
              [
                page.version,
                page.updatedAt,
                page.updateRequestedAt,
                page.reviewSections,
                basis.get(page.id)?.basis,
                after.get(page.id),
                lateIds.length,
                latest,
              ],
            ];
          }),
        );
      },
    };
  }

  /**
   * How many readable Sessions follow each page's position, and the newest write among them: one aggregate per gap
   * between a project's sorted positions, added up from the newest gap. Each Session after the earliest is read once.
   */
  private sessionsAfterPositions(rows: readonly PageRow[]): Map<string, [count: number, latest: number]> {
    const found = new Map<string, [number, number]>();
    const statement = this.db.prepare(
      `SELECT COUNT(*) AS count, MAX(s.change_seq) AS latest
       FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
       WHERE s.project_id = ?1 AND s.voided_at IS NULL AND ${NOT_IN_PROGRESS}
         AND s.completed_at >= ?2 AND (s.completed_at > ?2 OR s.id > ?3)
         AND (?4 IS NULL OR (s.completed_at <= ?4 AND (s.completed_at < ?4 OR ?5 IS NULL OR s.id <= ?5)))`,
    );
    const placed = rows.flatMap((row) => {
      const position = sessionCoverage(row);
      return position ? [{ row, position }] : [];
    });
    for (const projectId of new Set(placed.map(({ row }) => row.project_id))) {
      const newestFirst = placed
        .filter(({ row }) => row.project_id === projectId)
        // A position without an id takes every Session of its instant, so it follows every id of that instant.
        .sort(
          (left, right) =>
            compareSqlText(right.position.completedAt, left.position.completedAt) ||
            Number(right.position.id === undefined) - Number(left.position.id === undefined) ||
            compareSqlText(right.position.id ?? "", left.position.id ?? ""),
        );
      let count = 0;
      let latest = 0;
      let above: PagePoint | undefined;
      for (const { row, position } of newestFirst) {
        const gap = statement.get(
          projectId,
          position.completedAt,
          // Without an id, nothing of the instant itself is after the position: no id follows this one.
          position.id ?? LAST_ID,
          above?.completedAt ?? null,
          above?.id ?? null,
        ) as { count: number; latest: number | null };
        count += gap.count;
        latest = Math.max(latest, gap.latest ?? 0);
        above = position;
        found.set(row.id, [count, latest]);
      }
    }
    return found;
  }

  private sourceOccurrences(sessionIds: readonly string[]): Map<string, SourceOccurrence> {
    if (sessionIds.length === 0) return new Map();
    const rows = this.db
      .prepare(
        `SELECT s.id, s.completed_at,
           (SELECT MAX(a.occurred_at) FROM void_audit a WHERE a.target_type = 'session' AND a.target_id = s.id) AS voided
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
      )
      .all(idListJson([...new Set(sessionIds)])) as Array<{ id: string; completed_at: string; voided: string | null }>;
    return new Map(
      rows.map((row) => [row.id, { completedAt: row.completed_at, voidedOrRestoredAt: row.voided ?? "" }]),
    );
  }

  /**
   * The Sessions each written page waits for: those after its position, the arrivals before it and those that came back.
   * No list is cut, so a voided Session never lets one behind a limit in. Cost: the Sessions of each project after its
   * earliest position once, the arrivals of each page, and the Sessions that share a page's files.
   */
  private waitingOf(rows: readonly PageRow[], bases: ReadonlyMap<string, PageBasis>): Map<string, PageWaiting> {
    const waiting = new Map<string, PageWaiting>();
    const revision = currentDataRevision(this.db);
    const readable = new Map<string, ProgressSession[]>();
    const columns = `s.id, s.completed_at, s.receipt_revision, s.changed_files_json, s.changed_files_confirmed,
      s.voided_at, 1 AS visible`;
    const written = rows.flatMap((row) => {
      const position = sessionCoverage(row);
      const basis = bases.get(row.id);
      return position && basis ? [{ row, position, basis }] : [];
    });
    for (const projectId of new Set(written.map(({ row }) => row.project_id))) {
      const pages = written.filter(({ row }) => row.project_id === projectId);
      const earliest = pages
        .map(({ position }) => position.completedAt)
        .reduce((least, at) => (compareSqlText(at, least) < 0 ? at : least));
      const after = new SessionsAfter(
        (
          this.db
            .prepare(
              `SELECT ${columns} FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
               WHERE s.project_id = ? AND s.voided_at IS NULL AND ${NOT_IN_PROGRESS} AND s.completed_at >= ?`,
            )
            .all(projectId, earliest) as unknown as ProgressSessionRow[]
        )
          .map(progressSession)
          .sort(byPosition),
      );
      const reviewed = Math.min(...pages.map(({ row }) => row.reviewed_through_revision));
      // What any page of the project has not reviewed, read once and shared out by each page's revision and position.
      const arrivals =
        revision > reviewed
          ? (
              this.db
                .prepare(
                  `SELECT ${columns} FROM ${throughIndex("idx_sessions_project_receipt", "s")}
                   WHERE s.project_id = ? AND s.receipt_revision > ? AND s.receipt_revision > 0
                     AND s.receipt_revision <= ? AND s.voided_at IS NULL AND ${NOT_IN_PROGRESS}`,
                )
                .all(projectId, reviewed, revision) as unknown as ProgressSessionRow[]
            ).map(progressSession)
          : [];
      for (const { row, position, basis } of pages) {
        const found = after.waiting(position, basis);
        const place = placeUnder(basis);
        const returned = new Set(idsOf(this.returnedSessions(row, basis.basis, readable)));
        const earlier = returned.size > 0 ? readable.get(projectId)!.filter(({ id }) => returned.has(id)) : [];
        // Not narrowed to the page's files: `place` judges each as it does a Session after the position.
        earlier.push(
          ...arrivals.filter(
            (session) => session.revision > row.reviewed_through_revision && atOrBefore(session, position),
          ),
        );
        for (const session of earlier) {
          const at = place(session);
          if (at === "related") found.related.add(`${session.id}@${session.completedAt}`);
          else if (at === "undetermined") found.undetermined += 1;
        }
        waiting.set(row.id, found);
      }
    }
    return waiting;
  }

  public listPages(query: KnowledgePageListQuery = {}): KnowledgePageListResult {
    if (query.projectRoot || query.projectId) {
      const decision = query.projectRoot
        ? this.dependencies.checkProjectRoot(query.projectRoot)
        : this.dependencies.checkProjectById(query.projectId!);
      if (!decision.allowed || !decision.project) {
        return skipped(decision);
      }
      return { outcome: "knowledge_pages", items: this.pagesForProjects([decision.project.id]) };
    }
    return { outcome: "knowledge_pages", items: this.pagesForProjects(this.trackedProjectIds()) };
  }

  public requestUpdate(input: RequestKnowledgePageUpdateInput): RequestKnowledgePageUpdateResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return skipped(decision);
    }
    const project = decision.project;
    const write = (): RequestKnowledgePageUpdateResult => {
      const projectId = project.id;
      const existing = this.findPage(projectId, input.slug);
      const fallback = DEFAULT_PAGES.get(input.slug);
      const rawTitle = input.title ?? existing?.title ?? fallback?.title;
      const rawQuestion = input.question ?? existing?.question ?? fallback?.question;
      if (!rawTitle || !rawQuestion) {
        return {
          outcome: "invalid_page",
          reason: "A page that is not one of the defaults needs a title and a question.",
        };
      }
      const redactedTitle = redactText(rawTitle);
      const redactedQuestion = redactText(rawQuestion);
      const title = redactedTitle.value;
      const question = redactedQuestion.value;
      const redactions = combineRedactionSummaries(redactedTitle.redactions, redactedQuestion.redactions);
      const now = nowIso();
      runImmediateTransaction(this.db, () => {
        if (existing) {
          this.db
            .prepare(
              "UPDATE knowledge_pages SET title = ?, question = ?, update_requested_at = ?, updated_at = ? WHERE id = ?",
            )
            .run(title, question, now, now, existing.id);
        } else {
          this.db
            .prepare(
              `INSERT INTO knowledge_pages (id, project_id, slug, title, question, update_requested_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(randomUUID(), projectId, input.slug, title, question, now, now, now);
        }
      });
      return {
        outcome: "knowledge_page_update_requested",
        page: this.recordFor(this.findPage(projectId, input.slug)!),
        ...(redactions.total > 0 ? { redactions } : {}),
      };
    };
    return writeFor(this.db, decision, write);
  }

  public getContext(query: KnowledgePageContextQuery): KnowledgePageContextResult {
    const started = { revision: currentDataRevision(this.db), at: nowIso() };
    const decision = this.dependencies.checkProjectRoot(query.projectRoot);
    if (!decision.allowed || !decision.project) {
      return skipped(decision);
    }
    const projectId = decision.project.id;
    const row = this.findPage(projectId, query.slug);
    if (!row) return this.pageNotFound(projectId, query.slug);
    const now = readPageBasis(this.db, row.project_id, publicSections(row));
    const read: ContextRead = {
      ...started,
      ...this.currentVersion(row),
      now,
      basis: this.currentBasisDigest(row, now),
    };
    const page = this.recordFor(row, read);
    const limits = knowledgePageLimits(page.sections);
    const hint = emptyPageHint(row, page.sections);
    if (query.reviewOnly) {
      const seen = this.seenSessions(row, query.sessionsSeenIn, true);
      const context = this.reviewOnlyContext(row, page, limits.size, seen.ids, read);
      if ("fallback" in context) {
        return {
          reviewOnly: true,
          review: context.fallback,
          ...this.plainContext(row, page, query.sessionsSeenIn, limits, hint, read),
        };
      }
      return {
        ...context,
        ...(seen.warning ? { warnings: [seen.warning] } : {}),
        ...(limits.splitSuggestion ? { splitSuggestion: limits.splitSuggestion } : {}),
        ...hint,
      };
    }
    if (query.query !== undefined || query.headings !== undefined) {
      const through = this.reviewedPoint(row);
      return {
        ...focusedContext(page, query, (hidden) =>
          this.issueReviewToken(
            row,
            {
              through,
              ...this.nothingListed(row),
              readAt: read.at,
              readRevision: read.revision,
              basis: read.basis,
              hidden,
            },
            read.versionId,
          ),
        ),
        ...(query.sessionsSeenIn !== undefined ? { warnings: [SESSIONS_SEEN_IN_FOCUSED_WARNING] } : {}),
        ...nearLimitFields(limits),
        ...hint,
      };
    }
    return this.plainContext(row, page, query.sessionsSeenIn, limits, hint, read);
  }

  public savePage(input: SaveKnowledgePageInput): SaveKnowledgePageResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return skipped(decision);
    }
    const project = decision.project;
    const write = (): SaveKnowledgePageResult => {
      const row = this.findPage(project.id, input.slug);
      if (!row) {
        return {
          outcome: "not_found",
          slug: input.slug,
          reason: "Request the page with work_request_knowledge_page_update first.",
        };
      }
      const duplicate = this.db
        .prepare(
          "SELECT version, sections_json, created_at FROM knowledge_page_versions WHERE page_id = ? AND idempotency_key = ?",
        )
        .get(row.id, input.idempotencyKey) as
        { version: number; sections_json: string; created_at: string } | undefined;
      if (duplicate) return this.replayedSave(row, duplicate, input);
      const token = input.reviewToken === undefined ? undefined : decodeReviewToken(input.reviewToken);
      if ((input.reviewToken !== undefined || input.sections === undefined) && token?.pageRef !== tokenRef(row.id)) {
        return {
          outcome: "invalid_review_token",
          code: "not_this_page",
          reason:
            "reviewToken must be passed unchanged from work_get_knowledge_page_context for this page. Read the page again and save with its reviewToken.",
        };
      }
      const invalid = this.invalidSources(project.id, input.sections ?? input.upsertSections ?? []);
      if (invalid.length > 0) {
        return {
          outcome: "invalid_sources",
          reason: "Every cited Session must belong to this project and must not be voided.",
          sessionIds: invalid,
        };
      }
      const limited = this.limitSourceIds(input);
      const trimmed = limited.input;
      if (trimmed.sections === undefined) return this.saveSectionUpdate(row, trimmed, token!, limited.dropped);
      const written = this.writeVersion(row, row.title, trimmed.sections, "agent", {
        idempotencyKey: input.idempotencyKey,
        ...(token ? { baseVersion: token.version, token } : { keepReviewedPoint: true }),
      });
      if ("refusal" in written) return written.refusal;
      const page = this.recordFor(this.findPageById(row.id)!);
      const unread = this.firstVersionUnread(row, written.readStart);
      const warnings: PageWarning[] = [
        ...(token ? [] : [["missing_review_token", MISSING_REVIEW_TOKEN_WARNING] as const]),
        ...(written.held ? [NOT_ADVANCED_WARNINGS[written.held]] : []),
        ...unreadHistoryWarnings(unread),
        ...droppedSourceWarnings(limited.dropped),
      ];
      return {
        outcome: "knowledge_page_saved",
        duplicate: false,
        page,
        ...(written.redactions.total > 0 ? { redactions: written.redactions } : {}),
        ...codedWarnings(warnings),
        ...(unread > 0 ? { unreadHistory: unread } : {}),
        ...(limited.dropped.length > 0 ? { droppedSourceSessionIds: limited.dropped } : {}),
        ...nearLimitFields(knowledgePageLimits(page.sections)),
      };
    };
    return writeFor(this.db, decision, write);
  }

  public markChecked(input: MarkKnowledgePageCheckedInput): MarkKnowledgePageCheckedResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) return skipped(decision);
    const project = decision.project;
    const write = (): MarkKnowledgePageCheckedResult => {
      const initial = this.findPage(project.id, input.slug);
      if (!initial) {
        return {
          outcome: "not_found",
          slug: input.slug,
          reason: "Request the page with work_request_knowledge_page_update first.",
        };
      }

      if (input.reviewToken === undefined) return NOT_THE_READ_RESULT;
      const token = decodeReviewToken(input.reviewToken);
      if (token?.pageRef !== tokenRef(initial.id)) {
        return {
          outcome: "invalid_review_token",
          code: "not_this_page",
          reason:
            "reviewToken must be passed unchanged from work_get_knowledge_page_context for this page. Read the page again and pass its reviewToken.",
        };
      }
      const result = runImmediateTransaction(this.db, () => {
        const row = this.findPageById(initial.id)!;
        const read = this.checkReviewToken(row, token);
        return "refusal" in read ? read.refusal : this.advanceChecked(row, input.throughSessionId, read);
      });
      if (result && typeof result !== "string") return result;
      return {
        outcome: "knowledge_page_checked",
        page: this.recordFor(this.findPageById(initial.id)!),
        ...codedWarnings(result ? [NOT_ADVANCED_WARNINGS[result]] : []),
      };
    };
    return writeFor(this.db, decision, write);
  }

  /** Runs inside the finalize transaction. When other Sessions finished in between, nothing moves, so none is hidden. */
  public acknowledgeMaintenance(projectId: string, sessionId: string, slugs: readonly string[]): string[] {
    const acknowledged: string[] = [];
    const firstAfter = this.db.prepare(FIRST_SESSION_AFTER_SQL);
    const cursorOf = this.db.prepare("SELECT id, completed_at FROM sessions WHERE id = ?");
    const readRevision = currentDataRevision(this.db);
    for (const slug of new Set(slugs)) {
      const row = this.findPage(projectId, slug);
      const after = row && row.version > 0 ? sessionCoverage(row) : undefined;
      if (!row || !after) continue;
      // A null id compares as unknown, so a coverage without a Session position keeps the strict time rule.
      const next = firstAfter.get(projectId, after.completedAt, after.completedAt, after.id ?? null) as
        { id: string } | undefined;
      if (next?.id !== sessionId) continue;
      // Late Sessions are still unreviewed, and one revision cannot cover this Session without covering them.
      if (this.hasPendingLate(row, readRevision)) continue;
      const finished = cursorOf.get(sessionId) as { id: string; completed_at: string };
      const stored = parseBasis(row.review_basis_json);
      // Nothing waits, so every passed Session was listed or is unrelated to what the page cites now; `w` stays.
      const { basis } = readPageBasis(this.db, projectId, publicSections(row));
      this.writeProgress(row.id, {
        position: reviewedThrough(after, { id: finished.id, completedAt: finished.completed_at }),
        revision: Math.max(row.reviewed_through_revision, readRevision),
        basis: serializeBasis({ ...basis, h: stored?.h, w: knownRevision(row.reviewed_through_revision, stored) }),
        label: finished.id,
      });
      acknowledged.push(slug);
    }
    return acknowledged;
  }

  public updatePage(input: UpdateKnowledgePageInput): UpdateKnowledgePageResult {
    const row = this.findPageById(input.pageId);
    if (!row) {
      return { outcome: "not_found", pageId: input.pageId, reason: "Knowledge page does not exist." };
    }
    const decision = this.dependencies.checkProjectById(row.project_id);
    if (!decision.allowed) {
      return skipped(decision);
    }
    const invalid = this.invalidSources(row.project_id, input.sections);
    if (invalid.length > 0) {
      return {
        outcome: "invalid_sources",
        reason: "Every cited Session must belong to this project and must not be voided.",
        sessionIds: invalid,
      };
    }
    const written = this.writeVersion(row, input.title ?? row.title, input.sections, "web", {
      ...(input.baseVersion !== undefined ? { baseVersion: input.baseVersion } : {}),
    });
    if ("refusal" in written) return written.refusal;
    return {
      outcome: "knowledge_page_updated",
      page: this.recordFor(this.findPageById(row.id)!),
      ...(written.redactions.total > 0 ? { redactions: written.redactions } : {}),
    };
  }

  /**
   * One page of a Knowledge page's version summaries, newest first. The page record and its freshness are not part of
   * it: they come from the page list. Reads only the version list's covering index, never a version's sections, and no
   * total: a count walks the page's whole history, and only the delete confirmation needs it (`countVersions`).
   */
  public listVersions(
    pageId: string,
    options: { cursor?: string; limit?: number } = {},
  ): KnowledgePageVersionListResult {
    const scope = this.pageScope(pageId);
    if (!scope) return { outcome: "not_found", pageId, reason: "Knowledge page does not exist." };
    const decision = this.dependencies.checkProjectById(scope.project_id);
    if (!decision.allowed) return skipped(decision);
    const page = readVersionSummaries(this.db, pageId, options);
    if ("outcome" in page && page.outcome === "not_found") {
      return { outcome: "not_found", pageId, reason: "Knowledge page does not exist." };
    }
    if ("outcome" in page) return page;
    return { outcome: "knowledge_page_version_list", pageId, ...page };
  }

  /**
   * Every stored version of one page, for the delete confirmation: its own read, because the count grows with the
   * page's history. It counts rows, not the page's version number: an imported history may skip numbers.
   */
  public countVersions(pageId: string): KnowledgePageVersionCountResult {
    const scope = this.pageScope(pageId);
    if (!scope) return { outcome: "not_found", pageId, reason: "Knowledge page does not exist." };
    const decision = this.dependencies.checkProjectById(scope.project_id);
    if (!decision.allowed) return skipped(decision);
    const { count } = this.db
      .prepare("SELECT COUNT(*) AS count FROM knowledge_page_versions WHERE page_id = ?")
      .get(pageId) as { count: number };
    return { outcome: "knowledge_page_version_count", pageId, versionCount: count };
  }

  /**
   * One version by ID, with the Sessions that version cites and the ID of the version before it, so a reader compares
   * any version it shows without holding the list around it. A version of another page is not found.
   */
  public getVersion(input: { pageId: string; versionId: string }): KnowledgePageVersionResult {
    return runReadTransaction(this.db, () => {
      const row = this.pageScope(input.pageId);
      if (!row) return { outcome: "not_found", pageId: input.pageId, reason: "Knowledge page does not exist." };
      const decision = this.dependencies.checkProjectById(row.project_id);
      if (!decision.allowed) return skipped(decision);
      const found = this.db
        .prepare(
          `SELECT id, page_id, version, title, question, sections_json, author, created_at
           FROM knowledge_page_versions WHERE id = ? AND page_id = ?`,
        )
        .get(input.versionId, input.pageId) as VersionRow | undefined;
      if (!found)
        return { outcome: "not_found", pageId: input.pageId, reason: "Knowledge page version does not exist." };
      const version = toVersion(found);
      const cited = citedSessionIds(version.sections);
      const sources =
        cited.length === 0
          ? []
          : (this.db
              .prepare(
                `SELECT id, title FROM sessions
                 WHERE id IN (SELECT value FROM json_each(?)) AND voided_at IS NULL ORDER BY completed_at DESC`,
              )
              .all(JSON.stringify(cited)) as Array<{ id: string; title: string }>);
      const previous = readPreviousVersionId(this.db, input.pageId, found.version);
      return {
        outcome: "knowledge_page_version",
        version,
        isCurrent: version.version === row.version,
        ...(previous ? { previousVersionId: previous } : {}),
        sources,
      };
    });
  }

  public digestsForProject(projectId: string): KnowledgePageDigest[] {
    let remaining = DIGEST_TOTAL_CHARS;
    let remainingReviewSources = DIGEST_REVIEW_SOURCE_LIMIT;
    const digests: KnowledgePageDigest[] = [];
    const pages = this.pagesForProjects([projectId]).filter((item) => item.version > 0);
    const sourceIdsByPage = new Map<string, { sourceSessionIds: string[]; omittedCount: number }>();
    let remainingSourceIds = DIGEST_SOURCE_SESSION_LIMIT;
    const sourceIdOrder = [...pages.filter((page) => page.needsReview), ...pages.filter((page) => !page.needsReview)];
    for (const page of sourceIdOrder) {
      const sourceSessionIds = citedSessionIds(page.sections);
      const included = sourceSessionIds.slice(0, remainingSourceIds);
      remainingSourceIds -= included.length;
      sourceIdsByPage.set(page.id, {
        sourceSessionIds: included,
        omittedCount: sourceSessionIds.length - included.length,
      });
    }
    for (const page of pages) {
      if (remaining <= 0) {
        break;
      }
      const rendered = renderKnowledgePage(page.sections, false);
      const limit = Math.min(DIGEST_PAGE_CHARS, remaining);
      const bounded = truncateAtSentenceBoundary(rendered, limit);
      const content = bounded.text;
      remaining -= content.length;
      const reviewSections = page.needsReview
        ? limitKnowledgePageReviewSections(page.reviewSections ?? [], remainingReviewSources)
        : undefined;
      remainingReviewSources -= reviewSections?.reduce((count, section) => count + section.sources.length, 0) ?? 0;
      const sourceIds = sourceIdsByPage.get(page.id)!;
      digests.push({
        slug: page.slug,
        title: page.title,
        status: page.status,
        newSessionCount: page.newSessionCount,
        updatedAt: page.updatedAt,
        content,
        sourceSessionIds: sourceIds.sourceSessionIds,
        ...(sourceIds.omittedCount > 0 ? { sourceSessionIdsOmittedCount: sourceIds.omittedCount } : {}),
        truncated: bounded.truncated,
        ...(page.needsReview ? { needsReview: true, reviewSections } : {}),
      });
    }
    return digests;
  }

  public pendingForProject(projectId?: string): Array<{
    slug: string;
    title: string;
    status: KnowledgePageRecord["status"];
    newSessionCount: number;
    updateRequested: boolean;
    needsReview?: boolean;
  }> {
    return this.pagesForProjects(projectId ? [projectId] : this.trackedProjectIds())
      .filter(
        (page) =>
          page.updateRequestedAt ||
          page.needsReview ||
          page.newSessionCount >= KNOWLEDGE_PAGE_MAINTENANCE_SESSION_THRESHOLD,
      )
      .sort((left, right) => {
        const priority = (page: KnowledgePageRecord) => (page.needsReview ? 0 : page.updateRequestedAt ? 1 : 2);
        return (
          priority(left) - priority(right) ||
          right.newSessionCount - left.newSessionCount ||
          left.slug.localeCompare(right.slug)
        );
      })
      .map((page) => ({
        slug: page.slug,
        title: page.title,
        status: page.status,
        newSessionCount: page.newSessionCount,
        updateRequested: Boolean(page.updateRequestedAt),
        ...(page.needsReview ? { needsReview: true } : {}),
      }));
  }

  /** The published pages of a project whose sections cite one of these Sessions, with the headings that do. */
  public pagesCitingSessions(
    projectId: string,
    sessionIds: ReadonlySet<string>,
  ): Array<{ id: string; slug: string; title: string; sections: string[] }> {
    if (sessionIds.size === 0) return [];
    const rows = this.db
      .prepare(
        "SELECT id, slug, title, sections_json FROM knowledge_pages WHERE project_id = ? AND version > 0 ORDER BY slug ASC",
      )
      .all(projectId) as Array<{ id: string; slug: string; title: string; sections_json: string }>;
    return rows.flatMap(({ id, slug, title, sections_json }) => {
      const sections = parseStoredSections(sections_json)
        .filter((section) => section.sourceSessionIds.some((sessionId) => sessionIds.has(sessionId)))
        .map((section) => section.heading);
      return sections.length > 0 ? [{ id, slug, title, sections }] : [];
    });
  }

  public maintenanceHintForProject(projectId: string): string | undefined {
    const pages = this.pendingForProject(projectId);
    if (pages.length === 0) return undefined;

    const entries = pages.map((page) => {
      const reasons = [
        ...(page.needsReview ? ["來源需要核對"] : []),
        ...(page.updateRequested ? ["已有更新請求"] : []),
        ...(page.newSessionCount >= KNOWLEDGE_PAGE_MAINTENANCE_SESSION_THRESHOLD
          ? [`${page.newSessionCount} 筆新 Session`]
          : []),
      ];
      return `${page.title.replace(/\s+/g, " ").trim()}（${reasons.join("、")}）`;
    });
    return `知識頁維護提示：請檢查${entries.join("、")}。`;
  }

  private trackedProjectIds(): string[] {
    return (
      this.db.prepare(`${TRACKED_PROJECT_IDS_SQL} ORDER BY p.name ASC`).all() as Array<{
        id: string;
      }>
    ).map((row) => row.id);
  }

  private pageNotFound(projectId: string, slug: string): KnowledgePageNotFoundResult {
    const pages = this.db
      .prepare("SELECT id, slug FROM knowledge_pages WHERE project_id = ? ORDER BY slug")
      .all(projectId) as Array<{ id: string; slug: string }>;
    const listed = {
      existingSlugs: pages.slice(0, NOT_FOUND_SLUG_LIMIT).map((page) => page.slug),
      ...(pages.length > NOT_FOUND_SLUG_LIMIT
        ? { existingSlugsOmittedCount: pages.length - NOT_FOUND_SLUG_LIMIT }
        : {}),
    };
    if (ID_PATTERN.test(slug)) {
      const page = pages.find((candidate) => candidate.id === slug);
      return page
        ? {
            outcome: "not_found",
            slug,
            reasonCode: "page_id_as_slug",
            reason: `This is the id of page "${page.slug}", not a slug. Call again with slug "${page.slug}".`,
            suggestedSlug: page.slug,
            ...listed,
          }
        : {
            outcome: "not_found",
            slug,
            reasonCode: "slug_looks_like_id",
            reason: "This looks like an id, not a page slug. Call again with one of existingSlugs.",
            ...listed,
          };
    }
    const existing = new Set(pages.map((page) => page.slug));
    const requestFirst = "Request it with work_request_knowledge_page_update first.";
    if (DEFAULT_PAGES.has(slug)) {
      return {
        outcome: "not_found",
        slug,
        reasonCode: "page_not_requested",
        reason: `The default page "${slug}" has not been requested in this project yet. ${requestFirst}`,
        ...listed,
      };
    }
    const suggestedSlug = nearestSlug(slug, [
      ...pages.map((page) => page.slug),
      ...[...DEFAULT_PAGES.keys()].filter((candidate) => !existing.has(candidate)),
    ]);
    if (suggestedSlug) {
      return {
        outcome: "not_found",
        slug,
        reasonCode: "slug_near_match",
        reason: existing.has(suggestedSlug)
          ? `No page "${slug}" in this project. Did you mean "${suggestedSlug}"? Call again with that slug.`
          : `No page "${slug}" in this project. Did you mean the default page "${suggestedSlug}"? ${requestFirst}`,
        suggestedSlug,
        ...listed,
      };
    }
    return {
      outcome: "not_found",
      slug,
      reasonCode: "page_unknown",
      reason:
        "No page with this slug in this project. Call again with one of existingSlugs; request a new custom page " +
        "(slug, title, and question) only when the user asks for one.",
      ...listed,
    };
  }

  private findPage(projectId: string, slug: string): PageRow | undefined {
    return this.db.prepare("SELECT * FROM knowledge_pages WHERE project_id = ? AND slug = ?").get(projectId, slug) as
      PageRow | undefined;
  }

  private findPageById(pageId: string): PageRow | undefined {
    return this.db.prepare("SELECT * FROM knowledge_pages WHERE id = ?").get(pageId) as PageRow | undefined;
  }

  /** What a version read needs of its page: the scope check's project and the current version, without the sections. */
  private pageScope(pageId: string): Pick<PageRow, "project_id" | "version"> | undefined {
    return this.db.prepare("SELECT project_id, version FROM knowledge_pages WHERE id = ?").get(pageId) as
      Pick<PageRow, "project_id" | "version"> | undefined;
  }

  private recordFor(row: PageRow, read?: ContextRead): KnowledgePageRecord {
    return this.toRecords([row], read)[0]!;
  }

  private pagesForProjects(projectIds: readonly string[]): KnowledgePageRecord[] {
    if (projectIds.length === 0) {
      return [];
    }
    const key = JSON.stringify(projectIds);
    const shared = this.sharedRecords?.get(key);
    if (shared) {
      return shared;
    }
    const rows = this.db
      .prepare(
        `SELECT k.* FROM ${byIdList("idx_knowledge_pages_project_slug", "k")} ON k.project_id = ids.value
         ORDER BY k.project_id, k.created_at ASC, k.slug ASC`,
      )
      .all(JSON.stringify(projectIds)) as PageRow[];
    const defaultOrder = new Map(KNOWLEDGE_PAGE_DEFAULTS.map((page, index) => [page.slug as string, index]));
    const records = this.toRecords(rows).sort(
      (left, right) =>
        left.projectId.localeCompare(right.projectId) ||
        (defaultOrder.get(left.slug) ?? defaultOrder.size) - (defaultOrder.get(right.slug) ?? defaultOrder.size),
    );
    this.sharedRecords?.set(key, records);
    return records;
  }

  /** `read`: the context read of the one page in `rows`, whose basis and late list are not worked out again. */
  private toRecords(
    rows: readonly PageRow[],
    read?: ContextRead,
    out: { late?: Map<string, string[]>; basis?: Map<string, PageBasis> } = {},
  ): KnowledgePageRecord[] {
    const readRevision = read?.revision ?? currentDataRevision(this.db);
    const coverageByPage = new Map(rows.map((row) => [row.id, sessionCoverage(row)]));
    const cutoffsByProject = new Map<string, string>();
    for (const row of rows) {
      const coverage = coverageByPage.get(row.id);
      if (!coverage) continue;
      const current = cutoffsByProject.get(row.project_id);
      if (current === undefined || coverage.completedAt < current) {
        cutoffsByProject.set(row.project_id, coverage.completedAt);
      }
    }
    const completionsByProject = new Map<string, CompletedSessionCursor[]>();
    // Inclusive: a Session position covers only the ids up to its own among Sessions finished at the same time.
    const statement = this.db.prepare(
      `SELECT id, completed_at FROM ${LIVE_SESSIONS_OF_PROJECT}
       WHERE ${READABLE_SESSIONS} AND completed_at >= ?
       ORDER BY completed_at ASC, id ASC`,
    );
    for (const [projectId, cutoff] of cutoffsByProject) {
      completionsByProject.set(
        projectId,
        (statement.all(projectId, cutoff) as Array<{ id: string; completed_at: string }>).map((row) => ({
          id: row.id,
          completedAt: row.completed_at,
        })),
      );
    }
    // A checked position counts only in its page's project (`checkedThrough` below), so it is read by that key.
    const checkedKeys = rows.flatMap((row) =>
      row.checked_through_session_id ? [[row.checked_through_session_id, row.project_id] as const] : [],
    );
    const checkedSessions = new Map<string, CompletedSessionCursor & { projectId: string }>();
    if (checkedKeys.length > 0) {
      for (const session of this.db
        .prepare(
          `SELECT s.id, s.project_id, s.completed_at FROM ${byIdList("idx_sessions_id_project", "s")} ON ${ID_PROJECT_MATCH("s")}`,
        )
        .all(idProjectListJson(checkedKeys)) as Array<{ id: string; project_id: string; completed_at: string }>) {
        checkedSessions.set(session.id, {
          id: session.id,
          projectId: session.project_id,
          completedAt: session.completed_at,
        });
      }
    }
    const sectionsByPage = new Map(rows.map((row) => [row.id, parseStoredSections(row.sections_json)]));
    const citedIds = [...new Set([...sectionsByPage.values()].flatMap(citedSessionIds))];
    const citedSessions = new Map<string, CitedSessionRow>();
    const voidEvents = new Map<string, CitedSessionVoidEventRow[]>();
    if (citedIds.length > 0) {
      // A cited Session counts only in its page's project (any other reads as missing), so it is read by that key.
      const citedKeys = idProjectListJson(
        rows.flatMap((row) =>
          citedSessionIds(sectionsByPage.get(row.id) ?? []).map((id) => [id, row.project_id] as const),
        ),
      );
      for (const source of this.db
        .prepare(
          `SELECT s.id, s.project_id, s.title, s.voided_at, s.changed_files_json, s.changed_files_confirmed,
                  s.content_seq AS changed_revision
           FROM ${byIdList("idx_sessions_id_project", "s")} ON ${ID_PROJECT_MATCH("s")}`,
        )
        .all(citedKeys) as unknown as CitedSessionRow[]) {
        citedSessions.set(source.id, source);
      }
      for (const event of this.db
        .prepare(
          `SELECT target_id, action, occurred_at FROM void_audit
           WHERE target_type = 'session' AND target_id IN (SELECT value FROM json_each(?))
           ORDER BY occurred_at ASC, rowid ASC`,
        )
        .all(JSON.stringify(citedIds)) as CitedSessionVoidEventRow[]) {
        const events = voidEvents.get(event.target_id) ?? [];
        events.push(event);
        voidEvents.set(event.target_id, events);
      }
    }
    const linked = read ? undefined : readLinkedSessions(this.db, citedIds);
    const sessionsByProject = new Map<string, ProgressSession[]>();
    const noArrivals = read ? undefined : this.noArrivalsCheck(rows, readRevision);
    return rows.map((row) => {
      const completions = completionsByProject.get(row.project_id) ?? [];
      const checked = row.checked_through_session_id ? checkedSessions.get(row.checked_through_session_id) : undefined;
      const checkedThrough = checked?.projectId === row.project_id ? checked : undefined;
      // The list counts from the page's one position, the one the context reads from (r7l decision 1).
      const position = coverageByPage.get(row.id);
      const start = !position
        ? completions.length
        : position.id === undefined
          ? firstCompletedAfter(completions, position.completedAt)
          : upperBoundCursor(completions, { completedAt: position.completedAt, id: position.id });
      const sections = sectionsByPage.get(row.id) ?? [];
      let lateSessionCount = 0;
      if (position && row.version > 0) {
        const basisNow = () =>
          pageBasis(
            sections,
            (id) => {
              const source = citedSessions.get(id);
              return source?.project_id === row.project_id ? citedSessionFiles(source) : undefined;
            },
            (id) => linked?.get(id) ?? [],
          );
        const basis = read ? read.now : basisNow();
        out.basis?.set(row.id, basis);
        const late = read
          ? this.lateOfRead(row, read)
          : this.lateSessions(row, position, readRevision, basis, sessionsByProject, noArrivals);
        const listable = [...late.returned, ...late.rows];
        lateSessionCount = listable.length;
        if (listable.length > 0)
          out.late?.set(
            row.id,
            listable.map((session) => session.id),
          );
      }
      const newSessionCount = (position ? completions.length - start : 0) + lateSessionCount;
      const reviewSections: KnowledgePageReviewSection[] = [];
      const marks = parseMarks(row.source_marks_json);
      for (const [index, section] of sections.entries()) {
        const baseline = baselineOf(section, row.sourced_through);
        const sources = [...new Set(section.sourceSessionIds)].flatMap((sourceSessionId) => {
          const source = citedSessions.get(sourceSessionId);
          let reasons = new Set<KnowledgePageReviewReason>();
          if (!source || source.project_id !== row.project_id) {
            reasons.add("source_missing");
          } else {
            const events = voidEvents.get(sourceSessionId) ?? [];
            if (!baseline) {
              reasons.add("source_state_unknown");
              voidReasons(reasons, source.voided_at, baseline, events);
            } else if (sourceNeedsCheck(marks[index], sourceSessionId, source.changed_revision)) {
              // Whether it needs a check is the marks' alone; the baseline only says what happened to it since.
              reasons.add("source_updated_after_save");
              voidReasons(reasons, source.voided_at, baseline, events);
            }
          }
          return reasons.size > 0
            ? [
                {
                  sourceSessionId,
                  title: source?.project_id === row.project_id ? source.title : "來源無法存取",
                  reasons: [...reasons],
                },
              ]
            : [];
        });
        if (sources.length > 0) reviewSections.push({ heading: section.heading, sources });
      }
      const needsReview = reviewSections.length > 0;
      return {
        id: row.id,
        projectId: row.project_id,
        slug: row.slug,
        title: row.title,
        question: row.question,
        sections: sections.map(publicSection),
        version: row.version,
        status: row.version === 0 ? "empty" : newSessionCount > 0 ? "has_new_data" : "fresh",
        newSessionCount,
        ...(lateSessionCount > 0 ? { lateSessionCount } : {}),
        ...(checkedThrough
          ? { checkedThrough: { sessionId: checkedThrough.id, completedAt: checkedThrough.completedAt } }
          : {}),
        ...(needsReview ? { needsReview: true, reviewSections } : {}),
        ...(row.last_author ? { lastAuthor: row.last_author } : {}),
        ...(row.sourced_through ? { sourcedThrough: row.sourced_through } : {}),
        ...(row.update_requested_at ? { updateRequestedAt: row.update_requested_at } : {}),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  private invalidSources(projectId: string, sections: readonly KnowledgePageSection[]): string[] {
    const cited = citedSessionIds(sections);
    if (cited.length === 0) {
      return [];
    }
    const valid = new Set(
      (
        this.db
          .prepare(
            `SELECT id FROM sessions
             WHERE id IN (SELECT value FROM json_each(?)) AND project_id = ? AND voided_at IS NULL`,
          )
          .all(JSON.stringify(cited), projectId) as Array<{ id: string }>
      ).map((row) => row.id),
    );
    return cited.filter((id) => !valid.has(id));
  }

  private replayedSave(
    row: PageRow,
    saved: { version: number; sections_json: string; created_at: string },
    saveInput: SaveKnowledgePageInput,
  ): SaveKnowledgePageResult {
    const { input, dropped } = this.reconcileSourceIds(
      saveInput,
      parseJson<KnowledgePageSection[]>(saved.sections_json, []),
      saved.created_at,
    );
    const decoded = input.reviewToken === undefined ? undefined : decodeReviewToken(input.reviewToken);
    const replayedToken = decoded?.pageRef === tokenRef(row.id) ? decoded : undefined;
    const replay = (sectionChanges?: KnowledgePageSectionChanges): SaveKnowledgePageResult => {
      const cursorKept =
        !sectionChanges ||
        input.checkedThroughSessionId === undefined ||
        this.replayChecked(row.id, input.checkedThroughSessionId, replayedToken);
      const page = this.recordFor(this.findPageById(row.id)!);
      const warnings: PageWarning[] = [
        ...(sectionChanges && input.checkedThroughSessionId === undefined && page.newSessionCount > 0
          ? [["coverage_not_advanced", COVERAGE_NOT_ADVANCED_HINT] as const]
          : []),
        ...(cursorKept ? [] : [NOT_ADVANCED_WARNINGS.stale]),
        ...droppedSourceWarnings(dropped),
      ];
      return {
        outcome: "knowledge_page_saved",
        duplicate: true,
        page,
        ...(sectionChanges ? { sectionChanges } : {}),
        ...codedWarnings(warnings),
        ...(dropped.length > 0 ? { droppedSourceSessionIds: dropped } : {}),
        ...nearLimitFields(knowledgePageLimits(page.sections)),
      };
    };
    if (input.sections) {
      // Reusing the key for other content would silently drop that content.
      return saved.sections_json === JSON.stringify(storedSections(input.sections).value)
        ? replay()
        : IDEMPOTENCY_CONFLICT_RESULT;
    }
    const previous = this.db
      .prepare("SELECT sections_json FROM knowledge_page_versions WHERE page_id = ? AND version = ?")
      .get(row.id, saved.version - 1) as { sections_json: string } | undefined;
    const merged = mergeSections(
      parseJson<KnowledgePageSection[]>(previous?.sections_json ?? "[]", []),
      input,
      publicSection,
    );
    if ("missingHeadings" in merged || saved.sections_json !== JSON.stringify(storedSections(merged.sections).value)) {
      return IDEMPOTENCY_CONFLICT_RESULT;
    }
    return replay(merged.changes);
  }

  private saveSectionUpdate(
    row: PageRow,
    update: SectionUpdate & { idempotencyKey: string; checkedThroughSessionId?: string },
    token: ReviewTokenContent,
    dropped: DroppedSourceSessionIds,
  ) {
    const now = nowIso();
    const written = runImmediateTransaction(this.db, () => {
      const current = this.findPageById(row.id)!;
      if (current.version !== token.version) {
        return versionConflict(token.version, current.version, this.retryMaterial(current, token));
      }
      const read = this.checkReviewToken(current, token);
      if ("refusal" in read) return read.refusal;
      // A kept section carries its baseline; an upserted one has none yet.
      const merged = mergeSections(markedSections(current), update, (section: MarkedSection) => ({
        ...publicSection(section),
        sourcedThrough: baselineOf(section, current.sourced_through),
        mark: section.mark,
      }));
      if ("missingHeadings" in merged) {
        return {
          outcome: "section_not_found" as const,
          reason:
            "The page has no section with these headings, so nothing was written. Read the page and use its headings.",
          headings: merged.missingHeadings,
        };
      }
      const exceeded = pageLimitExceeded(merged.sections);
      if (exceeded) return exceeded;
      let checked: CompletedSessionCursor | undefined;
      if (update.checkedThroughSessionId !== undefined) {
        const cursor = this.checkedCursor(current.project_id, update.checkedThroughSessionId);
        if ("outcome" in cursor) return cursor;
        if (!withinRead(read, cursor)) return CURSOR_PAST_READ_RESULT;
        checked = cursor;
      }
      const redacted = storedSections(merged.sections);
      if (!hasContentChange(merged.changes) && !this.needsSourceCheck(current, merged.changes.unchanged ?? [])) {
        const progress = checked
          ? this.advance(current, read, { cursor: checked, move: true, sections: publicSections(current) })
          : this.isStale(current, read, readPageBasis(this.db, current.project_id, publicSections(current)))
            ? "stale"
            : undefined;
        return {
          changes: merged.changes,
          redactions: redacted.redactions,
          reviewToken: this.receiptToken(current, read, progress === "advanced"),
          held: heldBy(progress),
        };
      }
      const version = current.version + 1;
      this.insertVersion(
        current,
        version,
        current.title,
        JSON.stringify(redacted.value),
        "agent",
        update.idempotencyKey,
        now,
        read.readStart,
      );
      const k = Math.min(token.readRevision, currentDataRevision(this.db));
      const stored = parseStoredSections(current.sections_json);
      const unread = this.unreadSources(current, maskedHeadings(stored, read.hidden));
      const stale = readStale(stored, merged.sections, unread);
      this.db
        .prepare(
          `UPDATE knowledge_pages
           SET sections_json = ?, version = ?, sourced_through = ?, last_author = 'agent', updated_at = ?,
             source_marks_json = ?
           WHERE id = ?`,
        )
        .run(
          serializeStoredSections(
            redacted.value,
            merged.sections.map((section) =>
              "sourcedThrough" in section ? (section.sourcedThrough ?? null) : readBaseline(token.readAt, now),
            ),
            now,
          ),
          version,
          now,
          now,
          JSON.stringify(
            merged.sections.map((section: MarkedSection, index) => section.mark ?? { k, stale: stale[index]! }),
          ),
          current.id,
        );
      let progress: ProgressResult = "advanced";
      if (current.version === 0) {
        this.startProgress(current, {
          position: this.firstPosition(
            current.project_id,
            read.readStart,
            reviewedThrough({ completedAt: "" }, checked),
          ),
          // What the first read claimed, whether or not this write marks any Session.
          revision: this.revisionAfterMove(current, read.revision),
          known: this.knownByWrite(read.revision),
          sections: redacted.value,
          ...(checked ? { label: checked.id } : {}),
        });
      } else {
        progress = this.advance(current, read, {
          ...(checked ? { cursor: checked } : {}),
          move: checked !== undefined,
          sections: redacted.value,
        });
      }
      return {
        changes: merged.changes,
        redactions: redacted.redactions,
        reviewToken: this.receiptToken(
          current,
          read,
          progress === "advanced",
          merged.sections.flatMap((section: MarkedSection, index) =>
            section.mark ? [] : [{ heading: section.heading, unread: stale[index]!.length > 0 }],
          ),
        ),
        readStart: read.readStart,
        // Without a cursor only a read that no longer describes the page is worth saying.
        held: checked || progress === "stale" ? heldBy(progress) : undefined,
      };
    });
    if ("outcome" in written) return written;
    const page = this.recordFor(this.findPageById(row.id)!);
    const unread = this.firstVersionUnread(row, "readStart" in written ? written.readStart : undefined);
    const warnings: PageWarning[] = [
      ...(update.checkedThroughSessionId === undefined && page.newSessionCount > 0
        ? [["coverage_not_advanced", COVERAGE_NOT_ADVANCED_HINT] as const]
        : []),
      ...(written.held ? [NOT_ADVANCED_WARNINGS[written.held]] : []),
      ...unreadHistoryWarnings(unread),
      ...droppedSourceWarnings(dropped),
    ];
    return {
      outcome: "knowledge_page_saved" as const,
      duplicate: false,
      page,
      sectionChanges: written.changes,
      reviewToken: written.reviewToken,
      ...(written.redactions.total > 0 ? { redactions: written.redactions } : {}),
      ...codedWarnings(warnings),
      ...(unread > 0 ? { unreadHistory: unread } : {}),
      ...(dropped.length > 0 ? { droppedSourceSessionIds: dropped } : {}),
      ...nearLimitFields(knowledgePageLimits(page.sections)),
    };
  }

  /**
   * The same read's claims over the content a section update stored, so the Agent's own update does not cost it another
   * read. Call it in that write transaction, or it could vouch for content another process wrote since.
   */
  private receiptToken(
    before: PageRow,
    read: CheckedReviewToken,
    advanced: boolean,
    written: ReadonlyArray<{ heading: string; unread: boolean }> = [],
  ): string {
    // A token that did not move the progress keeps what it failed on, so reissuing it clears no condition.
    const { basis, unreturned, hidden: unshown, ...claims } = read;
    const page = this.findPageById(before.id)!;
    const kept = advanced
      ? { ...claims, ...(this.passesUnlisted(page, before, claims.revision) ? NOTHING_LISTED : {}) }
      : { ...claims, ...heldConditions(basis, unreturned) };
    // H′ = what this write set with a P′ ∪ what it did not write of H: rewriting over unread sources is not reading them.
    const next = maskedHeadings(parseStoredSections(before.sections_json), unshown);
    for (const { heading, unread } of written) {
      if (unread) next.add(knowledgePageHeadingKey(heading));
      else next.delete(knowledgePageHeadingKey(heading));
    }
    const hidden = headingMask(parseStoredSections(page.sections_json), next);
    return this.issueReviewToken(page, { ...kept, hidden }, this.currentVersionId(page));
  }

  /**
   * Whether a mark with the receipt would pass a Session its read did not list. The read judged by the basis the page
   * had then, not by the stored one, and claims `R`: `∃ x : e(x) ≤ max(r′, R) ∧ candidate(x, N′) ∧ ¬candidate(x, N₀)`.
   */
  private passesUnlisted(row: PageRow, before: PageRow, claimed: number | undefined): boolean {
    const read = readPageBasis(this.db, before.project_id, publicSections(before)).basis;
    const now = readPageBasis(this.db, row.project_id, publicSections(row)).basis;
    const passed: PageRow = {
      ...row,
      reviewed_through_revision: Math.max(row.reviewed_through_revision, claimed ?? 0),
      review_basis_json: serializeBasis({ ...read, h: parseBasis(row.review_basis_json)?.h }),
    };
    return this.returnedSessions(passed, now).length > 0;
  }

  private needsSourceCheck(row: PageRow, headings: readonly string[]): boolean {
    const keys = new Set(headings.map(knowledgePageHeadingKey));
    return (this.recordFor(row).reviewSections ?? []).some((section) =>
      keys.has(knowledgePageHeadingKey(section.heading)),
    );
  }

  /**
   * The sources that need a check in the sections of `row` whose heading key is in `keys`, by that key; the missing
   * ones are named without a mark, so they are left out.
   */
  private unreadSources(row: PageRow, keys: ReadonlySet<string>): Map<string, Set<string>> {
    const unread = new Map<string, Set<string>>();
    if (keys.size === 0) return unread;
    for (const { heading, sources } of this.recordFor(row).reviewSections ?? []) {
      const key = knowledgePageHeadingKey(heading);
      if (!keys.has(key)) continue;
      const ids = unread.get(key) ?? new Set<string>();
      for (const { sourceSessionId, reasons } of sources)
        if (!reasons.includes("source_missing")) ids.add(sourceSessionId);
      unread.set(key, ids);
    }
    return unread;
  }

  /** Those of `keys` that name a section of `row` with a source that needs a check, as a mask over its sections. */
  private flaggedMask(row: PageRow, keys: ReadonlySet<string>): bigint {
    if (keys.size === 0) return 0n;
    const flagged = (this.recordFor(row).reviewSections ?? []).map(({ heading }) => knowledgePageHeadingKey(heading));
    return headingMask(parseStoredSections(row.sections_json), new Set(flagged.filter((key) => keys.has(key))));
  }

  private replayChecked(pageId: string, throughSessionId: string, token: ReviewTokenContent | undefined): boolean {
    return runImmediateTransaction(this.db, () => {
      const row = this.findPageById(pageId)!;
      const target = this.db
        .prepare("SELECT id, completed_at FROM sessions WHERE id = ? AND project_id = ?")
        .get(throughSessionId, row.project_id) as { id: string; completed_at: string } | undefined;
      const position = sessionCoverage(row);
      // Nothing is left to move when the page is already there, whatever became of that Session.
      if (
        target &&
        position &&
        withinRead({ through: position }, { id: target.id, completedAt: target.completed_at })
      ) {
        return true;
      }
      if (!token) return false;
      const read = this.checkReviewToken(row, token, { replay: true });
      return !("refusal" in read) && this.advanceChecked(row, throughSessionId, read) === undefined;
    });
  }

  /** A mark: the content stays, so the basis it moves to is the one of the sections the page holds. */
  private advanceChecked(
    row: PageRow,
    throughSessionId: string | undefined,
    read: CheckedReviewToken,
  ): InvalidCursorResult | NotAdvanced | undefined {
    let cursor: CompletedSessionCursor | undefined;
    if (throughSessionId !== undefined) {
      const checked = this.checkedCursor(row.project_id, throughSessionId);
      if ("outcome" in checked) return checked;
      if (!withinRead(read, checked)) return CURSOR_PAST_READ_RESULT;
      cursor = checked;
    }
    const progress = this.advance(row, read, {
      ...(cursor ? { cursor } : {}),
      move: true,
      sections: publicSections(row),
    });
    if (progress === "behind") return CURSOR_BEHIND_RESULT;
    return progress === "advanced" ? undefined : progress;
  }

  /** A read that lists no Session: it claims no revision, and every returned Session is still unlisted. */
  private nothingListed(row: PageRow): Pick<ReviewTokenRead, "unreturned"> {
    const now = readPageBasis(this.db, row.project_id, publicSections(row));
    const returned = this.returnedSessions(row, now.basis);
    return returned.length > 0 ? NOTHING_LISTED : {};
  }

  private currentBasisDigest(row: PageRow, now: PageBasis): string {
    return basisDigest(now.basis, row.review_basis_json, row.reviewed_through_revision, sessionCoverage(row));
  }

  /** Whether something a move depends on changed since the token's read. */
  private isStale(row: PageRow, read: Pick<CheckedReviewToken, "basis">, now: PageBasis): boolean {
    return read.basis !== this.currentBasisDigest(row, now);
  }

  /**
   * The one move of a written page's progress for a token-backed write, after any content it stored: position, label,
   * reviewed revision and stored basis in one statement. `before` is the row as the write transaction found it. Nothing
   * moves when the read no longer describes it (`stale`) or the cursor is before the position (`behind`). While the read left returned Sessions out (`raised`), only the
   * ones it listed leave the stored basis's blind spot: they join `linked` and leave `cited`, so they are not returned
   * again. A write that moves nothing judged no Session, so it keeps the stored basis. `sections` are the ones the page
   * holds after the write.
   */
  private advance(
    before: PageRow,
    read: CheckedReviewToken,
    change: {
      cursor?: CompletedSessionCursor;
      through?: CoveragePoint;
      move: boolean;
      sections: readonly KnowledgePageSection[];
    },
  ): ProgressResult {
    const was = readPageBasis(this.db, before.project_id, publicSections(before));
    if (this.isStale(before, read, was)) return "stale";
    const stored = parseBasis(before.review_basis_json);
    const position = sessionCoverage(before);
    // A cursor before the position says nothing about the Sessions the read listed past it, returned ones included.
    if (change.cursor && position && !reaches(position, change.cursor)) return "behind";
    const { unreturned } = read;
    if (unreturned) {
      const listed = this.returnedSessions(before, was.basis)
        .filter((session) => notAfter(session, unreturned))
        .map((session) => session.id);
      if (change.move && stored && listed.length > 0) {
        const ids = new Set(listed);
        this.writeProgress(before.id, {
          position,
          revision: before.reviewed_through_revision,
          basis: serializeBasis({
            ...stored,
            cited: stored.cited.filter((id) => !ids.has(id)),
            linked: [...new Set([...stored.linked, ...listed])].sort(),
          }),
        });
      }
      return "raised";
    }
    const { cursor, through, move, sections } = change;
    const next = readPageBasis(this.db, before.project_id, sections).basis;
    // Only a move by a whole read's token checks the content to its revision.
    const w =
      move && read.revision !== undefined
        ? Math.max(knownRevision(before.reviewed_through_revision, stored), this.knownByWrite(read.revision))
        : stored?.w;
    const cites = new Set(next.cited);
    const dropped = was.basis.cited.filter((id) => !cites.has(id));
    const changed = readChangedCitations(this.db, before.project_id, dropped, w ?? before.reviewed_through_revision);
    const target =
      move && position ? (through ? laterCoverage(through, position) : reviewedThrough(position, cursor)) : position;
    this.writeProgress(before.id, {
      position: target,
      revision: move ? this.revisionAfterMove(before, read.revision) : before.reviewed_through_revision,
      // A page never written has no passed Sessions, so no basis.
      basis:
        before.version === 0
          ? null
          : movedBasis(
              (move ? undefined : stored) ?? was.basis,
              was.basis,
              next,
              new Set(idsOf(changed)),
              stored?.h,
              w,
            ),
      ...(move && cursor ? { label: cursor.id } : {}),
    });
    return "advanced";
  }

  /**
   * Where a first version's position starts: at the last Session before the one its read started at, so the Sessions
   * that read listed stay new and the unread history stays behind, or further when the write claims more.
   */
  private firstPosition(
    projectId: string,
    readStart: CoveragePoint | undefined,
    claimed: CoveragePoint,
  ): CoveragePoint {
    if (readStart?.id === undefined) return laterCoverage({ completedAt: "" }, claimed);
    const previous = this.db
      .prepare(
        `SELECT id, completed_at FROM ${LIVE_SESSIONS_OF_PROJECT}
         WHERE ${READABLE_SESSIONS} AND completed_at <= ? AND (completed_at < ? OR id < ?)
         ORDER BY completed_at DESC, id DESC LIMIT 1`,
      )
      .get(projectId, readStart.completedAt, readStart.completedAt, readStart.id) as
      { id: string; completed_at: string } | undefined;
    return laterCoverage(
      previous ? { completedAt: previous.completed_at, id: previous.id } : { completedAt: "" },
      claimed,
    );
  }

  /** A first version: `h` is the revision its read claimed; a Session with e <= h was listed by it or outside its range. */
  private startProgress(
    before: PageRow,
    start: {
      position: CoveragePoint;
      revision: number;
      known: number;
      sections: readonly KnowledgePageSection[];
      label?: string;
    },
  ): void {
    const { basis } = readPageBasis(this.db, before.project_id, start.sections);
    this.writeProgress(before.id, {
      position: start.position,
      revision: start.revision,
      basis: serializeBasis({ ...basis, h: start.revision, w: start.known }),
      ...(start.label === undefined ? {} : { label: start.label }),
    });
  }

  /** Stores position, reviewed revision, basis and, when given, the label together. */
  private writeProgress(
    pageId: string,
    progress: { position: CoveragePoint | undefined; revision: number; basis: string | null; label?: string },
  ): void {
    this.db
      .prepare(
        `UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = ?,
           reviewed_through_revision = ?, review_basis_json = ?,
           checked_through_session_id = COALESCE(?, checked_through_session_id)
         WHERE id = ?`,
      )
      .run(
        progress.position?.completedAt ?? null,
        progress.position?.id ?? null,
        progress.revision,
        progress.basis,
        progress.label ?? null,
        pageId,
      );
  }

  /** The revision a page is reviewed through after a token-backed move: what its read claimed, if it listed any. */
  private revisionAfterMove(row: PageRow, claimed: number | undefined): number {
    const reviewed = row.reviewed_through_revision;
    return claimed === undefined ? reviewed : Math.max(reviewed, Math.min(claimed, currentDataRevision(this.db)));
  }

  /** For a write that moves the cursor on the Agent's or the user's word alone. */
  private revisionWithoutToken(row: PageRow): number {
    const readRevision = currentDataRevision(this.db);
    if (this.hasPendingLate(row, readRevision)) return row.reviewed_through_revision;
    return Math.max(row.reviewed_through_revision, readRevision);
  }

  /** Whether any passed Session still waits to be listed: an arrival, or a returned one. */
  private hasPendingLate(row: PageRow, readRevision: number): boolean {
    const sections = publicSections(row);
    const now = readPageBasis(this.db, row.project_id, sections);
    const late = this.lateSessions(row, this.reviewedPoint(row), readRevision, now);
    return late.returned.length > 0 || late.rows.length > 0 || late.cut;
  }

  /** `w` of a write: what its read claimed, never past the data revision; without a claim, everything here now. */
  private knownByWrite(claimed: number | undefined): number {
    const revision = currentDataRevision(this.db);
    return claimed === undefined ? revision : Math.min(claimed, revision);
  }

  private checkedCursor(projectId: string, throughSessionId: string): CompletedSessionCursor | InvalidCursorResult {
    const cursor = this.db
      .prepare(
        `SELECT id, completed_at FROM sessions WHERE id = ? AND project_id = ? AND voided_at IS NULL AND ${NOT_IN_PROGRESS}`,
      )
      .get(throughSessionId, projectId) as { id: string; completed_at: string } | undefined;
    if (!cursor) {
      return {
        outcome: "invalid_cursor",
        code: "not_a_finished_session",
        reason: "throughSessionId must identify a non-voided, finished Session in this project.",
      };
    }
    return { id: cursor.id, completedAt: cursor.completed_at };
  }

  private limitSourceIds<T extends { sections?: KnowledgePageSection[]; upsertSections?: KnowledgePageSection[] }>(
    input: T,
  ): { input: T; dropped: DroppedSourceSessionIds } {
    const oversized = [...(input.sections ?? []), ...(input.upsertSections ?? [])].flatMap((section) => [
      ...new Set(section.sourceSessionIds.length > KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT ? section.sourceSessionIds : []),
    ]);
    if (oversized.length === 0) return { input, dropped: [] };
    const compareAge = this.sourceRanking(oversized);
    const dropped: DroppedSourceSessionIds = [];
    const limit = (sections: KnowledgePageSection[] | undefined) =>
      sections?.map((section) => {
        const unique = [...new Set(section.sourceSessionIds)];
        if (unique.length <= KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT) return section;
        const newest = new Set(
          [...unique].sort((left, right) => compareAge(right, left)).slice(0, KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT),
        );
        dropped.push({ heading: section.heading, sessionIds: unique.filter((id) => !newest.has(id)) });
        return { ...section, sourceSessionIds: unique.filter((id) => newest.has(id)) };
      });
    const sections = limit(input.sections);
    const upsertSections = limit(input.upsertSections);
    return {
      input: { ...input, ...(sections ? { sections } : {}), ...(upsertSections ? { upsertSections } : {}) },
      dropped,
    };
  }

  private sourceRanking(ids: readonly string[], savedAt?: string): (left: string, right: string) => number {
    const completedAt = new Map(
      (
        this.db
          .prepare(
            `SELECT id, completed_at, created_at, NOT (${NOT_IN_PROGRESS}) AS in_progress FROM sessions
             WHERE id IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(ids)) as Array<{
          id: string;
          completed_at: string;
          created_at: string;
          in_progress: number;
        }>
      ).map((session) => {
        const finishedAfterSave =
          savedAt !== undefined && session.created_at <= savedAt && session.completed_at > savedAt;
        return [session.id, session.in_progress || finishedAfterSave ? "" : session.completed_at];
      }),
    );
    return (left, right) =>
      (completedAt.get(left) ?? "").localeCompare(completedAt.get(right) ?? "") || left.localeCompare(right);
  }

  private reconcileSourceIds<T extends { sections?: KnowledgePageSection[]; upsertSections?: KnowledgePageSection[] }>(
    input: T,
    stored: readonly KnowledgePageSection[],
    savedAt: string,
  ): { input: T; dropped: DroppedSourceSessionIds } {
    const keptByHeading = new Map<string, readonly string[]>();
    for (const section of stored) {
      if (!keptByHeading.has(knowledgePageHeadingKey(section.heading))) {
        keptByHeading.set(knowledgePageHeadingKey(section.heading), section.sourceSessionIds);
      }
    }
    const all = [...(input.sections ?? []), ...(input.upsertSections ?? [])].flatMap(
      (section) => section.sourceSessionIds,
    );
    const compareAge = this.sourceRanking([...new Set(all)], savedAt);
    const dropped: DroppedSourceSessionIds = [];
    const reconcile = (sections: KnowledgePageSection[] | undefined) =>
      sections?.map((section) => {
        const unique = [...new Set(section.sourceSessionIds)];
        if (unique.length <= KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT) return section;
        const kept = new Set(keptByHeading.get(knowledgePageHeadingKey(section.heading)));
        const extras = unique.filter((id) => !kept.has(id));
        const oldestKept = [...kept].sort(compareAge)[0];
        const unchanged =
          kept.size === KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT &&
          [...kept].every((id) => unique.includes(id)) &&
          extras.every((id) => compareAge(id, oldestKept!) < 0);
        if (!unchanged) return { ...section, sourceSessionIds: unique };
        dropped.push({ heading: section.heading, sessionIds: extras });
        return { ...section, sourceSessionIds: unique.filter((id) => kept.has(id)) };
      });
    const sections = reconcile(input.sections);
    const upsertSections = reconcile(input.upsertSections);
    return {
      input: { ...input, ...(sections ? { sections } : {}), ...(upsertSections ? { upsertSections } : {}) },
      dropped,
    };
  }

  /**
   * The retry reads nothing new, so its token keeps the read time, the last Session and the question of the token it
   * replaces: reissuing must not clear a condition the old token fails.
   */
  private retryMaterial(current: PageRow, stale: ReviewTokenContent): KnowledgePageRetryMaterial {
    const givenId = stale.given?.id && this.sessionIdOf(current.project_id, stale.given.completedAt, stale.given.id);
    const read = {
      through: this.reviewedPoint(current),
      ...(givenId ? { given: { completedAt: stale.given!.completedAt, id: givenId } } : {}),
      revision: current.reviewed_through_revision,
      readAt: stale.readAt,
      readRevision: stale.readRevision,
      // The conflict passed nothing, so the retry is held to what the old token was held to.
      ...heldConditions(stale.basis, stale.unreturned && this.resolvedUnreturned(current.project_id, stale.unreturned)),
    };
    const earlier = stale.version < current.version ? this.sectionsAtVersion(current.id, stale.version) : undefined;
    const now = parseStoredSections(current.sections_json).map(publicSection);
    const changedHeadings = earlier && changedSectionHeadings(earlier, now);
    // The retry shows nothing new: what the read did not show and what was changed since are unshown. Without the
    // version it read, every section is.
    const unshown = new Set(
      (earlier
        ? [...maskedHeadings(earlier, stale.hidden), ...changedHeadings!]
        : now.map(({ heading }) => heading)
      ).map(knowledgePageHeadingKey),
    );
    const reviewToken = this.issueReviewToken(
      current,
      { ...read, hidden: this.flaggedMask(current, unshown) },
      this.currentVersionId(current),
      stale.questionDigest,
    );
    return { reviewToken, ...(changedHeadings ? { changedHeadings } : {}) };
  }

  /** The sections of a stored version of the page, or undefined when that version is not here. */
  private sectionsAtVersion(pageId: string, version: number): KnowledgePageSection[] | undefined {
    const json =
      version === 0
        ? "[]"
        : (
            this.db
              .prepare("SELECT sections_json FROM knowledge_page_versions WHERE page_id = ? AND version = ?")
              .get(pageId, version) as { sections_json: string } | undefined
          )?.sections_json;
    return json === undefined ? undefined : parseJson<KnowledgePageSection[]>(json, []);
  }

  private insertVersion(
    page: PageRow,
    version: number,
    title: string,
    sectionsJson: string,
    author: KnowledgePageAuthor,
    idempotencyKey: string | undefined,
    createdAt: string,
    firstReadStart: CoveragePoint | undefined,
  ): void {
    // Where the first read started belongs to the page: the first version records it and each later one copies it.
    const previous =
      page.version === 0
        ? undefined
        : (this.db
            .prepare(
              `SELECT read_from_completed_at, read_from_session_id FROM knowledge_page_versions
               WHERE page_id = ? ORDER BY version DESC LIMIT 1`,
            )
            .get(page.id) as
            { read_from_completed_at: string | null; read_from_session_id: string | null } | undefined);
    const start = page.version === 0 ? firstReadStart : undefined;
    this.db
      .prepare(
        `INSERT INTO knowledge_page_versions
           (id, page_id, project_id, version, title, question, sections_json, author, idempotency_key, created_at,
            read_from_completed_at, read_from_session_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        page.id,
        page.project_id,
        version,
        title,
        page.question,
        sectionsJson,
        author,
        idempotencyKey ?? null,
        createdAt,
        previous ? previous.read_from_completed_at : (start?.completedAt ?? null),
        previous ? previous.read_from_session_id : (start?.id ?? null),
      );
  }

  private reviewedPoint(row: PageRow): CoveragePoint {
    return sessionCoverage(row) ?? { completedAt: "" };
  }

  private writeVersion(
    row: PageRow,
    title: string,
    sections: readonly KnowledgePageSection[],
    author: KnowledgePageAuthor,
    options: { idempotencyKey?: string; baseVersion?: number; token?: undefined; keepReviewedPoint?: undefined },
  ): WrittenVersion<KnowledgePageVersionConflictResult>;
  private writeVersion(
    row: PageRow,
    title: string,
    sections: readonly KnowledgePageSection[],
    author: KnowledgePageAuthor,
    options: VersionWriteOptions,
  ): WrittenVersion<KnowledgePageVersionConflictResult | ReviewTokenRefusal>;
  private writeVersion(
    row: PageRow,
    title: string,
    sections: readonly KnowledgePageSection[],
    author: KnowledgePageAuthor,
    options: VersionWriteOptions,
  ): WrittenVersion<KnowledgePageVersionConflictResult | ReviewTokenRefusal> {
    const redactedTitle = redactText(title);
    const redactedSections = storedSections(sections);
    const now = nowIso();
    let readStart: CoveragePoint | undefined;
    let held: NotAdvanced | undefined;
    const refusal = runImmediateTransaction(
      this.db,
      (): KnowledgePageVersionConflictResult | ReviewTokenRefusal | undefined => {
        const current = this.findPageById(row.id)!;
        if (options.baseVersion !== undefined && current.version !== options.baseVersion) {
          return versionConflict(
            options.baseVersion,
            current.version,
            options.token ? this.retryMaterial(current, options.token) : undefined,
          );
        }
        const read = options.token && this.checkReviewToken(current, options.token);
        if (read && "refusal" in read) return read.refusal;
        readStart = read?.readStart;
        const version = current.version + 1;
        const sectionsJson = JSON.stringify(redactedSections.value);
        this.insertVersion(
          current,
          version,
          redactedTitle.value,
          sectionsJson,
          author,
          options.idempotencyKey,
          now,
          read?.readStart,
        );
        // sourced_through is the save time; a Web edit is the user's own check, so its sections keep that default.
        // An Agent write sets each section's baseline from its read (`readBaseline`); with no read behind it, C′ = C
        // or unknown (`carriedSections`).
        const revision = currentDataRevision(this.db);
        const whole = (baseline: string, k: number) => ({
          baselines: sections.map(() => baseline),
          marks: sections.map((): SectionMark => ({ k, stale: [] })),
        });
        const fromRead = (claimed: CheckedReviewToken) => {
          const stored = parseStoredSections(current.sections_json);
          const unread = this.unreadSources(current, maskedHeadings(stored, claimed.hidden));
          const stale = readStale(stored, redactedSections.value, unread);
          const { baselines, marks } = whole(
            readBaseline(claimed.readAt, now),
            Math.min(claimed.readRevision, revision),
          );
          return { baselines, marks: marks.map(({ k }, index): SectionMark => ({ k, stale: stale[index]! })) };
        };
        const { baselines, marks } =
          author === "web"
            ? whole(now, revision)
            : read
              ? fromRead(read)
              : carriedSections(current, redactedSections.value, revision);
        this.db
          .prepare(
            `UPDATE knowledge_pages
           SET title = ?, sections_json = ?, version = ?, sourced_through = ?, update_requested_at = NULL,
               last_author = ?, updated_at = ?, checked_through_session_id = NULL, source_marks_json = ?
           WHERE id = ?`,
          )
          .run(
            redactedTitle.value,
            serializeStoredSections(redactedSections.value, baselines, now),
            version,
            now,
            author,
            now,
            JSON.stringify(marks),
            row.id,
          );
        const saved = redactedSections.value;
        if (current.version === 0) {
          this.startProgress(current, {
            position:
              author === "web"
                ? { completedAt: now }
                : read
                  ? this.firstPosition(current.project_id, read.readStart, read.through)
                  : { completedAt: "" },
            revision: read
              ? this.revisionAfterMove(current, read.revision)
              : options.keepReviewedPoint
                ? current.reviewed_through_revision
                : this.revisionWithoutToken(current),
            known: this.knownByWrite(read?.revision),
            sections: saved,
          });
        } else if (read) {
          held = heldBy(this.advance(current, read, { move: true, through: read.through, sections: saved }));
        } else if (!options.keepReviewedPoint) {
          this.moveByWebEdit(current, now, saved);
        }
        return undefined;
      },
    );
    if (refusal) return { refusal };
    return {
      redactions: combineRedactionSummaries(redactedTitle.redactions, redactedSections.redactions),
      ...(readStart ? { readStart } : {}),
      ...(held ? { held } : {}),
    };
  }

  /**
   * A Web edit is the user's own check: the position moves to the save time. What the page cited before the edit was
   * judged with it, unless it changed since (`e > w`). While another Session returns, the revision and the stored basis
   * stay; the revision also stays while another arrival waits. A source the edit drops that changed since stays among
   * the basis's cited ones, as after a token-backed write, so it returns if it still matters. It never raises `w`.
   */
  private moveByWebEdit(before: PageRow, now: string, saved: readonly KnowledgePageSection[]): void {
    const next = readPageBasis(this.db, before.project_id, saved);
    const readRevision = currentDataRevision(this.db);
    const stored = parseBasis(before.review_basis_json);
    const w = knownRevision(before.reviewed_through_revision, stored);
    const judged = new Set(citedSessionIds(publicSections(before)));
    const changed = idsOf(readChangedCitations(this.db, before.project_id, [...judged], w));
    for (const id of changed) judged.delete(id);
    const other = (session: { id: string }) => !judged.has(session.id);
    const returns = this.returnedSessions(before, next.basis).some(other);
    const late = this.arrivedSessions(before, this.reviewedPoint(before), readRevision, next);
    const waits = returns || late.cut || late.rows.some(other);
    const base = returns && stored ? stored : next.basis;
    this.writeProgress(before.id, {
      position: { completedAt: now },
      revision: waits ? before.reviewed_through_revision : Math.max(before.reviewed_through_revision, readRevision),
      basis: serializeBasis({ ...base, cited: [...new Set([...base.cited, ...changed])].sort(), h: stored?.h, w }),
    });
  }

  private seenSessions(
    row: PageRow,
    token: string | undefined,
    stubbing: boolean,
  ): { ids: ReadonlySet<string>; warning?: string } {
    const none = new Set<string>();
    if (token === undefined) return { ids: none };
    const content = decodeReviewToken(token);
    const pages = this.db.prepare("SELECT id FROM knowledge_pages WHERE project_id = ?");
    const known = (pages.all(row.project_id) as Array<{ id: string }>).some(
      (page) => tokenRef(page.id) === content?.pageRef,
    );
    if (!content || !known) {
      return { ids: none, warning: SESSIONS_SEEN_IN_INVALID_WARNING };
    }
    if (!stubbing) return { ids: none };
    const { window } = content;
    if (!window) return { ids: none, warning: SESSIONS_SEEN_IN_WITHOUT_WINDOW_WARNING };
    const rows = this.windowRows(row.project_id, window.fromId, window.count);
    const seen = rows.filter((_, index) => (BigInt(`0x${window.mask}`) >> BigInt(index)) & 1n);
    if (rows[0]?.id !== window.fromId || rows.length !== window.count || previewsDigest(seen) !== window.digest) {
      return { ids: none, warning: SESSIONS_SEEN_IN_STALE_WARNING };
    }
    return { ids: new Set(seen.map((session) => session.id)) };
  }

  private windowRows(projectId: string, fromId: string, limit: number): ContextSessionRow[] {
    const from = this.db
      .prepare("SELECT completed_at FROM sessions WHERE id = ? AND project_id = ?")
      .get(fromId, projectId) as { completed_at: string } | undefined;
    if (!from) return [];
    return this.db
      .prepare(
        `SELECT id, title, completed_at, work_summary_json FROM ${LIVE_SESSIONS_OF_PROJECT}
         WHERE ${READABLE_SESSIONS} AND completed_at >= ? AND (completed_at > ? OR id >= ?)
         ORDER BY completed_at ASC, id ASC
         LIMIT ?`,
      )
      .all(projectId, from.completed_at, from.completed_at, fromId, limit) as ContextSessionRow[];
  }

  /** `shown` is the Sessions whose previews the read returned, oldest first. */
  private shownWindow(projectId: string, shown: readonly ContextSessionRow[]): ShownWindow | undefined {
    const first = shown[0];
    const last = shown.at(-1);
    if (!first || !last) return undefined;
    const rows = this.windowRows(projectId, first.id, CONTEXT_SESSION_LIMIT);
    const count = rows.findIndex((session) => session.id === last.id) + 1;
    if (count === 0 || rows[0]?.id !== first.id) return undefined;
    const shownIds = new Set(shown.map((session) => session.id));
    const flags = rows.slice(0, count).map((session) => shownIds.has(session.id));
    if (flags.filter(Boolean).length !== shownIds.size) return undefined;
    const mask = flags.reduce((bits, flag, index) => (flag ? bits | (1n << BigInt(index)) : bits), 0n);
    return {
      fromId: first.id,
      count,
      mask: mask.toString(16),
      digest: previewsDigest(rows.filter((_, index) => flags[index])),
    };
  }

  /**
   * The newest Sessions in the budget, oldest first in `shownRows`. They are a contiguous suffix of the Sessions after
   * the page's position c₀, so the longest delivered prefix c₁…c_j is all of them or none: the position moves to the
   * newest one shown only when c₁ (one seek) was shown. An empty page has no c₀; its start is just before the oldest
   * Session shown. The late list, in receipt order, claims a revision only through its leading listed rows.
   */
  private contextSessions(row: PageRow, sections: readonly KnowledgePageSection[], read: ContextRead): ContextSessions {
    const rows = this.db
      .prepare(
        `SELECT id, title, completed_at, work_summary_json FROM ${LIVE_SESSIONS_OF_PROJECT}
         WHERE ${READABLE_SESSIONS}
         ORDER BY completed_at DESC, id DESC
         LIMIT ?`,
      )
      .all(row.project_id, CONTEXT_SESSION_LIMIT + 1) as ContextSessionRow[];
    const budgeted = this.budgetSessions(
      rows.slice(0, CONTEXT_SESSION_LIMIT).map((session) => ({ row: session })),
      rows.length > CONTEXT_SESSION_LIMIT,
    );
    const shown = budgeted.shown.map(({ row: session }) => session);
    const newest = shown[0];
    const position = row.version === 0 ? undefined : this.reviewedPoint(row);
    const first =
      position &&
      (this.db
        .prepare(FIRST_SESSION_AFTER_SQL)
        .get(row.project_id, position.completedAt, position.completedAt, position.id ?? null) as
        { id: string; completed_at: string } | undefined);
    const shownIds = new Set(shown.map((session) => session.id));
    const delivered = !first || shownIds.has(first.id);
    const late = this.lateOfRead(row, read);
    const listable = [...late.returned, ...late.rows];
    const unlisted = listable.findIndex((session) => !shownIds.has(session.id));
    const newestKey = newest && { completedAt: newest.completed_at, id: newest.id };
    const oldest = shown.at(-1);
    const earlierLeftOut = rows.length > shown.length;
    // A page never written records where its first read started; a read that showed nothing of something has no start.
    const readStart =
      row.version > 0 || (!oldest && earlierLeftOut)
        ? undefined
        : earlierLeftOut
          ? { completedAt: oldest!.completed_at, id: oldest!.id }
          : { completedAt: "" };
    return {
      sessions: budgeted.sessions,
      truncated: budgeted.truncated,
      through: delivered && newestKey ? newestKey : (position ?? { completedAt: "" }),
      ...(readStart ? { readStart } : {}),
      ...readClaim(row.reviewed_through_revision, late, unlisted === -1 ? listable.length : unlisted),
      shownRows: [...shown].reverse(),
    };
  }

  private budgetSessions(
    entries: readonly ContextSessionEntry[],
    alreadyTruncated: boolean,
    seen: ReadonlySet<string> = new Set(),
  ): BudgetedSessions {
    let truncated = alreadyTruncated;
    let stubbed = false;
    let budget = CONTEXT_CHAR_BUDGET;
    const sessions: ContextSessionItem[] = [];
    const shown: ContextSessionEntry[] = [];
    for (const entry of entries) {
      const { row, reasons } = entry;
      const session = previewOrStub(row, reasons, seen);
      const isStub = "previewSeen" in session;
      const size = JSON.stringify(session).length;
      if (size > budget) {
        truncated = true;
        break;
      }
      budget -= size;
      sessions.push(session);
      shown.push(entry);
      stubbed ||= isStub;
    }
    return { sessions, shown, stubbed, truncated };
  }

  private reviewSessions(
    { after, newRows, changedRows, late, reviewedRevision }: ReviewSources,
    seen?: ReadonlySet<string>,
  ): ContextSessions {
    const listable = [...late.returned, ...late.rows];
    const shownLate = listable.slice(0, CONTEXT_SESSION_LIMIT);
    const shownNew = newRows.slice(0, CONTEXT_SESSION_LIMIT);
    const shownIds = new Set([...shownLate, ...shownNew].map((session) => session.id));
    const changedIds = new Set(changedRows.map((session) => session.id));
    const budgeted = this.budgetSessions(
      [
        ...changedRows
          .filter((session) => !shownIds.has(session.id))
          .map((session): ContextSessionEntry => ({ row: session, reasons: ["source_changed"] })),
        ...shownLate.map((session): ContextSessionEntry => ({
          row: session,
          reasons: changedIds.has(session.id) ? ["late", "source_changed"] : ["late"],
        })),
        ...shownNew.map((session): ContextSessionEntry => ({
          row: session,
          reasons: changedIds.has(session.id) ? ["new", "source_changed"] : ["new"],
        })),
      ],
      newRows.length > CONTEXT_SESSION_LIMIT || listable.length > CONTEXT_SESSION_LIMIT || late.cut,
      seen,
    );
    // New Sessions come last, oldest first, and the budget keeps a prefix, so the last one shown is the coverage.
    const budgetedNew = budgeted.shown.filter(({ reasons }) => reasons?.includes("new")).map(({ row }) => row);
    const last = budgetedNew.at(-1);
    const accountedLate = budgeted.shown.filter(({ reasons }) => reasons?.includes("late")).length;
    return {
      sessions: budgeted.sessions,
      truncated: budgeted.truncated,
      through: last ? { completedAt: last.completed_at, id: last.id } : after,
      ...readClaim(reviewedRevision, late, accountedLate),
      shownRows: budgeted.stubbed ? [] : budgetedNew,
    };
  }

  private plainContext(
    row: PageRow,
    page: KnowledgePageRecord,
    sessionsSeenIn: string | undefined,
    limits: ReturnType<typeof knowledgePageLimits>,
    hint: { emptyPageHint?: string },
    read: ContextRead,
  ): KnowledgePageContext {
    if (row.version === 0 || row.update_requested_at) {
      const sessions = this.contextSessions(row, page.sections, read);
      const seen = this.seenSessions(row, sessionsSeenIn, false);
      return {
        ...this.notListed(row, sessions, read),
        ...this.sessionContext(
          row,
          { ...page, ...read.origin },
          "full",
          sessions,
          read,
          this.shownWindow(row.project_id, sessions.shownRows),
        ),
        ...(seen.warning ? { warnings: [seen.warning] } : {}),
        ...nearLimitFields(limits),
        ...hint,
      };
    }
    const sources = this.reviewSources(row, page, read);
    const seen = this.seenSessions(row, sessionsSeenIn, true);
    const sessions = this.reviewSessions(sources, seen.ids);
    return {
      ...this.notListed(row, sessions, read),
      ...this.sessionContext(
        row,
        { ...page, ...read.origin },
        "review",
        sessions,
        read,
        this.shownWindow(row.project_id, sessions.shownRows),
      ),
      ...(seen.warning ? { warnings: [seen.warning] } : {}),
      ...nearLimitFields(limits),
      ...hint,
    };
  }

  private sessionContext(
    row: PageRow,
    page: KnowledgePageRecord,
    mode: KnowledgePageContext["mode"],
    sessions: ContextSessions,
    point: ReadPoint,
    window?: ShownWindow,
  ): KnowledgePageContext {
    const { through, given, readStart, revision, unreturned } = sessions;
    const read = {
      through,
      given,
      readStart,
      revision,
      unreturned,
      readAt: point.at,
      readRevision: point.revision,
      basis: point.basis,
      window,
    };
    return pageContext(page, mode, sessions, this.issueReviewToken(row, read, point.versionId));
  }

  /** The one place a review token is made. */
  private issueReviewToken(
    row: PageRow,
    read: ReviewTokenRead,
    versionId: string,
    digest = questionDigest(row),
  ): string {
    return encodeReviewToken({
      ...read,
      pageRef: tokenRef(row.id),
      version: row.version,
      versionRef: tokenRef(versionId),
      questionDigest: digest,
      basis: read.basis ?? this.currentBasisDigest(row, readPageBasis(this.db, row.project_id, publicSections(row))),
    });
  }

  private currentVersionId(row: PageRow): string {
    return this.currentVersion(row).versionId;
  }

  /** The current version's id and its record of where the page's first read started; a page never written has none. */
  private currentVersion(row: PageRow): Pick<ContextRead, "versionId" | "origin"> {
    const current = this.db
      .prepare(
        `SELECT id, read_from_completed_at, read_from_session_id FROM knowledge_page_versions
         WHERE page_id = ? ORDER BY version DESC LIMIT 1`,
      )
      .get(row.id) as
      { id: string; read_from_completed_at: string | null; read_from_session_id: string | null } | undefined;
    if (!current) return { versionId: "", origin: {} };
    const { id: versionId, read_from_completed_at: completedAt, read_from_session_id: sessionId } = current;
    if (completedAt === null) return { versionId, origin: { readFrom: "unknown" } };
    return { versionId, origin: { readFrom: sessionId === null ? "start" : { completedAt, sessionId } } };
  }

  /**
   * The id behind a token's `ref`. A short id is its own ref; a digest is matched against the project's Sessions that
   * completed at the key's time.
   */
  private sessionIdOf(projectId: string, completedAt: string, ref: string): string | undefined {
    if (!ref.startsWith("~")) return ref;
    const rows = this.db
      .prepare("SELECT id FROM sessions WHERE project_id = ? AND completed_at = ?")
      .all(projectId, completedAt) as Array<{ id: string }>;
    return rows.find((session) => tokenRef(session.id) === ref)?.id;
  }

  /**
   * Whether a token still speaks for this page: the content and the question it read, and a position a read of this
   * page can have given. A replay skips the content, which its own save changed. Call it in the write transaction.
   */
  private checkReviewToken(
    row: PageRow,
    token: ReviewTokenContent,
    { replay = false } = {},
  ): CheckedReviewToken | { refusal: ReviewTokenRefusal } {
    if (!replay && token.versionRef !== tokenRef(this.currentVersionId(row)))
      return { refusal: CONTENT_CHANGED_RESULT };
    if (token.questionDigest !== questionDigest(row)) return { refusal: QUESTION_CHANGED_RESULT };
    const through =
      this.readPoint(row, token.through) ??
      // The page moved off a Session deleted since: nothing moves for a stale token, so its position claims nothing.
      // A page never written has moved off nothing.
      (row.version > 0 && this.isStale(row, token, readPageBasis(this.db, row.project_id, publicSections(row)))
        ? this.reviewedPoint(row)
        : undefined);
    if (!through) return { refusal: UNREAD_REVIEW_POINT_RESULT };
    const givenId = token.given?.id && this.sessionIdOf(row.project_id, token.given.completedAt, token.given.id);
    return {
      through,
      ...(givenId ? { given: { completedAt: token.given!.completedAt, id: givenId } } : {}),
      ...this.resolvedReadStart(row.project_id, token.readStart),
      basis: token.basis,
      ...(token.unreturned ? { unreturned: this.resolvedUnreturned(row.project_id, token.unreturned) } : {}),
      ...(token.revision !== undefined ? { revision: token.revision } : {}),
      readAt: token.readAt,
      readRevision: token.readRevision,
      ...(token.hidden ? { hidden: token.hidden } : {}),
    };
  }

  /** A digested id that names no Session any more stands for none, so nothing is taken as listed. */
  private resolvedUnreturned(projectId: string, last: CoveragePoint): CoveragePoint {
    const id = last.id ? this.sessionIdOf(projectId, last.completedAt, last.id) : undefined;
    return id ? { completedAt: last.completedAt, id } : { completedAt: "", id: "" };
  }

  /** Nothing when the token has none, or its digested id names no Session any more. */
  private resolvedReadStart(projectId: string, start: CoveragePoint | undefined): { readStart?: CoveragePoint } {
    if (start?.id === undefined) return start ? { readStart: start } : {};
    const id = this.sessionIdOf(projectId, start.completedAt, start.id);
    return id ? { readStart: { completedAt: start.completedAt, id } } : {};
  }

  /** The readable Sessions before `start`, or all of them when a read showed none of them and so has no start. */
  private unreadHistory(projectId: string, start: CoveragePoint | undefined): number {
    if (start && start.id === undefined) return 0;
    const before = start ? "AND completed_at <= ? AND (completed_at < ? OR id < ?)" : "";
    const bounds = start ? [start.completedAt, start.completedAt, start.id!] : [];
    const { count } = this.db
      .prepare(`SELECT COUNT(*) AS count FROM ${LIVE_SESSIONS_OF_PROJECT} WHERE ${READABLE_SESSIONS} ${before}`)
      .get(projectId, ...bounds) as { count: number };
    return count;
  }

  private notListed(
    row: PageRow,
    sessions: Pick<ContextSessions, "readStart" | "shownRows">,
    read: ContextRead,
  ): { notListed?: KnowledgePageNotListed } {
    const counts: Omit<KnowledgePageNotListed, "notes"> = {};
    const notes: string[] = [];
    if (row.version > 0) {
      const { count, evidence } = this.unrelatedArrivals(row, read.revision, read.now);
      if (count > 0 && evidence === "partial") {
        counts.partialEvidence = count;
        notes.push(
          `${count} Sessions share no file or link with the cited sources that have changed files, but some cited sources have no file list, so whether they relate is not established. They are not listed in this read. Find them with work_search if this page needs them.`,
        );
      } else if (count > 0) {
        counts.confirmedUnrelated = count;
        notes.push(
          `${count} Sessions share no file and no link with any cited source, and every section cites a source with changed files. They are not listed in this read.`,
        );
      }
    } else {
      const unreadHistory = this.unreadHistory(row.project_id, sessions.readStart);
      if (unreadHistory > 0) {
        counts.unreadHistory = unreadHistory;
        notes.push(
          `This page has never been written. This read shows the newest ${sessions.shownRows.length} Sessions; ${unreadHistory} older ones are not shown. They stay unread history after you save: not read, and not counted as new data.`,
        );
      }
    }
    return notes.length > 0 ? { notListed: { ...counts, notes } } : {};
  }

  /** The receipt of a first version says once what its read left out. */
  private firstVersionUnread(row: PageRow, start: CoveragePoint | undefined): number {
    return row.version === 0 && start ? this.unreadHistory(row.project_id, start) : 0;
  }

  /** `point` with its id resolved, when it is one a read of this page can have given. */
  private readPoint(row: PageRow, point: CoveragePoint): CoveragePoint | undefined {
    const saved = this.reviewedPoint(row);
    if (point.id === undefined) return notAfter(point, saved) ? point : undefined;
    const { completedAt } = point;
    if (saved.id !== undefined && saved.completedAt === completedAt && tokenRef(saved.id) === point.id) return saved;
    const id = this.sessionIdOf(row.project_id, completedAt, point.id);
    const found =
      id !== undefined &&
      this.db
        .prepare(
          `SELECT 1 FROM sessions
           WHERE id = ? AND project_id = ? AND completed_at = ? AND voided_at IS NULL AND ${NOT_IN_PROGRESS}`,
        )
        .get(id, row.project_id, completedAt) !== undefined;
    return found ? { completedAt, id } : undefined;
  }

  private reviewOnlyContext(
    row: PageRow,
    page: KnowledgePageRecord,
    size: KnowledgePageSize,
    seen: ReadonlySet<string>,
    read: ContextRead,
  ): KnowledgePageReviewContext | { fallback: KnowledgePageReviewFallback } {
    if (row.version === 0 || row.update_requested_at) return { fallback: "full_rewrite" };
    const sources = this.reviewSources(row, page, read);
    const { after, newRows, changedRows, late, reviewedRevision } = sources;
    const base: Pick<
      KnowledgePageReviewContext,
      "outcome" | "reviewOnly" | "page" | "size" | "omittedSessionFields" | "sessionReadWith" | "readFullWith"
    > = {
      outcome: "knowledge_page_context",
      reviewOnly: true,
      page: pageSummary(page),
      size,
      omittedSessionFields: ["summary", "workSummary.scope", "workSummary.verification"],
      sessionReadWith: "work_get_session",
      readFullWith: "work_get_knowledge_page_context without reviewOnly (the whole page and every new Session)",
    };
    const layout = page.sections.map((section) => ({ heading: section.heading, chars: section.content.length }));
    // Two sections may share a heading, so a section's own changed sources are those of its heading that it cites.
    const changedSourcesOf = (section: KnowledgePageSection) => {
      const named = new Map(
        (page.reviewSections ?? [])
          .filter(({ heading }) => heading === section.heading)
          .flatMap(({ sources }) => sources.map((source) => [source.sourceSessionId, source] as const)),
      );
      return [...new Set(section.sourceSessionIds)].flatMap((id) => named.get(id) ?? []);
    };
    const listable = [...late.returned, ...late.rows];
    const consideredLate = listable.slice(0, CONTEXT_SESSION_LIMIT);
    const consideredNew = newRows.slice(0, CONTEXT_SESSION_LIMIT);
    const considered = [...consideredLate, ...consideredNew];
    const consideredIds = new Set(considered.map((session) => session.id));
    const lateIds = new Set(consideredLate.map((session) => session.id));
    const changedIds = new Set(changedRows.map((session) => session.id));
    const mapped = this.newSessionSections(row.project_id, page.sections, considered);

    let truncated = false;
    let budget = CONTEXT_CHAR_BUDGET;
    let unmappedBudget = UNMAPPED_SESSION_CHAR_BUDGET;
    const sessions: ContextSessionItem[] = [];
    const shownNewRows: ContextSessionRow[] = [];
    let stubbed = false;
    const unmappedSessions: KnowledgePageReviewContext["unmappedSessions"] = [];
    for (const session of changedRows) {
      if (consideredIds.has(session.id)) continue;
      const preview = sessionPreview(session, ["source_changed"]);
      const size = JSON.stringify(preview).length;
      if (size > budget) {
        truncated = true;
        break;
      }
      budget -= size;
      sessions.push(preview);
    }
    const accounted: ContextSessionRow[] = [];
    if (!truncated) {
      for (const session of considered) {
        if (mapped.has(session.id) || changedIds.has(session.id)) {
          const kind = lateIds.has(session.id) ? "late" : "new";
          const preview = previewOrStub(session, changedIds.has(session.id) ? [kind, "source_changed"] : [kind], seen);
          const size = JSON.stringify(preview).length;
          if (size > budget) break;
          budget -= size;
          sessions.push(preview);
          if ("previewSeen" in preview) stubbed = true;
          else if (kind === "new") shownNewRows.push(session);
        } else {
          const listed = { id: session.id, title: session.title, completedAt: session.completed_at };
          const size = JSON.stringify(listed).length;
          if (size > unmappedBudget) break;
          unmappedBudget -= size;
          unmappedSessions.push(listed);
        }
        accounted.push(session);
      }
      truncated = accounted.length < listable.length + newRows.length || late.cut;
    }

    const newBySection = new Map<number, SectionSessions>();
    for (const session of accounted) {
      for (const [index, reasons] of mapped.get(session.id) ?? []) {
        const entry = newBySection.get(index) ?? { newIds: [], lateIds: [], reasons: new Set() };
        (lateIds.has(session.id) ? entry.lateIds : entry.newIds).push(session.id);
        for (const reason of reasons) entry.reasons.add(reason);
        newBySection.set(index, entry);
      }
    }
    const sections: KnowledgePageReviewContext["sections"] = [];
    const otherSections: KnowledgePageReviewContext["otherSections"] = [];
    page.sections.forEach((section, index) => {
      const changed = changedSourcesOf(section);
      const mappedNew = newBySection.get(index);
      if (changed.length === 0 && !mappedNew) {
        otherSections.push(layout[index]!);
        return;
      }
      const reasons = new Set<KnowledgePageSectionReviewReason>(changed.flatMap((source) => source.reasons));
      for (const reason of mappedNew?.reasons ?? []) reasons.add(reason);
      sections.push({
        heading: section.heading,
        content: section.content,
        sourceSessionIds: section.sourceSessionIds,
        reasons: [...reasons],
        ...(changed.length > 0
          ? {
              changedSources: changed.map((source) => ({
                sourceSessionId: source.sourceSessionId,
                reasons: source.reasons,
              })),
            }
          : {}),
        ...(mappedNew && mappedNew.newIds.length > 0 ? { newSessionIds: mappedNew.newIds } : {}),
        ...(mappedNew && mappedNew.lateIds.length > 0 ? { lateSessionIds: mappedNew.lateIds } : {}),
      });
    });
    const lastAccounted = accounted.filter((session) => !lateIds.has(session.id)).at(-1);
    const given = lastAccounted && { completedAt: lastAccounted.completed_at, id: lastAccounted.id };
    const claim = readClaim(reviewedRevision, late, accounted.filter((session) => lateIds.has(session.id)).length);
    const result: KnowledgePageReviewContext = {
      ...base,
      ...this.notListed(row, { shownRows: [] }, read),
      reviewToken: this.issueReviewToken(
        row,
        { through: after, given, ...claim, readAt: read.at, readRevision: read.revision, basis: read.basis },
        read.versionId,
      ),
      review: sections.length > 0 ? "sections" : unmappedSessions.length > 0 ? "new_sessions" : "none",
      sections,
      otherSections,
      sessions,
      unmappedSessions,
      ...(lastAccounted ? { checkedThroughCandidate: lastAccounted.id } : {}),
      truncated,
    };
    const sectionChars = sections.reduce((total, section) => total + section.content.length, 0);
    const fullLength = (whole: KnowledgePageRecord) =>
      JSON.stringify(this.sessionContext(row, whole, "review", this.reviewSessions(sources, seen), read)).length;
    const useFullRead =
      sections.length > Math.max(1, page.sections.length / 2) ||
      sectionChars > REVIEW_SECTION_CONTENT_BUDGET ||
      JSON.stringify(result).length >= fullLength({ ...page, ...read.origin });
    if (!useFullRead) {
      const window = stubbed ? undefined : this.shownWindow(row.project_id, shownNewRows);
      if (!window) return result;
      return {
        ...result,
        reviewToken: this.issueReviewToken(
          row,
          {
            through: after,
            given,
            ...claim,
            readAt: read.at,
            readRevision: read.revision,
            basis: read.basis,
            window,
          },
          read.versionId,
        ),
      };
    }
    return { fallback: "use_full_read" };
  }

  private reviewSources(row: PageRow, page: KnowledgePageRecord, read: ContextRead): ReviewSources {
    const after = this.reviewedPoint(row);
    return {
      after,
      newRows: this.newSessionRows(row.project_id, after),
      changedRows: this.changedSourceRows(row.project_id, page),
      late: this.lateOfRead(row, read),
      reviewedRevision: row.reviewed_through_revision,
    };
  }

  private arrivalsOf(row: PageRow, after: CoveragePoint, readRevision: number, now: PageBasis) {
    const page = { projectId: row.project_id, reviewedRevision: row.reviewed_through_revision };
    return arrivalFilter(page, after, readRevision, now.basis);
  }

  private lateOfRead(row: PageRow, read: ContextRead): LateSessions {
    return (read.late ??= this.lateSessions(row, this.reviewedPoint(row), read.revision, read.now));
  }

  /** The Sessions before the position that a read lists: those that came back, then the arrivals. */
  private lateSessions(
    row: PageRow,
    after: CoveragePoint,
    readRevision: number,
    now: PageBasis,
    sessionsByProject?: Map<string, ProgressSession[]>,
    noArrivals?: (row: PageRow, after: CoveragePoint) => boolean,
  ): LateSessions {
    const returned = this.returnedSessions(row, now.basis, sessionsByProject).map((session) => session.id);
    return {
      returned: this.contextRows(row.project_id, returned),
      ...(noArrivals?.(row, after)
        ? { rows: [], coveredThrough: readRevision, cut: false }
        : this.arrivedSessions(row, after, readRevision, now)),
    };
  }

  /**
   * Whether `arrivedSessions` of a page of `rows` would find none, known without its read. With r the page's reviewed
   * revision, p the time of its position and R the data revision of this read, an arrival has r < e <= R and
   * completed_at <= p, so `min{completed_at : r < e <= R} > p` rules every one out. It answers only that way round:
   * voided, in-progress and cited Sessions count in the minimum, and then the page's own read decides. Cost per project:
   * one read of its Sessions after the smallest r, the minimum between every two neighbouring r and then the running
   * minimum from the newest (suffix minimum), so Σ(Sessions + pages) in place of Σ(pages × Sessions). A project with
   * one page to check is left to that page's read, which costs no more than this one.
   */
  private noArrivalsCheck(
    rows: readonly PageRow[],
    readRevision: number,
  ): (row: PageRow, after: CoveragePoint) => boolean {
    const reviewedByProject = new Map<string, number[]>();
    for (const row of rows) {
      if (row.version === 0 || readRevision <= row.reviewed_through_revision || !sessionCoverage(row)) continue;
      const reviewed = reviewedByProject.get(row.project_id);
      if (reviewed) reviewed.push(row.reviewed_through_revision);
      else reviewedByProject.set(row.project_id, [row.reviewed_through_revision]);
    }
    const checked = [...reviewedByProject].filter(([, reviewed]) => reviewed.length > 1);
    if (checked.length === 0) return () => false;
    const statement = this.db.prepare(
      `SELECT json_extract(span.value, '$[0]') AS reviewed, (
         SELECT MIN(s.completed_at) FROM ${throughIndex("idx_sessions_project_receipt", "s")}
         WHERE s.project_id = ? AND s.receipt_revision > json_extract(span.value, '$[0]')
           AND s.receipt_revision > 0 AND s.receipt_revision <= json_extract(span.value, '$[1]')
       ) AS earliest
       FROM json_each(?) span ORDER BY span.key`,
    );
    // Per project and reviewed revision r: min{completed_at : r < e <= R}, null when there is no such Session.
    const earliestAfter = new Map<string, Map<number, string | null>>();
    for (const [projectId, reviewed] of checked) {
      const newestFirst = [...new Set(reviewed)].sort((left, right) => right - left);
      const spans = newestFirst.map((revision, index) => [revision, newestFirst[index - 1] ?? readRevision]);
      const minimums = new Map<number, string | null>();
      let earliest: string | null = null;
      for (const span of statement.all(projectId, JSON.stringify(spans)) as Array<{
        reviewed: number;
        earliest: string | null;
      }>) {
        if (span.earliest !== null && (earliest === null || compareSqlText(span.earliest, earliest) < 0))
          earliest = span.earliest;
        minimums.set(span.reviewed, earliest);
      }
      earliestAfter.set(projectId, minimums);
    }
    return (row, after) => {
      const earliest = earliestAfter.get(row.project_id)?.get(row.reviewed_through_revision);
      return earliest !== undefined && (earliest === null || compareSqlText(earliest, after.completedAt) > 0);
    };
  }

  /** `readRevision` comes before any Session is read, so a Session that arrives meanwhile is never counted as listed. */
  private arrivedSessions(
    row: PageRow,
    after: CoveragePoint,
    readRevision: number,
    now: PageBasis,
  ): Omit<LateSessions, "returned"> {
    const none = { rows: [], coveredThrough: readRevision, cut: false };
    if (row.version === 0 || readRevision <= row.reviewed_through_revision) return none;
    const { range, rangeValues, related, relatedValues } = this.arrivalsOf(row, after, readRevision, now);
    const candidates = this.db
      .prepare(
        `SELECT s.id, s.title, s.completed_at, s.work_summary_json, s.receipt_revision
         FROM ${throughIndex("idx_sessions_project_receipt", "s")}
         WHERE ${range}${related ? ` AND ${related}` : ""}
         ORDER BY s.receipt_revision ASC, s.id ASC
         LIMIT ?`,
      )
      .all(...rangeValues, ...relatedValues, LATE_CANDIDATE_LIMIT + 1) as ContextSessionRow[];
    const next = candidates[LATE_CANDIDATE_LIMIT];
    return {
      rows: candidates.slice(0, LATE_CANDIDATE_LIMIT),
      coveredThrough: next ? Math.min(readRevision, next.receipt_revision! - 1) : readRevision,
      cut: next !== undefined,
    };
  }

  /** The unreviewed arrivals at or before the position that a read leaves out because they cannot matter. */
  private unrelatedArrivals(
    row: PageRow,
    readRevision: number,
    now: PageBasis,
  ): { count: number; evidence: PageEvidence } {
    const position = sessionCoverage(row);
    if (now.basis.lack || !position || readRevision <= row.reviewed_through_revision) {
      return { count: 0, evidence: now.evidence };
    }
    const { range, rangeValues, related, relatedValues } = this.arrivalsOf(row, position, readRevision, now);
    const { count } = this.db
      .prepare(
        `SELECT COUNT(*) AS count FROM ${throughIndex("idx_sessions_project_receipt", "s")}
         WHERE ${range} AND NOT ${related!}`,
      )
      .get(...rangeValues, ...relatedValues) as { count: number };
    return { count, evidence: now.evidence };
  }

  /**
   * The Sessions already passed that can matter under the basis now and could not under the stored one, by key:
   * `visible ∧ key ≤ p ∧ e ≤ r ∧ (no h ∨ e > h) ∧ candidate(x, N) ∧ ¬candidate(x, W)`; none without a basis. Reads no
   * Session when `mayReturn` rules them out, else the project's light columns once per caller.
   */
  private returnedSessions(
    row: PageRow,
    now: ReviewBasis,
    sessionsByProject?: Map<string, ProgressSession[]>,
  ): ReturnedSession[] {
    const before = parseBasis(row.review_basis_json);
    const position = sessionCoverage(row);
    // What came back completed its receipt after `h` and at or before the reviewed revision.
    const nothingBetween = before?.h !== undefined && row.reviewed_through_revision <= before.h;
    if (row.version === 0 || !before || !position || nothingBetween || !mayReturn(now, before)) return [];
    let sessions = sessionsByProject?.get(row.project_id);
    if (!sessions) {
      sessions = readReadableSessions(this.db, row.project_id);
      sessionsByProject?.set(row.project_id, sessions);
    }
    return returnedAmong(sessions, now, before, position, row.reviewed_through_revision)
      .map((session) => ({ id: session.id, completedAt: session.completedAt }))
      .sort(compareCursor);
  }

  /** The preview columns of `ids`, in that order. */
  private contextRows(projectId: string, ids: readonly string[]): ContextSessionRow[] {
    if (ids.length === 0) return [];
    const byId = new Map(
      (
        this.db
          .prepare(
            `SELECT s.id, s.title, s.completed_at, s.work_summary_json
             FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ?`,
          )
          .all(idListJson(ids), projectId) as ContextSessionRow[]
      ).map((session) => [session.id, session]),
    );
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  private newSessionRows(projectId: string, after: CoveragePoint): ContextSessionRow[] {
    return this.db
      .prepare(
        `SELECT id, title, completed_at, work_summary_json FROM ${LIVE_SESSIONS_OF_PROJECT}
         WHERE ${READABLE_SESSIONS} AND completed_at >= ? AND (completed_at > ? OR id > ?)
         ORDER BY completed_at ASC, id ASC
         LIMIT ?`,
      )
      .all(
        projectId,
        after.completedAt,
        after.completedAt,
        // A null id compares as unknown, so a coverage without a Session position keeps the strict time rule.
        after.id ?? null,
        CONTEXT_SESSION_LIMIT + 1,
      ) as ContextSessionRow[];
  }

  private changedSourceRows(projectId: string, page: KnowledgePageRecord): ContextSessionRow[] {
    const changedIds = [
      ...new Set(
        (page.reviewSections ?? []).flatMap((section) => section.sources.map((source) => source.sourceSessionId)),
      ),
    ];
    if (changedIds.length === 0) return [];
    return this.db
      .prepare(
        `SELECT s.id, s.title, s.completed_at, s.work_summary_json
         FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ?
         ORDER BY s.completed_at ASC, s.id ASC`,
      )
      .all(idListJson(changedIds), projectId) as ContextSessionRow[];
  }

  private newSessionSections(
    projectId: string,
    sections: readonly KnowledgePageSection[],
    newRows: readonly ContextSessionRow[],
  ): NewSessionSections {
    const result: NewSessionSections = new Map();
    const sectionsByCited = new Map<string, number[]>();
    sections.forEach((section, index) => {
      for (const id of new Set(section.sourceSessionIds)) {
        const indexes = sectionsByCited.get(id) ?? [];
        indexes.push(index);
        sectionsByCited.set(id, indexes);
      }
    });
    if (sectionsByCited.size === 0 || newRows.length === 0) return result;
    const newIds = idListJson(newRows.map((session) => session.id));
    const citedIds = idListJson(sectionsByCited.keys());
    const linksByNew = new Map<string, string[]>();
    // Both lists drive the read and each pair is one seek on the (session_id, related_session_id) key, so the plan does
    // not depend on the planner statistics (docs/architecture.md, "資料庫沒有規劃器統計").
    for (const link of pairedLinks(this.db, newIds, citedIds)) {
      const linked = linksByNew.get(link.new_id) ?? [];
      linked.push(link.cited_id);
      linksByNew.set(link.new_id, linked);
    }
    const files = this.db
      .prepare(
        `SELECT s.id, s.changed_files_json
         FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ?`,
      )
      .all(idListJson([...newRows.map((session) => session.id), ...sectionsByCited.keys()]), projectId) as Array<{
      id: string;
      changed_files_json: string;
    }>;
    const filesById = new Map(
      files.map((session) => [session.id, new Set(parseChangedFiles(session.changed_files_json))]),
    );
    const sectionsByFile = new Map<string, Map<number, string[]>>();
    for (const [citedId, indexes] of sectionsByCited) {
      for (const file of filesById.get(citedId) ?? []) {
        const bySection = sectionsByFile.get(file) ?? new Map<number, string[]>();
        for (const index of indexes) {
          const citing = bySection.get(index);
          if (citing) citing.push(citedId);
          else bySection.set(index, [citedId]);
        }
        sectionsByFile.set(file, bySection);
      }
    }
    for (const session of newRows) {
      const own = new Set(sectionsByCited.get(session.id));
      const scores = new Map<number, { score: number; reasons: Set<KnowledgePageSectionReviewReason> }>();
      const credit = (indexes: readonly number[], weight: number, reason: KnowledgePageSectionReviewReason) => {
        if (indexes.length === 0 || indexes.length > MAX_EVIDENCE_SECTIONS) return;
        for (const index of indexes) {
          const entry = scores.get(index) ?? { score: 0, reasons: new Set() };
          entry.score += weight / indexes.length;
          entry.reasons.add(reason);
          scores.set(index, entry);
        }
      };
      for (const citedId of linksByNew.get(session.id) ?? []) {
        credit(sectionsByCited.get(citedId) ?? [], LINK_EVIDENCE_WEIGHT, "new_session_linked");
      }
      for (const file of filesById.get(session.id) ?? []) {
        const bySection = sectionsByFile.get(file);
        if (!bySection) continue;
        const indexes: number[] = [];
        for (const [index, citing] of bySection) if (citing.some((id) => id !== session.id)) indexes.push(index);
        credit(indexes, FILE_EVIDENCE_WEIGHT, "new_session_shared_files");
      }
      const best = [...scores]
        .filter(([index, entry]) => entry.score >= MIN_SECTION_SCORE && !own.has(index))
        .sort(([leftIndex, left], [rightIndex, right]) => right.score - left.score || leftIndex - rightIndex)
        .slice(0, MAX_SECTIONS_PER_NEW_SESSION);
      if (best.length > 0) result.set(session.id, new Map(best.map(([index, entry]) => [index, entry.reasons])));
    }
    return result;
  }
}
