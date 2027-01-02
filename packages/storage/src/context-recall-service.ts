import type { BesideRead } from "./projector/read-gate.js";
import type { HintAnswer } from "./hotspot-repository.js";
import type { DatabaseSync } from "node:sqlite";
import type {
  AgentContextQueryResult,
  ContextOmission,
  ContextOutstandingItem,
  ContextQueryResult,
  ContextResult,
  ContextSupplementIndicator,
  ContextSupplementReason,
  KnowledgeCandidateRequest,
  KnowledgePageDigest,
  KnowledgePageRecord,
  KnowledgePageReviewSection,
  KnowledgePageSection,
  KnowledgePageUnreadable,
  KnowledgeCandidateBacklogCounts,
  KnowledgeDigest,
  KnowledgeQuery,
  KnowledgeQueryResult,
  KnowledgeRecord,
  KnowledgeSkippedResult,
  MetadataBackfillPreviewResult,
  MetadataBackfillRequest,
  OutstandingCleanupRequestListResult,
  OutstandingCleanupRequestQuery,
  OutstandingItem,
  PolicyDecision,
  ProjectRecord,
  ProjectScopedItem,
  RecallHit,
  DateRange,
  RecallInput,
  RecallQueryResult,
  RelevantContext,
  RelatedOutstandingItems,
  ContextRelatedOutstandingItems,
  RelevantDecisionDigest,
  RelevantKnowledgePageDigest,
  ReportSynthesisRequest,
  SearchQueryResult,
  SearchResult,
  SkippedResult,
  WorkPosition,
  WorkSessionRecord,
  Completeness,
  PendingCompleteness,
  ScanCompleteness,
} from "@work-intelligence/core";
import {
  CALENDAR_RANGE_RULES,
  COMPLETE,
  combineCompleteness,
  isCalendarRangeIssue,
  readingZone,
  resolveCalendarRange,
  shownProject,
  foldForSearch,
  missingTerms,
  withShownProjectName,
  type CalendarRange,
  type CalendarRangeIssue,
} from "@work-intelligence/core";
import { serverClock, sliceWholeCharacters } from "@work-intelligence/shared";
import type {
  ContextPending,
  ContextPendingInput,
  OutstandingItemFocus,
  RelatedPending,
} from "./outstanding-item-service.js";
import {
  DIGEST_ITEM_LENGTH,
  DIGEST_KNOWLEDGE_LENGTH,
  DIGEST_SUMMARY_LENGTH,
  toKnowledgeDigest,
  toSessionDigest,
} from "./digest.js";
import type { SessionListOptions } from "./session-repository.js";
import type { RankedMatches, RecallComputation, SearchRepository } from "./search-repository.js";
import { windowExcerpt } from "./excerpt-window.js";
import { prepared } from "./prepared-statements.js";
import { columnsOf, marksOf, readFields } from "./stored-fields.js";
import {
  LINK_READ_RANGES,
  linkCandidates,
  readBounded,
  type LinkCandidate,
  type ReadMeter,
} from "./query/link-candidates.js";
import { windowHit } from "./query/scan-window.js";
import { byIdList, GIVEN_PROJECT_TRACKED_SQL, idListJson } from "./query/single-candidate.js";
import { newestTested } from "./query/session-order.js";
import { agentContext } from "./context-agent-form.js";
import { listedItemIds, openItemsShownUnder, PENDING_COLUMN_SIZE, PendingColumn } from "./context-pending-column.js";
import { CJK_CLASS, parseQueryWords } from "./search-text.js";
import { isFlagged, staleFlags, type StaleFlags } from "./stale-flags.js";
import { weighTaskPaths, type InferredPathSource } from "./inferred-task-paths.js";
import type { KnowledgePageText } from "./knowledge-context-pages.js";
import { limitKnowledgePageReviewSections, type KnowledgePageDigests } from "./knowledge-page-digest.js";
import type { KnowledgePageList } from "./knowledge-page-list.js";
import { projectAsAsked, refusal } from "./policy-helper.js";
import { SessionSources } from "./session-source.js";
import { CELLS } from "./stored-cells.js";
import { storedCaseSql } from "./stored-cell-sql.js";

const RECENT_DECISION_LIMIT = 12;
/** A Session with decisions, or one that may have some, so that the answer names it. */
const MAY_HAVE_DECISIONS_SQL = storedCaseSql("s.work_summary_json", CELLS.sessions.work_summary_json, {
  value: "json_array_length(s.work_summary_json, '$.decisions') > 0",
  absent: "0",
  unreadable: "1",
});
const RECENT_KNOWLEDGE_LIMIT = 12;
const RELEVANT_LIMIT = 5;
// Chinese tasks have no word breaks, so pages match on character pairs; one shared pair is common wording.
const PAGE_PAIR_MATCH_MINIMUM = 2;
const KNOWLEDGE_HINT_TASK_ONLY =
  "No Knowledge text matched this task; pass `paths` (the files you will change) or `projectRoot` to look up Knowledge by file scope. This does not mean no Knowledge applies.";
const KNOWLEDGE_HINT_TASK_ONLY_SCOPED =
  "No Knowledge text matched this task; pass `paths` (the files you will change) to look up Knowledge by file scope. This does not mean no Knowledge applies.";
const KNOWLEDGE_HINT_PATHS =
  "No Knowledge has appliesTo or references covering these paths, and none matched the task text. Knowledge recorded without appliesTo can still apply: read recentKnowledge or search with work_search_knowledge.";
const CONTEXT_SUPPLEMENT_SOURCE_LIMIT = 3;
const CONTEXT_SUPPLEMENT_ITEMS_PER_SOURCE = 2;
const CONTEXT_SUPPLEMENT_LIMIT = 4;
const RECALL_DEFAULT_LIMIT = 8;
const RECALL_MAX_LIMIT = 30;
const SEARCH_LIMIT = 20;
/** Before recentDecisions listed a Session's title once, the no-focus budget was this. */
const CONTEXT_DEFAULT_BUDGET_CHARS = 15_800;
/** The no-focus budget gives back what listing the title once saved, down to this floor. */
const CONTEXT_DEFAULT_BUDGET_FLOOR_CHARS = 15_000;
const CONTEXT_TASK_BUDGET_CHARS = 9_800;
const CONTEXT_OMITTED_ID_LIMIT = 3;
const CONTEXT_OMITTED_PATH_ENTRY_LIMIT = 5;
const CONTEXT_PATH_ENTRY_TITLE_CHARS = 60;
const CONTEXT_PATH_ENTRY_SHORT_TITLE_CHARS = 24;
const CONTEXT_CONVENTIONS_READ_WITH = "work_get_knowledge_history (view current)";
const CONTEXT_CONVENTIONS_BLOCK_CHARS = 700;
const CONTEXT_CONVENTION_ID_CHARS = 64;
const CONTEXT_PATH_ENTRY_PATH_CHARS = 100;
const PATH_KNOWLEDGE_READ_WITH = "work_get_file_history/work_search_knowledge";
const DEFAULT_KNOWLEDGE_READ_WITH = "work_search_knowledge";
const RANKED_BEYOND_REASON = "超出相關 Knowledge 上限";
/** One read reaches at most 30 of a type; past that only a narrower question does, so the pointer says both. */
const matchedReadWith = (type: "session" | "knowledge"): string =>
  `work_recall types ["${type}"], limit ${RECALL_MAX_LIMIT}; for more, use more specific words or a from/to range`;
const MATCHED_LISTS = [
  { type: "session", section: "relevant.sessions", readWith: matchedReadWith("session") },
  { type: "knowledge", section: "relevant.knowledge", readWith: matchedReadWith("knowledge") },
] as const;
/** Lists the fit only takes whole items from: an item's length is worked out once, not at every step. */
const WHOLE_ITEM_LISTS = ["knowledgePages", "recentDecisions"] as const;
const itemLengths = new WeakMap<object, number>();
const DUPLICATE_REASON_PREFIX = "已列於";
const CONTEXT_RECENT_SESSION_FLOOR = 3;
const CONTEXT_PAGE_SECTION_LIMIT = 5;
const CONTEXT_REVIEW_SOURCE_LIMIT = 8;
const CONTEXT_SOURCE_SESSION_LIMIT = 8;
const PAGE_BUDGET_REASON = "預算限制：較低優先頁面";
/** Whether its words match is not known, so it is never said not to be relevant. */
const PAGE_UNREADABLE_REASON = "章節讀不出來，無法判斷是否相關；用 readWith 讀取";
const CONTEXT_OUTSTANDING_ITEM_TEXT_LENGTH = 500;
const CONTEXT_PAGE_SECTION_CHARS = 500;
const CONTEXT_EXCERPT_CHARS = 240;
const RELATED_OUTSTANDING_HINT =
  "仍未處理：逐項讀來源核對（possiblyDone 表示與本次提到同一 issue 或版本，優先核對）；本次工作已直接驗證完成的，於 finalize 的 resolvedOutstandingItemIds 或 finalize 後以一次 work_resolve_outstanding_items 批次結案（本 Session 為依據）；被本次 nextSteps 取代才標記不再需要；無法確認就保留。";
const POSSIBLE_DUPLICATE_HINT =
  "possibleDuplicateOf 是本次 nextSteps 的索引（0 起算）：該未結項與那一步提到同一 issue，多半是重複。確認本次 nextSteps 已取代它，就以 supersededOutstandingItemIds 標記（finalize 或 work_resolve_outstanding_items）。";
const RECALL_EXCERPT_CHARS = 110;
const CONTINUED_OUTSTANDING_ITEM_LIMIT = 10;

export type ContextFocus = { task?: string; paths?: string[]; linkedSessionIds?: string[] };

type MetadataBackfillTotals = Extract<MetadataBackfillPreviewResult, { outcome: "backfill_preview" }>["totals"];

interface OmittedItem extends StaleFlags {
  id: string;
  reason: string;
  unreadable?: KnowledgePageUnreadable[];
  pathKnowledge?: Pick<PathKnowledge, "title" | "path" | "rank">;
}

interface PathKnowledge extends StaleFlags {
  id: string;
  title: string;
  path: string;
  rank: number;
}

interface ContextRecallStoreReader {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  /** The tracked projects, newest update first: the only projects a context without a project root lists. */
  listTrackedProjects(): ProjectRecord[];
  listSessions(options: SessionListOptions): WorkSessionRecord[];
  getSessionById(sessionId: string): WorkSessionRecord | undefined;
  getProjectById(projectId: string): ProjectRecord | undefined;
  appliedKnowledgeIdsBySessions(sessionIds: readonly string[]): Map<string, string[]>;
  getKnowledgeWithTrustMany(knowledgeIds: string[], scans: PendingCompleteness[]): Map<string, KnowledgeRecord>;
  searchKnowledge(options: KnowledgeQuery): KnowledgeQueryResult | KnowledgeSkippedResult;
  listOpenReportSynthesisRequests(projectId: string | undefined, limit: number): ReportSynthesisRequest[];
  listOpenMetadataBackfillRequests(projectId: string | undefined, limit: number): MetadataBackfillRequest[];
  listOutstandingCleanupRequests(options: OutstandingCleanupRequestQuery): OutstandingCleanupRequestListResult;
  previewMetadataBackfill(options: { projectRoot?: string; limit?: number }): MetadataBackfillPreviewResult;
  countMetadataBackfillFollowUps(options: { projectRoot?: string }): MetadataBackfillTotals | undefined;
  openKnowledgeCandidateRequests(projectId?: string): KnowledgeCandidateRequest[];
  knowledgeCandidateBacklog(projectId: string): KnowledgeCandidateBacklogCounts | undefined;
  countPendingAgentDecisions(projectId?: string): number;
  projectConventions(projectId: string): Array<{ id: string; title: string; forked?: true }>;
  knowledgePageDigests(projectId: string): KnowledgePageDigests;
  knowledgePageTexts(projectId?: string): KnowledgePageText[];
  knowledgePageRecords(ids: readonly string[]): ReadonlyMap<string, KnowledgePageRecord>;
  pendingKnowledgePages(projectId?: string): ReturnType<KnowledgePageList["pendingRequests"]>;
  contextPendingItems(input: ContextPendingInput): ContextPending;
  pendingOutstandingItemsForSessions(sessionIds: readonly string[]): OutstandingItem[];
  hasPendingOutstandingItems(projectId: string, excludeSourceSessionId?: string): boolean;
  relatedPendingOutstandingItems(input: OutstandingItemFocus): RelatedPending;
  hotspotHints(projectId: string, paths: readonly string[]): BesideRead<HintAnswer>;
  withSharedReads<T>(read: () => T): T;
}

