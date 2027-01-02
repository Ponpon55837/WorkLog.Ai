import {
  foldForSearch,
  lowercaseSpans,
  shownProject,
  withShownProjectName,
  type AgentKnowledgeQueryResult,
  type ProjectRecord,
  type RecallResult,
  type SearchQueryResult,
  type SessionCursorListResult,
} from "@work-intelligence/core";
import { sliceWholeCharacters, truncateText } from "@work-intelligence/shared";
import { sessionSource, type AgentStore } from "@work-intelligence/storage";
import { scopeProject, withoutProjectFields, type ProjectFields } from "./project-scope.js";
import { everyCode } from "./receipt-shape.js";

const COMPACT_KNOWLEDGE_VIEW = {
  view: "compact",
  readFull:
    "Items omit body, tags, references, appliesTo and trust signals: read one with work_get_knowledge_history (view current).",
} as const;
// work_recall keeps each hit's matched fields in strength order up to this many (there are 11 possible names).
const RECALL_MATCHED_IN_LIMIT = 4;

/** The keys of each member of a union, where `keyof` has only those all of them share. */
type KeyOf<Union> = Union extends unknown ? keyof Union & string : never;
type Unsaid<Result, Answer extends (...args: never[]) => unknown> = Exclude<KeyOf<Result>, KeyOf<ReturnType<Answer>>>;
/** What the store knows and an answer leaves out. @internal test-only */
export const UNSAID = {
  work_list_sessions: everyCode<Unsaid<SessionCursorListResult, typeof sessionsAnswer>>({
    createdKnowledge: true,
    searchSkippedRecords: true,
    timeZone: true,
  }),
  work_search_knowledge: everyCode<Unsaid<AgentKnowledgeQueryResult, typeof knowledgeAnswer>>({
    projects: true,
    searchSkippedRecords: true,
  }),
  work_recall: everyCode<Unsaid<RecallResult, typeof scopedRecall>>({}),
  work_search: everyCode<Unsaid<SearchQueryResult, typeof searchAnswer>>({}),
};

export function isSessionHit(hit: { type: string }): boolean {
  return hit.type === "session";
}

/** A list's total, which only its first page has: a cursor page has no such field. */
export function totalField(total: number | undefined): { total?: number } {
  return total === undefined ? {} : { total };
}

/** The answer of `work_list_sessions`, and with no items its frame F (`answerFrameLength`). */
export function sessionsAnswer<Item>(page: Omit<SessionCursorListResult, "items"> & { items: Item[] }) {
  return {
    outcome: page.outcome,
    ...(page.project ? { project: page.project } : {}),
    items: page.items,
    completeness: page.completeness,
    ...totalField(page.total),
    ...(page.unreadableSessions ? { unreadableSessions: page.unreadableSessions } : {}),
    ...(page.warnings?.length ? { warnings: page.warnings } : {}),
  };
}

/**
 * The answer of `work_search_knowledge`, and with no items its frame F (`answerFrameLength`): a scoped read names its
 * project once (with its root) and its items come without the project fields; a read across projects gives only their
 * number, because each item names its own and F must not grow with the projects tracked.
 */
export function knowledgeAnswer<Item>(result: AgentKnowledgeQueryResult<Item>, compact: boolean) {
  const { project } = result;
  return {
    outcome: result.outcome,
    ...(project ? { project: scopeProject(project) } : { projectCount: result.projects.length }),
    ...(compact ? COMPACT_KNOWLEDGE_VIEW : {}),
    ...(result.match ? { match: result.match } : {}),
    items: result.items,
    completeness: result.completeness,
    ...totalField(result.total),
    ...(result.relaxedMatches
      ? { relaxedMatches: project ? result.relaxedMatches.map(withoutProjectFields) : result.relaxedMatches }
      : {}),
    ...(result.otherStatusMatches ? { otherStatusMatches: result.otherStatusMatches } : {}),
    ...(result.otherStatusFullMatches ? { otherStatusFullMatches: result.otherStatusFullMatches } : {}),
    ...(result.effectiveQuery ? { effectiveQuery: result.effectiveQuery } : {}),
    ...(result.queryTruncated ? { queryTruncated: result.queryTruncated } : {}),
    ...(result.termHits ? { termHits: result.termHits } : {}),
    ...(result.termHitsTruncated ? { termHitsTruncated: result.termHitsTruncated } : {}),
    ...(result.warnings?.length ? { warnings: result.warnings } : {}),
    ...(result.hint ? { hint: result.hint } : {}),
  };
}

