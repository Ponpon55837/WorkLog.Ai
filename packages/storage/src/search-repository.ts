import { createHash } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  COMPLETE,
  combineCompleteness,
  KNOWLEDGE_STATUSES,
  TIME_ORDERED_INDEX_SOURCES,
  type TimeOrderedIndexSource,
} from "@work-intelligence/core";
import type {
  CalendarRange,
  KnowledgeKind,
  KnowledgeStatus,
  RecallConfidence,
  RecallField,
  RecallHit,
  RecallTermHits,
  Completeness,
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
  splitMarkdownSections,
  tokenize,
  type PathContext,
  type QueryWord,
} from "./search-text.js";
import { LIST_SEARCH_CHARGE_FUNCTION, PATH_SEARCH_ROW_BYTES, runListSearchScan } from "./list-search-scan.js";
import { APPLIES_TO_FETCH_ROWS, AppliesToScanWindow } from "./query/applies-to-scan.js";
import { rangeClauses } from "./query/calendar-range.js";
import { windowHit, windowScan } from "./query/scan-window.js";
import { resetLastInsertRowid, runFtsWrite } from "./sqlite-fts.js";
import { isDatabaseSchemaChangedError } from "./schema-write-gate.js";
import { runImmediateTransaction } from "./sqlite-transaction.js";
import { LIVE_FEEDBACK_SQL, LIVE_LINK_SQL } from "./query/validity.js";
import { byRowid, throughIndex } from "./database-schema.js";
import {
  byIdList,
  idListJson,
  givenTrackedProject,
  PROJECT_NAME_SQL,
  perTrackedProjectRow,
  GIVEN_PROJECT_TRACKED_SQL,
  TRACKED_PROJECT_OF,
  TRACKED_PROJECT_SQL,
} from "./query/single-candidate.js";

type DocType = "session" | "knowledge";

const FIELD_WEIGHTS: Record<Exclude<RecallField, "path">, number> = {
  title: 3,
  tags: 2,
  summary: 1.5,
  workSummary: 1.5,
  body: 1.5,
  changedFiles: 1,
  branch: 1,
  event: 1,
  references: 1,
  raw: 0.3,
};
/** The name and root of a Knowledge row's project, each by the project's primary key. */
const KNOWLEDGE_PROJECT_COLUMNS = "tracked_project.name AS name, tracked_project.root_path AS root_path";
/** The order of a path scan's Knowledge: newest first, the write sequence breaking ties, as their project index holds it. */
const KNOWLEDGE_WALK_ORDER = "k.updated_at DESC, k.walk_seq DESC";
const DUPLICATE_RAW_WEIGHT_FACTOR = 0.1;
// Sessions listing more changed files than this are likely polluted by unrelated dirty worktrees.
export const CHANGED_FILES_NORMAL = 20;
const PATH_WEIGHT = 4;
const WEIGHTED_PATH_LIMIT = 100;
const WEIGHTED_REFERENCE_ROW_LIMIT = 2_000;
const RECENCY_DAYS = 180;
const MAX_QUERY_TERMS = 32;
const MAX_QUERY_PATH_WORDS = 5;
const RECALL_APPLIES_TO_SHARE = 0.85;
const EXCERPT_LENGTH = 220;

function orderedSource(table: string): TimeOrderedIndexSource {
  const source = TIME_ORDERED_INDEX_SOURCES.find((entry) => entry.table === table);
  if (!source) throw new Error(`${table} is not a time-ordered index source`);
  return source;
}

/** A Session's rows in the order the document joins them: their time as stored, ties by rowid (F-1, B32). */
function orderedRowsSql(source: TimeOrderedIndexSource, column: string): string {
  return `SELECT ${column} FROM ${source.table} WHERE ${source.sessionKey} = ? ORDER BY ${source.column} ASC, rowid ASC`;
}

const EVENT_ORDER = orderedSource("work_events");
const SNAPSHOT_ORDER = orderedSource("raw_snapshots");
const MAX_SYNONYM_TERMS = 32;
const SYNONYM_SCORE_WEIGHT = 0.2;
const MAX_SYNONYM_SCORE_SHARE = 0.25;
const MIN_QUERY_COVERAGE = 0.1;
// Matches only inside raw handoff text, such as a quoted query in old planning notes, stay "low".
const HIGH_CONFIDENCE_QUERY_COVERAGE = 0.5;
// Ranking only: long imported handoffs mention many words in passing and outranked records that answer the query.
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

