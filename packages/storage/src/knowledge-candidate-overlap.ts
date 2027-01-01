import type { DatabaseSync } from "node:sqlite";
import { decode, COMPLETE, type KnowledgeCandidateOverlap, type ScanCompleteness } from "@work-intelligence/core";
import {
  storedKnowledgeCandidateOverlapsSchema,
  type StoredKnowledgeCandidateOverlap,
} from "@work-intelligence/schema";
import { truncateText } from "@work-intelligence/shared";
import { forkMarks } from "./knowledge-forks.js";
import { windowScan } from "./query/scan-window.js";
import { throughIndex, type NamedReadIndex } from "./database-schema.js";
import { tokenize } from "./search-text.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { CELLS } from "./stored-cells.js";
import { withoutWord } from "./stored-json.js";

export interface OverlapCandidate {
  title: string;
  body: string;
}

export interface OverlapScope {
  projectId: string;
  requestId: string;
  /** Only records that existed at the submission compare, so a replayed submission gets the same advisories. */
  createdAtOrBefore: string;
}

type ExistingRow = {
  type: "knowledge" | "candidate";
  id: string;
  title: string;
  body: string;
  status: "active" | "archived" | "proposed" | "rejected";
};

type ComparedRow = ExistingRow & { bytes: number };

type Tokens = { title: Set<string>; text: Set<string> };

/** The submitted candidates by token: which of them hold it in their title, and which anywhere. */
interface CandidateIndex {
  readonly sizes: ReadonlyArray<{ title: number; text: number }>;
  readonly title: ReadonlyMap<string, readonly number[]>;
  readonly text: ReadonlyMap<string, readonly number[]>;
}

interface ScoredRow {
  readonly row: ExistingRow;
  readonly score: number;
}

/** The records of one type and status that a submission compares with, newest first in the order of an index. */
interface ScopeRead {
  /** SELECT columns of `ExistingRow` in this read. */
  readonly columns: string;
  readonly from: string;
  readonly order: string;
  /** The record's alias. */
  readonly record: string;
  readonly parameters: (scope: OverlapScope) => string[];
}

export interface CandidateOverlaps {
  overlaps: KnowledgeCandidateOverlap[][];
  /** Partial only when the records in scope are over the byte budget: the rest were never compared. */
  scan: ScanCompleteness;
}

export interface StoredOverlapEntry {
  projectId: string;
  overlaps: readonly StoredKnowledgeCandidateOverlap[];
}

/** On real data the one confirmed near-duplicate pair scored 0.33 and the highest unrelated pair 0.23. */
export const KNOWLEDGE_OVERLAP_THRESHOLD = 0.3;
const OVERLAPS_PER_CANDIDATE = 3;
const OVERLAP_TITLE_CHARS = 120;
const OVERLAP_BODY_CHARS = 4_000;
/** More than 10,000 records of the greatest size a write takes, so only an extraordinary project meets it. */
const OVERLAP_BYTE_BUDGET = 134_217_728;
/** The scope that leaves out none of a project's records: no request has this id, and no stamp sorts after this one. */
const EVERY_RECORD = { requestId: "", createdAtOrBefore: "\u{10ffff}" } as const;
export const OVERLAP_WINDOW_ID = "candidates.overlap";

function knowledgeRead(status: "active" | "archived"): ScopeRead {
  return {
    columns: "'knowledge' AS type, k.id, k.title, k.body, k.status",
    from: `${throughIndex("idx_knowledge_project_status_updated_walk", "k")}
      WHERE k.project_id = ? AND k.status = '${status}' AND k.created_at <= ?
        AND NOT EXISTS (SELECT 1 FROM knowledge_candidates c WHERE c.request_id = ? AND c.knowledge_id = k.id)`,
    order: "k.updated_at DESC, k.walk_seq DESC",
    record: "k",
    parameters: ({ projectId, requestId, createdAtOrBefore }) => [projectId, createdAtOrBefore, requestId],
  };
}

function candidateRead(status: "proposed" | "rejected"): ScopeRead {
  return {
    columns: "'candidate' AS type, c.id, c.title, c.body, c.status",
    from: `${throughIndex("idx_knowledge_candidates_project_status", "c")}
      WHERE c.project_id = ? AND c.status = '${status}' AND c.created_at <= ? AND c.request_id <> ?`,
    order: "c.created_at DESC, c.walk_seq DESC",
    record: "c",
    parameters: ({ projectId, requestId, createdAtOrBefore }) => [projectId, createdAtOrBefore, requestId],
  };
}

const SCOPE_READS: readonly ScopeRead[] = [
  knowledgeRead("active"),
  knowledgeRead("archived"),
  candidateRead("proposed"),
  candidateRead("rejected"),
];
/** The primary-key index each overlapped record's title is read through. */
const TITLE_INDEXES = {
  knowledge: "sqlite_autoindex_knowledge_1",
  candidate: "sqlite_autoindex_knowledge_candidates_1",
} as const satisfies Record<string, NamedReadIndex>;

