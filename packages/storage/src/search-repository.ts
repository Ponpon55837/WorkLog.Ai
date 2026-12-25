import type { DatabaseSync } from "node:sqlite";
import { COMPLETE, combineCompleteness, KNOWLEDGE_STATUSES } from "@work-intelligence/core";
import type {
  CalendarRange,
  KnowledgeKind,
  KnowledgeStatus,
  RecallConfidence,
  RecallField,
  RecallHit,
  RecallTermHits,
  Completeness,
  PendingCompleteness,
  ScanCompleteness,
} from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import { AppliesToFileIndex } from "./applies-to-file-index.js";
import {
  appliesToColumnSql,
  appliesToEntries,
  appliesToStrength,
  compileAppliesToStrengthEntry,
  createAppliesToBudget,
  hasAppliesToSql,
} from "./applies-to-match.js";
import {
  excerptAround,
  ftsTermExpression,
  normalizePath,
  normalizeReference,
  parseQueryWords,
  pathBasename,
  pathMatchStrength,
  tokenize,
  type PathContext,
  type QueryWord,
} from "./search-text.js";
import { LIST_SEARCH_CHARGE_FUNCTION, PATH_SEARCH_ROW_BYTES, runListSearchScan } from "./list-search-scan.js";
import { APPLIES_TO_FETCH_ROWS, AppliesToScanWindow } from "./query/applies-to-scan.js";
import { rangeClauses } from "./query/calendar-range.js";
import { windowHit, windowScan } from "./query/scan-window.js";
import { compareSqlText } from "./sql-text-order.js";
import type { DocType } from "./search-documents.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { catchUpForRead, projectionReadState, type BesideRead } from "./projector/read-gate.js";
import type { ProjectionDefinition } from "./projector/projector.js";
import { SEARCH } from "./projector/search.js";
import { LIVE_FEEDBACK_SQL } from "./query/validity.js";
import { continuationsAmong } from "./query/link-candidates.js";
import { byRowid, throughIndex } from "./database-schema.js";
import {
  byIdList,
  idListJson,
  givenTrackedProject,
  PROJECT_NAME_SQL,
  perTrackedProjectRow,
  TRACKED_PROJECT_OF,
  leadingProjects,
} from "./query/single-candidate.js";

export { CHANGED_FILES_NORMAL } from "./search-documents.js";

/** The name and root of a Knowledge row's project, each by the project's primary key. */
const KNOWLEDGE_PROJECT_COLUMNS = "tracked_project.name AS name, tracked_project.root_path AS root_path";
/** The order of a path scan's Knowledge: newest first, the write sequence breaking ties, as their project index holds it. */
const KNOWLEDGE_WALK_ORDER = "k.updated_at DESC, k.walk_seq DESC";
const DUPLICATE_RAW_WEIGHT_FACTOR = 0.1;
const PATH_WEIGHT = 4;
const WEIGHTED_PATH_LIMIT = 100;
const WEIGHTED_REFERENCE_ROW_LIMIT = 2_000;
const RECENCY_DAYS = 180;
const MAX_QUERY_TERMS = 32;
const MAX_QUERY_PATH_WORDS = 5;
const RECALL_APPLIES_TO_SHARE = 0.85;
const EXCERPT_LENGTH = 220;

const MAX_SYNONYM_TERMS = 32;
const SYNONYM_SCORE_WEIGHT = 0.2;
const MAX_SYNONYM_SCORE_SHARE = 0.25;
const MIN_QUERY_COVERAGE = 0.1;
// Matches only inside raw handoff text, such as a quoted query in old planning notes, stay "low".
const HIGH_CONFIDENCE_QUERY_COVERAGE = 0.5;
// Long imported handoffs mention many words in passing, and verification gaps name what was not done: both outranked
// records that answer the query.
const RAW_ONLY_COVERAGE_SHARE = 0.5;
const CONFIRMATION_BONUS = 0.04;
const CONFIRMATION_CAP = 5;
const CONTRADICTED_FACTOR = 0.7;
const CONTINUATION_SCORE_SHARE = 0.3;
const CONTINUATION_WINDOW = 100;
const KNOWLEDGE_PATH_RESERVE_SHARE = 0.15;
const KNOWLEDGE_PATH_RESERVE_MAX = 3;
const MAX_MATCHED_TERMS = 8;
const MAX_MATCHED_PATHS = 3;
// Reporting that "的" matched nothing only invites a pointless rephrase.
const ZERO_INFORMATION_CJK_WORDS = new Set([
  "的",
  "之",
  "與",
  "和",
  "及",
  "或",
  "跟",
  "讓",
  "把",
  "被",
  "對",
  "從",
  "在",
  "是",
  "了",
  "也",
  "就",
  "都",
  "而",
  "並",
  "但",
  "嗎",
  "呢",
  "吧",
]);
const CJK_RUN = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{3,}$/u;
const SOFTWARE_TERM_GROUPS = [
  ["endpoint", "API", "路由", "route"],
  ["慣例", "convention"],
  ["效能", "performance"],
  ["測試", "test"],
  ["設定", "config"],
  ["遷移", "migration"],
] as const;
const SOFTWARE_TERM_SYNONYMS = new Map<string, string[]>(
  SOFTWARE_TERM_GROUPS.flatMap((group) => {
    const terms = [...new Set(group.flatMap((term) => tokenize(term)))];
    return terms.map((term) => [term, terms.filter((synonym) => synonym !== term)] as const);
  }),
);

interface ScoredChunkRow {
  id: number;
  doc_type: DocType;
  doc_id: string;
  project_id: string;
  field: Exclude<RecallField, "path">;
  heading: string | null;
  weight: number;
  doc_date: string;
  content_hash: string | null;
  is_primary_raw: number;
  score: number;
}

/**
 * The chunks a full-text match hits, with their scores, filtered by `scope` (alias `c` for the chunk, `k` for its
 * Knowledge). The match drives: SQLite plans the FTS table first only when it is the outer loop, and with a plain join
 * and a `doc_type` filter it drove from the chunks and re-ran the full-text scan per chunk. Each hit's chunk is read by
 * its rowid (`byRowid`): with an index to choose, statistics that called the table small made it a scan of
 * `search_chunks` per hit. The Knowledge is read through its primary key by name and a raw chunk's first copy through
 * its content-hash index (docs/architecture.md, "資料庫沒有規劃器統計"). The tracked check is a join on the chunk's project
 * after the chunk, with a given project too: as `GIVEN_PROJECT_TRACKED_SQL` SQLite tests it in the first loop, once per
 * full-text hit of any project (15,564 hits: 141,602 VM steps against 79,645). Cost: one rowid seek per hit, a project
 * seek per hit in scope, a Knowledge seek per Knowledge hit and a content-hash seek per raw hit. Parameters: the match
 * expression, then the scope's.
 */
function scoredChunksSql(scope: { clause: string }): string {
  return `SELECT c.id, c.doc_type, c.doc_id, c.project_id, c.field, c.heading, c.weight, c.doc_date, c.content_hash,
           CASE WHEN c.content_hash IS NULL THEN 1 WHEN c.id = (
             SELECT primary_chunk.id FROM ${throughIndex("idx_search_chunks_raw_content_hash", "primary_chunk")}
             WHERE primary_chunk.project_id = c.project_id AND primary_chunk.content_hash = c.content_hash
               AND primary_chunk.field = 'raw'
             ORDER BY primary_chunk.doc_date ASC, primary_chunk.doc_id ASC, primary_chunk.id ASC LIMIT 1
           ) THEN 1 ELSE 0 END AS is_primary_raw,
           -bm25(search_fts) AS score
    FROM search_fts
    CROSS JOIN ${byRowid("search_chunks", "c")} ON c.id = search_fts.rowid
    CROSS JOIN ${TRACKED_PROJECT_OF("c.project_id")}
    LEFT JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON c.doc_type = 'knowledge' AND k.id = c.doc_id
    WHERE search_fts MATCH ? AND ${scope.clause}`;
}

interface PathRow {
  doc_type: DocType;
  doc_id: string;
  project_id: string;
  path: string;
  weight: number;
  doc_date: string;
}