interface ChunkInput {
  field: Exclude<RecallField, "path">;
  heading?: string;
  content: string;
  weight: number;
}

interface IndexedDocument {
  projectId: string;
  date: string;
  chunks: ChunkInput[];
  paths: Array<{ path: string; weight: number }>;
}

interface IndexWriteStatements {
  chunkIds: StatementSync;
  deleteFts: StatementSync;
  deleteChunks: StatementSync;
  deletePaths: StatementSync;
  insertChunk: StatementSync;
  insertFts: StatementSync;
  insertPath: StatementSync;
}

interface IndexReadStatements {
  session: StatementSync;
  events: StatementSync;
  snapshots: StatementSync;
  knowledge: StatementSync;
  project: StatementSync;
  contexts: Map<string, PathContext[]>;
}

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
  bestSynonymChunk?: { id: number; score: number; field: RecallField };
  bestSynonymRaw?: { id: number; score: number; heading: string };
  fields: Map<RecallField, number>;
  bestChunk?: { id: number; score: number; field: RecallField };
  bestRaw?: { id: number; score: number; heading: string };
  terms: Set<number>;
  structuredTerms: Set<number>;
  pathScore: number;
  matchedPaths: Set<string>;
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
}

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

export interface SearchIndexRebuildResult {
  sessions: number;
  knowledge: number;
  chunks: number;
  paths: number;
}

function parseStringArray(value: string | null | undefined): string[] {
  if (!value) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function parseSections(value: string | null): Array<[string, string[]]> {
  if (!value) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object") {
      return [];
    }
    return Object.entries(parsed as Record<string, unknown>).map(([key, items]) => [
      key,
      Array.isArray(items) ? items.filter((item): item is string => typeof item === "string") : [],
    ]);
  } catch {
    return [];
  }
}

function docKey(type: DocType, id: string): string {
  return `${type}:${id}`;
}