export function recallAnswer(
  result: RecallResult,
  sources: ReturnType<ReturnType<AgentStore["sessionSources"]>["of"]>,
  scoped: boolean,
) {
  const hits = result.hits.map((hit) => ({
    ...hit,
    matchedIn: hit.matchedIn.slice(0, RECALL_MATCHED_IN_LIMIT),
    ...(hit.section ? { section: truncateText(hit.section, 24) } : {}),
    ...(isSessionHit(hit) ? { checkout: sources.get(hit.id)! } : {}),
  }));
  return scoped && result.project ? scopedRecall(result, result.project, hits) : { ...result, hits };
}

function scopedRecall<Hit extends ProjectFields>(result: RecallResult, { id, name }: ProjectRecord, hits: Hit[]) {
  return {
    outcome: result.outcome,
    project: shownProject({ id, name }),
    ...(result.timeZone ? { timeZone: result.timeZone } : {}),
    confidence: result.confidence,
    knowledgeConfidence: result.knowledgeConfidence,
    hits: hits.map(withoutProjectFields),
    ...(result.omitted ? { omitted: result.omitted } : {}),
    ...(result.termHits ? { termHits: result.termHits } : {}),
    ...(result.termHitsTruncated ? { termHitsTruncated: result.termHitsTruncated } : {}),
    completeness: result.completeness,
  };
}

export function searchAnswer(result: SearchQueryResult, q: string, scoped: boolean) {
  const queryTerms = foldForSearch(q).match(/[\p{L}\p{M}\p{N}_-]+/gu) ?? [];
  const hits = result.hits.map(({ session, matchedIn, matchedVia, section, excerpt }) => {
    const summary = foldForSearch(session.summary);
    const excerptSource =
      matchedIn === "title" && queryTerms.some((term) => summary.includes(term)) ? session.summary : excerpt;
    const compactExcerpt = compactSearchExcerpt(excerptSource, queryTerms, 110);
    return {
      id: session.id,
      ...(!scoped
        ? withShownProjectName({
            projectId: session.projectId,
            ...(session.projectName ? { projectName: session.projectName } : {}),
          })
        : {}),
      title: session.title,
      date: session.completedAt,
      ...(matchedIn ? { matchedIn } : {}),
      ...(matchedVia ? { matchedVia } : {}),
      ...(section ? { section: truncateText(section, 80) } : {}),
      excerpt: compactExcerpt.text,
      ...(compactExcerpt.truncated ? { truncated: true } : {}),
      verificationStatus: session.verificationStatus,
      ...(session.partiallyVerified ? { partiallyVerified: true } : {}),
      ...(session.unreadable ? { unreadable: session.unreadable } : {}),
      checkout: sessionSource(session.checkout),
    };
  });
  return {
    outcome: result.outcome,
    ...(result.timeZone ? { timeZone: result.timeZone } : {}),
    confidence: result.confidence,
    hits,
    ...(result.omitted ? { omitted: result.omitted } : {}),
    ...(result.termHits ? { termHits: result.termHits } : {}),
    ...(result.termHitsTruncated ? { termHitsTruncated: result.termHitsTruncated } : {}),
    completeness: result.completeness,
  };
}

function compactSearchExcerpt(
  value: string,
  terms: readonly string[],
  maxLength: number,
): { text: string; truncated: boolean } {
  if (value.length <= maxLength) return { text: value, truncated: false };
  const folded = foldForSearch(value);
  const found = terms.reduce((best, term) => {
    const found = folded.indexOf(term);
    return found >= 0 && (best < 0 || found < best) ? found : best;
  }, -1);
  const position = found < 0 ? found : lowercaseSpans(value)(found, found).start;
  const leadingMarker = position > Math.floor(maxLength / 3);
  const contentLength = maxLength - (leadingMarker ? 2 : 1);
  const start = Math.max(
    0,
    Math.min(position < 0 ? 0 : position - Math.floor(contentLength / 3), value.length - contentLength),
  );
  return {
    text: `${start > 0 ? "…" : ""}${sliceWholeCharacters(value, start, start + contentLength).trimEnd()}…`,
    truncated: true,
  };
}