interface DocAccumulator {
  type: DocType;
  id: string;
  projectId: string;
  date: string;
  fieldScore: number;
  /** The better of what was verified and what was not: the same words in both count once, as raw sections do. */
  verificationScore: number;
  bestSynonymChunk?: { id: number; score: number; field: RecallField };
  bestSynonymRaw?: { id: number; score: number; heading: string };
  /** The gaps' best chunks, apart from the others: an excerpt comes from them only when nothing else matched. */
  bestGaps?: { id: number; score: number };
  bestSynonymGaps?: { id: number; score: number };
  fields: Map<RecallField, number>;
  bestChunk?: { id: number; score: number; field: RecallField };
  bestRaw?: { id: number; score: number; heading: string };
  terms: Set<number>;
  structuredTerms: Set<number>;
  pathScore: number;
  matchedPaths: Set<string>;
  /** Set once the record is ranked as a match: whether it is a "high" one. */
  high?: boolean;
}

interface RankedDoc {
  doc: DocAccumulator;
  coverage: number;
  structuredCoverage: number;
  score: number;
}

export interface RecallOptions {
  q?: string;
  paths?: string[];
  projectId?: string;
  types?: DocType[];
  knowledgeStatuses?: KnowledgeStatus[];
  kind?: KnowledgeKind;
  matchAppliesTo?: boolean;
  /** Dated within these days; without it, any time. */
  range?: CalendarRange;
  limit: number;
  extraPathKnowledge?: number;
  knowledgeConfidenceLimit?: number;
  /** The best this many of each type are among the hits, past the limit when the other type fills it. */
  floorPerType?: number;
}

/**
 * What matched a read, without a list of it: the counts, and lookups into the ranking itself. The ranking is private,
 * so two reads of the same data compare equal although their scores age with the clock.
 */
export class RankedMatches {
  /** Every record the read reached, by `docKey`; `high` is set on the ones that matched. */
  readonly #docs: ReadonlyMap<string, DocAccumulator>;
  /** The matches, best first. */
  readonly #ordered: RankedDoc[];

  public constructor(
    public readonly totals: MatchTotals,
    /** The hits that are there only for `floorPerType`. */
    public readonly floor: Set<string>,
    docs: ReadonlyMap<string, DocAccumulator>,
    ordered: RankedDoc[],
  ) {
    this.#docs = docs;
    this.#ordered = ordered;
  }

  /** Whether this record matched, and if so whether it counts as a "high" confidence hit; undefined when it did not. */
  public strength(type: DocType, id: string): boolean | undefined {
    return this.#docs.get(docKey(type, id))?.high;
  }

  /** The matches of a type, best first. */
  public *ids(type: DocType): Iterable<string> {
    for (const { doc } of this.#ordered) if (doc.type === type) yield doc.id;
  }
}

type MatchTotals = Record<DocType, { count: number; high: number }>;

export interface ExtraPathKnowledge {
  id: string;
  title: string;
  matchedPath: string;
}

/** @internal test-only */
export interface WeightedPathKnowledge extends ExtraPathKnowledge {
  score: number;
  files: string[];
}

export interface RecallComputation {
  hits: RecallHit[];
  /** Absent while the index cannot be read. */
  matches?: RankedMatches;
  extraPathKnowledge?: ExtraPathKnowledge[];
  confidence: RecallConfidence;
  knowledgeConfidence: RecallConfidence;
  termHits?: RecallTermHits[];
  termHitsTruncated?: true;
  /** Partial when the appliesTo scan (window or match budget) or the path comparison left records unread. */
  completeness: Completeness;
}

export interface KnowledgeRankOptions {
  q: string;
  projectId?: string;
  status: KnowledgeStatus;
  kind?: KnowledgeKind;
  limit: number;
}

export interface KnowledgeRankHit {
  id: string;
  score: number;
  matchedTerms: string[];
  matchedPaths?: string[];
}

export interface KnowledgeRanking {
  totals: Partial<Record<KnowledgeStatus, number>>;
  hits: KnowledgeRankHit[];
  termHits: RecallTermHits[];
  termHitsTruncated?: true;
  /** Partial when the appliesTo scan or the path comparison skipped records. */
  completeness: Completeness;
  queryTruncated?: true;
}

function docKey(type: DocType, id: string): string {
  return `${type}:${id}`;
}

function isZeroInformationWord(word: QueryWord): boolean {
  return ZERO_INFORMATION_CJK_WORDS.has(word.word);
}

function isCjkRun(word: QueryWord): boolean {
  return CJK_RUN.test(word.word.normalize("NFKC"));
}

function countTermHits(words: QueryWord[], terms: string[], docs: Iterable<DocAccumulator>): RecallTermHits[] {
  const documents = [...docs];
  return words
    .filter((word) => !isZeroInformationWord(word))
    .flatMap((word) => {
      const indexes = word.terms.map((term) => terms.indexOf(term)).filter((index) => index >= 0);
      if (indexes.length === 0) return [];
      const required = isCjkRun(word) ? Math.ceil(indexes.length / 2) : 1;
      let count = 0;
      for (const doc of documents) {
        if (indexes.filter((index) => doc.terms.has(index)).length >= required) {
          count += 1;
        }
      }
      return [{ term: word.word, count }];
    });
}

/**
 * Among equally scored documents of one date: by type, then id, in byte order. The answer is then a function of the
 * records, not of the order their rows were written in.
 */
function compareRanked(left: RankedDoc, right: RankedDoc): number {
  return (
    right.score - left.score ||
    right.doc.date.localeCompare(left.doc.date) ||
    compareSqlText(left.doc.type, right.doc.type) ||
    compareSqlText(left.doc.id, right.doc.id)
  );
}

/** What SQLite's lower() does, which folds ASCII letters only. */
function asciiLowerCase(value: string): string {
  return value.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
}

/** The stronger stored path, and among equally strong ones the first in byte order, is the one an answer names. */
function namesBefore(strength: number, path: string, best: { strength: number; path: string }): boolean {
  return strength > best.strength || (strength === best.strength && compareSqlText(path, best.path) < 0);
}

function bestSynonymScore(doc: DocAccumulator): number {
  return Math.max(doc.bestSynonymChunk?.score ?? 0, doc.bestSynonymRaw?.score ?? 0, doc.bestSynonymGaps?.score ?? 0);
}

function isSynonymOnly(doc: DocAccumulator): boolean {
  const synonymScore = bestSynonymScore(doc);
  return synonymScore > 0 && doc.fieldScore + (doc.bestRaw?.score ?? 0) <= 0 && doc.matchedPaths.size === 0;
}

function isConfidentEntry(entry: RankedDoc): boolean {
  return entry.doc.matchedPaths.size > 0 || entry.structuredCoverage >= HIGH_CONFIDENCE_QUERY_COVERAGE;
}

function expandSoftwareTermSynonyms(terms: string[]): string[] {
  const originalTerms = new Set(terms);
  return [...new Set(terms.flatMap((term) => SOFTWARE_TERM_SYNONYMS.get(term) ?? []))]
    .filter((term) => !originalTerms.has(term))
    .slice(0, MAX_SYNONYM_TERMS);
}

/**
 * The completeness of a ranked read: the index it read, the appliesTo scan, and stored paths too long to compare
 * (`examined` counts them).
 */
function scanCompleteness(index: Completeness, appliesToScan: ScanCompleteness, pathScanSkipped: number): Completeness {
  return combineCompleteness(index, [
    appliesToScan,
    ...(pathScanSkipped > 0
      ? [windowHit("search.pathRowBytes", pathScanSkipped, PATH_SEARCH_ROW_BYTES, "work_budget")]
      : []),
  ]);
}

export class SearchRepository {
  private readonly readOnly: boolean;

  public constructor(
    private readonly db: DatabaseSync,
    { readOnly = false }: { readOnly?: boolean } = {},
  ) {
    this.readOnly = readOnly;
  }

  /** One bounded try to apply what the index has not, before the transaction that reads it. */
  public catchUp(beside: readonly ProjectionDefinition[] = []): void {
    catchUpForRead(this.db, [SEARCH, ...beside], { readOnly: this.readOnly });
  }

