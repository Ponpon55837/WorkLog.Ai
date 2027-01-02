import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  COMPLETE,
  KNOWLEDGE_PAGE_DEFAULTS,
  KNOWLEDGE_PAGE_INSUFFICIENT,
  KNOWLEDGE_PAGE_MAX_CONTENT_CHARS,
  KNOWLEDGE_PAGE_MAX_SECTIONS,
  KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT,
  knowledgePageHeadingKey,
  knowledgePageLimits,
  readInstant,
  type Completeness,
  type KnowledgePageAuthor,
  type KnowledgePageContext,
  type KnowledgePageCursorRefusal,
  type KnowledgePageTokenRefusal,
  type KnowledgePageWarningCode,
  type KnowledgePageContextQuery,
  type KnowledgePageContextResult,
  type KnowledgePageContextSession,
  type KnowledgePageContextSessionReason,
  type KnowledgePageFocusedContext,
  type KnowledgePageListQuery,
  type KnowledgePageListResult,
  type KnowledgePageNotFoundResult,
  type MarkKnowledgePageCheckedInput,
  type MarkKnowledgePageCheckedResult,
  type KnowledgePageLimits,
  type KnowledgePageReadCursorRefusal,
  type KnowledgePageRecord,
  type KnowledgePageReviewContext,
  type KnowledgePageReviewFallback,
  type KnowledgePageNotListed,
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
  type VoidImpactPage,
  type RequestKnowledgePageUpdateInput,
  type KnowledgePageText,
  type RequestKnowledgePageUpdateResult,
  type AnswerKnowledgePageRequestsInput,
  type AnswerKnowledgePageRequestsResult,
  type SaveKnowledgePageInput,
  type SaveKnowledgePageResult,
  type UpdateKnowledgePageInput,
  type UpdateKnowledgePageResult,
  type WorkSummarySections,
} from "@work-intelligence/core";
import { boundedEditDistance, nowIso, truncateAtCodeUnitLimit } from "@work-intelligence/shared";
import { codedWarnings, type CodedWarning } from "./coded-warnings.js";
import { KnowledgeContextPages, readPagesInOrder } from "./knowledge-context-pages.js";
import { replacesManualSections } from "./knowledge-page-manual-text.js";
import { KnowledgePageReminders, type PageRecordDetails, type PageReminders } from "./knowledge-page-reminders.js";
import {
  answerWithoutVersion,
  insertRequest,
  isRequestRefs,
  requestRefsIn,
  settleRequests,
  shownRequestRefs,
  shownRequests,
  type SeenRequests,
} from "./knowledge-page-requests.js";
import {
  citedSessionIds,
  compareCursor,
  citingSections,
  hasUnreadableSections,
  parseStoredSections,
  publicSection,
  readableSections,
  PAGE_BODY_COLUMNS,
  PAGE_COLUMNS,
  pageColumnsSql,
  shownSections,
  sessionCoverage,
  type CompletedSessionCursor,
  type CoveragePoint,
  type PageBodyRow,
  type PageRow,
  type StoredKnowledgePageSection,
  unreadablePageFields,
} from "./knowledge-page-row.js";
import { isKept, pageCounts, readableSessions, type PageCounts } from "./knowledge-page-counts.js";
import { storedValueUnreadable } from "./unreadable-cells.js";
import {
  CITED_FILE_COLUMNS,
  readCitedSources,
  reviewSectionsOf,
  type CitedFileSources,
  type CitedSources,
} from "./knowledge-page-source-review.js";
import { countPageVersions, readPreviousVersionId, readVersionSummaries } from "./knowledge-page-versions.js";
import { prepared } from "./prepared-statements.js";
import { combineRedactionSummaries, redactText } from "./secret-redaction.js";
import { redactStored } from "./stored-json-shapes.js";
import { readFields } from "./stored-fields.js";
import { readChangedFiles, readSections, withoutWord } from "./stored-json.js";
import { hasTerm, parseQueryWords, tokenize } from "./search-text.js";
import {
  arrivalFilter,
  basisDigest,
  CHANGED_REVISION_SQL,
  mayReturn,
  judgedUnder,
  knownRevision,
  movedBasis,
  NOT_IN_PROGRESS,
  pageBasis,
  parseBasis,
  readLinkedSessions,
  pageBasisReader,
  readPageBasis,
  readReadableSessions,
  idsOf,
  readChangedCitations,
  returnedAmong,
  serializeBasis,
  citedSessionFiles,
  type PageBasis,
  type ProgressSession,
  type ReviewBasis,
} from "./knowledge-page-progress.js";
import { countReadable } from "./projector/knowledge-page-state.js";
import { currentDataRevision } from "./session-receipt.js";
import { ReadScope } from "./read-scope.js";
import { readConnectionDatabaseId } from "./data-revision-cache.js";
import { budgetedLength, isOnlyNew, type PageSession } from "./knowledge-page-agent-form.js";
import {
  baselineOf,
  parseMarks,
  sourceNeedsCheck,
  unknownMark,
  type SectionMark,
} from "./knowledge-page-source-marks.js";
import { windowHit } from "./query/scan-window.js";
import { storedSource } from "./session-source.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { compareSqlText } from "./sql-text-order.js";
import { throughIndex } from "./database-schema.js";
import {
  byIdList,
  ID_PROJECT_MATCH,
  idListJson,
  idProjectListJson,
  TRACKED_PROJECT_IDS_SQL,
} from "./query/single-candidate.js";
import { pairedLinks } from "./query/link-candidates.js";
import { refusal } from "./policy-helper.js";
import { admitting, forFolder, UNDER_LOCK, writeAdmitted, writeFor } from "./observation-stamp.js";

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

/** The page as an Agent reads it: it follows how many requests wait, not when the newest came. */
function agentPage({ updateRequestedAt: _newest, ...page }: KnowledgePageRecord): KnowledgePageContext["page"] {
  return page;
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
    ...(page.updateRequestsWaiting ? { updateRequestsWaiting: page.updateRequestsWaiting } : {}),
    ...(page.unreadable ? { unreadable: page.unreadable } : {}),
  };
}

export interface KnowledgePageDependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  checkProjectById(projectId: string): PolicyDecision;
  /** Brings the kept state of the pages to the records, before a read begins its transaction. */
  catchUp(): void;
}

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
  checkout: string | null;
  work_summary_json: string | null;
  receipt_revision?: number;
};

interface VersionWriteOptions {
  idempotencyKey?: string;
  baseVersion?: number;
  /** The token of the read an Agent wrote from. */
  token?: ReviewTokenContent;
  keepReviewedPoint?: boolean;
  /** The update requests the writer saw: the new version answers these and no other. */
  seen?: SeenRequests;
}

/** Sessions that reached this machine after the page's reviewed revision, finished no later than its cursor and wait for it. */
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

interface BudgetedSessions {
  sessions: PageSession[];
  shown: ContextSessionEntry[];
  stubbed: boolean;
}

/** What a read of a written page had no room for, each an exact count. */
type SessionsLeft = Pick<KnowledgePageNotListed, "waiting" | "changedSources" | "older">;