function tokensOf(title: string, body: string): Tokens {
  const titleTokens = new Set(tokenize(title));
  const text = new Set(titleTokens);
  for (const token of tokenize(body.slice(0, OVERLAP_BODY_CHARS))) text.add(token);
  return { title: titleTokens, text };
}

function relationFor(status: ExistingRow["status"]): KnowledgeCandidateOverlap["relation"] {
  if (status === "archived") return "overlaps_archived";
  if (status === "rejected") return "overlaps_rejected";
  return "possible_duplicate";
}

/**
 * What comparing a record costs: the bytes of its title and of the part of its body that is compared (a UTF-16 unit is
 * at most three bytes), from the row's header, without reading the text.
 */
function comparedBytesSql(record: string): string {
  return `octet_length(${record}.title) + min(octet_length(${record}.body), ${3 * OVERLAP_BODY_CHARS})`;
}

function scanOf(bytes: number, budget: number): ScanCompleteness {
  return windowScan(OVERLAP_WINDOW_ID, bytes, budget, "work_budget");
}

/** Whether a comparison in this scope would leave today's records unread, without reading them; for overlaps stored earlier. */
export function overlapScanOf(db: DatabaseSync, scope: OverlapScope, budget = OVERLAP_BYTE_BUDGET): ScanCompleteness {
  const bytes = SCOPE_READS.map(({ from, record, parameters }) => {
    const total = db
      .prepare(`SELECT COALESCE(SUM(${comparedBytesSql(record)}), 0) AS bytes FROM ${from}`)
      .get(...parameters(scope)) as { bytes: number };
    return total.bytes;
  });
  return scanOf(
    bytes.reduce((sum, own) => sum + own, 0),
    budget,
  );
}

/**
 * The scan of several stored comparisons, one per distinct scope. Every scope is part of its project, so a project
 * within the budget answers for all of its scopes with one read.
 */
export function overlapScansOf(db: DatabaseSync, scopes: readonly OverlapScope[]): ScanCompleteness[] {
  const seen = new Set<string>();
  const wholeProjects = new Map<string, ScanCompleteness>();
  return scopes.flatMap((scope) => {
    const key = JSON.stringify([scope.projectId, scope.requestId, scope.createdAtOrBefore]);
    if (seen.has(key)) return [];
    seen.add(key);
    if (!wholeProjects.has(scope.projectId))
      wholeProjects.set(scope.projectId, overlapScanOf(db, { ...scope, ...EVERY_RECORD }));
    const whole = wholeProjects.get(scope.projectId)!;
    return [whole.state === "complete" ? whole : overlapScanOf(db, scope)];
  });
}

function indexCandidates(candidates: readonly OverlapCandidate[]): CandidateIndex {
  const index = { title: new Map<string, number[]>(), text: new Map<string, number[]>() };
  const sizes = candidates.map((candidate, position) => {
    const tokens = tokensOf(candidate.title, candidate.body);
    for (const field of ["title", "text"] as const) {
      for (const token of tokens[field]) {
        const holders = index[field].get(token);
        if (holders) holders.push(position);
        else index[field].set(token, [position]);
      }
    }
    return { title: tokens.title.size, text: tokens.text.size };
  });
  return { sizes, ...index };
}

/** How many of `tokens` each candidate holds. */
function sharedWithEach(
  tokens: ReadonlySet<string>,
  holders: ReadonlyMap<string, readonly number[]>,
  candidates: number,
): number[] {
  const shared = new Array<number>(candidates).fill(0);
  for (const token of tokens) for (const position of holders.get(token) ?? []) shared[position]! += 1;
  return shared;
}

/** The overlap coefficient of two token sets: |A ∩ B| / min(|A|, |B|), 0 when one is empty. */
function overlapCoefficient(shared: number, left: number, right: number): number {
  return shared === 0 ? 0 : shared / Math.min(left, right);
}

/** Every record in scope, newest first in each status, until the budget would be passed; `bytes` is then over it. */
function* recordsInScope(
  db: DatabaseSync,
  scope: OverlapScope,
  budget: number,
): Generator<ExistingRow, number, undefined> {
  let bytes = 0;
  for (const { columns, from, order, record, parameters } of SCOPE_READS) {
    const rows = db
      .prepare(`SELECT ${columns}, ${comparedBytesSql(record)} AS bytes FROM ${from} ORDER BY ${order}`)
      .iterate(...parameters(scope)) as Iterable<ComparedRow>;
    for (const row of rows) {
      bytes += row.bytes;
      if (bytes > budget) return bytes;
      yield row;
    }
  }
  return bytes;
}

/** The best `OVERLAPS_PER_CANDIDATE` of what each candidate was offered, by score, then id. */
function keepBest(best: ScoredRow[], offered: ScoredRow): void {
  best.push(offered);
  best.sort((left, right) => right.score - left.score || left.row.id.localeCompare(right.row.id));
  best.length = Math.min(best.length, OVERLAPS_PER_CANDIDATE);
}

