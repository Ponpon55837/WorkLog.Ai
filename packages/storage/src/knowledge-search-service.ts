import { combineCompleteness, KNOWLEDGE_STATUSES, parseListSearchTerms } from "@work-intelligence/core";
import type {
  AgentKnowledgeQueryAnswer,
  CompactKnowledgeItem,
  KnowledgeCursorQuery,
  KnowledgeCursorResult,
  KnowledgeKind,
  KnowledgeQuery,
  KnowledgeRecord,
  KnowledgeSkippedResult,
  KnowledgeStatus,
  PendingCompleteness,
  RelaxedKnowledgeMatch,
} from "@work-intelligence/core";
import type { KnowledgeCount } from "./knowledge-repository.js";
import type { KnowledgeRankHit, KnowledgeRankOptions, KnowledgeRanking } from "./search-repository.js";
import { excerptAround } from "./search-text.js";
import { isIndexUnreadable } from "./projector/read-gate.js";
import { staleFlags } from "./stale-flags.js";

type CursorAnswer<Item> =
  KnowledgeCursorResult<Item> | KnowledgeSkippedResult | { outcome: "invalid_cursor"; reason: string };

export interface KnowledgeSearchServiceDependencies {
  searchKnowledgeByCursor(options: KnowledgeCursorQuery): CursorAnswer<KnowledgeRecord>;
  searchKnowledgeCompactByCursor(
    options: KnowledgeCursorQuery<CompactKnowledgeItem>,
  ): CursorAnswer<CompactKnowledgeItem>;
  countKnowledge(options: KnowledgeQuery & { status: KnowledgeStatus }): KnowledgeCount;
  rankKnowledge(options: KnowledgeRankOptions): KnowledgeRanking;
  getKnowledgeWithTrustMany(knowledgeIds: string[], scans: PendingCompleteness[]): Map<string, KnowledgeRecord>;
}

const RELAXED_MATCH_LIMIT = 3;
const RELAXED_EXCERPT_CHARS = 400;
const RELAXED_APPLIES_TO_LIMIT = 3;

function toRelaxedMatch(record: KnowledgeRecord, hit: KnowledgeRankHit): RelaxedKnowledgeMatch {
  const body = record.body.replace(/\s+/g, " ").trim();
  const appliesTo = record.appliesTo.slice(0, RELAXED_APPLIES_TO_LIMIT);
  const omittedAppliesTo = record.appliesTo.length - appliesTo.length;
  return {
    id: record.id,
    projectId: record.projectId,
    ...(record.projectName ? { projectName: record.projectName } : {}),
    kind: record.kind,
    status: record.status,
    title: record.title,
    ...(appliesTo.length > 0 ? { appliesTo } : {}),
    ...(omittedAppliesTo > 0 ? { appliesToOmittedCount: omittedAppliesTo } : {}),
    matchedTerms: hit.matchedTerms,
    ...(hit.matchedPaths ? { matchedPaths: hit.matchedPaths } : {}),
    excerpt: excerptAround(body, hit.matchedTerms, RELAXED_EXCERPT_CHARS),
    ...(body.length > RELAXED_EXCERPT_CHARS ? { excerptTruncated: true as const } : {}),
    ...staleFlags(record),
    ...(record.review ? { needsReview: true as const } : {}),
  };
}

/** What to do next when no record holds every word: read the relaxed matches, ask another status, or rephrase. */
function noStrictMatchHint({
  status,
  ranking,
  relaxed,
  otherStatusMatches,
  otherStatusFullMatches,
  cutTo,
}: {
  status: KnowledgeStatus;
  ranking: KnowledgeRanking;
  relaxed: boolean;
  otherStatusMatches: Partial<Record<KnowledgeStatus, number>>;
  otherStatusFullMatches: Partial<Record<KnowledgeStatus, number>>;
  /** The words used, when the query had more. */
  cutTo?: { words: number; query: string };
}): string {
  const otherStatuses = Object.keys(otherStatusMatches) as KnowledgeStatus[];
  const noWordFound = ranking.termHits.length > 0 && ranking.termHits.every((entry) => entry.count === 0);
  return [
    isIndexUnreadable(ranking.completeness)
      ? "No Knowledge contains every word. The search index cannot be read yet (see completeness), so no relaxed matches were looked for; try again later."
      : relaxed
        ? "No Knowledge contains every word; relaxedMatches are digests sharing only their matchedTerms. Read one in full with work_get_knowledge_history (view current) before relying on it."
        : Object.keys(otherStatusFullMatches).length > 0
          ? `No ${status} Knowledge matched.`
          : noWordFound
            ? `No ${status} Knowledge in this scope contains any of these words (see termHits); rephrase or try work_recall.`
            : "Nothing matched; rephrase or try work_recall.",
    ...otherStatuses.map((other) =>
      otherStatusFullMatches[other]
        ? `${otherStatusFullMatches[other]} ${other} contain every word; pass status "${other}" to read them.`
        : `${otherStatusMatches[other]} ${other} share only some words (leads, not an answer); pass status "${other}" for their relaxedMatches.`,
    ),
    ...(cutTo
      ? [
          `The query was cut to its first ${cutTo.words} words (or word length); counts and any re-query use only: ${cutTo.query}`,
        ]
      : []),
    ...(ranking.queryTruncated
      ? ["The relaxed search cut the query's extra terms or paths; matchedTerms are partial."]
      : []),
  ].join(" ");
}

export class KnowledgeSearchService {
  public constructor(private readonly dependencies: KnowledgeSearchServiceDependencies) {}

  public search(options: KnowledgeCursorQuery = {}): AgentKnowledgeQueryAnswer {
    return this.answer(options, (query) => this.dependencies.searchKnowledgeByCursor(query));
  }