interface ContextSessions {
  /** `ReviewTokenContent.unreturned` of this read. */
  unreturned?: CoveragePoint;
  sessions: PageSession[];
  left: SessionsLeft;
  through: CoveragePoint;
  given?: CoveragePoint;
  readStart?: CoveragePoint;
  /** The data revision the read can vouch for: later arrivals stay unreviewed. */
  revision: number;
  shownThrough?: number;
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

/** What else to fill in while records are built, and of which rows. */
interface AskedDetails {
  rows: readonly PageRow[];
  out: PageRecordDetails;
}

/** What a reader of page records has read already in its snapshot, and what else it wants filled. */
interface RecordsAsked {
  read?: ContextRead;
  details?: AskedDetails;
  /** Whether the kept state of the pages' projects is that of their records; read here when not given. */
  kept?: boolean;
}

/** A page's context read: its basis now, what it lists of a written page and its current version are each read once. */
interface ContextRead extends ReadPoint {
  now: PageBasis;
  /** Whether the kept state of the project is that of the records in this read. */
  kept: boolean;
  /** How many Sessions wait for the page. */
  counts: PageCounts;
  sources?: ReviewSources;
  late?: LateSessions;
  /** Where the page's first read started, for the reads that show it. */
  origin: Pick<KnowledgePageRecord, "readFrom">;
}

interface ChangedSession {
  id: string;
  completed_at: string;
  receipt_revision: number;
  changed: number;
}

type ReturnedSession = { id: string; completedAt: string };

interface NewSessionSections {
  mapped: Map<string, Map<number, Set<KnowledgePageSectionReviewReason>>>;
  /** The Sessions, new or cited, whose changed files nobody can read: what they touch is not known. */
  unread: Set<string>;
}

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
  "Saved without reviewToken: no check for a newer page version was made, and Sessions finished after your read still count as new, and no update request was answered. Next time pass the reviewToken from work_get_knowledge_page_context.";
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

/** For a page deleted since its row was read. */
const NO_COUNTS: PageCounts = { late: 0, apart: 0, after: 0, stale: false };

/** A token's claim that its read listed none of the returned Sessions. */
const NOTHING_LISTED = { unreturned: { completedAt: "", id: "" } };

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
const READABLE_SESSIONS = `project_id = ? AND voided_at IS NULL AND ${NOT_IN_PROGRESS}`;
const PAGE_TEXTS = ["title", "question"] as const satisfies readonly KnowledgePageText[];
const PAGE_SQL = `SELECT ${pageColumnsSql(PAGE_COLUMNS)} FROM knowledge_pages k`;
/** The first readable Session after a position: one seek on the project's completion index. */
const FIRST_SESSION_AFTER_SQL = `SELECT id, completed_at FROM ${LIVE_SESSIONS_OF_PROJECT}
  WHERE ${READABLE_SESSIONS} AND completed_at >= ? AND (completed_at > ? OR id > ?)
  ORDER BY completed_at ASC, id ASC LIMIT 1`;
const NOT_FOUND_SLUG_LIMIT = 20;
const NEAR_SLUG_DISTANCE = 2;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const IDEMPOTENCY_CONFLICT_RESULT = {
  outcome: "idempotency_conflict" as const,
  reason:
    "This idempotencyKey already saved different sections for this page, so nothing was written. Use a new idempotencyKey for new content.",
};
const UNCONFIRMED_SAVE_RESULT = {
  outcome: "idempotency_conflict" as const,
  cause: "unconfirmed" as const,
  reason:
    "This idempotencyKey already saved a version of this page, but what it saved cannot be read, so it cannot be confirmed that this is the same content. Nothing was written. Read the page as it is now, and use a new idempotencyKey if it still has to change.",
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

/** What a preview shows of the Session's own words: a token holds the digest of these (`previewsDigest`). */
function previewText(row: ContextSessionRow): Omit<KnowledgePageContextSession, "checkout" | "reasons"> {
  const preview = previewWorkSummary(withoutWord(readSections(row.work_summary_json), "beside"));
  return {
    id: row.id,
    title: row.title,
    completedAt: row.completed_at,
    workSummary: preview.workSummary,
    ...readFields("sessions", row, ["workSummary"]).marks,
    ...(preview.truncated ? { truncated: true } : {}),
  };
}

function sessionPreview(
  row: ContextSessionRow,
  reasons: KnowledgePageContextSessionReason[] | undefined,
): KnowledgePageContextSession {
  return { ...previewText(row), checkout: storedSource(row.checkout), ...(reasons ? { reasons } : {}) };
}

function previewOrStub(
  row: ContextSessionRow,
  reasons: KnowledgePageContextSessionReason[] | undefined,
  seen: ReadonlySet<string>,
): PageSession {
  if (reasons && isOnlyNew(reasons) && seen.has(row.id)) {
    return { id: row.id, title: row.title, checkout: storedSource(row.checkout), reasons, previewSeen: true };
  }
  return sessionPreview(row, reasons);
}

function previewsDigest(rows: readonly ContextSessionRow[]): string {
  const hash = createHash("sha256");
  for (const row of rows) hash.update(`${JSON.stringify(previewText(row))}\n`);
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

/** How far the read behind a write went back, and to which change (`ReviewTokenContent.shownThrough`). */
type FirstRead = Pick<CheckedReviewToken, "readStart" | "shownThrough">;

interface WrittenContent {
  redactions: ReturnType<typeof combineRedactionSummaries>;
  read?: FirstRead;
  held?: NotAdvanced;
}
type WrittenVersion<Refusal> = WrittenContent | { refusal: Refusal };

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
   * `c` of a continued read: every readable Session from `readStart` on whose last change is at or before it was shown
   * (`KnowledgePageService.continuedContext`). Without it, `readRevision` is `c`.
   */
  shownThrough?: number;
  /**
   * `H`, one bit per section of the page at `version`: its content was not shown while a source it cites needed a
   * check, so a write from this token cannot count that source as read. Absent when there is none.
   */
  hidden?: bigint;
  /** `shownRequestRefs` of a read of the whole page: the only requests a write from this token settles. */
  requests?: string;
  window?: ShownWindow;
}

/** What one read vouches for, before the page's own identity is added to make its token. */
type ReviewTokenRead = Pick<
  ReviewTokenContent,
  | "through"
  | "given"
  | "readStart"
  | "revision"
  | "readAt"
  | "readRevision"
  | "shownThrough"
  | "window"
  | "unreturned"
  | "hidden"
  | "requests"
> & { basis?: string };

/** A token that still speaks for its page, with the Session ids in it resolved. */
type CheckedReviewToken = Pick<
  ReviewTokenContent,
  "through" | "given" | "readStart" | "revision" | "readAt" | "readRevision" | "basis" | "unreturned" | "hidden"
> & { shownThrough: number };

/** What a token-backed write did to the progress (`advance`). */
type ProgressResult = "advanced" | "behind" | "raised" | "stale";
type NotAdvanced = Exclude<ProgressResult, "advanced">;

type ReviewTokenRefusal = KnowledgePageTokenRefusal;

/** The revision a page is reviewed through once a write knows everything up to `revision`; as it was without one. */
function raisedTo(row: PageRow, revision = 0): number {
  return Math.max(row.reviewed_through_revision, revision);
}

/** The same for a first version, whose write knows up to `known` but counts only when its read claimed a revision. */
function raisedByClaim(row: PageRow, claimed: number | undefined, known: number): number {
  return raisedTo(row, claimed === undefined ? undefined : known);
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

/**
 * The late and new Sessions one read may list: a prefix of the late ones, by arrival, then of the new ones, by key. New
 * ones wait until every late one fits, since a mark past them would leave them behind the position as late.
 */
function listedPrefix({ late, newRows }: ReviewSources): { late: ContextSessionRow[]; fresh: ContextSessionRow[] } {
  const waiting = [...late.returned, ...late.rows];
  const lateLeft = late.cut || waiting.length > CONTEXT_SESSION_LIMIT;
  return {
    late: waiting.slice(0, CONTEXT_SESSION_LIMIT),
    fresh: lateLeft ? [] : newRows.slice(0, CONTEXT_SESSION_LIMIT),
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
    ...(content.shownThrough !== undefined && content.shownThrough !== content.readRevision
      ? { st: content.shownThrough }
      : {}),
    ...(content.hidden ? { hs: content.hidden.toString(16) } : {}),
    ...(content.requests ? { rq: content.requests } : {}),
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
  sessions: PageSession[],
  notListed: KnowledgePageNotListed | undefined,
  reviewToken: string,
): KnowledgePageContext {
  return {
    ...(notListed ? { notListed } : {}),
    outcome: "knowledge_page_context",
    page: agentPage(page),
    mode,
    sessions,
    omittedSessionFields: ["summary", "workSummary.scope", "workSummary.verification"],
    sessionReadWith: "work_get_session",
    completeness: contextCompleteness(notListed, sessions.length, reviewToken),
    reviewToken,
  };
}

/**
 * The state of a read's list. A page never written reads on with its token as the cursor; a written page has no cursor,
 * its next read starts where a save or a mark of this one leaves it.
 */
function contextCompleteness(
  { waiting = 0, changedSources = 0, older = 0, unreadHistory = 0 }: Partial<KnowledgePageNotListed> = {},
  listed: number,
  reviewToken: string,
): Completeness {
  if (unreadHistory > 0) {
    const reason = listed < CONTEXT_SESSION_LIMIT ? "response_budget" : "page_limit";
    return { state: "partial", reason, nextCursor: reviewToken };
  }
  if (waiting + changedSources + older === 0) return COMPLETE;
  return windowHit("page.contextSessions", listed, CONTEXT_SESSION_LIMIT);
}

/** One note per count above zero, each with how to reach what it counts. */
function leftNotes({ waiting, changedSources, older }: SessionsLeft): string[] {
  return [
    ...(waiting
      ? [
          `${waiting} new or late Sessions did not fit in this read and stay new. To read on, save the page or call work_mark_knowledge_page_checked with this reviewToken (throughSessionId: the last new Session listed, if any), then read the page again.`,
        ]
      : []),
    ...(changedSources
      ? [
          `${changedSources} changed cited sources did not fit in this read. To read on, save the sections it covers with this reviewToken, then read the page again.`,
        ]
      : []),
    ...(older
      ? [
          `This read is for a rewrite and shows the newest Sessions; ${older} older ones are not shown. Find those the page needs with work_search or work_list_sessions. Any that finished since the last review stay new after you save.`,
        ]
      : []),
  ];
}

function boundedText(value: unknown): value is string {
  return typeof value === "string" && value.length <= REVIEW_TOKEN_FIELD_LIMIT;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function shownWindow({ fi, n, m, d }: Record<"fi" | "n" | "m" | "d", unknown>): ShownWindow | undefined {
  return boundedText(fi) &&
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
}

/** What `encodeReviewToken` writes, with the parts that a reader of their own checks as `unknown`. */
interface ReviewTokenPayload {
  p: string;
  v: number;
  vi: string;
  qd: string;
  bd: string;
  bk?: unknown;
  at: string;
  id?: string;
  g?: unknown;
  rs?: unknown;
  rv?: number;
  t: string;
  sr: number;
  st?: number;
  hs?: string;
  rq?: string;
  fi?: unknown;
  n?: unknown;
  m?: unknown;
  d?: unknown;
}

type Check = (value: unknown) => boolean;

const filledText: Check = (value) => boundedText(value) && value.length > 0;

const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);

/**
 * A token's times are read like stored times: any spelling (an offset, no fraction) of an instant is that instant, and
 * a text that is no stored instant is none.
 */
function instantOf(value: unknown): string | undefined {
  const read = boundedText(value) ? readInstant(value) : undefined;
  return read?.kind === "instant" ? read.value : undefined;
}

/** What `tokenKey` wrote; `''` alone is the start. */
function tokenPoint(value: unknown): CoveragePoint | undefined {
  if (!Array.isArray(value) || !value.every(boundedText)) return undefined;
  const [at, id] = value;
  if (at === "" && id === undefined) return { completedAt: "" };
  const completedAt = instantOf(at);
  return completedAt !== undefined && id ? { completedAt, id } : undefined;
}

/** As `tokenPoint`; both texts empty say that none of the late Sessions was returned. */
function unreturnedPoint(value: unknown): CoveragePoint | undefined {
  const none = Array.isArray(value) && value.length === 2 && value.every((text) => text === "");
  return none ? { completedAt: "", id: "" } : tokenPoint(value);
}

/**
 * When a field of a token is one the product wrote. A token without the revision (`sr`) or the time (`t`) its read
 * started at cannot say what it saw, as 1.7's `kpr1.`: the Agent reads again (#697). A window not in its form is left out.
 */
const REVIEW_TOKEN_CHECKS: Readonly<Record<Exclude<keyof ReviewTokenPayload, "fi" | "n" | "m" | "d">, Check>> = {
  p: filledText,
  v: isCount,
  vi: boundedText,
  qd: boundedText,
  bd: boundedText,
  bk: optional((value) => unreturnedPoint(value) !== undefined),
  at: (value) => value === "" || instantOf(value) !== undefined,
  id: optional(filledText),
  g: optional((value) => tokenPoint(value) !== undefined),
  rs: optional((value) => tokenPoint(value) !== undefined),
  rv: optional(isCount),
  t: (value) => instantOf(value) !== undefined,
  sr: isCount,
  st: optional(isCount),
  hs: optional((value) => boundedText(value) && /^[0-9a-f]+$/.test(value)),
  rq: optional(isRequestRefs),
};

function isReviewTokenPayload(payload: unknown): payload is ReviewTokenPayload {
  if (typeof payload !== "object" || payload === null) return false;
  const fields = new Map<string, unknown>(Object.entries(payload));
  return Object.entries(REVIEW_TOKEN_CHECKS).every(([field, check]) => check(fields.get(field)));
}

function reviewTokenPayload(token: string): ReviewTokenPayload | undefined {
  if (!token.startsWith(REVIEW_TOKEN_PREFIX)) return undefined;
  try {
    const text = Buffer.from(token.slice(REVIEW_TOKEN_PREFIX.length), "base64url").toString("utf8");
    const payload: unknown = JSON.parse(text);
    return isReviewTokenPayload(payload) ? payload : undefined;
  } catch {
    return undefined;
  }
}

function decodeReviewToken(token: string): ReviewTokenContent | undefined {
  const payload = reviewTokenPayload(token);
  if (!payload) return undefined;
  const { id, rv, st, hs, rq } = payload;
  const unreturned = unreturnedPoint(payload.bk);
  const given = tokenPoint(payload.g);
  const readStart = tokenPoint(payload.rs);
  const window = shownWindow({ fi: payload.fi, n: payload.n, m: payload.m, d: payload.d });
  return {
    pageRef: payload.p,
    version: payload.v,
    versionRef: payload.vi,
    questionDigest: payload.qd,
    basis: payload.bd,
    ...(unreturned ? { unreturned } : {}),
    through: { completedAt: instantOf(payload.at) ?? "", ...(id !== undefined ? { id } : {}) },
    ...(given ? { given } : {}),
    ...(readStart ? { readStart } : {}),
    ...(rv !== undefined ? { revision: rv } : {}),
    readAt: instantOf(payload.t)!,
    readRevision: payload.sr,
    ...(st !== undefined ? { shownThrough: st } : {}),
    ...(hs !== undefined ? { hidden: BigInt(`0x${hs}`) } : {}),
    requests: rq,
    ...(window ? { window } : {}),
  };
}

function seenBy(token: ReviewTokenContent): SeenRequests {
  return { refs: requestRefsIn(token.requests) };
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
 * Whether a section the read did not show has no known baseline (`∃τ ∈ H : C(τ) = null`). A section a write sets while it
 * has sources its read did not show (`P′ ≠ ∅`) is then unknown too, since its content may be what that one says. Known
 * times need no lowering here: its named sources lower them where the page leaves this database (`exportedPageRow`).
 */
function unknownUnread(
  stored: readonly StoredKnowledgePageSection[],
  pageSourcedThrough: string | null,
  hidden: bigint | undefined,
): boolean {
  return stored.some(
    (section, index) =>
      !!hidden && !!(hidden & (1n << BigInt(index))) && baselineOf(section, pageSourcedThrough) === null,
  );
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
  const held = citingSections(row);
  // Of sections nobody can read none is a known predecessor, so every baseline is unknown.
  const stored = held === "unreadable" ? [] : markedSections(row, held);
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

function markedSections(row: PageRow, stored: readonly StoredKnowledgePageSection[]): MarkedSection[] {
  const marks = parseMarks(row.source_marks_json);
  return stored.map((section, index) => ({
    ...section,
    mark: marks[index] ?? unknownMark(section.sourceSessionIds),
  }));
}

/** The stored sections, and the same with the update in them, or why it cannot be merged. */
function mergedPage(
  current: PageRow,
  update: SectionUpdate,
):
  | (Extract<SectionMerge, { sections: unknown }> & { stored: StoredKnowledgePageSection[] })
  | Extract<SaveKnowledgePageResult, { outcome: "section_not_found" | "stored_value_unreadable" }> {
  const stored = citingSections(current);
  if (stored === "unreadable") return storedValueUnreadable("sections");
  // A kept section carries its baseline; an upserted one has none yet.
  const merged = mergeSections(markedSections(current, stored), update, (section: MarkedSection) => ({
    ...publicSection(section),
    sourcedThrough: baselineOf(section, current.sourced_through),
    mark: section.mark,
  }));
  if ("sections" in merged) return { ...merged, stored };
  return {
    outcome: "section_not_found",
    reason: "The page has no section with these headings, so nothing was written. Read the page and use its headings.",
    headings: merged.missingHeadings,
  };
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

function emptyPageHint(row: PageRow, { sections, unreadable }: KnowledgePageRecord): { emptyPageHint?: string } {
  if (DEFAULT_PAGES.has(row.slug) || row.update_requested_at || unreadable) return {};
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
  changedHeadings?: string[],
): KnowledgePageVersionConflictResult {
  return {
    outcome: "version_conflict",
    reason:
      "The page was saved again after this edit started, so nothing was written. Read the current version and apply the change to it.",
    baseVersion,
    currentVersion,
    ...(changedHeadings ? { changedHeadings } : {}),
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
  fix: "Read the page again and pass its reviewToken. A section update returns none: read after it before writing again.",
};

const READ_CURSOR_REFUSALS = {
  written: {
    outcome: "invalid_cursor" as const,
    reason: "This page has been written, so its read lists what is new and what changed. Read it without cursor.",
  },
  anotherRead: {
    outcome: "invalid_cursor" as const,
    reason:
      "cursor is not the reviewToken of a read of this page as it is now, without query, headings and reviewOnly. Read it again without cursor.",
  },
  nothingOlder: {
    outcome: "invalid_cursor" as const,
    reason: "The read this cursor is from reached the oldest Session: there is nothing older to read.",
  },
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

function toVersion(row: VersionRow): KnowledgePageVersionRecord {
  return {
    id: row.id,
    pageId: row.page_id,
    version: row.version,
    title: row.title,
    question: row.question,
    ...shownSections(row.sections_json),
    author: row.author,
    createdAt: row.created_at,
  };
}

/** The review token, when it is of this page. */
function tokenOfPage(row: PageRow, reviewToken: string | undefined): ReviewTokenContent | undefined {
  const decoded = reviewToken === undefined ? undefined : decodeReviewToken(reviewToken);
  return decoded?.pageRef === tokenRef(row.id) ? decoded : undefined;
}

/** The save a key already made, and the call sent under it again. */
interface SavedUnderKey {
  readonly row: PageRow;
  readonly input: SaveKnowledgePageInput;
  readonly dropped: DroppedSourceSessionIds;
  /** Whether the call asks for what was saved; "unknown" where a version it is compared with cannot be read. */
  readonly same: boolean | "unknown";
  /** What an update of some sections changed; none for a save of the whole page. */
  readonly sectionChanges?: KnowledgePageSectionChanges;
}

/** The Sessions of `listed` by the section each touches, as `mapped` says; `lateIds` are kept apart. */
function sessionsBySection(
  listed: readonly ContextSessionRow[],
  mapped: NewSessionSections["mapped"],
  lateIds: ReadonlySet<string>,
): Map<number, SectionSessions> {
  const bySection = new Map<number, SectionSessions>();
  for (const { id } of listed) {
    for (const [index, reasons] of mapped.get(id) ?? []) {
      const entry = bySection.get(index) ?? { newIds: [], lateIds: [], reasons: new Set() };
      (lateIds.has(id) ? entry.lateIds : entry.newIds).push(id);
      for (const reason of reasons) entry.reasons.add(reason);
      bySection.set(index, entry);
    }
  }
  return bySection;
}

export class KnowledgePageService {
  private readonly reminders: KnowledgePageReminders;
  /** The written pages as a start-of-work context reads them. */
  public readonly contextPages: KnowledgeContextPages;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: KnowledgePageDependencies,
    readScope = new ReadScope(),
  ) {
    this.contextPages = new KnowledgeContextPages(db, readScope, {
      catchUp: () => dependencies.catchUp(),
      records: (rows, kept) => this.toRecords(rows, { kept }),
    });
    this.reminders = new KnowledgePageReminders(db, {
      records: (rows, out) => this.toRecords(rows, { details: { rows, out }, kept: out.kept }),
      returned: (row, now, sessionsByProject) => this.returnedSessions(row, now, sessionsByProject),
    });
  }

  /** For a caller whose transaction has the snapshot. */
  public remindersById(...told: Parameters<KnowledgePageReminders["byId"]>): PageReminders {
    return this.reminders.byId(...told);
  }

  public listPages(query: KnowledgePageListQuery = {}): KnowledgePageListResult {
    this.dependencies.catchUp();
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

  /** The title and the question of a page that is here are a person's to change (#747), so an Agent's are not applied. */
  public requestUpdate(
    input: RequestKnowledgePageUpdateInput,
    source: "web" | "agent",
  ): RequestKnowledgePageUpdateResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) {
      return skipped(decision);
    }
    const project = decision.project;
    const write = (): RequestKnowledgePageUpdateResult => {
      const projectId = project.id;
      const existing = this.findPage(projectId, input.slug);
      const fallback = DEFAULT_PAGES.get(input.slug);
      const sent: { title?: string; question?: string } = existing && source === "agent" ? {} : input;
      const rawTitle = sent.title ?? existing?.title ?? fallback?.title;
      const rawQuestion = sent.question ?? existing?.question ?? fallback?.question;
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
      const pageId = existing?.id ?? randomUUID();
      if (existing) {
        this.db
          .prepare("UPDATE knowledge_pages SET title = ?, question = ?, updated_at = ? WHERE id = ?")
          .run(title, question, now, pageId);
      } else {
        this.db
          .prepare(
            `INSERT INTO knowledge_pages (id, project_id, slug, title, question, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(pageId, projectId, input.slug, title, question, now, now);
      }
      insertRequest(this.db, { id: pageId, projectId }, now);
      const page = this.recordFor(this.findPageById(pageId)!);
      const notChanged = PAGE_TEXTS.filter(
        (field) => input[field] !== undefined && redactText(input[field]).value !== page[field],
      );
      return {
        outcome: "knowledge_page_update_requested",
        page,
        ...(notChanged.length > 0 ? { notChanged } : {}),
        ...(redactions.total > 0 ? { redactions } : {}),
      };
    };
    return writeFor(this.db, forFolder(decision), UNDER_LOCK, write);
  }

  /** One snapshot: what the read shows, what it counts and what its token vouches for are of one moment. */
  public getContext(query: KnowledgePageContextQuery): KnowledgePageContextResult {
    this.dependencies.catchUp();
    return runReadTransaction(this.db, () => this.contextOf(query));
  }

  private contextOf(query: KnowledgePageContextQuery): KnowledgePageContextResult {
    const started = { revision: currentDataRevision(this.db), at: nowIso() };
    const decision = this.dependencies.checkProjectRoot(query.projectRoot);
    if (!decision.allowed || !decision.project) {
      return skipped(decision);
    }
    const projectId = decision.project.id;
    const row = this.findPage(projectId, query.slug);
    if (!row) return this.pageNotFound(projectId, query.slug);
    const now = readPageBasis(this.db, row.project_id, citingSections(row));
    const kept = isKept(this.db, [projectId]);
    const read: ContextRead = {
      ...started,
      ...this.currentVersion(row),
      now,
      basis: this.currentBasisDigest(row, now),
      kept,
      counts: pageCounts(this.db, [row], kept).get(row.id) ?? NO_COUNTS,
    };
    const page = this.recordFor(row, read);
    const limits = knowledgePageLimits(page.sections);
    const hint = emptyPageHint(row, page);
    if (query.cursor !== undefined) return this.continuedContext(row, page, query.cursor, hint, read);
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
              ...this.nothingListed(row, read.now),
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
    const readSaved = () => {
      const row = this.findPage(project.id, input.slug);
      return row && { row, saved: this.savedUnderKey(row, input) };
    };
    const admit = () => admitting(this.db, forFolder(decision), readSaved);
    const replay = ({ read }: { read: ReturnType<typeof readSaved> }) => read?.saved && this.repeatedSave(read.saved);
    return writeAdmitted(this.db, admit, replay, ({ read }): SaveKnowledgePageResult => {
      if (!read) {
        return {
          outcome: "not_found",
          slug: input.slug,
          reason: "Request the page with work_request_knowledge_page_update first.",
        };
      }
      const { row, saved } = read;
      if (saved) return this.savedAnswer(saved, this.moveProgress(saved));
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
        ...(token ? { baseVersion: token.version, token, seen: seenBy(token) } : { keepReviewedPoint: true }),
      });
      if ("refusal" in written) return written.refusal;
      return this.savedVersionAnswer(row, written, input, limited.dropped);
    });
  }

  /** The answer to a save of the whole page, read from the page as it now is. */
  private savedVersionAnswer(
    row: PageRow,
    written: WrittenContent,
    input: SaveKnowledgePageInput,
    dropped: DroppedSourceSessionIds,
  ): SaveKnowledgePageResult {
    const saved = this.findPageById(row.id)!;
    const page = this.recordFor(saved);
    const unread = this.firstVersionUnread(row, saved, written.read);
    const warnings: PageWarning[] = [
      ...(input.reviewToken === undefined ? [["missing_review_token", MISSING_REVIEW_TOKEN_WARNING] as const] : []),
      ...(written.held ? [NOT_ADVANCED_WARNINGS[written.held]] : []),
      ...unreadHistoryWarnings(unread),
      ...droppedSourceWarnings(dropped),
    ];
    return {
      outcome: "knowledge_page_saved",
      duplicate: false,
      ...(hasUnreadableSections(row.sections_json) ? { unreadable: ["previousSections"] } : {}),
      page,
      ...this.uncheckedReplaces(row, input),
      ...(written.redactions.total > 0 ? { redactions: written.redactions } : {}),
      ...codedWarnings(warnings),
      ...(unread > 0 ? { unreadHistory: unread } : {}),
      ...(dropped.length > 0 ? { droppedSourceSessionIds: dropped } : {}),
      ...nearLimitFields(knowledgePageLimits(page.sections)),
    };
  }

  public markChecked(input: MarkKnowledgePageCheckedInput): MarkKnowledgePageCheckedResult {
    const decision = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!decision.allowed || !decision.project) return skipped(decision);
    const project = decision.project;
    const write = (): MarkKnowledgePageCheckedResult => {
      const row = this.findPage(project.id, input.slug);
      if (!row) {
        return {
          outcome: "not_found",
          slug: input.slug,
          reason: "Request the page with work_request_knowledge_page_update first.",
        };
      }

      if (input.reviewToken === undefined) return NOT_THE_READ_RESULT;
      const token = decodeReviewToken(input.reviewToken);
      if (token?.pageRef !== tokenRef(row.id)) {
        return {
          outcome: "invalid_review_token",
          code: "not_this_page",
          reason:
            "reviewToken must be passed unchanged from work_get_knowledge_page_context for this page. Read the page again and pass its reviewToken.",
        };
      }
      const sections = parseStoredSections(row.sections_json);
      if (sections.kind === "unreadable") return storedValueUnreadable("sections");
      const read = this.checkReviewToken(row, token);
      const result =
        "refusal" in read ? read.refusal : this.advanceChecked(row, input.throughSessionId, read, sections.value);
      if (result && typeof result !== "string") return result;
      settleRequests(this.db, row.id, seenBy(token), answerWithoutVersion("checked"));
      return {
        outcome: "knowledge_page_checked",
        page: this.recordFor(this.findPageById(row.id)!),
        ...codedWarnings(result ? [NOT_ADVANCED_WARNINGS[result]] : []),
      };
    };
    return writeFor(this.db, forFolder(decision), UNDER_LOCK, write);
  }

  /**
   * Runs inside the finalize transaction. When other Sessions finished in between, nothing moves, so none is hidden;
   * nor does a page whose sections nobody can read, which is named apart.
   */
  public acknowledgeMaintenance(
    projectId: string,
    sessionId: string,
    slugs: readonly string[],
  ): { acknowledged: string[]; unreadable: string[] } {
    const acknowledged: string[] = [];
    const unreadable: string[] = [];
    const firstAfter = prepared(this.db, FIRST_SESSION_AFTER_SQL);
    const cursorOf = prepared(this.db, "SELECT id, completed_at FROM sessions WHERE id = ?");
    const readRevision = currentDataRevision(this.db);
    for (const slug of new Set(slugs)) {
      const row = this.findPage(projectId, slug);
      if (!row || row.version === 0) continue;
      const sections = parseStoredSections(row.sections_json);
      if (sections.kind === "unreadable") {
        unreadable.push(slug);
        continue;
      }
      const after = sessionCoverage(row);
      if (!after) continue;
      // A null id compares as unknown, so a coverage without a Session position keeps the strict time rule.
      const next = firstAfter.get(projectId, after.completedAt, after.completedAt, after.id ?? null) as
        { id: string } | undefined;
      if (next?.id !== sessionId) continue;
      // Late Sessions are still unreviewed, and one revision cannot cover this Session without covering them.
      if (this.hasPendingLate(row, readRevision)) continue;
      const finished = cursorOf.get(sessionId) as { id: string; completed_at: string };
      const stored = parseBasis(row.review_basis_json);
      // Nothing waits, so every passed Session was listed or is unrelated to what the page cites now; `w` stays.
      const { basis } = readPageBasis(this.db, projectId, sections.value);
      this.writeProgress(row.id, {
        position: reviewedThrough(after, { id: finished.id, completedAt: finished.completed_at }),
        revision: Math.max(row.reviewed_through_revision, readRevision),
        basis: serializeBasis({ ...basis, h: stored?.h, w: knownRevision(row.reviewed_through_revision, stored) }),
        label: finished.id,
      });
      acknowledged.push(slug);
    }
    return { acknowledged, unreadable };
  }

  /** Which of these pages have sections nobody can read now. */
  public unreadablePages(projectId: string, slugs: readonly string[]): Set<string> {
    return new Set(
      slugs.filter((slug) => {
        const row = this.findPage(projectId, slug);
        return row !== undefined && hasUnreadableSections(row.sections_json);
      }),
    );
  }

  public updatePage(input: UpdateKnowledgePageInput): UpdateKnowledgePageResult {
    const missing: UpdateKnowledgePageResult = {
      outcome: "not_found",
      pageId: input.pageId,
      reason: "Knowledge page does not exist.",
    };
    const scope = this.pageScope(input.pageId);
    if (!scope) return missing;
    const decision = this.dependencies.checkProjectById(scope.project_id);
    if (!decision.allowed) return skipped(decision);
    return writeFor(this.db, forFolder(decision), UNDER_LOCK, (): UpdateKnowledgePageResult => {
      const row = this.findPageById(input.pageId);
      if (!row) return missing;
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
        seen: { ids: input.seenRequestIds },
      });
      if ("refusal" in written) return written.refusal;
      return {
        outcome: "knowledge_page_updated",
        page: this.recordFor(this.findPageById(row.id)!),
        ...(written.redactions.total > 0 ? { redactions: written.redactions } : {}),
      };
    });
  }

  /** The user's answer to the requests they saw, without a version. What the page has read of its Sessions stays. */
  public answerRequests(input: AnswerKnowledgePageRequestsInput): AnswerKnowledgePageRequestsResult {
    const missing = { outcome: "not_found", pageId: input.pageId, reason: "Knowledge page does not exist." } as const;
    const scope = this.pageScope(input.pageId);
    if (!scope) return missing;
    const decision = this.dependencies.checkProjectById(scope.project_id);
    if (!decision.allowed) return skipped(decision);
    return writeFor(this.db, forFolder(decision), UNDER_LOCK, (): AnswerKnowledgePageRequestsResult => {
      const asked = this.findPageById(input.pageId);
      // Nobody checked what nobody can read; withdrawing a request says nothing of the page.
      if (input.answer === "checked" && asked && hasUnreadableSections(asked.sections_json))
        return storedValueUnreadable("sections");
      const answered = settleRequests(
        this.db,
        input.pageId,
        { ids: input.requestIds },
        answerWithoutVersion(input.answer),
      );
      const row = this.findPageById(input.pageId);
      return row ? { outcome: "knowledge_page_requests_answered", page: this.recordFor(row), answered } : missing;
    });
  }

  /**
   * One page of a Knowledge page's version summaries, newest first. The page record and its freshness are not part of
   * it: they come from the page list. Reads only the version list's covering index, never a version's sections. The
   * first page says how many versions there are; the count walks the page's whole history, so no later page repeats it.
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
   * Every stored version of one page, for the delete confirmation, which asks for the number alone. It counts rows, not
   * the page's version number: an imported history may skip numbers.
   */
  public countVersions(pageId: string): KnowledgePageVersionCountResult {
    const scope = this.pageScope(pageId);
    if (!scope) return { outcome: "not_found", pageId, reason: "Knowledge page does not exist." };
    const decision = this.dependencies.checkProjectById(scope.project_id);
    if (!decision.allowed) return skipped(decision);
    return { outcome: "knowledge_page_version_count", pageId, versionCount: countPageVersions(this.db, pageId) };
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

  /** The published pages of a project whose sections cite one of these Sessions, with the headings that do. */
  public pagesCitingSessions(
    projectId: string,
    sessionIds: ReadonlySet<string>,
  ): { pages: VoidImpactPage[]; unreadable: number } {
    let unreadable = 0;
    const rows = this.db
      .prepare(
        "SELECT id, slug, title, sections_json FROM knowledge_pages WHERE project_id = ? AND version > 0 ORDER BY slug ASC",
      )
      .all(projectId) as Array<{ id: string; slug: string; title: string; sections_json: string }>;
    const pages = rows.flatMap(({ id, slug, title, sections_json }) => {
      const stored = shownSections(sections_json);
      if (stored.unreadable) unreadable += 1;
      const sections = stored.sections
        .filter((section) => section.sourceSessionIds.some((sessionId) => sessionIds.has(sessionId)))
        .map((section) => section.heading);
      return sections.length > 0 ? [{ id, slug, title, sections }] : [];
    });
    return { pages, unreadable };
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
    return prepared(this.db, `${PAGE_SQL} WHERE k.project_id = ? AND k.slug = ?`).get(projectId, slug) as
      PageRow | undefined;
  }

  private findPageById(pageId: string): PageRow | undefined {
    return this.db.prepare(`${PAGE_SQL} WHERE k.id = ?`).get(pageId) as PageRow | undefined;
  }

  /** What a version read needs of its page: the scope check's project and the current version, without the sections. */
  private pageScope(pageId: string): Pick<PageRow, "project_id" | "version"> | undefined {
    return this.db.prepare("SELECT project_id, version FROM knowledge_pages WHERE id = ?").get(pageId) as
      Pick<PageRow, "project_id" | "version"> | undefined;
  }

  private recordFor(row: PageRow, read?: ContextRead): KnowledgePageRecord {
    return this.toRecords([row], { read })[0]!;
  }

  private pagesForProjects(projectIds: readonly string[]): KnowledgePageRecord[] {
    return this.toRecords(readPagesInOrder(this.db, projectIds, PAGE_BODY_COLUMNS));
  }

  /** `read`: the context read of the one page in `rows`, whose basis, counts and late list are not worked out again. */
  private toRecords(rows: readonly PageBodyRow[], asked: RecordsAsked = {}): KnowledgePageRecord[] {
    return runReadTransaction(this.db, () => {
      const checkedPositions = this.checkedPositions(rows);
      const sectionsByPage = readableSections(rows);
      const { read, details, kept } = asked;
      const counts = read ? new Map([[rows[0]!.id, read.counts]]) : pageCounts(this.db, rows, kept);
      const cited = this.citedSources(rows, sectionsByPage, counts, details);
      return rows.map((row) => {
        const checkedThrough = checkedPositions.get(row.id);
        const sections = sectionsByPage.get(row.id) ?? [];
        const { after, late } = counts.get(row.id) ?? NO_COUNTS;
        const newSessionCount = after + late;
        const reviewSections = reviewSectionsOf(row, sections, cited);
        return {
          id: row.id,
          projectId: row.project_id,
          slug: row.slug,
          title: row.title,
          question: row.question,
          sections: sections.map(publicSection),
          ...unreadablePageFields(row),
          version: row.version,
          status: row.version === 0 ? "empty" : newSessionCount > 0 ? "has_new_data" : "fresh",
          newSessionCount,
          ...(late > 0 ? { lateSessionCount: late } : {}),
          ...(checkedThrough
            ? { checkedThrough: { sessionId: checkedThrough.id, completedAt: checkedThrough.completedAt } }
            : {}),
          ...(reviewSections.length > 0 ? { needsReview: true, reviewSections } : {}),
          ...(row.last_author ? { lastAuthor: row.last_author } : {}),
          ...(row.sourced_through ? { sourcedThrough: row.sourced_through } : {}),
          ...(row.update_requested_at ? { updateRequestedAt: row.update_requested_at } : {}),
          ...(row.pending_requests > 0
            ? {
                updateRequests: shownRequests(row.pending_requests_json),
                updateRequestsWaiting: row.pending_requests,
              }
            : {}),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        };
      });
    });
  }

  /** The Session each page was last marked checked through, by page. One of another project does not count. */
  private checkedPositions(rows: readonly PageBodyRow[]): Map<string, CompletedSessionCursor> {
    const keys = rows.flatMap((row) =>
      row.checked_through_session_id ? [[row.checked_through_session_id, row.project_id] as const] : [],
    );
    if (keys.length === 0) return new Map();
    const sessions = this.db
      .prepare(
        `SELECT s.id, s.project_id, s.completed_at FROM ${byIdList("idx_sessions_id_project", "s")} ON ${ID_PROJECT_MATCH("s")}`,
      )
      .all(idProjectListJson(keys)) as Array<{ id: string; project_id: string; completed_at: string }>;
    const byId = new Map(sessions.map((session) => [session.id, session]));
    return new Map(
      rows.flatMap((row) => {
        const session = row.checked_through_session_id ? byId.get(row.checked_through_session_id) : undefined;
        return session?.project_id === row.project_id
          ? [[row.id, { id: session.id, completedAt: session.completed_at }] as const]
          : [];
      }),
    );
  }

  /** The basis now of each page, their links in one read when the first is asked for. */
  private basesOf(
    sectionsByPage: ReadonlyMap<string, readonly KnowledgePageSection[]>,
    cited: CitedFileSources,
  ): (row: PageBodyRow) => PageBasis {
    let linked: Map<string, string[]> | undefined;
    return (row) => {
      const links = (linked ??= readLinkedSessions(this.db, [...sectionsByPage.values()].flatMap(citedSessionIds)));
      return pageBasis(
        sectionsByPage.get(row.id) ?? "unreadable",
        (id) => {
          const source = cited.sessions.get(id);
          return source?.project_id === row.project_id ? citedSessionFiles(source) : undefined;
        },
        (id) => links.get(id) ?? [],
      );
    };
  }

  /** The sources of the pages, with their files only where `details` asks for the bases they make up. */
  private citedSources(
    rows: readonly PageBodyRow[],
    sectionsByPage: ReadonlyMap<string, readonly StoredKnowledgePageSection[]>,
    counts: ReadonlyMap<string, PageCounts>,
    details: AskedDetails | undefined,
  ): CitedSources {
    if (!details) return readCitedSources(this.db, rows, sectionsByPage);
    const cited = readCitedSources(this.db, rows, sectionsByPage, CITED_FILE_COLUMNS);
    this.fillDetails(details, this.basesOf(sectionsByPage, cited), counts);
    return cited;
  }

  /** The bases of the pages with a position, and which Sessions the late ones of `counts` are. */
  private fillDetails(
    { rows, out }: AskedDetails,
    basisOf: (row: PageRow) => PageBasis,
    counts: ReadonlyMap<string, PageCounts>,
  ): void {
    const revision = out.revision ?? currentDataRevision(this.db);
    const sessionsByProject = new Map<string, ProgressSession[]>();
    for (const row of rows) {
      const position = sessionCoverage(row);
      if (!position || row.version === 0) continue;
      const basis = basisOf(row);
      out.basis?.set(row.id, basis);
      if (!out.late || !counts.get(row.id)?.late) continue;
      const { returned, rows: arrived } = this.lateSessions(row, position, revision, basis, sessionsByProject);
      out.late.set(row.id, idsOf([...returned, ...arrived]));
    }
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

  /** The save this key made, against the one sent under it; undefined for a new key. */
  private savedUnderKey(row: PageRow, sent: SaveKnowledgePageInput): SavedUnderKey | undefined {
    const saved = this.db
      .prepare(
        "SELECT version, sections_json, created_at FROM knowledge_page_versions WHERE page_id = ? AND idempotency_key = ?",
      )
      .get(row.id, sent.idempotencyKey) as { version: number; sections_json: string; created_at: string } | undefined;
    if (!saved) return undefined;
    const made = parseStoredSections(saved.sections_json);
    const { input, dropped } = this.reconcileSourceIds(sent, made.kind === "value" ? made.value : [], saved.created_at);
    if (made.kind === "unreadable") return { row, input, dropped, same: "unknown" };
    const holds = (sections: readonly KnowledgePageSection[]) =>
      JSON.stringify(made.value) === JSON.stringify(storedSections(sections).value);
    if (input.sections) return { row, input, dropped, same: holds(input.sections) };
    // Which version was updated is not stored, and an import gives the versions new numbers: any the update makes this
    // text of will do, the latest before the save first.
    let isBaseUnread = false;
    for (const base of this.versionsApartFrom(row.id, saved)) {
      isBaseUnread ||= base.kind === "unreadable";
      if (base.kind === "unreadable") continue;
      const merged = mergeSections(base.value, input, publicSection);
      if ("sections" in merged && holds(merged.sections)) {
        return { row, input, dropped, same: true, sectionChanges: merged.changes };
      }
    }
    return { row, input, dropped, same: isBaseUnread ? "unknown" : false };
  }

  /** The sections of each other version of the page, those made before `saved` first and the latest of them first. */
  private *versionsApartFrom(
    pageId: string,
    saved: { version: number; created_at: string },
  ): Generator<ReturnType<typeof parseStoredSections>> {
    const others = this.db
      .prepare(
        `SELECT id FROM knowledge_page_versions WHERE page_id = ? AND version <> ?
         ORDER BY created_at >= ?, created_at DESC, version DESC`,
      )
      .all(pageId, saved.version, saved.created_at) as Array<{ id: string }>;
    const read = this.db.prepare("SELECT sections_json FROM knowledge_page_versions WHERE id = ?");
    for (const { id } of others) yield parseStoredSections((read.get(id) as { sections_json: string }).sections_json);
    yield { kind: "value", value: [] };
  }

  /** What the key already answers; undefined while the progress the save asks for is still to be moved. */
  private repeatedSave(saved: SavedUnderKey): SaveKnowledgePageResult | undefined {
    // Reusing the key for other content would silently drop that content.
    if (saved.same !== true) return saved.same ? UNCONFIRMED_SAVE_RESULT : IDEMPOTENCY_CONFLICT_RESULT;
    const { row, input, sectionChanges } = saved;
    const through = input.checkedThroughSessionId;
    if (!sectionChanges || through === undefined || this.isCheckedThrough(row, through)) {
      return this.savedAnswer(saved, true);
    }
    return tokenOfPage(row, input.reviewToken) ? undefined : this.savedAnswer(saved, false);
  }

  private savedAnswer({ row, input, dropped, sectionChanges }: SavedUnderKey, cursorKept: boolean) {
    const page = this.recordFor(this.findPageById(row.id)!);
    const warnings: PageWarning[] = [
      ...(sectionChanges && input.checkedThroughSessionId === undefined && page.newSessionCount > 0
        ? [["coverage_not_advanced", COVERAGE_NOT_ADVANCED_HINT] as const]
        : []),
      ...(cursorKept ? [] : [NOT_ADVANCED_WARNINGS.stale]),
      ...droppedSourceWarnings(dropped),
    ];
    return {
      outcome: "knowledge_page_saved" as const,
      duplicate: true,
      page,
      ...this.uncheckedReplaces(row, input),
      ...(sectionChanges ? { sectionChanges } : {}),
      ...codedWarnings(warnings),
      ...(dropped.length > 0 ? { droppedSourceSessionIds: dropped } : {}),
      ...nearLimitFields(knowledgePageLimits(page.sections)),
    };
  }

  /** A save with a token was written from a read of what it replaces; one without may not know of the user's words. */
  private uncheckedReplaces(row: PageRow, input: SaveKnowledgePageInput): { replacesManualText?: true } {
    const unchecked = input.sections !== undefined && input.reviewToken === undefined;
    return unchecked && replacesManualSections(this.db, row.id, input.idempotencyKey)
      ? { replacesManualText: true }
      : {};
  }

  /** The Session a save says the page is checked through, when it says so; it must be in what the read showed. */
  private cursorWithinRead(
    page: PageRow,
    sessionId: string | undefined,
    read: CheckedReviewToken,
  ): CompletedSessionCursor | InvalidCursorResult | undefined {
    if (sessionId === undefined) return undefined;
    const cursor = this.checkedCursor(page.project_id, sessionId);
    return "outcome" in cursor || withinRead(read, cursor) ? cursor : CURSOR_PAST_READ_RESULT;
  }

  /** The progress of a page whose content, `sections`, the save leaves as it is. */
  private progressWithoutChange(
    page: PageRow,
    read: CheckedReviewToken,
    cursor: CompletedSessionCursor | undefined,
    sections: readonly KnowledgePageSection[],
  ) {
    if (cursor) return this.advance(page, read, { cursor, move: true, sections });
    return this.isStale(page, read, readPageBasis(this.db, page.project_id, sections)) ? "stale" : undefined;
  }

  /**
   * Writes the update into the page, `current` being its row in this transaction, and moves the progress it asks for; or
   * the answer that refuses it.
   */
  private applySectionUpdate(
    current: PageRow,
    update: SectionUpdate & { idempotencyKey: string; checkedThroughSessionId?: string },
    token: ReviewTokenContent,
  ) {
    const now = nowIso();
    if (current.version !== token.version) {
      return versionConflict(token.version, current.version, this.changedSince(current, token.version));
    }
    const read = this.checkReviewToken(current, token);
    if ("refusal" in read) return read.refusal;
    const merged = mergedPage(current, update);
    if ("outcome" in merged) return merged;
    const { stored } = merged;
    const exceeded = pageLimitExceeded(merged.sections);
    if (exceeded) return exceeded;
    const checked = this.cursorWithinRead(current, update.checkedThroughSessionId, read);
    if (checked && "outcome" in checked) return checked;
    const redacted = storedSections(merged.sections);
    const unread = this.unreadSources(current, maskedHeadings(stored, read.hidden));
    const stale = readStale(stored, merged.sections, unread);
    const k = Math.min(token.readRevision, currentDataRevision(this.db));
    const unshownUnknown = unknownUnread(stored, current.sourced_through, read.hidden);
    if (
      !hasContentChange(merged.changes) &&
      !this.clearsSourceCheck(current, merged.sections, stale, { k, unshownUnknown, stored })
    ) {
      const progress = this.progressWithoutChange(current, read, checked, merged.sections);
      return {
        changes: merged.changes,
        redactions: redacted.redactions,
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
    const shown = readBaseline(token.readAt, now);
    const unshown = unshownUnknown ? null : shown;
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
          merged.sections.map((section, index) => {
            if ("sourcedThrough" in section) return section.sourcedThrough ?? null;
            return stale[index]!.length > 0 ? unshown : shown;
          }),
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
      const known = this.knownByWrite(read.revision);
      this.startProgress(current, {
        position: this.firstPosition(current.project_id, read.readStart, reviewedThrough({ completedAt: "" }, checked)),
        // What the first read claimed, whether or not this write marks any Session.
        revision: raisedByClaim(current, read.revision, known),
        known,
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
      read,
      // Without a cursor only a read that no longer describes the page is worth saying.
      held: checked || progress === "stale" ? heldBy(progress) : undefined,
    };
  }

  private saveSectionUpdate(
    row: PageRow,
    update: SectionUpdate & { idempotencyKey: string; checkedThroughSessionId?: string },
    token: ReviewTokenContent,
    dropped: DroppedSourceSessionIds,
  ) {
    const written = this.applySectionUpdate(row, update, token);
    if ("outcome" in written) return written;
    const saved = this.findPageById(row.id)!;
    const page = this.recordFor(saved);
    const unread = this.firstVersionUnread(row, saved, "read" in written ? written.read : undefined);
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
      ...(written.redactions.total > 0 ? { redactions: written.redactions } : {}),
      ...codedWarnings(warnings),
      ...(unread > 0 ? { unreadHistory: unread } : {}),
      ...(dropped.length > 0 ? { droppedSourceSessionIds: dropped } : {}),
      ...nearLimitFields(knowledgePageLimits(page.sections)),
    };
  }

  /**
   * Whether writing the sections sent unchanged would take a source off the ones the page names. With no content change
   * the merged sections stand at the stored positions, so a written section σ is compared with the one at its own
   * position, never one found by heading. A source `s` it names comes off only when the write would give σ a known
   * baseline, `s ∉ P′(σ)` and `content_seq(s) <= k`. Without that nothing a reader sees differs, so no version is made.
   */
  private clearsSourceCheck(
    row: PageRow,
    sections: readonly StoredKnowledgePageSection[],
    stale: readonly (readonly string[])[],
    written: { k: number; unshownUnknown: boolean; stored: readonly StoredKnowledgePageSection[] },
  ): boolean {
    const stored = markedSections(row, written.stored);
    const positions = sections.flatMap((section, index) => ("sourcedThrough" in section ? [] : [index]));
    const cited = positions.flatMap((index) => sections[index]!.sourceSessionIds);
    if (cited.length === 0) return false;
    const changed = new Map(
      (
        this.db
          .prepare("SELECT id, content_seq AS seq FROM sessions WHERE id IN (SELECT value FROM json_each(?))")
          .all(JSON.stringify(cited)) as Array<{ id: string; seq: number }>
      ).map((source) => [source.id, source.seq]),
    );
    return positions.some((index) => {
      const left = new Set(stale[index]);
      if (left.size > 0 && written.unshownUnknown) return false;
      const unknown = baselineOf(stored[index]!, row.sourced_through) === null;
      return sections[index]!.sourceSessionIds.some((id) => {
        const seq = changed.get(id)!;
        return (unknown || sourceNeedsCheck(stored[index]!.mark, id, seq)) && !left.has(id) && seq <= written.k;
      });
    });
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

  /** Whether nothing is left to move: the page is already there, whatever became of that Session. */
  private isCheckedThrough(row: PageRow, throughSessionId: string): boolean {
    const target = this.db
      .prepare("SELECT id, completed_at FROM sessions WHERE id = ? AND project_id = ?")
      .get(throughSessionId, row.project_id) as { id: string; completed_at: string } | undefined;
    const position = sessionCoverage(row);
    return Boolean(
      target && position && withinRead({ through: position }, { id: target.id, completedAt: target.completed_at }),
    );
  }

  /** Moves the page to where a repeated save says it was checked; false when it stays. */
  private moveProgress({ row, input }: SavedUnderKey): boolean {
    const token = tokenOfPage(row, input.reviewToken);
    if (!token || input.checkedThroughSessionId === undefined) return false;
    const sections = parseStoredSections(row.sections_json);
    if (sections.kind === "unreadable") return false;
    const read = this.checkReviewToken(row, token, { replay: true });
    return (
      !("refusal" in read) &&
      this.advanceChecked(row, input.checkedThroughSessionId, read, sections.value) === undefined
    );
  }

  /** A mark: the content stays, so the basis it moves to is the one of `sections`, which the page holds. */
  private advanceChecked(
    row: PageRow,
    throughSessionId: string | undefined,
    read: CheckedReviewToken,
    sections: readonly KnowledgePageSection[],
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
      sections,
    });
    if (progress === "behind") return CURSOR_BEHIND_RESULT;
    return progress === "advanced" ? undefined : progress;
  }

  /** A read that lists no Session: it claims no revision, and every returned Session is still unlisted. */
  private nothingListed(row: PageRow, now: PageBasis): Pick<ReviewTokenRead, "unreturned"> {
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
    const basisOf = pageBasisReader(this.db, before.project_id);
    const was = basisOf(citingSections(before));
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
    const next = basisOf(sections).basis;
    // Only a move by a whole read's token checks the content to its revision.
    const known = move && read.revision !== undefined ? this.knownByWrite(read.revision) : undefined;
    const w =
      known === undefined ? stored?.w : Math.max(knownRevision(before.reviewed_through_revision, stored), known);
    const cites = new Set(next.cited);
    const dropped = was.basis.cited.filter((id) => !cites.has(id));
    const changed = readChangedCitations(this.db, before.project_id, dropped, w ?? before.reviewed_through_revision);
    const target =
      move && position ? (through ? laterCoverage(through, position) : reviewedThrough(position, cursor)) : position;
    this.writeProgress(before.id, {
      position: target,
      revision: raisedTo(before, known),
      // A page never written has no passed Sessions, so no basis.
      basis:
        before.version === 0
          ? null
          : movedBasis(
              (move ? undefined : stored) ?? judgedUnder(was.basis, stored !== undefined),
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

  /** For a write that moves the cursor on the Agent's or the user's word alone; `readRevision` is that of its snapshot. */
  private revisionWithoutToken(row: PageRow, readRevision: number): number {
    return this.hasPendingLate(row, readRevision) ? row.reviewed_through_revision : raisedTo(row, readRevision);
  }

  /** Whether any passed Session still waits to be listed: an arrival, or a returned one. */
  private hasPendingLate(row: PageRow, readRevision: number): boolean {
    const now = readPageBasis(this.db, row.project_id, citingSections(row));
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
   * The headings replaced, added or removed since `version`, for the Agent's next focused read; undefined when that
   * version is not here. A conflict shows no content, so it issues no token.
   */
  private changedSince(current: PageRow, version: number): string[] | undefined {
    const earlier = version < current.version ? this.sectionsAtVersion(current.id, version) : undefined;
    const now = parseStoredSections(current.sections_json);
    return earlier && now.kind === "value" ? changedSectionHeadings(earlier, now.value.map(publicSection)) : undefined;
  }

  /** The sections of a stored version of the page, or undefined when that version is not here or nobody can read it. */
  private sectionsAtVersion(pageId: string, version: number): KnowledgePageSection[] | undefined {
    const json =
      version === 0
        ? "[]"
        : (
            this.db
              .prepare("SELECT sections_json FROM knowledge_page_versions WHERE page_id = ? AND version = ?")
              .get(pageId, version) as { sections_json: string } | undefined
          )?.sections_json;
    const read = json === undefined ? undefined : parseStoredSections(json);
    return read?.kind === "value" ? read.value : undefined;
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
  ): string {
    const id = randomUUID();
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
    // Later than every version here whatever the clock says: an import takes the latest one (`orderOfPage`).
    const latest = this.db
      .prepare("SELECT MAX(created_at) AS at FROM knowledge_page_versions WHERE page_id = ?")
      .get(page.id) as { at: string | null };
    const savedAt = latest.at
      ? new Date(Math.max(Date.parse(createdAt), (Date.parse(latest.at) || 0) + 1)).toISOString()
      : createdAt;
    const start = page.version === 0 ? firstReadStart : undefined;
    this.db
      .prepare(
        `INSERT INTO knowledge_page_versions
           (id, page_id, project_id, version, title, question, sections_json, author, idempotency_key, created_at,
            read_from_completed_at, read_from_session_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        page.id,
        page.project_id,
        version,
        title,
        page.question,
        sectionsJson,
        author,
        idempotencyKey ?? null,
        savedAt,
        previous ? previous.read_from_completed_at : (start?.completedAt ?? null),
        previous ? previous.read_from_session_id : (start?.id ?? null),
      );
    return id;
  }

  private reviewedPoint(row: PageRow): CoveragePoint {
    return sessionCoverage(row) ?? { completedAt: "" };
  }

  /** Moves the page's progress to what a version written whole was checked against; why it stays, when it does. */
  private progressOfVersion(
    current: PageRow,
    read: CheckedReviewToken | undefined,
    saved: readonly KnowledgePageSection[],
    { now, byWeb, keepReviewedPoint }: { now: string; byWeb: boolean; keepReviewedPoint: boolean },
  ): NotAdvanced | undefined {
    if (current.version === 0) {
      const known = this.knownByWrite(read?.revision);
      this.startProgress(current, {
        position: byWeb
          ? { completedAt: now }
          : read
            ? this.firstPosition(current.project_id, read.readStart, read.through)
            : { completedAt: "" },
        revision: read
          ? raisedByClaim(current, read.revision, known)
          : keepReviewedPoint
            ? current.reviewed_through_revision
            : this.revisionWithoutToken(current, known),
        known,
        sections: saved,
      });
    } else if (read) {
      return heldBy(this.advance(current, read, { move: true, through: read.through, sections: saved }));
    } else if (!keepReviewedPoint) {
      this.moveByWebEdit(current, now, saved);
    }
    return undefined;
  }

  private writeVersion(
    current: PageRow,
    title: string,
    sections: readonly KnowledgePageSection[],
    author: KnowledgePageAuthor,
    options: {
      idempotencyKey?: string;
      baseVersion?: number;
      token?: undefined;
      keepReviewedPoint?: undefined;
      seen?: SeenRequests;
    },
  ): WrittenVersion<KnowledgePageVersionConflictResult>;
  private writeVersion(
    current: PageRow,
    title: string,
    sections: readonly KnowledgePageSection[],
    author: KnowledgePageAuthor,
    options: VersionWriteOptions,
  ): WrittenVersion<KnowledgePageVersionConflictResult | ReviewTokenRefusal>;
  private writeVersion(
    current: PageRow,
    title: string,
    sections: readonly KnowledgePageSection[],
    author: KnowledgePageAuthor,
    options: VersionWriteOptions,
  ): WrittenVersion<KnowledgePageVersionConflictResult | ReviewTokenRefusal> {
    const redactedTitle = redactText(title);
    const redactedSections = storedSections(sections);
    const now = nowIso();
    if (options.baseVersion !== undefined && current.version !== options.baseVersion) {
      return {
        refusal: versionConflict(
          options.baseVersion,
          current.version,
          options.token && this.changedSince(current, options.token.version),
        ),
      };
    }
    const read = options.token && this.checkReviewToken(current, options.token);
    if (read && "refusal" in read) return read;
    const version = current.version + 1;
    const sectionsJson = JSON.stringify(redactedSections.value);
    const versionId = this.insertVersion(
      current,
      version,
      redactedTitle.value,
      sectionsJson,
      author,
      options.idempotencyKey,
      now,
      read?.readStart,
    );
    settleRequests(this.db, current.id, options.seen, versionId);
    // sourced_through is the save time; a Web edit is the user's own check, so its sections keep that default.
    // An Agent write sets each section's baseline from its read (`readBaseline`); with no read behind it, C′ = C
    // or unknown (`carriedSections`).
    const revision = currentDataRevision(this.db);
    const whole = (baseline: string, k: number) => ({
      baselines: sections.map((): string | null => baseline),
      marks: sections.map((): SectionMark => ({ k, stale: [] })),
    });
    const fromRead = (claimed: CheckedReviewToken) => {
      const stored = citingSections(current);
      const k = Math.min(claimed.readRevision, revision);
      // The read showed none of them, and any source may need a check in one it did not show.
      if (stored === "unreadable")
        return {
          baselines: redactedSections.value.map(() => null),
          marks: redactedSections.value.map((section): SectionMark => ({ k, stale: citedSessionIds([section]) })),
        };
      const unread = this.unreadSources(current, maskedHeadings(stored, claimed.hidden));
      const stale = readStale(stored, redactedSections.value, unread);
      const shown = readBaseline(claimed.readAt, now);
      const unshown = unknownUnread(stored, current.sourced_through, claimed.hidden) ? null : shown;
      return {
        baselines: stale.map((ids) => (ids.length > 0 ? unshown : shown)),
        marks: stale.map((ids): SectionMark => ({ k, stale: ids })),
      };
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
           SET title = ?, sections_json = ?, version = ?, sourced_through = ?, last_author = ?,
               updated_at = ?, checked_through_session_id = NULL, source_marks_json = ?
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
        current.id,
      );
    const held = this.progressOfVersion(current, read, redactedSections.value, {
      now,
      byWeb: author === "web",
      keepReviewedPoint: options.keepReviewedPoint === true,
    });
    return {
      redactions: combineRedactionSummaries(redactedTitle.redactions, redactedSections.redactions),
      ...(read ? { read } : {}),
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
    const was = citingSections(before);
    // What nobody can read names no Session that the edit judged.
    const judged = new Set(was === "unreadable" ? [] : citedSessionIds(was));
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
        `SELECT id, title, completed_at, checkout, work_summary_json FROM ${LIVE_SESSIONS_OF_PROJECT}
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
    const { shown, readStart, ...budgeted } = this.newestSessions(row.project_id);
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
    return {
      ...budgeted,
      left: row.version === 0 ? {} : { older: readableSessions(this.db, row.project_id, read.kept) - shown.length },
      through: delivered && newestKey ? newestKey : (position ?? { completedAt: "" }),
      ...(row.version === 0 && readStart ? { readStart } : {}),
      ...readClaim(row.reviewed_through_revision, late, unlisted === -1 ? listable.length : unlisted),
      shownRows: [...shown].reverse(),
    };
  }

  /**
   * The newest Sessions in the budget, or the newest before one, newest first in `shown` and after the ones listed
   * `first`. `readStart` is the oldest of them, `before` when the first ones left no room, or the start when none is
   * older; a read that showed nothing of something has none.
   */
  private newestSessions(
    projectId: string,
    before?: CoveragePoint,
    first: readonly ContextSessionRow[] = [],
  ): Pick<ContextSessions, "sessions" | "readStart"> & { shown: ContextSessionRow[] } {
    const rows = this.db
      .prepare(
        `SELECT id, title, completed_at, checkout, work_summary_json FROM ${LIVE_SESSIONS_OF_PROJECT}
         WHERE ${READABLE_SESSIONS} ${before ? "AND completed_at <= ? AND (completed_at < ? OR id < ?)" : ""}
         ORDER BY completed_at DESC, id DESC
         LIMIT ?`,
      )
      .all(
        projectId,
        ...(before ? [before.completedAt, before.completedAt, before.id ?? null] : []),
        CONTEXT_SESSION_LIMIT + 1,
      ) as ContextSessionRow[];
    const listable = [...first, ...rows];
    const { sessions, ...budgeted } = this.budgetSessions(
      listable.slice(0, CONTEXT_SESSION_LIMIT).map((session) => ({ row: session })),
    );
    const shown = budgeted.shown.map(({ row }) => row);
    const oldest = shown.slice(first.length).at(-1);
    const all = listable.length === shown.length;
    const readStart = all ? { completedAt: "" } : oldest ? { completedAt: oldest.completed_at, id: oldest.id } : before;
    return { sessions, shown, ...(readStart ? { readStart } : {}) };
  }

  /**
   * The readable Sessions from `start` on whose last change here is after `revision`, by that change. Cost: the Sessions
   * from `start` on.
   */
  private movedOrChanged(projectId: string, start: CoveragePoint, revision: number): ChangedSession[] {
    return this.db
      .prepare(
        `SELECT id, completed_at, receipt_revision, ${CHANGED_REVISION_SQL("sessions")} AS changed
         FROM ${throughIndex("idx_sessions_readable", "sessions")}
         WHERE ${READABLE_SESSIONS} AND completed_at >= ? AND (completed_at > ? OR id >= ?) AND changed > ?
         ORDER BY changed, id`,
      )
      .all(projectId, start.completedAt, start.completedAt, start.id ?? null, revision) as unknown as ChangedSession[];
  }

  private budgetSessions(
    entries: readonly ContextSessionEntry[],
    seen: ReadonlySet<string> = new Set(),
  ): BudgetedSessions {
    let stubbed = false;
    let budget = CONTEXT_CHAR_BUDGET;
    const sessions: PageSession[] = [];
    const shown: ContextSessionEntry[] = [];
    for (const entry of entries) {
      const { row, reasons } = entry;
      const session = previewOrStub(row, reasons, seen);
      const isStub = "previewSeen" in session;
      const size = budgetedLength(session);
      if (size > budget) break;
      budget -= size;
      sessions.push(session);
      shown.push(entry);
      stubbed ||= isStub;
    }
    return { sessions, shown, stubbed };
  }

  private reviewSessions(sources: ReviewSources, counts: PageCounts, seen?: ReadonlySet<string>): ContextSessions {
    const { after, changedRows, late, reviewedRevision } = sources;
    const { late: shownLate, fresh: shownNew } = listedPrefix(sources);
    const shownIds = new Set([...shownLate, ...shownNew].map((session) => session.id));
    const changedIds = new Set(changedRows.map((session) => session.id));
    const changedOnly = changedRows.filter((session) => !shownIds.has(session.id));
    const budgeted = this.budgetSessions(
      [
        ...changedOnly.map((session): ContextSessionEntry => ({ row: session, reasons: ["source_changed"] })),
        ...shownLate.map((session): ContextSessionEntry => ({
          row: session,
          reasons: changedIds.has(session.id) ? ["late", "source_changed"] : ["late"],
        })),
        ...shownNew.map((session): ContextSessionEntry => ({
          row: session,
          reasons: changedIds.has(session.id) ? ["new", "source_changed"] : ["new"],
        })),
      ],
      seen,
    );
    // New Sessions come last, oldest first, and the budget keeps a prefix, so the last one shown is the coverage.
    const budgetedNew = budgeted.shown.filter(({ reasons }) => reasons?.includes("new")).map(({ row }) => row);
    const last = budgetedNew.at(-1);
    const accountedLate = budgeted.shown.filter(({ reasons }) => reasons?.includes("late")).length;
    return {
      sessions: budgeted.sessions,
      left: {
        waiting: counts.after + counts.late - budgetedNew.length - accountedLate,
        changedSources: Math.max(0, changedOnly.length - budgeted.shown.length),
      },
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
        ...this.sessionContext(
          row,
          { ...page, ...read.origin },
          "full",
          sessions,
          this.notListed(row, sessions, read),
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
    const sessions = this.reviewSessions(sources, read.counts, seen.ids);
    return {
      ...this.sessionContext(
        row,
        { ...page, ...read.origin },
        "review",
        sessions,
        this.notListed(row, sessions, read),
        read,
        this.shownWindow(row.project_id, sessions.shownRows),
      ),
      ...(seen.warning ? { warnings: [seen.warning] } : {}),
      ...nearLimitFields(limits),
      ...hint,
    };
  }

  /**
   * What the reads before left of a page never written. With s the oldest Session they reached, c the revision they
   * showed the Sessions from s on through, and `changed` a Session's last change here,
   *
   *   readable = {key >= s ∧ changed <= c} + {key >= s ∧ changed > c} + {key < s} = shown + left
   *
   * at every moment: whatever moves a Session, or makes it readable, moves `changed`. This read lists the second part by
   * its changes, so c follows what fits, then the third from the newest. The new token vouches for all the reads as
   * one: it keeps the point and the newest Session of the first.
   */
  private continuedContext(
    row: PageRow,
    page: KnowledgePageRecord,
    cursor: string,
    hint: { emptyPageHint?: string },
    read: ContextRead,
  ): KnowledgePageContext | KnowledgePageReadCursorRefusal {
    if (row.version > 0) return READ_CURSOR_REFUSALS.written;
    const token = decodeReviewToken(cursor);
    const before =
      token?.pageRef === tokenRef(row.id)
        ? this.checkReviewToken(row, token, { versionId: read.versionId })
        : undefined;
    if (!before || "refusal" in before || !before.readStart || before.revision === undefined)
      return READ_CURSOR_REFUSALS.anotherRead;
    const changed = this.movedOrChanged(row.project_id, before.readStart, before.shownThrough);
    if (before.readStart.id === undefined && changed.length === 0) return READ_CURSOR_REFUSALS.nothingOlder;
    const listed = this.contextRows(row.project_id, idsOf(changed.slice(0, CONTEXT_SESSION_LIMIT)));
    const { shown, ...budgeted } = this.newestSessions(row.project_id, before.readStart, listed);
    const next = changed[shown.length];
    const sessions = {
      ...before,
      ...budgeted,
      left: {},
      revision: before.revision,
      shownThrough: next ? next.changed - 1 : read.revision,
      shownRows: shown.slice(listed.length).reverse(),
    };
    return {
      ...this.sessionContext(
        row,
        { ...page, ...read.origin },
        "full",
        sessions,
        this.notListed(row, sessions, read, "next older"),
        { at: before.readAt, revision: before.readRevision, basis: before.basis, versionId: read.versionId },
        this.shownWindow(row.project_id, sessions.shownRows),
      ),
      ...hint,
    };
  }

  private sessionContext(
    row: PageRow,
    page: KnowledgePageRecord,
    mode: KnowledgePageContext["mode"],
    sessions: ContextSessions,
    notListed: KnowledgePageNotListed | undefined,
    point: ReadPoint,
    window?: ShownWindow,
  ): KnowledgePageContext {
    const { through, given, readStart, revision, shownThrough, unreturned } = sessions;
    const read = {
      through,
      given,
      readStart,
      revision,
      shownThrough,
      unreturned,
      readAt: point.at,
      readRevision: point.revision,
      basis: point.basis,
      requests: shownRequestRefs(row.pending_requests_json),
      window,
    };
    const reviewToken = this.issueReviewToken(row, read, point.versionId);
    return pageContext(page, mode, sessions.sessions, notListed, reviewToken);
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
      versionRef: this.versionRef(versionId),
      questionDigest: digest,
      basis: read.basis ?? this.currentBasisDigest(row, readPageBasis(this.db, row.project_id, citingSections(row))),
    });
  }

  /**
   * What a token says of the content it read: the version, in this database. A copy of the page in another database,
   * or in a restored one, is another content even under the same version id.
   */
  private versionRef(versionId: string): string {
    return digest16(`${readConnectionDatabaseId(this.db)}\n${versionId}`);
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
   * page can have given. A replay skips the content, which its own save changed. Call it in the write transaction, or with
   * the current version's id of the caller's snapshot.
   */
  private checkReviewToken(
    row: PageRow,
    token: ReviewTokenContent,
    { replay = false, versionId }: { replay?: boolean; versionId?: string } = {},
  ): CheckedReviewToken | { refusal: ReviewTokenRefusal } {
    if (!replay && token.versionRef !== this.versionRef(versionId ?? this.currentVersion(row).versionId))
      return { refusal: CONTENT_CHANGED_RESULT };
    if (token.questionDigest !== questionDigest(row)) return { refusal: QUESTION_CHANGED_RESULT };
    const through =
      this.readPoint(row, token.through) ??
      // The page moved off a Session deleted since: nothing moves for a stale token, so its position claims nothing.
      // A page never written has moved off nothing.
      (row.version > 0 && this.isStale(row, token, readPageBasis(this.db, row.project_id, citingSections(row)))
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
      shownThrough: token.shownThrough ?? token.readRevision,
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

  /**
   * The readable Sessions before `start`, or all of them when a read showed none of them and so has no start: those of
   * the project less those from `start` on, which a read showed. Cost: those shown, while the kept state is current.
   */
  private unreadBefore(projectId: string, start: CoveragePoint | undefined, kept?: boolean): number {
    if (start && start.id === undefined) return 0;
    const readable = readableSessions(this.db, projectId, kept);
    if (!start) return readable;
    const own = this.db.prepare(`SELECT 1 FROM sessions WHERE id = ? AND completed_at = ? AND ${READABLE_SESSIONS}`);
    const at = own.get(start.id!, start.completedAt, projectId) ? 1 : 0;
    return readable - countReadable(this.db, projectId, start) - at;
  }

  private notListed(
    row: PageRow,
    {
      sessions,
      left,
      readStart,
      shownThrough,
    }: Pick<ContextSessions, "sessions" | "left" | "readStart" | "shownThrough">,
    read: ContextRead,
    which: "newest" | "next older" = "newest",
  ): KnowledgePageNotListed | undefined {
    const counts: Omit<KnowledgePageNotListed, "notes"> = Object.fromEntries(
      Object.entries(left).filter(([, count]) => count > 0),
    );
    const notes = leftNotes(left);
    if (row.version > 0) {
      const count = read.counts.apart;
      const { evidence } = read.now;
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
      const older = this.unreadBefore(row.project_id, readStart, read.kept);
      const changed =
        readStart && shownThrough !== undefined
          ? this.movedOrChanged(row.project_id, readStart, shownThrough).length
          : 0;
      if (older + changed > 0) {
        counts.unreadHistory = older + changed;
        const left = [`${older} older ones`, ...(changed > 0 ? [`${changed} that changed since the first read`] : [])];
        notes.push(
          `This page has never been written. This read shows the ${which} ${sessions.length} Sessions; ${left.join(" and ")} are not shown. To read on, call again with this reviewToken as cursor, and save with the last reviewToken. What you do not read stays unread history after you save: not read, and not counted as new data.`,
        );
      }
    }
    return notes.length > 0 ? { ...counts, notes } : undefined;
  }

  /**
   * The receipt of a first version says once what its read left out: the Sessions before its start, and those at or
   * before the saved position that changed since it showed them or moved there unshown. One after the position is new,
   * and one received since the read (`e > r`) is late. `saved` is the row after the save.
   */
  private firstVersionUnread(before: PageRow, saved: PageRow, read: FirstRead | undefined): number {
    if (before.version > 0 || !read?.readStart) return 0;
    const { readStart, shownThrough } = read;
    return runReadTransaction(this.db, () => {
      const position = this.reviewedPoint(saved);
      const passed = this.movedOrChanged(before.project_id, readStart, shownThrough).filter(
        ({ id, completed_at: completedAt, receipt_revision: e }) =>
          e <= saved.reviewed_through_revision && notAfter({ completedAt, id }, position),
      );
      return this.unreadBefore(before.project_id, readStart) + passed.length;
    });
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
    const { after, changedRows, late, reviewedRevision } = sources;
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
    const { late: consideredLate, fresh } = listedPrefix(sources);
    const considered = [...consideredLate, ...fresh];
    const consideredIds = new Set(considered.map((session) => session.id));
    const lateIds = new Set(consideredLate.map((session) => session.id));
    const changedIds = new Set(changedRows.map((session) => session.id));
    const { mapped, unread } = this.newSessionSections(row.project_id, page.sections, considered);

    const changedOnly = changedRows.filter((session) => !consideredIds.has(session.id));
    let budget = CONTEXT_CHAR_BUDGET;
    let unmappedBudget = UNMAPPED_SESSION_CHAR_BUDGET;
    const sessions: PageSession[] = [];
    const shownNewRows: ContextSessionRow[] = [];
    let stubbed = false;
    const unmappedSessions: KnowledgePageReviewContext["unmappedSessions"] = [];
    for (const session of changedOnly) {
      const preview = sessionPreview(session, ["source_changed"]);
      const size = budgetedLength(preview);
      if (size > budget) break;
      budget -= size;
      sessions.push(preview);
    }
    const changedSourcesLeft = changedOnly.length - sessions.length;
    const accounted: ContextSessionRow[] = [];
    if (changedSourcesLeft === 0) {
      for (const session of considered) {
        if (mapped.has(session.id) || changedIds.has(session.id)) {
          const kind = lateIds.has(session.id) ? "late" : "new";
          const preview = previewOrStub(session, changedIds.has(session.id) ? [kind, "source_changed"] : [kind], seen);
          const size = budgetedLength(preview);
          if (size > budget) break;
          budget -= size;
          sessions.push(preview);
          if ("previewSeen" in preview) stubbed = true;
          else if (kind === "new") shownNewRows.push(session);
        } else {
          const listed = {
            id: session.id,
            title: session.title,
            completedAt: session.completed_at,
            checkout: storedSource(session.checkout),
            ...(unread.has(session.id) ? { unreadable: ["changedFiles" as const] } : {}),
          };
          const size = budgetedLength(listed);
          if (size > unmappedBudget) break;
          unmappedBudget -= size;
          unmappedSessions.push(listed);
        }
        accounted.push(session);
      }
    }
    const waiting = read.counts.after + read.counts.late - accounted.length;
    const notListed = this.notListed(row, { sessions, left: { waiting, changedSources: changedSourcesLeft } }, read);

    const newBySection = sessionsBySection(accounted, mapped, lateIds);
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
    const reviewToken = this.issueReviewToken(
      row,
      { through: after, given, ...claim, readAt: read.at, readRevision: read.revision, basis: read.basis },
      read.versionId,
    );
    const result: KnowledgePageReviewContext = {
      ...base,
      ...(unread.size > 0 ? { unreadable: ["changedFiles"] } : {}),
      ...(notListed ? { notListed } : {}),
      reviewToken,
      review: sections.length > 0 ? "sections" : unmappedSessions.length > 0 ? "new_sessions" : "none",
      sections,
      otherSections,
      sessions,
      unmappedSessions,
      ...(lastAccounted ? { checkedThroughCandidate: lastAccounted.id } : {}),
      completeness: contextCompleteness(notListed, sessions.length + unmappedSessions.length, reviewToken),
    };
    const sectionChars = sections.reduce((total, section) => total + section.content.length, 0);
    const fullLength = (whole: KnowledgePageRecord) =>
      JSON.stringify(
        this.sessionContext(row, whole, "review", this.reviewSessions(sources, read.counts, seen), notListed, read),
      ).length;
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
    return (read.sources ??= {
      after,
      newRows: this.newSessionRows(row.project_id, after),
      changedRows: this.changedSourceRows(row.project_id, page),
      late: this.lateOfRead(row, read),
      reviewedRevision: row.reviewed_through_revision,
    });
  }

  private lateOfRead(row: PageRow, read: ContextRead): LateSessions {
    return (read.late ??=
      read.counts.late === 0
        ? { returned: [], rows: [], coveredThrough: read.revision, cut: false }
        : this.lateSessions(row, this.reviewedPoint(row), read.revision, read.now));
  }

  /** The Sessions before the position that a read lists: those that came back, then the arrivals. */
  private lateSessions(
    row: PageRow,
    after: CoveragePoint,
    readRevision: number,
    now: PageBasis,
    sessionsByProject?: Map<string, ProgressSession[]>,
  ): LateSessions {
    const returned = this.returnedSessions(row, now.basis, sessionsByProject).map((session) => session.id);
    return {
      returned: this.contextRows(row.project_id, returned),
      ...this.arrivedSessions(row, after, readRevision, now),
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
    const { range, rangeValues, related, relatedValues } = arrivalFilter(
      { projectId: row.project_id, reviewedRevision: row.reviewed_through_revision },
      after,
      readRevision,
      now.basis,
    );
    const candidates = this.db
      .prepare(
        `SELECT s.id, s.title, s.completed_at, s.checkout, s.work_summary_json, s.receipt_revision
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
            `SELECT s.id, s.title, s.completed_at, s.checkout, s.work_summary_json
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
        `SELECT id, title, completed_at, checkout, work_summary_json FROM ${LIVE_SESSIONS_OF_PROJECT}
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
        `SELECT s.id, s.title, s.completed_at, s.checkout, s.work_summary_json
         FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ?
         ORDER BY s.completed_at ASC, s.id ASC`,
      )
      .all(idListJson(changedIds), projectId) as ContextSessionRow[];
  }

  /** The files each Session lists; one whose list nobody can read is added to `unread`. */
  private filesOfSessions(
    projectId: string,
    ids: readonly string[],
    unread: Set<string>,
  ): Map<string, ReadonlySet<string>> {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.changed_files_json
         FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ?`,
      )
      .all(idListJson(ids), projectId) as Array<{ id: string; changed_files_json: string }>;
    return new Map(
      rows.map(({ id, changed_files_json: json }) => {
        const { files, unreadable } = readChangedFiles(json);
        if (unreadable) unread.add(id);
        return [id, new Set(files)];
      }),
    );
  }

  private newSessionSections(
    projectId: string,
    sections: readonly KnowledgePageSection[],
    newRows: readonly ContextSessionRow[],
  ): NewSessionSections {
    const result: NewSessionSections = { mapped: new Map(), unread: new Set() };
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
    const filesById = this.filesOfSessions(
      projectId,
      [...newRows.map((session) => session.id), ...sectionsByCited.keys()],
      result.unread,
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
      if (best.length > 0) result.mapped.set(session.id, new Map(best.map(([index, entry]) => [index, entry.reasons])));
    }
    return result;
  }
}