  /**
   * `read` in one snapshot with the state of the index, or `unreadable` while the stored rows may not be read. A read of
   * `projectId` or, without one, of every tracked project. The state is what the rows read in the same snapshot may be
   * told as: `completeness` is complete only when every change is applied and nothing of those projects was passed over.
   */
  private readIndex<T>(
    projectId: string | undefined,
    unreadable: (completeness: PendingCompleteness) => T,
    read: (completeness: Completeness, behind: boolean) => T,
    beside: readonly ProjectionDefinition[] = [],
  ): T {
    this.catchUp(beside);
    return runReadTransaction(this.db, () => {
      const state = projectionReadState(this.db, [SEARCH], projectId === undefined ? "tracked" : [projectId]);
      const { completeness } = state;
      if (!state.readable) return unreadable(completeness as PendingCompleteness);
      return read(completeness, completeness.state === "pending" && completeness.reason === "behind");
    });
  }

  /** How many rows of the index a project has, for the record of its deletion. */
  public projectRowCounts(projectId: string): { chunks: number; fts: number; paths: number } {
    return this.db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM search_chunks WHERE project_id = $project) AS chunks,
           (SELECT COUNT(*) FROM search_fts f JOIN search_chunks c ON c.id = f.rowid
             WHERE c.project_id = $project) AS fts,
           (SELECT COUNT(*) FROM ${throughIndex("idx_search_paths_path", "sp")} WHERE sp.project_id = $project) AS paths`,
      )
      .get({ $project: projectId }) as { chunks: number; fts: number; paths: number };
  }

  /** `beside` is read whatever the state of the search index is. */
  public recall<T = never>(options: RecallOptions, beside?: BesideRead<T>): RecallComputation & { beside?: T } {
    const withBeside = (computed: RecallComputation) => (beside ? { ...computed, beside: beside.read() } : computed);
    return this.readIndex(
      options.projectId,
      (completeness) => withBeside({ hits: [], confidence: "none", knowledgeConfidence: "none", completeness }),
      (completeness, behind) => withBeside(this.recallRows(options, completeness, behind)),
      beside ? [beside.projection] : [],
    );
  }

  private recallRows(options: RecallOptions, index: Completeness, behind: boolean): RecallComputation {
    const { words, terms, termsTruncated, idf, docs, ranked, pathScanSkipped, appliesToScan, totals } = this.rank(
      options,
      behind,
    );
    const excerptTerms = terms
      .map((term, index) => ({ term, idf: idf[index] ?? 0 }))
      .sort((left, right) => right.idf - left.idf)
      .map((entry) => entry.term);
    const ordered = this.preferContinuations(ranked);
    const page = this.reserveKnowledgeSlots(ordered, options.limit);
    const floor = this.belowFloor(ordered, page, options.floorPerType ?? 0);
    // Floor records stay behind the page, so none outranks a page record of its type and each gives way first.
    const selected = [...this.preferKnowledgeOverSource(page), ...floor];
    const matches = new RankedMatches(totals, new Set(floor.map((entry) => entry.doc.id)), docs, ordered);
    const returned = selected.flatMap((entry) => {
      const hit = this.toHit(entry.doc, entry.score, excerptTerms);
      return hit ? [{ entry, hit }] : [];
    });
    const hits = returned.map(({ hit }) => hit);
    const extraPathKnowledge = options.extraPathKnowledge
      ? this.extraPathKnowledgeBeyond(ranked, selected, options.extraPathKnowledge)
      : [];
    const confidenceOf = (entries: Array<{ entry: RankedDoc }>): RecallConfidence =>
      entries.length === 0 ? "none" : entries.some(({ entry }) => isConfidentEntry(entry)) ? "high" : "low";
    const confidence = confidenceOf(returned);
    const returnedKnowledge = returned.filter(({ entry }) => entry.doc.type === "knowledge");
    const knowledgeConfidence = confidenceOf(
      options.knowledgeConfidenceLimit === undefined
        ? returnedKnowledge
        : returnedKnowledge.slice(0, options.knowledgeConfidenceLimit),
    );
    const termHits = countTermHits(words, terms, docs.values());
    return {
      hits,
      matches,
      ...(extraPathKnowledge.length > 0 ? { extraPathKnowledge } : {}),
      confidence,
      knowledgeConfidence,
      ...(termHits.some((entry) => entry.count === 0) ? { termHits } : {}),
      ...(termsTruncated ? { termHitsTruncated: true as const } : {}),
      completeness: scanCompleteness(index, appliesToScan, pathScanSkipped),
    };
  }

  public rankKnowledge(options: KnowledgeRankOptions): KnowledgeRanking {
    return this.readIndex<KnowledgeRanking>(
      options.projectId,
      (completeness) => ({ totals: {}, hits: [], termHits: [], completeness }),
      (completeness, behind) => this.rankKnowledgeRows(options, completeness, behind),
    );
  }

  private rankKnowledgeRows(options: KnowledgeRankOptions, index: Completeness, behind: boolean): KnowledgeRanking {
    const paths = options.q
      .split(/\s+/u)
      .flatMap((word) => normalizeReference(word))
      .filter((reference) => reference.kind === "path")
      .map((reference) => reference.value);
    const uniquePaths = [...new Set(paths)];
    const { words, terms, termsTruncated, docs, ranked, appliesToScan, pathScanSkipped } = this.rank(
      {
        q: options.q,
        paths: uniquePaths.slice(0, MAX_QUERY_PATH_WORDS),
        projectId: options.projectId,
        types: ["knowledge"],
        knowledgeStatuses: [...KNOWLEDGE_STATUSES],
        ...(options.kind ? { kind: options.kind } : {}),
        matchAppliesTo: true,
        limit: options.limit,
      },
      behind,
    );
    const queryTruncated = uniquePaths.length > MAX_QUERY_PATH_WORDS || termsTruncated;
    const matches = ranked.filter((entry) => entry.doc.terms.size > 0 || entry.doc.matchedPaths.size > 0);
    const statuses = this.knowledgeStatuses([...docs.values()].map((doc) => doc.id));
    const totals: Partial<Record<KnowledgeStatus, number>> = {};
    for (const entry of matches) {
      const status = statuses.get(entry.doc.id);
      if (status) totals[status] = (totals[status] ?? 0) + 1;
    }
    const termHits = countTermHits(
      words,
      terms,
      [...docs.values()].filter((doc) => statuses.get(doc.id) === options.status),
    );
    return {
      totals,
      termHits,
      ...(termsTruncated ? { termHitsTruncated: true as const } : {}),
      hits: matches
        .filter((entry) => statuses.get(entry.doc.id) === options.status)
        .slice(0, options.limit)
        .map(({ doc, score }) => ({
          id: doc.id,
          score: Math.round(score * 1000) / 1000,
          matchedTerms: terms.filter((_, index) => doc.terms.has(index)).slice(0, MAX_MATCHED_TERMS),
          ...(doc.matchedPaths.size > 0 ? { matchedPaths: [...doc.matchedPaths].slice(0, MAX_MATCHED_PATHS) } : {}),
        })),
      completeness: scanCompleteness(index, appliesToScan, pathScanSkipped),
      ...(queryTruncated ? { queryTruncated: true as const } : {}),
    };
  }

  /**
   * Ranked Knowledge for weighted paths. When `scans` is given, the scans behind the ranking are added to it: the cut to
   * the heaviest paths, the appliesTo window with its match budget, and the window of newest path references.
   */
  public knowledgeForWeightedPaths(
    weights: ReadonlyMap<string, number>,
    projectId: string,
    count: number,
    matched?: Set<string>,
    scans?: ScanCompleteness[],
  ): WeightedPathKnowledge[] {
    if (weights.size === 0 || count <= 0) return [];
    return this.readIndex(
      projectId,
      (completeness) => {
        scans?.push(completeness);
        return [];
      },
      // No look at the facts when the index is behind: the rows are joined to the live Knowledge records.
      (completeness) => {
        if (completeness.state === "pending") scans?.push(completeness);
        return this.weightedKnowledgeRows(weights, projectId, count, matched, scans);
      },
    );
  }

  private weightedKnowledgeRows(
    weights: ReadonlyMap<string, number>,
    projectId: string,
    count: number,
    matched?: Set<string>,
    scans?: ScanCompleteness[],
  ): WeightedPathKnowledge[] {
    const contexts = this.pathContexts(projectId);
    const merged = new Map<string, { weight: number; sources: string[] }>();
    for (const [path, weight] of weights) {
      const normalized = normalizePath(path, contexts);
      if (!normalized || !(weight > 0)) continue;
      const entry = merged.get(normalized) ?? { weight: 0, sources: [] };
      entry.weight += weight;
      entry.sources.push(path);
      merged.set(normalized, entry);
    }
    const files = [...merged]
      .sort(([leftPath, left], [rightPath, right]) => right.weight - left.weight || compareSqlText(leftPath, rightPath))
      .slice(0, WEIGHTED_PATH_LIMIT)
      .map(([file, { weight }]) => [file, weight] as const);
    if (files.length === 0) return [];
    scans?.push(windowScan("search.weightedPaths", merged.size, WEIGHTED_PATH_LIMIT));

    const scored = new Map<string, { score: number; best: number; matchedPath: string; files: Set<string> }>();
    const add = (id: string, contribution: number, file: string): void => {
      const entry = scored.get(id) ?? { score: 0, best: 0, matchedPath: file, files: new Set<string>() };
      entry.score += contribution;
      entry.files.add(file);
      if (contribution > entry.best) {
        entry.best = contribution;
        entry.matchedPath = file;
      }
      scored.set(id, entry);
    };
    const scope = { projectId, types: ["knowledge" as DocType], limit: 0 };

    const source = this.knowledgeScanSource(projectId);
    // The source confines the walk to the project.
    const appliesToScope = this.scopeClause("k", { ...scope, types: undefined, projectId: undefined });
    const rows = this.db
      .prepare(
        `SELECT k.id, ${appliesToColumnSql("k.applies_to_json")} AS applies_to_json, ${KNOWLEDGE_PROJECT_COLUMNS}
         FROM ${source.from}
         WHERE ${hasAppliesToSql("k.applies_to_json")} AND ${appliesToScope.clause}
         ORDER BY ${KNOWLEDGE_WALK_ORDER} LIMIT ?`,
      )
      .iterate(...source.parameters, ...appliesToScope.parameters, APPLIES_TO_FETCH_ROWS) as Iterable<{
      id: string;
      applies_to_json: string | null;
      name: string;
      root_path: string;
    }>;
    const budget = createAppliesToBudget();
    const index = new AppliesToFileIndex(files.map(([file]) => file));
    const strengths = new Float64Array(files.length);
    const scan = new AppliesToScanWindow(budget);
    for (const row of scan.rows(rows)) {
      const rowContexts = [{ name: row.name, rootPath: row.root_path }];
      const entries = appliesToEntries(row.applies_to_json, rowContexts, budget).map(
        (pattern) => [compileAppliesToStrengthEntry(pattern, budget), pattern] as const,
      );
      const touched = new Set<number>();
      strengths.fill(0);
      for (const [entry, pattern] of entries) {
        for (const position of index.candidates(entry, pattern)) {
          if (budget.exhausted) break;
          const strength = entry.strength(files[position]![0], budget);
          if (strength > strengths[position]!) strengths[position] = strength;
          if (strength > 0) touched.add(position);
        }
      }
      // A row the budget cut short is left out whole, so a partial score never ranks it.
      if (budget.exhausted) break;
      for (const position of [...touched].sort((left, right) => left - right)) {
        const [file, weight] = files[position]!;
        add(row.id, weight * strengths[position]!, file);
      }
    }

    const filesByBasename = new Map<string, Array<readonly [string, number]>>();
    for (const entry of files) {
      const basename = pathBasename(entry[0]);
      filesByBasename.set(basename, [...(filesByBasename.get(basename) ?? []), entry]);
    }
    // The project leads, then each basename's entries through the basename index, each Knowledge entry's row by its key
    // (docs/architecture.md, "資料庫沒有規劃器統計").
    const referenceScope = this.scopeClause("sp", { ...scope, projectId: undefined });
    const references = this.db
      .prepare(
        `SELECT sp.doc_id, sp.path, sp.weight
         FROM ${leadingProjects("tracked", true)} CROSS JOIN json_each(?) wanted
         CROSS JOIN ${throughIndex("idx_search_paths_basename", "sp")}
           ON sp.project_id = tracked.value AND sp.basename = wanted.value
         LEFT JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON sp.doc_type = 'knowledge' AND k.id = sp.doc_id
         WHERE ${referenceScope.clause}
         ORDER BY sp.doc_date DESC, sp.doc_type, sp.doc_id, sp.path LIMIT ?`,
      )
      .all(
        projectId,
        JSON.stringify([...filesByBasename.keys()]),
        ...referenceScope.parameters,
        WEIGHTED_REFERENCE_ROW_LIMIT + 1,
      ) as unknown as Array<{ doc_id: string; path: string; weight: number }>;
    // The row past the window only tells that older references were left unread.
    scans?.push(
      scan.completeness(),
      windowScan("search.weightedReferences", references.length, WEIGHTED_REFERENCE_ROW_LIMIT),
    );
    const bestPerFile = new Map<string, { id: string; contribution: number; file: string }>();
    for (const row of references.slice(0, WEIGHTED_REFERENCE_ROW_LIMIT)) {
      for (const [file, weight] of filesByBasename.get(pathBasename(row.path)) ?? []) {
        const contribution = weight * pathMatchStrength(row.path, file) * row.weight;
        const key = `${row.doc_id}\u0000${file}`;
        if (contribution > (bestPerFile.get(key)?.contribution ?? 0)) {
          bestPerFile.set(key, { id: row.doc_id, contribution, file });
        }
      }
    }
    for (const { id, contribution, file } of bestPerFile.values()) add(id, contribution, file);
    if (matched) for (const id of scored.keys()) matched.add(id);

    const winners = [...scored]
      .sort(([leftId, left], [rightId, right]) => right.score - left.score || compareSqlText(leftId, rightId))
      .slice(0, count);
    if (winners.length === 0) return [];
    const titles = this.knowledgeTitles(winners.map(([id]) => id));
    const original = (file: string): string => merged.get(file)?.sources[0] ?? file;
    return winners.flatMap(([id, entry]) => {
      const title = titles.get(id);
      return title === undefined
        ? []
        : [
            {
              id,
              title,
              matchedPath: original(entry.matchedPath),
              score: entry.score,
              files: [...entry.files].flatMap((file) => merged.get(file)?.sources ?? []),
            },
          ];
    });
  }

  private knowledgeTitles(ids: string[]): Map<string, string> {
    return new Map(
      (
        this.db
          .prepare(`SELECT k.id, k.title FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`)
          .all(idListJson(ids)) as Array<{ id: string; title: string }>
      ).map((row) => [row.id, row.title]),
    );
  }

  private extraPathKnowledgeBeyond(ranked: RankedDoc[], selected: RankedDoc[], count: number): ExtraPathKnowledge[] {
    const selectedIds = new Set(selected.map((entry) => entry.doc.id));
    const beyond = ranked
      .filter(
        (entry) => entry.doc.type === "knowledge" && entry.doc.matchedPaths.size > 0 && !selectedIds.has(entry.doc.id),
      )
      .slice(0, count);
    if (beyond.length === 0) {
      return [];
    }
    const titles = this.knowledgeTitles(beyond.map((entry) => entry.doc.id));
    return beyond.flatMap((entry) => {
      const title = titles.get(entry.doc.id);
      const matchedPath = [...entry.doc.matchedPaths][0];
      return title === undefined || matchedPath === undefined ? [] : [{ id: entry.doc.id, title, matchedPath }];
    });
  }

  /** Behind, a ranked document is checked against the facts before any cut, so a limit is filled with live ones. */
  private rank(
    options: RecallOptions,
    behind: boolean,
  ): {
    words: QueryWord[];
    terms: string[];
    termsTruncated: boolean;
    idf: number[];
    docs: Map<string, DocAccumulator>;
    ranked: RankedDoc[];
    totals: MatchTotals;
    appliesToScan: ScanCompleteness;
    pathScanSkipped: number;
  } {
    const words = options.q ? parseQueryWords(options.q) : [];
    const allTerms = [...new Set(words.flatMap((word) => word.terms))];
    const terms = allTerms.slice(0, MAX_QUERY_TERMS);
    const termsTruncated = allTerms.length > MAX_QUERY_TERMS;
    const synonyms = expandSoftwareTermSynonyms(terms);
    const contexts = this.pathContexts(options.projectId);
    const queriedPaths = [
      ...new Set((options.paths ?? []).map((path) => normalizePath(path, contexts)).filter(Boolean)),
    ];
    const docs = new Map<string, DocAccumulator>();
    const accumulator = (type: DocType, id: string, projectId: string, date: string): DocAccumulator => {
      const key = docKey(type, id);
      let doc = docs.get(key);
      if (!doc) {
        doc = {
          type,
          id,
          projectId,
          date,
          fieldScore: 0,
          verificationScore: 0,
          fields: new Map(),
          terms: new Set(),
          structuredTerms: new Set(),
          pathScore: 0,
          matchedPaths: new Set(),
          high: undefined,
        };
        docs.set(key, doc);
      }
      return doc;
    };

    const { idf, totalIdf } =
      terms.length > 0 ? this.scoreTerms(terms, accumulator, options) : { idf: [], totalIdf: 0 };
    if (synonyms.length > 0) {
      this.scoreSynonyms(synonyms, accumulator, options);
    }
    let appliesToScan: ScanCompleteness = COMPLETE;
    let pathScanSkipped = 0;
    if (queriedPaths.length > 0) {
      pathScanSkipped = this.scorePaths(queriedPaths, accumulator, options);
      if (options.matchAppliesTo || !options.types || options.types.includes("knowledge")) {
        appliesToScan = this.scoreAppliesTo(
          queriedPaths,
          accumulator,
          options,
          options.matchAppliesTo ? 1 : RECALL_APPLIES_TO_SHARE,
        );
      }
    }

    const now = Date.now();
    const evidence = this.evidenceFactors(
      [...docs.values()].filter((doc) => doc.type === "knowledge").map((doc) => doc.id),
    );
    const ranked = [...docs.values()]
      .map((doc) => {
        let matchedIdf = 0;
        for (const index of doc.terms) {
          matchedIdf += idf[index] ?? 0;
        }
        let structuredIdf = 0;
        for (const index of doc.structuredTerms) {
          structuredIdf += idf[index] ?? 0;
        }
        const coverage = totalIdf > 0 ? matchedIdf / totalIdf : 0;
        const structuredCoverage = totalIdf > 0 ? structuredIdf / totalIdf : 0;
        const rankingCoverage =
          totalIdf > 0 ? (structuredIdf + (matchedIdf - structuredIdf) * RAW_ONLY_COVERAGE_SHARE) / totalIdf : 0;
        const originalScore = doc.fieldScore + (doc.bestRaw?.score ?? 0);
        const synonymScore = bestSynonymScore(doc);
        const textScore =
          originalScore > 0
            ? (originalScore + Math.min(synonymScore, originalScore * MAX_SYNONYM_SCORE_SHARE)) *
              rankingCoverage *
              rankingCoverage
            : synonymScore;
        const ageDays = Math.max(0, (now - Date.parse(doc.date)) / 86_400_000) || 0;
        const recency = 0.75 + 0.25 * Math.exp(-ageDays / RECENCY_DAYS);
        const strength = doc.type === "knowledge" ? (evidence.get(doc.id) ?? 1) : 1;
        return { doc, coverage, structuredCoverage, score: (textScore + doc.pathScore) * recency * strength };
      })
      .filter(
        (entry) =>
          entry.score > 0 &&
          (entry.doc.matchedPaths.size > 0 || entry.coverage >= MIN_QUERY_COVERAGE || bestSynonymScore(entry.doc) > 0),
      )
      .filter((entry) => !behind || this.isCurrentDocument(entry.doc.type, entry.doc.id, entry.doc.projectId));
    const totals: MatchTotals = { session: { count: 0, high: 0 }, knowledge: { count: 0, high: 0 } };
    for (const entry of ranked) {
      entry.doc.high = isConfidentEntry(entry);
      totals[entry.doc.type].count += 1;
      if (entry.doc.high) totals[entry.doc.type].high += 1;
    }
    ranked.sort(compareRanked);
    return { words, terms, termsTruncated, idf, docs, ranked, totals, appliesToScan, pathScanSkipped };
  }

  /** Present, not voided and still of the project its indexed rows say. */
  private isCurrentDocument(type: DocType, id: string, projectId: string): boolean {
    const row = this.db
      .prepare(
        type === "session"
          ? `SELECT project_id FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
             WHERE s.id = ? AND s.voided_at IS NULL`
          : `SELECT project_id FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")} WHERE k.id = ?`,
      )
      .get(id) as { project_id: string } | undefined;
    return row?.project_id === projectId;
  }

  private preferContinuations<T extends { doc: { type: DocType; id: string }; score: number }>(ranked: T[]): T[] {
    const window = ranked.slice(0, CONTINUATION_WINDOW);
    const sessionIds = JSON.stringify(
      window.filter((entry) => entry.doc.type === "session").map((entry) => entry.doc.id),
    );
    const links = continuationsAmong(this.db, sessionIds);
    if (links.length === 0) {
      return ranked;
    }
    const continuations = new Map<string, Set<string>>();
    for (const link of links) {
      const laters = continuations.get(link.earlier) ?? new Set<string>();
      laters.add(link.later);
      continuations.set(link.earlier, laters);
    }
    const order = [...window];
    const moved = new Set<string>();
    for (let index = 0; index < order.length; index += 1) {
      const earlier = order[index]!;
      const laters = earlier.doc.type === "session" ? continuations.get(earlier.doc.id) : undefined;
      if (!laters) continue;
      const position = order.findIndex(
        (entry, candidate) =>
          candidate > index &&
          entry.doc.type === "session" &&
          laters.has(entry.doc.id) &&
          !moved.has(entry.doc.id) &&
          entry.score >= earlier.score * CONTINUATION_SCORE_SHARE,
      );
      if (position < 0) continue;
      const [later] = order.splice(position, 1);
      order.splice(index, 0, later!);
      moved.add(later!.doc.id);
      // Revisit this slot so a continuation of the moved Session can move above it in turn.
      index -= 1;
    }
    return [...order, ...ranked.slice(CONTINUATION_WINDOW)];
  }

  /** A busy file has far more Sessions than Knowledge, each a full path match, so without a reserve its Knowledge never shows. */
  private reserveKnowledgeSlots<T extends { doc: { type: DocType; matchedPaths: Set<string> } }>(
    ranked: T[],
    limit: number,
  ): T[] {
    const page = ranked.slice(0, limit);
    const wanted = Math.min(KNOWLEDGE_PATH_RESERVE_MAX, Math.floor(limit * KNOWLEDGE_PATH_RESERVE_SHARE));
    const missing = wanted - page.filter((entry) => entry.doc.type === "knowledge").length;
    if (missing <= 0) {
      return page;
    }
    const promoted = ranked
      .slice(limit)
      .filter((entry) => entry.doc.type === "knowledge" && entry.doc.matchedPaths.size > 0)
      .slice(0, missing);
    if (promoted.length === 0) {
      return page;
    }
    const kept = [...page];
    for (let index = kept.length - 1, removed = 0; index >= 0 && removed < promoted.length; index -= 1) {
      if (kept[index]!.doc.type === "session") {
        kept.splice(index, 1);
        removed += 1;
      }
    }
    return [...kept, ...promoted];
  }

  private belowFloor(ordered: RankedDoc[], page: RankedDoc[], floor: number): RankedDoc[] {
    if (floor === 0) return [];
    const onPage = new Set(page);
    return (["session", "knowledge"] as const).flatMap((type) =>
      ordered
        .filter((entry) => entry.doc.type === type)
        .slice(0, floor)
        .filter((entry) => !onPage.has(entry)),
    );
  }

  /** The titles of these records, for the pointers to matches an answer left out. */
  public titlesOf(type: DocType, ids: string[]): Map<string, string> {
    if (type === "knowledge") return this.knowledgeTitles(ids);
    return new Map(
      (
        this.db
          .prepare(`SELECT s.id, s.title FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`)
          .all(idListJson(ids)) as Array<{ id: string; title: string }>
      ).map((row) => [row.id, row.title]),
    );
  }

  private preferKnowledgeOverSource<T extends { doc: { type: DocType; id: string } }>(selected: T[]): T[] {
    const sessions = new Map<string, number>();
    const knowledgeIds: string[] = [];
    selected.forEach((entry, index) => {
      if (entry.doc.type === "session") sessions.set(entry.doc.id, index);
      else knowledgeIds.push(entry.doc.id);
    });
    if (sessions.size === 0 || knowledgeIds.length === 0) {
      return selected;
    }
    const sources = new Map(
      (
        this.db
          .prepare(
            `SELECT k.id, k.session_id FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value
             WHERE k.session_id IS NOT NULL`,
          )
          .all(idListJson(knowledgeIds)) as Array<{ id: string; session_id: string }>
      ).map((row) => [row.id, row.session_id]),
    );
    const above = new Map<string, T[]>();
    const moved = new Set<T>();
    selected.forEach((entry, index) => {
      if (entry.doc.type !== "knowledge") return;
      const sessionId = sources.get(entry.doc.id);
      const source = sessionId === undefined ? undefined : sessions.get(sessionId);
      if (sessionId === undefined || source === undefined || source > index) {
        return;
      }
      above.set(sessionId, [...(above.get(sessionId) ?? []), entry]);
      moved.add(entry);
    });
    if (moved.size === 0) {
      return selected;
    }
    return selected.flatMap((entry) => {
      if (moved.has(entry)) return [];
      return entry.doc.type === "session" ? [...(above.get(entry.doc.id) ?? []), entry] : [entry];
    });
  }

  private knowledgeStatuses(knowledgeIds: string[]): Map<string, KnowledgeStatus> {
    if (knowledgeIds.length === 0) {
      return new Map();
    }
    const rows = this.db
      .prepare(`SELECT k.id, k.status FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`)
      .all(idListJson(knowledgeIds)) as Array<{ id: string; status: KnowledgeStatus }>;
    return new Map(rows.map((row) => [row.id, row.status]));
  }

  private evidenceFactors(knowledgeIds: string[]): Map<string, number> {
    const factors = new Map<string, number>();
    if (knowledgeIds.length === 0) {
      return factors;
    }
    const rows = this.db
      .prepare(
        `SELECT knowledge_id,
                SUM(kind <> 'contradicted') AS confirmed,
                MAX(CASE WHEN kind <> 'contradicted' THEN occurred_at END) AS last_confirmed_at,
                MAX(CASE WHEN kind = 'contradicted' THEN occurred_at END) AS last_contradicted_at
         FROM knowledge_feedback f
         WHERE f.knowledge_id IN (SELECT value FROM json_each(?)) AND ${LIVE_FEEDBACK_SQL("f")}
         GROUP BY f.knowledge_id`,
      )
      .all(JSON.stringify(knowledgeIds)) as Array<{
      knowledge_id: string;
      confirmed: number;
      last_confirmed_at: string | null;
      last_contradicted_at: string | null;
    }>;
    for (const row of rows) {
      const disputed =
        row.last_contradicted_at !== null &&
        (row.last_confirmed_at === null || row.last_contradicted_at > row.last_confirmed_at);
      const bonus = 1 + CONFIRMATION_BONUS * Math.min(row.confirmed, CONFIRMATION_CAP);
      factors.set(row.knowledge_id, disputed ? CONTRADICTED_FACTOR : bonus);
    }
    return factors;
  }

  /**
   * The chunk count, read from the narrowest index (doc type and id), named: a count reads the B-tree it walks page by
   * page, and the table itself holds the chunk text, so `NOT INDEXED` read every content page for the same 9 VM steps.
   */
  private chunkCount(): number {
    return (
      this.db.prepare(`SELECT COUNT(*) AS count FROM ${throughIndex("idx_search_chunks_doc", "c")}`).get() as {
        count: number;
      }
    ).count;
  }

  private scoreTerms(
    terms: string[],
    accumulator: (type: DocType, id: string, projectId: string, date: string) => DocAccumulator,
    options: RecallOptions,
  ): { idf: number[]; totalIdf: number } {
    const totalChunks = this.chunkCount();
    const countStatement = this.db.prepare("SELECT COUNT(*) AS count FROM search_fts WHERE search_fts MATCH ?");
    const termCounts = terms.map((term) => (countStatement.get(ftsTermExpression(term)) as { count: number }).count);
    const idf = termCounts.map((count) => Math.log(1 + (totalChunks - count + 0.5) / (count + 0.5)));
    const totalIdf = idf.reduce((sum, value) => sum + value, 0);
    if (totalIdf === 0) {
      return { idf, totalIdf };
    }

    const { parameters, ...scope } = this.scopeClause("c", options);
    const rows = this.db
      .prepare(scoredChunksSql(scope))
      .all(terms.map(ftsTermExpression).join(" OR "), ...parameters) as unknown as ScoredChunkRow[];
    const termSets = this.termMembership(terms, termCounts, rows.length);

    for (const row of rows) {
      const doc = accumulator(row.doc_type, row.doc_id, row.project_id, row.doc_date);
      termSets.forEach((set, index) => {
        if (set.has(row.id)) {
          doc.terms.add(index);
          if (row.field !== "raw" && row.field !== "verificationGaps") doc.structuredTerms.add(index);
        }
      });
      const rawWeight = row.field === "raw" && !row.is_primary_raw ? DUPLICATE_RAW_WEIGHT_FACTOR : 1;
      const score = Math.max(0, row.score) * row.weight * rawWeight;
      if (row.field === "raw") {
        if (!doc.bestRaw || score > doc.bestRaw.score) {
          doc.bestRaw = { id: row.id, score, heading: row.heading ?? "" };
        }
      } else {
        if (row.field === "verificationGaps" || (row.field === "workSummary" && row.heading === "verification")) {
          doc.fieldScore += Math.max(0, score - doc.verificationScore);
          doc.verificationScore = Math.max(doc.verificationScore, score);
        } else {
          doc.fieldScore += score;
        }
        if (row.field === "verificationGaps") {
          if (!doc.bestGaps || score > doc.bestGaps.score) doc.bestGaps = { id: row.id, score };
        } else if (row.field !== "title" && (!doc.bestChunk || score > doc.bestChunk.score)) {
          doc.bestChunk = { id: row.id, score, field: row.field };
        }
      }
      doc.fields.set(row.field, (doc.fields.get(row.field) ?? 0) + score);
    }
    return { idf, totalIdf };
  }

  private termMembership(
    terms: string[],
    termCounts: number[],
    returnedRows: number,
  ): Array<{ has(chunkId: number): boolean }> {
    const none = { has: () => false };
    const matchedTerms = termCounts.filter((count) => count > 0).length;
    if (returnedRows === 0) {
      return terms.map(() => none);
    }
    if (matchedTerms === 1) {
      return termCounts.map((count) => (count > 0 ? { has: () => true } : none));
    }
    const matchStatement = this.db.prepare("SELECT rowid AS id FROM search_fts WHERE search_fts MATCH ?");
    return terms.map((term, index) =>
      termCounts[index] === 0
        ? none
        : new Set((matchStatement.all(ftsTermExpression(term)) as Array<{ id: number }>).map((row) => row.id)),
    );
  }

  private scoreSynonyms(
    terms: string[],
    accumulator: (type: DocType, id: string, projectId: string, date: string) => DocAccumulator,
    options: RecallOptions,
  ): void {
    const { parameters, ...scope } = this.scopeClause("c", options);
    const rows = this.db
      .prepare(scoredChunksSql(scope))
      .all(terms.map(ftsTermExpression).join(" OR "), ...parameters) as unknown as ScoredChunkRow[];

    for (const row of rows) {
      const doc = accumulator(row.doc_type, row.doc_id, row.project_id, row.doc_date);
      const rawWeight = row.field === "raw" && !row.is_primary_raw ? DUPLICATE_RAW_WEIGHT_FACTOR : 1;
      const score = Math.max(0, row.score) * row.weight * rawWeight * SYNONYM_SCORE_WEIGHT;
      if (row.field === "raw") {
        if (!doc.bestSynonymRaw || score > doc.bestSynonymRaw.score) {
          doc.bestSynonymRaw = { id: row.id, score, heading: row.heading ?? "" };
        }
      } else if (row.field === "verificationGaps") {
        if (!doc.bestSynonymGaps || score > doc.bestSynonymGaps.score) doc.bestSynonymGaps = { id: row.id, score };
      } else if (!doc.bestSynonymChunk || score > doc.bestSynonymChunk.score) {
        doc.bestSynonymChunk = { id: row.id, score, field: row.field };
      }
      doc.fields.set(row.field, (doc.fields.get(row.field) ?? 0) + score);
    }
  }

  /**
   * A path comparison depends only on the two texts, so each distinct stored path is judged once for every queried path,
   * then the rows of the matching paths are read once. Every read is led by the projects in scope (A), so with D(p)
   * distinct paths and M(p) matched rows of project p it costs O(sum over A of (D(p) + M(p)) + matched paths x |A|)
   * and no row of a project outside the scope, plus D x P comparisons over the distinct paths D. Returns the comparisons
   * left out, one per row in scope and queried path, for a path over the cap (a queried path with its file name still
   * matches it).
   */
  private scorePaths(
    queriedPaths: string[],
    accumulator: (type: DocType, id: string, projectId: string, date: string) => DocAccumulator,
    options: RecallOptions,
  ): number {
    const { candidates, overCap } = this.matchStoredPaths(queriedPaths, options);
    if (candidates.size === 0) return this.countRowsOfPaths(overCap, options);
    const best = queriedPaths.map(() => new Map<string, { row: PathRow; strength: number }>());
    const scope = this.scopeClause("sp", { ...options, projectId: undefined });
    const given = options.projectId ? [options.projectId] : [];
    const rows = this.db
      .prepare(
        `SELECT sp.doc_type, sp.doc_id, sp.project_id, sp.path, sp.weight, sp.doc_date
         FROM ${leadingProjects("tracked", given.length > 0)} CROSS JOIN json_each(?) wanted
         CROSS JOIN ${throughIndex("idx_search_paths_path", "sp")}
           ON sp.project_id = tracked.value AND sp.path = wanted.value
         LEFT JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON sp.doc_type = 'knowledge' AND k.id = sp.doc_id
         WHERE ${scope.clause}`,
      )
      .iterate(...given, JSON.stringify([...candidates.keys()]), ...scope.parameters) as Iterable<PathRow>;
    for (const row of rows) {
      const key = docKey(row.doc_type, row.doc_id);
      for (const position of candidates.get(row.path) ?? []) {
        const strength = pathMatchStrength(row.path, queriedPaths[position]!) * row.weight;
        const held = best[position]!.get(key);
        if (
          strength > 0 &&
          (!held || namesBefore(strength, row.path, { strength: held.strength, path: held.row.path }))
        ) {
          best[position]!.set(key, { row, strength });
        }
      }
    }
    for (const matches of best) {
      for (const { row, strength } of matches.values()) {
        const doc = accumulator(row.doc_type, row.doc_id, row.project_id, row.doc_date);
        doc.pathScore += strength * PATH_WEIGHT;
        doc.matchedPaths.add(row.path);
      }
    }
    return this.countRowsOfPaths(overCap, options);
  }

  /**
   * The distinct stored paths that have the file name of a queried path or lie under it as a folder, each with the
   * positions of those queried paths, and for each path over the cap the queried paths it was not compared with. Read
   * through the path index from one path to the next, once for each project in scope (without a given project every
   * project, because the count of paths over the cap takes in those that are not tracked), a path several hold judged
   * once; a Knowledge-only search reads the Knowledge rows once instead.
   */
  private matchStoredPaths(
    queriedPaths: string[],
    options: RecallOptions,
  ): { candidates: Map<string, number[]>; overCap: Map<string, number> } {
    const queries = queriedPaths.map((path) => ({
      basename: pathBasename(path),
      folder: asciiLowerCase(`${path}/`),
    }));
    const knowledgeOnly = options.types?.length === 1 && options.types[0] === "knowledge";
    // The `+` keeps this read on the primary key's doc type, the Knowledge rows: `NOT INDEXED` does not keep a WITHOUT
    // ROWID table off its indexes, and the project index would read every Session row of the project instead.
    const keys = this.keyClauses("sp", { ...options, projectId: undefined });
    if (options.projectId) {
      keys.clauses.push("+sp.project_id = ?");
      keys.parameters.push(options.projectId);
    }
    const given = options.projectId ? [options.projectId] : [];
    const paths = knowledgeOnly
      ? `SELECT DISTINCT sp.path AS p FROM ${byRowid("search_paths", "sp")} WHERE ${keys.clauses.join(" AND ")}`
      : `WITH RECURSIVE walk(project, p) AS (
           SELECT tracked.value, (SELECT sp.path FROM ${throughIndex("idx_search_paths_path", "sp")}
             WHERE sp.project_id = tracked.value ORDER BY sp.path LIMIT 1)
           FROM ${leadingProjects("all", given.length > 0)}
           UNION ALL
           SELECT walk.project, (SELECT sp.path FROM ${throughIndex("idx_search_paths_path", "sp")}
             WHERE sp.project_id = walk.project AND sp.path > walk.p ORDER BY sp.path LIMIT 1)
           FROM walk WHERE walk.p IS NOT NULL)
         SELECT ${given.length > 0 ? "" : "DISTINCT "}p FROM walk WHERE p IS NOT NULL`;
    const candidates = new Map<string, number[]>();
    const overCap = new Map<string, number>();
    runListSearchScan(
      this.db,
      1,
      () => {
        const rows = this.db
          .prepare(`SELECT p, ${LIST_SEARCH_CHARGE_FUNCTION}(octet_length(p)) AS within FROM (${paths})`)
          .iterate(...(knowledgeOnly ? keys.parameters : given)) as Iterable<{
          p: string;
          within: number;
        }>;
        for (const { p: path, within } of rows) {
          const basename = pathBasename(path);
          const lowered = within ? asciiLowerCase(path) : "";
          const positions: number[] = [];
          let left = 0;
          queries.forEach((query, position) => {
            if (query.basename === basename) positions.push(position);
            else if (!within) left += 1;
            else if (lowered.includes(query.folder)) positions.push(position);
          });
          if (positions.length > 0) candidates.set(path, positions);
          if (left > 0) overCap.set(path, left);
        }
      },
      PATH_SEARCH_ROW_BYTES,
    );
    return { candidates, overCap };
  }

  private countRowsOfPaths(comparisons: Map<string, number>, options: RecallOptions): number {
    if (comparisons.size === 0) return 0;
    const keys = this.keyClauses("sp", { ...options, projectId: undefined });
    // The counts callers have always had: a given project counts only while tracked when a doc-type list is given, and
    // without a given project every project counts.
    const given = options.projectId ? [options.projectId] : [];
    const projects = leadingProjects(given.length > 0 && options.types?.length ? "tracked" : "all", given.length > 0);
    const rows = this.db
      .prepare(
        `SELECT sp.path, COUNT(*) AS n
         FROM ${projects} CROSS JOIN json_each(?) wanted
         CROSS JOIN ${throughIndex("idx_search_paths_path", "sp")}
           ON sp.project_id = tracked.value AND sp.path = wanted.value
         ${keys.clauses.length > 0 ? `WHERE ${keys.clauses.join(" AND ")}` : ""}
         GROUP BY sp.path`,
      )
      .all(...given, JSON.stringify([...comparisons.keys()]), ...keys.parameters) as Array<{
      path: string;
      n: number;
    }>;
    return rows.reduce((total, row) => total + row.n * comparisons.get(row.path)!, 0);
  }

  private scoreAppliesTo(
    queriedPaths: string[],
    accumulator: (type: DocType, id: string, projectId: string, date: string) => DocAccumulator,
    options: RecallOptions,
    share: number,
  ): ScanCompleteness {
    const source = this.knowledgeScanSource(options.projectId);
    const { clause, parameters } = this.scopeClause("k", {
      ...options,
      types: undefined,
      range: undefined,
      projectId: undefined,
    });
    // The knowledge table has no doc_date: a Knowledge is dated by updated_at, as in the text and path matches.
    const { clauses: dateClauses, parameters: dateParameters } = rangeClauses("k.updated_at", options.range);
    const rows = this.db
      .prepare(
        `SELECT k.id, k.project_id, k.updated_at, ${appliesToColumnSql("k.applies_to_json")} AS applies_to_json,
                ${KNOWLEDGE_PROJECT_COLUMNS}
         FROM ${source.from}
         WHERE ${hasAppliesToSql("k.applies_to_json")} AND ${[clause, ...dateClauses].join(" AND ")}
         ORDER BY ${KNOWLEDGE_WALK_ORDER} LIMIT ?`,
      )
      .iterate(...source.parameters, ...parameters, ...dateParameters, APPLIES_TO_FETCH_ROWS) as Iterable<{
      id: string;
      project_id: string;
      updated_at: string;
      applies_to_json: string | null;
      name: string;
      root_path: string;
    }>;
    const budget = createAppliesToBudget();
    const window = new AppliesToScanWindow(budget);
    for (const row of window.rows(rows)) {
      const contexts = [{ name: row.name, rootPath: row.root_path }];
      let best = 0;
      let bestPattern = "";
      for (const pattern of appliesToEntries(row.applies_to_json, contexts, budget)) {
        for (const queried of queriedPaths) {
          const strength = appliesToStrength(pattern, queried, budget);
          if (strength > best) {
            best = strength;
            bestPattern = pattern;
          }
        }
      }
      // A row the budget cut short is left out whole, so a partial best never ranks it.
      if (budget.exhausted) return window.completeness();
      if (best > 0) {
        const doc = accumulator("knowledge", row.id, row.project_id, row.updated_at);
        doc.pathScore += best * PATH_WEIGHT * share;
        doc.matchedPaths.add(bestPattern);
      }
    }
    return window.completeness();
  }

  /**
   * The Knowledge a path scan reads, each project's row (`tracked_project`, for `KNOWLEDGE_PROJECT_COLUMNS`) read once
   * before its Knowledge: one tracked project's through its project index (`givenTrackedProject`, bound to the project
   * id first), otherwise every tracked project's (`perTrackedProjectRow`). The order is the index's own
   * (`KNOWLEDGE_WALK_ORDER`), so one project's rows stream from the seek with no sort and a scan the budget stops reads
   * no further; across projects the statement merges them in a sort. Ordered by id within a time, the index order
   * needed a sort of every row with that time (2,000 rows of one time: 56,029 VM steps, the sort-free walk 32,026).
   */
  private knowledgeScanSource(projectId: string | undefined): { from: string; parameters: string[] } {
    const index = "idx_knowledge_project_status_updated_walk";
    return projectId === undefined
      ? { from: perTrackedProjectRow(index, "k"), parameters: [] }
      : { from: givenTrackedProject(index, "k"), parameters: [projectId, projectId] };
  }

  /**
   * The WHERE conjunction that scopes a search read, in the order SQLite tests it per row: the row's own key columns
   * first (doc type, project, date: one column compare each), then the Knowledge status and kind, which reach another
   * row. Tracking is the caller's: its joins lead with tracked projects or check the row's project (`TRACKED_PROJECT_OF`).
   */
  private scopeClause(alias: string, options: RecallOptions): { clause: string; parameters: string[] } {
    const { clauses: keys, parameters: keyParameters } = this.keyClauses(alias, options);

    const statuses = options.knowledgeStatuses;
    const knowledgeFilters = [
      statuses ? `k.status IN (${statuses.map(() => "?").join(", ")})` : "k.status = 'active'",
      ...(options.kind ? ["k.kind = ?"] : []),
    ].join(" AND ");
    const clauses = [
      ...keys,
      alias === "k" ? knowledgeFilters : `(${alias}.doc_type = 'session' OR (${knowledgeFilters}))`,
    ];
    return {
      clause: clauses.join(" AND "),
      parameters: [...keyParameters, ...(statuses ?? []), ...(options.kind ? [options.kind] : [])],
    };
  }

  /** The conditions on a search row's own key columns: doc type, project and date. */
  private keyClauses(alias: string, options: RecallOptions): { clauses: string[]; parameters: string[] } {
    const clauses: string[] = [];
    const parameters: string[] = [];
    if (options.types && options.types.length > 0) {
      clauses.push(`${alias}.doc_type IN (${options.types.map(() => "?").join(", ")})`);
      parameters.push(...options.types);
    }
    if (options.projectId) {
      clauses.push(`${alias}.project_id = ?`);
      parameters.push(options.projectId);
    }
    const dated = rangeClauses(`${alias}.doc_date`, options.range);
    return { clauses: [...clauses, ...dated.clauses], parameters: [...parameters, ...dated.parameters] };
  }

  private toHit(doc: DocAccumulator, score: number, terms: string[]): RecallHit | undefined {
    const header =
      doc.type === "session"
        ? (this.db
            .prepare(
              `SELECT s.title, ${PROJECT_NAME_SQL("s")} AS project_name, NULL AS kind
               FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ?`,
            )
            .get(doc.id) as { title: string; project_name: string | null; kind: null } | undefined)
        : (this.db
            .prepare(
              `SELECT k.title, ${PROJECT_NAME_SQL("k")} AS project_name, k.kind
               FROM ${throughIndex("sqlite_autoindex_knowledge_1", "k")} WHERE k.id = ?`,
            )
            .get(doc.id) as { title: string; project_name: string | null; kind: KnowledgeKind } | undefined);
    if (!header) {
      return undefined;
    }

    // A gap reads as something verified unless the hit says it matched nothing but the gaps.
    const onlyGaps = doc.matchedPaths.size === 0 && doc.fields.size === 1 && doc.fields.has("verificationGaps");
    const excerptChunkId = (
      onlyGaps
        ? [doc.bestGaps, doc.bestSynonymGaps]
        : [doc.bestChunk, doc.bestRaw, doc.bestSynonymChunk, doc.bestSynonymRaw]
    )
      .filter((chunk): chunk is NonNullable<typeof chunk> => chunk !== undefined)
      .sort((left, right) => right.score - left.score)[0]?.id;
    const rawMatch = [doc.bestRaw, doc.bestSynonymRaw]
      .filter((chunk): chunk is NonNullable<typeof chunk> => chunk !== undefined)
      .sort((left, right) => right.score - left.score)[0];
    const excerptRow = excerptChunkId
      ? (this.db.prepare("SELECT content FROM search_chunks WHERE id = ?").get(excerptChunkId) as
          { content: string } | undefined)
      : (this.db
          .prepare(
            `SELECT content FROM search_chunks
             WHERE doc_type = ? AND doc_id = ? AND field IN ('summary', 'body', 'title')
             ORDER BY CASE field WHEN 'title' THEN 1 ELSE 0 END LIMIT 1`,
          )
          .get(doc.type, doc.id) as { content: string } | undefined);

    const matchedIn = [...doc.fields.entries()].sort((left, right) => right[1] - left[1]).map(([field]) => field);
    if (doc.matchedPaths.size > 0) {
      matchedIn.push("path");
    }
    return {
      type: doc.type,
      id: doc.id,
      projectId: doc.projectId,
      ...(header.project_name ? { projectName: header.project_name } : {}),
      title: header.title,
      ...(header.kind ? { kind: header.kind } : {}),
      date: doc.date,
      matchedIn,
      ...(isSynonymOnly(doc) ? { matchedVia: "synonym" as const } : {}),
      ...(rawMatch?.heading ? { section: truncateText(rawMatch.heading, 120) } : {}),
      excerpt: excerptRow ? excerptAround(excerptRow.content, terms, EXCERPT_LENGTH) : "",
      ...(doc.matchedPaths.size > 0 ? { matchedPaths: [...doc.matchedPaths].slice(0, 5) } : {}),
      score: Math.round(score * 1000) / 1000,
    };
  }

  private pathContexts(projectId?: string): PathContext[] {
    const rows = this.db
      .prepare(
        `SELECT p.name, p.root_path FROM ${throughIndex("idx_projects_status_id", "p")}
         WHERE p.status = 'tracked' ${projectId ? "AND p.id = ?" : ""}`,
      )
      .all(...(projectId ? [projectId] : [])) as Array<{ name: string; root_path: string }>;
    return rows.map((row) => ({ name: row.name, rootPath: row.root_path }));
  }
}