function truncateAtSentenceBoundary(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  const prefix = sliceWholeCharacters(text, 0, Math.max(0, limit - 1));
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

function shortenTitle(title: string, limit: number): string {
  const points = Array.from(title);
  return points.length <= limit
    ? title
    : `${points
        .slice(0, limit - 1)
        .join("")
        .trimEnd()}…`;
}

function contextTerms(focus: ContextFocus): string[] {
  const text = foldForSearch([focus.task, ...(focus.paths ?? [])].filter(Boolean).join(" "));
  const ignored = new Set(["apps", "packages", "tests", "src", "dist", "test", "spec", "the", "and", "for"]);
  return [...new Set(text.match(/[\p{L}\p{M}\p{N}_-]+/gu) ?? [])].filter(
    (term) => term.length > 1 && !ignored.has(term),
  );
}

const CJK_PAIR = new RegExp(`^[${CJK_CLASS}]{2}$`, "u");

function taskPairTerms(focus: ContextFocus, exact: readonly string[]): string[] {
  const known = new Set(exact);
  return [
    ...new Set(parseQueryWords(focus.task ?? "").flatMap((word) => word.terms.filter((term) => CJK_PAIR.test(term)))),
  ].filter((term) => !known.has(term));
}

function matchCount(text: string, terms: readonly string[]): number {
  return terms.length - missingTerms(terms, [text]).length;
}

function hasFocus(focus: ContextFocus): boolean {
  return Boolean(focus.task?.trim() || (focus.paths ?? []).some((path) => path.trim()));
}

/**
 * Characters the recent decisions no longer repeat: each decision after a Session's first would have carried the
 * Session's title and completion time. Without a focus the budget shrinks by this much (to a floor), so the space the
 * dedupe frees is not refilled and a project whose Sessions hold one decision each keeps what it kept before.
 */
function dedupedDecisionHeaderChars(decisions: RelevantDecisionDigest[]): number {
  let saved = 0;
  let header = 0;
  for (const decision of decisions) {
    if (decision.sessionTitle !== undefined) {
      header =
        `,"sessionTitle":${JSON.stringify(decision.sessionTitle)},"completedAt":${JSON.stringify(decision.completedAt)}`
          .length;
    } else {
      saved += header;
    }
  }
  return saved;
}

/** After a filter, the first remaining decision of each Session carries its title and time again, and only that one. */
function rehead(
  decisions: RelevantDecisionDigest[],
  headers: ReadonlyMap<string, Pick<RelevantDecisionDigest, "sessionTitle" | "completedAt">>,
): RelevantDecisionDigest[] {
  const seen = new Set<string>();
  return decisions.map(({ sessionId, sessionTitle: _title, completedAt: _completedAt, ...rest }) => {
    const header = seen.has(sessionId) ? undefined : headers.get(sessionId);
    seen.add(sessionId);
    return { sessionId, ...header, ...rest };
  });
}

/** The decisions of a stored summary, or that nobody can read them. */
function decisionDigests(
  { sessionId, ...header }: Required<Pick<RelevantDecisionDigest, "sessionId" | "sessionTitle" | "completedAt">>,
  summary: { decisions?: readonly string[]; unreadable: boolean },
): RelevantDecisionDigest[] {
  if (summary.unreadable) return [{ sessionId, ...header, text: "", unreadable: true }];
  return (summary.decisions ?? [])
    .filter((text) => text.trim().length > 0)
    .map((text, index) => {
      const bounded = truncateAtSentenceBoundary(text, DIGEST_ITEM_LENGTH);
      return {
        sessionId,
        // Trimming drops from the end, so the first decision of a Session, which carries its title, stays.
        ...(index === 0 ? header : {}),
        text: bounded.text,
        ...(bounded.truncated ? { truncated: true } : {}),
      };
    });
}

function withoutProjectFields<T extends { projectId: string; projectName?: string }>(item: T): ProjectScopedItem<T> {
  const { projectId: _projectId, projectName: _projectName, ...rest } = item;
  return rest;
}

const CONVENTION_POINTER_SECTIONS: ReadonlySet<string> = new Set([
  "recentKnowledge",
  "relevant.knowledge",
  "relevant.supplements",
]);

/** The sections whose entries are Sessions: the only ids a link read can hand back. */
const SESSION_SECTIONS: ReadonlySet<string> = new Set(["relevant.sessions", "recentSessions", "recentDecisions"]);

/** The ids each context left out, with the section each was left out of. */
const omittedIdsByContext = new WeakMap<ContextResult, Map<string, string>>();

type MatchedType = (typeof MATCHED_LISTS)[number]["type"];
type ContextOmissionEntry = NonNullable<ContextOmission["entries"]>[number];

/** All the matches behind a context's two relevant lists. */
interface Matched {
  matches: RankedMatches;
  approximate: boolean;
}

const matchedByRelevant = new WeakMap<RelevantContext, Matched>();

/** Not every fact was read, or not every query word searched: a count of matches may be off. */
function isApproximate(read: Pick<RecallComputation, "completeness" | "termHitsTruncated">): boolean {
  return read.completeness.state !== "complete" || read.termHitsTruncated === true;
}

/** The matches that are not shown, and the "high" ones among them: O(shown), however many match. */
function leftOut(
  matches: RankedMatches,
  type: MatchedType,
  shown: ReadonlySet<string>,
): { count: number; high: number } {
  const left = { ...matches.totals[type] };
  for (const id of shown) {
    const high = matches.strength(type, id);
    if (high === undefined) continue;
    left.count -= 1;
    if (high) left.high -= 1;
  }
  return left;
}

/** The records of a type that the answer shows, in whichever list. */
function shownIds(context: ContextResult, type: MatchedType): Set<string> {
  const relevant = context.relevant!;
  const supplements = (relevant.supplements ?? []).filter((item) => item.type === type);
  const lists =
    type === "session"
      ? [relevant.sessions, context.recentSessions, supplements]
      : [relevant.knowledge, context.recentKnowledge, supplements, context.conventions?.items ?? []];
  return new Set(lists.flatMap((list) => list.map(({ id }) => id)));
}

/**
 * Sets what each relevant list left out from all its matches and what the answer shows now. Run after every change to
 * the answer, so no step that trims it keeps a count of its own.
 */
function countMatched(context: ContextResult): void {
  const matched = context.relevant && matchedByRelevant.get(context.relevant);
  if (!matched) return;
  for (const { type, section, readWith } of MATCHED_LISTS) {
    const shown = shownIds(context, type);
    const left = leftOut(matched.matches, type, shown);
    let omission = context.omitted?.find((candidate) => candidate.section === section);
    if (left.count === 0) {
      if (omission) context.omitted = context.omitted!.filter((candidate) => candidate !== omission);
      if (context.omitted?.length === 0) delete context.omitted;
      continue;
    }
    if (!omission) {
      omission = { section, count: 0, readWith };
      (context.omitted ??= []).push(omission);
    }
    omission.count = left.count;
    omission.high = left.high;
    if (matched.approximate) omission.approximate = true;
    if (omission.ids?.some((id) => shown.has(id))) omission.ids = omission.ids.filter((id) => !shown.has(id));
    if (omission.entries?.some((entry) => shown.has(entry.id))) {
      omission.entries = omission.entries.filter((entry) => !shown.has(entry.id));
    }
    if (omission.ids?.length === 0) delete omission.ids;
    if (omission.entries?.length === 0) delete omission.entries;
    const more = left.count - (omission.ids?.length ?? 0) - (omission.entries?.length ?? 0);
    if (more > 0) {
      omission.moreIds = more;
      omission.readWith = readWith;
    } else delete omission.moreIds;
  }
}

/** The pages the focus matched, by the digests made of them: more pages can match than the digests hold. */
const matchedPagesByDigests = new WeakMap<RelevantKnowledgePageDigest[], ReadonlySet<string>>();

const pathKnowledgeByRelevant = new WeakMap<RelevantContext, PathKnowledge[]>();
/** The pending items of each relevant Session, by Session id. */
const pendingByRelevant = new WeakMap<RelevantContext, Map<string, OutstandingItem[]>>();
interface InferredKnowledge extends StaleFlags {
  id: string;
  title: string;
  path: string;
  sourceSessionIds: string[];
}

interface InferredMatches {
  items: InferredKnowledge[];
  matchedIds: Set<string>;
}

const inferredKnowledgeByRelevant = new WeakMap<RelevantContext, InferredMatches>();

/** Frozen from the real-data replay in docs/experiments/task-path-replay.md; one supporting Session is often a coincidence. */
const INFERRED_POINTER_LIMIT = 3;
const INFERRED_MIN_SESSIONS = 2;
const EXCERPT_TRUNCATED_MARK = ',"excerptTruncated":true';

const budgetOmittedRecentByContext = new WeakMap<ContextResult, Set<string>>();
const pathKnowledgeByContext = new WeakMap<ContextResult, Map<string, PathKnowledge>>();
const pathEntryRanks = new WeakMap<ContextOmission, Map<string, number>>();

type LinkSupplement = Extract<ContextSupplementIndicator, { type: "session" }>;

/** One supplement link read: what it accepted, whether its meter ran out first, and its meter's use and size. */
interface SupplementLinkRead {
  items: LinkSupplement[];
  cut: boolean;
  examined: number;
  limit: number;
}

interface SupplementSourceRead {
  record: WorkSessionRecord;
  parents: SupplementLinkRead;
  related: SupplementLinkRead;
}

/** The supplement reads of one context, done before it is fitted. */
interface SupplementRead {
  reads: SupplementSourceRead[];
  appliedBySession: Map<string, string[]>;
  appliedKnowledge: Map<string, KnowledgeRecord>;
}

/** The context's `context.supplementLinks` partial when any read was cut: links decided against the meters' sizes. */
function supplementLinksMarker(reads: readonly SupplementSourceRead[]): ScanCompleteness | undefined {
  const links = reads.flatMap((source) => [source.parents, source.related]);
  if (!links.some((link) => link.cut)) return undefined;
  return windowHit(
    "context.supplementLinks",
    links.reduce((sum, link) => sum + link.examined, 0),
    links.reduce((sum, link) => sum + link.limit, 0),
    "work_budget",
  );
}

/**
 * A supplement from one of the source Session's links: the Session it continues (its parent) or a related one, live
 * and in a tracked project. A Session that continues the source, a voided one or one outside tracked projects is not.
 */
function supplementLink(row: LinkCandidate, sourceSessionId: string): LinkSupplement | undefined {
  if (row.other_id === null || row.project_status !== "tracked" || row.voided_at !== null) return undefined;
  const relation = row.relation === "related" ? "related" : row.direction === 0 ? "parent" : undefined;
  if (relation === undefined) return undefined;
  return {
    type: "session",
    id: row.other_id,
    title: row.title!,
    includedBecause: { kind: "related_session", sourceSessionId, relation },
  };
}

function boundedPath(path: string): string {
  return path.length > CONTEXT_PATH_ENTRY_PATH_CHARS
    ? `…${sliceWholeCharacters(path, path.length - (CONTEXT_PATH_ENTRY_PATH_CHARS - 1))}`
    : path;
}

function pathKnowledgeItem(context: ContextResult, id: string): Pick<OmittedItem, "pathKnowledge"> {
  const known = pathKnowledgeByContext.get(context)?.get(id);
  return known ? { pathKnowledge: { title: known.title, path: known.path, rank: known.rank } } : {};
}

function pathEntries(omission: ContextOmission): NonNullable<ContextOmission["entries"]> {
  return (omission.entries ?? []).filter((entry) => entry.path !== undefined);
}

function demotePathEntry(omission: ContextOmission, id: string): void {
  const entry = omission.entries?.find((candidate) => candidate.id === id);
  if (!entry) return;
  delete entry.title;
  delete entry.path;
  pathEntryRanks.get(omission)?.delete(id);
  if (!isFlagged(entry)) {
    omission.entries = omission.entries!.filter((candidate) => candidate !== entry);
    if (omission.entries.length === 0) delete omission.entries;
    const ids = (omission.ids ??= []);
    if (ids.length < CONTEXT_OMITTED_ID_LIMIT) ids.push(id);
    else omission.moreIds = (omission.moreIds ?? 0) + 1;
  }
  if (pathEntries(omission).length === 0) omission.readWith = DEFAULT_KNOWLEDGE_READ_WITH;
}

function addPathEntry(omission: ContextOmission, item: OmittedItem): boolean {
  const { title, path, rank } = item.pathKnowledge!;
  const ranks = pathEntryRanks.get(omission) ?? new Map<string, number>();
  pathEntryRanks.set(omission, ranks);
  const rankOf = (id: string) => ranks.get(id) ?? Number.POSITIVE_INFINITY;
  const existing = omission.entries?.find((entry) => entry.id === item.id);
  if (existing?.path === undefined) {
    const withPath = pathEntries(omission);
    if (withPath.length >= CONTEXT_OMITTED_PATH_ENTRY_LIMIT) {
      const worst = withPath.reduce((left, right) => (rankOf(right.id) > rankOf(left.id) ? right : left));
      if (rankOf(worst.id) <= rank) return false;
      demotePathEntry(omission, worst.id);
    }
  }
  const entries = (omission.entries ??= []);
  let entry = entries.find((candidate) => candidate.id === item.id);
  if (!entry) {
    entry = { id: item.id };
    entries.push(entry);
  }
  entry.title = title;
  entry.path = path;
  Object.assign(entry, staleFlags(item));
  ranks.set(item.id, rank);
  entries.sort((left, right) => {
    const leftRank = rankOf(left.id);
    const rightRank = rankOf(right.id);
    return leftRank === rightRank ? 0 : leftRank < rightRank ? -1 : 1;
  });
  omission.ids = omission.ids?.filter((id) => id !== item.id);
  if (omission.ids?.length === 0) delete omission.ids;
  omission.readWith = PATH_KNOWLEDGE_READ_WITH;
  return true;
}

/** An item with a warning is listed as an entry that says so, no longer as a bare id. */
function addFlaggedEntry(omission: ContextOmission, item: OmittedItem): void {
  const entries = (omission.entries ??= []);
  let entry = entries.find((candidate) => candidate.id === item.id);
  if (!entry) {
    entry = { id: item.id };
    entries.push(entry);
  }
  Object.assign(entry, staleFlags(item), item.unreadable && { unreadable: item.unreadable });
  omission.ids = omission.ids?.filter((id) => id !== item.id);
  if (omission.ids?.length === 0) delete omission.ids;
}

function addOmission(context: ContextResult, section: string, item: OmittedItem, readWith: string): void {
  context.omitted ??= [];
  let omission = context.omitted.find((candidate) => candidate.section === section);
  if (!omission) {
    omission = { section, count: 0, readWith };
    context.omitted.push(omission);
  }
  omission.count += 1;
  let omittedIds = omittedIdsByContext.get(context);
  if (!omittedIds) {
    omittedIds = new Map();
    omittedIdsByContext.set(context, omittedIds);
  }
  omittedIds.set(item.id, section);
  if (item.reason.startsWith(DUPLICATE_REASON_PREFIX)) {
    omission.duplicates = (omission.duplicates ?? 0) + 1;
    return;
  }
  const reasons = (omission.reasons ??= []);
  if (!reasons.includes(item.reason)) reasons.push(item.reason);
  if (item.pathKnowledge && addPathEntry(omission, item)) return;
  if (isFlagged(item)) {
    addFlaggedEntry(omission, item);
    return;
  }
  if (omission.entries?.some((entry) => entry.id === item.id)) return;
  const ids = (omission.ids ??= []);
  if (ids.includes(item.id)) return;
  if (ids.length < CONTEXT_OMITTED_ID_LIMIT) ids.push(item.id);
  else omission.moreIds = (omission.moreIds ?? 0) + 1;
}

function omitKnowledgePage(
  context: ContextResult,
  page: { slug: string; needsReview?: boolean; unreadable?: KnowledgePageUnreadable[] },
  reason: string,
): void {
  addOmission(
    context,
    "knowledgePages",
    {
      id: page.slug,
      reason: page.unreadable?.includes("sections") ? PAGE_UNREADABLE_REASON : reason,
      ...(page.needsReview ? { needsReview: true } : {}),
      ...(page.unreadable ? { unreadable: page.unreadable } : {}),
    },
    "work_get_knowledge_page_context",
  );
}

/**
 * The conventions block is added after the context was fitted as if there were none, so what Agents get for everything
 * else never depends on it. Its Knowledge is then taken out of the recent list, the supplements and the pointers that
 * name it, which only shrinks the response. A pointer is changed only where the final omission really lists the id; an
 * id that is merely counted (duplicates, moreIds) stays counted.
 */
function attachConventions(context: ContextResult, conventions: NonNullable<ContextResult["conventions"]>): void {
  context.conventions = conventions;
  const conventionIds = new Set(conventions.items.map((item) => item.id));
  context.recentKnowledge = context.recentKnowledge.filter((knowledge) => !conventionIds.has(knowledge.id));
  const supplements = context.relevant?.supplements;
  if (context.relevant && supplements) {
    const kept = supplements.filter((supplement) => !conventionIds.has(supplement.id));
    if (kept.length === 0) delete context.relevant.supplements;
    else context.relevant.supplements = kept;
  }
  if (!context.omitted) return;
  for (const omission of context.omitted) {
    if (!CONVENTION_POINTER_SECTIONS.has(omission.section)) continue;
    for (const id of conventionIds) {
      if (omission.ids?.includes(id)) {
        omission.ids = omission.ids.filter((candidate) => candidate !== id);
        if (omission.ids.length === 0) delete omission.ids;
        omission.count -= 1;
      } else if (omission.entries?.some((entry) => entry.id === id)) {
        omission.entries = omission.entries.filter((entry) => entry.id !== id);
        if (omission.entries.length === 0) delete omission.entries;
        omission.count -= 1;
      }
    }
  }
  context.omitted = context.omitted.filter((omission) => omission.count > 0);
  if (context.omitted.length === 0) delete context.omitted;
}

function contextSupplementOmission(supplements: ContextSupplementIndicator[], includeIds = true): ContextOmission {
  const ids = includeIds ? supplements.map(({ id }) => id).slice(0, CONTEXT_OMITTED_ID_LIMIT) : [];
  return {
    section: "relevant.supplements",
    count: supplements.length,
    ...(ids.length > 0 ? { ids } : {}),
    ...(includeIds && supplements.length > ids.length ? { moreIds: supplements.length - ids.length } : {}),
    reasons: ["預算"],
    readWith: "work_get_session/work_search_knowledge",
  };
}

/** A context in either form: the lists the fit takes whole items from are the same objects in both. */
type FittedContext = Pick<ContextResult, (typeof WHOLE_ITEM_LISTS)[number]>;

/** The length of what a context's reader is sent, which is what the fit holds to the budget. */
type Measure = (context: ContextResult) => number;

/**
 * `JSON.stringify(context).length`: REST sends the context as compact JSON, and the MCP server only leaves complete
 * completeness fields out of the Agent's form, so neither sends more than was measured. Every field is counted,
 * including ones whose length depends on the machine (the project root, the zone name).
 * @internal test-only outside this module.
 */
export function servedLength(context: FittedContext): number {
  let length = JSON.stringify({ ...context, knowledgePages: [], recentDecisions: [] }).length;
  for (const list of WHOLE_ITEM_LISTS) {
    for (const item of context[list]) {
      const known = itemLengths.get(item) ?? JSON.stringify(item).length;
      itemLengths.set(item, known);
      length += known;
    }
    length += Math.max(0, context[list].length - 1);
  }
  return length;
}

/** The open calendar range of a recall or search, resolved in its reading zone; none when the read has no dates. */
function recallRange(range: DateRange): CalendarRange | CalendarRangeIssue | undefined {
  if (!range.from && !range.to) return undefined;
  return resolveCalendarRange(range, readingZone(range.timeZone), CALENDAR_RANGE_RULES.open);
}

/** The part of a context that follows its focus; both are absent without one. */
interface FocusedContext {
  /** Its `outstandingItems` are empty until `pendingItems` reads what `pendingFocus` names. */
  relevant?: RelevantContext;
  pendingFocus?: OutstandingItemFocus;
  completeness: Completeness;
}

/** What a search reads of a record and JSON holds. */
const SEARCHED_SESSION_FIELDS = ["workSummary", "changedFiles", "verification"] as const;
const SEARCHED_KNOWLEDGE_FIELDS = ["tags", "references", "appliesTo"] as const;

interface SearchedSessionRow {
  id: string;
  work_summary_json: string | null;
  changed_files_json: string | null;
  verification_json: string | null;
}

export class ContextRecallService {
  /** Always true in the product; docs/experiments/task-path-replay.mjs and tests turn it off. */
  private inferTaskPaths = true;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly searchIndex: SearchRepository,
    private readonly store: ContextRecallStoreReader,
  ) {}

  public getContext(projectRoot?: string, focus: ContextFocus = {}): ContextQueryResult {
    return this.fittedContext(projectRoot, focus, servedLength);
  }

  /** The context as the Agent is sent it, fitted in that form (`agentContext`). */
  public getContextForAgent(
    projectRoot: string | undefined,
    focus: ContextFocus,
    position: WorkPosition | undefined,
  ): AgentContextQueryResult {
    const sources = new SessionSources(this.db);
    const form = (context: ContextResult) => agentContext(context, position, sources);
    const result = this.fittedContext(projectRoot, focus, (context) => servedLength(form(context)));
    return result.outcome === "context" ? form(result) : result;
  }

  private fittedContext(projectRoot: string | undefined, focus: ContextFocus, measure: Measure): ContextQueryResult {
    const result = this.store.withSharedReads(() => this.readContext(projectRoot, focus, measure));
    // The matches are only for fitting this answer, which does not keep them.
    if (result.outcome === "context" && result.relevant) matchedByRelevant.delete(result.relevant);
    return result;
  }

  private readContext(projectRoot: string | undefined, focus: ContextFocus, measure: Measure): ContextQueryResult {
    if (projectRoot) {
      const decision = this.store.checkProjectRoot(projectRoot);
      if (!decision.allowed || !decision.project) {
        const { reason, ...skipped } = refusal(decision, { projectRoot: decision.canonicalRoot });
        return { ...skipped, tracked: false, reason };
      }

      return this.buildContext(decision.project, focus, measure, decision);
    }

    const projects = this.store.listTrackedProjects();
    const { relevant, pendingFocus, completeness } = this.getRelevantContext(focus);
    const recentSessions = this.store.listSessions({ limit: 12, trackedOnly: true });
    const pendingBySession = this.groupOutstandingItems(
      this.store.pendingOutstandingItemsForSessions(recentSessions.map((session) => session.id)),
    );
    const pending = this.pendingItems(recentSessions, pendingBySession, { relevant, pendingFocus });
    const context: ContextResult = {
      outcome: "context",
      clock: serverClock(),
      projects: projects.map(shownProject),
      pendingOutstandingItems: [],
      pendingOutstandingItemsTotal: 0,
      pendingOutstandingItemsOmitted: 0,
      pendingOutstandingItemsTruncated: 0,
      ...(relevant ? { relevant } : {}),
      completeness,
      pendingRequests: this.getPendingRequests(),
      metadataFollowUps: this.getMetadataFollowUps(),
      recentSessions: recentSessions.map((session) =>
        withShownProjectName(this.contextSessionDigest(session, pendingBySession.get(session.id) ?? [])),
      ),
      recentDecisions: this.getRecentDecisions(),
      recentKnowledge: [],
      knowledgePages: [],
    };
    context.recentKnowledge = this.getRecentKnowledge(context);
    pending.show(context);
    return this.fitContextBudget(this.deduplicateContext(context, focus), pending, focus, measure);
  }

  public recall(input: RecallInput): RecallQueryResult {
    const range = recallRange(input);
    if (range && isCalendarRangeIssue(range)) return range;
    let project: ProjectRecord | undefined;
    if (input.projectRoot) {
      const decision = this.store.checkProjectRoot(input.projectRoot);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      project = decision.project;
    }
    const { matches, ...result } = this.searchIndex.recall({
      q: input.q,
      paths: input.paths,
      projectId: project?.id,
      types: input.types,
      range,
      limit: Math.min(Math.max(input.limit ?? RECALL_DEFAULT_LIMIT, 1), RECALL_MAX_LIMIT),
    });
    const scans: PendingCompleteness[] = [];
    const trusted = this.store.getKnowledgeWithTrustMany(
      result.hits.filter((hit) => hit.type === "knowledge").map((hit) => hit.id),
      scans,
    );
    return {
      outcome: "recall",
      ...(project ? { project } : {}),
      ...(range ? { timeZone: range.timeZone } : {}),
      ...result,
      completeness: combineCompleteness(result.completeness, scans),
      hits: this.withMarks(this.withTrust(result.hits, trusted), trusted).map((hit) => {
        const compact = this.compactRecallHit(hit);
        return project ? compact : withShownProjectName(compact);
      }),
      ...this.recallOmitted(matches, result),
    };
  }

  public relatedOutstandingItems(
    projectId: string,
    focus: ContextFocus & { identifierText?: string; nextSteps?: readonly string[] },
    excludeSourceSessionId?: string,
    excludeItemIds?: readonly string[],
  ): RelatedOutstandingItems {
    if (!this.store.hasPendingOutstandingItems(projectId, excludeSourceSessionId))
      return { items: [], total: 0, omitted: 0, completeness: COMPLETE };
    return this.outstandingItemDigest(
      this.store.relatedPendingOutstandingItems({
        projectId,
        ...focus,
        excludeSourceSessionId,
        ...(excludeItemIds?.length ? { excludeItemIds } : {}),
      }),
    );
  }

  public continuedOutstandingItems(
    projectId: string,
    linkedSessionIds: readonly string[],
  ): {
    digest: RelatedOutstandingItems;
    allIds: string[];
  } {
    const pending = this.store
      .pendingOutstandingItemsForSessions(linkedSessionIds)
      .filter((item) => item.projectId === projectId);
    return {
      digest: this.outstandingItemDigest({
        items: pending.slice(0, CONTINUED_OUTSTANDING_ITEM_LIMIT),
        total: pending.length,
        completeness: COMPLETE,
      }),
      allIds: pending.map((item) => item.id),
    };
  }

  private compactRecallHit(hit: RecallHit): RecallHit {
    const bounded = truncateAtSentenceBoundary(hit.excerpt, RECALL_EXCERPT_CHARS);
    return bounded.truncated ? { ...hit, excerpt: bounded.text, truncated: true } : hit;
  }

  /** Each hit with the searched parts of its record that nobody can read: they matched nothing, whatever they say. */
  private withMarks(hits: readonly RecallHit[], trusted: ReadonlyMap<string, KnowledgeRecord>): RecallHit[] {
    const sessions = prepared(
      this.db,
      `SELECT s.id, ${columnsOf("sessions", SEARCHED_SESSION_FIELDS)}
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
    ).all(idListJson(hits.flatMap((hit) => (hit.type === "session" ? hit.id : [])))) as unknown as SearchedSessionRow[];
    const marks = new Map(
      sessions.map((row) => [row.id, readFields("sessions", row, SEARCHED_SESSION_FIELDS).marks] as const),
    );
    return hits.map((hit) => ({
      ...hit,
      ...(hit.type === "session" ? marks.get(hit.id) : marksOf(trusted.get(hit.id) ?? {}, SEARCHED_KNOWLEDGE_FIELDS)),
    }));
  }

  private withTrust(hits: readonly RecallHit[], trusted: ReadonlyMap<string, KnowledgeRecord>): RecallHit[] {
    return hits.map((hit) => {
      if (hit.type !== "knowledge") return hit;
      const knowledge = trusted.get(hit.id);
      return {
        ...hit,
        ...staleFlags(knowledge ?? {}),
        ...(knowledge?.evidence
          ? { evidence: { confirmed: knowledge.evidence.confirmed, contradicted: knowledge.evidence.contradicted } }
          : {}),
      };
    });
  }

  public search(
    query: string,
    projectRoot?: string,
    dates: DateRange = {},
  ): SearchResult[] | SkippedResult | CalendarRangeIssue {
    const result = this.searchForAgent(query, projectRoot, dates);
    return result.outcome === "search" ? result.hits : result;
  }

  public searchForAgent(
    query: string,
    projectRoot?: string,
    dates: DateRange = {},
  ): SearchQueryResult | SkippedResult | CalendarRangeIssue {
    const range = recallRange(dates);
    if (range && isCalendarRangeIssue(range)) return range;
    let projectId: string | undefined;
    if (projectRoot) {
      const decision = this.store.checkProjectRoot(projectRoot);
      if (!decision.allowed || !decision.project) {
        return refusal(decision, { projectRoot: decision.canonicalRoot });
      }
      projectId = decision.project.id;
    }

    const result = this.searchIndex.recall({
      q: query,
      projectId,
      types: ["session"],
      range,
      limit: SEARCH_LIMIT,
    });
    const sessions = result.hits.flatMap((hit) => {
      const record = this.store.getSessionById(hit.id);
      if (!record) {
        return [];
      }
      return [{ hit, record }];
    });
    const pendingBySession = this.groupOutstandingItems(
      this.store.pendingOutstandingItemsForSessions(sessions.map(({ record }) => record.id)),
    );
    const hits = sessions.map(({ hit, record }) => ({
      session: toSessionDigest(record, this.openItemsForSession(record, pendingBySession.get(record.id) ?? [])),
      // Filling in "title" for a hit without a named field would claim a match that did not happen.
      ...(hit.matchedIn[0] ? { matchedIn: hit.matchedIn[0] } : {}),
      ...(hit.matchedVia ? { matchedVia: hit.matchedVia } : {}),
      ...(hit.section ? { section: hit.section } : {}),
      excerpt: hit.excerpt,
    }));
    return {
      outcome: "search",
      ...(range ? { timeZone: range.timeZone } : {}),
      confidence: result.confidence,
      hits,
      ...this.recallOmitted(result.matches, { ...result, hits: hits.map(({ session }) => ({ id: session.id })) }),
      ...(result.termHits ? { termHits: result.termHits } : {}),
      ...(result.termHitsTruncated ? { termHitsTruncated: true as const } : {}),
      completeness: result.completeness,
    };
  }

  /** What the limit of a recall or search left out, counted as a context counts it. */
  private recallOmitted(
    matches: RankedMatches | undefined,
    read: Pick<RecallComputation, "completeness" | "termHitsTruncated"> & { hits: ReadonlyArray<{ id: string }> },
  ): { omitted?: ContextOmission[] } {
    if (!matches) return {};
    const shown = new Set(read.hits.map((hit) => hit.id));
    const omitted = MATCHED_LISTS.flatMap(({ type, readWith }): ContextOmission[] => {
      const left = leftOut(matches, type, shown);
      if (left.count === 0) return [];
      return [
        {
          section: type === "session" ? "sessions" : "knowledge",
          count: left.count,
          high: left.high,
          ...(isApproximate(read) ? { approximate: true as const } : {}),
          readWith,
        },
      ];
    });
    return omitted.length > 0 ? { omitted } : {};
  }

  private buildContext(
    project: ProjectRecord,
    focus: ContextFocus,
    measure: Measure,
    decision?: PolicyDecision,
  ): ContextResult {
    const { relevant, pendingFocus, completeness } = this.getRelevantContext(focus, project.id);
    const conventions = this.getConventions(project.id);
    const recentSessions = this.store.listSessions({ projectId: project.id, limit: 12, trackedOnly: true });
    const pendingBySession = this.groupOutstandingItems(
      this.store.pendingOutstandingItemsForSessions(recentSessions.map((session) => session.id)),
    );
    const pending = this.pendingItems(recentSessions, pendingBySession, { relevant, pendingFocus }, project.id);
    // With a focus the matching pages are listed instead, and every page is named as left out.
    const pages: KnowledgePageDigests = hasFocus(focus)
      ? { pages: [], leftOut: [] }
      : this.store.knowledgePageDigests(project.id);
    // The policy decision that admitted this call doubles as the tracking check.
    const context: ContextResult = {
      outcome: "context",
      projectStatus: "tracked",
      tracked: true,
      clock: serverClock(),
      project: shownProject(decision ? projectAsAsked(project, decision) : project),
      projects: [],
      pendingOutstandingItems: [],
      pendingOutstandingItemsTotal: 0,
      pendingOutstandingItemsOmitted: 0,
      pendingOutstandingItemsTruncated: 0,
      ...(relevant ? { relevant } : {}),
      completeness,
      pendingRequests: this.getPendingRequests(project.id),
      metadataFollowUps: this.getMetadataFollowUps(project.id),
      recentSessions: recentSessions.map((session) =>
        withoutProjectFields(this.contextSessionDigest(session, pendingBySession.get(session.id) ?? [])),
      ),
      recentDecisions: this.getRecentDecisions(project.id),
      recentKnowledge: [],
      knowledgePages: pages.pages,
    };
    for (const page of pages.leftOut) omitKnowledgePage(context, page, PAGE_BUDGET_REASON);
    context.recentKnowledge = this.getRecentKnowledge(context, project.id);
    pending.show(context);
    const fitted = this.fitContextBudget(
      this.deduplicateContext(context, focus),
      pending,
      focus,
      measure,
      conventions?.items,
    );
    if (conventions) {
      attachConventions(fitted, conventions);
      countMatched(fitted);
    }
    return fitted;
  }

  /**
   * The pending items of one project, or of every tracked project: those related to the focus go into `relevant`, and
   * the fixed column beside the Session summaries is returned. Both are of one snapshot.
   */
  private pendingItems(
    recentSessions: readonly WorkSessionRecord[],
    pendingByRecent: ReadonlyMap<string, OutstandingItem[]>,
    { relevant, pendingFocus }: Pick<FocusedContext, "relevant" | "pendingFocus">,
    projectId?: string,
  ): PendingColumn {
    const pendingBySession = new Map([...pendingByRecent, ...((relevant && pendingByRelevant.get(relevant)) ?? [])]);
    const listed = listedItemIds([...recentSessions, ...(relevant?.sessions ?? [])], pendingBySession);
    const { related, newest } = this.store.contextPendingItems({
      projectId,
      pageSize: PENDING_COLUMN_SIZE + listed.size,
      ...(pendingFocus ? { related: pendingFocus } : {}),
    });
    if (relevant && related) relevant.outstandingItems = this.contextOutstandingItemDigest(related);
    if (!newest) return new PendingColumn([], 0);
    const items = newest.items.map((item) => this.boundOutstandingItem(item));
    const candidates = items.map(projectId ? withoutProjectFields : withShownProjectName);
    return new PendingColumn(candidates, newest.pageInfo.total, pendingBySession);
  }

  private deduplicateContext(context: ContextResult, focus: ContextFocus): ContextResult {
    if (!hasFocus(focus) || !context.relevant) return context;
    const relevantSessionIds = new Set(context.relevant.sessions.map((session) => session.id));
    const relevantKnowledgeIds = new Set(context.relevant.knowledge.map((knowledge) => knowledge.id));
    const relevantDecisionKeys = new Set(
      context.relevant.decisions.map((decision) => `${decision.sessionId}\u0000${decision.text}`),
    );

    context.recentSessions = context.recentSessions.filter((session) => {
      if (!relevantSessionIds.has(session.id)) return true;
      addOmission(
        context,
        "recentSessions",
        { id: session.id, reason: "已列於 relevant.sessions" },
        "work_get_session",
      );
      return false;
    });
    context.recentKnowledge = context.recentKnowledge.filter((knowledge) => {
      if (!relevantKnowledgeIds.has(knowledge.id)) return true;
      addOmission(
        context,
        "recentKnowledge",
        {
          id: knowledge.id,
          reason: "已列於 relevant.knowledge",
          ...staleFlags(knowledge),
        },
        "work_search_knowledge",
      );
      return false;
    });
    const pathKnowledge = pathKnowledgeByRelevant.get(context.relevant) ?? [];
    if (pathKnowledge.length > 0) {
      pathKnowledgeByContext.set(context, new Map(pathKnowledge.map((item) => [item.id, item])));
      const shownIds = new Set([...relevantKnowledgeIds, ...context.recentKnowledge.map((knowledge) => knowledge.id)]);
      for (const item of pathKnowledge) {
        if (shownIds.has(item.id)) continue;
        addOmission(
          context,
          "relevant.knowledge",
          {
            id: item.id,
            reason: RANKED_BEYOND_REASON,
            ...staleFlags(item),
            pathKnowledge: { title: item.title, path: item.path, rank: item.rank },
          },
          DEFAULT_KNOWLEDGE_READ_WITH,
        );
      }
    }
    const decisionHeaders = new Map(
      context.recentDecisions
        .filter((decision) => decision.sessionTitle !== undefined)
        .map((decision) => [
          decision.sessionId,
          { sessionTitle: decision.sessionTitle, completedAt: decision.completedAt },
        ]),
    );
    const remainingDecisions = context.recentDecisions.filter((decision) => {
      if (!relevantDecisionKeys.has(`${decision.sessionId}\u0000${decision.text}`)) return true;
      addOmission(
        context,
        "recentDecisions",
        { id: decision.sessionId, reason: "已列於 relevant.decisions" },
        "work_get_session",
      );
      return false;
    });
    context.recentDecisions = rehead(remainingDecisions, decisionHeaders);

    const selectedPageIds = new Set((context.relevant.knowledgePages ?? []).map((page) => page.id));
    const matchedPageIds =
      context.relevant.knowledgePages && matchedPagesByDigests.get(context.relevant.knowledgePages);
    const reasonOf = (pageId: string): string => {
      if (selectedPageIds.has(pageId)) return "已列於 relevant.knowledgePages";
      return matchedPageIds?.has(pageId) ? PAGE_BUDGET_REASON : "本次不相關";
    };
    for (const page of this.store.knowledgePageTexts(context.project?.id)) {
      omitKnowledgePage(context, page, reasonOf(page.id));
    }
    context.knowledgePages = [];
    return context;
  }

  private fitContextBudget(
    context: ContextResult,
    pending: PendingColumn,
    focus: ContextFocus,
    measure: Measure,
    conventions: ReadonlyArray<{ id: string }> = [],
  ): ContextResult {
    // Recomputed on every check: trimming a decision also gives back the header characters it saved.
    const limit = (): number =>
      hasFocus(focus)
        ? CONTEXT_TASK_BUDGET_CHARS
        : Math.max(
            CONTEXT_DEFAULT_BUDGET_FLOOR_CHARS,
            CONTEXT_DEFAULT_BUDGET_CHARS - dedupedDecisionHeaderChars(context.recentDecisions),
          );
    const responseLength = () => {
      pending.show(context);
      countMatched(context);
      return measure(context);
    };
    let remainingReviewSources = CONTEXT_REVIEW_SOURCE_LIMIT;
    let remainingSourceIds = CONTEXT_SOURCE_SESSION_LIMIT;
    const sourceIdOrder = [
      ...context.knowledgePages.filter((page) => page.needsReview),
      ...context.knowledgePages.filter((page) => !page.needsReview),
    ];
    const sourceIdsByPage = new Map<KnowledgePageDigest, { ids: string[]; omittedCount: number }>();
    for (const page of sourceIdOrder) {
      const ids = page.sourceSessionIds.slice(0, remainingSourceIds);
      remainingSourceIds -= ids.length;
      sourceIdsByPage.set(page, {
        ids,
        omittedCount: (page.sourceSessionIdsOmittedCount ?? 0) + page.sourceSessionIds.length - ids.length,
      });
    }
    context.knowledgePages = context.knowledgePages.map((page) => {
      const sourceIds = sourceIdsByPage.get(page)!;
      const sourceSessionIds = sourceIds.ids;
      const sourceSessionIdsOmittedCount = sourceIds.omittedCount;
      if (!page.needsReview) {
        return {
          ...page,
          sourceSessionIds,
          ...(sourceSessionIdsOmittedCount > 0 ? { sourceSessionIdsOmittedCount } : {}),
        };
      }
      const reviewSections = limitKnowledgePageReviewSections(page.reviewSections ?? [], remainingReviewSources);
      remainingReviewSources -= reviewSections.reduce((count, section) => count + section.sources.length, 0);
      return {
        ...page,
        sourceSessionIds,
        ...(sourceSessionIdsOmittedCount > 0 ? { sourceSessionIdsOmittedCount } : {}),
        reviewSections,
      };
    });

    const recentSessionFloor = hasFocus(focus) ? 0 : CONTEXT_RECENT_SESSION_FLOOR;
    const trimRecentSession = (floor: number): boolean => {
      if (context.recentSessions.length <= floor) return false;
      const recentSession = context.recentSessions.pop()!;
      addOmission(
        context,
        "recentSessions",
        { id: recentSession.id, reason: "預算限制：較低優先近況" },
        "work_get_session",
      );
      return true;
    };

    const trimRelevantSession = (): boolean => {
      const relevant = context.relevant;
      const relevantSession = relevant && relevant.sessions.length > 1 ? relevant.sessions.pop() : undefined;
      if (relevantSession) {
        addOmission(
          context,
          "relevant.sessions",
          { id: relevantSession.id, reason: "預算限制：較低排名 Session" },
          "work_get_session",
        );
        return true;
      }
      return false;
    };
    const trimRelevantKnowledge = (): boolean => {
      const relevant = context.relevant;
      const relevantKnowledge = relevant && relevant.knowledge.length > 1 ? relevant.knowledge.pop() : undefined;
      if (relevantKnowledge) {
        addOmission(
          context,
          "relevant.knowledge",
          {
            id: relevantKnowledge.id,
            reason: "預算限制：較低排名 Knowledge",
            ...staleFlags(relevantKnowledge),
            ...pathKnowledgeItem(context, relevantKnowledge.id),
          },
          DEFAULT_KNOWLEDGE_READ_WITH,
        );
        return true;
      }
      return false;
    };
    /** A record shown only so that its type is not missing gives way before a pending item; one of each type stays. */
    const trimFloor = (): boolean => {
      const relevant = context.relevant;
      const floor = relevant && matchedByRelevant.get(relevant)?.matches.floor;
      if (!relevant || !floor) return false;
      const endsInFloor = (hits: readonly { id: string }[]) => hits.length > 1 && floor.has(hits.at(-1)!.id);
      if (endsInFloor(relevant.knowledge)) return trimRelevantKnowledge();
      return endsInFloor(relevant.sessions) && trimRelevantSession();
    };

    const trimNext = (): boolean => {
      if (trimRecentSession(recentSessionFloor)) return true;
      const recentKnowledge = context.recentKnowledge.pop();
      if (recentKnowledge) {
        const pathKnowledge = pathKnowledgeItem(context, recentKnowledge.id);
        addOmission(
          context,
          pathKnowledge.pathKnowledge ? "relevant.knowledge" : "recentKnowledge",
          {
            id: recentKnowledge.id,
            reason: "預算限制：較低優先 Knowledge",
            ...staleFlags(recentKnowledge),
            ...pathKnowledge,
          },
          DEFAULT_KNOWLEDGE_READ_WITH,
        );
        if (!pathKnowledge.pathKnowledge && !isFlagged(recentKnowledge)) {
          const budgetOmitted = budgetOmittedRecentByContext.get(context) ?? new Set<string>();
          budgetOmittedRecentByContext.set(context, budgetOmitted);
          budgetOmitted.add(recentKnowledge.id);
        }
        return true;
      }
      const recentDecision = context.recentDecisions.pop();
      if (recentDecision) {
        addOmission(
          context,
          "recentDecisions",
          { id: recentDecision.sessionId, reason: "預算限制：較低優先決策" },
          "work_get_session",
        );
        return true;
      }
      const page = context.knowledgePages.pop();
      if (page) {
        omitKnowledgePage(context, page, PAGE_BUDGET_REASON);
        return true;
      }
      if (trimRecentSession(0)) return true;
      const project = context.projects.length > 1 ? context.projects.pop() : undefined;
      if (project) {
        addOmission(
          context,
          "projects",
          { id: project.id, reason: "預算限制：較低優先專案摘要" },
          "work_get_project_status",
        );
        return true;
      }
      if (trimFloor()) return true;
      const outstandingItem = pending.giveUpLast(context);
      if (outstandingItem) {
        addOmission(
          context,
          "pendingOutstandingItems",
          { id: outstandingItem.id, reason: "預算限制：較舊的待結項" },
          "work_list_outstanding_items",
        );
        return true;
      }
      return false;
    };

    const trimRelevantPageSection = (): boolean => {
      const relevant = context.relevant;
      const pageWithSections = relevant?.knowledgePages?.at(-1);
      const pageSectionCount = relevant?.knowledgePages?.reduce((count, page) => count + page.sections.length, 0) ?? 0;
      const section = pageSectionCount > 1 ? pageWithSections?.sections.pop() : undefined;
      if (pageWithSections && section) {
        addOmission(
          context,
          "relevant.knowledgePages",
          {
            id: pageWithSections.slug,
            reason: "預算限制：較低相關段落",
            ...(section.reviewSources || section.reviewOmittedSourceCount ? { needsReview: true } : {}),
          },
          "work_get_knowledge_page_context",
        );
        if (pageWithSections.sections.length === 0) relevant!.knowledgePages!.pop();
        return true;
      }
      return false;
    };
    const trimRelevantDecision = (): boolean => {
      const relevant = context.relevant;
      const relevantDecision = relevant && relevant.decisions.length > 1 ? relevant.decisions.pop() : undefined;
      if (relevantDecision) {
        addOmission(
          context,
          "relevant.decisions",
          { id: relevantDecision.sessionId, reason: "預算限制：較低優先決策" },
          "work_get_session",
        );
        return true;
      }
      return false;
    };
    const trimRelevantOutstanding = (): boolean => {
      const outstanding = context.relevant?.outstandingItems;
      const item = outstanding && outstanding.items.length > 1 ? outstanding.items.pop() : undefined;
      if (outstanding && item) {
        outstanding.omitted += 1;
        addOmission(
          context,
          "relevant.outstandingItems",
          { id: item.id, reason: "預算限制：較低相關未結項" },
          "work_list_outstanding_items",
        );
        return true;
      }
      const continued = context.relevant?.continuedOutstandingItems;
      const continuedItem = continued && continued.items.length > 1 ? continued.items.pop() : undefined;
      if (continued && continuedItem) {
        continued.omitted += 1;
        addOmission(
          context,
          "relevant.continuedOutstandingItems",
          { id: continuedItem.id, reason: "預算限制：較後面的延續未結項" },
          "work_list_outstanding_items",
        );
        return true;
      }
      return false;
    };
    const trimRelevant = (): boolean =>
      trimRelevantPageSection() ||
      trimRelevantSession() ||
      trimRelevantKnowledge() ||
      trimRelevantDecision() ||
      trimRelevantOutstanding();
    const trimRelevantBesidesKnowledge = (): boolean =>
      trimRelevantPageSection() || trimRelevantSession() || trimRelevantDecision() || trimRelevantOutstanding();

    let focusTerms: string[] | undefined;
    const shortenTerms = (): string[] => (focusTerms ??= contextTerms(focus));
    const shortenNext = (): boolean => {
      for (const session of context.recentSessions) {
        if (session.summary.length > CONTEXT_EXCERPT_CHARS) {
          session.summary = truncateAtSentenceBoundary(session.summary, CONTEXT_EXCERPT_CHARS).text;
          session.summaryTruncated = true;
          return true;
        }
      }
      for (const knowledge of context.recentKnowledge) {
        if (knowledge.excerpt.length > CONTEXT_EXCERPT_CHARS) {
          knowledge.excerpt = truncateAtSentenceBoundary(knowledge.excerpt, CONTEXT_EXCERPT_CHARS).text;
          knowledge.excerptTruncated = true;
          return true;
        }
      }
      for (const item of context.relevant?.outstandingItems?.items ?? []) {
        if (item.text.length > CONTEXT_EXCERPT_CHARS) {
          item.text = truncateAtSentenceBoundary(item.text, CONTEXT_EXCERPT_CHARS).text;
          item.textTruncated = true;
          return true;
        }
      }
      for (const item of context.relevant?.continuedOutstandingItems?.items ?? []) {
        if (item.text.length > CONTEXT_EXCERPT_CHARS) {
          item.text = truncateAtSentenceBoundary(item.text, CONTEXT_EXCERPT_CHARS).text;
          item.textTruncated = true;
          return true;
        }
      }
      for (const decision of context.relevant?.decisions ?? []) {
        if (decision.text.length > CONTEXT_EXCERPT_CHARS) {
          decision.text = truncateAtSentenceBoundary(decision.text, CONTEXT_EXCERPT_CHARS).text;
          decision.truncated = true;
          return true;
        }
      }
      for (const hit of [...(context.relevant?.sessions ?? []), ...(context.relevant?.knowledge ?? [])]) {
        if (hit.excerpt.length > CONTEXT_EXCERPT_CHARS) {
          hit.excerpt = truncateAtSentenceBoundary(hit.excerpt, CONTEXT_EXCERPT_CHARS).text;
          hit.truncated = true;
          return true;
        }
      }
      for (const page of context.relevant?.knowledgePages ?? []) {
        for (const pageSection of page.sections) {
          if (pageSection.content.length > CONTEXT_EXCERPT_CHARS) {
            pageSection.content = windowExcerpt(pageSection.content, shortenTerms(), CONTEXT_EXCERPT_CHARS).text;
            pageSection.truncated = true;
            return true;
          }
        }
      }
      for (const item of context.pendingOutstandingItems) {
        if (item.text.length > CONTEXT_EXCERPT_CHARS) {
          item.text = truncateAtSentenceBoundary(item.text, CONTEXT_EXCERPT_CHARS).text;
          item.textTruncated = true;
          return true;
        }
      }
      return false;
    };

    // Trim order matters: titles shorten, lower-value content goes, then pointers are demoted, and only then is a full
    // relevant record popped. Each step removes or shortens something, so the loop ends.
    const shortenPathTitles = (): boolean => {
      const omission = context.omitted?.find((candidate) => candidate.section === "relevant.knowledge");
      for (const entry of omission ? pathEntries(omission) : []) {
        if (entry.title && entry.title.length > CONTEXT_PATH_ENTRY_SHORT_TITLE_CHARS) {
          entry.title = truncateAtSentenceBoundary(entry.title, CONTEXT_PATH_ENTRY_SHORT_TITLE_CHARS).text;
          return true;
        }
      }
      return false;
    };
    const dropPathEntry = (): boolean => {
      const omission = context.omitted?.find((candidate) => candidate.section === "relevant.knowledge");
      const last = omission ? pathEntries(omission).at(-1) : undefined;
      if (!omission || !last) return false;
      demotePathEntry(omission, last.id);
      return true;
    };

    const dropRecentKnowledgeIds = (): boolean => {
      const omission = context.omitted?.find((candidate) => candidate.section === "recentKnowledge");
      if (!omission || (!omission.ids?.length && !omission.moreIds)) return false;
      delete omission.ids;
      delete omission.moreIds;
      return true;
    };
    const hasPathPointers = pathKnowledgeByContext.has(context);
    const trimLast = (): boolean =>
      hasPathPointers
        ? dropRecentKnowledgeIds() || trimRelevantBesidesKnowledge() || dropPathEntry() || trimRelevantKnowledge()
        : trimRelevant();
    // The supplement link reads run before the fit, and nothing they decide depends on it (see readSupplementSources):
    // a cut read's partial completeness is part of the text the fit measures, and stays as it is.
    const supplementRead = context.relevant ? this.readSupplementSources(context) : undefined;
    let trimmed = false;
    let length = responseLength();
    while (length > limit() && (shortenPathTitles() || trimNext() || shortenNext() || trimLast())) {
      trimmed = true;
      length = responseLength();
    }

    // The unmodified main response is fitted first; optional indicators never change its selection.
    const supplements = supplementRead ? this.contextSupplementsFor(context, supplementRead) : [];
    if (supplements.length > 0 && length <= limit()) {
      this.fitSupplements(context, supplements, limit(), measure);
      length = responseLength();
    }

    if (length <= limit()) this.nameMatched(context, limit(), measure, conventions);
    else {
      addOmission(
        context,
        "budget",
        { id: "critical-metadata", reason: "必要的來源、可信度標記或待處理請求本身超出整份回應預算，因此完整保留" },
        "work_get_context",
      );
    }
    if (!trimmed && !context.omitted?.length) delete context.omitted;
    return context;
  }

  /** The task-first part of the context and the completeness of the Knowledge scans behind it (first round and inferred paths). */
  private getRelevantContext(focus: ContextFocus, projectId?: string): FocusedContext {
    const task = focus.task?.trim();
    const paths = (focus.paths ?? []).map((path) => path.trim()).filter(Boolean);
    if (!task && paths.length === 0) {
      return { completeness: COMPLETE };
    }
    const recalled = this.searchIndex.recall(
      {
        q: task,
        paths,
        projectId,
        limit: 20,
        knowledgeConfidenceLimit: RELEVANT_LIMIT,
        floorPerType: RELEVANT_LIMIT,
        ...(paths.length > 0 ? { extraPathKnowledge: CONTEXT_OMITTED_PATH_ENTRY_LIMIT + RELEVANT_LIMIT } : {}),
      },
      projectId && paths.length > 0 ? this.store.hotspotHints(projectId, paths) : undefined,
    );
    const termHits = recalled.termHits;
    const extraPathKnowledge = recalled.extraPathKnowledge ?? [];
    const scans: PendingCompleteness[] = [];
    const trusted = this.store.getKnowledgeWithTrustMany(
      [
        ...recalled.hits.filter((hit) => hit.type === "knowledge").map((hit) => hit.id),
        ...extraPathKnowledge.map((item) => item.id),
      ],
      scans,
    );
    const hits = this.withMarks(this.withTrust(recalled.hits, trusted), trusted).map((hit) => this.contextHit(hit));
    const knowledgeHits = hits.filter((hit) => hit.type === "knowledge");
    const knowledge = knowledgeHits.slice(0, RELEVANT_LIMIT);
    const pageEntries = knowledgeHits.flatMap((hit, rank): PathKnowledge[] => {
      const path = hit.matchedPaths?.[0];
      if (!path) return [];
      return [
        {
          id: hit.id,
          title: truncateAtSentenceBoundary(hit.title, CONTEXT_PATH_ENTRY_TITLE_CHARS).text,
          path: boundedPath(path),
          rank,
          ...staleFlags(hit),
        },
      ];
    });
    const extraEntries = extraPathKnowledge
      .slice(0, Math.max(0, CONTEXT_OMITTED_PATH_ENTRY_LIMIT + RELEVANT_LIMIT - pageEntries.length))
      .map((item, index): PathKnowledge => {
        const record = trusted.get(item.id);
        return {
          id: item.id,
          title: truncateAtSentenceBoundary(item.title, CONTEXT_PATH_ENTRY_TITLE_CHARS).text,
          path: boundedPath(item.matchedPath),
          rank: knowledgeHits.length + index,
          ...staleFlags(record ?? {}),
        };
      });
    const pathKnowledge = [...pageEntries, ...extraEntries];
    const sessions = hits
      .filter((hit) => hit.type === "session")
      .slice(0, RELEVANT_LIMIT)
      .flatMap((hit) => {
        const record = this.store.getSessionById(hit.id);
        return record ? [{ hit, record }] : [];
      });
    const pendingBySession = this.groupOutstandingItems(
      this.store.pendingOutstandingItemsForSessions(sessions.map(({ record }) => record.id)),
    );
    const hotspots = recalled.beside?.items ?? [];
    const decisions = sessions
      .flatMap(({ record }) =>
        decisionDigests(
          { sessionId: record.id, sessionTitle: record.title, completedAt: record.completedAt },
          {
            decisions: record.workSummary?.decisions,
            unreadable: record.unreadable?.includes("workSummary") ?? false,
          },
        ),
      )
      .slice(0, RECENT_DECISION_LIMIT);
    const scoped = <T extends { projectId: string; projectName?: string }>(item: T): ProjectScopedItem<T> =>
      projectId ? withoutProjectFields(item) : withShownProjectName(item);
    const linkedSessionIds = focus.linkedSessionIds ?? [];
    const continued =
      projectId && linkedSessionIds.length > 0
        ? this.continuedOutstandingItems(projectId, linkedSessionIds)
        : undefined;
    // Unless every record and every word was read, "nothing matched" is not known.
    const knowledgeHint =
      !isApproximate(recalled) && knowledgeHits.length === 0 && pathKnowledge.length === 0
        ? paths.length > 0
          ? KNOWLEDGE_HINT_PATHS
          : projectId
            ? KNOWLEDGE_HINT_TASK_ONLY_SCOPED
            : KNOWLEDGE_HINT_TASK_ONLY
        : undefined;
    const relevant: RelevantContext = {
      confidence: recalled.confidence,
      knowledgeConfidence: recalled.knowledgeConfidence,
      ...(knowledgeHint ? { knowledgeHint } : {}),
      outstandingItems: { items: [], total: 0, omitted: 0 },
      ...(continued && continued.digest.total > 0
        ? { continuedOutstandingItems: this.contextContinuedDigest(continued.digest) }
        : {}),
      knowledge: knowledge.map(scoped),
      decisions,
      sessions: sessions.map(({ hit, record }) => ({
        ...scoped(hit),
        openItems: this.openItemsForSession(record, pendingBySession.get(record.id) ?? []),
      })),
      knowledgePages: this.getRelevantKnowledgePages(focus, projectId),
      ...(termHits ? { termHits } : {}),
      ...(recalled.termHitsTruncated ? { termHitsTruncated: true as const } : {}),
      ...(hotspots.length > 0 ? { hotspots } : {}),
      ...(hotspots.some((hint) => hint.totalSessions > sessions.length)
        ? { fileHistoryReadWith: "work_get_file_history" as const }
        : {}),
    };
    pendingByRelevant.set(relevant, pendingBySession);
    if (pathKnowledge.length > 0) pathKnowledgeByRelevant.set(relevant, pathKnowledge);
    if (recalled.matches) {
      matchedByRelevant.set(relevant, { matches: recalled.matches, approximate: isApproximate(recalled) });
    }
    const beside: ScanCompleteness[] = recalled.beside ? [recalled.beside.completeness as ScanCompleteness] : [];
    if (task && paths.length === 0 && projectId && this.inferTaskPaths) {
      const inferred = this.inferredKnowledge(
        sessions.map(({ hit, record }) => ({ id: record.id, score: hit.score, changedFiles: record.changedFiles })),
        projectId,
        new Set(knowledgeHits.map((hit) => hit.id)),
      );
      if (inferred.matches.matchedIds.size > 0) inferredKnowledgeByRelevant.set(relevant, inferred.matches);
      beside.push(...inferred.scans);
    }
    return {
      relevant,
      pendingFocus: {
        projectId,
        task,
        paths,
        sourceSessionIds: recalled.hits.filter((hit) => hit.type === "session").map((hit) => hit.id),
        ...(continued?.allIds.length ? { excludeItemIds: continued.allIds } : {}),
      },
      completeness: combineCompleteness(recalled.completeness, [...beside, ...scans]),
    };
  }

  /** Never changes first-round content (relevant.*); when nothing fits, the response stays exactly as it was. */
  private fitSupplements(
    context: ContextResult,
    supplements: ContextSupplementIndicator[],
    limit: number,
    measure: Measure,
  ): void {
    const relevant = context.relevant!;
    const baseOmitted = context.omitted;
    const baseRecent = context.recentKnowledge;
    const isInferred = (item: ContextSupplementIndicator): boolean => item.includedBecause.kind === "inferred_path";
    const inferredMatches = inferredKnowledgeByRelevant.get(relevant);
    const matchedIds = new Set([
      ...(inferredMatches?.matchedIds ?? []),
      ...(inferredMatches?.items ?? []).map((item) => item.id),
    ]);
    const budgetOmitted = budgetOmittedRecentByContext.get(context) ?? new Set<string>();
    const poppable = baseRecent.filter((item) => !matchedIds.has(item.id)).reverse();
    const shortenable = poppable.filter(
      (item) => item.excerpt.length > (item.excerptTruncated ? 0 : EXCERPT_TRUNCATED_MARK.length),
    );

    const apply = (selectedCount: number, shortenCount: number, popCount: number, listRemovedIds = true): void => {
      const selected = supplements.slice(0, selectedCount);
      const removed = supplements.slice(selectedCount);
      const inferredIds = new Set(selected.filter(isInferred).map(({ id }) => id));
      const popped = new Set(poppable.slice(0, popCount).map(({ id }) => id));
      const shortened = new Set(shortenable.slice(0, shortenCount).map(({ id }) => id));
      context.omitted = baseOmitted ? structuredClone(baseOmitted) : undefined;
      context.recentKnowledge = baseRecent
        .filter(({ id }) => !inferredIds.has(id) && !popped.has(id))
        .map((item) => (shortened.has(item.id) ? { ...item, excerpt: "", excerptTruncated: true } : item));
      for (const item of poppable.slice(0, popCount)) {
        const pathKnowledge = pathKnowledgeItem(context, item.id);
        addOmission(
          context,
          pathKnowledge.pathKnowledge ? "relevant.knowledge" : "recentKnowledge",
          {
            id: item.id,
            reason: "預算限制：較低優先 Knowledge",
            ...staleFlags(item),
            ...pathKnowledge,
          },
          DEFAULT_KNOWLEDGE_READ_WITH,
        );
      }
      for (const id of inferredIds) if (budgetOmitted.has(id)) this.forgetOmittedRecent(context, id);
      if (selected.length > 0) relevant.supplements = [...selected];
      else delete relevant.supplements;
      if (removed.length > 0) (context.omitted ??= []).push(contextSupplementOmission(removed, listRemovedIds));
      if (context.omitted?.length === 0) delete context.omitted;
      countMatched(context);
    };
    const fits = (selectedCount: number, shortenCount: number, popCount: number): boolean => {
      apply(selectedCount, shortenCount, popCount);
      return measure(context) <= limit;
    };

    for (let selectedCount = supplements.length; selectedCount >= 0; selectedCount -= 1) {
      if (fits(selectedCount, 0, 0)) return;
      if (poppable.length === 0 || !supplements.slice(0, selectedCount).some(isInferred)) continue;
      if (!fits(selectedCount, shortenable.length, poppable.length)) continue;
      for (let shortenCount = 1; shortenCount <= shortenable.length; shortenCount += 1) {
        if (fits(selectedCount, shortenCount, 0)) return;
      }
      let popCount = 1;
      while (popCount < poppable.length && !fits(selectedCount, shortenable.length, popCount)) popCount += 1;
      apply(selectedCount, shortenable.length, popCount);
      return;
    }
    apply(0, 0, 0, false);
    if (measure(context) <= limit) return;
    // Keeps the baseline response byte-for-byte intact.
    delete relevant.supplements;
    context.recentKnowledge = baseRecent;
    if (baseOmitted) context.omitted = baseOmitted;
    else delete context.omitted;
  }

  /**
   * In the room that is left, gives each of the two lists the title of its best match not shown. The conventions are
   * shown too, though their block is attached after the fit.
   */
  private nameMatched(
    context: ContextResult,
    limit: number,
    measure: Measure,
    conventions: ReadonlyArray<{ id: string }>,
  ): void {
    const matched = context.relevant && matchedByRelevant.get(context.relevant);
    if (!matched) return;
    for (const { type, section } of MATCHED_LISTS) {
      const omission = context.omitted?.find((candidate) => candidate.section === section);
      if (!omission) continue;
      const named = new Set([...(omission.ids ?? []), ...(omission.entries ?? []).map(({ id }) => id)]);
      if (named.size >= CONTEXT_OMITTED_ID_LIMIT) continue;
      const shown = shownIds(context, type);
      for (const { id } of conventions) shown.add(id);
      let best: string | undefined;
      for (const id of matched.matches.ids(type)) {
        if (shown.has(id) || named.has(id)) continue;
        best = id;
        break;
      }
      if (best === undefined) continue;
      const before = omission.entries;
      const fitsWith = (entry: ContextOmissionEntry): boolean => {
        omission.entries = [...(before ?? []), entry];
        countMatched(context);
        return measure(context) <= limit;
      };
      const takeBack = (): void => {
        if (before) omission.entries = before;
        else delete omission.entries;
        countMatched(context);
      };
      // No entry is shorter than one with an empty title: with no room for that, nothing is read.
      const room = fitsWith({ id: best, title: "" });
      takeBack();
      if (!room) return;
      const entry = this.entryFor(type, best);
      if (entry && !fitsWith(entry)) return takeBack();
    }
  }

  /** This record as an omission entry; the trusted read of Knowledge already holds its title. */
  private entryFor(type: MatchedType, id: string): ContextOmissionEntry | undefined {
    const shortened = (title: string) => truncateAtSentenceBoundary(title, CONTEXT_PATH_ENTRY_TITLE_CHARS).text;
    if (type === "session") {
      const title = this.searchIndex.titlesOf(type, [id]).get(id);
      return title === undefined ? undefined : { id, title: shortened(title) };
    }
    // The scans of the first read of this record are in the completeness already.
    const record = this.store.getKnowledgeWithTrustMany([id], []).get(id);
    return (
      record && {
        id,
        title: shortened(record.title),
        ...staleFlags(record),
      }
    );
  }

  private forgetOmittedRecent(context: ContextResult, id: string): void {
    const omission = context.omitted?.find((candidate) => candidate.section === "recentKnowledge");
    if (!omission) return;
    omission.count -= 1;
    if (omission.ids?.includes(id)) {
      omission.ids = omission.ids.filter((candidate) => candidate !== id);
      if (omission.ids.length === 0) delete omission.ids;
    } else if (omission.moreIds) {
      omission.moreIds -= 1;
      if (omission.moreIds === 0) delete omission.moreIds;
    }
    if (omission.count > 0) return;
    context.omitted = context.omitted!.filter((candidate) => candidate !== omission);
    if (context.omitted.length === 0) delete context.omitted;
  }

  private inferredKnowledge(
    sources: InferredPathSource[],
    projectId: string,
    firstRoundIds: ReadonlySet<string>,
  ): { matches: InferredMatches; scans: ScanCompleteness[] } {
    const weights = weighTaskPaths(sources);
    if (weights.size === 0) return { matches: { items: [], matchedIds: new Set() }, scans: [] };
    const wanted = INFERRED_POINTER_LIMIT + RECENT_KNOWLEDGE_LIMIT + firstRoundIds.size;
    const matchedIds = new Set<string>();
    const scans: ScanCompleteness[] = [];
    const ranked = this.searchIndex.knowledgeForWeightedPaths(
      new Map([...weights].map(([path, { weight }]) => [path, weight])),
      projectId,
      wanted,
      matchedIds,
      scans,
    );
    for (const id of firstRoundIds) matchedIds.delete(id);
    const matched = ranked
      .filter((item) => !firstRoundIds.has(item.id))
      .filter(
        (item) =>
          new Set(item.files.flatMap((file) => weights.get(file)?.sessionIds ?? [])).size >= INFERRED_MIN_SESSIONS,
      )
      .slice(0, INFERRED_POINTER_LIMIT + RECENT_KNOWLEDGE_LIMIT);
    if (matched.length === 0) return { matches: { items: [], matchedIds }, scans };
    const pending: PendingCompleteness[] = [];
    const trusted = this.store.getKnowledgeWithTrustMany(
      matched.map((item) => item.id),
      pending,
    );
    scans.push(...pending);
    const items = matched.flatMap((item): InferredKnowledge[] => {
      const record = trusted.get(item.id);
      if (!record || record.status !== "active" || record.projectId !== projectId) return [];
      const source = weights.get(item.matchedPath);
      return [
        {
          id: item.id,
          title: item.title,
          path: boundedPath(item.matchedPath),
          sourceSessionIds: source?.sourceSessionIds ?? [],
          ...staleFlags(record),
        },
      ];
    });
    return { matches: { items, matchedIds }, scans };
  }

  private contextHit(hit: RecallHit): RecallHit {
    const bounded = truncateAtSentenceBoundary(hit.excerpt, CONTEXT_EXCERPT_CHARS);
    return bounded.truncated ? { ...hit, excerpt: bounded.text, truncated: true } : hit;
  }

  /**
   * The reads behind the supplements, done before the context is fitted: the source Sessions (the first live Session
   * hits), their applied Knowledge and, per source, its parents and related Sessions. They choose nothing: the selector
   * after the fit (`contextSupplementsFor`) is the only place that chooses and counts. What they owe it:
   *
   * - The known ids at the start: every Session id of a Session section, shown or omitted (the ids the fit may still
   *   exclude), then everything an earlier read returned (an earlier source may take it).
   * - Each read holds `CONTEXT_SUPPLEMENT_ITEMS_PER_SOURCE` distinct ids new to the known set, or all there are, or it
   *   was cut. An item counts when its id is new; it then joins the set, so a second row of the same neighbour (A → B
   *   and B → A) never counts twice. Nothing is dropped inside a read.
   * - The meter is `(limit + known ids at the start) × ranges` (rule form 2: rows the caller can name before reading):
   *   a row either brings a new id, at most `limit` of which count, or repeats a known one, each at most once per
   *   range by the unique index. Every physical row costs one, chosen or not.
   *
   * So whatever the fit excludes and whatever earlier sources take, each source's selector finds its slots' worth of
   * usable candidates, or all there are, or the read was cut. A cut puts `context.supplementLinks` into the
   * completeness here, whichever sources the fit keeps: the fit measures the final text.
   */
  private readSupplementSources(context: ContextResult): SupplementRead {
    const relevant = context.relevant!;
    const sources = relevant.sessions.slice(0, CONTEXT_SUPPLEMENT_SOURCE_LIMIT).flatMap((hit) => {
      const record = this.store.getSessionById(hit.id);
      return record && !record.voided ? [record] : [];
    });
    const known = this.undecidedSessionIds(context);
    const appliedBySession =
      sources.length > 0
        ? this.store.appliedKnowledgeIdsBySessions(sources.map((record) => record.id))
        : new Map<string, string[]>();
    const scans: PendingCompleteness[] = [];
    const appliedKnowledge = this.store.getKnowledgeWithTrustMany(
      [...new Set([...appliedBySession.values()].flat())],
      scans,
    );
    const limit = CONTEXT_SUPPLEMENT_ITEMS_PER_SOURCE;
    const readLinks = (sourceSessionId: string, read: "parents" | "related"): SupplementLinkRead => {
      const meter: ReadMeter = { remaining: (limit + known.size) * LINK_READ_RANGES[read] };
      const budget = meter.remaining;
      let fresh = 0;
      const counts = (item: LinkSupplement): boolean => {
        if (known.has(item.id)) return false;
        known.add(item.id);
        fresh += 1;
        return true;
      };
      const result = readBounded(linkCandidates(this.db, read, sourceSessionId, 0), {
        accept: (row) => supplementLink(row, sourceSessionId),
        limit,
        meter,
        counts,
      });
      // Cut: the meter ran out before the read found its limit of ids new to the known set.
      const cut = result.state !== "ended" && fresh < limit;
      return { items: result.items, cut, examined: budget - meter.remaining, limit: budget };
    };
    const reads = sources.map((record): SupplementSourceRead => ({
      record,
      parents: readLinks(record.id, "parents"),
      related: readLinks(record.id, "related"),
    }));
    const marker = supplementLinksMarker(reads);
    context.completeness = combineCompleteness(context.completeness, [...(marker ? [marker] : []), ...scans]);
    return { reads, appliedBySession, appliedKnowledge };
  }

  /** Every Session id of a Session section, shown or omitted: the ids whose exclusion the fit can still change. */
  private undecidedSessionIds(context: ContextResult): Set<string> {
    const ids = new Set([
      ...(context.relevant?.sessions ?? []).map((session) => session.id),
      ...context.recentSessions.map((session) => session.id),
      ...context.recentDecisions.map((decision) => decision.sessionId),
    ]);
    for (const [id, section] of omittedIdsByContext.get(context) ?? []) {
      if (SESSION_SECTIONS.has(section)) ids.add(id);
    }
    return ids;
  }

  /** The ids a supplement may not repeat: everything the fitted context shows or lists as omitted. */
  private supplementExclusions(context: ContextResult): Set<string> {
    const relevant = context.relevant!;
    const excludedIds = new Set([
      ...relevant.sessions.map((session) => session.id),
      ...relevant.knowledge.map((knowledge) => knowledge.id),
    ]);
    for (const id of (omittedIdsByContext.get(context) ?? new Map<string, string>()).keys()) excludedIds.add(id);
    return excludedIds;
  }

  private appliedKnowledgeOf(
    record: WorkSessionRecord,
    appliedBySession: Map<string, string[]>,
    appliedKnowledge: Map<string, KnowledgeRecord>,
    excludedIds: ReadonlySet<string>,
  ): ContextSupplementIndicator[] {
    return (appliedBySession.get(record.id) ?? []).flatMap((id) => {
      const knowledge = appliedKnowledge.get(id);
      if (!knowledge || knowledge.status !== "active" || knowledge.projectId !== record.projectId) return [];
      if (excludedIds.has(knowledge.id)) return [];
      const includedBecause: ContextSupplementReason = { kind: "applied_knowledge", sourceSessionId: record.id };
      return [
        {
          type: "knowledge" as const,
          id: knowledge.id,
          title: knowledge.title,
          includedBecause,
          ...staleFlags(knowledge),
        },
      ];
    });
  }

  /**
   * The supplements of the fitted context, chosen from the reads done before the fit with the final exclusions. The
   * completeness was set by the reads and does not change here.
   */
  private contextSupplementsFor(context: ContextResult, read: SupplementRead): ContextSupplementIndicator[] {
    const relevant = context.relevant!;
    const shown = new Set(relevant.sessions.slice(0, CONTEXT_SUPPLEMENT_SOURCE_LIMIT).map((hit) => hit.id));
    const excludedIds = this.supplementExclusions(context);
    const supplements: ContextSupplementIndicator[] = [];
    for (const source of read.reads) {
      if (!shown.has(source.record.id)) continue;
      if (supplements.length >= CONTEXT_SUPPLEMENT_LIMIT) break;
      const knowledgeCandidates = this.appliedKnowledgeOf(
        source.record,
        read.appliedBySession,
        read.appliedKnowledge,
        excludedIds,
      );
      // One sequence in priority order: parents, one applied Knowledge, related Sessions, the other Knowledge. This loop
      // is the only place that chooses and counts: a slot is used when a candidate is chosen, never before.
      const orderedCandidates = [
        ...source.parents.items,
        ...knowledgeCandidates.slice(0, 1),
        ...source.related.items,
        ...knowledgeCandidates.slice(1),
      ];
      let sourceCount = 0;
      for (const candidate of orderedCandidates) {
        if (sourceCount >= CONTEXT_SUPPLEMENT_ITEMS_PER_SOURCE || supplements.length >= CONTEXT_SUPPLEMENT_LIMIT) break;
        if (excludedIds.has(candidate.id)) continue;
        excludedIds.add(candidate.id);
        supplements.push(candidate);
        sourceCount += 1;
      }
    }
    // Appended last, so the fitting loop drops them first.
    const budgetOmitted = budgetOmittedRecentByContext.get(context);
    let inferredCount = 0;
    for (const item of inferredKnowledgeByRelevant.get(relevant)?.items ?? []) {
      if (inferredCount >= INFERRED_POINTER_LIMIT) break;
      if (supplements.some(({ id }) => id === item.id)) continue;
      if (excludedIds.has(item.id) && !budgetOmitted?.has(item.id)) continue;
      excludedIds.add(item.id);
      supplements.push({
        type: "knowledge",
        id: item.id,
        title: item.title,
        includedBecause: { kind: "inferred_path", path: item.path, sourceSessionIds: item.sourceSessionIds },
        ...staleFlags(item),
      });
      inferredCount += 1;
    }

    return supplements;
  }

  private getRelevantKnowledgePages(focus: ContextFocus, projectId?: string): RelevantKnowledgePageDigest[] {
    const exactTerms = contextTerms(focus);
    const pairTerms = taskPairTerms(focus, exactTerms);
    const terms = [...exactTerms, ...pairTerms];
    if (terms.length === 0) return [];
    const texts = this.store.knowledgePageTexts(projectId);
    const matches = texts
      .flatMap((page) =>
        page.sections.flatMap((section) => {
          const text = `${page.title} ${page.question} ${section.heading} ${section.content}`;
          const exact = matchCount(text, exactTerms);
          const pairs = matchCount(text, pairTerms);
          return exact > 0 || pairs >= PAGE_PAIR_MATCH_MINIMUM ? [{ page, section, score: exact + pairs }] : [];
        }),
      )
      .sort(
        (left, right) =>
          right.score - left.score ||
          right.page.updatedAt.localeCompare(left.page.updatedAt) ||
          left.page.slug.localeCompare(right.page.slug) ||
          left.section.heading.localeCompare(right.section.heading),
      );
    const uniqueMatches: Array<{ pageId: string; section: KnowledgePageSection }> = [];
    const sectionKeys = new Set<string>();
    for (const match of matches) {
      const key = `${match.section.heading}\u0000${match.section.content}\u0000${[...match.section.sourceSessionIds].sort().join("\u0000")}`;
      if (sectionKeys.has(key)) continue;
      sectionKeys.add(key);
      uniqueMatches.push({ pageId: match.page.id, section: match.section });
      if (uniqueMatches.length >= CONTEXT_PAGE_SECTION_LIMIT) break;
    }
    const records = this.store.knowledgePageRecords(uniqueMatches.map(({ pageId }) => pageId));
    const pagesToReview = texts.flatMap(({ id }) => records.get(id) ?? []).filter((page) => page.needsReview);
    for (const page of pagesToReview) {
      for (const reviewSection of page.reviewSections ?? []) {
        const section = page.sections.find((item) => item.heading === reviewSection.heading);
        if (!section) continue;
        const key = `${section.heading}\u0000${section.content}\u0000${[...section.sourceSessionIds].sort().join("\u0000")}`;
        if (sectionKeys.has(key)) continue;
        sectionKeys.add(key);
        uniqueMatches.push({ pageId: page.id, section });
      }
    }
    const reviewSectionsByPage = new Map<string, KnowledgePageReviewSection[]>();
    let remainingReviewSources = CONTEXT_REVIEW_SOURCE_LIMIT;
    for (const page of pagesToReview) {
      const reviewSections = limitKnowledgePageReviewSections(page.reviewSections ?? [], remainingReviewSources);
      remainingReviewSources -= reviewSections.reduce((count, section) => count + section.sources.length, 0);
      reviewSectionsByPage.set(page.id, reviewSections);
    }
    const pageDigests = new Map<string, RelevantKnowledgePageDigest>();
    let remainingSourceIds = CONTEXT_SOURCE_SESSION_LIMIT;
    for (const match of uniqueMatches) {
      const page = records.get(match.pageId);
      if (!page) continue;
      let digest = pageDigests.get(page.id);
      if (!digest) {
        digest = {
          id: page.id,
          ...(projectId ? {} : { projectId: page.projectId }),
          slug: page.slug,
          title: page.title,
          status: page.status,
          newSessionCount: page.newSessionCount,
          ...(page.needsReview ? { needsReview: true } : {}),
          sections: [],
        };
        pageDigests.set(page.id, digest);
      }
      const bounded = windowExcerpt(match.section.content, terms, CONTEXT_PAGE_SECTION_CHARS);
      const reviewSection = reviewSectionsByPage.get(page.id)?.find((item) => item.heading === match.section.heading);
      const sourceSessionIds = match.section.sourceSessionIds.slice(0, remainingSourceIds);
      remainingSourceIds -= sourceSessionIds.length;
      digest.sections.push({
        heading: match.section.heading,
        content: bounded.text,
        sourceSessionIds,
        ...(match.section.sourceSessionIds.length > sourceSessionIds.length
          ? { sourceSessionIdsOmittedCount: match.section.sourceSessionIds.length - sourceSessionIds.length }
          : {}),
        truncated: bounded.truncated,
        ...(reviewSection
          ? {
              reviewSources: reviewSection.sources,
              ...(reviewSection.omittedSourceCount
                ? { reviewOmittedSourceCount: reviewSection.omittedSourceCount }
                : {}),
              ...(reviewSection.reasons ? { reviewReasons: reviewSection.reasons } : {}),
            }
          : {}),
      });
    }
    const digests = [...pageDigests.values()];
    matchedPagesByDigests.set(digests, new Set(matches.map(({ page }) => page.id)));
    return digests;
  }

  private getPendingRequests(projectId?: string): ContextResult["pendingRequests"] {
    const reports = this.store.listOpenReportSynthesisRequests(projectId, 5);
    const backfills = this.store.listOpenMetadataBackfillRequests(projectId, 5);
    const cleanups = this.store.listOutstandingCleanupRequests({ projectId, status: "pending", pageSize: 5 });
    const knowledgeCandidates = this.store.openKnowledgeCandidateRequests(projectId);
    const knowledgeBacklog =
      projectId && knowledgeCandidates.length === 0 ? this.store.knowledgeCandidateBacklog(projectId) : undefined;
    return {
      reportSynthesis: reports.map((request) => ({
        ...withShownProjectName(request),
        sourceSessionIds: request.sourceSessionIds.slice(0, 5),
        ...(request.sourceSessionIds.length > 5
          ? { sourceSessionIdsOmittedCount: request.sourceSessionIds.length - 5 }
          : {}),
      })),
      metadataBackfill: backfills.map(withShownProjectName),
      ...(cleanups.outcome === "outstanding_cleanup_requests" && cleanups.requests.length > 0
        ? { outstandingCleanup: cleanups.requests }
        : {}),
      knowledgeCandidates: knowledgeCandidates.map(withShownProjectName),
      ...(knowledgeBacklog
        ? {
            knowledgeBacklog: {
              uncoveredSessions: knowledgeBacklog.uncoveredSessions,
              highValueSessions: knowledgeBacklog.highValueSessions,
              ...(knowledgeBacklog.unreadableRequests
                ? { unreadableRequests: knowledgeBacklog.unreadableRequests }
                : {}),
              requestWith: "work_request_knowledge_candidates" as const,
            },
          }
        : {}),
      agentDecisions: this.store.countPendingAgentDecisions(projectId),
      ...this.store.pendingKnowledgePages(projectId),
    };
  }

  private getMetadataFollowUps(projectId?: string): ContextResult["metadataFollowUps"] {
    const projectRoot = projectId ? this.store.getProjectById(projectId)?.rootPath : undefined;
    return (
      this.store.countMetadataBackfillFollowUps({ projectRoot }) ?? {
        needsBackfill: 0,
        changedFilesMissing: 0,
        verificationMissing: 0,
        verificationNotRun: 0,
      }
    );
  }

  private getConventions(projectId: string): ContextResult["conventions"] {
    const items = this.store
      .projectConventions(projectId)
      .filter(({ id }) => JSON.stringify(id).length - 2 <= CONTEXT_CONVENTION_ID_CHARS)
      .map(({ id, title, forked }) => ({
        id,
        title: shortenTitle(title.replace(/\s+/gu, " ").trim(), CONTEXT_PATH_ENTRY_TITLE_CHARS),
        ...(forked ? { forked } : {}),
      }));
    if (items.length === 0) return undefined;
    const conventions = { readWith: CONTEXT_CONVENTIONS_READ_WITH, items } as const;
    while (JSON.stringify(conventions).length > CONTEXT_CONVENTIONS_BLOCK_CHARS) {
      const longest = items.reduce((widest, item) =>
        Array.from(item.title).length > Array.from(widest.title).length ? item : widest,
      );
      const points = Array.from(longest.title);
      if (points.length > 2) {
        longest.title = `${points
          .slice(0, Math.max(1, points.length - 5))
          .join("")
          .trimEnd()}…`;
      } else if (items.length > 1) {
        items.pop();
      } else {
        return undefined;
      }
    }
    return conventions;
  }

  /** The newest active Knowledge, with what could not be told of it in the completeness of `context`. */
  private getRecentKnowledge(
    context: Pick<ContextResult, "completeness">,
    projectId?: string,
  ): ProjectScopedItem<KnowledgeDigest>[] {
    const result = this.store.searchKnowledge({ projectId, status: "active", limit: RECENT_KNOWLEDGE_LIMIT });
    if (result.outcome !== "knowledge") return [];
    if (result.completeness)
      context.completeness = combineCompleteness(context.completeness, [result.completeness as ScanCompleteness]);
    const digests = result.items.map((knowledge) => this.contextKnowledgeDigest(knowledge));
    return digests.map(projectId ? withoutProjectFields : withShownProjectName);
  }

  private contextSessionDigest(
    session: WorkSessionRecord,
    pendingItems: OutstandingItem[],
  ): ReturnType<typeof toSessionDigest> {
    const digest = toSessionDigest(session, this.openItemsForSession(session, pendingItems));
    const bounded = truncateAtSentenceBoundary(session.summary, DIGEST_SUMMARY_LENGTH);
    return {
      ...digest,
      summary: bounded.text,
      ...(bounded.truncated ? { summaryTruncated: true } : {}),
    };
  }

  private openItemsForSession(session: WorkSessionRecord, pendingItems: OutstandingItem[]): string[] {
    return openItemsShownUnder(session.id, pendingItems).map(
      (item) => truncateAtSentenceBoundary(item.text, DIGEST_ITEM_LENGTH).text,
    );
  }

  private groupOutstandingItems(items: OutstandingItem[]): Map<string, OutstandingItem[]> {
    const grouped = new Map<string, OutstandingItem[]>();
    for (const item of items) {
      const group = grouped.get(item.sourceSessionId) ?? [];
      group.push(item);
      grouped.set(item.sourceSessionId, group);
    }
    return grouped;
  }

  private outstandingItemDigest(result: {
    items: Array<OutstandingItem & { possiblyDone?: true; possibleDuplicateOf?: number }>;
    total: number;
    completeness: ScanCompleteness;
  }): RelatedOutstandingItems {
    return {
      items: result.items.map((item) => {
        const text = truncateAtSentenceBoundary(item.text, 400);
        const title = truncateAtSentenceBoundary(item.sourceSessionTitle, 160);
        return {
          id: item.id,
          sourceSessionId: item.sourceSessionId,
          sourceSessionTitle: title.text,
          sourceSessionCompletedAt: item.sourceSessionCompletedAt,
          text: text.text,
          ...(text.truncated ? { textTruncated: true } : {}),
          ...(title.truncated ? { sourceSessionTitleTruncated: true } : {}),
          ...(item.possiblyDone ? { possiblyDone: true as const } : {}),
          ...(item.possibleDuplicateOf !== undefined ? { possibleDuplicateOf: item.possibleDuplicateOf } : {}),
        };
      }),
      total: result.total,
      omitted: Math.max(0, result.total - result.items.length),
      completeness: result.completeness,
      ...(result.total > 0
        ? {
            hint: result.items.some((item) => item.possibleDuplicateOf !== undefined)
              ? `${RELATED_OUTSTANDING_HINT} ${POSSIBLE_DUPLICATE_HINT}`
              : RELATED_OUTSTANDING_HINT,
          }
        : {}),
    };
  }

  private contextOutstandingItemDigest(result: {
    items: OutstandingItem[];
    total: number;
    completeness: ScanCompleteness;
  }): ContextRelatedOutstandingItems {
    return {
      items: result.items.map((item) => {
        const text = truncateAtSentenceBoundary(item.text, CONTEXT_EXCERPT_CHARS);
        return {
          id: item.id,
          sourceSessionId: item.sourceSessionId,
          text: text.text,
          ...(text.truncated ? { textTruncated: true } : {}),
        };
      }),
      total: result.total,
      omitted: Math.max(0, result.total - result.items.length),
      ...(result.completeness.state !== "complete" ? { completeness: result.completeness } : {}),
      ...(result.total > 0 ? { hint: RELATED_OUTSTANDING_HINT } : {}),
    };
  }

  private contextContinuedDigest(digest: RelatedOutstandingItems): ContextRelatedOutstandingItems {
    const { completeness, ...rest } = digest;
    return {
      ...rest,
      ...(completeness.state !== "complete" ? { completeness } : {}),
      items: digest.items.map((item) => {
        const text = truncateAtSentenceBoundary(item.text, CONTEXT_EXCERPT_CHARS);
        return {
          id: item.id,
          sourceSessionId: item.sourceSessionId,
          text: text.text,
          ...(text.truncated || item.textTruncated ? { textTruncated: true } : {}),
        };
      }),
    };
  }

  private boundOutstandingItem(item: OutstandingItem): ContextOutstandingItem {
    const bounded = truncateAtSentenceBoundary(item.text, CONTEXT_OUTSTANDING_ITEM_TEXT_LENGTH);
    return { ...item, text: bounded.text, ...(bounded.truncated ? { textTruncated: true } : {}) };
  }

  private contextKnowledgeDigest(knowledge: KnowledgeRecord): KnowledgeDigest {
    const digest = toKnowledgeDigest(knowledge);
    const bounded = truncateAtSentenceBoundary(knowledge.body, DIGEST_KNOWLEDGE_LENGTH);
    return {
      ...digest,
      excerpt: bounded.text,
      ...(bounded.truncated ? { excerptTruncated: true } : {}),
    };
  }

  /** From workSummary.decisions only: note/closing events mostly record process state, not decisions. */
  private getRecentDecisions(projectId?: string): RelevantDecisionDigest[] {
    // One project's live Sessions, its tracked check a constant (`GIVEN_PROJECT_TRACKED_SQL`), or the tracked
    // projects' merged; newest first, stopping at the limit, however far back the decisions are.
    const rows = newestTested<{
      id: string;
      title: string;
      completed_at: string;
      walk_seq: number;
      work_summary_json: string;
    }>(
      this.db,
      { projects: projectId ? { id: projectId } : "tracked", voided: "exclude" },
      {
        columns: `s.id, s.title, s.completed_at, s.walk_seq, s.work_summary_json`,
        tests: {
          sql: `${projectId ? `${GIVEN_PROJECT_TRACKED_SQL} AND` : ""}
            ${MAY_HAVE_DECISIONS_SQL}`,
          parameters: projectId ? [projectId] : [],
        },
        limit: RECENT_DECISION_LIMIT,
      },
    );
    return rows
      .flatMap((row) => {
        const { values, marks } = readFields("sessions", row, ["workSummary"]);
        return decisionDigests(
          { sessionId: row.id, sessionTitle: row.title, completedAt: row.completed_at },
          { decisions: values.workSummary?.decisions ?? [], unreadable: marks.unreadable !== undefined },
        );
      })
      .slice(0, RECENT_DECISION_LIMIT);
  }
}