/**
 * The records each candidate overlaps, among every record in scope. Term-at-a-time counting over an inverted index of
 * the candidates: each record is read and split into words once, whatever the number of candidates, and is let go
 * before the next, so the memory is that of one record. Cost: the records' compared text, and their words the
 * candidates hold.
 */
export function findKnowledgeCandidateOverlaps(
  db: DatabaseSync,
  scope: OverlapScope,
  candidates: readonly OverlapCandidate[],
  budget = OVERLAP_BYTE_BUDGET,
): CandidateOverlaps {
  if (candidates.length === 0) return { overlaps: [], scan: COMPLETE };
  const index = indexCandidates(candidates);
  const best = candidates.map((): ScoredRow[] => []);
  const compare = (row: ExistingRow): void => {
    const tokens = tokensOf(row.title, row.body);
    const titles = sharedWithEach(tokens.title, index.title, candidates.length);
    const texts = sharedWithEach(tokens.text, index.text, candidates.length);
    for (const [position, { title, text }] of index.sizes.entries()) {
      // Titles and bodies weigh the same: titles alone tie unrelated items that share a module name.
      const score =
        0.5 * overlapCoefficient(titles[position]!, title, tokens.title.size) +
        0.5 * overlapCoefficient(texts[position]!, text, tokens.text.size);
      if (score >= KNOWLEDGE_OVERLAP_THRESHOLD) keepBest(best[position]!, { row, score });
    }
  };
  return runReadTransaction(db, () => {
    const records = recordsInScope(db, scope, budget);
    let next = records.next();
    for (; !next.done; next = records.next()) compare(next.value);
    return {
      overlaps: withForks(
        db,
        best.map((rows) => rows.map(toOverlap)),
      ),
      scan: scanOf(next.value, budget),
    };
  });
}

function toOverlap({ row, score }: ScoredRow): KnowledgeCandidateOverlap {
  return {
    relation: relationFor(row.status),
    type: row.type,
    id: row.id,
    title: truncateText(row.title, OVERLAP_TITLE_CHARS),
    status: row.status,
    score: Math.round(score * 100) / 100,
  };
}

/** Marks the Knowledge on an undecided fork as it is now, in one read for every list. */
function withForks(db: DatabaseSync, lists: KnowledgeCandidateOverlap[][]): KnowledgeCandidateOverlap[][] {
  const marks = forkMarks(db, [
    ...new Set(lists.flatMap((list) => list.flatMap(({ type, id }) => (type === "knowledge" ? [id] : [])))),
  ]);
  if (marks.size === 0) return lists;
  return lists.map((list) =>
    list.map((overlap) =>
      overlap.type === "knowledge" && marks.has(overlap.id) ? { ...overlap, forked: true as const } : overlap,
    ),
  );
}

/** Ids, statuses and scores only, never a title or other text. */
export function storedOverlapsJson(overlaps: readonly KnowledgeCandidateOverlap[]): string {
  return JSON.stringify(
    storedKnowledgeCandidateOverlapsSchema.parse(
      overlaps.map(({ relation, type, id, status, score }) => ({ relation, type, id, status, score })),
    ),
  );
}

/**
 * None where there is none or nobody can read it, which `toCandidate` tells apart. A hint whose relation is not the one
 * of its status contradicts itself and is left out.
 */
export function storedOverlapsOf(json: string | null): StoredKnowledgeCandidateOverlap[] {
  const stored = withoutWord(decode(CELLS.knowledge_candidates.overlaps_json, json), "beside") ?? [];
  return (stored as StoredKnowledgeCandidateOverlap[]).filter(
    ({ relation, status }) => relation === relationFor(status),
  );
}

export function resolveStoredOverlaps(
  db: DatabaseSync,
  entries: readonly StoredOverlapEntry[],
): KnowledgeCandidateOverlap[][] {
  const titles = new Map<string, string>();
  for (const type of ["knowledge", "candidate"] as const) {
    const pairs = entries.flatMap((entry) =>
      entry.overlaps.filter((overlap) => overlap.type === type).map((overlap) => [entry.projectId, overlap.id]),
    );
    if (pairs.length === 0) continue;
    const rows = db
      .prepare(
        `SELECT t.project_id AS projectId, t.id, t.title FROM json_each(?) pair
         CROSS JOIN ${throughIndex(TITLE_INDEXES[type], "t")} ON t.id = json_extract(pair.value, '$[1]')
         WHERE t.project_id = json_extract(pair.value, '$[0]')`,
      )
      .all(JSON.stringify(pairs)) as Array<{ projectId: string; id: string; title: string }>;
    for (const row of rows) titles.set(`${type}:${row.projectId}:${row.id}`, row.title);
  }
  const resolved = entries.map((entry) =>
    entry.overlaps.map((overlap) => {
      const title = titles.get(`${overlap.type}:${entry.projectId}:${overlap.id}`);
      return {
        relation: overlap.relation,
        type: overlap.type,
        id: overlap.id,
        ...(title === undefined ? {} : { title: truncateText(title, OVERLAP_TITLE_CHARS) }),
        status: overlap.status,
        score: overlap.score,
      };
    }),
  );
  return withForks(db, resolved);
}