  public searchCompact(
    options: KnowledgeCursorQuery<CompactKnowledgeItem> = {},
  ): AgentKnowledgeQueryAnswer<CompactKnowledgeItem> {
    return this.answer(options, (query) => this.dependencies.searchKnowledgeCompactByCursor(query));
  }

  /**
   * A query's page is a strict match when it holds items, and every later page continues it; only a first page with
   * none is answered with relaxed matches and counts. The strict fields frame the page, so they are part of its F.
   */
  private answer<Item>(
    options: KnowledgeCursorQuery<Item>,
    read: (query: KnowledgeCursorQuery<Item>) => CursorAnswer<Item>,
  ): AgentKnowledgeQueryAnswer<Item> {
    const query = options.query?.trim() || options.q?.trim() || "";
    if (!query) return read(options);
    const effective = parseListSearchTerms(query);
    const effectiveQuery =
      effective.warnings.length > 0
        ? effective.terms.map((term) => (/\s/u.test(term) ? `"${term}"` : term)).join(" ")
        : undefined;
    const strictFrame = { match: "strict" as const, ...(effectiveQuery !== undefined ? { effectiveQuery } : {}) };
    const { budget } = options;
    const strict = read({
      ...options,
      ...(budget ? { budget: { ...budget, frame: (frame) => budget.frame({ ...frame, ...strictFrame }) } } : {}),
    });
    if (strict.outcome !== "knowledge") return strict;
    if (strict.items.length > 0 || options.cursor !== undefined) {
      return {
        outcome: strict.outcome,
        ...(strict.project ? { project: strict.project } : {}),
        projects: strict.projects,
        ...strictFrame,
        items: strict.items,
        completeness: strict.completeness,
        ...(strict.total === undefined ? {} : { total: strict.total }),
        ...(strict.warnings ? { warnings: strict.warnings } : {}),
      };
    }

    // Reuse the project the strict search passed through the policy gate, never the raw input.
    const projectId = strict.project?.id;
    const status = options.status ?? "active";
    const ranking = this.dependencies.rankKnowledge({
      q: query,
      projectId,
      status,
      kind: options.kind,
      limit: RELAXED_MATCH_LIMIT,
    });
    const scans: PendingCompleteness[] = [];
    const records = this.dependencies.getKnowledgeWithTrustMany(
      ranking.hits.map((hit) => hit.id),
      scans,
    );
    const relaxedMatches = ranking.hits.flatMap((hit): RelaxedKnowledgeMatch[] => {
      const record = records.get(hit.id);
      if (!record) {
        return [];
      }
      return [toRelaxedMatch(record, hit)];
    });
    const {
      counts: otherStatusMatches,
      fullCounts: otherStatusFullMatches,
      truncated: countsTruncated,
    } = this.otherStatusMatches(query, status, projectId, options.kind, ranking);
    const warnings = [
      ...(strict.warnings ?? []),
      ...(countsTruncated
        ? [
            "Counting matches in other statuses skipped records above the per-record search size; otherStatusMatches may be low.",
          ]
        : []),
    ];
    const hint = noStrictMatchHint({
      status,
      ranking,
      relaxed: relaxedMatches.length > 0,
      otherStatusMatches,
      otherStatusFullMatches,
      ...(effectiveQuery !== undefined ? { cutTo: { words: effective.terms.length, query: effectiveQuery } } : {}),
    });
    // The list is empty and complete; the completeness speaks for the relaxed search's scans.
    return {
      outcome: strict.outcome,
      ...(strict.project ? { project: strict.project } : {}),
      projects: strict.projects,
      match: relaxedMatches.length > 0 ? "relaxed" : "none",
      items: strict.items,
      ...(relaxedMatches.length > 0 ? { relaxedMatches } : {}),
      ...(Object.keys(otherStatusMatches).length > 0 ? { otherStatusMatches } : {}),
      ...(Object.keys(otherStatusFullMatches).length > 0 ? { otherStatusFullMatches } : {}),
      ...(ranking.termHits.length > 0 ? { termHits: ranking.termHits } : {}),
      ...(ranking.termHitsTruncated ? { termHitsTruncated: true as const } : {}),
      ...(effectiveQuery !== undefined ? { effectiveQuery } : {}),
      ...(ranking.queryTruncated ? { queryTruncated: true as const } : {}),
      completeness: combineCompleteness(ranking.completeness, scans),
      ...(strict.total === undefined ? {} : { total: strict.total }),
      ...(warnings.length > 0 ? { warnings } : {}),
      hint,
    };
  }

  private otherStatusMatches(
    query: string,
    status: KnowledgeStatus,
    projectId: string | undefined,
    kind: KnowledgeKind | undefined,
    ranking: KnowledgeRanking,
  ): {
    counts: Partial<Record<KnowledgeStatus, number>>;
    fullCounts: Partial<Record<KnowledgeStatus, number>>;
    truncated: boolean;
  } {
    const counts: Partial<Record<KnowledgeStatus, number>> = {};
    const fullCounts: Partial<Record<KnowledgeStatus, number>> = {};
    let truncated = false;
    for (const other of KNOWLEDGE_STATUSES) {
      if (other === status) continue;
      const strict = this.dependencies.countKnowledge({ q: query, projectId, kind, status: other });
      truncated ||= strict.truncated;
      const count = strict.count > 0 ? strict.count : (ranking.totals[other] ?? 0);
      if (count > 0) counts[other] = count;
      if (strict.count > 0) fullCounts[other] = strict.count;
    }
    return { counts, fullCounts, truncated };
  }
}