function hashRawContent(content: string): string {
  const normalized = content.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();
  return createHash("sha256").update(normalized).digest("hex");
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

function isSynonymOnly(doc: DocAccumulator): boolean {
  const synonymScore = Math.max(doc.bestSynonymChunk?.score ?? 0, doc.bestSynonymRaw?.score ?? 0);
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

/** The completeness of a ranked read: the appliesTo scan, and stored paths too long to compare (`examined` counts them). */
function scanCompleteness(appliesToScan: ScanCompleteness, pathScanSkipped: number): Completeness {
  return combineCompleteness(COMPLETE, [
    appliesToScan,
    ...(pathScanSkipped > 0
      ? [windowHit("search.pathRowBytes", pathScanSkipped, PATH_SEARCH_ROW_BYTES, "work_budget")]
      : []),
  ]);
}

export class SearchRepository {
  public constructor(private readonly db: DatabaseSync) {}

  public rebuildIndex(): SearchIndexRebuildResult {
    const documents = this.db.prepare("SELECT COUNT(*) AS count FROM sessions").get() as { count: number };
    const knowledge = this.db.prepare("SELECT COUNT(*) AS count FROM knowledge").get() as { count: number };

    runImmediateTransaction(this.db, () => {
      runFtsWrite(this.db.prepare("DELETE FROM search_fts"));
      resetLastInsertRowid(this.db);
      this.db.prepare("DELETE FROM search_chunks").run();
      this.db.prepare("DELETE FROM search_paths").run();
      this.db.prepare("DELETE FROM search_dirty").run();
      this.db.prepare("INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'session', id FROM sessions").run();
      this.db
        .prepare("INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'knowledge', id FROM knowledge")
        .run();
    });
    this.syncIndex();

    return {
      sessions: documents.count,
      knowledge: knowledge.count,
      chunks: this.chunkCount(),
      paths: (this.db.prepare("SELECT COUNT(*) AS count FROM search_paths").get() as { count: number }).count,
    };
  }

  /*
   * Every old FTS row is deleted before any new one is inserted: interleaving per document makes FTS5 flush and merge a
   * small segment per lower rowid, which grew far faster than linear for thousands of dirty documents.
   */
  public syncIndex(): void {
    const pending = this.db.prepare("SELECT 1 FROM search_dirty LIMIT 1").get();
    if (!pending) {
      return;
    }
    runImmediateTransaction(this.db, () => {
      const dirty = this.db.prepare("SELECT doc_type, doc_id FROM search_dirty").all() as Array<{
        doc_type: DocType;
        doc_id: string;
      }>;
      const statements = this.prepareIndexWrites();
      this.removeDirtyDocuments(statements);
      const reads = this.prepareIndexReads();
      for (const row of dirty) {
        const document =
          row.doc_type === "session" ? this.loadSession(reads, row.doc_id) : this.loadKnowledge(reads, row.doc_id);
        if (document) {
          this.insertDocument(statements, row.doc_type, row.doc_id, document);
        }
      }
      this.db.prepare("DELETE FROM search_dirty").run();
    });
    resetLastInsertRowid(this.db);
  }

  /**
   * Rebuilds these Sessions' documents now, by the same code `syncIndex` uses, inside the caller's transaction: the upgrade
   * rebuilds the Sessions whose row order its respelling changed (F-1, B32 round 3) without leaving them to a read.
   */
  public reindexSessions(sessionIds: readonly string[]): void {
    if (sessionIds.length === 0) return;
    const rebuild = () => {
      const statements = this.prepareIndexWrites();
      for (const id of sessionIds) this.removeDocument(statements, "session", id);
      const reads = this.prepareIndexReads();
      for (const id of sessionIds) {
        const document = this.loadSession(reads, id);
        if (document) this.insertDocument(statements, "session", id, document);
      }
    };
    if (this.db.isTransaction) rebuild();
    else runImmediateTransaction(this.db, rebuild);
    resetLastInsertRowid(this.db);
  }

  /** Skipped after another process migrated past this build: a read must not fail because a write is refused. */
  public syncIndexForRead(): void {
    try {
      this.syncIndex();
    } catch (error) {
      if (!isDatabaseSchemaChangedError(error)) throw error;
    }
  }

  public recall(options: RecallOptions): RecallComputation {
    this.syncIndexForRead();
    const { words, terms, termsTruncated, idf, docs, ranked, pathScanSkipped, appliesToScan } = this.rank(options);
    const excerptTerms = terms
      .map((term, index) => ({ term, idf: idf[index] ?? 0 }))
      .sort((left, right) => right.idf - left.idf)
      .map((entry) => entry.term);
    const selected = this.preferKnowledgeOverSource(
      this.reserveKnowledgeSlots(this.preferContinuations(ranked), options.limit),
    );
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
      ...(extraPathKnowledge.length > 0 ? { extraPathKnowledge } : {}),
      confidence,
      knowledgeConfidence,
      ...(termHits.some((entry) => entry.count === 0) ? { termHits } : {}),
      ...(termsTruncated ? { termHitsTruncated: true as const } : {}),
      completeness: scanCompleteness(appliesToScan, pathScanSkipped),
    };
  }

  public rankKnowledge(options: KnowledgeRankOptions): KnowledgeRanking {
    this.syncIndexForRead();
    const paths = options.q
      .split(/\s+/u)
      .flatMap((word) => normalizeReference(word))
      .filter((reference) => reference.kind === "path")
      .map((reference) => reference.value);
    const uniquePaths = [...new Set(paths)];
    const { words, terms, termsTruncated, docs, ranked, appliesToScan, pathScanSkipped } = this.rank({
      q: options.q,
      paths: uniquePaths.slice(0, MAX_QUERY_PATH_WORDS),
      projectId: options.projectId,
      types: ["knowledge"],
      knowledgeStatuses: [...KNOWLEDGE_STATUSES],
      ...(options.kind ? { kind: options.kind } : {}),
      matchAppliesTo: true,
      limit: options.limit,
    });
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
      completeness: scanCompleteness(appliesToScan, pathScanSkipped),
      ...(queryTruncated ? { queryTruncated: true as const } : {}),
    };
  }

  public deleteProjectDocuments(
    projectId: string,
    sessionIds: string[],
    knowledgeIds: string[],
  ): { chunks: number; fts: number; paths: number; dirty: number } {
    const indexedDocuments = this.db
      .prepare(
        `SELECT doc_type, doc_id FROM search_chunks WHERE project_id = ?
         UNION SELECT doc_type, doc_id FROM search_paths WHERE project_id = ?`,
      )
      .all(projectId, projectId) as Array<{ doc_type: DocType; doc_id: string }>;
    const documents = new Map<string, { type: DocType; id: string }>();
    for (const document of indexedDocuments) {
      documents.set(docKey(document.doc_type, document.doc_id), { type: document.doc_type, id: document.doc_id });
    }
    for (const id of sessionIds) {
      documents.set(docKey("session", id), { type: "session", id });
    }
    for (const id of knowledgeIds) {
      documents.set(docKey("knowledge", id), { type: "knowledge", id });
    }

    const sessionIdJson = JSON.stringify([
      ...new Set([
        ...sessionIds,
        ...indexedDocuments.filter((document) => document.doc_type === "session").map((document) => document.doc_id),
      ]),
    ]);
    const knowledgeIdJson = JSON.stringify([
      ...new Set([
        ...knowledgeIds,
        ...indexedDocuments.filter((document) => document.doc_type === "knowledge").map((document) => document.doc_id),
      ]),
    ]);
    const chunks = (
      this.db.prepare("SELECT COUNT(*) AS count FROM search_chunks WHERE project_id = ?").get(projectId) as {
        count: number;
      }
    ).count;
    const fts = (
      this.db
        .prepare(
          "SELECT COUNT(*) AS count FROM search_fts f JOIN search_chunks c ON c.id = f.rowid WHERE c.project_id = ?",
        )
        .get(projectId) as { count: number }
    ).count;
    const paths = (
      this.db.prepare("SELECT COUNT(*) AS count FROM search_paths WHERE project_id = ?").get(projectId) as {
        count: number;
      }
    ).count;
    const dirtyPredicate = `
      (doc_type = 'session' AND doc_id IN (SELECT value FROM json_each(?)))
      OR (doc_type = 'knowledge' AND doc_id IN (SELECT value FROM json_each(?)))`;
    const dirty = (
      this.db
        .prepare(`SELECT COUNT(*) AS count FROM search_dirty WHERE ${dirtyPredicate}`)
        .get(sessionIdJson, knowledgeIdJson) as {
        count: number;
      }
    ).count;

    const statements = this.prepareIndexWrites();
    for (const document of documents.values()) {
      this.removeDocument(statements, document.type, document.id);
    }
    this.db.prepare(`DELETE FROM search_dirty WHERE ${dirtyPredicate}`).run(sessionIdJson, knowledgeIdJson);
    return { chunks, fts, paths, dirty };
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
      .sort(([leftPath, left], [rightPath, right]) => right.weight - left.weight || (leftPath < rightPath ? -1 : 1))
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
    const appliesToScope = this.scopeClause("k", { ...scope, types: undefined, projectId: undefined }, null);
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
    // Each basename's entries through the basename index, each Knowledge entry's row by its key; the tracked projects
    // are a list each entry is checked against (docs/architecture.md, "資料庫沒有規劃器統計").
    const referenceScope = this.scopeClause("sp", scope, TRACKED_PROJECT_SQL("sp"));
    const references = this.db
      .prepare(
        `SELECT sp.doc_id, sp.path, sp.weight
         FROM json_each(?) j
         CROSS JOIN ${throughIndex("idx_search_paths_basename", "sp")} ON sp.basename = j.value
         LEFT JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON sp.doc_type = 'knowledge' AND k.id = sp.doc_id
         WHERE ${referenceScope.clause}
         ORDER BY sp.doc_date DESC LIMIT ?`,
      )
      .all(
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
      .sort(([leftId, left], [rightId, right]) => right.score - left.score || (leftId < rightId ? -1 : 1))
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

  private rank(options: RecallOptions): {
    words: QueryWord[];
    terms: string[];
    termsTruncated: boolean;
    idf: number[];
    docs: Map<string, DocAccumulator>;
    ranked: RankedDoc[];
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
          fields: new Map(),
          terms: new Set(),
          structuredTerms: new Set(),
          pathScore: 0,
          matchedPaths: new Set(),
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
        const synonymScore = Math.max(doc.bestSynonymChunk?.score ?? 0, doc.bestSynonymRaw?.score ?? 0);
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
          (entry.doc.matchedPaths.size > 0 ||
            entry.coverage >= MIN_QUERY_COVERAGE ||
            (entry.doc.bestSynonymChunk?.score ?? 0) > 0 ||
            (entry.doc.bestSynonymRaw?.score ?? 0) > 0),
      )
      .sort((left, right) => right.score - left.score || right.doc.date.localeCompare(left.doc.date));
    return { words, terms, termsTruncated, idf, docs, ranked, appliesToScan, pathScanSkipped };
  }

  private preferContinuations<T extends { doc: { type: DocType; id: string }; score: number }>(ranked: T[]): T[] {
    const window = ranked.slice(0, CONTINUATION_WINDOW);
    const sessionIds = JSON.stringify(
      window.filter((entry) => entry.doc.type === "session").map((entry) => entry.doc.id),
    );
    const links = this.db
      .prepare(
        `SELECT l.session_id AS later, l.related_session_id AS earlier
         FROM ${byIdList("idx_session_links_from_walk", "l")} ON l.session_id = ids.value AND l.relation = 'continues'
         WHERE ${LIVE_LINK_SQL("l")} AND l.related_session_id IN (SELECT value FROM json_each(?))`,
      )
      .all(sessionIds, sessionIds) as Array<{ later: string; earlier: string }>;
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

    const { parameters, ...scope } = this.scopeClause("c", options, "");
    const rows = this.db
      .prepare(scoredChunksSql(scope))
      .all(terms.map(ftsTermExpression).join(" OR "), ...parameters) as unknown as ScoredChunkRow[];
    const termSets = this.termMembership(terms, termCounts, rows.length);

    for (const row of rows) {
      const doc = accumulator(row.doc_type, row.doc_id, row.project_id, row.doc_date);
      termSets.forEach((set, index) => {
        if (set.has(row.id)) {
          doc.terms.add(index);
          if (row.field !== "raw") doc.structuredTerms.add(index);
        }
      });
      const rawWeight = row.field === "raw" && !row.is_primary_raw ? DUPLICATE_RAW_WEIGHT_FACTOR : 1;
      const score = Math.max(0, row.score) * row.weight * rawWeight;
      if (row.field === "raw") {
        if (!doc.bestRaw || score > doc.bestRaw.score) {
          doc.bestRaw = { id: row.id, score, heading: row.heading ?? "" };
        }
      } else {
        doc.fieldScore += score;
        if (row.field !== "title" && (!doc.bestChunk || score > doc.bestChunk.score)) {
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
    const { parameters, ...scope } = this.scopeClause("c", options, "");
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
      } else {
        if (!doc.bestSynonymChunk || score > doc.bestSynonymChunk.score) {
          doc.bestSynonymChunk = { id: row.id, score, field: row.field };
        }
      }
      doc.fields.set(row.field, (doc.fields.get(row.field) ?? 0) + score);
    }
  }

  /** instr(lower(path), lower(needle)) instead of LIKE, which re-matched from every stored position. */
  /**
   * instr(lower(path), lower(needle)) instead of LIKE, which re-matched from every stored position. A substring match
   * reads every path of the scope: with document types, their rows through the doc-type index (one walk per type, a
   * JSON list outer loop so no statistics order it); without, the table itself (`NOT INDEXED`). Per row the key columns
   * are tested before the substring (`scopeClause`).
   */
  private scorePaths(
    queriedPaths: string[],
    accumulator: (type: DocType, id: string, projectId: string, date: string) => DocAccumulator,
    options: RecallOptions,
  ): number {
    const types = options.types && options.types.length > 0 ? options.types : null;
    const match = `(sp.basename = ?
         OR CASE WHEN ${LIST_SEARCH_CHARGE_FUNCTION}(octet_length(sp.path)) THEN instr(lower(sp.path), lower(?)) > 0
            ELSE 0 END)`;
    const scope = (queried: string) =>
      this.scopeClause("sp", { ...options, types: undefined }, TRACKED_PROJECT_SQL("sp"), {
        sql: match,
        parameters: [pathBasename(queried), `${queried}/`],
      });
    const source = types
      ? `json_each(?) wanted CROSS JOIN ${throughIndex("idx_search_paths_doc", "sp")} ON sp.doc_type = wanted.value`
      : "search_paths sp NOT INDEXED";
    const statement = this.db.prepare(
      `SELECT sp.doc_type, sp.doc_id, sp.project_id, sp.path, sp.weight, sp.doc_date
       FROM ${source}
       LEFT JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON sp.doc_type = 'knowledge' AND k.id = sp.doc_id
       WHERE ${scope("").clause}`,
    );
    const rows = (queried: string) =>
      statement.all(...(types ? [JSON.stringify(types)] : []), ...scope(queried).parameters) as unknown as PathRow[];
    const { scan } = runListSearchScan(
      this.db,
      1,
      () => {
        for (const queried of queriedPaths) this.scorePath(rows(queried), queried, accumulator);
      },
      PATH_SEARCH_ROW_BYTES,
    );
    return scan.overBound;
  }

  private scorePath(
    rows: PathRow[],
    queried: string,
    accumulator: (type: DocType, id: string, projectId: string, date: string) => DocAccumulator,
  ): void {
    const best = new Map<string, { row: PathRow; strength: number }>();
    for (const row of rows) {
      const strength = pathMatchStrength(row.path, queried) * row.weight;
      const key = docKey(row.doc_type, row.doc_id);
      if (strength > 0 && strength > (best.get(key)?.strength ?? 0)) {
        best.set(key, { row, strength });
      }
    }
    for (const { row, strength } of best.values()) {
      const doc = accumulator(row.doc_type, row.doc_id, row.project_id, row.doc_date);
      doc.pathScore += strength * PATH_WEIGHT;
      doc.matchedPaths.add(row.path);
    }
  }

  private scoreAppliesTo(
    queriedPaths: string[],
    accumulator: (type: DocType, id: string, projectId: string, date: string) => DocAccumulator,
    options: RecallOptions,
    share: number,
  ): ScanCompleteness {
    const source = this.knowledgeScanSource(options.projectId);
    const { clause, parameters } = this.scopeClause(
      "k",
      {
        ...options,
        types: undefined,
        range: undefined,
        projectId: undefined,
      },
      null,
    );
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
   * first (doc type, project, date: one column compare each), then `match` (the caller's content test, which calls
   * functions), then the tracked-project check and the Knowledge status, which reach other rows. The check is `tracked`,
   * or for a given project `GIVEN_PROJECT_TRACKED_SQL`; an empty `tracked` means the caller joins the row's
   * project itself (`TRACKED_PROJECT_OF`), with or without a given project.
   * `tracked` null leaves tracking to the caller (alias `k`).
   */
  private scopeClause(
    alias: string,
    options: RecallOptions,
    tracked: string | null,
    match: { sql: string; parameters: string[] } | null = null,
  ): { clause: string; parameters: string[] } {
    const keys: string[] = [];
    const keyParameters: string[] = [];
    if (options.types && options.types.length > 0) {
      keys.push(`${alias}.doc_type IN (${options.types.map(() => "?").join(", ")})`);
      keyParameters.push(...options.types);
    }
    if (options.projectId) {
      keys.push(`${alias}.project_id = ?`);
      keyParameters.push(options.projectId);
    }
    const dated = rangeClauses(`${alias}.doc_date`, options.range);
    keys.push(...dated.clauses);
    keyParameters.push(...dated.parameters);

    const statuses = options.knowledgeStatuses;
    const knowledgeFilters = [
      statuses ? `k.status IN (${statuses.map(() => "?").join(", ")})` : "k.status = 'active'",
      ...(options.kind ? ["k.kind = ?"] : []),
    ].join(" AND ");
    const given = Boolean(tracked) && options.projectId !== undefined;
    const trackedClause = given ? [GIVEN_PROJECT_TRACKED_SQL] : tracked ? [tracked] : [];
    const clauses = [
      ...keys,
      ...(match ? [match.sql] : []),
      ...trackedClause,
      alias === "k" ? knowledgeFilters : `(${alias}.doc_type = 'session' OR (${knowledgeFilters}))`,
    ];
    return {
      clause: clauses.join(" AND "),
      parameters: [
        ...keyParameters,
        ...(match?.parameters ?? []),
        ...(given ? [options.projectId!] : []),
        ...(statuses ?? []),
        ...(options.kind ? [options.kind] : []),
      ],
    };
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

    const excerptChunkId = [
      doc.bestChunk,
      doc.bestRaw && { ...doc.bestRaw, field: "raw" as const },
      doc.bestSynonymChunk,
      doc.bestSynonymRaw && { ...doc.bestSynonymRaw, field: "raw" as const },
    ]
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

  private projectContext(reads: IndexReadStatements, projectId: string): PathContext[] {
    let contexts = reads.contexts.get(projectId);
    if (!contexts) {
      const row = reads.project.get(projectId) as { name: string; root_path: string } | undefined;
      contexts = row ? [{ name: row.name, rootPath: row.root_path }] : [];
      reads.contexts.set(projectId, contexts);
    }
    return contexts;
  }

  private loadSession(reads: IndexReadStatements, sessionId: string): IndexedDocument | undefined {
    const row = reads.session.get(sessionId) as
      | {
          project_id: string;
          title: string;
          summary: string;
          work_summary_json: string | null;
          completed_at: string;
          git_branch: string | null;
          changed_files_json: string;
        }
      | undefined;
    if (!row) {
      return undefined;
    }
    const chunks: ChunkInput[] = [
      { field: "title", content: row.title, weight: FIELD_WEIGHTS.title },
      { field: "summary", content: row.summary, weight: FIELD_WEIGHTS.summary },
    ];
    for (const [section, items] of parseSections(row.work_summary_json)) {
      if (items.length > 0) {
        chunks.push({
          field: "workSummary",
          heading: section,
          content: items.join("\n"),
          weight: FIELD_WEIGHTS.workSummary,
        });
      }
    }
    const changedFiles = parseStringArray(row.changed_files_json);
    const changedFilesWeight = Math.min(1, CHANGED_FILES_NORMAL / Math.max(changedFiles.length, 1));
    if (changedFiles.length > 0) {
      chunks.push({
        field: "changedFiles",
        content: changedFiles.join("\n"),
        weight: FIELD_WEIGHTS.changedFiles * changedFilesWeight,
      });
    }
    if (row.git_branch) {
      chunks.push({ field: "branch", content: row.git_branch, weight: FIELD_WEIGHTS.branch });
    }
    const events = reads.events.all(sessionId) as Array<{ summary: string }>;
    if (events.length > 0) {
      chunks.push({
        field: "event",
        content: events.map((event) => event.summary).join("\n"),
        weight: FIELD_WEIGHTS.event,
      });
    }
    const snapshots = reads.snapshots.all(sessionId) as Array<{ content: string }>;
    for (const snapshot of snapshots) {
      for (const section of splitMarkdownSections(snapshot.content)) {
        chunks.push({ field: "raw", heading: section.heading, content: section.content, weight: FIELD_WEIGHTS.raw });
      }
    }
    const contexts = this.projectContext(reads, row.project_id);
    return {
      projectId: row.project_id,
      date: row.completed_at,
      chunks,
      paths: changedFiles
        .map((path) => normalizePath(path, contexts))
        .filter(Boolean)
        .map((path) => ({ path, weight: changedFilesWeight })),
    };
  }

  private loadKnowledge(reads: IndexReadStatements, knowledgeId: string): IndexedDocument | undefined {
    const row = reads.knowledge.get(knowledgeId) as
      | {
          project_id: string;
          title: string;
          body: string;
          tags_json: string;
          references_json: string;
          updated_at: string;
        }
      | undefined;
    if (!row) {
      return undefined;
    }
    const tags = parseStringArray(row.tags_json);
    const references = parseStringArray(row.references_json);
    const chunks: ChunkInput[] = [
      { field: "title", content: row.title, weight: FIELD_WEIGHTS.title },
      { field: "body", content: row.body, weight: FIELD_WEIGHTS.body },
    ];
    if (tags.length > 0) {
      chunks.push({ field: "tags", content: tags.join(" "), weight: FIELD_WEIGHTS.tags });
    }
    if (references.length > 0) {
      chunks.push({ field: "references", content: references.join("\n"), weight: FIELD_WEIGHTS.references });
    }
    const contexts = this.projectContext(reads, row.project_id);
    const paths = references
      .flatMap((reference) => normalizeReference(reference, contexts))
      .filter((reference) => reference.kind === "path")
      .map((reference) => ({ path: reference.value, weight: 1 }));
    return { projectId: row.project_id, date: row.updated_at, chunks, paths };
  }

  private prepareIndexReads(): IndexReadStatements {
    return {
      session: this.db.prepare(
        `SELECT project_id, title, summary, work_summary_json, completed_at, git_branch, changed_files_json
         FROM sessions WHERE id = ? AND voided_at IS NULL`,
      ),
      events: this.db.prepare(orderedRowsSql(EVENT_ORDER, "summary")),
      snapshots: this.db.prepare(orderedRowsSql(SNAPSHOT_ORDER, "content")),
      knowledge: this.db.prepare(
        "SELECT project_id, title, body, tags_json, references_json, updated_at FROM knowledge WHERE id = ?",
      ),
      project: this.db.prepare("SELECT name, root_path FROM projects WHERE id = ?"),
      contexts: new Map(),
    };
  }

  private prepareIndexWrites(): IndexWriteStatements {
    return {
      chunkIds: this.db.prepare("SELECT id FROM search_chunks WHERE doc_type = ? AND doc_id = ?"),
      deleteFts: this.db.prepare("DELETE FROM search_fts WHERE rowid = ?"),
      deleteChunks: this.db.prepare("DELETE FROM search_chunks WHERE doc_type = ? AND doc_id = ?"),
      deletePaths: this.db.prepare("DELETE FROM search_paths WHERE doc_type = ? AND doc_id = ?"),
      insertChunk: this.db.prepare(
        `INSERT INTO search_chunks (doc_type, doc_id, project_id, field, heading, content, weight, doc_date, content_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ),
      insertFts: this.db.prepare("INSERT INTO search_fts (rowid, tokens) VALUES (?, ?)"),
      insertPath: this.db.prepare(
        `INSERT INTO search_paths (doc_type, doc_id, project_id, path, basename, weight, doc_date)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ),
    };
  }

  private removeDocument(statements: IndexWriteStatements, type: DocType, id: string): void {
    const chunkIds = statements.chunkIds.all(type, id) as Array<{ id: number }>;
    if (chunkIds.length > 0) {
      for (const chunk of chunkIds) {
        runFtsWrite(statements.deleteFts, chunk.id);
      }
      resetLastInsertRowid(this.db);
      statements.deleteChunks.run(type, id);
    }
    statements.deletePaths.run(type, id);
  }

  /** Call inside the sync transaction, before any document is inserted again. */
  private removeDirtyDocuments(statements: IndexWriteStatements): void {
    const dirtyChunks = `SELECT c.id FROM search_dirty d
      CROSS JOIN ${throughIndex("idx_search_chunks_doc", "c")} ON c.doc_type = d.doc_type AND c.doc_id = d.doc_id`;
    const chunkIds = this.db.prepare(dirtyChunks).all() as Array<{ id: number }>;
    for (const chunk of chunkIds) {
      runFtsWrite(statements.deleteFts, chunk.id);
    }
    resetLastInsertRowid(this.db);
    this.db.prepare(`DELETE FROM search_chunks WHERE id IN (${dirtyChunks})`).run();
    // As the chunks: each dirty document's paths through the (doc_type, doc_id) index. Cost: the dirty documents' paths,
    // where a test of every path against the dirty list read the whole table.
    this.db
      .prepare(
        `DELETE FROM search_paths WHERE rowid IN (SELECT sp.rowid FROM search_dirty d
           CROSS JOIN ${throughIndex("idx_search_paths_doc", "sp")} ON sp.doc_type = d.doc_type AND sp.doc_id = d.doc_id)`,
      )
      .run();
  }

  private insertDocument(statements: IndexWriteStatements, type: DocType, id: string, document: IndexedDocument): void {
    for (const chunk of document.chunks) {
      const tokens = tokenize(chunk.content);
      if (tokens.length === 0) {
        continue;
      }
      const result = statements.insertChunk.run(
        type,
        id,
        document.projectId,
        chunk.field,
        chunk.heading ?? null,
        chunk.content,
        chunk.weight,
        document.date,
        chunk.field === "raw" ? hashRawContent(chunk.content) : null,
      );
      runFtsWrite(statements.insertFts, result.lastInsertRowid, tokens.join(" "));
    }
    // No rowid reset is needed: each INSERT below reports its own new rowid, never an FTS shadow rowid.
    for (const { path, weight } of document.paths) {
      statements.insertPath.run(type, id, document.projectId, path, pathBasename(path), weight, document.date);
    }
  }
}
