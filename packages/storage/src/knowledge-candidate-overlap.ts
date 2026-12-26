import type { DatabaseSync } from "node:sqlite";
import { COMPLETE, type KnowledgeCandidateOverlap, type ScanCompleteness } from "@work-intelligence/core";
import {
  storedKnowledgeCandidateOverlapsSchema,
  type StoredKnowledgeCandidateOverlap,
} from "@work-intelligence/schema";
import { truncateText } from "@work-intelligence/shared";
import { forkMarks } from "./knowledge-forks.js";
import { windowHit } from "./query/scan-window.js";
import { throughIndex, type NamedReadIndex } from "./database-schema.js";
import { tokenize } from "./search-text.js";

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

type Tokens = { title: Set<string>; text: Set<string> };

export interface CandidateOverlaps {
  overlaps: KnowledgeCandidateOverlap[][];
  /** Partial when either newest-1,000 read had more rows: an older record was never compared (#551). */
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
const OVERLAP_SCAN_LIMIT = 1_000;
export const OVERLAP_WINDOW_ID = "candidates.overlap";
const KNOWLEDGE_SCOPE_SQL = `FROM knowledge k
  WHERE k.project_id = ? AND k.status IN ('active', 'archived') AND k.created_at <= ?
    AND NOT EXISTS (SELECT 1 FROM knowledge_candidates c WHERE c.request_id = ? AND c.knowledge_id = k.id)`;
const CANDIDATE_SCOPE_SQL = `FROM knowledge_candidates
  WHERE project_id = ? AND status IN ('proposed', 'rejected') AND request_id <> ? AND created_at <= ?`;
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

function overlapCoefficient(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let shared = 0;
  for (const token of small) if (large.has(token)) shared += 1;
  return shared / small.size;
}

function relationFor(status: ExistingRow["status"]): KnowledgeCandidateOverlap["relation"] {
  if (status === "archived") return "overlaps_archived";
  if (status === "rejected") return "overlaps_rejected";
  return "possible_duplicate";
}

function scanOf(cut: boolean): ScanCompleteness {
  return cut ? windowHit(OVERLAP_WINDOW_ID, OVERLAP_SCAN_LIMIT, OVERLAP_SCAN_LIMIT) : COMPLETE;
}

/** Whether a comparison in this scope would leave today's records unread, without reading them; for overlaps stored earlier. */
export function overlapScanOf(db: DatabaseSync, scope: OverlapScope): ScanCompleteness {
  const beyond = (sql: string, ...parameters: string[]) =>
    (
      db
        .prepare(`SELECT COUNT(*) AS count FROM (SELECT 1 ${sql} LIMIT ?)`)
        .get(...parameters, OVERLAP_SCAN_LIMIT + 1) as {
        count: number;
      }
    ).count > OVERLAP_SCAN_LIMIT;
  return scanOf(
    beyond(KNOWLEDGE_SCOPE_SQL, scope.projectId, scope.createdAtOrBefore, scope.requestId) ||
      beyond(CANDIDATE_SCOPE_SQL, scope.projectId, scope.requestId, scope.createdAtOrBefore),
  );
}

/** The scan of several stored comparisons, one per distinct scope. */
export function overlapScansOf(db: DatabaseSync, scopes: readonly OverlapScope[]): ScanCompleteness[] {
  const seen = new Set<string>();
  return scopes.flatMap((scope) => {
    const key = JSON.stringify([scope.projectId, scope.requestId, scope.createdAtOrBefore]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [overlapScanOf(db, scope)];
  });
}

export function findKnowledgeCandidateOverlaps(
  db: DatabaseSync,
  scope: OverlapScope,
  candidates: readonly OverlapCandidate[],
): CandidateOverlaps {
  if (candidates.length === 0) return { overlaps: [], scan: COMPLETE };
  // Each read binds LIMIT + 1: the extra row is never compared, it only shows that the window cut.
  const knowledgeRows = db
    .prepare(
      `SELECT 'knowledge' AS type, k.id, k.title, k.body, k.status ${KNOWLEDGE_SCOPE_SQL}
              ORDER BY k.updated_at DESC, k.id ASC LIMIT ?`,
    )
    .all(scope.projectId, scope.createdAtOrBefore, scope.requestId, OVERLAP_SCAN_LIMIT + 1) as ExistingRow[];
  const candidateRows = db
    .prepare(
      `SELECT 'candidate' AS type, id, title, body, status ${CANDIDATE_SCOPE_SQL}
              ORDER BY created_at DESC, id ASC LIMIT ?`,
    )
    .all(scope.projectId, scope.requestId, scope.createdAtOrBefore, OVERLAP_SCAN_LIMIT + 1) as ExistingRow[];
  const cut = knowledgeRows.length > OVERLAP_SCAN_LIMIT || candidateRows.length > OVERLAP_SCAN_LIMIT;
  const rows = [...knowledgeRows.slice(0, OVERLAP_SCAN_LIMIT), ...candidateRows.slice(0, OVERLAP_SCAN_LIMIT)];
  const existing = rows.map((row) => ({ row, tokens: tokensOf(row.title, row.body) }));
  const overlaps: KnowledgeCandidateOverlap[][] = candidates.map((candidate) => {
    const tokens = tokensOf(candidate.title, candidate.body);
    return existing
      .flatMap(({ row, tokens: other }) => {
        // Titles and bodies weigh the same: titles alone tie unrelated items that share a module name.
        const score =
          0.5 * overlapCoefficient(tokens.title, other.title) + 0.5 * overlapCoefficient(tokens.text, other.text);
        return score >= KNOWLEDGE_OVERLAP_THRESHOLD ? [{ row, score }] : [];
      })
      .sort((left, right) => right.score - left.score || left.row.id.localeCompare(right.row.id))
      .slice(0, OVERLAPS_PER_CANDIDATE)
      .map(({ row, score }) => ({
        relation: relationFor(row.status),
        type: row.type,
        id: row.id,
        title: truncateText(row.title, OVERLAP_TITLE_CHARS),
        status: row.status,
        score: Math.round(score * 100) / 100,
      }));
  });
  return { overlaps: withForks(db, overlaps), scan: scanOf(cut) };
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

/** A damaged value is never shown and never throws. */
export function parseStoredOverlaps(value: string | null): StoredKnowledgeCandidateOverlap[] | undefined {
  if (value === null) return undefined;
  try {
    const parsed = storedKnowledgeCandidateOverlapsSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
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
